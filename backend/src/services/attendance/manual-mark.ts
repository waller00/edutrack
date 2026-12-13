import type { Request } from 'express'
import { AuditAction, Prisma } from '@prisma/client'
import { prisma } from '../../db/prisma.js'
import { getAttendanceStatus } from '../../attendance/attendance-logic.js'
import { getAttendanceOperationalSettings } from '../../config/system-settings.js'
import {
  formatUruguayHhMm,
  uruguayWallToUtc,
  uruguayYmdEndOfDayToUtc,
  uruguayYmdOfInstant,
} from '../../config/app-timezone.js'
import { selectOrgRoleCode } from '../../identity/user-role-prisma.js'
import { MAX_ATTLOG_AGE_MS } from '../../integrations/zkteco/iclock-parser.js'
import { recordAuditEventNow } from '../audit-log.js'
import { materializeOriginalTeacherSubstitutionAbsence } from '../biometric-ingest-core.js'
import { findApprovedLicenseCoveringEventTime } from '../medicalLeaveReconciliation.js'
import { findNonWorkingDayForInstant } from '../non-working-days.js'
import { loadClassesForDay, withLicenses, type DayClassRow } from '../student-attendance/my-classes.js'
import { classifyOccurrence, isOccurrenceOk, type OccurrenceErrorCode } from '../student-attendance/occurrence.js'
import { occurrenceDateOf } from '../student-attendance/roll-call.js'
import { earlyEntryWindowMinutes } from './coverage-spans.js'

/**
 * Marcas del personal que el reloj no tomó y carga a mano Secretaría o Administración
 * (`attendance.update` con alcance `all`). Nadie carga su propia marca: el docente no tiene cómo.
 *
 * Es opcional: una clase sin marca del reloj ni carga es una ausencia, como siempre. La marca
 * cargada lleva la hora real que dice Secretaría, un motivo, quién la cargó y cuándo; queda
 * auditada y, si después llega la del reloj para ese turno, vale la del reloj
 * (`biometric-ingest-core.ts`).
 */

export type ManualMarkType = 'CHECK_IN' | 'CHECK_OUT'

/** De dónde salió una marca: del reloj, cargada a mano, u otra (anterior a la carga, o calculada). */
export type MarkOrigin = 'READER' | 'MANUAL' | 'OTHER'

/** Error de negocio de la carga: la ruta lo devuelve con su código y su mensaje. */
export class ManualMarkError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ManualMarkError'
  }
}

/** La nota que deja la carga en la marca: así se lee también en Observaciones de la liquidación. */
export const MANUAL_MARK_NOTE_PREFIX = 'Cargada a mano: '

export const MANUAL_MARK_REASON_MAX = 300

/** Una entrada guardada que dice que la persona no vino: la carga la reemplaza en la misma fila. */
const REPLACEABLE_ABSENCE_STATUSES = new Set(['ABSENT_NOT_JUSTIFIED', 'ABSENT_JUSTIFIED'])

/** Ausencias que una fila sin marca del reloj no deja pasar a presente sin cargar la marca. */
const ABSENCE_STATUSES_NEEDING_MARK = new Set(['ABSENT_NOT_JUSTIFIED', 'ABSENT_JUSTIFIED', 'SUBSTITUTED'])
const PRESENCE_STATUSES = new Set(['PRESENT', 'LATE'])

export const PRESENCE_NEEDS_MARK_MESSAGE =
  'Para darle presente, registrá la marca con su hora y el motivo, desde «Registrar marca».'

/**
 * ¿Se está por pasar a presente una ausencia que no vino del reloj ni de una carga? Antes era el
 * rodeo para «cargar» una presencia: quedaba a la hora planificada, sin salida ni motivo.
 */
export function presenceNeedsMark(
  previous: { status: string; manualRecordedAt?: Date | null; biometricPunch?: { id: string } | null },
  nextStatus: string | null | undefined,
): boolean {
  if (!nextStatus || !PRESENCE_STATUSES.has(nextStatus)) return false
  if (!ABSENCE_STATUSES_NEEDING_MARK.has(previous.status)) return false
  return !previous.biometricPunch && !previous.manualRecordedAt
}

type SlotMark = {
  id: string
  eventId?: string | null
  type: string
  status: string
  time: Date
  manualRecordedAt: Date | null
  biometricPunch: { id: string } | null
}

