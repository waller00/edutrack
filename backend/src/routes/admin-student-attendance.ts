import { Router } from 'express'
import { requirePermission } from '../middlewares/auth.js'
import { z } from 'zod'
import { prisma } from '../db/prisma.js'
import { isYmdDateString } from '../config/app-timezone.js'
import { todayUruguayYmd } from '../services/events/event-versioning.js'
import { resolveSchoolYearIdForList } from '../services/school-year-service.js'
import { FULL_ABSENCE, HALF_ABSENCE, countsByDay } from '../services/student-attendance/absence-weight.js'
import { AuditAction } from '@prisma/client'
import { recordAuditEventNow } from '../services/audit-log.js'
import { clampPendingRange } from '../services/student-attendance/pending.js'
import { justifyStudentAbsence } from '../services/student-attendance/justify.js'
import { loadPendingOccurrences } from '../services/student-attendance/pending-loader.js'
import {
  createJustificationRange,
  listJustificationRanges,
  revokeJustificationRange,
  searchJustifiableStudents,
} from '../services/student-attendance/justification-range.js'
import {
  consolidateRange,
  overallTotals,
  totalsBySubject,
  type AttendanceCell,
} from '../services/student-attendance/consolidation.js'
import { getStudentRollCallSettings } from '../config/system-settings.js'
import { occurrenceDateOf, RollCallError } from '../services/student-attendance/roll-call.js'
import { findNonWorkingDayForDate } from '../services/non-working-days.js'
import {
  classifyOccurrence,
  isOccurrenceOk,
  OCCURRENCE_ERROR_MESSAGE,
} from '../services/student-attendance/occurrence.js'
import { computeOpensAt } from '../services/student-attendance/edit-window.js'
import { CLASS_EVENT_INCLUDE } from '../services/student-attendance/my-classes.js'
import { PERSON_SELECT, personRef } from '../services/student-attendance/person.js'

const r = Router()

