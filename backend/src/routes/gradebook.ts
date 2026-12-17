import { Router } from 'express'
import { z } from 'zod'
import { prisma } from '../db/prisma.js'
import { attachmentDisposition } from '../services/exports/content-disposition.js'
import { authGuard, requirePermission, userPermissionScope } from '../middlewares/auth.js'
import { resolveSchoolYearIdForList } from '../services/school-year-service.js'
import { canResolveRoster, loadRosterForScope } from '../services/student-attendance/roster.js'
import {
  isSubstituteAccessOpen,
  resolveGradeBookAccess,
  substituteAccessUntil,
  substitutionScopeWhere,
  type GradeBookAccess,
} from '../services/gradebook/access.js'
import { photoETag } from '../services/student-photo.js'
import {
  countsByDay,
  dayRuleDays,
  dayRuleMarkWeight,
  effectiveWeight,
  formatAbsenceUnits,
} from '../services/student-attendance/absence-weight.js'
import { loadAbsenceTotals } from '../services/student-attendance/absence-totals.js'
import { loadSubjectAttendance } from '../services/gradebook/subject-attendance.js'
import {
  resolveGradeBookDayOccurrence,
  resolveMarkTarget,
} from '../services/gradebook/absences-day.js'
import {
  findSession,
  RollCallError,
  saveRollCall,
} from '../services/student-attendance/roll-call.js'
import { isYmdDateString } from '../config/app-timezone.js'
import {
  admissionSummary,
  badgeCodesForStudent,
  currentAccommodations,
  unresolvedPendingSubjects,
} from '../services/gradebook/student-sheet.js'
import { resolveMoodleAcademicScope } from '../integrations/moodle/scope.js'
import { AuditAction } from '@prisma/client'
import { clientIpFromRequest, recordAuditEvent, recordAuditEventNow, recordDataExport } from '../services/audit-log.js'
import { getGradeBookSettings, getStudentRollCallSettings } from '../config/system-settings.js'
import {
  isWithinEditWindow,
  resolveRollCallPermissions,
  rollCallBlockedMessage,
} from '../services/student-attendance/edit-window.js'
import { GRADE_BLOCK_MESSAGES, assessmentWritePermissions, type GradeBlockReason } from '../services/gradebook/edit-window.js'
import { GradingError, saveGrades } from '../services/gradebook/grading.js'
import {
  ASSESSMENT_SNAPSHOT_SELECT,
  recordAssessmentRevision,
} from '../services/gradebook/assessment-history.js'
import { GRADE_DELETED_REASON, loadStudentHistory } from '../services/gradebook/student-history.js'
import { PLANNING_FIELDS, loadTextHistory, recordTextRevisions } from '../services/gradebook/text-history.js'
import ExcelJS from 'exceljs'
import {
  buildClosureSheet,
  buildGradesSheet,
  buildPlanillaSheet,
  conductLabel,
  buildStudentEvaluationsSheet,
  type GradeBookMeta,
} from '../services/gradebook/exports/gradeBookWorkbook.js'
import { generateGradeBookPdf, generateStudentReportPdf } from '../services/gradebook/exports/gradeBookPdf.js'
import {
  messageNotification,
  notifyGradeBook,
  reopenedNotification,
  resolveGradeBookRecipients,
  SUPERVISION_MESSAGE_ROLES,
  threadsStartedBy,
} from '../services/gradebook/notifications.js'
import { isEndorsed } from '../services/gradebook/endorsement.js'
import { ENDORSEMENT_ROW_INCLUDE, serializeEndorsementRow } from '../services/gradebook/endorsement-view.js'
import { conductOptions, conductScale, isConductValue } from '../services/gradebook/period-scale.js'
import { writePeriodGrades } from '../services/gradebook/period-grade-history.js'
import {
  buildImportPlan,
  buildImportPreview,
  loadImportedAssessments,
  loadMoodleReport,
  mapMoodleUsersToStudents,
} from '../services/gradebook/moodle-import.js'
import {
  CLOSURE_BLOCKER_MESSAGES,
  PERIOD_SCALE_CODE_BY_LEVEL,
  acceptsAssessments,
  assessmentPeriodsFor,
  canEditStudentClosurePeriod,
  describeValue,
  isLateClosure,
  isOutOfScale,
  isReportCardPeriod,
  isPeriodCalendarOpen,
  periodsCoveredBy,
  periodWriteBlock,
} from '../services/gradebook/period-closure.js'
import { meetingReadiness } from '../services/gradebook/meeting-readiness.js'
import { loadMeetingSummaries } from '../services/gradebook/meeting-summary.js'
import { loadGroupIndicators, type GroupIndicators } from '../services/gradebook/group-indicators.js'
import { apeOrWholeGroup, isApePeriod, loadApeGroup, loadApeGroups } from '../services/gradebook/ape.js'
import { scopeKeyOf } from '../services/gradebook/rosters.js'
import { todayUruguayYmd } from '../services/events/event-versioning.js'

/**
 * Libreta del docente (RF-021, RF-030, RF-002).
 *
 * El acceso no se decide sólo por el permiso: `gradebook.read` con alcance `own` habilita el
 * módulo, y el vínculo real con la libreta (titular o suplente) lo resuelve
 * `resolveGradeBookAccess`. Un docente con el permiso no ve por eso las libretas de sus colegas.
 */

const r = Router()
r.use(authGuard)

const GRADEBOOK_INCLUDE = {
  subject: { select: { id: true, name: true, code: true } },
  orientation: { select: { id: true, name: true } },
  courseOrientation: { select: { id: true, orientation: { select: { id: true, name: true } } } },
  courseOffering: {
    select: {
      id: true,
      course: { select: { id: true, name: true, code: true, level: true } },
      schoolYear: { select: { id: true, code: true, label: true } },
    },
  },
  teacher: { select: { id: true, name: true, username: true } },
}

type GradeBookRow = Awaited<ReturnType<typeof loadGradeBook>>

async function loadGradeBook(id: string) {
  return prisma.gradeBook.findUnique({ where: { id }, include: GRADEBOOK_INCLUDE })
}

function orientationNameOf(row: any): string | null {
  return row.courseOrientation?.orientation?.name ?? row.orientation?.name ?? null
}

/** Nivel del grupo de la libreta (EBI / EMS). Decide cómo se cuentan las faltas. */
function levelOfRow(row: any): string | null {
  return row.courseOffering?.course?.level ?? null
}

/**
 * Etiqueta de una marca en el detalle de inasistencias. Con la regla del día la justificada siempre
 * vale media y se muestra como justificada; en un curso sin nivel, un peso de 50 es "media falta".
 */
function absenceMarkLabel(status: string, weight: number, byDay: boolean): string {
  if (status === 'LATE') return 'TARDE'
  if (status === 'PRESENT') return 'PRESENTE'
  if (status === 'ABSENT_JUSTIFIED' && (byDay || weight !== 50)) return 'FALTA JUSTIFICADA'
  return weight === 50 ? 'MEDIA FALTA' : 'FALTA'
}

/**
 * Peso a guardar de una marca de la planilla diaria. El docente no elige "media falta": graduar
 * una ausencia es de adscripción al justificar. Una ausencia viaja siempre como `undefined`, que en
 * `saveRollCall` significa "no pisar" — así una ausencia que adscripción graduó a media no vuelve a
 * valer una entera por un reguardado. Antes la API aceptaba un peso del docente aunque la pantalla
 * no lo ofreciera. En EBI y EMS el peso lo fija la regla del día y no se guarda ninguno.
 */
function dayMarkWeight(entry: { status?: string }, level: string | null): null | undefined {
  if (entry.status !== 'ABSENT' || countsByDay(level)) return null
  return undefined
}

/** Encabezado de la libreta (RF-021). */
function serializeHeader(row: any) {
  return {
    id: row.id,
    status: row.status,
    schoolYear: row.courseOffering.schoolYear,
    course: row.courseOffering.course,
    courseOfferingId: row.courseOffering.id,
    orientation: orientationNameOf(row),
    subject: row.subject,
    teacher: row.teacher,
  }
}

/** Alcances de quien pide, para combinarlos con su vínculo con la libreta. */
async function scopesOf(req: any) {
  const userId = req.user?.id ?? req.user?.sub
  const [readScope, gradeScope, planScope] = await Promise.all([
    userPermissionScope(userId, 'gradebook.read', req.user?.role),
    userPermissionScope(userId, 'gradebook.grade', req.user?.role),
    userPermissionScope(userId, 'gradebook.plan', req.user?.role),
  ])
  return { userId, readScope, gradeScope, planScope }
}

/**
 * Claves de scope de las libretas que el usuario cubrió como suplente en el ciclo.
 *
 * Se derivan con `resolveMoodleAcademicScope`, la misma función que produjo el `scopeKey` al
 * crear la libreta, así que la correspondencia es exacta por construcción.
 */
/**
 * Libretas que quien pide cubre como suplente con el acceso todavía abierto, con la fecha en que se
 * le cierra. El acceso es provisional (`isSubstituteAccessOpen`): una suplencia vencida o futura no
 * pone la libreta en su lista.
 */
async function coveredScopeKeys(userId: string, schoolYearId: string, now = new Date()): Promise<Map<string, Date>> {
  const substitutions = await prisma.substitution.findMany({
    where: { substituteUserId: userId, event: { schoolYearId } },
    select: {
      date: true,
      event: {
        select: {
          schoolYearId: true,
          courseOfferingId: true,
          subjectId: true,
          orientationId: true,
          courseOrientationId: true,
        },
      },
    },
  })

  const spans = new Map<string, { first: Date; last: Date }>()
  for (const row of substitutions) {
    const scope = resolveMoodleAcademicScope(row.event)
    if (!scope) continue
    const span = spans.get(scope.key)
    if (!span) spans.set(scope.key, { first: row.date, last: row.date })
    else {
      if (row.date < span.first) span.first = row.date
      if (row.date > span.last) span.last = row.date
    }
  }

  const open = new Map<string, Date>()
  for (const [key, span] of spans) {
    if (isSubstituteAccessOpen(span, now)) open.set(key, substituteAccessUntil(span))
  }
  return open
}

/**
 * Libretas visibles para quien pide.
 *
 * Con alcance `own` se listan las que tiene a cargo — como titular o como suplente. La suplencia
 * se resuelve en una sola consulta y no libreta por libreta.
 */