const SLOT_MARK_SELECT = {
  id: true,
  eventId: true,
  type: true,
  status: true,
  time: true,
  manualRecordedAt: true,
  biometricPunch: { select: { id: true } },
} as const

export function markOrigin(mark: Pick<SlotMark, 'manualRecordedAt' | 'biometricPunch'>): MarkOrigin {
  if (mark.biometricPunch) return 'READER'
  if (mark.manualRecordedAt) return 'MANUAL'
  return 'OTHER'
}

const ORIGIN_PHRASE: Record<MarkOrigin, string> = {
  READER: 'del reloj',
  MANUAL: 'cargada a mano',
  OTHER: 'registrada',
}

const TYPE_NOUN: Record<ManualMarkType, string> = { CHECK_IN: 'entrada', CHECK_OUT: 'salida' }

const OCCURRENCE_MESSAGE: Record<OccurrenceErrorCode, string> = {
  NOT_A_CLASS: 'Sólo se cargan marcas de clases.',
  EVENT_CANCELLED: 'La clase está cancelada.',
  NO_OCCURRENCE: 'Esa clase no se dictaba ese día.',
  OCCURRENCE_SUSPENDED: 'La clase estaba suspendida ese día.',
  OUT_OF_EFFECTIVE_WINDOW: 'Ese día la clase tenía otro horario: elegila de nuevo en la lista.',
  IS_EXCEPTION_CHILD: 'Elegí la clase desde la lista del día.',
}

const DAY_MS = 86_400_000

type ClassSlot = { startAt: Date; endAt: Date; isSubstitution: boolean; schoolYearId: string | null }

/** El día civil completo, como lo guardan el reloj y la carga (`date` = inicio del día). */
function dayRange(ymd: string) {
  return { gte: occurrenceDateOf(ymd), lte: uruguayYmdEndOfDayToUtc(ymd) }
}

function titularSchedule(event: Parameters<typeof classifyOccurrence>[0], ymd: string) {
  const occurrence = classifyOccurrence(event, ymd)
  if (!isOccurrenceOk(occurrence)) {
    throw new ManualMarkError(409, occurrence.code, OCCURRENCE_MESSAGE[occurrence.code])
  }
  return { startAt: occurrence.startAt, endAt: occurrence.endAt }
}

/**
 * La clase de esa persona ese día: el titular con la ocurrencia real del día (reprogramaciones y
 * suspensiones incluidas) y el suplente con el horario de su suplencia. Un día cubierto, la marca es
 * del suplente: al titular no se le carga.
 */
async function resolveClassSlot(userId: string, eventId: string, ymd: string): Promise<ClassSlot> {
  const event = await prisma.event.findUnique({ where: { id: eventId }, include: { childEvents: true } })
  if (!event) throw new ManualMarkError(404, 'EVENT_NOT_FOUND', 'La clase no existe.')
  if (event.type !== 'CLASE') throw new ManualMarkError(409, 'NOT_A_CLASS', OCCURRENCE_MESSAGE.NOT_A_CLASS)
  if (event.status === 'CANCELLED') throw new ManualMarkError(409, 'EVENT_CANCELLED', OCCURRENCE_MESSAGE.EVENT_CANCELLED)

  const substitution = await prisma.substitution.findUnique({
    where: { eventId_date: { eventId, date: occurrenceDateOf(ymd) } },
    select: { substituteUserId: true, startTime: true, endTime: true, substitute: { select: { name: true } } },
  })
  const isSubstitution = substitution?.substituteUserId === userId
  if (!isSubstitution && event.assignedUserId !== userId) {
    throw new ManualMarkError(409, 'NOT_ASSIGNED', 'Esa persona no daba esa clase ese día.')
  }
  if (!isSubstitution && substitution) {
    throw new ManualMarkError(
      409,
      'COVERED_BY_SUBSTITUTE',
      `Ese día la clase la cubrió ${substitution.substitute?.name ?? 'un suplente'}: la marca es de quien suplió.`,
    )
  }

  const schedule = isSubstitution
    ? { startAt: new Date(substitution.startTime), endAt: new Date(substitution.endTime) }
    : titularSchedule(event as any, ymd)
  // Una clase que cruza la medianoche termina al día siguiente.
  const endAt =
    schedule.endAt.getTime() < schedule.startAt.getTime() ? new Date(schedule.endAt.getTime() + DAY_MS) : schedule.endAt

  const nonWorkingDay = await findNonWorkingDayForInstant(schedule.startAt)
  if (nonWorkingDay) {
    throw new ManualMarkError(409, 'NON_WORKING_DAY', `Ese día no fue laborable: ${nonWorkingDay.reason}.`)
  }
  if (await findApprovedLicenseCoveringEventTime(userId, schedule.startAt, endAt)) {
    throw new ManualMarkError(409, 'ON_LICENSE', 'Tenía licencia en ese horario: la clase ya cuenta como justificada.')
  }
  return { startAt: schedule.startAt, endAt, isSubstitution, schoolYearId: event.schoolYearId ?? null }
}

