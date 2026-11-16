import type { Request } from 'express'
import { prisma } from '../db/prisma.js'
import { uruguayWallToUtc, uruguayYmdEndOfDayToUtc, uruguayYmdOfInstant } from '../config/app-timezone.js'
import { expandRecurringEvent } from '../events/events-query.js'
import { occurrenceYmdOf } from './events/occurrence-instant.js'
import { storedDayYmd } from './medical-leave-dates.js'
import { createSubstitution, SubstitutionError } from './substitutions.js'
import { notifyUsers } from './notifications/notify.js'

/**
 * Quién cubre las clases de un docente en un período: el de su licencia o uno sin licencia (un
 * curso, un trámite, un cambio de horario). Funciona igual en los dos casos.
 *
 * Cada clase cubierta es una suplencia común (`createSubstitution`). Así todo lo que ya cuelga de
 * una suplencia sigue andando solo: la clase queda "suplida", las marcas del suplente cuentan en
 * esas clases, el suplente pasa la lista, entra a la libreta del grupo hasta 7 días después de su
 * última clase, Moodle lo matricula con fecha de fin y recibe un aviso. Lo único que cambia con
 * licencia es que la suplencia la recuerda (`Substitution.medicalLeaveId`) y que al titular la
 * ausencia le cuenta justificada; sin licencia, sin justificar.
 */

export type CoverageOccurrence = {
  ymd: string
  /** La clase ya empezó. */
  past: boolean
  substitution: { id: string; substituteUserId: string; substituteName: string; fromThisLeave: boolean } | null
}

export type CoverageSeries = {
  eventId: string
  title: string
  courseName: string | null
  subjectName: string | null
  daysOfWeek: number[]
  startTime: Date | null
  endTime: Date | null
  occurrences: CoverageOccurrence[]
}

/** El período que se cubre: el de una licencia (`leaveId`) o uno sin licencia. */
export type CoveragePeriod = {
  leaveId: string | null
  userId: string
  userName: string
  from: string
  to: string
  reason: string
  /** Una licencia dada de baja ya no se cubre. */
  active: boolean
}

export type Coverage = { period: CoveragePeriod; series: CoverageSeries[] }

export type CoverageAssignment = { eventId: string; substituteUserId: string; dates?: string[] }

const YMD = /^\d{4}-\d{2}-\d{2}$/
/** Un año lectivo de clases alcanza y sobra; más es casi seguro un error de fechas. */
const MAX_DAYS = 400

/** Día civil a mediodía UTC: expandir con `YYYY-MM-DD` lo lee como la medianoche UTC, el día anterior en Uruguay. */
const civilNoon = (ymd: string) => `${ymd}T12:00:00.000Z`

