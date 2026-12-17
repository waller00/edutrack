import type { Event, Prisma, PrismaClient } from '@prisma/client'
import { uruguayYmdEndOfDayToUtc, uruguayYmdOfInstant } from '../../config/app-timezone.js'
import { generateRecurringInstances } from '../../events/events-query.js'
import { addDaysYmd, splitEventDefinitionForEdit } from './event-versioning.js'

/**
 * Cancelar o eliminar una serie que ya tuvo clases no se lleva su pasado.
 *
 * Asistencia del personal, Mis asistencias y la liquidación (`getPlannedInstances`) dejan afuera
 * todo evento cancelado, con su historia: cancelar en octubre una serie de marzo borraba de ahí las
 * clases que ya se dieron (y las ausencias de quien no vino). Una serie que ya tuvo clases y tiene
 * más se corta como una edición (`splitEventDefinitionForEdit`): la versión actual termina el último
 * día que ya tuvo clase y lo que viene pasa a una versión nueva, cancelada, que «Reactivar» devuelve.
 * Moodle trata esa versión como a cualquier serie cancelada o reemplazada: el docente conserva el
 * curso los días de gracia y después lo pierde. Sus cambios de un día y sus suplencias de ahí en
 * adelante se cancelan, como al dar de baja a alguien (`user-deactivation.ts`).
 *
 * Lo que todavía no empezó se cancela entero, como siempre. Lo que ya pasó entero (una clase
 * suelta, una serie terminada) también, pero la pantalla avisa antes (`GET /events/removal-preview`)
 * que sale de la asistencia y de la liquidación: es lo que se cargó por error.
 */

export type RemovalMode =
  /** Ya tuvo clases y tiene más: termina el `endsOn` y lo que viene queda cancelado. */
  | 'END'
  /** Todavía no empezó: se cancela entero. */
  | 'CANCEL'
  /** Ya pasó entero: cancelarlo lo saca de la asistencia del personal y de la liquidación. */
  | 'CANCEL_PAST'

export type RemovalPlan = {
  mode: RemovalMode
  /** Último día que conserva la serie (YYYY-MM-DD). Sólo con `END`. */
  endsOn: string | null
  /** Clases que ya empezaron: con `END` quedan; con `CANCEL_PAST` salen de la asistencia. */
  pastOccurrences: number
}

/** Lo que el plan necesita del evento. */
export const removalSelect = {
  id: true,
  title: true,
  status: true,
  description: true,
  userId: true,
  assignedUserId: true,
  isRecurring: true,
  recurrenceType: true,
  daysOfWeek: true,
  startDate: true,
  startTime: true,
  endTime: true,
  recurrenceEnd: true,
  effectiveFrom: true,
  effectiveUntil: true,
  supersededById: true,
  revisionOf: true,
} as const satisfies Prisma.EventSelect

export type RemovableEvent = {
  id: string
  status: string
  isRecurring: boolean | null
  recurrenceType: string | null
  daysOfWeek: number[] | null
  startDate: Date
  startTime: Date | null
  endTime: Date | null
  recurrenceEnd: Date | null
  effectiveFrom: Date | null
  effectiveUntil: Date | null
  supersededById: string | null
}

type Db = PrismaClient | Prisma.TransactionClient

/** Una serie de verdad: lo mismo que mira `expandRecurringEvent`. */
export function isSeries(event: Pick<RemovableEvent, 'isRecurring' | 'recurrenceType'>): boolean {
  return Boolean(event.isRecurring) && event.recurrenceType !== 'NONE'
}

/** Inicio de cada ocurrencia de la serie entre `from` y `to` (inclusive), salvo los días suspendidos. */
function occurrenceStarts(event: RemovableEvent, from: Date, to: Date, suspended: Set<string>): Date[] {
  if (to.getTime() < from.getTime()) return []
  return generateRecurringInstances(event, from, to)
    .map((instance) => new Date(instance.startTime))
    .filter((start) => !suspended.has(start.toISOString()))
}

/** El primer instante del día siguiente a `ymd` es posterior a todo lo de ese día. */
function endOfDay(ymd: string): Date {
  return uruguayYmdEndOfDayToUtc(ymd)
}

/**
 * ¿Sigue la serie después del día `cutYmd`? Se decide por fechas, sin mirar qué días tocan: ante la
 * duda la serie termina y nada de lo pasado se cancela (a lo sumo, la versión cancelada no tiene
 * días). Una versión reemplazada por una edición ya terminó.
 */
function continuesAfter(event: RemovableEvent, cutYmd: string): boolean {
  if (event.supersededById) return false
  const cutEnd = endOfDay(cutYmd).getTime()
  if (event.recurrenceEnd && event.recurrenceEnd.getTime() <= cutEnd) return false
  if (event.effectiveUntil && uruguayYmdOfInstant(event.effectiveUntil) <= cutYmd) return false
  return true
}