/** «HH:mm» del día de la clase; la salida de madrugada de una clase que cruza la medianoche es del día siguiente. */
function instantFor(ymd: string, time: string, slot: ClassSlot, opensAtMs: number): Date {
  const [hh, mm] = time.split(':').map((part) => Number.parseInt(part, 10))
  const sameDay = uruguayWallToUtc(ymd, hh, mm)
  const crossesMidnight = uruguayYmdOfInstant(slot.endAt) !== ymd
  return crossesMidnight && sameDay.getTime() < opensAtMs ? new Date(sameDay.getTime() + DAY_MS) : sameDay
}

/** La hora tiene que ser posible: ya pasada, de los últimos 30 días y dentro de la clase. */
function timingRejection(type: ManualMarkType, at: Date, slot: ClassSlot, opensAtMs: number, now: Date): ManualMarkError | null {
  if (at.getTime() > now.getTime()) return new ManualMarkError(400, 'FUTURE_TIME', 'Esa hora todavía no llegó.')
  if (now.getTime() - at.getTime() > MAX_ATTLOG_AGE_MS) {
    return new ManualMarkError(400, 'TOO_OLD', 'Sólo se cargan marcas de los últimos 30 días, lo mismo que acepta el reloj.')
  }
  if (type === 'CHECK_OUT') {
    if (at.getTime() < slot.startAt.getTime()) {
      return new ManualMarkError(400, 'EXIT_BEFORE_START', `La clase empezó a las ${formatUruguayHhMm(slot.startAt)}: la salida tiene que ser después.`)
    }
    return null
  }
  if (at.getTime() < opensAtMs) {
    return new ManualMarkError(400, 'BEFORE_OPENING', `La entrada de esa clase se acepta desde las ${formatUruguayHhMm(new Date(opensAtMs))}.`)
  }
  if (at.getTime() > slot.endAt.getTime()) {
    return new ManualMarkError(400, 'AFTER_CLASS_END', `La clase terminó a las ${formatUruguayHhMm(slot.endAt)}: a esa hora no es una entrada.`)
  }
  return null
}

/** Con una marca de ese tipo que no es una ausencia, no se carga otra: se corrige con «Editar». */
function existingMarkRejection(type: ManualMarkType, marks: readonly SlotMark[]): ManualMarkError | null {
  const blocking = marks.find((mark) => mark.type === type && !REPLACEABLE_ABSENCE_STATUSES.has(mark.status))
  if (!blocking) return null
  return new ManualMarkError(
    409,
    'MARK_EXISTS',
    `Ya tiene ${TYPE_NOUN[type]} a las ${formatUruguayHhMm(new Date(blocking.time))} (${ORIGIN_PHRASE[markOrigin(blocking)]}). Para cambiarla, usá «Editar».`,
  )
}

function exitBeforeEntryRejection(at: Date, marks: readonly SlotMark[]): ManualMarkError | null {
  const entry = marks.find((mark) => mark.type === 'CHECK_IN' && !REPLACEABLE_ABSENCE_STATUSES.has(mark.status))
  if (!entry || at.getTime() >= new Date(entry.time).getTime()) return null
  return new ManualMarkError(
    400,
    'EXIT_BEFORE_ENTRY',
    `La entrada es de las ${formatUruguayHhMm(new Date(entry.time))}: la salida tiene que ser después.`,
  )
}

/** Dos cargas de la misma marca a la vez: una sola pasa, la otra recibe un 409. */
async function inSerializableTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(fn, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
      throw new ManualMarkError(409, 'CONCURRENT_MARK', 'Se estaba cargando una marca de esa clase al mismo tiempo: revisá la lista y volvé a intentar.')
    }
    throw error
  }
}