const nameOf = (u: { name: string | null; firstName?: string | null; lastName?: string | null; email: string }) =>
  u.name || [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email

async function closedDays(from: string, to: string): Promise<Set<string>> {
  const rows = await prisma.nonWorkingDay.findMany({
    where: { date: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T23:59:59.999Z`) } },
    select: { date: true },
  })
  return new Set(rows.flatMap((d) => [d.date.toISOString().slice(0, 10), occurrenceYmdOf(d.date)]))
}

/** Las clases del docente en los días del período, con quién cubre cada una. */
async function loadCoverage(period: CoveragePeriod, now: Date): Promise<Coverage> {
  const { from, to } = period
  const [events, closed] = await Promise.all([
    prisma.event.findMany({
      where: { assignedUserId: period.userId, type: 'CLASE', status: { not: 'CANCELLED' }, parentEventId: null },
      include: {
        childEvents: true,
        subject: { select: { name: true } },
        courseOffering: { select: { course: { select: { name: true } } } },
      },
    }),
    closedDays(from, to),
  ])

  const occurrencesByEvent = new Map<string, Array<{ ymd: string; startAt: Date }>>()
  for (const event of events) {
    const list = (expandRecurringEvent(event, civilNoon(from), civilNoon(to)) as Array<{ startTime?: Date; startDate: Date }>)
      .map((occ) => new Date(occ.startTime ?? occ.startDate))
      .map((startAt) => ({ ymd: occurrenceYmdOf(startAt), startAt }))
      .filter((occ) => occ.ymd >= from && occ.ymd <= to && !closed.has(occ.ymd))
    if (list.length > 0) occurrencesByEvent.set(event.id, list)
  }

  const subs = await prisma.substitution.findMany({
    where: { eventId: { in: [...occurrencesByEvent.keys()] }, date: { gte: uruguayWallToUtc(from, 0, 0), lte: uruguayYmdEndOfDayToUtc(to) } },
    select: { id: true, eventId: true, date: true, substituteUserId: true, medicalLeaveId: true, substitute: { select: { name: true, firstName: true, lastName: true, email: true } } },
  })
  const subByKey = new Map(subs.map((s) => [`${s.eventId}|${uruguayYmdOfInstant(s.date)}`, s]))

  const series: CoverageSeries[] = events
    .filter((event) => occurrencesByEvent.has(event.id))
    .map((event) => ({
      eventId: event.id,
      title: event.title,
      courseName: event.courseOffering?.course?.name ?? null,
      subjectName: event.subject?.name ?? null,
      daysOfWeek: event.daysOfWeek ?? [],
      startTime: event.startTime,
      endTime: event.endTime,
      occurrences: occurrencesByEvent.get(event.id)!.map(({ ymd, startAt }) => {
        const sub = subByKey.get(`${event.id}|${ymd}`)
        return {
          ymd,
          past: startAt.getTime() <= now.getTime(),
          substitution: sub
            ? {
                id: sub.id,
                substituteUserId: sub.substituteUserId,
                substituteName: nameOf(sub.substitute),
                fromThisLeave: period.leaveId !== null && sub.medicalLeaveId === period.leaveId,
              }
            : null,
        }
      }),
    }))
    .sort((a, b) => a.occurrences[0]!.ymd.localeCompare(b.occurrences[0]!.ymd) || a.title.localeCompare(b.title))

  return { period, series }
}

/** Las clases del docente en los días de la licencia, con quién cubre cada una. */
export async function loadLeaveCoverage(leaveId: string, now = new Date()): Promise<Coverage> {
  const leave = await prisma.medicalLeave.findUnique({
    where: { id: leaveId },
    select: { id: true, userId: true, startDate: true, endDate: true, status: true, reason: true, user: { select: { name: true, firstName: true, lastName: true, email: true } } },
  })
  if (!leave) throw new SubstitutionError('Licencia no encontrada', 404, 'LEAVE_NOT_FOUND')
  return loadCoverage(
    {
      leaveId: leave.id,
      userId: leave.userId,
      userName: nameOf(leave.user),
      from: storedDayYmd(leave.startDate),
      to: storedDayYmd(leave.endDate),
      reason: leave.reason,
      active: String(leave.status) === 'ACTIVE',
    },
    now,
  )
}

export type PeriodInput = { userId: string; from: string; to: string; reason?: string | null }

/** Las clases del docente entre dos días, sin licencia. */
export async function loadPeriodCoverage(input: PeriodInput, now = new Date()): Promise<Coverage> {
  if (!YMD.test(input.from) || !YMD.test(input.to)) throw new SubstitutionError('Las fechas deben ser YYYY-MM-DD', 400, 'INVALID_RANGE')
  if (input.to < input.from) throw new SubstitutionError('La fecha de fin es anterior a la de inicio', 400, 'INVALID_RANGE')
  const days = (Date.parse(`${input.to}T00:00:00Z`) - Date.parse(`${input.from}T00:00:00Z`)) / 86_400_000
  if (days > MAX_DAYS) throw new SubstitutionError('El período de la suplencia es demasiado largo', 400, 'INVALID_RANGE')
  const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { id: true, name: true, firstName: true, lastName: true, email: true } })
  if (!user) throw new SubstitutionError('Docente no encontrado', 404, 'USER_NOT_FOUND')
  return loadCoverage(
    { leaveId: null, userId: user.id, userName: nameOf(user), from: input.from, to: input.to, reason: input.reason?.trim() || 'Suplencia', active: true },
    now,
  )
}

/** Asigna suplentes: en cada clase, todas las que falten del período o las fechas elegidas. */
async function assignCoverage(
  coverage: Coverage,
  assignments: readonly CoverageAssignment[],
  opts: { actorUserId?: string | null; req?: Request },
): Promise<{ created: number; skipped: number }> {
  const { period } = coverage
  if (!period.active) throw new SubstitutionError('La licencia está dada de baja', 400, 'LEAVE_INACTIVE')

  // Primero se valida todo: una asignación inválida no deja la mitad hecha.
  const plan = assignments.map((assignment) => {
    const series = coverage.series.find((s) => s.eventId === assignment.eventId)
    if (!series) throw new SubstitutionError('Esa clase no es del docente en esos días', 400, 'NOT_IN_PERIOD')
    if (assignment.substituteUserId === period.userId) {
      throw new SubstitutionError('El suplente no puede ser el mismo docente titular', 400, 'SAME_TEACHER')
    }
    const free = series.occurrences.filter((o) => !o.substitution).map((o) => o.ymd)
    const wanted = assignment.dates ?? free
    const unknown = wanted.find((ymd) => !series.occurrences.some((o) => o.ymd === ymd))
    if (unknown) throw new SubstitutionError(`El ${unknown} no hay clase de ${series.title} en esos días`, 400, 'NOT_IN_PERIOD')
    const dates = wanted.filter((ymd) => free.includes(ymd))
    return { series, substituteUserId: assignment.substituteUserId, dates, already: wanted.length - dates.length }
  })

  let created = 0
  let skipped = plan.reduce((sum, p) => sum + p.already, 0)
  /** Lo que se le asignó a cada suplente, para avisarle una sola vez. */
  const bySubstitute = new Map<string, { classes: number; labels: Set<string>; first: string; last: string }>()
  for (const item of plan) {
    for (const ymd of item.dates) {
      try {
        await createSubstitution({
          eventId: item.series.eventId,
          substituteUserId: item.substituteUserId,
          reason: period.reason,
          notes: period.leaveId ? 'Cobertura de licencia' : 'Suplencia por período',
          occurrenceDate: ymd,
          medicalLeaveId: period.leaveId,
          actorUserId: opts.actorUserId,
          req: opts.req,
        })
        created += 1
        const entry = bySubstitute.get(item.substituteUserId) ?? { classes: 0, labels: new Set<string>(), first: ymd, last: ymd }
        entry.classes += 1
        entry.labels.add(item.series.subjectName && item.series.courseName ? `${item.series.subjectName} de ${item.series.courseName}` : item.series.title)
        if (ymd < entry.first) entry.first = ymd
        if (ymd > entry.last) entry.last = ymd
        bySubstitute.set(item.substituteUserId, entry)
      } catch (error) {
        if ((error as SubstitutionError)?.code !== 'SUBSTITUTION_EXISTS') throw error
        skipped += 1
      }
    }
  }
  await notifySubstitutes(period, bySubstitute)
  return { created, skipped }
}

/** Las clases de la licencia. */
export async function assignLeaveCoverage(
  leaveId: string,
  assignments: readonly CoverageAssignment[],
  opts: { actorUserId?: string | null; req?: Request; now?: Date } = {},
): Promise<{ created: number; skipped: number }> {
  return assignCoverage(await loadLeaveCoverage(leaveId, opts.now), assignments, opts)
}

/** Las clases de un período sin licencia. */
export async function assignPeriodCoverage(
  input: PeriodInput,
  assignments: readonly CoverageAssignment[],
  opts: { actorUserId?: string | null; req?: Request; now?: Date } = {},
): Promise<{ created: number; skipped: number }> {
  return assignCoverage(await loadPeriodCoverage(input, opts.now), assignments, opts)
}

const ddmm = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`

/** "Vas a cubrir 4 clases de Biología de 7 EBI del 17/11 al 26/11 (licencia de Mariana Machado)." */
async function notifySubstitutes(period: CoveragePeriod, bySubstitute: Map<string, { classes: number; labels: Set<string>; first: string; last: string }>) {
  const whose = period.leaveId ? `licencia de ${period.userName}` : `cubrís a ${period.userName}`
  for (const [userId, entry] of bySubstitute) {
    const what = `${entry.classes} ${entry.classes === 1 ? 'clase' : 'clases'} de ${[...entry.labels].join(' y ')}`
    const when = entry.first === entry.last ? `el ${ddmm(entry.first)}` : `del ${ddmm(entry.first)} al ${ddmm(entry.last)}`
    await notifyUsers([userId], {
      type: 'EVENT_ASSIGNED',
      title: 'Suplencias asignadas',
      body: `Vas a cubrir ${what} ${when} (${whose}).`,
      actionUrl: '/me/events',
    })
  }
}

/**
 * Borra las suplencias de la licencia que todavía no pasaron y quedan fuera de sus días
 * (`keep`); sin `keep` (licencia dada de baja), todas las futuras. Lo que ya pasó queda.
 */
export async function releaseLeaveCoverage(leaveId: string, keep?: { from: string; to: string }, now = new Date()): Promise<number> {
  const today = uruguayYmdOfInstant(now)
  const subs = await prisma.substitution.findMany({
    where: { medicalLeaveId: leaveId, date: { gt: uruguayYmdEndOfDayToUtc(today) } },
    select: { id: true, eventId: true, date: true, originalTeacherUserId: true },
  })
  const outside = subs.filter((s) => {
    if (!keep) return true
    const ymd = uruguayYmdOfInstant(s.date)
    return ymd < keep.from || ymd > keep.to
  })
  if (outside.length === 0) return 0
  await prisma.$transaction(async (tx) => {
    for (const sub of outside) {
      // La marca "suplido" del titular de una clase que todavía no pasó era una previsión.
      await tx.attendance.deleteMany({
        where: { userId: sub.originalTeacherUserId, eventId: sub.eventId, date: sub.date, type: 'CHECK_IN', status: 'SUBSTITUTED' },
      })
    }
    await tx.substitution.deleteMany({ where: { id: { in: outside.map((s) => s.id) } } })
  })
  return outside.length
}

/** Resumen para el historial: cuántas clases cubre cada licencia y quiénes. */
export async function coverageSummaries(leaveIds: readonly string[]): Promise<Map<string, { classes: number; substitutes: string[] }>> {
  if (leaveIds.length === 0) return new Map()
  const rows = await prisma.substitution.findMany({
    where: { medicalLeaveId: { in: [...leaveIds] } },
    select: { medicalLeaveId: true, substitute: { select: { name: true, firstName: true, lastName: true, email: true } } },
  })
  const out = new Map<string, { classes: number; substitutes: string[] }>()
  for (const row of rows) {
    const entry = out.get(row.medicalLeaveId!) ?? { classes: 0, substitutes: [] }
    entry.classes += 1
    const name = nameOf(row.substitute)
    if (!entry.substitutes.includes(name)) entry.substitutes.push(name)
    out.set(row.medicalLeaveId!, entry)
  }
  return out
}
