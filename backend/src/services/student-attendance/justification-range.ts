import { AuditAction, type Prisma } from '@prisma/client'
import { prisma } from '../../db/prisma.js'
import { isYmdDateString } from '../../config/app-timezone.js'
import { foldForSearch } from '../../lib/strings.js'
import { recordAuditEventNow } from '../audit-log.js'
import { justifyEntryTx } from './justify.js'
import { RollCallError } from './roll-call.js'

/**
 * Justificativos: el papel (certificado médico, constancia de viaje, de duelo…) que justifica las
 * faltas de un estudiante en un período. En la pantalla se llaman así; en el modelo, rango de
 * justificación (`StudentAbsenceJustificationRange`).
 *
 * Los cargan administración, dirección y adscripción (`student-attendance.justify` con alcance
 * `all`), para estudiantes de cualquier nivel. Sirve igual antes que después:
 * - cargado **después**, justifica en el momento las ausencias ya marcadas en el período;
 * - cargado **antes**, al pasar lista (`saveRollCall`) las ausencias de esos días entran ya
 *   justificadas.
 * Una llegada tarde no se toca (no se justifica: siempre vale media) y si el docente marca
 * presente, el alumno vino y gana su marca. Cuánto cuenta una falta justificada lo decide el nivel
 * (`absence-weight.ts`): en ciclo básico, media; en bachillerato, sigue siendo una falta.
 */

export type CreateRangeInput = {
  studentId: string
  schoolYearId?: string
  fromYmd: string
  toYmd: string
  reason: string
  notes?: string | null
  actorUserId?: string | null
  req?: any
}

export type ActiveRange = { id: string; reason: string; createdByUserId: string | null }

export async function createJustificationRange(input: CreateRangeInput) {
  const reason = input.reason?.trim()
  if (!reason) throw new RollCallError(400, 'REASON_REQUIRED', 'El motivo es obligatorio.')
  if (!isYmdDateString(input.fromYmd) || !isYmdDateString(input.toYmd)) {
    throw new RollCallError(400, 'INVALID_DATE', 'Las fechas deben ser YYYY-MM-DD.')
  }
  if (input.fromYmd > input.toYmd) {
    throw new RollCallError(400, 'INVALID_RANGE', 'La fecha desde no puede ser posterior a la fecha hasta.')
  }

  const enrollment = await prisma.studentEnrollment.findFirst({
    where: { studentId: input.studentId, enrollmentStatus: 'ACTIVE', ...(input.schoolYearId ? { schoolYearId: input.schoolYearId } : {}) },
    select: { schoolYearId: true },
    orderBy: { createdAt: 'desc' },
  })
  if (!enrollment) {
    throw new RollCallError(409, 'NO_ENROLLMENT', 'El estudiante no tiene matrícula activa.')
  }

  const result = await prisma.$transaction(async (tx) => {
    const range = await tx.studentAbsenceJustificationRange.create({
      data: {
        studentId: input.studentId,
        schoolYearId: enrollment.schoolYearId,
        fromYmd: input.fromYmd,
        toYmd: input.toYmd,
        reason,
        notes: input.notes?.trim() || null,
        createdByUserId: input.actorUserId ?? null,
      },
    })
    // Justificación posterior: las ausencias ya marcadas dentro del rango.
    const existing = await tx.studentAttendanceEntry.findMany({
      where: {
        studentId: input.studentId,
        status: 'ABSENT',
        session: {
          schoolYearId: enrollment.schoolYearId,
          occurrenceYmd: { gte: input.fromYmd, lte: input.toYmd },
        },
      },
      select: { id: true, note: true },
    })
    // La que el docente cambió entre la lectura y ahora ya no es ausencia: se saltea, no frena el rango.
    const justifiedEntryIds: string[] = []
    for (const entry of existing) {
      const done = await justifyEntryTx(tx, entry, {
        reason,
        notes: input.notes,
        actorUserId: input.actorUserId,
        rangeId: range.id,
      })
      if (done) justifiedEntryIds.push(entry.id)
    }
    return { range, justifiedEntryIds }
  })

  await recordAuditEventNow({
    action: AuditAction.STUDENT_ATTENDANCE_RANGE_JUSTIFIED,
    actorUserId: input.actorUserId ?? null,
    req: input.req,
    entityType: 'StudentAbsenceJustificationRange',
    entityId: result.range.id,
    metadata: {
      studentId: input.studentId,
      fromYmd: input.fromYmd,
      toYmd: input.toYmd,
      reason,
      justifiedEntryIds: result.justifiedEntryIds,
    },
  })

  return { range: result.range, justifiedCount: result.justifiedEntryIds.length }
}