export const MANUAL_MARK_INCLUDE = {
  user: { select: { id: true, name: true, email: true, ...selectOrgRoleCode } },
  event: { select: { id: true, title: true, type: true, startTime: true, endTime: true } },
  manualRecordedBy: { select: { id: true, name: true } },
} as const

export type RecordManualMarkInput = {
  actorUserId: string | null
  userId: string
  eventId: string
  /** Día civil de la clase (`YYYY-MM-DD`). */
  ymd: string
  type: ManualMarkType
  /** Hora en Uruguay (`HH:mm`). */
  time: string
  reason: string
  req?: Request
  now?: Date
}

/**
 * Carga la marca de alguien del personal. Si esa clase tenía guardada una ausencia (de «Editar» o
 * de un justificativo), la marca la reemplaza en la misma fila. Si es la entrada de un suplente,
 * deja la fila `SUBSTITUTED` del titular igual que el reloj.
 */
export async function recordManualMark(input: RecordManualMarkInput) {
  const now = input.now ?? new Date()
  const reason = input.reason.trim()
  if (!reason) throw new ManualMarkError(400, 'REASON_REQUIRED', 'Escribí el motivo de la carga.')

  const slot = await resolveClassSlot(input.userId, input.eventId, input.ymd)
  const settings = await getAttendanceOperationalSettings()
  const opensAtMs = slot.startAt.getTime() - earlyEntryWindowMinutes(settings.classBridgeGapMinutes) * 60_000
  const at = instantFor(input.ymd, input.time, slot, opensAtMs)
  const timing = timingRejection(input.type, at, slot, opensAtMs, now)
  if (timing) throw timing

  const status = getAttendanceStatus({
    type: input.type,
    actualTime: at,
    startTime: slot.startAt,
    endTime: slot.endAt,
    hasApprovedLicense: false,
    lateToleranceMinutes: input.type === 'CHECK_OUT' ? settings.earlyExitToleranceMinutes : settings.lateToleranceMinutes,
  })
  const attendanceDate = occurrenceDateOf(input.ymd)

  const { saved, replacedStatus } = await inSerializableTransaction(async (tx) => {
    const marks: SlotMark[] = await tx.attendance.findMany({
      where: { userId: input.userId, eventId: input.eventId, date: dayRange(input.ymd) },
      select: SLOT_MARK_SELECT,
      orderBy: { time: 'asc' },
    })
    const rejection =
      existingMarkRejection(input.type, marks) ?? (input.type === 'CHECK_OUT' ? exitBeforeEntryRejection(at, marks) : null)
    if (rejection) throw rejection

    const replaced = marks.find((mark) => mark.type === input.type && REPLACEABLE_ABSENCE_STATUSES.has(mark.status)) ?? null
    const data = {
      type: input.type,
      status: status as any,
      date: attendanceDate,
      time: at,
      eventId: input.eventId,
      schoolYearId: slot.schoolYearId,
      notes: `${MANUAL_MARK_NOTE_PREFIX}${reason}`,
      manualRecordedAt: now,
      manualRecordedById: input.actorUserId,
      manualReason: reason,
    }
    const row = replaced
      ? await tx.attendance.update({ where: { id: replaced.id }, data, include: MANUAL_MARK_INCLUDE })
      : await tx.attendance.create({ data: { ...data, userId: input.userId }, include: MANUAL_MARK_INCLUDE })

    if (input.type === 'CHECK_IN' && slot.isSubstitution) {
      await materializeOriginalTeacherSubstitutionAbsence(tx, {
        substituteUserId: input.userId,
        eventId: input.eventId,
        attendanceDate,
      })
    }
    return { saved: row, replacedStatus: replaced?.status ?? null }
  })

  await recordAuditEventNow({
    action: AuditAction.ATTENDANCE_MANUAL_RECORDED,
    actorUserId: input.actorUserId,
    req: input.req,
    entityType: 'Attendance',
    entityId: saved.id,
    metadata: {
      userId: input.userId,
      eventId: input.eventId,
      date: input.ymd,
      type: input.type,
      time: formatUruguayHhMm(at),
      status,
      reason,
      ...(replacedStatus ? { replacedStatus } : {}),
    },
  })
  return saved
}