/**
 * Qué pasa al cancelar o eliminar el evento. `suspended` son los inicios (ISO) de los días que ya
 * estaban suspendidos: no cuentan como clases dadas.
 */
export function planRemoval(event: RemovableEvent, suspended: Set<string> = new Set(), now = new Date()): RemovalPlan {
  if (!isSeries(event)) {
    const start = event.startTime ?? event.startDate
    const started = Boolean(start) && new Date(start).getTime() <= now.getTime()
    return { mode: started ? 'CANCEL_PAST' : 'CANCEL', endsOn: null, pastOccurrences: started ? 1 : 0 }
  }

  const todayYmd = uruguayYmdOfInstant(now)
  const untilToday = event.recurrenceEnd && event.recurrenceEnd.getTime() < endOfDay(todayYmd).getTime()
    ? event.recurrenceEnd
    : endOfDay(todayYmd)
  const starts = occurrenceStarts(event, event.startDate, untilToday, suspended)
  const past = starts.filter((start) => start.getTime() <= now.getTime())
  if (past.length === 0) return { mode: 'CANCEL', endsOn: null, pastOccurrences: 0 }

  // La clase de hoy que todavía no empezó no queda: la serie termina ayer.
  const pendingToday = starts.length > past.length
  const cutYmd = pendingToday ? addDaysYmd(todayYmd, -1) : todayYmd
  if (!continuesAfter(event, cutYmd)) {
    return { mode: 'CANCEL_PAST', endsOn: null, pastOccurrences: past.length }
  }
  return { mode: 'END', endsOn: cutYmd, pastOccurrences: past.length }
}

/** Inicios de los días suspendidos de la serie (excepciones canceladas). */
async function suspendedStarts(db: Db, eventId: string): Promise<Set<string>> {
  const rows = await db.event.findMany({
    where: { parentEventId: eventId, status: 'CANCELLED' },
    select: { startDate: true },
  })
  return new Set(rows.map((row) => row.startDate.toISOString()))
}

export async function loadRemovalPlan(db: Db, event: RemovableEvent, now = new Date()): Promise<RemovalPlan> {
  if (!isSeries(event)) return planRemoval(event, new Set(), now)
  return planRemoval(event, await suspendedStarts(db, event.id), now)
}

/** Suplencias de la serie después del corte: se borran al terminarla. */
function futureSubstitutionsWhere(eventId: string, endsOn: string): Prisma.SubstitutionWhereInput {
  return { eventId, date: { gt: endOfDay(endsOn) } }
}

export async function countFutureSubstitutions(db: Db, eventId: string, endsOn: string): Promise<number> {
  return db.substitution.count({ where: futureSubstitutionsWhere(eventId, endsOn) })
}

export class SeriesChangedError extends Error {
  constructor() {
    super('La actividad cambió mientras se cancelaba. Volvé a cargar la agenda.')
  }
}

export type EndSeriesResult = {
  /** Versión nueva, cancelada, con lo que venía: «Reactivar» la devuelve. */
  futureVersionId: string
  /** Cambios de un día (suspensiones o cambios de horario) desde el corte que se cancelaron. */
  exceptionsCancelled: number
  /** Suplencias desde el corte que se borraron. */
  substitutionsRemoved: number
}

/** El más temprano de los dos, sin contar los que faltan. */
function earliest(a: Date | null, b: Date | null): Date | null {
  if (!a) return b
  if (!b) return a
  return a.getTime() <= b.getTime() ? a : b
}

/** Campos que la versión nueva copia de la actual: todo lo que define la serie. */
function futureVersionData(current: Event, note: string | null) {
  const description = note ? `${current.description || ''}\n\n${note}`.trim() : current.description
  return {
    title: current.title,
    description,
    type: current.type,
    status: 'CANCELLED' as const,
    startDate: current.startDate,
    endDate: current.endDate,
    startTime: current.startTime,
    endTime: current.endTime,
    location: current.location,
    userId: current.userId,
    assignedUserId: current.assignedUserId,
    schoolYearId: current.schoolYearId,
    courseOfferingId: current.courseOfferingId,
    orientationId: current.orientationId,
    courseOrientationId: current.courseOrientationId,
    subjectId: current.subjectId,
    recurrenceType: current.recurrenceType,
    // La versión nueva termina donde terminaba la serie (su `effectiveUntil` sale de acá).
    recurrenceEnd: earliest(current.recurrenceEnd, current.effectiveUntil),
    isRecurring: current.isRecurring,
    daysOfWeek: current.daysOfWeek,
  }
}

/**
 * Termina la serie el día `plan.endsOn`: lo pasado queda en la versión actual y lo que viene pasa a
 * una versión cancelada. `note` va en la descripción de esa versión (el motivo, o la marca de
 * eliminada). Si la serie cambió mientras tanto (otra cancelación, una edición), no hace nada.
 */