/**
 * Revoca un rango para que deje de aplicarse a las listas que se pasen de acá en adelante.
 * Lo ya justificado **no** se deshace: fue un acto administrativo registrado, y si hay que
 * revertirlo se corrige la marca.
 */
export async function revokeJustificationRange(input: { rangeId: string; actorUserId?: string | null; req?: any }) {
  const range = await prisma.studentAbsenceJustificationRange.findUnique({ where: { id: input.rangeId } })
  if (!range) throw new RollCallError(404, 'RANGE_NOT_FOUND', 'No se encontró la justificación.')
  if (range.revokedAt) throw new RollCallError(409, 'ALREADY_REVOKED', 'La justificación ya estaba revocada.')

  const updated = await prisma.studentAbsenceJustificationRange.update({
    where: { id: range.id },
    data: { revokedAt: new Date(), revokedByUserId: input.actorUserId ?? null },
  })

  await recordAuditEventNow({
    action: AuditAction.STUDENT_ATTENDANCE_RANGE_REVOKED,
    actorUserId: input.actorUserId ?? null,
    req: input.req,
    entityType: 'StudentAbsenceJustificationRange',
    entityId: range.id,
    metadata: { studentId: range.studentId, fromYmd: range.fromYmd, toYmd: range.toYmd },
  })

  return updated
}

type SearchableStudent = { firstName: string; lastName: string; documentId: string | null }

/**
 * ¿Están todas las palabras buscadas? Cada una en el texto (sin tildes ni mayúsculas) o, si es
 * un número, en la cédula sin puntos ni guion: "5.123.456-7" encuentra la cédula 51234567.
 */
function matchesEveryWord(text: string, documentId: string | null, q: string | undefined): boolean {
  const words = foldForSearch(q ?? '').split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const folded = foldForSearch(text)
  const digits = (documentId ?? '').replaceAll(/\D/g, '')
  return words.every((word) => {
    if (folded.includes(word)) return true
    const wordDigits = word.replaceAll(/[.-]/g, '')
    return /^\d+$/.test(wordDigits) && digits.includes(wordDigits)
  })
}

/** "perez ana" y "ana pérez" encuentran a Ana Pérez; también su cédula. */
export function studentMatchesSearch(student: SearchableStudent, q: string | undefined): boolean {
  return matchesEveryWord(`${student.lastName} ${student.firstName}`, student.documentId, q)
}

/** Lo mismo, y además el motivo: "perez viaje" encuentra los viajes de Pérez. */
export function rangeMatchesSearch(range: { reason: string; student: SearchableStudent }, q: string | undefined): boolean {
  return matchesEveryWord(`${range.student.lastName} ${range.student.firstName} ${range.reason}`, range.student.documentId, q)
}

export type RangeStatusFilter = 'active' | 'revoked'

export type RangeListFilter = {
  studentId?: string
  schoolYearId?: string | null
  /** Nombre, apellido, cédula o motivo; sin tildes. */
  q?: string
  /** El período consultado: entra todo justificativo que cubra algún día de ese rango. */
  from?: string
  to?: string
  /** Activos (se siguen aplicando al pasar lista) o revocados. */
  status?: RangeStatusFilter
  /** El grupo del estudiante en el ciclo del justificativo. */
  courseOfferingId?: string
  page?: number
  pageSize?: number
}

const RANGE_LIST_SELECT = {
  id: true,
  studentId: true,
  schoolYearId: true,
  fromYmd: true,
  toYmd: true,
  reason: true,
  notes: true,
  createdAt: true,
  revokedAt: true,
  student: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      documentId: true,
      enrollments: { select: { schoolYearId: true, courseOffering: { select: { course: { select: { name: true } } } } } },
    },
  },
} satisfies Prisma.StudentAbsenceJustificationRangeSelect

type RangeListRow = Prisma.StudentAbsenceJustificationRangeGetPayload<{ select: typeof RANGE_LIST_SELECT }>

/** El curso que se muestra es el del estudiante en el ciclo del justificativo, no el de hoy. */
function serializeListedRange({ student, ...range }: RangeListRow) {
  const enrollment = student.enrollments.find((row) => row.schoolYearId === range.schoolYearId)
  return {
    ...range,
    student: {
      id: student.id,
      firstName: student.firstName,
      lastName: student.lastName,
      documentId: student.documentId,
      courseName: enrollment?.courseOffering?.course?.name ?? null,
    },
  }
}