export type MarkSummary = { id: string; time: Date; status: string; origin: MarkOrigin; isAbsence: boolean }

export type ManualMarkBlockedReason = 'NON_WORKING_DAY' | 'ON_LICENSE' | 'COVERED_BY_SUBSTITUTE'

export type ManualMarkOption = {
  eventId: string
  title: string
  subject: string | null
  course: string | null
  orientation: string | null
  startAt: Date
  endAt: Date
  /** Desde cuándo se acepta la entrada: la misma anticipación que el reloj. */
  opensAt: Date
  isSubstitution: boolean
  blockedReason: ManualMarkBlockedReason | null
  blockedMessage: string | null
  entry: MarkSummary | null
  exit: MarkSummary | null
}

function blockedOf(row: DayClassRow & { onLicense: boolean }): { reason: ManualMarkBlockedReason; message: string } | null {
  if (row.nonWorkingDay) return { reason: 'NON_WORKING_DAY', message: `Día no laborable: ${row.nonWorkingDay}.` }
  if (row.onLicense) return { reason: 'ON_LICENSE', message: 'Tenía licencia: la clase ya cuenta como justificada.' }
  if (!row.isSubstitution && row.substitute) {
    return { reason: 'COVERED_BY_SUBSTITUTE', message: `La cubrió ${row.substitute.name}: la marca es de quien suplió.` }
  }
  return null
}

function summaryOf(marks: readonly SlotMark[], type: ManualMarkType): MarkSummary | null {
  const ofType = marks.filter((mark) => mark.type === type)
  const chosen = ofType.find((mark) => !REPLACEABLE_ABSENCE_STATUSES.has(mark.status)) ?? ofType[0]
  if (!chosen) return null
  return {
    id: chosen.id,
    time: chosen.time,
    status: chosen.status,
    origin: markOrigin(chosen),
    isAbsence: REPLACEABLE_ABSENCE_STATUSES.has(chosen.status),
  }
}

/** Los días que se pueden cargar: de hace 30 días (lo que acepta el reloj) a hoy. */
export function manualMarkDateRange(now: Date = new Date()) {
  return { earliestDate: uruguayYmdOfInstant(new Date(now.getTime() - MAX_ATTLOG_AGE_MS)), latestDate: uruguayYmdOfInstant(now) }
}

/**
 * Las clases de una persona un día, con sus marcas y si admiten carga. La pantalla ofrece sólo lo
 * que después se puede guardar: las que no, dicen por qué.
 */
export async function loadManualMarkOptions(params: { userId: string; ymd: string; now?: Date }) {
  const now = params.now ?? new Date()
  const rows = await withLicenses(
    await loadClassesForDay({ userId: params.userId, scope: 'own', ymd: params.ymd, now }),
    params.userId,
    params.ymd,
  )
  const settings = await getAttendanceOperationalSettings()
  const earlyMinutes = earlyEntryWindowMinutes(settings.classBridgeGapMinutes)
  const marks: SlotMark[] = rows.length
    ? await prisma.attendance.findMany({
        where: { userId: params.userId, eventId: { in: rows.map((row) => row.eventId) }, date: dayRange(params.ymd) },
        select: SLOT_MARK_SELECT,
        orderBy: { time: 'asc' },
      })
    : []

  const classes: ManualMarkOption[] = rows.map((row) => {
    const own = marks.filter((mark) => mark.eventId === row.eventId)
    const blocked = blockedOf(row)
    return {
      eventId: row.eventId,
      title: row.title,
      subject: row.subject,
      course: row.course,
      orientation: row.orientation,
      startAt: row.startAt,
      endAt: row.endAt,
      opensAt: new Date(row.startAt.getTime() - earlyMinutes * 60_000),
      isSubstitution: row.isSubstitution,
      blockedReason: blocked?.reason ?? null,
      blockedMessage: blocked?.message ?? null,
      entry: summaryOf(own, 'CHECK_IN'),
      exit: summaryOf(own, 'CHECK_OUT'),
    }
  })
  return {
    date: params.ymd,
    ...manualMarkDateRange(now),
    // Para que la pantalla diga antes de guardar cómo va a quedar (Presente, Tarde, Salida anticipada).
    lateToleranceMinutes: settings.lateToleranceMinutes,
    earlyExitToleranceMinutes: settings.earlyExitToleranceMinutes,
    classes,
  }
}