export async function endSeries(
  db: PrismaClient,
  eventId: string,
  plan: RemovalPlan,
  opts: { note?: string | null } = {},
): Promise<EndSeriesResult> {
  if (plan.mode !== 'END' || !plan.endsOn) throw new Error('endSeries necesita un plan END')
  const endsOn = plan.endsOn
  const cutEnd = endOfDay(endsOn)

  return db.$transaction(async (tx) => {
    const current = await tx.event.findUnique({ where: { id: eventId } })
    if (!current) throw new SeriesChangedError()

    // Reclama la serie: si otra cancelación o una edición la tocó, no matchea y no se sigue.
    const claimed = await tx.event.updateMany({
      where: { id: eventId, supersededById: null, status: { not: 'CANCELLED' } },
      data: { recurrenceEnd: cutEnd },
    })
    if (claimed.count !== 1) throw new SeriesChangedError()

    const future = await splitEventDefinitionForEdit(tx, {
      existing: { id: current.id, revisionOf: current.revisionOf ?? null },
      cutoffYmd: addDaysYmd(endsOn, 1),
      data: futureVersionData(current, opts.note ?? null),
    })

    // Un cambio de un día que quedó del otro lado del corte se cancela: la versión vieja ya no
    // llega a ese día y, suelto, seguiría contando como clase en la asistencia del personal.
    const exceptions = await tx.event.updateMany({
      where: { parentEventId: eventId, startDate: { gt: cutEnd }, status: { not: 'CANCELLED' } },
      data: { status: 'CANCELLED' },
    })

    const subs = await tx.substitution.findMany({
      where: futureSubstitutionsWhere(eventId, endsOn),
      select: { id: true, eventId: true, date: true, originalTeacherUserId: true },
    })
    for (const sub of subs) {
      // La marca "suplido" del titular de una clase que ya no va a pasar era una previsión.
      await tx.attendance.deleteMany({
        where: { userId: sub.originalTeacherUserId, eventId: sub.eventId, date: sub.date, type: 'CHECK_IN', status: 'SUBSTITUTED' },
      })
    }
    if (subs.length > 0) {
      await tx.substitution.deleteMany({ where: { id: { in: subs.map((sub) => sub.id) } } })
    }

    return { futureVersionId: future.id, exceptionsCancelled: exceptions.count, substitutionsRemoved: subs.length }
  })
}

export type RemovalPreview = RemovalPlan & {
  id: string
  title: string
  isRecurring: boolean
  /** Ya estaba cancelada: eliminarla sólo la marca. */
  alreadyCancelled: boolean
  /** Suplencias que se borran al terminar la serie (sólo con `END`). */
  futureSubstitutions: number
}

/**
 * La confirmación de la Agenda: qué pasa con cada actividad antes de cancelarla o eliminarla.
 * Tres consultas para cualquier cantidad (los días suspendidos y las suplencias van juntos).
 */
export async function previewRemovals(
  db: Db,
  rows: Array<RemovableEvent & { title: string }>,
  now = new Date(),
): Promise<RemovalPreview[]> {
  const seriesIds = rows.filter((row) => isSeries(row)).map((row) => row.id)
  const suspended = new Map<string, Set<string>>()
  if (seriesIds.length > 0) {
    const children = await db.event.findMany({
      where: { parentEventId: { in: seriesIds }, status: 'CANCELLED' },
      select: { parentEventId: true, startDate: true },
    })
    for (const child of children) {
      if (!child.parentEventId) continue
      const set = suspended.get(child.parentEventId) ?? new Set<string>()
      set.add(child.startDate.toISOString())
      suspended.set(child.parentEventId, set)
    }
  }

  const plans = rows.map((row) => ({ row, plan: planRemoval(row, suspended.get(row.id) ?? new Set(), now) }))
  const ending = plans.filter(({ row, plan }) => row.status !== 'CANCELLED' && plan.mode === 'END')
  const substitutions = new Map<string, number>()
  if (ending.length > 0) {
    // El corte es hoy o ayer: alcanza con traer desde ayer y contar cada una contra el suyo.
    const yesterday = addDaysYmd(uruguayYmdOfInstant(now), -1)
    const subs = await db.substitution.findMany({
      where: { eventId: { in: ending.map(({ row }) => row.id) }, date: { gt: endOfDay(yesterday) } },
      select: { eventId: true, date: true },
    })
    const cutOf = new Map(ending.map(({ row, plan }) => [row.id, endOfDay(plan.endsOn as string).getTime()]))
    for (const sub of subs) {
      const cut = cutOf.get(sub.eventId)
      if (cut !== undefined && sub.date.getTime() > cut) {
        substitutions.set(sub.eventId, (substitutions.get(sub.eventId) ?? 0) + 1)
      }
    }
  }

  return plans.map(({ row, plan }) => ({
    id: row.id,
    title: row.title,
    isRecurring: isSeries(row),
    alreadyCancelled: row.status === 'CANCELLED',
    ...plan,
    futureSubstitutions: substitutions.get(row.id) ?? 0,
  }))
}