/**
 * Los justificativos con sus filtros, como las licencias del personal: período, grupo, estado y
 * una búsqueda por nombre, cédula o motivo, paginados y con los totales de todo el filtro.
 *
 * La búsqueda se hace acá y no en la base porque la base no ignora tildes: "perez" tiene que
 * encontrar a Pérez. Lo demás filtra en la consulta, y lo que queda es lo de un ciclo.
 */
export async function listJustificationRanges(filter: RangeListFilter) {
  const and: Prisma.StudentAbsenceJustificationRangeWhereInput[] = []
  if (filter.studentId) and.push({ studentId: filter.studentId })
  if (filter.schoolYearId) and.push({ schoolYearId: filter.schoolYearId })
  if (filter.to) and.push({ fromYmd: { lte: filter.to } })
  if (filter.from) and.push({ toYmd: { gte: filter.from } })
  if (filter.status) and.push({ revokedAt: filter.status === 'active' ? null : { not: null } })
  if (filter.courseOfferingId) and.push({ student: { enrollments: { some: { courseOfferingId: filter.courseOfferingId } } } })

  const rows = await prisma.studentAbsenceJustificationRange.findMany({
    where: { AND: and },
    select: RANGE_LIST_SELECT,
    orderBy: [{ fromYmd: 'desc' }, { createdAt: 'desc' }],
  })
  const matching = rows.filter((row) => rangeMatchesSearch(row, filter.q))

  const pageSize = filter.pageSize ?? 50
  const total = matching.length
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const page = Math.min(Math.max(1, filter.page ?? 1), totalPages)
  const revoked = matching.filter((row) => row.revokedAt).length
  return {
    data: matching.slice((page - 1) * pageSize, page * pageSize).map(serializeListedRange),
    pagination: { page, pageSize, total, totalPages },
    summary: { total, active: total - revoked, revoked },
  }
}

/**
 * Estudiantes con matrícula activa, de cualquier nivel, para elegir a quién cargarle un
 * justificativo. Adscripción y dirección no tienen `students.manage`: este buscador es lo único
 * que necesitan ver.
 *
 * Sin texto trae a todos los del ciclo, con su grupo: la pantalla los muestra al abrir el buscador
 * y filtra por curso y al escribir. Con texto, los primeros 20 que coinciden (sin tildes).
 */
export async function searchJustifiableStudents(filter: { q?: string; schoolYearId?: string | null }) {
  const rows = await prisma.studentEnrollment.findMany({
    where: {
      enrollmentStatus: 'ACTIVE',
      ...(filter.schoolYearId ? { schoolYearId: filter.schoolYearId } : {}),
    },
    select: {
      courseOfferingId: true,
      student: { select: { id: true, firstName: true, lastName: true, documentId: true } },
      courseOffering: { select: { course: { select: { name: true } } } },
    },
    orderBy: [{ student: { lastName: 'asc' } }, { student: { firstName: 'asc' } }],
  })
  const students = rows.map((row) => ({
    ...row.student,
    courseOfferingId: row.courseOfferingId,
    courseName: row.courseOffering?.course?.name ?? null,
  }))
  if (!foldForSearch(filter.q ?? '')) return students
  return students.filter((student) => studentMatchesSearch(student, filter.q)).slice(0, 20)
}

/** Rango vigente que cubre `ymd`, por estudiante. Lo usa el pase de lista. */
export async function activeRangesFor(
  studentIds: readonly string[],
  ymd: string,
): Promise<Map<string, ActiveRange>> {
  if (studentIds.length === 0) return new Map()
  const rows = await prisma.studentAbsenceJustificationRange.findMany({
    where: {
      studentId: { in: [...studentIds] },
      revokedAt: null,
      fromYmd: { lte: ymd },
      toYmd: { gte: ymd },
    },
    select: { id: true, studentId: true, reason: true, createdByUserId: true },
    orderBy: { createdAt: 'asc' },
  })
  const byStudent = new Map<string, ActiveRange>()
  for (const row of rows) {
    if (!byStudent.has(row.studentId)) {
      byStudent.set(row.studentId, { id: row.id, reason: row.reason, createdByUserId: row.createdByUserId })
    }
  }
  return byStudent
}