r.get('/mine', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const { userId, readScope } = await scopesOf(req)
    const schoolYearId = await resolveSchoolYearIdForList(prisma, {
      role: req.user?.role,
      institutionWide: readScope === 'all',
      requestedSchoolYearId: req.query.schoolYearId ? String(req.query.schoolYearId) : undefined,
    })
    if (!schoolYearId) return res.status(400).json({ message: 'No hay ciclo lectivo activo' })

    const where: Record<string, unknown> = { schoolYearId }
    let covered = new Map<string, Date>()
    if (readScope !== 'all') {
      // Las libretas suplidas se resuelven por `scopeKey` y no por (oferta, asignatura): esos dos
      // campos solos ignoran la orientación, y un suplente de "Matemática – 3.º Cs. de la Vida"
      // vería también las de las otras orientaciones de ese curso.
      covered = await coveredScopeKeys(userId, schoolYearId)
      where.OR = [{ teacherUserId: userId }, { scopeKey: { in: [...covered.keys()] } }]
    }

    const rows = await prisma.gradeBook.findMany({
      where: where as never,
      include: GRADEBOOK_INCLUDE,
      orderBy: [{ courseOffering: { course: { sortOrder: 'asc' } } }, { subject: { name: 'asc' } }],
    })

    return res.json({
      schoolYearId,
      data: rows.map((row) => {
        // Una libreta propia nunca se muestra como suplencia, aunque también haya cubierto clases.
        const until = row.teacherUserId === userId ? undefined : covered.get(row.scopeKey)
        return {
          ...serializeHeader(row),
          ...(until ? { substitution: { until: until.toISOString() } } : {}),
        }
      }),
    })
  } catch (error) {
    console.error('[gradebook] mine:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/**
 * En qué está cada libreta de quien pide, para su lista de libretas y su Inicio: las reuniones de
 * cada una con su plazo, qué falta para cerrarlas y de quiénes, y lo que observó el visado.
 *
 * Sólo de las libretas que tiene como titular: de una suplencia va nada más hasta cuándo la tiene,
 * porque el suplente ve sólo sus notas y no lo que le falta al titular. Siempre el ciclo activo.
 */
r.get('/mine/summary', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const { userId } = await scopesOf(req)
    const schoolYearId = await resolveSchoolYearIdForList(prisma, { role: req.user?.role })
    if (!schoolYearId) return res.json({ schoolYearId: null, data: [] })

    const [owned, covered] = await Promise.all([
      prisma.gradeBook.findMany({
        // `courseOfferingId` es obligatorio en GradeBook: un `{ not: null }` ahí lo rechaza Prisma al
        // ejecutar (el tipo no lo admite, pero el backend compila sin `strictNullChecks`) y «Mi día»
        // decía «No se pudo cargar tus libretas».
        where: { schoolYearId, teacherUserId: userId, status: 'ACTIVE' },
        select: {
          id: true,
          schoolYearId: true,
          courseOfferingId: true,
          orientationId: true,
          courseOrientationId: true,
          courseOffering: { select: { course: { select: { level: true } } } },
        },
      }),
      coveredScopeKeys(userId, schoolYearId),
    ])
    const substitutions = covered.size
      ? await prisma.gradeBook.findMany({
          where: { schoolYearId, scopeKey: { in: [...covered.keys()] }, NOT: { teacherUserId: userId } },
          select: { id: true, scopeKey: true },
        })
      : []

    const books = owned.map((book) => ({
      id: book.id,
      schoolYearId: book.schoolYearId,
      courseOfferingId: book.courseOfferingId,
      orientationId: book.orientationId,
      courseOrientationId: book.courseOrientationId,
      level: book.courseOffering?.course?.level ?? null,
    }))
    const { byBook, rosters } = await loadMeetingSummaries(books)

    return res.json({
      schoolYearId,
      data: [
        ...books.map((book) => {
          const meetings = byBook.get(book.id) ?? []
          // Los nombres de quienes figuran en algún faltante: la tarjeta dice "3 sin R: Pérez, …".
          const mentioned = new Set(meetings.flatMap((m) => (m.missing ?? []).flatMap((b) => b.studentIds)))
          const students = (rosters.get(scopeKeyOf(book)) ?? [])
            .filter((s) => mentioned.has(s.studentId))
            .map((s) => ({ studentId: s.studentId, lastName: s.lastName, firstName: s.firstName }))
          return { gradeBookId: book.id, role: 'OWNER' as const, meetings, students }
        }),
        ...substitutions.map((book) => ({
          gradeBookId: book.id,
          role: 'SUBSTITUTE' as const,
          until: covered.get(book.scopeKey)?.toISOString() ?? null,
        })),
      ],
    })
  } catch (error) {
    console.error('[gradebook] mine summary:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/**
 * El seguimiento de cada libreta propia, resumido para «Mi día»: los mismos números de
 * `/:id/indicators` sin los nombres. Sólo de las libretas que tiene como titular: una suplencia no
 * tiene seguimiento (el suplente ve sus notas, no las del titular).
 */
r.get('/mine/indicators', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const { userId } = await scopesOf(req)
    const schoolYearId = await resolveSchoolYearIdForList(prisma, { role: req.user?.role })
    if (!schoolYearId) return res.json({ data: [] })
    const owned = await prisma.gradeBook.findMany({
      where: { schoolYearId, teacherUserId: userId, status: 'ACTIVE' },
      include: { courseOffering: { select: { course: { select: { level: true } } } } },
    })
    const cache = new Map<string, Promise<unknown>>()
    const data = await Promise.all(
      owned.map(async (row: any) => {
        const roster = await loadRosterForScope({
          schoolYearId: row.schoolYearId,
          courseOfferingId: row.courseOfferingId,
          orientationId: row.orientationId,
          courseOrientationId: row.courseOrientationId,
        })
        const indicators = await loadGroupIndicators({ id: row.id, scope: scopeOfRow(row), level: levelOfRow(row), roster }, cache)
        return { gradeBookId: row.id, ...withoutNames(indicators) }
      }),
    )
    return res.json({ data })
  } catch (error) {
    console.error('[gradebook] mine indicators:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/** Los números del seguimiento sin las listas de alumnos: el resumen de «Mi día» no los nombra. */
function withoutNames(indicators: GroupIndicators) {
  const { students: _attendanceStudents, ...attendance } = indicators.attendance
  const { students: _gradeStudents, distribution: _distribution, ...grades } = indicators.grades
  const evolution = indicators.evolution ? (({ students: _declined, ...rest }) => rest)(indicators.evolution) : null
  return { rosterSize: indicators.rosterSize, attendance, grades, evolution }
}

const idParamSchema = z.object({ id: z.string().uuid('Identificador de libreta inválido') })

/**
 * Carga la libreta, resuelve autorización y responde el error por su cuenta.
 * Devuelve `null` para que el handler sea `const ctx = await loadContext(...); if (!ctx) return`.
 */
/** Lo que responde una ruta de la libreta que no es para el suplente. */
const SUBSTITUTE_OWN_WORK_MESSAGE = 'Como suplente ves y cargás sólo tus notas: lo demás de la libreta es del titular.'

async function loadContext(
  req: any,
  res: any,
  /**
   * `substitute: true` abre la ruta al suplente. Por defecto queda cerrada: el suplente ve y carga
   * sólo sus notas, y una ruta nueva no tiene que mostrarle lo del titular por olvido.
   */
  opts: { substitute?: boolean } = {},
): Promise<{ row: NonNullable<GradeBookRow>; access: GradeBookAccess } | null> {
  const params = idParamSchema.safeParse(req.params)
  if (!params.success) {
    res.status(400).json({ message: 'Datos inválidos', errors: params.error.errors })
    return null
  }

  const row = await loadGradeBook(params.data.id)
  if (!row) {
    res.status(404).json({ message: 'Libreta no encontrada' })
    return null
  }

  const { userId, readScope, gradeScope, planScope } = await scopesOf(req)
  const access = await resolveGradeBookAccess({
    userId,
    readScope,
    gradeScope,
    planScope,
    gradeBook: {
      teacherUserId: row.teacherUserId,
      schoolYearId: row.schoolYearId,
      courseOfferingId: row.courseOfferingId,
      subjectId: row.subjectId,
      orientationId: row.orientationId,
      courseOrientationId: row.courseOrientationId,
      status: row.status,
    },
  })

  if (!access.canRead) {
    res.status(403).json({ message: 'No tenés acceso a esta libreta.', code: 'NOT_ASSIGNED' })
    return null
  }
  if (access.ownWorkOnly && !opts.substitute) {
    res.status(403).json({ message: SUBSTITUTE_OWN_WORK_MESSAGE, code: 'SUBSTITUTE_OWN_WORK_ONLY' })
    return null
  }
  return { row, access }
}

/** Encabezado + lista del grupo (RF-021 y RF-030). */
r.get('/:id', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res, { substitute: true })
    if (!ctx) return

    const { row, access } = ctx
    if (!canResolveRoster(row)) {
      return res.status(409).json({ message: 'La libreta no tiene grupo resoluble.', code: 'NO_COHORT' })
    }

    // Misma precedencia que Moodle y el pase de lista: courseOrientation > orientation > tronco común.
    const students = await loadRosterForScope({
      schoolYearId: row.schoolYearId,
      courseOfferingId: row.courseOfferingId,
      orientationId: row.orientationId,
      courseOrientationId: row.courseOrientationId,
    })

    // RF-100: cada apertura de una libreta queda registrada. Fire-and-forget a propósito: es un
    // registro de consulta, de alto volumen, y no puede hacer fallar la lectura.
    void prisma.gradeBookAccessLog
      .create({
        data: {
          gradeBookId: row.id,
          userId: req.user?.id ?? req.user?.sub ?? null,
          roleCode: String(req.user?.role ?? ''),
          ip: clientIpFromRequest(req),
        },
      })
      .catch((error) => console.error('[gradebook] access log:', error))

    // Inasistencias del ciclo, **globales**: el liceo cuenta las faltas del estudiante en el
    // liceo, no las de cada materia por separado. Antes esto filtraba por `subjectId` y cada
    // docente veía sólo las suyas, que es lo contrario de lo que se necesita para detectar a
    // quien está faltando. Se traen acá porque la grilla las muestra junto a cada alumno y
    // pedirlas de a una sería N consultas.
    const absencesByStudent = await loadAbsenceTotals(
      students.map((s) => s.studentId),
      row.schoolYearId,
      levelOfRow(row),
    )

    const studentIds = students.map((s) => s.studentId)
    const [photoRows, badgeSource] = students.length
      ? await Promise.all([
          prisma.studentPhoto.findMany({
            where: { studentId: { in: studentIds } },
            select: { studentId: true },
          }),
          prisma.student.findMany({
            where: { id: { in: studentIds } },
            select: {
              id: true,
              liceoAccessNotes: true,
              accommodations: {
                select: { validFrom: true, validUntil: true },
              },
            },
          }),
        ])
      : [[], []]
    const photoIds = new Set(photoRows.map((p) => p.studentId))
    const badgesByStudent = new Map<string, string[]>()
    for (const row of badgeSource) {
      badgesByStudent.set(
        row.id,
        badgeCodesForStudent({
          hasAccommodations: currentAccommodations(row.accommodations).length > 0,
          hasGeneralNotes: Boolean(row.liceoAccessNotes?.trim()),
        }),
      )
    }

    return res.json({
      ...serializeHeader(row),
      // `canPlan` aparte de `canGrade`: planificar y calificar son permisos distintos.
      access: {
        level: access.level,
        canGrade: access.canGrade,
        canPlan: access.canPlan,
        ownWorkOnly: access.ownWorkOnly,
        substituteUntil: access.substituteUntil ? access.substituteUntil.toISOString() : null,
      },
      studentCount: students.length,
      students: students.map((student) => {
        const totals = absencesByStudent.get(student.studentId)
        const hundredths = totals?.absenceHundredths ?? 0
        return {
          ...student,
          /** Total en centésimos: 150 = una falta y media. */
          absenceHundredths: hundredths,
          /** Ya formateado, para que la UI no tenga que saber de centésimos. */
          absences: formatAbsenceUnits(hundredths),
          justifiedCount: totals?.justified ?? 0,
          lates: totals?.lates ?? 0,
          hasPhoto: photoIds.has(student.studentId),
          /** Distintivos ADEC/Gen (y EXEN cuando exista el dato). */
          badges: badgesByStudent.get(student.studentId) ?? [],
        }
      }),
    })
  } catch (error) {
    console.error('[gradebook] detail:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

const dayQuerySchema = z.object({
  date: z.string().refine(isYmdDateString, 'Fecha inválida'),
})

const dayMarkSchema = z.object({
  date: z.string().refine(isYmdDateString, 'Fecha inválida'),
  entries: z
    .array(
      z.object({
        studentId: z.string().uuid(),
        status: z.enum(['PRESENT', 'LATE', 'ABSENT']),
        /** `100` = falta, `50` = media falta. Obligatorio si status es ABSENT. */
        absenceWeightHundredths: z.number().int().nullable().optional(),
      }),
    )
    .min(1)
    .max(200),
})

function scopeOfRow(row: NonNullable<GradeBookRow>) {
  return {
    schoolYearId: row.schoolYearId,
    courseOfferingId: row.courseOfferingId,
    subjectId: row.subjectId,
    orientationId: row.orientationId,
    courseOrientationId: row.courseOrientationId,
  }
}

/**
 * ¿Se puede pasar lista ese día desde la libreta? Las mismas reglas que `/me/roll-call`: la lista
 * abre 10 minutos antes de la clase, la ventana del docente (`studentRollCallEditWindowHours`,
 * desde la clase o desde que pasó lista), la planilla cerrada por administración, y administración
 * (`student-attendance.take` con alcance total) sin ventana pero auditada. Antes la libreta dejaba
 * editar cualquier día pasado sin rastro.
 */
async function libretaRollCallPermissions(
  req: any,
  access: { level: string },
  target: { startAt: Date; endAt: Date },
  session: { takenAt?: Date | null; lockedAt?: Date | null } | null,
) {
  const userId = req.user?.id ?? req.user?.sub
  const [scope, settings] = await Promise.all([
    userPermissionScope(userId, 'student-attendance.take', req.user?.role),
    getStudentRollCallSettings(),
  ])
  const permissions = resolveRollCallPermissions({
    scope: scope === 'all' ? 'all' : 'own',
    isAssignedTeacher: access.level === 'OWNER' || access.level === 'SUBSTITUTE',
    occurrenceStartAt: target.startAt,
    occurrenceEndAt: target.endAt,
    takenAt: session?.takenAt ?? null,
    lockedAt: session?.lockedAt ?? null,
    windowHours: settings.editWindowHours,
  })
  return { ...permissions, outsideWindow: !isWithinEditWindow(permissions.editableUntil, null) }
}

/**
 * Planilla diaria de inasistencias de la libreta (estilo Libro del Profesor).
 * Sin ocurrencia de clase → `hasClass: false` (UI: “Lunes S/H”) pero `canMark` si hay evento ancla.
 */
r.get('/:id/absences/day', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return
    const parsed = dayQuerySchema.safeParse(req.query)
    if (!parsed.success) {
      return res.status(400).json({ message: 'Parámetros inválidos', errors: parsed.error.errors })
    }
    const ymd = parsed.data.date
    if (!canResolveRoster(ctx.row)) {
      return res.status(409).json({ message: 'La libreta no tiene grupo resoluble.', code: 'NO_COHORT' })
    }

    const day = await resolveGradeBookDayOccurrence(scopeOfRow(ctx.row), ymd)
    const markTarget = resolveMarkTarget(day, ymd)
    const students = await loadRosterForScope({
      schoolYearId: ctx.row.schoolYearId,
      courseOfferingId: ctx.row.courseOfferingId,
      orientationId: ctx.row.orientationId,
      courseOrientationId: ctx.row.courseOrientationId,
    })

    const absencesByStudent = await loadAbsenceTotals(
      students.map((s) => s.studentId),
      ctx.row.schoolYearId,
      levelOfRow(ctx.row),
    )

    const photoRows = students.length
      ? await prisma.studentPhoto.findMany({
          where: { studentId: { in: students.map((s) => s.studentId) } },
          select: { studentId: true },
        })
      : []
    const photoIds = new Set(photoRows.map((p) => p.studentId))

    let dayByStudent = new Map<
      string,
      { status: string; absenceWeightHundredths: number | null; note: string | null }
    >()
    const eventId = markTarget?.event.id ?? null
    const hasClass = day.kind === 'class'
    let canMark = false
    let markBlockedReason: string | null = null
    let opensAt: string | null = null
    let editableUntil: string | null = null
    let noClassReason: string | null = null

    if (day.kind === 'non_working') {
      noClassReason = day.label
    } else if (day.kind === 'no_class') {
      noClassReason = 'Sin horario'
    }

    if (markTarget) {
      const session = await findSession(markTarget.event.id, ymd)
      const permissions = await libretaRollCallPermissions(req, ctx.access, markTarget, session)
      canMark = permissions.canEdit
      markBlockedReason = permissions.blockedReason
      opensAt = permissions.opensAt.toISOString()
      editableUntil = permissions.editableUntil.toISOString()
      for (const entry of session?.entries ?? []) {
        dayByStudent.set(entry.studentId, {
          status: entry.status,
          absenceWeightHundredths: entry.absenceWeightHundredths,
          note: entry.note,
        })
      }
    }

    return res.json({
      date: ymd,
      hasClass,
      canMark,
      /** Por qué no se puede marcar aunque haya clase: `NOT_STARTED`, `WINDOW_EXPIRED`, `LOCKED` o `NOT_ASSIGNED`. */
      markBlockedReason,
      /** Desde cuándo se puede pasar la lista de ese día. */
      opensAt,
      editableUntil,
      noClassReason,
      eventId,
      canGrade: ctx.access.canGrade,
      students: students.map((student) => {
        const totals = absencesByStudent.get(student.studentId)
        const hundredths = totals?.absenceHundredths ?? 0
        const dayMark = dayByStudent.get(student.studentId) ?? null
        return {
          ...student,
          absenceHundredths: hundredths,
          absences: formatAbsenceUnits(hundredths),
          justifiedCount: totals?.justified ?? 0,
          lates: totals?.lates ?? 0,
          hasPhoto: photoIds.has(student.studentId),
          dayMark,
        }
      }),
    })
  } catch (error) {
    console.error('[gradebook] absences day:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/** Marca inasistencias del día (también en S/H si hay evento ancla del scope). */
r.put('/:id/absences/day', requirePermission('gradebook.grade'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return
    if (!ctx.access.canGrade) {
      return res.status(403).json({ message: GRADE_BLOCK_MESSAGES.NOT_ASSIGNED, code: 'NOT_ASSIGNED' })
    }
    const parsed = dayMarkSchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })
    }

    const ymd = parsed.data.date
    const day = await resolveGradeBookDayOccurrence(scopeOfRow(ctx.row), ymd)
    if (day.kind === 'non_working') {
      return res.status(409).json({
        message: day.label,
        code: 'NON_WORKING_DAY',
      })
    }
    const markTarget = resolveMarkTarget(day, ymd)
    if (!markTarget) {
      return res.status(409).json({
        message: 'No hay clase ni horario de esta libreta para marcar ese día.',
        code: 'NO_OCCURRENCE',
      })
    }

    const permissions = await libretaRollCallPermissions(
      req,
      ctx.access,
      markTarget,
      await findSession(markTarget.event.id, ymd),
    )
    if (!permissions.canEdit) {
      return res.status(409).json({
        message: rollCallBlockedMessage(permissions),
        code: permissions.blockedReason,
        opensAt: permissions.opensAt,
        editableUntil: permissions.editableUntil,
      })
    }

    const roster = await loadRosterForScope({
      schoolYearId: ctx.row.schoolYearId,
      courseOfferingId: ctx.row.courseOfferingId,
      orientationId: ctx.row.orientationId,
      courseOrientationId: ctx.row.courseOrientationId,
    })

    await saveRollCall({
      event: markTarget.event,
      occurrenceYmd: ymd,
      startAt: markTarget.startAt,
      endAt: markTarget.endAt,
      cohort: {
        schoolYearId: ctx.row.schoolYearId,
        courseOfferingId: ctx.row.courseOfferingId,
        orientationId: ctx.row.orientationId,
        courseOrientationId: ctx.row.courseOrientationId,
        subjectId: ctx.row.subjectId,
      },
      roster,
      entries: parsed.data.entries.map((e) => ({
        studentId: e.studentId,
        status: e.status,
        absenceWeightHundredths: dayMarkWeight(e, levelOfRow(ctx.row)),
      })),
      source: 'MANUAL',
      actorUserId: req.user?.id ?? req.user?.sub,
      // Fuera de plazo sólo llega administración, y esa escritura queda auditada.
      actedAsAdmin: permissions.outsideWindow,
      outsideWindow: permissions.outsideWindow,
      req,
    })

    return res.json({ ok: true })
  } catch (error) {
    if (error instanceof RollCallError) {
      return res.status(error.statusCode).json({ message: error.message, code: error.code, details: error.details })
    }
    console.error('[gradebook] absences day put:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/**
 * Hoja del estudiante dentro de la libreta (la "hoja de calificaciones" del liceo).
 *
 * El docente la necesita **al calificar**: adecuaciones, materias que arrastra y cómo llegó al
 * curso son datos que tiene en cuenta para poner la nota. Por eso va acá y no en la ficha
 * académica, que exige alcance ALL y el docente no tiene.
 *
 * Sólo devuelve estudiantes del roster de ESTA libreta: con `gradebook.read` propio, un docente no
 * puede consultar por id a cualquier alumno del liceo.
 */
r.get('/:id/students/:studentId', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res, { substitute: true })
    if (!ctx) return

    const roster = await loadRosterForScope({
      schoolYearId: ctx.row.schoolYearId,
      courseOfferingId: ctx.row.courseOfferingId,
      orientationId: ctx.row.orientationId,
      courseOrientationId: ctx.row.courseOrientationId,
    })
    const inRoster = roster.find((s) => s.studentId === req.params.studentId)
    if (!inRoster) {
      return res.status(403).json({
        message: 'Ese estudiante no pertenece al grupo de esta libreta.',
        code: 'STUDENT_NOT_IN_ROSTER',
      })
    }

    const student = await prisma.student.findUnique({
      where: { id: req.params.studentId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        documentId: true,
        birthDate: true,
        admittedFrom: true,
        liceoAccessNotes: true,
        liceoAccessNotesUpdatedAt: true,
        liceoAccessNotesUpdatedBy: {
          select: { name: true, firstName: true, lastName: true, username: true },
        },
        photo: { select: { mimeType: true, byteSize: true, updatedAt: true } },
        accommodations: {
          select: {
            id: true,
            kind: true,
            summary: true,
            externalUrl: true,
            validFrom: true,
            validUntil: true,
            createdAt: true,
            updatedAt: true,
            teacherSeenAt: true,
            createdBy: { select: { name: true, firstName: true, lastName: true, username: true } },
            updatedBy: { select: { name: true, firstName: true, lastName: true, username: true } },
            teacherSeenBy: { select: { name: true, firstName: true, lastName: true, username: true } },
          },
        },
        pendingSubjects: {
          select: {
            id: true,
            origin: true,
            apeDecember: true,
            apeFebruary: true,
            resolvedAt: true,
            subject: { select: { id: true, name: true } },
            schoolYear: { select: { id: true, code: true } },
          },
        },
        enrollments: {
          select: {
            schoolYearId: true,
            academicResult: true,
            apeReferred: true,
            schoolYear: { select: { code: true } },
          },
        },
      },
    })
    if (!student) return res.status(404).json({ message: 'Estudiante no encontrado' })

    const current = student.enrollments.find((e) => e.schoolYearId === ctx.row.schoolYearId) ?? null
    // "Cómo promovió" es el resultado del ciclo ANTERIOR: el del corriente recién se completa al
    // cerrar el año, así que mirarlo acá mostraría siempre un hueco.
    const currentCode = current?.schoolYear?.code ?? null
    const previous = student.enrollments
      .filter((e) => (currentCode == null ? false : (e.schoolYear?.code ?? 0) < currentCode))
      .sort((a, b) => (b.schoolYear?.code ?? 0) - (a.schoolYear?.code ?? 0))[0] ?? null

    const accommodations = currentAccommodations(student.accommodations)
    const pendingSubjects = unresolvedPendingSubjects(student.pendingSubjects)
    const generalNotes = student.liceoAccessNotes?.trim() || null

    const actorName = (user: {
      name: string | null
      firstName: string | null
      lastName: string | null
      username: string | null
    } | null) => {
      if (!user) return null
      const composed = [user.firstName, user.lastName].filter(Boolean).join(' ').trim()
      return user.name?.trim() || composed || user.username || null
    }

    // Marca lectura del docente: admin ve cuándo se abrió la hoja con la adecuación. Sólo cuenta el
    // docente (titular o suplente): que la abra Dirección, que es quien la carga, no es "visto".
    const viewerId = req.user?.id ?? req.user?.sub ?? null
    const viewerTeaches = ctx.access.level === 'OWNER' || ctx.access.level === 'SUBSTITUTE'
    if (viewerId && viewerTeaches && accommodations.length > 0) {
      const now = new Date()
      await prisma.studentAccommodation.updateMany({
        where: { id: { in: accommodations.map((a) => a.id) } },
        data: { teacherSeenAt: now, teacherSeenByUserId: viewerId },
      })
      for (const row of accommodations) {
        ;(row as any).teacherSeenAt = now
      }
    }

    return res.json({
      student: {
        id: student.id,
        firstName: student.firstName,
        lastName: student.lastName,
        documentId: student.documentId,
        birthDate: student.birthDate ? student.birthDate.toISOString() : null,
        photo: student.photo
          ? {
              mimeType: student.photo.mimeType,
              byteSize: student.photo.byteSize,
              updatedAt: student.photo.updatedAt.toISOString(),
            }
          : null,
      },
      admission: admissionSummary({
        admittedFrom: student.admittedFrom,
        previousResult: previous?.academicResult ?? null,
        previousYearCode: previous?.schoolYear?.code ?? null,
      }),
      apeReferred: current?.apeReferred ?? false,
      pendingSubjects: pendingSubjects.map((row) => ({
        id: row.id,
        subjectName: row.subject?.name ?? '—',
        schoolYearCode: row.schoolYear?.code ?? null,
        origin: row.origin,
        apeDecember: row.apeDecember,
        apeFebruary: row.apeFebruary,
      })),
      accommodations: accommodations.map((row) => ({
        id: row.id,
        kind: row.kind,
        summary: row.summary,
        externalUrl: row.externalUrl,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        createdByName: actorName(row.createdBy),
        updatedByName: actorName(row.updatedBy),
        teacherSeenAt: (row as any).teacherSeenAt
          ? new Date((row as any).teacherSeenAt).toISOString()
          : row.teacherSeenAt?.toISOString() ?? null,
      })),
      /** Observaciones generales (campo admin); alimenta el chip Gen. */
      generalNotes,
      generalNotesMeta: generalNotes
        ? {
            updatedAt: student.liceoAccessNotesUpdatedAt?.toISOString() ?? null,
            updatedByName: actorName(student.liceoAccessNotesUpdatedBy),
          }
        : null,
      badges: badgeCodesForStudent({
        hasAccommodations: accommodations.length > 0,
        hasGeneralNotes: Boolean(generalNotes),
      }),
    })
  } catch (error) {
    console.error('[gradebook] student sheet:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

const studentAbsencesQuerySchema = z.object({
  from: z.string().refine(isYmdDateString, 'Fecha desde inválida').optional(),
  to: z.string().refine(isYmdDateString, 'Fecha hasta inválida').optional(),
})

/**
 * Historial de inasistencias del alumno para el docente (detalle de la sección Inasistencias).
 * Totales del ciclo en todo el liceo; las entradas incluyen peso (1 / 0,5).
 */
r.get('/:id/students/:studentId/absences', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return
    const parsed = studentAbsencesQuerySchema.safeParse(req.query)
    if (!parsed.success) {
      return res.status(400).json({ message: 'Parámetros inválidos', errors: parsed.error.errors })
    }

    const studentId = String(req.params.studentId || '')
    const roster = await loadRosterForScope({
      schoolYearId: ctx.row.schoolYearId,
      courseOfferingId: ctx.row.courseOfferingId,
      orientationId: ctx.row.orientationId,
      courseOrientationId: ctx.row.courseOrientationId,
    })
    const inRoster = roster.find((s) => s.studentId === studentId)
    if (!inRoster) {
      return res.status(403).json({
        message: 'Ese estudiante no pertenece al grupo de esta libreta.',
        code: 'STUDENT_NOT_IN_ROSTER',
      })
    }

    const entries = await prisma.studentAttendanceEntry.findMany({
      where: {
        studentId,
        session: {
          schoolYearId: ctx.row.schoolYearId,
          ...(parsed.data.from || parsed.data.to
            ? {
                occurrenceYmd: {
                  ...(parsed.data.from ? { gte: parsed.data.from } : {}),
                  ...(parsed.data.to ? { lte: parsed.data.to } : {}),
                },
              }
            : {}),
        },
      },
      select: {
        id: true,
        status: true,
        note: true,
        absenceWeightHundredths: true,
        session: {
          select: {
            occurrenceYmd: true,
            startAt: true,
            endAt: true,
            subjectId: true,
            subject: { select: { name: true } },
            event: { select: { title: true } },
          },
        },
      },
      orderBy: { session: { occurrenceYmd: 'desc' } },
    })

    // En EBI y EMS lo que suma es el día (su peor marca), no cada clase: el peso de la marca sólo
    // informa cuánto aportaría si fuera la única del día.
    const byDay = countsByDay(levelOfRow(ctx.row))
    const days = byDay
      ? dayRuleDays(entries.map((e) => ({ ...e, ymd: e.session.occurrenceYmd })))
      : []
    let absenceHundredths = days.reduce((acc, day) => acc + day.hundredths, 0)
    let lates = 0
    let justified = 0
    const mapped = entries.map((entry) => {
      const weight = byDay ? dayRuleMarkWeight(entry.status) : effectiveWeight(entry)
      if (!byDay) absenceHundredths += weight
      if (entry.status === 'LATE') lates += 1
      if (entry.status === 'ABSENT_JUSTIFIED') justified += 1
      const label = absenceMarkLabel(entry.status, weight, byDay)
      return {
        entryId: entry.id,
        status: entry.status,
        absenceWeightHundredths: entry.absenceWeightHundredths,
        weightHundredths: weight,
        label,
        note: entry.note,
        ymd: entry.session.occurrenceYmd,
        startAt: entry.session.startAt,
        endAt: entry.session.endAt,
        subjectId: entry.session.subjectId,
        subject: entry.session.subject?.name ?? null,
        title: entry.session.event?.title ?? null,
      }
    })

    const bySubjectMap = new Map<
      string,
      { subjectId: string | null; subjectName: string; absenceHundredths: number; entries: typeof mapped }
    >()
    for (const row of mapped) {
      if (row.status === 'PRESENT') continue
      const key = row.subjectId ?? 'none'
      const bucket = bySubjectMap.get(key) ?? {
        subjectId: row.subjectId,
        subjectName: row.subject ?? 'Sin asignatura',
        absenceHundredths: 0,
        entries: [],
      }
      // La tarde también suma (media falta), igual que en el acumulado: si no, las materias no
      // sumaban el total que se muestra arriba.
      bucket.absenceHundredths += row.weightHundredths
      bucket.entries.push(row)
      bySubjectMap.set(key, bucket)
    }

    return res.json({
      student: {
        studentId: inRoster.studentId,
        firstName: inRoster.firstName,
        lastName: inRoster.lastName,
        documentId: inRoster.documentId,
        hasPhoto: Boolean(
          await prisma.studentPhoto.findUnique({
            where: { studentId },
            select: { studentId: true },
          }),
        ),
      },
      overall: {
        absenceHundredths,
        absences: formatAbsenceUnits(absenceHundredths),
        lates,
        justifiedCount: justified,
      },
      byDay,
      /** Sólo con la regla del día: cuánto sumó cada día con marcas. */
      days: days.map((day) => ({ ...day, absences: formatAbsenceUnits(day.hundredths) })),
      bySubject: [...bySubjectMap.values()].map((s) => ({
        subjectId: s.subjectId,
        subjectName: s.subjectName,
        absenceHundredths: s.absenceHundredths,
        absences: formatAbsenceUnits(s.absenceHundredths),
        entries: s.entries,
      })),
      entries: mapped,
    })
  } catch (error) {
    console.error('[gradebook] student absences:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})


/**
 * Foto del estudiante, servida desde la libreta.
 *
 * Existe aparte de `GET /admin/students/:id/photo` porque aquélla exige `students.manage`, que es
 * de administración: el docente no la tiene y se quedaría con el recuadro vacío. Acá el control es
 * el mismo que en la hoja — el estudiante tiene que pertenecer al grupo de ESTA libreta.
 */
r.get('/:id/students/:studentId/photo', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res, { substitute: true })
    if (!ctx) return

    const roster = await loadRosterForScope({
      schoolYearId: ctx.row.schoolYearId,
      courseOfferingId: ctx.row.courseOfferingId,
      orientationId: ctx.row.orientationId,
      courseOrientationId: ctx.row.courseOrientationId,
    })
    if (!roster.some((s) => s.studentId === req.params.studentId)) {
      return res.status(403).json({ code: 'STUDENT_NOT_IN_ROSTER', message: 'Ese estudiante no es de este grupo.' })
    }

    const photo = await (prisma as any).studentPhoto.findUnique({
      where: { studentId: req.params.studentId },
    })
    if (!photo) return res.status(404).json({ message: 'El estudiante no tiene foto' })

    const etag = photoETag(photo.updatedAt, photo.byteSize)
    res.setHeader('ETag', etag)
    res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate')
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Disposition', 'inline')
    if (req.headers['if-none-match'] === etag) return res.status(304).end()

    res.setHeader('Content-Type', photo.mimeType)
    return res.send(photo.bytes)
  } catch (error) {
    console.error('[gradebook] student photo:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})


// ─── Evaluaciones y calificaciones (RF-040 a RF-043) ────────────────────────

const ymdSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida')

const assessmentSchema = z.object({
  periodId: z.string().uuid(),
  date: ymdSchema,
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).nullish(),
  activityTypeId: z.string().uuid().nullish(),
  gradingScaleId: z.string().uuid(),
  notes: z.string().trim().max(2000).nullish(),
})

const assessmentUpdateSchema = assessmentSchema.partial()

/**
 * Al crear se dice de quién es: la carta del alumno crea notas sueltas (`INDIVIDUAL`), la planilla
 * evaluaciones del grupo. No se cambia después: el control cuenta distinto unas y otras.
 */
const assessmentCreateSchema = assessmentSchema.extend({
  scope: z.enum(['GROUP', 'INDIVIDUAL']).default('GROUP'),
})

const gradeEntrySchema = z.object({
  studentId: z.string().uuid(),
  valueHundredths: z.number().int().nullish(),
  scaleLevelId: z.string().uuid().nullish(),
  isAbsent: z.boolean().optional(),
  comment: z.string().trim().max(500).nullish(),
})

const saveGradesSchema = z.object({
  entries: z.array(gradeEntrySchema).min(1).max(200),
  reason: z.string().trim().max(500).nullish(),
})

/** Día civil a mediodía UTC: en UTC-3 un `T00:00Z` se lee como el día anterior. */
function parseYmd(value: string): Date {
  return new Date(`${value}T12:00:00.000Z`)
}

function serializeAssessment(row: any) {
  return {
    id: row.id,
    periodId: row.periodId,
    period: row.period ? { id: row.period.id, name: row.period.name, code: row.period.code } : null,
    date: row.date.toISOString().slice(0, 10),
    title: row.title,
    description: row.description,
    activityType: row.activityType
      ? {
          id: row.activityType.id,
          code: row.activityType.code,
          name: row.activityType.name,
          category: row.activityType.category,
        }
      : null,
    gradingScale: row.gradingScale
      ? {
          id: row.gradingScale.id,
          name: row.gradingScale.name,
          kind: row.gradingScale.kind,
          decimals: row.gradingScale.decimals,
          minValueHundredths: row.gradingScale.minValueHundredths,
          maxValueHundredths: row.gradingScale.maxValueHundredths,
          levels: row.gradingScale.levels ?? [],
        }
      : null,
    notes: row.notes,
    source: row.source,
    scope: row.scope ?? 'GROUP',
    gradedCount: row._count?.grades ?? 0,
  }
}

const ASSESSMENT_INCLUDE = {
  period: { select: { id: true, name: true, code: true } },
  activityType: { select: { id: true, code: true, name: true, category: true } },
  gradingScale: { include: { levels: { orderBy: { sortOrder: 'asc' as const } } } },
  _count: { select: { grades: true } },
}

/** Evaluaciones de la libreta, opcionalmente filtradas por período. */
r.get('/:id/assessments', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res, { substitute: true })
    if (!ctx) return

    const periodId = typeof req.query.periodId === 'string' ? req.query.periodId : undefined
    const rows = await prisma.assessment.findMany({
      where: {
        gradeBookId: ctx.row.id,
        deletedAt: null,
        ...(periodId ? { periodId } : {}),
        ...ownWorkFilter(ctx.access, req),
      },
      include: ASSESSMENT_INCLUDE,
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    })
    return res.json({ data: rows.map(serializeAssessment) })
  } catch (error) {
    console.error('[gradebook] assessments list:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/** Para el suplente, sólo las evaluaciones que creó él. Para el resto, ningún filtro. */
function ownWorkFilter(access: GradeBookAccess, req: any): { createdByUserId?: string } {
  return access.ownWorkOnly ? { createdByUserId: req.user?.id ?? req.user?.sub } : {}
}

/**
 * Quiénes cubrieron clases de esta libreta: las notas que cargaron se marcan "Suplente" en la vista
 * del titular.
 */
async function substituteIdsOf(row: NonNullable<GradeBookRow>): Promise<Set<string>> {
  const rows = await prisma.substitution.findMany({
    where: { event: substitutionScopeWhere(row) },
    select: { substituteUserId: true },
    distinct: ['substituteUserId'],
  })
  return new Set(rows.map((r) => r.substituteUserId))
}

function personName(user: { name: string | null; firstName: string | null; lastName: string | null } | null): string | null {
  if (!user) return null
  return user.name || [user.firstName, user.lastName].filter(Boolean).join(' ') || null
}

/**
 * Tablero alumno-first de Evaluaciones: todas las calificaciones de la libreta con tipo
 * de actividad, para armar las cartas por estudiante sin N+1 al cliente.
 *
 * Al suplente le llegan sólo sus evaluaciones y nada de C, R ni juicios: lo del titular no se le
 * muestra. Al titular, cada evaluación dice quién la cargó y si fue un suplente.
 */
r.get('/:id/grades-board', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res, { substitute: true })
    if (!ctx) return

    const ownOnly = ownWorkFilter(ctx.access, req)
    const level = (ctx.row as any).courseOffering?.course?.level ?? null
    const [assessments, grades, periods, states, substituteIds, apeGroups] = await Promise.all([
      prisma.assessment.findMany({
        where: { gradeBookId: ctx.row.id, deletedAt: null, ...ownOnly },
        select: {
          id: true,
          periodId: true,
          date: true,
          title: true,
          scope: true,
          source: true,
          createdBy: { select: { id: true, name: true, firstName: true, lastName: true } },
          activityType: { select: { id: true, code: true, name: true, category: true } },
          gradingScale: {
            select: { id: true, name: true, kind: true, decimals: true, minValueHundredths: true, maxValueHundredths: true },
          },
          period: { select: { id: true, name: true, code: true, sortOrder: true } },
        },
        orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      }),
      prisma.assessmentGrade.findMany({
        where: { assessment: { gradeBookId: ctx.row.id, deletedAt: null, ...ownOnly } },
        select: {
          assessmentId: true,
          studentId: true,
          valueHundredths: true,
          isAbsent: true,
          comment: true,
          gradedAt: true,
          gradedBy: { select: { name: true, firstName: true, lastName: true } },
          moodlePushStatus: true,
          moodlePushMessage: true,
        },
      }),
      prisma.academicPeriod.findMany({
        where: { schoolYearId: ctx.row.schoolYearId, isActive: true, ...(level ? { level } : {}) },
        select: { id: true, startsOn: true },
      }),
      // C (conducta), R (rendimiento) y el texto de cada período: la carta los muestra en el mismo bloque que las notas,
      // como la planilla, sin pedir alumno por alumno.
      prisma.gradeBookPeriod.findMany({
        where: { gradeBookId: ctx.row.id },
        select: {
          periodId: true,
          status: true,
          grades: {
            select: {
              studentId: true,
              valueHundredths: true,
              meetingValueHundredths: true,
              conductValueHundredths: true,
              conceptualJudgement: true,
            },
          },
        },
      }),
      ctx.access.ownWorkOnly ? Promise.resolve(new Set<string>()) : substituteIdsOf(ctx.row),
      // Quiénes van a cada APE, con la R que traían: eso es del titular, al suplente no se le manda.
      ctx.access.ownWorkOnly
        ? Promise.resolve({})
        : apeOrWholeGroup({}, () => loadApeGroups({ ...scopeOfRow(ctx.row), id: ctx.row.id, level })),
    ])

    const todayYmd = todayUruguayYmd()
    const statusByPeriod = new Map(states.map((state) => [state.periodId, state.status]))
    // Lo mismo que se chequea al escribir: la pantalla no ofrece editar lo que después falla.
    const writer = ctx.access.canGrade ? await gradeWriter(req, ctx) : null
    const writeOf = (row: { date: Date; periodId: string }) => {
      if (!writer) return { canEdit: false, blockedReason: 'NOT_ASSIGNED' as const, editableUntil: null }
      const permissions = assessmentWritePermissions({
        ...writer,
        assessmentDate: row.date,
        periodStatus: (statusByPeriod.get(row.periodId) as 'OPEN' | 'CLOSED' | 'REOPENED' | undefined) ?? null,
      })
      return { canEdit: permissions.canEdit, blockedReason: permissions.blockedReason, editableUntil: permissions.editableUntil.toISOString() }
    }

    return res.json({
      // Días que el docente tiene para editar una evaluación desde su fecha; `null` si no la corrige
      // nadie fuera de plazo (administración sí puede: `canWriteOutsideWindow`).
      editWindowDays: writer?.windowDays ?? null,
      canWriteOutsideWindow: writer?.canManage ?? false,
      // Por período de APE: las planillas abren con los que van. Sólo es para mostrar.
      apeGroups,
      periodStates: periods.map((period) => {
        const status = statusByPeriod.get(period.id) ?? 'OPEN'
        return {
          periodId: period.id,
          status,
          canEdit: canEditStudentClosurePeriod({
            canGrade: ctx.access.canGrade,
            periodStatus: status,
            gradeBookStatus: ctx.row.status,
            startsOn: period.startsOn,
            todayYmd,
          }),
        }
      }),
      // C, R y juicios son del titular: al suplente no se le mandan.
      periodGrades: ctx.access.ownWorkOnly
        ? []
        : states.flatMap((state) => state.grades.map((grade) => ({ periodId: state.periodId, ...grade }))),
      assessments: assessments.map((row) => ({
        id: row.id,
        periodId: row.periodId,
        period: row.period,
        date: row.date.toISOString().slice(0, 10),
        title: row.title,
        scope: row.scope,
        // `MOODLE_IMPORT`: vino de Moodle, y corregir una nota la pasa también a Moodle.
        source: row.source,
        activityType: row.activityType,
        gradingScale: row.gradingScale,
        ...writeOf(row),
        author: row.createdBy
          ? {
              id: row.createdBy.id,
              name: personName(row.createdBy),
              // Lo cargó alguien que no es el titular y cubrió clases de esta libreta.
              isSubstitute: row.createdBy.id !== ctx.row.teacherUserId && substituteIds.has(row.createdBy.id),
            }
          : null,
      })),
      grades: grades.map((row) => ({
        assessmentId: row.assessmentId,
        studentId: row.studentId,
        valueHundredths: row.valueHundredths,
        isAbsent: row.isAbsent,
        comment: row.comment,
        gradedAt: row.gradedAt.toISOString(),
        gradedByName:
          row.gradedBy?.name ||
          [row.gradedBy?.firstName, row.gradedBy?.lastName].filter(Boolean).join(' ') ||
          null,
        // Sólo en las importadas que se corrigieron acá: si la corrección ya está en Moodle.
        moodlePush: row.moodlePushStatus ? { status: row.moodlePushStatus, message: row.moodlePushMessage } : null,
      })),
    })
  } catch (error) {
    console.error('[gradebook] grades-board:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/**
 * Inasistencias de cada alumno en esta asignatura, del año y por período, para la carta del
 * docente. No son las faltas oficiales (del liceo y por día): ver `subject-attendance.ts`.
 * Cerrada al suplente, como todo lo que no son sus notas.
 */
r.get('/:id/subject-attendance', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return
    const students = canResolveRoster(ctx.row)
      ? await loadRosterForScope({
          schoolYearId: ctx.row.schoolYearId,
          courseOfferingId: ctx.row.courseOfferingId,
          orientationId: ctx.row.orientationId,
          courseOrientationId: ctx.row.courseOrientationId,
        })
      : []
    const attendance = await loadSubjectAttendance(
      scopeOfRow(ctx.row),
      levelOfRow(ctx.row),
      students.map((s) => s.studentId),
    )
    return res.json({ students: attendance })
  } catch (error) {
    console.error('[gradebook] subject-attendance:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

type PeriodFitError = { message: string; code: 'PERIOD_MISMATCH' | 'PERIOD_NOT_GRADABLE' }

/**
 * El período tiene que pertenecer al ciclo y al nivel de la libreta, y admitir evaluaciones: en
 * una entrega o en el diagnóstico no se cargan notas sueltas, como en la planilla.
 */
async function assertPeriodFitsGradeBook(periodId: string, row: any): Promise<PeriodFitError | null> {
  const period = await prisma.academicPeriod.findUnique({
    where: { id: periodId },
    select: { schoolYearId: true, level: true, isActive: true, kind: true },
  })
  const mismatch = (message: string): PeriodFitError => ({ message, code: 'PERIOD_MISMATCH' })
  if (!period) return mismatch('El período no existe.')
  if (!period.isActive) return mismatch('El período está desactivado.')
  if (period.schoolYearId !== row.schoolYearId) return mismatch('El período es de otro ciclo lectivo.')
  const level = row.courseOffering?.course?.level ?? null
  if (level && period.level !== level) return mismatch(`El período no corresponde a ${level}.`)
  if (!acceptsAssessments(period.kind ?? 'TRAMO')) {
    return {
      message: 'En este período no se cargan evaluaciones: es una entrega o el diagnóstico.',
      code: 'PERIOD_NOT_GRADABLE',
    }
  }
  return null
}

r.post('/:id/assessments', requirePermission('gradebook.grade'), async (req: any, res) => {
  const parsed = assessmentCreateSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })

  try {
    // El suplente agrega sus notas: la evaluación queda a su nombre (`createdByUserId`).
    const ctx = await loadContext(req, res, { substitute: true })
    if (!ctx) return
    if (!ctx.access.canGrade) {
      return res.status(403).json({ message: GRADE_BLOCK_MESSAGES.NOT_ASSIGNED, code: 'NOT_ASSIGNED' })
    }

    const d = parsed.data
    const periodError = await assertPeriodFitsGradeBook(d.periodId, ctx.row)
    if (periodError) return res.status(400).json(periodError)
    // Lo mismo que se chequea al cargar las notas: sin esto se creaba la evaluación en un período
    // cerrado o fuera de plazo y después no se le podía poner ninguna nota.
    const periodState = await prisma.gradeBookPeriod.findUnique({
      where: { gradeBookId_periodId: { gradeBookId: ctx.row.id, periodId: d.periodId } },
      select: { status: true },
    })
    const permissions = assessmentWritePermissions({
      ...(await gradeWriter(req, ctx)),
      assessmentDate: parseYmd(d.date),
      periodStatus: periodState?.status ?? null,
    })
    if (!permissions.canEdit) {
      const reason = permissions.blockedReason!
      return res.status(403).json({ message: GRADE_BLOCK_MESSAGES[reason], code: reason })
    }

    const created = await prisma.assessment.create({
      data: {
        gradeBookId: ctx.row.id,
        periodId: d.periodId,
        date: parseYmd(d.date),
        title: d.title,
        description: d.description ?? null,
        activityTypeId: d.activityTypeId ?? null,
        gradingScaleId: d.gradingScaleId,
        notes: d.notes ?? null,
        scope: d.scope ?? 'GROUP',
        createdByUserId: req.user?.id ?? req.user?.sub,
      },
      include: ASSESSMENT_INCLUDE,
    })

    recordAuditEvent({
      action: AuditAction.ASSESSMENT_CREATED,
      actorUserId: req.user?.id ?? req.user?.sub ?? null,
      req,
      entityType: 'Assessment',
      entityId: created.id,
      metadata: { gradeBookId: ctx.row.id, title: created.title } as never,
    })
    return res.status(201).json({ data: serializeAssessment(created) })
  } catch (error) {
    console.error('[gradebook] assessment create:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/**
 * Carga la evaluación y resuelve si quien pide puede escribirla.
 * Responde el error por su cuenta y devuelve `null`.
 */
async function loadAssessmentContext(req: any, res: any) {
  const ctx = await loadContext(req, res, { substitute: true })
  if (!ctx) return null

  // Para el suplente, una evaluación del titular no existe: ni la ve ni la toca.
  const assessment = await prisma.assessment.findFirst({
    where: { id: req.params.assessmentId, gradeBookId: ctx.row.id, deletedAt: null, ...ownWorkFilter(ctx.access, req) },
    include: ASSESSMENT_INCLUDE,
  })
  if (!assessment) {
    res.status(404).json({ message: 'Evaluación no encontrada' })
    return null
  }

  const userId = req.user?.id ?? req.user?.sub
  const writer = await gradeWriter(req, ctx)
  // Un período cerrado congela sus evaluaciones: si no, se podría cambiar una nota parcial
  // después del cierre y el cierre dejaría de significar algo. Manda sobre la ventana de edición.
  const gradeBookPeriod = await prisma.gradeBookPeriod.findUnique({
    where: { gradeBookId_periodId: { gradeBookId: ctx.row.id, periodId: assessment.periodId } },
    select: { status: true },
  })
  const permissions = assessmentWritePermissions({
    ...writer,
    assessmentDate: assessment.date,
    periodStatus: gradeBookPeriod?.status ?? null,
  })

  return { ...ctx, assessment, permissions, userId }
}

/** Quién escribe y con qué plazo: lo que no depende de cada evaluación, resuelto una vez. */
async function gradeWriter(req: any, ctx: any) {
  const userId = req.user?.id ?? req.user?.sub
  const [gradeScope, manageScope, settings] = await Promise.all([
    userPermissionScope(userId, 'gradebook.grade', req.user?.role),
    userPermissionScope(userId, 'gradebook.manage', req.user?.role),
    getGradeBookSettings(),
  ])
  return {
    gradeScope,
    canManage: manageScope !== null,
    isResponsible: ctx.access.level === 'OWNER' || ctx.access.level === 'SUBSTITUTE',
    windowDays: settings.editWindowDays,
    gradeBookStatus: ctx.row.status as 'ACTIVE' | 'ARCHIVED',
  }
}

/** Por qué no se la puede mover ahí: lo que está bloqueado es el destino, no la evaluación. */
const MOVE_BLOCK_MESSAGES: Record<GradeBlockReason, string> = {
  ...GRADE_BLOCK_MESSAGES,
  PERIOD_CLOSED: 'Ese período está cerrado: la evaluación no se puede pasar ahí.',
  WINDOW_EXPIRED: 'Ya pasó el plazo para cargar notas de esa fecha.',
}

/**
 * Cambiarle el tramo o la fecha es ponerla en otro lado, y vale lo mismo que crearla ahí: en un
 * tramo cerrado cambiaría un boletín ya cerrado, y con una fecha fuera de plazo quedaría sin poder
 * editarse. `null` si no se mueve o si el destino está abierto.
 */
async function movedAssessmentBlock(
  req: any,
  ctx: any,
  change: { periodId?: string; date?: string },
): Promise<GradeBlockReason | null> {
  const periodId = change.periodId ?? ctx.assessment.periodId
  const currentYmd = ctx.assessment.date.toISOString().slice(0, 10)
  const ymd = change.date ?? currentYmd
  if (periodId === ctx.assessment.periodId && ymd === currentYmd) return null
  const [writer, state] = await Promise.all([
    gradeWriter(req, ctx),
    prisma.gradeBookPeriod.findUnique({
      where: { gradeBookId_periodId: { gradeBookId: ctx.row.id, periodId } },
      select: { status: true },
    }),
  ])
  return assessmentWritePermissions({ ...writer, assessmentDate: parseYmd(ymd), periodStatus: state?.status ?? null }).blockedReason
}

r.patch('/:id/assessments/:assessmentId', requirePermission('gradebook.grade'), async (req: any, res) => {
  const parsed = assessmentUpdateSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })

  try {
    const ctx = await loadAssessmentContext(req, res)
    if (!ctx) return
    if (!ctx.permissions.canEdit) {
      const reason = ctx.permissions.blockedReason!
      return res.status(403).json({ message: GRADE_BLOCK_MESSAGES[reason], code: reason })
    }

    const d = parsed.data
    if (d.periodId) {
      const periodError = await assertPeriodFitsGradeBook(d.periodId, ctx.row)
      if (periodError) return res.status(400).json(periodError)
    }
    const targetBlock = await movedAssessmentBlock(req, ctx, d)
    if (targetBlock) return res.status(403).json({ message: MOVE_BLOCK_MESSAGES[targetBlock], code: targetBlock })

    // La edición y su antes/después van juntos: mover de tramo o cambiar la escala cambia en qué
    // boletín cuentan las notas y cómo se leen (`services/gradebook/assessment-history.ts`).
    const { updated, changedFields } = await prisma.$transaction(async (tx) => {
      const before =
        (await tx.assessment.findUnique({ where: { id: ctx.assessment.id }, select: ASSESSMENT_SNAPSHOT_SELECT })) ??
        ctx.assessment
      const row = await tx.assessment.update({
        where: { id: ctx.assessment.id },
        data: {
          ...(d.periodId === undefined ? {} : { periodId: d.periodId }),
          ...(d.date === undefined ? {} : { date: parseYmd(d.date) }),
          ...(d.title === undefined ? {} : { title: d.title }),
          ...(d.description === undefined ? {} : { description: d.description ?? null }),
          ...(d.activityTypeId === undefined ? {} : { activityTypeId: d.activityTypeId ?? null }),
          ...(d.gradingScaleId === undefined ? {} : { gradingScaleId: d.gradingScaleId }),
          ...(d.notes === undefined ? {} : { notes: d.notes ?? null }),
        },
        include: ASSESSMENT_INCLUDE,
      })
      const fields = await recordAssessmentRevision(tx, {
        assessmentId: row.id,
        before,
        after: row,
        origin: ctx.permissions.outsideWindow ? 'ADMIN_CORRECTION' : 'TEACHER',
        actorUserId: ctx.userId ?? null,
      })
      return { updated: row, changedFields: fields }
    })

    await auditGradeWrite(req, ctx.permissions.outsideWindow, {
      action: AuditAction.ASSESSMENT_UPDATED,
      entityId: updated.id,
      // Sólo los nombres de los campos: los valores quedan en el historial de la evaluación.
      metadata: { gradeBookId: ctx.row.id, outsideWindow: ctx.permissions.outsideWindow, changedFields },
    })
    return res.json({ data: serializeAssessment(updated) })
  } catch (error) {
    console.error('[gradebook] assessment update:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/** Baja lógica: una evaluación con notas cargadas no se destruye (§6.2). */
r.delete('/:id/assessments/:assessmentId', requirePermission('gradebook.grade'), async (req: any, res) => {
  try {
    const ctx = await loadAssessmentContext(req, res)
    if (!ctx) return
    if (!ctx.permissions.canEdit) {
      const reason = ctx.permissions.blockedReason!
      return res.status(403).json({ message: GRADE_BLOCK_MESSAGES[reason], code: reason })
    }

    await prisma.assessment.update({
      where: { id: ctx.assessment.id },
      data: { deletedAt: new Date() },
    })
    await auditGradeWrite(req, true, {
      action: AuditAction.ASSESSMENT_DELETED,
      entityId: ctx.assessment.id,
      metadata: { gradeBookId: ctx.row.id, title: ctx.assessment.title },
    })
    return res.json({ ok: true, deleted: true })
  } catch (error) {
    console.error('[gradebook] assessment delete:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/** Motivo de la revisión que deja el borrado de una nota; el historial lo rotula "borrada". */

/**
 * Quita la calificación de un alumno en una evaluación (vista carta / detalle).
 * Si no quedan notas, da de baja lógica la evaluación.
 */
r.delete(
  '/:id/assessments/:assessmentId/grades/:studentId',
  requirePermission('gradebook.grade'),
  async (req: any, res) => {
    try {
      const ctx = await loadAssessmentContext(req, res)
      if (!ctx) return
      if (!ctx.permissions.canEdit) {
        const reason = ctx.permissions.blockedReason!
        return res.status(403).json({ message: GRADE_BLOCK_MESSAGES[reason], code: reason })
      }

      const studentId = String(req.params.studentId || '')
      const existing = await prisma.assessmentGrade.findUnique({
        where: { assessmentId_studentId: { assessmentId: ctx.assessment.id, studentId } },
        select: { id: true, valueHundredths: true, scaleLevelId: true, isAbsent: true, comment: true },
      })
      if (!existing) return res.status(404).json({ message: 'Calificación no encontrada' })

      // El borrado queda en el historial: la revisión sobrevive a la nota (§6.2).
      const assessmentDeleted = await prisma.$transaction(async (tx) => {
        await tx.gradeRevision.create({
          data: {
            assessmentGradeId: existing.id,
            assessmentId: ctx.assessment.id,
            studentId,
            previousValueHundredths: existing.valueHundredths,
            newValueHundredths: null,
            previousScaleLevelId: existing.scaleLevelId,
            newScaleLevelId: null,
            previousIsAbsent: existing.isAbsent,
            newIsAbsent: false,
            // El comentario se va con la nota: queda en la revisión.
            commentChanged: existing.comment != null,
            previousComment: existing.comment ?? null,
            reason: GRADE_DELETED_REASON,
            origin: ctx.permissions.outsideWindow ? 'ADMIN_CORRECTION' : 'TEACHER',
            changedByUserId: ctx.userId ?? null,
          },
        })
        await tx.assessmentGrade.delete({ where: { id: existing.id } })
        const remaining = await tx.assessmentGrade.count({ where: { assessmentId: ctx.assessment.id } })
        if (remaining > 0) return false
        await tx.assessment.update({ where: { id: ctx.assessment.id }, data: { deletedAt: new Date() } })
        return true
      })

      await auditGradeWrite(req, true, {
        action: assessmentDeleted ? AuditAction.ASSESSMENT_DELETED : AuditAction.ASSESSMENT_UPDATED,
        entityId: ctx.assessment.id,
        metadata: {
          gradeBookId: ctx.row.id,
          studentId,
          gradeRemoved: true,
          previousValueHundredths: existing.valueHundredths,
          previousIsAbsent: existing.isAbsent,
          assessmentDeleted,
        },
      })
      return res.json({ ok: true, assessmentDeleted })
    } catch (error) {
      console.error('[gradebook] grade delete:', error)
      return res.status(500).json({ message: 'Error interno del servidor' })
    }
  },
)

/**
 * Auditoría de una escritura de la libreta.
 *
 * Fuera de plazo (o al dar de baja) se **espera** el write: es la misma regla que el pase de lista
 * —cuando la acción es excepcional, la trazabilidad no puede ser fire-and-forget.
 */
async function auditGradeWrite(
  req: any,
  guaranteed: boolean,
  input: { action: AuditAction; entityId: string; metadata: Record<string, unknown> },
) {
  const payload = {
    action: input.action,
    actorUserId: req.user?.id ?? req.user?.sub ?? null,
    req,
    entityType: 'Assessment',
    entityId: input.entityId,
    metadata: input.metadata as never,
  }
  if (guaranteed) await recordAuditEventNow(payload)
  else recordAuditEvent(payload)
}

/** Quiénes van a la APE de esta evaluación, o `null` si no es de una APE (o la mira un suplente). */
async function loadAssessmentApe(ctx: any) {
  const period = ctx.assessment.period
  if (ctx.access.ownWorkOnly || !period || !isApePeriod(period)) return null
  const level = ctx.row.courseOffering?.course?.level ?? null
  return apeOrWholeGroup(null, async () => {
    const groups = await loadApeGroups({ ...scopeOfRow(ctx.row), id: ctx.row.id, level })
    return groups[period.id] ?? null
  })
}

/** Planilla de la evaluación: cohorte + lo ya cargado (RF-043). */
r.get('/:id/assessments/:assessmentId/grades', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadAssessmentContext(req, res)
    if (!ctx) return

    const [students, grades, ape] = await Promise.all([
      loadRosterForScope({
        schoolYearId: ctx.row.schoolYearId,
        courseOfferingId: ctx.row.courseOfferingId,
        orientationId: ctx.row.orientationId,
        courseOrientationId: ctx.row.courseOrientationId,
      }),
      prisma.assessmentGrade.findMany({
        where: { assessmentId: ctx.assessment.id },
        select: {
          studentId: true,
          valueHundredths: true,
          scaleLevelId: true,
          isAbsent: true,
          comment: true,
          gradedAt: true,
        },
      }),
      loadAssessmentApe(ctx),
    ])

    return res.json({
      assessment: serializeAssessment(ctx.assessment),
      permissions: {
        canEdit: ctx.permissions.canEdit,
        blockedReason: ctx.permissions.blockedReason,
        editableUntil: ctx.permissions.editableUntil.toISOString(),
        outsideWindow: ctx.permissions.outsideWindow,
      },
      // En una APE la planilla abre con los que van; sólo es para mostrar.
      ape,
      students,
      grades,
    })
  } catch (error) {
    console.error('[gradebook] grades list:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

r.put('/:id/assessments/:assessmentId/grades', requirePermission('gradebook.grade'), async (req: any, res) => {
  const parsed = saveGradesSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })

  try {
    const ctx = await loadAssessmentContext(req, res)
    if (!ctx) return
    if (!ctx.permissions.canEdit) {
      const reason = ctx.permissions.blockedReason!
      return res.status(403).json({ message: GRADE_BLOCK_MESSAGES[reason], code: reason })
    }

    const roster = await loadRosterForScope({
      schoolYearId: ctx.row.schoolYearId,
      courseOfferingId: ctx.row.courseOfferingId,
      orientationId: ctx.row.orientationId,
      courseOrientationId: ctx.row.courseOrientationId,
    })

    const scale = ctx.assessment.gradingScale
    // Se arman explícitas y no con spread: con `strict: false` la inferencia de zod marca todas
    // las claves como opcionales (ver la nota en `admin-academic-config.ts`).
    const entries = (parsed.data.entries ?? []).map((e) => ({
      studentId: e.studentId,
      valueHundredths: e.valueHundredths ?? null,
      scaleLevelId: e.scaleLevelId ?? null,
      isAbsent: e.isAbsent ?? false,
      comment: e.comment ?? null,
    }))

    const result = await saveGrades({
      assessmentId: ctx.assessment.id,
      entries,
      roster,
      scale: {
        id: scale.id,
        kind: scale.kind,
        minValueHundredths: scale.minValueHundredths,
        maxValueHundredths: scale.maxValueHundredths,
        levels: scale.levels,
      },
      actorUserId: ctx.userId,
      // El origen distingue la carga del docente de la corrección de administración, que es lo
      // que después permite auditar "quién cambió esta nota y por qué".
      origin: ctx.permissions.outsideWindow ? 'ADMIN_CORRECTION' : 'TEACHER',
      reason: parsed.data.reason ?? null,
    })

    await auditGradeWrite(req, ctx.permissions.outsideWindow, {
      action: result.revisions > 0 ? AuditAction.GRADE_UPDATED : AuditAction.GRADE_ENTERED,
      entityId: ctx.assessment.id,
      metadata: { gradeBookId: ctx.row.id, ...result, outsideWindow: ctx.permissions.outsideWindow },
    })
    return res.json({ data: result })
  } catch (error) {
    if (error instanceof GradingError) {
      return res.status(error.httpStatus).json({ message: error.message, code: error.code, detail: error.details })
    }
    console.error('[gradebook] grades save:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/**
 * Opciones para armar una evaluación: períodos del ciclo y nivel de la libreta, escalas activas y
 * tipos de actividad disponibles.
 *
 * `periodScale` es la escala del nivel (1–10 en ciclo básico, 1–12 en bachillerato): con ella se
 * ponen C, R y las notas nuevas. Antes el cliente buscaba una escala llamada "1 a 10" y en
 * bachillerato no se podía poner 11 ni 12. `conduct` trae las opciones de la escala de conducta.
 *
 * Existe porque el docente **no** puede pegarle a `/admin/academic-config` (eso exige
 * `academic-config.manage`). Acá todo viene ya acotado a la libreta, así que no hace falta que el
 * cliente filtre ni que se le abra la parametrización entera.
 */
r.get('/:id/options', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res, { substitute: true })
    if (!ctx) return

    const level = (ctx.row as any).courseOffering?.course?.level ?? null
    const userId = req.user?.id ?? req.user?.sub

    const [periods, scales, activityTypes, periodScale, conduct] = await Promise.all([
      prisma.academicPeriod.findMany({
        where: { schoolYearId: ctx.row.schoolYearId, isActive: true, ...(level ? { level } : {}) },
        orderBy: { sortOrder: 'asc' },
        select: {
          id: true,
          code: true,
          name: true,
          kind: true,
          startsOn: true,
          endsOn: true,
          requiresConceptualJudgement: true,
          requiresGeneralGrade: true,
          isMeeting: true,
          judgementLabel: true,
        },
      }),
      prisma.gradingScale.findMany({
        where: { isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        include: { levels: { orderBy: { sortOrder: 'asc' } } },
      }),
      // Los globales del catálogo más los propios del docente (RF-041).
      prisma.activityType.findMany({
        where: {
          isActive: true,
          OR: [{ scope: 'GLOBAL' }, { scope: 'TEACHER', ownerUserId: userId }],
        },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, code: true, name: true, scope: true, category: true },
      }),
      loadPeriodScale(ctx.row),
      conductScale(),
    ])

    return res.json({
      periods: periods.map((period) => ({
        ...period,
        startsOn: serializeYmd(period.startsOn),
        endsOn: serializeYmd(period.endsOn),
      })),
      scales,
      activityTypes,
      periodScale,
      conduct: conduct ? conductOptions(conduct.levels) : [],
    })
  } catch (error) {
    console.error('[gradebook] options:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

// ─── Cierre de período y juicio conceptual (RF-051, RF-052, RF-053) ─────────

const periodGradeEntrySchema = z.object({
  studentId: z.string().uuid(),
  /** Calificación vieja del docente (antes de C = conducta). Se acepta por compatibilidad; ya no se carga. */
  valueHundredths: z.number().int().nullish(),
  /** R: el rendimiento del período, la nota oficial. */
  meetingValueHundredths: z.number().int().nullish(),
  conceptualJudgement: z.string().trim().max(2000).nullish(),
  /** C: la conducta en esta asignatura, sobre la escala de conducta. */
  conductValueHundredths: z.number().int().nullish(),
})

const savePeriodGradesSchema = z.object({
  entries: z.array(periodGradeEntrySchema).min(1).max(200),
})

const reopenSchema = z.object({
  reason: z.string().trim().min(3).max(500),
})

/**
 * Carga (o crea al vuelo) el estado del período dentro de la libreta.
 *
 * Se materializa recién cuando alguien lo mira: pre-crear una fila por cada período de cada
 * libreta llenaría la tabla de filas OPEN que nunca se usan.
 */
async function ensureGradeBookPeriod(gradeBookId: string, periodId: string) {
  const existing = await prisma.gradeBookPeriod.findUnique({
    where: { gradeBookId_periodId: { gradeBookId, periodId } },
  })
  if (existing) return existing
  return prisma.gradeBookPeriod.create({ data: { gradeBookId, periodId } })
}

/** Estado de todos los períodos de la libreta, con su avance. */
r.get('/:id/periods', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return

    const level = (ctx.row as any).courseOffering?.course?.level ?? null
    const [periods, states, counts] = await Promise.all([
      prisma.academicPeriod.findMany({
        where: { schoolYearId: ctx.row.schoolYearId, isActive: true, ...(level ? { level } : {}) },
        orderBy: { sortOrder: 'asc' },
      }),
      prisma.gradeBookPeriod.findMany({
        where: { gradeBookId: ctx.row.id },
        include: { _count: { select: { grades: true } } },
      }),
      prisma.assessment.groupBy({
        by: ['periodId'],
        where: { gradeBookId: ctx.row.id, deletedAt: null },
        _count: { _all: true },
      }),
    ])

    const stateByPeriod = new Map(states.map((row) => [row.periodId, row]))
    const assessmentsByPeriod = new Map(counts.map((row) => [row.periodId, row._count._all]))

    return res.json({
      data: periods.map((period) => {
        const state = stateByPeriod.get(period.id)
        return {
          periodId: period.id,
          code: period.code,
          name: period.name,
          kind: period.kind,
          closesOn: serializeYmd(period.closesOn),
          requiresGeneralGrade: period.requiresGeneralGrade,
          requiresConceptualJudgement: period.requiresConceptualJudgement,
          isMeeting: period.isMeeting,
          judgementLabel: period.judgementLabel,
          status: state?.status ?? 'OPEN',
          closedAt: state?.closedAt ?? null,
          closedLate: state?.closedLate ?? false,
          reopenedAt: state?.reopenedAt ?? null,
          assessmentCount: assessmentsByPeriod.get(period.id) ?? 0,
          gradedStudents: state?._count.grades ?? 0,
          // El informe general del grupo, para que Dirección lo lea y lo vise sin abrir cada cierre.
          groupReport: state?.groupReport ?? null,
          groupReportUpdatedAt: state?.groupReportUpdatedAt ?? null,
          requiresGroupReport: isReportCardPeriod(period),
        }
      }),
    })
  } catch (error) {
    console.error('[gradebook] periods:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/**
 * Las reuniones de la libreta con todo lo que dice el panel de cierre de cada una: estado, plazo,
 * qué falta para cerrarla y de quiénes (`meetingReadiness`, lo mismo que pide el cierre y el
 * control), y el visado. Antes el panel pedía tres cosas y sólo sabía qué faltaba en la reunión
 * elegida: las demás se veían todas «Abierta». Cerrada al suplente, como el cierre.
 */
r.get('/:id/meetings', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return
    if (!canResolveRoster(ctx.row)) {
      return res.status(409).json({ message: 'La libreta no tiene grupo resoluble.', code: 'NO_COHORT' })
    }
    const book = {
      id: ctx.row.id,
      schoolYearId: ctx.row.schoolYearId,
      courseOfferingId: ctx.row.courseOfferingId as string,
      orientationId: ctx.row.orientationId,
      courseOrientationId: ctx.row.courseOrientationId,
      level: (ctx.row as any).courseOffering?.course?.level ?? null,
    }
    const { byBook, rosters } = await loadMeetingSummaries([book])
    const roster = rosters.get(scopeKeyOf(book)) ?? []
    return res.json({
      students: roster.map((s) => ({ studentId: s.studentId, lastName: s.lastName, firstName: s.firstName })),
      data: byBook.get(book.id) ?? [],
    })
  } catch (error) {
    console.error('[gradebook] meetings:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/**
 * El seguimiento del grupo en esta materia: faltas a sus clases, R en alerta en el boletín y quiénes
 * bajaron respecto del anterior. Sólo de esta libreta (`group-indicators.ts`). Cerrada al suplente,
 * como todo lo del titular.
 */
r.get('/:id/indicators', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return
    if (!canResolveRoster(ctx.row)) {
      return res.status(409).json({ message: 'La libreta no tiene grupo resoluble.', code: 'NO_COHORT' })
    }
    const roster = await loadRosterForScope({
      schoolYearId: ctx.row.schoolYearId,
      courseOfferingId: ctx.row.courseOfferingId,
      orientationId: ctx.row.orientationId,
      courseOrientationId: ctx.row.courseOrientationId,
    })
    const students = roster.map((s) => ({ studentId: s.studentId, lastName: s.lastName, firstName: s.firstName }))
    return res.json(await loadGroupIndicators({ id: ctx.row.id, scope: scopeOfRow(ctx.row), level: levelOfRow(ctx.row), roster: students }))
  } catch (error) {
    console.error('[gradebook] indicators:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/** Día civil a `YYYY-MM-DD`; `serializeYmd` de la config académica no está exportado acá. */
function serializeYmd(value: Date | null): string | null {
  return value ? value.toISOString().slice(0, 10) : null
}

/**
 * Contexto de cierre: período, estado, cohorte y lo cargado.
 * Responde el error por su cuenta y devuelve `null`.
 */
async function loadClosureContext(req: any, res: any) {
  const ctx = await loadContext(req, res)
  if (!ctx) return null

  const level = ctx.row.courseOffering?.course?.level ?? null
  const period = await prisma.academicPeriod.findFirst({
    where: { id: req.params.periodId, schoolYearId: ctx.row.schoolYearId, isActive: true, ...(level ? { level } : {}) },
  })
  if (!period) {
    res.status(404).json({ message: 'Período no encontrado en este ciclo' })
    return null
  }

  const state = await ensureGradeBookPeriod(ctx.row.id, period.id)
  // Las evaluaciones que informa la reunión: las de los tramos que cubre una entrega (EBI), o las
  // del propio semestre (EMS). Las de la entrega misma no existen: las entregas no las admiten.
  // Sólo una entrega necesita a sus hermanos para saber qué tramos cubre.
  const siblings =
    period.kind === 'ENTREGA'
      ? await prisma.academicPeriod.findMany({
          where: { schoolYearId: period.schoolYearId, level: period.level, isActive: true },
          select: { id: true, kind: true, sortOrder: true },
        })
      : []
  const assessmentPeriodIds = assessmentPeriodsFor(period, siblings)
  const [students, saved, assessments, scale] = await Promise.all([
    loadRosterForScope({
      schoolYearId: ctx.row.schoolYearId,
      courseOfferingId: ctx.row.courseOfferingId,
      orientationId: ctx.row.orientationId,
      courseOrientationId: ctx.row.courseOrientationId,
    }),
    prisma.periodGrade.findMany({ where: { gradeBookPeriodId: state.id } }),
    prisma.assessment.findMany({
      where: { gradeBookId: ctx.row.id, periodId: { in: assessmentPeriodIds }, deletedAt: null },
      include: {
        grades: { select: { studentId: true, valueHundredths: true, scaleLevelId: true, isAbsent: true } },
        gradingScale: { include: { levels: { orderBy: { sortOrder: 'asc' } } } },
      },
    }),
    loadPeriodScale(ctx.row),
  ])

  return { ...ctx, period, state, students, saved, assessments, scale, expectsAssessments: assessmentPeriodIds.length > 0 }
}

/** Lo que falta para cerrar: lo mismo que mira el control de administración (`meetingReadiness`). */
function readinessOf(ctx: any, rows: ReturnType<typeof buildClosureRows>) {
  return meetingReadiness({
    rules: closureRulesOf(ctx.period),
    students: rows,
    groupReport: ctx.state.groupReport ?? null,
    assessments: ctx.expectsAssessments ? ctx.assessments : undefined,
  })
}

/** Escala con la que se ponen C y R en la libreta: la numérica de su nivel. */
async function loadPeriodScale(row: any) {
  const level: keyof typeof PERIOD_SCALE_CODE_BY_LEVEL = row.courseOffering?.course?.level === 'EMS' ? 'EMS' : 'EBI'
  const scale = await prisma.gradingScale.findUnique({
    where: { code: PERIOD_SCALE_CODE_BY_LEVEL[level] },
    include: { levels: { orderBy: { sortOrder: 'asc' } } },
  })
  return scale ?? null
}

/** Quién corrige C o R: el titular o su suplente es el docente; cualquier otro, una corrección. */
function periodGradeOrigin(access: { level: string }): 'TEACHER' | 'ADMIN_CORRECTION' {
  return access.level === 'OWNER' || access.level === 'SUBSTITUTE' ? 'TEACHER' : 'ADMIN_CORRECTION'
}

/**
 * Conducta de la asignatura fuera de la escala `CONDUCTA`: devuelve el mensaje, o null. Sin escala
 * sembrada no se puede validar y se rechaza cualquier valor: la reunión y el boletín no sabrían
 * rotularlo.
 */
async function conductValuesOutOfScale(
  entries: ReadonlyArray<{ conductValueHundredths?: number | null }>,
): Promise<string | null> {
  const values = entries.map((e) => e.conductValueHundredths).filter((v): v is number => v != null)
  if (values.length === 0) return null
  const scale = await conductScale()
  const levels = scale?.levels ?? []
  return values.every((value) => isConductValue(value, levels))
    ? null
    : 'La conducta tiene que ser una nota entera del 1 al 10.'
}

/** C o R fuera de la escala: devuelve el mensaje, o null si todo está en rango. */
function periodValuesOutOfScale(
  entries: ReadonlyArray<{ valueHundredths?: number | null; meetingValueHundredths?: number | null }>,
  scale: { name: string; minValueHundredths: number | null; maxValueHundredths: number | null } | null,
): string | null {
  const wrong = entries.some(
    (e) => isOutOfScale(e.valueHundredths, scale) || isOutOfScale(e.meetingValueHundredths, scale),
  )
  return wrong && scale ? `Hay notas fuera de la escala ${scale.name}.` : null
}

/**
 * Arma la fila de cada estudiante: sus notas del período y lo ya cerrado.
 *
 * **No promedia.** El liceo es explícito: ninguna libreta del docente hace promedio automático —la
 * calificación general del período la decide el docente—. El promedio sigue existiendo en la matriz
 * institucional y en la planilla de reunión, que es donde el pliego lo pide (RF-061) y donde de
 * verdad se usa para escolaridad y abanderados.
 *
 * Sí se informa `assessmentCount`, que no es un promedio: es cuántas notas cargó, y sirve para ver
 * de un vistazo a quién le falta.
 */
function buildClosureRows(ctx: any) {
  const savedByStudent = new Map(ctx.saved.map((row: any) => [row.studentId, row]))
  // Las ausencias no cuentan como nota: no son un cero, son "no rindió".
  const valuesByStudent = new Map<string, number[]>()
  for (const assessment of ctx.assessments) {
    for (const grade of assessment.grades) {
      if (grade.isAbsent || grade.valueHundredths == null) continue
      const bucket = valuesByStudent.get(grade.studentId) ?? []
      bucket.push(grade.valueHundredths)
      valuesByStudent.set(grade.studentId, bucket)
    }
  }

  const levels = ctx.scale?.levels ?? ctx.assessments[0]?.gradingScale?.levels ?? []
  return ctx.students.map((student: any) => {
    const saved: any = savedByStudent.get(student.studentId)
    const values = valuesByStudent.get(student.studentId) ?? []
    const value = saved?.valueHundredths ?? null
    const meetingValue = saved?.meetingValueHundredths ?? null
    return {
      studentId: student.studentId,
      lastName: student.lastName,
      firstName: student.firstName,
      assessmentCount: values.length,
      valueHundredths: value,
      meetingValueHundredths: meetingValue,
      conceptualJudgement: saved?.conceptualJudgement ?? null,
      conductValueHundredths: saved?.conductValueHundredths ?? null,
      descriptor: describeValue(value, levels),
      meetingDescriptor: describeValue(meetingValue, levels),
    }
  })
}

/** Lo que exige el período para cerrar (RF-052). */
function closureRulesOf(period: any) {
  return {
    requiresGeneralGrade: period.requiresGeneralGrade,
    requiresConceptualJudgement: period.requiresConceptualJudgement,
    isMeeting: period.isMeeting ?? false,
  }
}

/** Planilla de cierre del período. */
r.get('/:id/periods/:periodId', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadClosureContext(req, res)
    if (!ctx) return

    const rows = buildClosureRows(ctx)
    const rules = closureRulesOf(ctx.period)
    // En una APE la planilla abre con los que van; sólo es para mostrar, no limita qué se carga.
    const ape = await loadApeGroup({
      book: { id: ctx.row.id, schoolYearId: ctx.row.schoolYearId, subjectId: ctx.row.subjectId },
      period: ctx.period,
      levels: (ctx.scale?.levels ?? []) as never,
      roster: ctx.students,
    })

    return res.json({
      period: {
        id: ctx.period.id,
        code: ctx.period.code,
        name: ctx.period.name,
        kind: ctx.period.kind,
        judgementLabel: ctx.period.judgementLabel,
        closesOn: serializeYmd(ctx.period.closesOn),
        ...rules,
      },
      state: {
        status: ctx.state.status,
        closedAt: ctx.state.closedAt,
        closedLate: ctx.state.closedLate,
        reopenedAt: ctx.state.reopenedAt,
        reopenReason: ctx.state.reopenReason,
      },
      groupReport: {
        body: ctx.state.groupReport ?? null,
        updatedAt: ctx.state.groupReportUpdatedAt ?? null,
        required: isReportCardPeriod(rules),
      },
      // Las mismas reglas que el cierre por alumno: período abierto, ciclo vivo y ya habilitado.
      canEdit: canEditStudentClosurePeriod({
        canGrade: ctx.access.canGrade,
        periodStatus: ctx.state.status,
        gradeBookStatus: ctx.row.status,
        startsOn: ctx.period.startsOn,
        todayYmd: todayUruguayYmd(),
      }),
      blockers: readinessOf(ctx, rows),
      ape,
      students: rows,
    })
  } catch (error) {
    console.error('[gradebook] closure sheet:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

r.put('/:id/periods/:periodId/grades', requirePermission('gradebook.grade'), async (req: any, res) => {
  const parsed = savePeriodGradesSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })

  try {
    const ctx = await loadClosureContext(req, res)
    if (!ctx) return
    if (!ctx.access.canGrade) {
      return res.status(403).json({ message: GRADE_BLOCK_MESSAGES.NOT_ASSIGNED, code: 'NOT_ASSIGNED' })
    }

    const block = periodWriteBlock({ periodStatus: ctx.state.status, gradeBookStatus: ctx.row.status })
    if (block) {
      const code = block === 'CLOSED' ? 'PERIOD_CLOSED' : 'ARCHIVED'
      return res.status(409).json({ message: GRADE_BLOCK_MESSAGES[code], code })
    }

    if (!isPeriodCalendarOpen({ startsOn: ctx.period.startsOn, todayYmd: todayUruguayYmd() })) {
      return res.status(409).json({ message: 'Este período todavía no está habilitado para carga.', code: 'PERIOD_NOT_ENABLED' })
    }

    const rosterById = new Map(ctx.students.map((s: any) => [s.studentId, s]))
    const entries = parsed.data.entries ?? []
    const rangeError = periodValuesOutOfScale(entries, ctx.scale)
    if (rangeError) return res.status(400).json({ message: rangeError, code: 'VALUE_OUT_OF_SCALE' })
    const conductError = await conductValuesOutOfScale(entries)
    if (conductError) return res.status(400).json({ message: conductError, code: 'CONDUCT_OUT_OF_SCALE' })
    const strangers = entries.filter((e) => !rosterById.has(e.studentId)).map((e) => e.studentId)
    if (strangers.length > 0) {
      return res.status(409).json({
        message: 'Hay estudiantes que no pertenecen al grupo de esta libreta.',
        code: 'STUDENT_NOT_IN_ROSTER',
        detail: { studentIds: strangers },
      })
    }

    const revisions = await prisma.$transaction((tx) =>
      writePeriodGrades(tx, {
        gradeBookPeriodId: ctx.state.id,
        rows: entries.map((entry) => ({ student: rosterById.get(entry.studentId) as any, entry })),
        actorUserId: req.user?.id ?? req.user?.sub ?? null,
        origin: periodGradeOrigin(ctx.access),
      }),
    )

    return res.json({ ok: true, saved: entries.length, revisions })
  } catch (error) {
    console.error('[gradebook] period grades save:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/**
 * Cierre por alumno (vista Libro del Profesor): todos los períodos de la libreta con la
 * calificación general y el juicio de UN estudiante. La nota la decide el docente (no se promedia).
 */
r.get('/:id/students/:studentId/closure', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return
    if (!canResolveRoster(ctx.row)) {
      return res.status(409).json({ message: 'La libreta no tiene grupo resoluble.', code: 'NO_COHORT' })
    }

    const roster = await loadRosterForScope({
      schoolYearId: ctx.row.schoolYearId,
      courseOfferingId: ctx.row.courseOfferingId,
      orientationId: ctx.row.orientationId,
      courseOrientationId: ctx.row.courseOrientationId,
    })
    const student = roster.find((s) => s.studentId === req.params.studentId)
    if (!student) {
      return res.status(403).json({ message: 'El estudiante no pertenece a esta libreta.', code: 'STUDENT_NOT_IN_ROSTER' })
    }

    const level = (ctx.row as any).courseOffering?.course?.level ?? null
    const [periods, states, photo, assessments, meetings] = await Promise.all([
      prisma.academicPeriod.findMany({
        where: { schoolYearId: ctx.row.schoolYearId, isActive: true, ...(level ? { level } : {}) },
        orderBy: { sortOrder: 'asc' },
      }),
      prisma.gradeBookPeriod.findMany({
        where: { gradeBookId: ctx.row.id },
        include: { grades: { where: { studentId: student.studentId } } },
      }),
      prisma.studentPhoto.findUnique({
        where: { studentId: student.studentId },
        select: { studentId: true },
      }),
      prisma.assessment.findMany({
        where: { gradeBookId: ctx.row.id, deletedAt: null },
        include: {
          grades: {
            where: { studentId: student.studentId },
            select: { valueHundredths: true, isAbsent: true },
          },
          gradingScale: { include: { levels: { orderBy: { sortOrder: 'asc' } } } },
        },
      }),
      // Juicio de reunión del alumno: lo carga adscripción/dirección en la reunión
      // (`TeacherMeetingRecord`). El docente lo lee acá; no lo edita desde la libreta. El juicio
      // general del grupo no es del alumno: no se muestra como suyo, igual que en el boletín.
      prisma.teacherMeetingRecord.findMany({
        where: { courseOfferingId: ctx.row.courseOfferingId, studentId: student.studentId },
        select: {
          periodId: true,
          studentId: true,
          decision: true,
          createdAt: true,
          createdBy: { select: { name: true, firstName: true, lastName: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ])

    const stateByPeriod = new Map(states.map((row) => [row.periodId, row]))
    const [scale, conduct] = await Promise.all([loadPeriodScale(ctx.row), conductScale()])
    const levels = scale?.levels ?? assessments.find((a) => a.gradingScale?.levels?.length)?.gradingScale?.levels ?? []
    const countByPeriod = new Map<string, number>()
    for (const assessment of assessments) {
      if (!assessment.periodId) continue
      const n = assessment.grades.filter((g) => !g.isAbsent && g.valueHundredths != null).length
      countByPeriod.set(assessment.periodId, (countByPeriod.get(assessment.periodId) ?? 0) + n)
    }

    const meetingByPeriod = new Map<
      string,
      { decision: string; createdAt: string; createdByName: string | null }
    >()
    for (const period of periods) {
      const pick = meetings.find((m) => m.periodId === period.id)
      if (!pick) continue
      const by = pick.createdBy
      const createdByName = by
        ? by.name?.trim() || [by.firstName, by.lastName].filter(Boolean).join(' ').trim() || null
        : null
      meetingByPeriod.set(period.id, {
        decision: pick.decision,
        createdAt: pick.createdAt.toISOString(),
        createdByName,
      })
    }

    const todayYmd = todayUruguayYmd()
    return res.json({
      student: {
        ...student,
        hasPhoto: Boolean(photo),
      },
      canGrade: ctx.access.canGrade,
      // La escala del nivel: el selector de C y R ofrece su rango (1–12 en bachillerato).
      scale,
      conduct: conduct ? conductOptions(conduct.levels) : [],
      periods: periods.map((period) => {
        const state = stateByPeriod.get(period.id)
        const saved = state?.grades[0] ?? null
        const value = saved?.valueHundredths ?? null
        const meetingValue = saved?.meetingValueHundredths ?? null
        const status = state?.status ?? 'OPEN'
        const meeting = meetingByPeriod.get(period.id) ?? null
        return {
          periodId: period.id,
          code: period.code,
          name: period.name,
          kind: period.kind,
          isMeeting: period.isMeeting,
          judgementLabel: period.judgementLabel,
          startsOn: serializeYmd(period.startsOn),
          endsOn: serializeYmd(period.endsOn),
          closesOn: serializeYmd(period.closesOn),
          requiresGeneralGrade: period.requiresGeneralGrade,
          requiresConceptualJudgement: period.requiresConceptualJudgement,
          status,
          closedAt: state?.closedAt ? state.closedAt.toISOString() : null,
          closedLate: state?.closedLate ?? false,
          canEdit: canEditStudentClosurePeriod({
            canGrade: ctx.access.canGrade,
            periodStatus: status,
            gradeBookStatus: ctx.row.status,
            startsOn: period.startsOn,
            todayYmd,
          }),
          assessmentCount: countByPeriod.get(period.id) ?? 0,
          valueHundredths: value,
          meetingValueHundredths: meetingValue,
          conceptualJudgement: saved?.conceptualJudgement ?? null,
          conductValueHundredths: saved?.conductValueHundredths ?? null,
          descriptor: describeValue(value, levels as never),
          meetingDescriptor: describeValue(meetingValue, levels as never),
          /** Texto de la reunión de profesores (si administración lo cargó). */
          meetingJudgement: meeting?.decision ?? null,
          meetingJudgementMeta: meeting
            ? { createdAt: meeting.createdAt, createdByName: meeting.createdByName }
            : null,
        }
      }),
    })
  } catch (error) {
    console.error('[gradebook] student closure:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

const studentClosureSaveSchema = z.object({
  entries: z
    .array(
      z.object({
        periodId: z.string().uuid(),
        /** C: la calificación del docente. */
        valueHundredths: z.number().int().nullish(),
        /** R: la nota que queda después de la reunión. */
        meetingValueHundredths: z.number().int().nullish(),
        conceptualJudgement: z.string().trim().max(2000).nullish(),
        /** Conducta en esta asignatura, sobre la escala `CONDUCTA`. */
        conductValueHundredths: z.number().int().nullish(),
      }),
    )
    .min(1)
    .max(40),
})

/**
 * Guarda C, R y el texto de un alumno en uno o más períodos.
 *
 * Es parcial: la carta guarda celda por celda, así que lo que no viene no se toca.
 */
r.put('/:id/students/:studentId/closure', requirePermission('gradebook.grade'), async (req: any, res) => {
  const parsed = studentClosureSaveSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })

  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return
    if (!ctx.access.canGrade) {
      return res.status(403).json({ message: GRADE_BLOCK_MESSAGES.NOT_ASSIGNED, code: 'NOT_ASSIGNED' })
    }
    if (ctx.row.status === 'ARCHIVED') {
      return res.status(409).json({ message: GRADE_BLOCK_MESSAGES.ARCHIVED, code: 'ARCHIVED' })
    }

    const roster = await loadRosterForScope({
      schoolYearId: ctx.row.schoolYearId,
      courseOfferingId: ctx.row.courseOfferingId,
      orientationId: ctx.row.orientationId,
      courseOrientationId: ctx.row.courseOrientationId,
    })
    const student = roster.find((s) => s.studentId === req.params.studentId)
    if (!student) {
      return res.status(403).json({ message: 'El estudiante no pertenece a esta libreta.', code: 'STUDENT_NOT_IN_ROSTER' })
    }

    const level = (ctx.row as any).courseOffering?.course?.level ?? null
    const periods = await prisma.academicPeriod.findMany({
      where: {
        schoolYearId: ctx.row.schoolYearId,
        isActive: true,
        ...(level ? { level } : {}),
        id: { in: parsed.data.entries.map((e) => e.periodId) },
      },
    })
    const periodById = new Map(periods.map((p) => [p.id, p]))
    const unknown = parsed.data.entries.filter((e) => !periodById.has(e.periodId)).map((e) => e.periodId)
    if (unknown.length > 0) {
      return res.status(404).json({ message: 'Hay períodos que no pertenecen a este ciclo.', code: 'PERIOD_NOT_FOUND' })
    }
    const rangeError = periodValuesOutOfScale(parsed.data.entries, await loadPeriodScale(ctx.row))
    if (rangeError) return res.status(400).json({ message: rangeError, code: 'VALUE_OUT_OF_SCALE' })
    const conductError = await conductValuesOutOfScale(parsed.data.entries)
    if (conductError) return res.status(400).json({ message: conductError, code: 'CONDUCT_OUT_OF_SCALE' })

    // Primero se valida todo y recién después se escribe: antes, si el segundo período estaba
    // cerrado, el primero ya había quedado grabado y la respuesta era un error.
    const todayYmd = todayUruguayYmd()
    const writes: Array<{ stateId: string; entry: (typeof parsed.data.entries)[number] }> = []
    for (const entry of parsed.data.entries) {
      const academic = periodById.get(entry.periodId)!
      const state = await ensureGradeBookPeriod(ctx.row.id, entry.periodId)
      const block = periodWriteBlock({ periodStatus: state.status, gradeBookStatus: ctx.row.status })
      if (block) {
        const code = block === 'CLOSED' ? 'PERIOD_CLOSED' : 'ARCHIVED'
        return res.status(409).json({
          message: GRADE_BLOCK_MESSAGES[code],
          code,
          detail: { periodId: entry.periodId },
        })
      }
      if (!isPeriodCalendarOpen({ startsOn: academic.startsOn, todayYmd })) {
        return res.status(409).json({
          message: 'Este período todavía no está habilitado para carga.',
          code: 'PERIOD_NOT_ENABLED',
          detail: { periodId: entry.periodId },
        })
      }
      writes.push({ stateId: state.id, entry })
    }

    const actorUserId = req.user?.id ?? req.user?.sub ?? null
    const origin = periodGradeOrigin(ctx.access)
    const revisions = await prisma.$transaction(async (tx) => {
      let count = 0
      for (const write of writes) {
        count += await writePeriodGrades(tx, {
          gradeBookPeriodId: write.stateId,
          rows: [{ student, entry: write.entry }],
          actorUserId,
          origin,
        })
      }
      return count
    })

    return res.json({ ok: true, saved: writes.length, revisions })
  } catch (error) {
    console.error('[gradebook] student closure put:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

const groupReportSchema = z.object({ body: z.string().trim().max(10_000).nullable() })

/**
 * Informe general del grupo del período: lo escribe el docente para la reunión y Dirección lo visa.
 * Se edita con las mismas reglas que la carta del alumno: período abierto, ciclo vivo, ya
 * habilitado y sólo quien califica la libreta (Dirección lo lee, no lo escribe).
 */
r.put('/:id/periods/:periodId/group-report', requirePermission('gradebook.close'), async (req: any, res) => {
  const parsed = groupReportSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })
  try {
    const ctx = await loadClosureContext(req, res)
    if (!ctx) return
    if (!ctx.access.canGrade) {
      return res.status(403).json({ message: GRADE_BLOCK_MESSAGES.NOT_ASSIGNED, code: 'NOT_ASSIGNED' })
    }
    const editable = canEditStudentClosurePeriod({
      canGrade: ctx.access.canGrade,
      periodStatus: ctx.state.status,
      gradeBookStatus: ctx.row.status,
      startsOn: ctx.period.startsOn,
      todayYmd: todayUruguayYmd(),
    })
    if (!editable) {
      return res.status(409).json({
        message: 'El período no admite cambios: está cerrado, todavía no empezó o el ciclo terminó.',
        code: 'PERIOD_NOT_EDITABLE',
      })
    }

    const body = parsed.data.body?.trim() || null
    const actorUserId = req.user?.id ?? req.user?.sub ?? null
    // El texto y su versión anterior van juntos: es lo que Dirección visa.
    const updated = await prisma.$transaction(async (tx) => {
      const before = await tx.gradeBookPeriod.findUnique({ where: { id: ctx.state.id }, select: { groupReport: true } })
      const row = await tx.gradeBookPeriod.update({
        where: { id: ctx.state.id },
        data: { groupReport: body, groupReportUpdatedAt: new Date(), groupReportUpdatedByUserId: actorUserId },
        select: { groupReport: true, groupReportUpdatedAt: true },
      })
      await recordTextRevisions(tx, {
        gradeBookId: ctx.row.id,
        gradeBookPeriodId: ctx.state.id,
        before: { GROUP_REPORT: before?.groupReport ?? null },
        after: { GROUP_REPORT: body },
        origin: periodGradeOrigin(ctx.access),
        actorUserId,
      })
      return row
    })
    return res.json({ data: { body: updated.groupReport, updatedAt: updated.groupReportUpdatedAt } })
  } catch (error) {
    console.error('[gradebook] group report put:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

r.post('/:id/periods/:periodId/close', requirePermission('gradebook.close'), async (req: any, res) => {
  try {
    const ctx = await loadClosureContext(req, res)
    if (!ctx) return
    if (!ctx.access.canGrade) {
      return res.status(403).json({ message: GRADE_BLOCK_MESSAGES.NOT_ASSIGNED, code: 'NOT_ASSIGNED' })
    }
    if (ctx.state.status === 'CLOSED') {
      return res.status(409).json({ message: 'El período ya está cerrado.', code: 'ALREADY_CLOSED' })
    }

    const rows = buildClosureRows(ctx)
    const blockers = readinessOf(ctx, rows)
    if (blockers.length > 0) {
      // Se devuelven todos juntos: la UI marca las filas que faltan de una vez.
      return res.status(409).json({
        message: CLOSURE_BLOCKER_MESSAGES[blockers[0].code],
        code: blockers[0].code,
        detail: { blockers },
      })
    }

    const now = new Date()
    const closedLate = isLateClosure(ctx.period.closesOn, now)
    const closedByUserId = req.user?.id ?? req.user?.sub
    // Condicional: si dos personas cierran a la vez, sólo una cierra (y audita); la otra ve que
    // ya estaba cerrado, en vez de dejar dos registros del mismo hito.
    const { count } = await prisma.gradeBookPeriod.updateMany({
      where: { id: ctx.state.id, status: { not: 'CLOSED' } },
      data: { status: 'CLOSED', closedByUserId, closedAt: now, closedLate },
    })
    if (count === 0) {
      return res.status(409).json({ message: 'El período ya está cerrado.', code: 'ALREADY_CLOSED' })
    }
    const coveredCodes = await closeCoveredTramos(ctx, { closedByUserId, closedAt: now })

    // Cerrar es un hito reglamentario: la trazabilidad se espera, no se dispara y se olvida.
    await recordAuditEventNow({
      action: AuditAction.GRADE_PERIOD_CLOSED,
      actorUserId: req.user?.id ?? req.user?.sub ?? null,
      req,
      entityType: 'GradeBookPeriod',
      entityId: ctx.state.id,
      metadata: {
        gradeBookId: ctx.row.id,
        periodCode: ctx.period.code,
        closedLate,
        students: rows.length,
        coveredPeriodCodes: coveredCodes,
      } as never,
    })

    return res.json({ ok: true, closedAt: now.toISOString(), closedLate, coveredPeriodCodes: coveredCodes })
  } catch (error) {
    console.error('[gradebook] period close:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/** Tramos que informa la entrega del contexto, en orden; vacío si el período no es una entrega. */
async function coveredTramos(ctx: any): Promise<Array<{ id: string; code: string }>> {
  if (ctx.period.kind !== 'ENTREGA') return []
  const siblings = await prisma.academicPeriod.findMany({
    where: { schoolYearId: ctx.period.schoolYearId, level: ctx.period.level, isActive: true },
    select: { id: true, code: true, kind: true, sortOrder: true },
  })
  return periodsCoveredBy(ctx.period, siblings).map((id) => ({
    id,
    code: siblings.find((p) => p.id === id)?.code ?? id,
  }))
}

/**
 * Cerrar una entrega congela también los tramos que informa (Marzo‑Abril para la 1.ª, etc.): sus
 * notas sueltas y su C/R ya se llevaron a la reunión. Los tramos no exigen nada para cerrar, así
 * que no hay bloqueos que chequear. Devuelve los códigos cerrados.
 */
async function closeCoveredTramos(ctx: any, closure: { closedByUserId: string | undefined; closedAt: Date }) {
  const closedCodes: string[] = []
  for (const tramo of await coveredTramos(ctx)) {
    const state = await ensureGradeBookPeriod(ctx.row.id, tramo.id)
    if (state.status === 'CLOSED') continue
    await prisma.gradeBookPeriod.update({
      where: { id: state.id },
      data: { status: 'CLOSED', closedByUserId: closure.closedByUserId, closedAt: closure.closedAt, closedLate: false },
    })
    closedCodes.push(tramo.code)
  }
  return closedCodes
}

/**
 * Reabrir una entrega reabre también los tramos que su cierre congeló. Si no, las notas de
 * evaluación de esos tramos seguirían bloqueadas para todos y lo observado no se podría corregir.
 * Es la contracara de `closeCoveredTramos`: volver a cerrar la entrega los vuelve a cerrar.
 */
async function reopenCoveredTramos(ctx: any, reopening: { userId: string | undefined; at: Date; reason: string }) {
  const tramos = await coveredTramos(ctx)
  if (tramos.length === 0) return []
  const closed = await prisma.gradeBookPeriod.findMany({
    where: { gradeBookId: ctx.row.id, periodId: { in: tramos.map((t) => t.id) }, status: 'CLOSED' },
    select: { id: true, periodId: true },
  })
  for (const state of closed) {
    await prisma.gradeBookPeriod.update({
      where: { id: state.id },
      data: {
        status: 'REOPENED',
        reopenedByUserId: reopening.userId,
        reopenedAt: reopening.at,
        reopenReason: reopening.reason,
      },
    })
  }
  const reopenedIds = new Set(closed.map((state) => state.periodId))
  return tramos.filter((t) => reopenedIds.has(t.id)).map((t) => t.code)
}

/**
 * Reapertura de un período cerrado.
 *
 * Sólo `gradebook.manage`, con motivo obligatorio. **No borra el cierre previo**: `closedAt` y
 * `closedByUserId` se conservan y la reapertura se suma como un evento más. Es lo que después
 * permite que un visado hecho sobre el cierre anterior siga existiendo (RF-083).
 */
r.post('/:id/periods/:periodId/reopen', requirePermission('gradebook.manage', 'all'), async (req: any, res) => {
  const parsed = reopenSchema.safeParse(req.body)
  if (!parsed.success) {
    return res.status(400).json({ message: 'Hace falta un motivo para reabrir.', errors: parsed.error.errors })
  }

  try {
    const ctx = await loadClosureContext(req, res)
    if (!ctx) return
    if (ctx.state.status !== 'CLOSED') {
      return res.status(409).json({ message: 'El período no está cerrado.', code: 'NOT_CLOSED' })
    }
    if (ctx.row.status === 'ARCHIVED') {
      return res.status(409).json({ message: GRADE_BLOCK_MESSAGES.ARCHIVED, code: 'ARCHIVED' })
    }

    const now = new Date()
    const userId = req.user?.id ?? req.user?.sub
    await prisma.gradeBookPeriod.update({
      where: { id: ctx.state.id },
      data: {
        status: 'REOPENED',
        reopenedByUserId: userId,
        reopenedAt: now,
        reopenReason: parsed.data.reason,
      },
    })
    const coveredCodes = await reopenCoveredTramos(ctx, { userId, at: now, reason: parsed.data.reason })

    await recordAuditEventNow({
      action: AuditAction.GRADE_PERIOD_REOPENED,
      actorUserId: userId ?? null,
      req,
      entityType: 'GradeBookPeriod',
      entityId: ctx.state.id,
      metadata: {
        gradeBookId: ctx.row.id,
        periodCode: ctx.period.code,
        reason: parsed.data.reason,
        previousClosedAt: ctx.state.closedAt,
        coveredPeriodCodes: coveredCodes,
      } as never,
    })

    // Sin el aviso el docente no sabe que puede corregir: la libreta queda abierta y nadie se entera.
    await notifyGradeBook(
      await resolveGradeBookRecipients(ctx.row.id, userId ?? null),
      reopenedNotification({
        subjectName: ctx.row.subject?.name ?? 'la libreta',
        periodName: ctx.period.name,
        reason: parsed.data.reason,
        gradeBookId: ctx.row.id,
      }),
    )

    return res.json({ ok: true, reopenedAt: now.toISOString(), coveredPeriodCodes: coveredCodes })
  } catch (error) {
    console.error('[gradebook] period reopen:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/**
 * Visado de esta libreta, visto desde ella (RF-091).
 *
 * El docente no tiene la grilla de supervisión (`/admin/gradebook/endorsements` exige alcance
 * total): sin esto su sección Visados mostraba todo "Pendiente" aunque le hubieran observado algo.
 * Trae las reuniones en cualquier estado, porque un período reabierto para corregir tiene que
 * seguir mostrando qué se observó.
 */
r.get('/:id/endorsements', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return

    const rows = await prisma.gradeBookPeriod.findMany({
      where: { gradeBookId: ctx.row.id, period: { isMeeting: true } },
      include: {
        ...ENDORSEMENT_ROW_INCLUDE,
        endorsements: {
          orderBy: { occurredAt: 'asc' as const },
          include: { actor: { select: { name: true } } },
        },
      },
      orderBy: { period: { sortOrder: 'asc' } },
    })

    const now = new Date()
    return res.json({
      data: rows.map((row) => ({
        ...serializeEndorsementRow(row, now),
        reopenReason: row.status === 'REOPENED' ? row.reopenReason : null,
        history: row.endorsements.map((entry) => ({
          section: entry.section,
          status: entry.status,
          occurredAt: entry.occurredAt,
          observations: entry.observations,
          actorName: entry.actor?.name ?? null,
        })),
      })),
    })
  } catch (error) {
    console.error('[gradebook] endorsements:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/**
 * Historial de un alumno en esta libreta (§6.2): quién cargó, cambió o borró cada nota (con su
 * comentario), su C, R, conducta e informe, y los cambios de las evaluaciones que lo incluyen. Lo
 * lee quien puede leer la libreta (`services/gradebook/student-history.ts`).
 */
r.get('/:id/history', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return
    const studentId = typeof req.query.studentId === 'string' ? req.query.studentId : ''
    if (!z.string().uuid().safeParse(studentId).success) {
      return res.status(400).json({ message: 'Falta el alumno.', code: 'STUDENT_REQUIRED' })
    }
    return res.json(await loadStudentHistory({ gradeBookId: ctx.row.id, studentId }))
  } catch (error) {
    console.error('[gradebook] history:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

// ─── Importación desde Moodle ───────────────────────────────────────────────

const importItemSchema = z.object({
  moodleGradeItemId: z.number().int(),
  /** Tipo de evaluación: define la columna (Or, Otras, Ev, Prueba). `null` la deja sin tipo. */
  activityTypeId: z.string().uuid().nullish(),
})

const importSchema = z.object({
  items: z.array(importItemSchema).min(1).max(50),
  /** Tramo de las actividades nuevas: las ya importadas quedan en el suyo. */
  periodId: z.string().uuid().nullish(),
  /** Escala de las actividades nuevas: las ya importadas conservan la suya. */
  gradingScaleId: z.string().uuid(),
})

type ImportItemRequest = { moodleGradeItemId: number; activityTypeId?: string | null }

const previewQuerySchema = z.object({ gradingScaleId: z.string().uuid().optional() })

/** Estudiantes de la cohorte de la libreta. */
function rosterOf(row: any) {
  return loadRosterForScope({
    schoolYearId: row.schoolYearId,
    courseOfferingId: row.courseOfferingId,
    orientationId: row.orientationId,
    courseOrientationId: row.courseOrientationId,
  })
}

/**
 * La escala destino con su rango, o el error para responder. `== null` y no `!`: una escala que
 * empieza en 0 tiene rango, y `!0` la rechazaba.
 */
async function loadScaleWithRange(gradingScaleId: string) {
  const scale = await prisma.gradingScale.findUnique({
    where: { id: gradingScaleId },
    include: { levels: { orderBy: { sortOrder: 'asc' } } },
  })
  if (scale?.minValueHundredths == null || scale.maxValueHundredths == null) {
    return {
      error: {
        message: 'La escala elegida no declara un rango numérico; no se puede convertir desde Moodle.',
        code: 'SCALE_WITHOUT_RANGE',
      },
    } as const
  }
  return {
    scale: { ...scale, minValueHundredths: scale.minValueHundredths, maxValueHundredths: scale.maxValueHundredths },
  } as const
}

function gradeBookRefOf(row: any) {
  return {
    id: row.id,
    schoolYearId: row.schoolYearId,
    courseOfferingId: row.courseOfferingId,
    subjectId: row.subjectId,
    orientationId: row.orientationId,
    courseOrientationId: row.courseOrientationId,
    status: row.status,
  }
}

/** El rango de la escala para la previsualización alumno por alumno; sin escala, sólo conteos. */
async function previewTargetOf(gradingScaleId: string | undefined) {
  if (!gradingScaleId) return { target: null } as const
  const loaded = await loadScaleWithRange(gradingScaleId)
  if (loaded.error) return { error: loaded.error } as const
  return {
    target: { minHundredths: loaded.scale.minValueHundredths, maxHundredths: loaded.scale.maxValueHundredths },
  } as const
}

/**
 * Qué traería la importación, sin escribir nada. Con `?gradingScaleId=` trae cada nota convertida y
 * qué le pasaría, calculado con el mismo plan que la importación.
 */
r.get('/:id/moodle/preview', requirePermission('gradebook.grade'), async (req: any, res) => {
  const query = previewQuerySchema.safeParse(req.query)
  if (!query.success) return res.status(400).json({ message: 'Datos inválidos', errors: query.error.errors })

  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return
    if (!ctx.access.canGrade) {
      return res.status(403).json({ message: GRADE_BLOCK_MESSAGES.NOT_ASSIGNED, code: 'NOT_ASSIGNED' })
    }

    const resolved = await previewTargetOf(query.data.gradingScaleId)
    if ('error' in resolved) return res.status(400).json(resolved.error)

    const preview = await buildImportPreview(gradeBookRefOf(ctx.row), await rosterOf(ctx.row), resolved.target)
    return res.json(preview)
  } catch (error) {
    if (error instanceof GradingError) {
      return res.status(error.httpStatus).json({ message: error.message, code: error.code })
    }
    console.error('[gradebook] moodle preview:', error)
    return res.status(502).json({ message: 'Error comunicándose con Moodle.', code: 'MOODLE_ERROR' })
  }
})

/** Lo que se necesita de la evaluación que un ítem ya generó (aunque esté borrada: se revive). */
const IMPORTED_ROW_SELECT = {
  id: true,
  title: true,
  deletedAt: true,
  periodId: true,
  gradingScaleId: true,
  activityTypeId: true,
} as const

type ImportedRow = {
  id: string
  title: string
  deletedAt: Date | null
  periodId: string
  gradingScaleId: string
  activityTypeId: string | null
}

/** La evaluación que generó cada ítem, si se importó antes. La clave única hace una por ítem. */
async function loadImportedRows(gradeBookId: string, itemIds: readonly number[]): Promise<Map<number, ImportedRow>> {
  const rows = await Promise.all(
    itemIds.map((moodleGradeItemId) =>
      prisma.assessment.findUnique({
        where: { gradeBookId_moodleGradeItemId: { gradeBookId, moodleGradeItemId } },
        select: IMPORTED_ROW_SELECT,
      }),
    ),
  )
  const byItem = new Map<number, ImportedRow>()
  rows.forEach((row, index) => {
    if (row) byItem.set(itemIds[index], row)
  })
  return byItem
}

/**
 * Los tipos elegidos tienen que estar activos y ser del catálogo o del propio docente: los mismos
 * que le ofrece `GET /:id/options`. Un tipo de otro docente no se cuela por la importación.
 */
async function hasUnusableActivityType(items: readonly ImportItemRequest[], userId: string): Promise<boolean> {
  const ids = [...new Set(items.map((item) => item.activityTypeId).filter((id): id is string => Boolean(id)))]
  if (ids.length === 0) return false
  const usable = await prisma.activityType.findMany({
    where: { id: { in: ids }, isActive: true, OR: [{ scope: 'GLOBAL' }, { scope: 'TEACHER', ownerUserId: userId }] },
    select: { id: true },
  })
  return usable.length !== ids.length
}

type ImportRejection = { status: number; body: { message: string; code: string } }

function blockRejection(block: 'CLOSED' | 'ARCHIVED', existing: ImportedRow | undefined): ImportRejection {
  const code = block === 'CLOSED' ? 'PERIOD_CLOSED' : 'ARCHIVED'
  const message =
    code === 'PERIOD_CLOSED' && existing
      ? `«${existing.title}» está en un tramo cerrado: no se puede reimportar.`
      : GRADE_BLOCK_MESSAGES[code]
  return { status: 409, body: { message, code } }
}

/**
 * El tramo de la evaluación que el ítem ya generó, si sigue viva. Una borrada se revive en el tramo
 * que se elige ahora: la pantalla la muestra como nueva y pide tramo.
 */
function livePeriodOf(existing: ImportedRow | undefined): string | null {
  return existing && !existing.deletedAt ? existing.periodId : null
}

/**
 * Dónde cae cada ítem: en el tramo de la evaluación que ya generó o, si es nuevo, en el elegido. El
 * bloqueo por tramo cerrado se mira con ese tramo: antes se miraba siempre el elegido, y reimportar
 * eligiendo un tramo abierto escribía notas en una evaluación de un tramo cerrado.
 */
async function checkImportPeriods(params: {
  row: any
  periodId: string | null
  itemIds: readonly number[]
  existing: ReadonlyMap<number, ImportedRow>
}): Promise<ImportRejection | null> {
  if (params.itemIds.some((id) => !livePeriodOf(params.existing.get(id)))) {
    if (!params.periodId) {
      return {
        status: 400,
        body: { message: 'Elegí el tramo para las actividades que se importan por primera vez.', code: 'PERIOD_REQUIRED' },
      }
    }
    // Las notas de Moodle son evaluaciones: sólo entran en un tramo del ciclo de la libreta.
    const fitError = await assertPeriodFitsGradeBook(params.periodId, params.row)
    if (fitError) return { status: 400, body: fitError }
  }

  // Un período cerrado no se toca ni siquiera desde Moodle: se avisa y no se fuerza.
  const periodOf = (itemId: number) => livePeriodOf(params.existing.get(itemId)) ?? params.periodId!
  const blocks = new Map<string, 'CLOSED' | 'ARCHIVED' | null>()
  for (const periodId of new Set(params.itemIds.map(periodOf))) {
    const state = await prisma.gradeBookPeriod.findUnique({
      where: { gradeBookId_periodId: { gradeBookId: params.row.id, periodId } },
      select: { status: true },
    })
    blocks.set(periodId, periodWriteBlock({ periodStatus: state?.status ?? null, gradeBookStatus: params.row.status }))
  }
  const blockedItem = params.itemIds.find((id) => blocks.get(periodOf(id)))
  if (blockedItem === undefined) return null
  return blockRejection(blocks.get(periodOf(blockedItem))!, params.existing.get(blockedItem))
}

type ScaleWithRange = Extract<Awaited<ReturnType<typeof loadScaleWithRange>>, { scale: unknown }>['scale']

/** La escala de cada ítem: la que ya tiene su evaluación o, si es nuevo, la elegida. */
async function loadImportScales(chosenId: string, existing: ReadonlyMap<number, ImportedRow>) {
  const ids = new Set([chosenId, ...[...existing.values()].map((row) => row.gradingScaleId)])
  const scales = new Map<string, ScaleWithRange>()
  for (const id of ids) {
    const loaded = await loadScaleWithRange(id)
    if ('error' in loaded) return { error: loaded.error } as const
    scales.set(id, loaded.scale)
  }
  return { scales } as const
}

/**
 * Crea o actualiza la evaluación de un ítem de Moodle.
 *
 * La clave `(gradeBookId, moodleGradeItemId)` es lo que hace la importación idempotente: reimportar
 * el mismo ítem actualiza la evaluación que ya generó, nunca crea una segunda.
 */
async function upsertImportedAssessment(params: {
  gradeBookId: string
  item: { id: number; name: string }
  periodId: string | null
  gradingScaleId: string
  /** `undefined`: no se eligió y no se toca; `null`: sin tipo. */
  activityTypeId: string | null | undefined
  userId: string
  existing: ImportedRow | null
}): Promise<ImportedRow> {
  const { existing } = params
  if (existing) {
    // El período y la escala no se pisan: pudo haberlos movido el docente después de importar. El
    // tipo sí: elegir otro al reimportar es la forma de pasarla de columna. Una borrada se revive en
    // el tramo elegido ahora, que es lo que la pantalla pidió.
    const data: { deletedAt?: null; periodId?: string; activityTypeId?: string | null } = {}
    if (existing.deletedAt) {
      data.deletedAt = null
      if (params.periodId) data.periodId = params.periodId
    }
    if (params.activityTypeId !== undefined && params.activityTypeId !== existing.activityTypeId) {
      data.activityTypeId = params.activityTypeId
    }
    if (Object.keys(data).length === 0) return existing
    // Cambiar el tipo (o el tramo al revivirla) también queda en el historial de la evaluación.
    return prisma.$transaction(async (tx) => {
      const row = await tx.assessment.update({ where: { id: existing.id }, data, select: IMPORTED_ROW_SELECT })
      await recordAssessmentRevision(tx, {
        assessmentId: existing.id,
        before: { periodId: existing.periodId, activityTypeId: existing.activityTypeId },
        after: { periodId: row.periodId, activityTypeId: row.activityTypeId },
        origin: 'MOODLE_IMPORT',
        actorUserId: params.userId,
      })
      return row
    })
  }
  return prisma.assessment.create({
    data: {
      gradeBookId: params.gradeBookId,
      periodId: params.periodId!,
      date: new Date(),
      title: params.item.name,
      gradingScaleId: params.gradingScaleId,
      activityTypeId: params.activityTypeId ?? null,
      source: 'MOODLE_IMPORT',
      moodleGradeItemId: params.item.id,
      createdByUserId: params.userId,
    },
    select: IMPORTED_ROW_SELECT,
  })
}

type ImportRun = {
  gradeBookId: string
  periodId: string | null
  userId: string
  report: Awaited<ReturnType<typeof loadMoodleReport>>['report']
  students: Awaited<ReturnType<typeof rosterOf>>
  rosterIds: ReadonlySet<string>
  studentByMoodleUser: ReadonlyMap<number, string>
  imported: Awaited<ReturnType<typeof loadImportedAssessments>>
  existing: ReadonlyMap<number, ImportedRow>
  scales: ReadonlyMap<string, ScaleWithRange>
  chosenScaleId: string
  typeByItem: ReadonlyMap<number, string | null | undefined>
}

/** Importa un ítem: su evaluación (con el tipo elegido) y las notas que no se corrigieron en la libreta. */
async function importMoodleItem(item: MoodleGradeItemRow, run: ImportRun) {
  const existing = run.existing.get(item.id) ?? null
  const scale = run.scales.get(existing?.gradingScaleId ?? run.chosenScaleId)!
  const plan = buildImportPlan({
    item,
    grades: run.report.grades,
    studentByMoodleUser: run.studentByMoodleUser,
    rosterStudentIds: run.rosterIds,
    target: { minHundredths: scale.minValueHundredths, maxHundredths: scale.maxValueHundredths },
    current: run.imported.get(item.id),
  })
  const assessment = await upsertImportedAssessment({
    gradeBookId: run.gradeBookId,
    item,
    periodId: run.periodId,
    gradingScaleId: scale.id,
    activityTypeId: run.typeByItem.get(item.id),
    userId: run.userId,
    existing,
  })

  const saved = plan.entries.length
    ? await saveGrades({
        assessmentId: assessment.id,
        entries: plan.entries,
        roster: run.students,
        scale: {
          id: scale.id,
          kind: scale.kind,
          minValueHundredths: scale.minValueHundredths,
          maxValueHundredths: scale.maxValueHundredths,
          levels: scale.levels,
        },
        actorUserId: run.userId,
        // Reimportar deja revisión con este origen: se puede rastrear qué nota vino de Moodle.
        origin: 'MOODLE_IMPORT',
        reason: `Importado desde Moodle (ítem ${item.id})`,
      })
    : { created: 0, updated: 0, unchanged: 0, revisions: 0 }

  return {
    moodleGradeItemId: item.id,
    name: item.name,
    assessmentId: assessment.id,
    activityTypeId: assessment.activityTypeId ?? null,
    typeChanged: existing !== null && assessment.activityTypeId !== existing.activityTypeId,
    skippedUnmatched: plan.skippedUnmatched,
    skippedNoRange: plan.skippedNoRange,
    skippedEditedInEduTrack: plan.skippedEditedInEduTrack,
    ...saved,
  }
}

type MoodleGradeItemRow = Awaited<ReturnType<typeof loadMoodleReport>>['report']['items'][number]

type ImportRequest = { items?: ImportItemRequest[]; periodId?: string | null; gradingScaleId: string }

type PreparedImport = {
  typeByItem: Map<number, string | null | undefined>
  itemIds: number[]
  periodId: string | null
  existing: Map<number, ImportedRow>
  scales: Map<string, ScaleWithRange>
}

/** Todo lo que se valida antes de ir a Moodle: los tipos elegidos, los tramos y las escalas. */
async function prepareImport(
  data: ImportRequest,
  row: any,
  userId: string,
): Promise<{ rejection: ImportRejection } | { prepared: PreparedImport }> {
  const items = data.items ?? []
  if (await hasUnusableActivityType(items, userId)) {
    return {
      rejection: { status: 400, body: { message: 'El tipo de evaluación elegido no está disponible.', code: 'ACTIVITY_TYPE_INVALID' } },
    }
  }
  const typeByItem = requestedItems(items)
  const itemIds = [...typeByItem.keys()]
  const periodId = data.periodId ?? null
  const existing = await loadImportedRows(row.id, itemIds)
  const rejection = await checkImportPeriods({ row, periodId, itemIds, existing })
  if (rejection) return { rejection }
  const loaded = await loadImportScales(data.gradingScaleId, existing)
  if ('error' in loaded) return { rejection: { status: 400, body: loaded.error } }
  return { prepared: { typeByItem, itemIds, periodId, existing, scales: loaded.scales } }
}

/** Un ítem por id: si llega repetido, vale el último tipo elegido. */
function requestedItems(items: readonly ImportItemRequest[]): Map<number, string | null | undefined> {
  const byItem = new Map<number, string | null | undefined>()
  for (const item of items) byItem.set(item.moodleGradeItemId, item.activityTypeId)
  return byItem
}

r.post('/:id/moodle/import', requirePermission('gradebook.grade'), async (req: any, res) => {
  const parsed = importSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })

  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return
    if (!ctx.access.canGrade) {
      return res.status(403).json({ message: GRADE_BLOCK_MESSAGES.NOT_ASSIGNED, code: 'NOT_ASSIGNED' })
    }

    const userId = req.user?.id ?? req.user?.sub
    const prep = await prepareImport(parsed.data as ImportRequest, ctx.row, userId)
    if ('rejection' in prep) return res.status(prep.rejection.status).json(prep.rejection.body)
    const { prepared } = prep

    const gradeBook = gradeBookRefOf(ctx.row)
    const [{ report }, students] = await Promise.all([loadMoodleReport(gradeBook), rosterOf(ctx.row)])
    const run: ImportRun = {
      gradeBookId: ctx.row.id,
      periodId: prepared.periodId,
      userId,
      report,
      students,
      rosterIds: new Set(students.map((s) => s.studentId)),
      studentByMoodleUser: await mapMoodleUsersToStudents(report.grades),
      // Lo que ya se importó antes: la nota que alguien corrigió en la libreta no se pisa.
      imported: await loadImportedAssessments(ctx.row.id, prepared.itemIds),
      existing: prepared.existing,
      scales: prepared.scales,
      chosenScaleId: parsed.data.gradingScaleId,
      typeByItem: prepared.typeByItem,
    }

    const results = []
    for (const item of report.items.filter((i) => prepared.typeByItem.has(i.id))) {
      results.push(await importMoodleItem(item, run))
    }

    await recordAuditEventNow({
      action: AuditAction.MOODLE_GRADES_IMPORTED,
      actorUserId: userId ?? null,
      req,
      entityType: 'GradeBook',
      entityId: ctx.row.id,
      metadata: { periodId: prepared.periodId, items: results } as never,
    })

    return res.json({ data: results })
  } catch (error) {
    if (error instanceof GradingError) {
      return res.status(error.httpStatus).json({ message: error.message, code: error.code, detail: error.details })
    }
    console.error('[gradebook] moodle import:', error)
    return res.status(502).json({ message: 'Error comunicándose con Moodle.', code: 'MOODLE_ERROR' })
  }
})

// ─── Observaciones y mensajería (RF-090, RF-091) ────────────────────────────

const messageSchema = z.object({
  body: z.string().trim().min(1).max(4000),
  periodId: z.string().uuid().nullish(),
  parentId: z.string().uuid().nullish(),
})

const MESSAGE_INCLUDE = {
  author: { select: { id: true, name: true } },
  period: { select: { id: true, name: true } },
}

/**
 * Hilos de la libreta.
 *
 * Cualquiera que pueda leer la libreta lee el intercambio: es un espacio compartido entre docente,
 * adscripción, dirección e inspección, y separarlo por rol lo volvería inútil.
 */
r.get('/:id/messages', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return

    const messages = await prisma.gradeBookMessage.findMany({
      where: { gradeBookId: ctx.row.id },
      include: MESSAGE_INCLUDE,
      orderBy: { createdAt: 'asc' },
      take: 500,
    })
    // `?from=SUPERVISION`: la sección del docente, sólo los hilos que abrió la supervisión
    // (Dirección, Administración, Adscripción). `DIRECCION` es el nombre viejo del parámetro: un front
    // en caché durante el deploy lo sigue mandando y tiene que ver lo mismo.
    const onlySupervision = req.query.from === 'SUPERVISION' || req.query.from === 'DIRECCION'
    return res.json({ data: onlySupervision ? threadsStartedBy(messages, SUPERVISION_MESSAGE_ROLES) : messages })
  } catch (error) {
    console.error('[gradebook] messages:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

r.post('/:id/messages', requirePermission('gradebook.read'), async (req: any, res) => {
  const parsed = messageSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })

  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return

    if (ctx.row.status === 'ARCHIVED') {
      return res.status(409).json({
        message: GRADE_BLOCK_MESSAGES.ARCHIVED,
        code: 'SCHOOL_YEAR_CLOSED',
      })
    }

    const d = parsed.data
    if (d.parentId) {
      // Un hilo no puede cruzar libretas: responder a un mensaje de otra sería filtrar contenido.
      const parent = await prisma.gradeBookMessage.findFirst({
        where: { id: d.parentId, gradeBookId: ctx.row.id },
        select: { id: true },
      })
      if (!parent) return res.status(404).json({ message: 'El mensaje al que respondés no existe en esta libreta.' })
    }

    const userId = req.user?.id ?? req.user?.sub
    const created = await prisma.gradeBookMessage.create({
      data: {
        gradeBookId: ctx.row.id,
        periodId: d.periodId ?? null,
        authorUserId: userId,
        authorRoleCode: String(req.user?.role ?? ''),
        body: d.body,
        parentId: d.parentId ?? null,
      },
      include: MESSAGE_INCLUDE,
    })

    const subjectName = (ctx.row as any).subject?.name ?? 'la libreta'
    const recipients = await resolveGradeBookRecipients(ctx.row.id, userId)
    await notifyGradeBook(
      recipients,
      messageNotification({
        subjectName,
        authorName: created.author?.name ?? null,
        body: created.body,
        gradeBookId: ctx.row.id,
      }),
    )

    // Una respuesta le llega también a quien abrió el hilo: si el docente contesta un mensaje del
    // director, el director se entera.
    if (d.parentId) {
      const root = await prisma.gradeBookMessage.findFirst({
        where: { id: d.parentId, gradeBookId: ctx.row.id },
        select: { authorUserId: true },
      })
      const rootAuthor = root?.authorUserId
      if (rootAuthor && rootAuthor !== userId && !recipients.some((r) => r.userId === rootAuthor)) {
        await notifyGradeBook(
          [{ userId: rootAuthor }],
          messageNotification({
            subjectName,
            authorName: created.author?.name ?? null,
            body: created.body,
            gradeBookId: ctx.row.id,
            recipient: 'supervisor',
          }),
        )
      }
    }

    return res.status(201).json({ data: created })
  } catch (error) {
    console.error('[gradebook] message create:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

// ─── Exportaciones (RF-120) ─────────────────────────────────────────────────

/** Nombre de archivo seguro: sin acentos ni separadores de ruta. */
export function exportFilename(parts: readonly string[], extension: string): string {
  const slug = parts
    .join('-')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/(?:^-|-$)/g, '')
    .toLowerCase()
  return `${slug || 'libreta'}.${extension}`
}

function metaOf(row: any): GradeBookMeta {
  return {
    schoolYearLabel: row.courseOffering.schoolYear.label,
    courseName: row.courseOffering.course.name,
    orientationName: orientationNameOf(row),
    subjectName: row.subject.name,
    teacherName: row.teacher?.name ?? null,
  }
}

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** Toda descarga de la libreta pasa por acá: así ninguna queda sin su registro de auditoría. */
function sendBuffer(req: any, res: any, buffer: Buffer, filename: string, contentType: string) {
  const studentId = req.params.studentId ? String(req.params.studentId) : null
  recordDataExport(req, {
    kind: studentId ? 'gradebook-student' : 'gradebook',
    format: contentType === XLSX_TYPE ? 'xlsx' : 'pdf',
    entityId: String(req.params.id),
    details: studentId ? { studentId } : {},
  })
  res.setHeader('Content-Type', contentType)
  res.setHeader('Content-Disposition', attachmentDisposition(filename))
  return res.send(buffer)
}

/** Excel de calificaciones y de cierre de la libreta (RF-120). */
r.get('/:id/exports/xlsx', requirePermission('gradebook.export'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return

    const { row } = ctx
    const meta = metaOf(row)
    // C y R se describen con la escala del nivel, no con la de alguna evaluación.
    const scale = await loadPeriodScale(row)
    const decimals = scale?.decimals ?? 0

    const level = row.courseOffering?.course?.level ?? null
    const [students, assessments, grades, periods, academicPeriods] = await Promise.all([
      loadRosterForScope({
        schoolYearId: row.schoolYearId,
        courseOfferingId: row.courseOfferingId,
        orientationId: row.orientationId,
        courseOrientationId: row.courseOrientationId,
      }),
      prisma.assessment.findMany({
        where: { gradeBookId: row.id, deletedAt: null },
        include: {
          period: { select: { name: true } },
          gradingScale: { select: { decimals: true } },
          activityType: { select: { category: true } },
        },
        orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      }),
      prisma.assessmentGrade.findMany({
        where: { assessment: { gradeBookId: row.id, deletedAt: null } },
        select: { assessmentId: true, studentId: true, valueHundredths: true, isAbsent: true },
      }),
      prisma.gradeBookPeriod.findMany({
        where: { gradeBookId: row.id },
        include: { period: { select: { name: true, sortOrder: true, judgementLabel: true } }, grades: true },
        orderBy: { period: { sortOrder: 'asc' } },
      }),
      prisma.academicPeriod.findMany({
        where: { schoolYearId: row.schoolYearId, isActive: true, ...(level ? { level } : {}) },
        select: { id: true, name: true, kind: true, judgementLabel: true, requiresConceptualJudgement: true },
        orderBy: { sortOrder: 'asc' },
      }),
    ])

    const conductLevels = (await conductScale())?.levels ?? []
    const workbook = new ExcelJS.Workbook()
    buildGradesSheet(
      workbook,
      meta,
      students,
      assessments.map((a) => ({
        id: a.id,
        title: a.title,
        date: a.date.toISOString().slice(0, 10),
        periodName: a.period?.name ?? null,
        decimals: a.gradingScale?.decimals ?? decimals,
      })),
      grades,
    )

    // La planilla anual con la forma del Excel del liceo: es lo que el docente reconoce.
    const categoryByAssessment = new Map(
      assessments.map((a) => [a.id, { periodId: a.periodId, category: a.activityType?.category ?? 'OTRAS' }]),
    )
    buildPlanillaSheet(
      workbook,
      meta,
      students,
      academicPeriods,
      grades.flatMap((grade) => {
        const source = categoryByAssessment.get(grade.assessmentId)
        return source ? [{ ...grade, ...source }] : []
      }),
      periods.flatMap((state) => state.grades.map((grade) => ({ ...grade, periodId: state.periodId }))),
      decimals,
      conductLevels,
    )

    // Una hoja de cierre por período, para que el Excel sirva de archivo del año entero.
    for (const state of periods) {
      buildClosureSheet(
        workbook,
        meta,
        state.period.name,
        state.grades.map((grade) => ({
          studentId: grade.studentId,
          lastName: grade.studentLastName,
          firstName: grade.studentFirstName,
          documentId: grade.studentDocumentId,
          conductLabel: conductLabel(grade.conductValueHundredths, conductLevels),
          meetingValueHundredths: grade.meetingValueHundredths,
          // El descriptor que se informa es el de R, la nota oficial.
          descriptorLabel:
            describeValue(grade.meetingValueHundredths, (scale?.levels ?? []) as never)?.label ?? null,
          conceptualJudgement: grade.conceptualJudgement,
        })),
        decimals,
        state.period.judgementLabel ?? undefined,
      )
    }

    const buffer = Buffer.from(await workbook.xlsx.writeBuffer())
    return sendBuffer(
      req,
      res,
      buffer,
      exportFilename([meta.subjectName, meta.courseName, meta.orientationName ?? '', meta.schoolYearLabel], 'xlsx'),
      XLSX_TYPE,
    )
  } catch (error) {
    console.error('[gradebook] export xlsx:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/**
 * Arma las filas del PDF: cada estudiante con sus períodos con reunión y su R. Las notas de trabajo
 * de un tramo no se informan: lo que llega a la familia es lo que decidió la reunión.
 */
async function buildPdfStudents(row: any, levels: readonly any[], studentId?: string) {
  const periods = await prisma.gradeBookPeriod.findMany({
    where: { gradeBookId: row.id, period: { isMeeting: true } },
    include: {
      period: { select: { name: true, sortOrder: true } },
      grades: studentId ? { where: { studentId } } : true,
      endorsements: { orderBy: { occurredAt: 'asc' }, select: { section: true, status: true, occurredAt: true } },
    },
    orderBy: { period: { sortOrder: 'asc' } },
  })

  const byStudent = new Map<string, any>()
  for (const state of periods) {
    // El mismo criterio de la pantalla: un visado anterior al último cierre ya no vale.
    const endorsed = isEndorsed(state.endorsements, state) ? 'Visado' : null
    for (const grade of state.grades) {
      const entry = byStudent.get(grade.studentId) ?? {
        lastName: grade.studentLastName,
        firstName: grade.studentFirstName,
        documentId: grade.studentDocumentId,
        periods: [],
      }
      entry.periods.push({
        periodName: state.period.name,
        // El PDF de la libreta informa la nota oficial: R.
        valueHundredths: grade.meetingValueHundredths,
        descriptorLabel: describeValue(grade.meetingValueHundredths, levels as never)?.label ?? null,
        conceptualJudgement: grade.conceptualJudgement,
        endorsementStatus: endorsed,
      })
      byStudent.set(grade.studentId, entry)
    }
  }

  return [...byStudent.values()].sort((a, b) => a.lastName.localeCompare(b.lastName, 'es'))
}

/** PDF de la libreta completa (RF-120). */
r.get('/:id/exports/pdf', requirePermission('gradebook.export'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return

    const scale = await loadPeriodScale(ctx.row)
    const students = await buildPdfStudents(ctx.row, scale?.levels ?? [])
    const meta = metaOf(ctx.row)

    const buffer = await generateGradeBookPdf({ meta, students, decimals: scale?.decimals ?? 0 })
    return sendBuffer(
      req,
      res,
      buffer,
      exportFilename([meta.subjectName, meta.courseName, meta.schoolYearLabel], 'pdf'),
      'application/pdf',
    )
  } catch (error) {
    console.error('[gradebook] export pdf:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/** Informe individual de un estudiante (RF-120). */
r.get('/:id/exports/students/:studentId/pdf', requirePermission('gradebook.export'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return

    const scale = await loadPeriodScale(ctx.row)
    const students = await buildPdfStudents(ctx.row, scale?.levels ?? [], req.params.studentId)
    if (students.length === 0) {
      return res.status(404).json({ message: 'El estudiante no tiene cierres en esta libreta.' })
    }

    const meta = metaOf(ctx.row)
    const buffer = await generateStudentReportPdf({ meta, student: students[0], decimals: scale?.decimals ?? 0 })
    return sendBuffer(
      req,
      res,
      buffer,
      exportFilename([students[0].lastName, students[0].firstName, meta.subjectName], 'pdf'),
      'application/pdf',
    )
  } catch (error) {
    console.error('[gradebook] export student pdf:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/** Excel de orales/escritos/otras actividades de un solo alumno. */
// Exportar es `gradebook.export`, como el resto de las descargas: con `read` alcanzaba para que
// inspección bajara el Excel de cualquier alumno aunque no pudiera bajar el PDF.
r.get('/:id/exports/students/:studentId/xlsx', requirePermission('gradebook.export'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return

    const studentId = String(req.params.studentId || '')
    const roster = await loadRosterForScope({
      schoolYearId: ctx.row.schoolYearId,
      courseOfferingId: ctx.row.courseOfferingId,
      orientationId: ctx.row.orientationId,
      courseOrientationId: ctx.row.courseOrientationId,
    })
    const student = roster.find((s) => s.studentId === studentId)
    if (!student) return res.status(404).json({ message: 'El estudiante no está en esta libreta.' })

    const grades = await prisma.assessmentGrade.findMany({
      where: {
        studentId,
        assessment: { gradeBookId: ctx.row.id, deletedAt: null },
      },
      select: {
        valueHundredths: true,
        isAbsent: true,
        comment: true,
        assessment: {
          select: {
            date: true,
            title: true,
            activityType: { select: { name: true } },
            period: { select: { name: true, sortOrder: true } },
            gradingScale: { select: { decimals: true } },
          },
        },
      },
      orderBy: [{ assessment: { period: { sortOrder: 'asc' } } }, { assessment: { date: 'asc' } }],
    })

    const meta = metaOf(ctx.row)
    const workbook = new ExcelJS.Workbook()
    buildStudentEvaluationsSheet(
      workbook,
      meta,
      {
        studentId: student.studentId,
        lastName: student.lastName,
        firstName: student.firstName,
        documentId: student.documentId,
      },
      grades.map((g) => ({
        periodName: g.assessment.period.name,
        date: g.assessment.date.toISOString().slice(0, 10),
        concept: g.assessment.activityType?.name || g.assessment.title,
        valueHundredths: g.valueHundredths,
        isAbsent: g.isAbsent,
        comment: g.comment || g.assessment.title,
        decimals: g.assessment.gradingScale.decimals,
      })),
    )

    const buffer = Buffer.from(await workbook.xlsx.writeBuffer())
    return sendBuffer(
      req,
      res,
      buffer,
      exportFilename([student.lastName, student.firstName, meta.subjectName, 'evaluaciones'], 'xlsx'),
      XLSX_TYPE,
    )
  } catch (error) {
    console.error('[gradebook] export student xlsx:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})


// ─── Libro del Profesor: planificación y desarrollo del curso ───────────────

const planningSchema = z.object({
  formative: z.string().max(20000).nullish(),
  replanning: z.string().max(20000).nullish(),
  attachments: z.string().trim().max(2000).nullish(),
})

const developmentSchema = z.object({
  date: ymdSchema,
  hoursTaught: z.number().int().min(0).max(24).default(0),
  hoursNotTaught: z.number().int().min(0).max(24).default(0),
  description: z.string().trim().min(1).max(4000),
  attachments: z.string().trim().max(2000).nullish(),
})

/**
 * Planificación y desarrollo se escriben con `gradebook.plan`, no con `grade`: es del docente (y de
 * administración); Dirección los lee para el seguimiento, pero no los edita. El `canEdit` que ve
 * la pantalla sale de `canPlan`.
 *
 * El ciclo cerrado se responde antes que el permiso: sin esto, una libreta archivada decía "no
 * sos docente de esta libreta" en vez de "el ciclo está cerrado".
 */
function planWriteBlock(ctx: { row: { status: string }; access: { canPlan: boolean } }, res: any): boolean {
  if (ctx.row.status === 'ARCHIVED') {
    res.status(409).json({ message: GRADE_BLOCK_MESSAGES.ARCHIVED, code: 'SCHOOL_YEAR_CLOSED' })
    return true
  }
  if (!ctx.access.canPlan) {
    res.status(403).json({ message: GRADE_BLOCK_MESSAGES.NOT_ASSIGNED, code: 'NOT_ASSIGNED' })
    return true
  }
  return false
}

/** ¿Escribe alguien que no es el docente? Eso es una corrección y queda auditada. */
function isSupervisorWrite(access: { level: string }): boolean {
  return access.level !== 'OWNER' && access.level !== 'SUBSTITUTE'
}

/** La planificación se crea al vuelo la primera vez que alguien la abre. */
r.get('/:id/planning', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return

    const planning = await prisma.gradeBookPlanning.findUnique({
      where: { gradeBookId: ctx.row.id },
      include: { updatedBy: { select: { name: true } } },
    })
    return res.json({
      data: planning
        ? {
            gradeBookId: planning.gradeBookId,
            formative: planning.formative,
            replanning: planning.replanning,
            attachments: planning.attachments,
            updatedAt: planning.updatedAt.toISOString(),
            updatedByName: planning.updatedBy?.name ?? null,
          }
        : { gradeBookId: ctx.row.id, formative: null, replanning: null, attachments: null, updatedAt: null, updatedByName: null },
      canEdit: ctx.access.canPlan,
    })
  } catch (error) {
    console.error('[gradebook] planning:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

r.put('/:id/planning', requirePermission('gradebook.plan'), async (req: any, res) => {
  const parsed = planningSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })

  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return
    if (planWriteBlock(ctx, res)) return

    const d = parsed.data
    const actorUserId = req.user?.id ?? req.user?.sub
    const data = {
      formative: d.formative ?? null,
      replanning: d.replanning ?? null,
      attachments: d.attachments ?? null,
      updatedByUserId: actorUserId,
    }
    const supervisor = isSupervisorWrite(ctx.access)
    // La planificación se reescribe entera: cada parte que cambia deja su versión anterior.
    const { saved, changedFields } = await prisma.$transaction(async (tx) => {
      const before = await tx.gradeBookPlanning.findUnique({
        where: { gradeBookId: ctx.row.id },
        select: { formative: true, replanning: true, attachments: true },
      })
      const row = await tx.gradeBookPlanning.upsert({
        where: { gradeBookId: ctx.row.id },
        update: data,
        create: { gradeBookId: ctx.row.id, ...data },
      })
      const fields = await recordTextRevisions(tx, {
        gradeBookId: ctx.row.id,
        before: {
          PLANNING_FORMATIVE: before?.formative ?? null,
          PLANNING_REPLANNING: before?.replanning ?? null,
          PLANNING_ATTACHMENTS: before?.attachments ?? null,
        },
        after: { PLANNING_FORMATIVE: data.formative, PLANNING_REPLANNING: data.replanning, PLANNING_ATTACHMENTS: data.attachments },
        origin: supervisor ? 'ADMIN_CORRECTION' : 'TEACHER',
        actorUserId: actorUserId ?? null,
      })
      return { saved: row, changedFields: fields }
    })
    if (supervisor && changedFields.length > 0) {
      recordAuditEvent({
        action: AuditAction.GRADEBOOK_PLANNING_UPDATED,
        actorUserId: actorUserId ?? null,
        req,
        entityType: 'GradeBook',
        entityId: ctx.row.id,
        metadata: { gradeBookId: ctx.row.id, changedFields } as never,
      })
    }
    return res.json({ data: saved })
  } catch (error) {
    console.error('[gradebook] planning save:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

const textHistoryQuerySchema = z.object({
  section: z.enum(['planning', 'group-report']),
  periodId: z.string().uuid().optional(),
})

/**
 * Versiones de la planificación o del informe del grupo de un período: quién cambió qué texto y
 * cuándo, con el anterior y el nuevo (`services/gradebook/text-history.ts`). Lo lee quien lee la
 * libreta; el suplente no (como la planificación).
 */
r.get('/:id/text-history', requirePermission('gradebook.read'), async (req: any, res) => {
  const parsed = textHistoryQuerySchema.safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })
  if (parsed.data.section === 'group-report' && !parsed.data.periodId) {
    return res.status(400).json({ message: 'Falta el período.', code: 'PERIOD_REQUIRED' })
  }
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return
    const planning = parsed.data.section === 'planning'
    const data = await loadTextHistory({
      gradeBookId: ctx.row.id,
      fields: planning ? PLANNING_FIELDS : ['GROUP_REPORT'],
      periodId: planning ? null : parsed.data.periodId,
    })
    return res.json({ data })
  } catch (error) {
    console.error('[gradebook] text history:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/** Desarrollo del curso: el registro clase a clase, con el total de horas dictadas. */
r.get('/:id/development', requirePermission('gradebook.read'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return

    const from = typeof req.query.from === 'string' && isYmd(req.query.from) ? parseYmd(req.query.from) : undefined
    const to = typeof req.query.to === 'string' && isYmd(req.query.to) ? parseYmd(req.query.to) : undefined
    const search = typeof req.query.q === 'string' ? req.query.q.trim() : ''

    const entries = await prisma.courseDevelopmentEntry.findMany({
      where: {
        gradeBookId: ctx.row.id,
        ...(from || to ? { date: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
        ...(search ? { description: { contains: search, mode: 'insensitive' as const } } : {}),
      },
      orderBy: { date: 'desc' },
      take: 500,
    })

    // Los totales salen del conjunto completo, no del filtro: son del curso, no de la búsqueda.
    const totals = await prisma.courseDevelopmentEntry.aggregate({
      where: { gradeBookId: ctx.row.id },
      _sum: { hoursTaught: true, hoursNotTaught: true },
    })

    return res.json({
      data: entries.map((e) => ({ ...e, date: e.date.toISOString().slice(0, 10) })),
      totals: {
        hoursTaught: totals._sum.hoursTaught ?? 0,
        hoursNotTaught: totals._sum.hoursNotTaught ?? 0,
      },
      canEdit: ctx.access.canPlan,
    })
  } catch (error) {
    console.error('[gradebook] development:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

function isYmd(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
}

r.post('/:id/development', requirePermission('gradebook.plan'), async (req: any, res) => {
  const parsed = developmentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })

  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return
    if (planWriteBlock(ctx, res)) return

    const d = parsed.data
    const created = await prisma.courseDevelopmentEntry.create({
      data: {
        gradeBookId: ctx.row.id,
        date: parseYmd(d.date),
        hoursTaught: d.hoursTaught ?? 0,
        hoursNotTaught: d.hoursNotTaught ?? 0,
        description: d.description,
        attachments: d.attachments ?? null,
        createdByUserId: req.user?.id ?? req.user?.sub,
      },
    })
    return res.status(201).json({ data: { ...created, date: created.date.toISOString().slice(0, 10) } })
  } catch (error) {
    console.error('[gradebook] development create:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/** Lo que queda en la auditoría de un registro de clase: alcanza para saber qué se tocó. */
function developmentSnapshot(entry: { date: Date; hoursTaught: number; hoursNotTaught: number; description: string }) {
  return {
    date: entry.date.toISOString().slice(0, 10),
    hoursTaught: entry.hoursTaught,
    hoursNotTaught: entry.hoursNotTaught,
    description: entry.description,
  }
}

/** Corrige un registro de clase. Antes había que borrarlo y volver a cargarlo. */
r.patch('/:id/development/:entryId', requirePermission('gradebook.plan'), async (req: any, res) => {
  const parsed = developmentSchema.partial().safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })

  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return
    if (planWriteBlock(ctx, res)) return

    const current = await prisma.courseDevelopmentEntry.findFirst({
      where: { id: req.params.entryId, gradeBookId: ctx.row.id },
    })
    if (!current) return res.status(404).json({ message: 'Registro no encontrado' })

    const d = parsed.data
    const updated = await prisma.courseDevelopmentEntry.update({
      where: { id: current.id },
      data: {
        ...(d.date === undefined ? {} : { date: parseYmd(d.date) }),
        ...(d.hoursTaught === undefined ? {} : { hoursTaught: d.hoursTaught }),
        ...(d.hoursNotTaught === undefined ? {} : { hoursNotTaught: d.hoursNotTaught }),
        ...(d.description === undefined ? {} : { description: d.description }),
        ...(d.attachments === undefined ? {} : { attachments: d.attachments ?? null }),
      },
    })
    recordAuditEvent({
      action: AuditAction.GRADEBOOK_DEVELOPMENT_UPDATED,
      actorUserId: req.user?.id ?? req.user?.sub ?? null,
      req,
      entityType: 'CourseDevelopmentEntry',
      entityId: current.id,
      metadata: { gradeBookId: ctx.row.id, before: developmentSnapshot(current), after: developmentSnapshot(updated) } as never,
    })
    return res.json({ data: { ...updated, date: updated.date.toISOString().slice(0, 10) } })
  } catch (error) {
    console.error('[gradebook] development update:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

r.delete('/:id/development/:entryId', requirePermission('gradebook.plan'), async (req: any, res) => {
  try {
    const ctx = await loadContext(req, res)
    if (!ctx) return
    if (planWriteBlock(ctx, res)) return

    const current = await prisma.courseDevelopmentEntry.findFirst({
      where: { id: req.params.entryId, gradeBookId: ctx.row.id },
    })
    if (!current) return res.status(404).json({ message: 'Registro no encontrado' })

    await prisma.courseDevelopmentEntry.delete({ where: { id: current.id } })
    // Lo borrado se puede reconstruir desde la auditoría: es el cuaderno del docente.
    await recordAuditEventNow({
      action: AuditAction.GRADEBOOK_DEVELOPMENT_DELETED,
      actorUserId: req.user?.id ?? req.user?.sub ?? null,
      req,
      entityType: 'CourseDevelopmentEntry',
      entityId: current.id,
      metadata: { gradeBookId: ctx.row.id, entry: developmentSnapshot(current) } as never,
    })
    return res.json({ ok: true })
  } catch (error) {
    console.error('[gradebook] development delete:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

export default r