/** Directorio de asistencia: sólo alumnos matriculados en el ciclo elegido. */
r.get('/students', async (req: any, res) => {
  const parsed = z.object({
    q: z.string().trim().max(80).default(''),
    page: z.coerce.number().int().min(1).default(1),
  }).safeParse(req.query)
  if (!parsed.success) return res.status(400).json({ message: 'Parámetros inválidos' })
  try {
    const schoolYearId = await resolveSchoolYearIdForList(prisma, {
      role: req.user?.role,
      // Montado con alcance `all`: quien llega ve todo el centro y elige el ciclo.
      institutionWide: true,
      requestedSchoolYearId: req.query.schoolYearId ? String(req.query.schoolYearId) : undefined,
    })
    if (!schoolYearId) return res.status(400).json({ message: 'No hay ciclo lectivo seleccionado' })
    const where = {
      schoolYearId,
      enrollmentStatus: 'ACTIVE' as const,
      AND: parsed.data.q.split(/\s+/).filter(Boolean).slice(0, 5).map((term) => ({
        OR: [
          { student: { firstName: { contains: term, mode: 'insensitive' as const } } },
          { student: { lastName: { contains: term, mode: 'insensitive' as const } } },
          { student: { documentId: { contains: term } } },
          { courseOffering: { course: { name: { contains: term, mode: 'insensitive' as const } } } },
        ],
      })),
    }
    const pageSize = 25
    const [rows, total] = await Promise.all([
      prisma.studentEnrollment.findMany({
        where,
        select: {
          student: { select: { id: true, firstName: true, lastName: true, documentId: true } },
          courseOffering: { select: { course: { select: { name: true } } } },
        },
        orderBy: [{ student: { lastName: 'asc' } }, { student: { firstName: 'asc' } }, { id: 'asc' }],
        skip: (parsed.data.page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.studentEnrollment.count({ where }),
    ])
    return res.json({
      data: rows.map((row) => ({ ...row.student, courseName: row.courseOffering?.course?.name ?? null })),
      total, page: parsed.data.page, pageSize,
    })
  } catch (error) {
    console.error('[admin-student-attendance] students:', error)
    return res.status(500).json({ message: 'No se pudieron cargar los estudiantes' })
  }
})

const pendingQuerySchema = z.object({
  from: z.string().refine(isYmdDateString, 'Fecha desde inválida').optional(),
  to: z.string().refine(isYmdDateString, 'Fecha hasta inválida').optional(),
  courseOfferingId: z.string().uuid().optional(),
  subjectId: z.string().uuid().optional(),
  teacherUserId: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})

const justifySchema = z.object({
  type: z.enum(['ABSENCE', 'LATE_ARRIVAL', 'OTHER']).default('ABSENCE'),
  reason: z.string().trim().min(3).max(500),
  notes: z.string().trim().max(1000).nullish(),
  attachment: z.string().trim().max(2000).nullish(),
  /**
   * Cuánto pesa la falta: 100 (entera) o 50 (media). Lo decide adscripción caso por caso — el
   * liceo no tiene una regla automática— y por eso viaja acá y no se deriva del estado.
   */
  absenceWeightHundredths: z
    .union([z.literal(FULL_ABSENCE), z.literal(HALF_ABSENCE)], {
      errorMap: () => ({ message: 'La falta vale 100 (entera) o 50 (media)' }),
    })
    .nullish(),
})

/**
 * Listas sin pasar en un rango.
 *
 * No hay filas PENDING pre-creadas (la recurrencia no se materializa), así que el pendiente
 * se calcula: se expanden las ocurrencias del rango y se restan las sesiones ya tomadas.
 * Los días no laborables y las sesiones se traen en UNA consulta cada uno, nunca por ocurrencia.
 */
r.get('/pending', async (req: any, res) => {
  try {
    const parsed = pendingQuerySchema.safeParse(req.query)
    if (!parsed.success) {
      return res.status(400).json({ message: 'Parámetros inválidos', errors: parsed.error.errors })
    }
    const today = todayUruguayYmd()
    const requestedFrom = parsed.data.from ?? today
    const requestedTo = parsed.data.to ?? today
    if (requestedTo < requestedFrom) {
      return res.status(400).json({ message: 'El rango de fechas es inválido' })
    }
    const { from, to, clamped } = clampPendingRange(requestedFrom, requestedTo)

    const schoolYearId = await resolveSchoolYearIdForList(prisma, {
      role: req.user?.role,
      // Montado con alcance `all`: quien llega ve todo el centro y elige el ciclo.
      institutionWide: true,
      requestedSchoolYearId: req.query.schoolYearId ? String(req.query.schoolYearId) : undefined,
    })
    if (!schoolYearId) return res.status(400).json({ message: 'No hay ciclo lectivo activo' })

    const rows = await loadPendingOccurrences({
      schoolYearId,
      from,
      to,
      teacherUserId: parsed.data.teacherUserId,
      courseOfferingId: parsed.data.courseOfferingId,
      subjectId: parsed.data.subjectId,
    })
    const start = (parsed.data.page - 1) * parsed.data.pageSize

    return res.json({
      total: rows.length,
      page: parsed.data.page,
      pageSize: parsed.data.pageSize,
      rangeClamped: clamped,
      from,
      to,
      data: rows.slice(start, start + parsed.data.pageSize),
    })
  } catch (error) {
    console.error('[admin-student-attendance] pending:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

r.post('/entries/:entryId/justify', requirePermission('student-attendance.justify', 'all'), async (req: any, res) => {
  try {
    const parsed = justifySchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })
    }
    const result = await justifyStudentAbsence({
      entryId: String(req.params.entryId),
      type: parsed.data.type,
      reason: parsed.data.reason,
      notes: parsed.data.notes ?? null,
      attachment: parsed.data.attachment ?? null,
      absenceWeightHundredths: parsed.data.absenceWeightHundredths ?? null,
      actorUserId: req.user?.id ?? req.user?.sub ?? null,
      req,
    })
    return res.json({ ...result, message: 'Justificación registrada correctamente' })
  } catch (error) {
    if (error instanceof RollCallError) {
      return res.status(error.statusCode).json({ message: error.message, code: error.code })
    }
    console.error('[admin-student-attendance] justify:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

const rangeSchema = z
  .object({
    studentId: z.string().uuid(),
    schoolYearId: z.string().uuid().optional(),
    fromYmd: z.string().refine(isYmdDateString, 'Fecha desde inválida'),
    toYmd: z.string().refine(isYmdDateString, 'Fecha hasta inválida'),
    reason: z.string().trim().min(3).max(500),
    notes: z.string().trim().max(1000).nullish(),
  })
  .refine((v) => v.fromYmd <= v.toYmd, { message: 'La fecha desde no puede ser posterior a la hasta', path: ['toYmd'] })

/** Un parámetro vacío (`?status=`) es lo mismo que no mandarlo. */
const optionalParam = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((value) => (value === '' ? undefined : value), schema.optional())

const rangeListSchema = z
  .object({
    studentId: optionalParam(z.string().uuid()),
    q: optionalParam(z.string().trim().max(80)),
    from: optionalParam(z.string().refine(isYmdDateString, 'Fecha desde inválida')),
    to: optionalParam(z.string().refine(isYmdDateString, 'Fecha hasta inválida')),
    status: optionalParam(z.enum(['active', 'revoked'])),
    courseOfferingId: optionalParam(z.string().uuid()),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: 'La fecha desde no puede ser posterior a la hasta', path: ['to'] })

function sendRollCallError(res: any, error: unknown, label: string) {
  if (error instanceof RollCallError) {
    return res.status(error.statusCode).json({ message: error.message, code: error.code })
  }
  console.error(`[admin-student-attendance] ${label}:`, error)
  return res.status(500).json({ message: 'Error interno del servidor' })
}

/**
 * Justificativos (certificado médico, viaje…) de cualquier nivel. Previos o posteriores: al
 * cargarlo justifica las ausencias ya marcadas en el período, y las que se marquen después entran
 * justificadas. Sólo `student-attendance.justify` con alcance `all`: administración, dirección y
 * adscripción.
 */
r.get('/justification-ranges', requirePermission('student-attendance.justify', 'all'), async (req: any, res) => {
  try {
    const parsed = rangeListSchema.safeParse(req.query)
    if (!parsed.success) {
      return res.status(400).json({ message: 'Parámetros inválidos', errors: parsed.error.errors })
    }
    const schoolYearId = await resolveSchoolYearIdForList(prisma, {
      role: req.user?.role,
      // Montado con alcance `all`: quien llega ve todo el centro y elige el ciclo.
      institutionWide: true,
      requestedSchoolYearId: req.query.schoolYearId ? String(req.query.schoolYearId) : undefined,
    })
    return res.json(await listJustificationRanges({ ...parsed.data, schoolYearId }))
  } catch (error) {
    return sendRollCallError(res, error, 'ranges list')
  }
})

/** Los grupos del ciclo con estudiantes matriculados: el filtro «Curso» de los justificativos. */
r.get('/groups', async (req: any, res) => {
  try {
    const schoolYearId = await resolveSchoolYearIdForList(prisma, {
      role: req.user?.role,
      // Montado con alcance `all`: quien llega ve todo el centro y elige el ciclo.
      institutionWide: true,
      requestedSchoolYearId: req.query.schoolYearId ? String(req.query.schoolYearId) : undefined,
    })
    if (!schoolYearId) return res.json({ data: [] })
    const offerings = await prisma.courseOffering.findMany({
      where: { schoolYearId, studentEnrollments: { some: {} } },
      select: { id: true, course: { select: { name: true } } },
    })
    const data = offerings
      .map((offering) => ({ id: offering.id, name: offering.course.name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true }))
    return res.json({ data })
  } catch (error) {
    console.error('[admin-student-attendance] groups:', error)
    return res.status(500).json({ message: 'No se pudieron cargar los grupos' })
  }
})

r.get('/justification-ranges/students', requirePermission('student-attendance.justify', 'all'), async (req: any, res) => {
  try {
    const q = String(req.query.q ?? '').trim()
    if (q.length < 2) return res.json({ data: [] })
    const schoolYearId = await resolveSchoolYearIdForList(prisma, {
      role: req.user?.role,
      // Montado con alcance `all`: quien llega ve todo el centro y elige el ciclo.
      institutionWide: true,
      requestedSchoolYearId: req.query.schoolYearId ? String(req.query.schoolYearId) : undefined,
    })
    return res.json({ data: await searchJustifiableStudents({ q: q.slice(0, 80), schoolYearId }) })
  } catch (error) {
    return sendRollCallError(res, error, 'range students')
  }
})

r.post('/justification-ranges', requirePermission('student-attendance.justify', 'all'), async (req: any, res) => {
  try {
    const parsed = rangeSchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })
    }
    const { studentId, schoolYearId, fromYmd, toYmd, reason, notes } = parsed.data
    const result = await createJustificationRange({
      studentId: studentId!,
      schoolYearId,
      fromYmd: fromYmd!,
      toYmd: toYmd!,
      reason: reason!,
      notes: notes ?? null,
      actorUserId: req.user?.id ?? req.user?.sub ?? null,
      req,
    })
    return res.status(201).json(result)
  } catch (error) {
    return sendRollCallError(res, error, 'range create')
  }
})

r.post(
  '/justification-ranges/:rangeId/revoke',
  requirePermission('student-attendance.justify', 'all'),
  async (req: any, res) => {
    try {
      const range = await revokeJustificationRange({
        rangeId: String(req.params.rangeId),
        actorUserId: req.user?.id ?? req.user?.sub ?? null,
        req,
      })
      return res.json({ range })
    } catch (error) {
      return sendRollCallError(res, error, 'range revoke')
    }
  },
)

/** Reabre una planilla cerrada para que el docente pueda corregirla. */
r.post('/sessions/:sessionId/reopen', requirePermission('student-attendance.manage', 'all'), async (req: any, res) => {
  try {
    const reason = String(req.body?.reason ?? '').trim()
    if (reason.length < 3) return res.status(400).json({ message: 'Indicá el motivo de la reapertura' })

    const session = await prisma.studentAttendanceSession.findUnique({ where: { id: String(req.params.sessionId) } })
    if (!session) return res.status(404).json({ message: 'Planilla no encontrada' })

    const updated = await prisma.studentAttendanceSession.update({
      where: { id: session.id },
      data: { lockedAt: null, lockedByUserId: null },
    })

    await recordAuditEventNow({
      action: AuditAction.STUDENT_ROLL_CALL_REOPENED,
      actorUserId: req.user?.id ?? req.user?.sub ?? null,
      req,
      entityType: 'StudentAttendanceSession',
      entityId: session.id,
      metadata: { reason, eventId: session.eventId, occurrenceYmd: session.occurrenceYmd },
    })

    return res.json({ ok: true, sessionId: updated.id })
  } catch (error) {
    console.error('[admin-student-attendance] reopen:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

const occurrenceParamsSchema = z.object({
  eventId: z.string().uuid('Identificador de clase inválido'),
  ymd: z.string().refine(isYmdDateString, 'Fecha inválida'),
})

const EMPTY_COUNTS = { PRESENT: 0, LATE: 0, ABSENT: 0, ABSENT_JUSTIFIED: 0 }

/**
 * Pase de lista de una clase en un día, para el modal de la Agenda: quién la da, si la lista se
 * pasó, quién y a qué hora, y cuántos presentes, tardes y ausentes hubo. Solo lectura.
 */
r.get('/sessions/:eventId/:ymd/status', async (req: any, res) => {
  try {
    const parsed = occurrenceParamsSchema.safeParse(req.params)
    if (!parsed.success) {
      return res.status(400).json({ message: 'Parámetros inválidos', errors: parsed.error.errors })
    }
    const { eventId, ymd } = parsed.data

    const event = await prisma.event.findUnique({ where: { id: eventId }, include: CLASS_EVENT_INCLUDE })
    if (!event) return res.status(404).json({ message: 'Clase no encontrada' })
    const occurrence = classifyOccurrence(event as any, ymd)
    if (!isOccurrenceOk(occurrence)) {
      return res.status(409).json({ message: OCCURRENCE_ERROR_MESSAGE[occurrence.code], code: occurrence.code })
    }

    const [substitution, session, nonWorking] = await Promise.all([
      (prisma as any).substitution.findUnique({
        where: { eventId_date: { eventId, date: occurrenceDateOf(ymd) } },
        select: { substitute: { select: PERSON_SELECT } },
      }),
      prisma.studentAttendanceSession.findUnique({
        where: { eventId_occurrenceYmd: { eventId, occurrenceYmd: ymd } },
        select: {
          status: true,
          takenAt: true,
          rosterSize: true,
          takenBy: { select: PERSON_SELECT },
          entries: { select: { status: true } },
        },
      }),
      findNonWorkingDayForDate(new Date(`${ymd}T00:00:00.000Z`)),
    ])

    const counts: Record<string, number> = { ...EMPTY_COUNTS }
    for (const entry of session?.entries ?? []) counts[entry.status] = (counts[entry.status] ?? 0) + 1

    return res.json({
      eventId,
      ymd,
      startAt: occurrence.startAt,
      endAt: occurrence.endAt,
      opensAt: computeOpensAt(occurrence.startAt),
      teacher: personRef((event as any).assignedUser),
      substitute: personRef(substitution?.substitute),
      nonWorkingDay: nonWorking?.reason ?? null,
      rollCall: {
        status: session?.status ?? 'PENDING',
        takenAt: session?.takenAt ?? null,
        takenBy: personRef(session?.takenBy)?.name ?? null,
        rosterSize: session?.rosterSize ?? null,
        counts,
      },
    })
  } catch (error) {
    console.error('[admin-student-attendance] occurrence status:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

const historyQuerySchema = z.object({
  from: z.string().refine(isYmdDateString, 'Fecha desde inválida').optional(),
  to: z.string().refine(isYmdDateString, 'Fecha hasta inválida').optional(),
})

/**
 * Ficha de asistencia de un estudiante.
 *
 * Todo lo agregado se DERIVA de las marcas por clase: no hay contadores persistidos que
 * puedan quedar desfasados. Las clases sin lista tomada no existen como filas, así que no
 * entran en ningún denominador.
 */
r.get('/students/:studentId', async (req: any, res) => {
  try {
    const parsed = historyQuerySchema.safeParse(req.query)
    if (!parsed.success) {
      return res.status(400).json({ message: 'Parámetros inválidos', errors: parsed.error.errors })
    }

    const student = await prisma.student.findUnique({
      where: { id: String(req.params.studentId) },
      select: { id: true, firstName: true, lastName: true, documentId: true },
    })
    if (!student) return res.status(404).json({ message: 'Estudiante no encontrado' })

    const schoolYearId = await resolveSchoolYearIdForList(prisma, {
      role: req.user?.role,
      // Montado con alcance `all`: quien llega ve todo el centro y elige el ciclo.
      institutionWide: true,
      requestedSchoolYearId: req.query.schoolYearId ? String(req.query.schoolYearId) : undefined,
    })

    const entries = await prisma.studentAttendanceEntry.findMany({
      where: {
        studentId: student.id,
        session: {
          ...(schoolYearId ? { schoolYearId } : {}),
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
        session: {
          select: {
            id: true,
            occurrenceYmd: true,
            startAt: true,
            endAt: true,
            subjectId: true,
            subject: { select: { name: true } },
            event: { select: { title: true } },
            courseOffering: { select: { course: { select: { level: true } } } },
          },
        },
      },
      orderBy: { session: { occurrenceYmd: 'asc' } },
    })

    const cells: AttendanceCell[] = entries.map((entry) => ({
      ymd: entry.session.occurrenceYmd,
      status: entry.status,
      subjectId: entry.session.subjectId,
      subjectName: entry.session.subject?.name ?? null,
    }))

    const settings = await getStudentRollCallSettings()
    // Un estudiante cursa un solo grupo por ciclo: el nivel de sus marcas es el suyo.
    const level =
      entries.map((e) => e.session.courseOffering?.course?.level).find((value) => value != null) ?? null
    const opts = { thresholdPercent: settings.dailyAbsenceThresholdPercent, level }

    return res.json({
      student,
      byDay: countsByDay(level),
      bySubject: totalsBySubject(cells),
      daily: consolidateRange(cells, opts),
      overall: overallTotals(cells, opts),
      entries: entries.map((entry) => ({
        entryId: entry.id,
        status: entry.status,
        note: entry.note,
        ymd: entry.session.occurrenceYmd,
        startAt: entry.session.startAt,
        endAt: entry.session.endAt,
        subject: entry.session.subject?.name ?? null,
        title: entry.session.event?.title ?? null,
      })),
    })
  } catch (error) {
    console.error('[admin-student-attendance] student history:', error)
    return res.status(500).json({ message: 'Error interno del servidor' })
  }
})

export default r
