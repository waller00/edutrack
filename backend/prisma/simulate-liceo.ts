/**
 * La operativa diaria del liceo de prueba (`seed-liceo-basico`), después de sembrado.
 *
 * El seed deja un liceo hasta el momento en que corre. Desde ahí nadie marca en el reloj ni pasa
 * lista, y Asistencia del personal (que expande las clases del ciclo) cuenta cada clase nueva como
 * una ausencia. Este script hace lo que haría el liceo: el personal marca entrada y salida, los
 * docentes pasan lista, alguno llega tarde o falta (con suplente o sin él),
 * alguno se toma licencia, y adscripción carga los justificativos que traen las familias.
 *
 * Sólo agrega lo que ya "pasó" (hasta ahora): nunca borra ni cambia lo que cargó una persona. Es
 * idempotente: el azar tiene semilla por ocurrencia y los ids salen de la misma clave, así que
 * correrlo cada pocos minutos va completando el día y volver a correrlo no duplica nada.
 *
 *   npx tsx prisma/simulate-liceo.ts --dry-run                 # cuenta lo que escribiría
 *   SIM_CONFIRM=liceo-de-prueba npx tsx prisma/simulate-liceo.ts
 *   SIM_CONFIRM=liceo-de-prueba npx tsx prisma/simulate-liceo.ts --from 2026-11-04
 *
 * Variables:
 *   SIM_CONFIRM   "liceo-de-prueba" para escribir (sin eso, sólo `--dry-run`).
 *   SIM_EPOCH     primer día simulado (YYYY-MM-DD): el día después del corte del seed. Antes de esa
 *                 fecha no se inventa nada (ni licencias ni justificativos que la crucen).
 *                 Por defecto, el `--from`.
 *   SIM_NOW       instante "ahora" (ISO), para pruebas.
 *   SIM_DOMAIN    dominio de las cuentas sembradas (default `liceo.test`).
 *
 * A quién: sólo a las cuentas sembradas. Las personas reales que dan clases en el dataset
 * (`SEED_ADOPT`) nunca faltan y su lista no se toca: la pasan ellas. Sus marcas de entrada y salida
 * se completan sólo de días ya terminados y si ese día no marcaron nada, para no pisar una prueba.
 */
import 'dotenv/config'
import crypto from 'node:crypto'
import { Prisma, type AttendanceStatus, type MedicalLeaveType, type StudentAttendanceStatus } from '@prisma/client'
import { DateTime } from 'luxon'
import { prisma } from '../src/db/prisma.js'
import { getAppTimezone, uruguayWallToUtc, uruguayYmdOfInstant } from '../src/config/app-timezone.js'
import { expandRecurringEvent } from '../src/events/events-query.js'
import { occurrenceYmdOf } from '../src/services/events/occurrence-instant.js'
import * as D from './data/liceo-basico.js'

// ─── Parámetros ─────────────────────────────────────────────────────────────

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

const TZ = getAppTimezone()
const NOW = process.env.SIM_NOW ? new Date(process.env.SIM_NOW) : new Date()
const TODAY = uruguayYmdOfInstant(NOW)
const DRY_RUN = process.argv.includes('--dry-run')
const VERBOSE = process.argv.includes('--verbose')
const SEEDED_SUFFIX = `@${(process.env.SIM_DOMAIN ?? 'liceo.test').toLowerCase()}`
const YMD = /^\d{4}-\d{2}-\d{2}$/
/** Código del reloj simulado en el que se fichan las marcas; vacío (lo normal) = marcas sin fichada. */
const SIM_DEVICE_CODE = process.env.SIM_DEVICE_CODE ?? ''
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36'

/** Probabilidades: las mismas del seed, para que lo nuevo no se distinga de lo sembrado. */
const P = {
  /** Por persona y día hábil: una licencia cada tres semanas en todo el liceo. */
  leaveStart: 0.0025,
  coverLeave: 0.6,
  /** Inasistencia suelta del docente (el día entero, sin licencia). */
  teacherAbsent: 0.016,
  coverAbsence: 0.5,
  teacherLate: 0.055,
  earlyExit: 0.02,
  staffAbsent: 0.012,
  staffLate: 0.05,
  staffJustified: 0.45,
  /** La lista que nadie pasa, la que se pasa al día siguiente y la que se pasa al terminar la clase. */
  rollNever: 0.03,
  rollNextDay: 0.02,
  rollAfterClass: 0.07,
  rollCopied: 0.06,
  studentTrip: 0.0007,
  studentLeavesEarly: 0.006,
  studentBackLate: 0.004,
  streakJustified: 0.68,
  singleJustified: 0.22,
  singleAsRange: 0.65,
} as const

// ─── Azar con semilla e ids estables ────────────────────────────────────────

function hashSeed(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

class Rng {
  private state: number
  constructor(seed: string) {
    this.state = hashSeed(`sim:${seed}`)
  }
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0
    let t = this.state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1))
  }
  chance(p: number): boolean {
    return this.next() < p
  }
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)]!
  }
  shuffle<T>(items: readonly T[]): T[] {
    const out = [...items]
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(this.next() * (i + 1))
      ;[out[i], out[j]] = [out[j]!, out[i]!]
    }
    return out
  }
}

const rngFor = (key: string) => new Rng(key)

/** Un uuid v4 derivado de la clave: la misma ocurrencia da siempre la misma fila. */
function stableId(key: string): string {
  const hex = crypto.createHash('sha256').update(`edutrack-sim:${key}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

// ─── Fechas ─────────────────────────────────────────────────────────────────

const dt = (ymd: string) => DateTime.fromISO(ymd, { zone: TZ })
const addDays = (ymd: string, n: number) => dt(ymd).plus({ days: n }).toFormat('yyyy-MM-dd')
const weekday = (ymd: string) => dt(ymd).weekday % 7
const wall = (ymd: string, h: number, m: number) => uruguayWallToUtc(ymd, h, m)
const dayStart = (ymd: string) => uruguayWallToUtc(ymd, 0, 0)
const plusMinutes = (d: Date, m: number) => new Date(d.getTime() + m * 60_000)
const plusSeconds = (d: Date, s: number) => new Date(d.getTime() + s * 1000)
const hhmm = (d: Date) => DateTime.fromJSDate(d).setZone(TZ).toFormat('HH:mm')
const maxYmd = (a: string, b: string) => (a > b ? a : b)
const due = (at: Date) => at.getTime() <= NOW.getTime()
/** Día civil a mediodía UTC: expandir con `YYYY-MM-DD` lo lee como la medianoche UTC, el día anterior en Uruguay. */
const civilNoon = (ymd: string) => `${ymd}T12:00:00.000Z`

function eachYmd(from: string, to: string): string[] {
  const out: string[] = []
  for (let cursor = from; cursor <= to; cursor = addDays(cursor, 1)) out.push(cursor)
  return out
}

function resolveWindow(): { from: string; epoch: string } {
  const fromArg = argValue('--from')
  const rolling = addDays(TODAY, -7)
  const epoch = process.env.SIM_EPOCH || fromArg || rolling
  const from = maxYmd(fromArg ?? rolling, epoch)
  for (const [label, value] of [['--from', from], ['SIM_EPOCH', epoch]] as const) {
    if (!YMD.test(value)) throw new Error(`[sim] ${label} inválido: ${value}`)
  }
  return { from, epoch }
}

function log(message: string) {
  console.log(`[sim] ${message}`)
}

async function inChunks<T>(rows: T[], size: number, fn: (chunk: T[]) => Promise<unknown>) {
  for (let i = 0; i < rows.length; i += size) await fn(rows.slice(i, i + size))
}

// ─── Contexto ───────────────────────────────────────────────────────────────

type Person = { id: string; name: string; role: string; seeded: boolean; active: boolean; createdAt: Date }

type LeaveRec = {
  id: string
  userId: string
  from: string
  to: string
  reason: string
  type: MedicalLeaveType
  createdAt: Date
  /** Creada por este script en esta corrida (las de la base ya existen). */
  simulated: boolean
}

type Mode = 'TITULAR' | 'COVERED' | 'UNCOVERED'

type Occ = {
  key: string
  event: SimEvent
  ymd: string
  startAt: Date
  endAt: Date
  titularId: string
  mode: Mode
  /** Quién da la clase (o cumple la jornada): el titular, el suplente o nadie. */
  workerId: string | null
  leave: LeaveRec | null
  randomAbsence: boolean
  substitution: { id: string; createdAt: Date; reason: string; notes: string; creatorId: string } | null
}

type SimEvent = {
  id: string
  familyId: string
  type: 'CLASE' | 'JORNADA_LABORAL'
  title: string
  titularId: string
  offeringId: string | null
  orientationId: string | null
  courseOrientationId: string | null
  subjectId: string | null
  subject: string
  course: string
}

type Ctx = {
  from: string
  epoch: string
  schoolYearId: string
  people: Map<string, Person>
  schoolDays: string[]
  schoolDayIndex: Map<string, number>
  occs: Occ[]
  leaves: LeaveRec[]
  /** `userId|ymd` → licencia de ese día. */
  leaveByDay: Map<string, LeaveRec>
  adscriptoByOffering: Map<string, string>
  adscriptos: string[]
  secretaryId: string
  directorId: string
  resolverId: string
  /** Nombre de la asignatura → quiénes la pueden cubrir. */
  substitutesBySubject: Map<string, string[]>
  /** Docentes de la lista de suplencias (sin grupos propios): se les pide primero. */
  suplentes: Set<string>
  substitutionCreatorByOffering: Map<string, string>
}

async function loadPeople(): Promise<Map<string, Person>> {
  const users = await prisma.user.findMany({
    select: { id: true, name: true, firstName: true, lastName: true, email: true, isActive: true, createdAt: true, orgRole: { select: { code: true } } },
  })
  return new Map(
    users.map((u) => [
      u.id,
      {
        id: u.id,
        name: u.name || [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email,
        role: u.orgRole.code,
        seeded: u.email.toLowerCase().endsWith(SEEDED_SUFFIX),
        active: u.isActive,
        createdAt: u.createdAt,
      },
    ]),
  )
}

/** Días hábiles (lunes a viernes, sin feriados ni vacaciones) alrededor de la ventana. */
async function loadSchoolDays(from: string): Promise<string[]> {
  const first = addDays(from, -30)
  const last = addDays(TODAY, 30)
  const rows = await prisma.nonWorkingDay.findMany({
    where: { date: { gte: new Date(`${first}T00:00:00.000Z`), lte: new Date(`${last}T23:59:59.999Z`) } },
    select: { date: true },
  })
  const closed = new Set(rows.flatMap((r) => [r.date.toISOString().slice(0, 10), uruguayYmdOfInstant(r.date)]))
  return eachYmd(first, last).filter((ymd) => weekday(ymd) >= 1 && weekday(ymd) <= 5 && !closed.has(ymd))
}

async function loadEvents(schoolYearId: string, from: string, people: Map<string, Person>, schoolDays: Set<string>) {
  const events = await prisma.event.findMany({
    where: {
      schoolYearId,
      type: { in: ['CLASE', 'JORNADA_LABORAL'] },
      status: { not: 'CANCELLED' },
      parentEventId: null,
      assignedUserId: { not: null },
    },
    include: {
      childEvents: true,
      subject: { select: { name: true } },
      courseOffering: { select: { course: { select: { name: true } } } },
    },
  })
  const occs: Occ[] = []
  for (const event of events) {
    const titular = people.get(event.assignedUserId!)
    if (!titular?.active) continue
    const sim: SimEvent = {
      id: event.id,
      familyId: event.revisionOf ?? event.id,
      type: event.type as SimEvent['type'],
      title: event.title,
      titularId: titular.id,
      offeringId: event.courseOfferingId,
      orientationId: event.orientationId,
      courseOrientationId: event.courseOrientationId,
      subjectId: event.subjectId,
      subject: event.subject?.name ?? event.title,
      course: event.courseOffering?.course?.name ?? '',
    }
    for (const occ of expandRecurringEvent(event, civilNoon(from), civilNoon(TODAY)) as any[]) {
      const startAt = new Date(occ.startTime ?? occ.startDate)
      const endAt = new Date(occ.endTime ?? occ.startDate)
      const ymd = occurrenceYmdOf(startAt)
      if (ymd < from || ymd > TODAY || !schoolDays.has(ymd)) continue
      // No es un compromiso antes de que existieran la clase o la cuenta del docente.
      if (event.createdAt > startAt || titular.createdAt > startAt) continue
      occs.push({
        key: `${event.id}|${ymd}`,
        event: sim,
        ymd,
        startAt,
        endAt,
        titularId: titular.id,
        mode: 'TITULAR',
        workerId: titular.id,
        leave: null,
        randomAbsence: false,
        substitution: null,
      })
    }
  }
  occs.sort((a, b) => a.startAt.getTime() - b.startAt.getTime() || a.key.localeCompare(b.key))
  return occs
}

/** Quién hace cada cosa en este liceo, según lo que hizo en el año: el que más veces lo hizo. */
async function topActor(sql: Prisma.Sql, people: Map<string, Person>, role?: string): Promise<Map<string, string>> {
  const rows = await prisma.$queryRaw<Array<{ k: string | null; u: string; n: number }>>(sql)
  const out = new Map<string, string>()
  for (const row of rows) {
    const person = people.get(row.u)
    if (!person?.seeded || !person.active || (role && person.role !== role)) continue
    const key = row.k ?? '*'
    if (!out.has(key)) out.set(key, row.u)
  }
  return out
}

async function loadActors(schoolYearId: string, people: Map<string, Person>) {
  const seededOf = (role: string) => [...people.values()].filter((p) => p.seeded && p.active && p.role === role).map((p) => p.id)
  const adscriptos = seededOf('ADSCRIPTO')
  const directors = seededOf('DIRECCION')
  if (adscriptos.length === 0 || directors.length === 0) throw new Error('[sim] El liceo de prueba no tiene adscripción o dirección sembradas.')

  const substitutionCreators = await topActor(
    Prisma.sql`SELECT e."courseOfferingId" k, s."createdByUserId" u, count(*)::int n FROM "Substitution" s JOIN "Event" e ON e.id = s."eventId"
      WHERE e."schoolYearId" = ${schoolYearId} AND s."createdByUserId" IS NOT NULL GROUP BY 1, 2 ORDER BY n DESC`,
    people,
  )
  const adscriptoByOffering = await topActor(
    Prisma.sql`SELECT en."courseOfferingId" k, r."createdByUserId" u, count(*)::int n FROM "StudentAbsenceJustificationRange" r
      JOIN "StudentEnrollment" en ON en."studentId" = r."studentId" AND en."schoolYearId" = r."schoolYearId"
      WHERE r."schoolYearId" = ${schoolYearId} AND r."createdByUserId" IS NOT NULL GROUP BY 1, 2 ORDER BY n DESC`,
    people,
    'ADSCRIPTO',
  )
  const secretary = await topActor(
    Prisma.sql`SELECT NULL::text k, j."createdByUserId" u, count(*)::int n FROM "AttendanceJustification" j WHERE j."createdByUserId" IS NOT NULL GROUP BY 2 ORDER BY n DESC`,
    people,
  )
  const director = await topActor(
    Prisma.sql`SELECT NULL::text k, l."approvedBy" u, count(*)::int n FROM "MedicalLeave" l WHERE l."approvedBy" IS NOT NULL GROUP BY 2 ORDER BY n DESC`,
    people,
  )
  const resolver = await topActor(
    Prisma.sql`SELECT NULL::text k, i."resolvedBy" u, count(*)::int n FROM "AttendanceIncident" i WHERE i."resolvedBy" IS NOT NULL GROUP BY 2 ORDER BY n DESC`,
    people,
  )
  const directorId = director.get('*') ?? directors[0]!
  return {
    adscriptos,
    adscriptoByOffering,
    substitutionCreatorByOffering: substitutionCreators,
    secretaryId: secretary.get('*') ?? directorId,
    directorId,
    resolverId: resolver.get('*') ?? directorId,
    ...(await loadSubstitutes(schoolYearId, people)),
  }
}

/**
 * Quién puede cubrir cada asignatura: lo que dice su cargo en el seed (la ficha docente empieza
 * con el título de `D.STAFF`), y además quienes ya la cubrieron en el año. Los suplentes, que no
 * tienen grupos propios, van primero, como en el seed.
 */
async function loadSubstitutes(schoolYearId: string, people: Map<string, Person>) {
  const isSeededTeacher = (id: string) => {
    const person = people.get(id)
    return Boolean(person?.seeded && person.active && person.role === 'TEACHER')
  }
  const substitutesBySubject = new Map<string, string[]>()
  const suplentes = new Set<string>()
  const add = (subject: string, userId: string) => {
    const list = substitutesBySubject.get(subject) ?? []
    if (!list.includes(userId)) substitutesBySubject.set(subject, [...list, userId])
  }
  const profiles = await prisma.teacherProfile.findMany({ where: { isActive: true }, select: { userId: true, notes: true } })
  for (const profile of profiles) {
    const spec = D.STAFF.find((s) => s.canCover && profile.notes?.startsWith(s.title))
    if (!spec || !isSeededTeacher(profile.userId)) continue
    if (spec.key.startsWith('SUP_')) suplentes.add(profile.userId)
    for (const subject of spec.canCover!) add(subject, profile.userId)
  }
  const coverRows = await prisma.$queryRaw<Array<{ subject: string; userId: string }>>(
    Prisma.sql`SELECT sj.name subject, s."substituteUserId" "userId" FROM "Substitution" s JOIN "Event" e ON e.id = s."eventId" JOIN "asignaturas" sj ON sj.id = e."subjectId"
      WHERE e."schoolYearId" = ${schoolYearId} GROUP BY 1, 2 ORDER BY count(*) DESC`,
  )
  for (const row of coverRows) if (isSeededTeacher(row.userId)) add(row.subject, row.userId)
  return { substitutesBySubject, suplentes }
}

// ─── Licencias ──────────────────────────────────────────────────────────────

const LEAVE_KINDS: ReadonlyArray<{ type: MedicalLeaveType; reason: string; weight: number; planned: boolean }> = [
  { type: 'MEDICAL_LEAVE', reason: 'Licencia médica', weight: 75, planned: false },
  { type: 'OTHER', reason: 'Licencia por enfermedad de familiar', weight: 10, planned: false },
  { type: 'OTHER', reason: 'Licencia por duelo', weight: 5, planned: false },
  { type: 'WORK_LEAVE', reason: 'Licencia por estudio (curso de actualización)', weight: 10, planned: true },
]

function pickLeaveKind(rng: Rng) {
  let roll = rng.int(1, 100)
  for (const kind of LEAVE_KINDS) {
    roll -= kind.weight
    if (roll <= 0) return kind
  }
  return LEAVE_KINDS[0]!
}

/** El n-ésimo día hábil desde `ymd` (0 = el mismo). */
function schoolDayAfter(ctx: Pick<Ctx, 'schoolDays' | 'schoolDayIndex'>, ymd: string, n: number): string {
  const i = ctx.schoolDayIndex.get(ymd)
  if (i === undefined) return ymd
  return ctx.schoolDays[Math.min(ctx.schoolDays.length - 1, i + n)]!
}

/** El primer día hábil desde `ymd` (inclusive): un certificado no se entrega en fin de semana. */
function nextSchoolDay(ctx: Pick<Ctx, 'schoolDays'>, ymd: string): string {
  return ctx.schoolDays.find((d) => d >= ymd) ?? ymd
}

async function loadLeaves(ctx: Pick<Ctx, 'from' | 'epoch' | 'people' | 'schoolDays' | 'schoolDayIndex'>, occs: Occ[]): Promise<LeaveRec[]> {
  const rows = await prisma.medicalLeave.findMany({
    where: { status: 'ACTIVE', endDate: { gte: dayStart(addDays(ctx.from, -30)) }, startDate: { lte: dayStart(addDays(TODAY, 30)) } },
    select: { id: true, userId: true, startDate: true, endDate: true, reason: true, type: true, createdAt: true },
  })
  const leaves: LeaveRec[] = rows.map((l) => ({
    id: l.id,
    userId: l.userId,
    from: uruguayYmdOfInstant(l.startDate),
    to: uruguayYmdOfInstant(l.endDate),
    reason: l.reason,
    type: l.type,
    createdAt: l.createdAt,
    simulated: false,
  }))

  // Licencias nuevas: sólo de quien trabaja en el liceo sembrado y nunca antes del primer día simulado.
  const workers = [...new Set(occs.map((o) => o.titularId))].filter((id) => ctx.people.get(id)?.seeded)
  const firstStart = maxYmd(ctx.epoch, addDays(ctx.from, -10))
  const starts = ctx.schoolDays.filter((d) => d >= firstStart && d <= addDays(TODAY, 10))
  for (const userId of workers) {
    for (const start of starts) {
      const rng = rngFor(`leave|${userId}|${start}`)
      if (!rng.chance(P.leaveStart)) continue
      const kind = pickLeaveKind(rng)
      const length = rng.chance(0.1) ? rng.int(5, 10) : rng.int(1, 4)
      const to = schoolDayAfter(ctx, start, length - 1)
      const createdAt = kind.planned
        ? wall(nextSchoolDay(ctx, addDays(start, -rng.int(3, 7))), rng.int(9, 13), rng.int(0, 59))
        : wall(start, rng.int(6, 7), rng.int(0, 59))
      if (createdAt < dayStart(ctx.epoch) || !due(createdAt)) continue
      if (leaves.some((l) => l.userId === userId && l.from <= to && start <= l.to)) continue
      leaves.push({ id: stableId(`leave|${userId}|${start}`), userId, from: start, to, reason: kind.reason, type: kind.type, createdAt, simulated: true })
    }
  }
  return leaves
}

function indexLeaves(leaves: LeaveRec[], schoolDays: string[]): Map<string, LeaveRec> {
  const byDay = new Map<string, LeaveRec>()
  for (const leave of leaves) {
    for (const ymd of schoolDays) if (leave.from <= ymd && ymd <= leave.to) byDay.set(`${leave.userId}|${ymd}`, leave)
  }
  return byDay
}

// ─── Quién da cada clase ────────────────────────────────────────────────────

type Busy = Map<string, Array<[number, number]>>

function markBusy(busy: Busy, userId: string, o: Occ) {
  const k = `${userId}|${o.ymd}`
  busy.set(k, [...(busy.get(k) ?? []), [o.startAt.getTime(), o.endAt.getTime()]])
}

function adscriptoFor(ctx: Ctx, offeringId: string | null, ymd: string): string {
  const own = (offeringId && ctx.adscriptoByOffering.get(offeringId)) || ctx.adscriptos[0]!
  if (!ctx.leaveByDay.has(`${own}|${ymd}`)) return own
  return ctx.adscriptos.find((id) => id !== own && !ctx.leaveByDay.has(`${id}|${ymd}`)) ?? own
}

/**
 * Decide, clase por clase y en orden, quién la da: el titular; un suplente (licencia o falta
 * suelta, si hay alguien libre que cubra esa asignatura); o nadie.
 */
function assignTeachers(ctx: Ctx, existingSubs: Map<string, { substituteUserId: string }>) {
  const busy: Busy = new Map()
  for (const o of ctx.occs) markBusy(busy, o.titularId, o)

  const absentDays = new Set<string>()
  for (const o of ctx.occs) {
    const person = ctx.people.get(o.titularId)!
    if (!person.seeded || ctx.leaveByDay.has(`${o.titularId}|${o.ymd}`)) continue
    const key = `${o.titularId}|${o.ymd}`
    const p = o.event.type === 'CLASE' ? P.teacherAbsent : P.staffAbsent
    if (!absentDays.has(key) && rngFor(`absent|${key}`).chance(p)) absentDays.add(key)
  }

  const isFree = (userId: string, o: Occ) =>
    !absentDays.has(`${userId}|${o.ymd}`) &&
    !ctx.leaveByDay.has(`${userId}|${o.ymd}`) &&
    !(busy.get(`${userId}|${o.ymd}`) ?? []).some(([s, e]) => s < o.endAt.getTime() && o.startAt.getTime() < e)

  for (const o of ctx.occs) {
    o.leave = ctx.leaveByDay.get(`${o.titularId}|${o.ymd}`) ?? null
    o.randomAbsence = !o.leave && absentDays.has(`${o.titularId}|${o.ymd}`)
    const existing = existingSubs.get(o.key)
    if (existing) {
      o.mode = 'COVERED'
      o.workerId = existing.substituteUserId
      continue
    }
    if (!o.leave && !o.randomAbsence) continue
    o.mode = 'UNCOVERED'
    o.workerId = null
    if (o.event.type !== 'CLASE') continue
    const candidates = (ctx.substitutesBySubject.get(o.event.subject) ?? []).filter((id) => id !== o.titularId)
    const cover = coverFor(ctx, o, candidates, isFree)
    if (VERBOSE) {
      const who = ctx.people.get(o.titularId)?.name
      log(`  falta ${o.ymd} ${hhmm(o.startAt)} ${o.event.subject} (${o.event.course}) de ${who}${o.leave ? ' [licencia]' : ''}: ${candidates.length} posibles, ${cover ? `cubre ${ctx.people.get(cover.userId)?.name}` : 'sin cubrir'}`)
    }
    if (!cover) continue
    o.mode = 'COVERED'
    o.workerId = cover.userId
    o.substitution = cover.substitution
    markBusy(busy, cover.userId, o)
  }
}

/** Primero los suplentes, cada vez en otro orden: no siempre llaman al mismo. */
function inCallOrder(ctx: Ctx, rng: Rng, candidates: string[]): string[] {
  return rng.shuffle(candidates).sort((a, b) => Number(ctx.suplentes.has(b)) - Number(ctx.suplentes.has(a)))
}

function coverFor(ctx: Ctx, o: Occ, candidates: string[], isFree: (userId: string, o: Occ) => boolean) {
  const creatorId = (o.event.offeringId && ctx.substitutionCreatorByOffering.get(o.event.offeringId)) || adscriptoFor(ctx, o.event.offeringId, o.ymd)
  if (o.leave) {
    // Toda la licencia la cubre, si puede, el mismo suplente.
    const rng = rngFor(`cover-leave|${o.leave.id}`)
    if (!rng.chance(P.coverLeave)) return null
    const createdAt = plusMinutes(o.leave.createdAt, rng.int(60, 300))
    // El primer día, lo que empieza antes de conseguir suplente queda sin cubrir.
    if (createdAt.getTime() > o.startAt.getTime() - 5 * 60_000) return null
    const userId = inCallOrder(ctx, rng, candidates).find((id) => isFree(id, o))
    if (!userId) return null
    return { userId, substitution: { id: stableId(`sub|${o.key}`), createdAt, reason: o.leave.reason, notes: 'Cobertura de toda la licencia.', creatorId } }
  }
  // Si adscripción consigue suplente, lo consigue para la jornada: se decide por día, no por clase.
  if (!rngFor(`cover-day|${o.titularId}|${o.ymd}`).chance(P.coverAbsence)) return null
  const rng = rngFor(`cover|${o.key}`)
  const userId = inCallOrder(ctx, rng, candidates).find((id) => isFree(id, o))
  if (!userId) return null
  const createdAt = wall(o.ymd, 6, 50 + rng.int(0, 9))
  return { userId, substitution: { id: stableId(`sub|${o.key}`), createdAt, reason: 'Inasistencia del titular', notes: 'Suplencia del día, coordinada por adscripción.', creatorId } }
}

// ─── Lo que se escribe ──────────────────────────────────────────────────────

class Output {
  leaves: Prisma.MedicalLeaveCreateManyInput[] = []
  substitutions: Prisma.SubstitutionCreateManyInput[] = []
  attendance: Prisma.AttendanceCreateManyInput[] = []
  punches: Prisma.BiometricPunchCreateManyInput[] = []
  incidents: Prisma.AttendanceIncidentCreateManyInput[] = []
  staffJustifications: Array<{ attendanceId: string; reason: string; createdAt: Date }> = []
  incidentResolutions: Array<{ id: string; resolvedAt: Date }> = []
  /** Los justificativos nuevos; `plannedRanges`, todos los que ya vencieron (se aplican cada vez). */
  ranges: Prisma.StudentAbsenceJustificationRangeCreateManyInput[] = []
  plannedRanges: RangeSim[] = []
  sessions: Prisma.StudentAttendanceSessionCreateManyInput[] = []
  entries: Prisma.StudentAttendanceEntryCreateManyInput[] = []
  studentJustifications: Prisma.StudentAttendanceJustificationCreateManyInput[] = []
  singleJustifications: Array<{ studentId: string; ymd: string; reason: string; createdById: string; createdAt: Date }> = []
  audit: Prisma.AuditLogCreateManyInput[] = []

  auditRow(key: string, row: Omit<Prisma.AuditLogCreateManyInput, 'id' | 'userAgent'>) {
    this.audit.push({ id: stableId(`audit|${key}`), userAgent: USER_AGENT, ...row })
  }
}

// ─── Asistencia del personal ────────────────────────────────────────────────

const LATE_NOTES = ['Demora en el ómnibus', 'Avisó por WhatsApp a adscripción', 'Venía de otro liceo', 'Tránsito en la rambla'] as const
const STAFF_JUSTIFICATIONS = ['Certificado médico presentado', 'Trámite personal con aviso previo', 'Enfermedad de familiar a cargo'] as const

type StaffMarks = {
  existing: Set<string>
  mappings: Map<string, { id: string; deviceUserId: string }>
  deviceId: string | null
}

const markKey = (userId: string, eventId: string, ymd: string, type: 'CHECK_IN' | 'CHECK_OUT') => `${userId}|${eventId}|${ymd}|${type}`

function addMark(ctx: Ctx, out: Output, marks: StaffMarks, mark: { userId: string; o: Occ; type: 'CHECK_IN' | 'CHECK_OUT'; at: Date; status: AttendanceStatus; notes: string }) {
  const key = markKey(mark.userId, mark.o.event.id, mark.o.ymd, mark.type)
  if (!due(mark.at) || marks.existing.has(key)) return
  marks.existing.add(key)
  const id = stableId(`att|${key}`)
  out.attendance.push({
    id,
    userId: mark.userId,
    eventId: mark.o.event.id,
    type: mark.type,
    status: mark.status,
    date: dayStart(mark.o.ymd),
    time: mark.at,
    schoolYearId: ctx.schoolYearId,
    notes: mark.notes,
    createdAt: mark.at,
  })
  const mapping = marks.mappings.get(mark.userId)
  if (!marks.deviceId || !mapping || !['PRESENT', 'LATE', 'EXIT', 'EARLY_EXIT'].includes(mark.status)) return
  out.punches.push({
    id: stableId(`punch|${key}`),
    deviceId: marks.deviceId,
    mappingId: mapping.id,
    userId: mark.userId,
    attendanceId: id,
    externalId: `${mapping.deviceUserId}-${mark.at.getTime()}`,
    deviceUserId: mapping.deviceUserId,
    occurredAt: mark.at,
    receivedAt: plusSeconds(mark.at, 20),
    punchType: mark.type,
    processStatus: 'PROCESSED',
    payload: { source: 'iclock', verify: 'fingerprint', deviceUserId: mapping.deviceUserId },
    createdAt: mark.at,
  })
}

/** Entrada y salida de quien estuvo: tarde a veces, retiro antes alguna vez. */
function presenceMarks(ctx: Ctx, out: Output, marks: StaffMarks, o: Occ, userId: string) {
  const rng = rngFor(`marks|${o.key}`)
  const isClass = o.event.type === 'CLASE'
  const late = rng.chance(isClass ? P.teacherLate : P.staffLate) ? rng.int(6, isClass ? 18 : 20) : 0
  const inAt = plusSeconds(plusMinutes(o.startAt, late > 0 ? late : -rng.int(isClass ? 2 : 0, 12)), rng.int(0, 59))
  const earlyExit = isClass && rng.chance(P.earlyExit)
  const outAt = plusSeconds(plusMinutes(o.endAt, earlyExit ? -rng.int(8, 15) : rng.int(0, isClass ? 6 : 15)), rng.int(0, 59))
  const lateNote = rng.pick(LATE_NOTES)
  const inNote = o.mode === 'COVERED' ? 'Entrada docente suplente.' : 'Entrada.'
  addMark(ctx, out, marks, { userId, o, type: 'CHECK_IN', at: inAt, status: late > 5 ? 'LATE' : 'PRESENT', notes: late > 5 ? lateNote : inNote })
  addMark(ctx, out, marks, { userId, o, type: 'CHECK_OUT', at: outAt, status: earlyExit ? 'EARLY_EXIT' : 'EXIT', notes: earlyExit ? 'Retiro autorizado por dirección.' : 'Salida.' })
}

/** La falta del titular: con licencia, cubierta por suplente o sin aviso (con incidente). */
function absenceMarks(ctx: Ctx, out: Output, marks: StaffMarks, o: Occ) {
  const detectedAt = plusMinutes(o.startAt, 15)
  if (!due(detectedAt)) return
  const isNew = !marks.existing.has(markKey(o.titularId, o.event.id, o.ymd, 'CHECK_IN'))
  if (o.leave || o.mode === 'COVERED') {
    const status: AttendanceStatus = o.leave ? 'ABSENT_JUSTIFIED' : 'SUBSTITUTED'
    const notes = o.leave ? `Licencia: ${o.leave.reason}.` : 'Inasistencia cubierta por suplente.'
    if (isNew) addMark(ctx, out, marks, { userId: o.titularId, o, type: 'CHECK_IN', at: o.startAt, status, notes })
    return
  }
  if (isNew) addMark(ctx, out, marks, { userId: o.titularId, o, type: 'CHECK_IN', at: o.startAt, status: 'ABSENT_NOT_JUSTIFIED', notes: 'Sin marca de entrada.' })
  // Lo que viene después (el certificado, el incidente resuelto) se planea aunque la falta ya
  // esté escrita: se aplica en la corrida en que vence, sólo sobre la fila de este script.
  const attendanceId = stableId(`att|${markKey(o.titularId, o.event.id, o.ymd, 'CHECK_IN')}`)
  const rng = rngFor(`absence|${o.key}`)
  if (rng.chance(P.staffJustified)) {
    const day = nextSchoolDay(ctx, addDays(o.ymd, rng.int(1, 3)))
    out.staffJustifications.push({ attendanceId, reason: rng.pick(STAFF_JUSTIFICATIONS), createdAt: wall(day, rng.int(8, 12), rng.int(0, 59)) })
  }
  if (o.event.type !== 'CLASE') return
  const id = stableId(`incident|${o.key}`)
  out.incidentResolutions.push({ id, resolvedAt: plusMinutes(o.startAt, 24 * 60) })
  if (!isNew) return
  const titular = ctx.people.get(o.titularId)!
  out.incidents.push({
    id,
    type: 'TEACHER_NO_SHOW',
    status: 'OPEN',
    title: 'Docente sin marca de entrada',
    description: `${titular.name} no registró entrada a ${o.event.subject} (${o.event.course}).`,
    severity: 'HIGH',
    userId: o.titularId,
    eventId: o.event.id,
    attendanceId,
    detectedAt,
    createdAt: detectedAt,
  })
}

function staffAttendance(ctx: Ctx, out: Output, marks: StaffMarks) {
  for (const o of ctx.occs) {
    const titular = ctx.people.get(o.titularId)!
    if (!titular.seeded) {
      // Una persona real: sólo días terminados y si no marcó nada ese día en esa clase.
      const touched = marks.existing.has(markKey(o.titularId, o.event.id, o.ymd, 'CHECK_IN')) || marks.existing.has(markKey(o.titularId, o.event.id, o.ymd, 'CHECK_OUT'))
      if (o.ymd < TODAY && !touched && o.mode === 'TITULAR') presenceMarks(ctx, out, marks, o, o.titularId)
      continue
    }
    if (o.leave || o.randomAbsence) absenceMarks(ctx, out, marks, o)
    if (o.workerId && ctx.people.get(o.workerId)?.seeded) presenceMarks(ctx, out, marks, o, o.workerId)
  }
}

function substitutionsAndLeaves(ctx: Ctx, out: Output) {
  for (const leave of ctx.leaves.filter((l) => l.simulated)) {
    out.leaves.push({
      id: leave.id,
      userId: leave.userId,
      type: leave.type,
      status: 'ACTIVE',
      startDate: dayStart(leave.from),
      endDate: dayStart(leave.to),
      reason: leave.reason,
      approvedBy: ctx.directorId,
      approvedAt: plusMinutes(leave.createdAt, 90),
      notes: 'Constancia presentada en secretaría. No se archiva el certificado ni el diagnóstico.',
      createdAt: leave.createdAt,
    })
    out.auditRow(`leave|${leave.id}`, {
      occurredAt: leave.createdAt,
      action: 'MEDICAL_LEAVE_CREATED',
      actorUserId: ctx.secretaryId,
      actorIp: '10.20.0.31',
      entityType: 'MedicalLeave',
      entityId: leave.id,
      metadata: { userId: leave.userId, from: leave.from, to: leave.to, type: leave.type },
    })
  }
  for (const o of ctx.occs) {
    const sub = o.substitution
    if (!sub || !o.workerId || !due(sub.createdAt)) continue
    out.substitutions.push({
      id: sub.id,
      eventId: o.event.id,
      originalTeacherUserId: o.titularId,
      substituteUserId: o.workerId,
      date: dayStart(o.ymd),
      startTime: o.startAt,
      endTime: o.endAt,
      reason: sub.reason,
      // La cobertura de una licencia la recuerda: el historial de licencias la muestra.
      medicalLeaveId: o.leave?.id ?? null,
      notes: sub.notes,
      createdByUserId: sub.creatorId,
      createdAt: sub.createdAt,
    })
    out.auditRow(`sub|${sub.id}`, {
      occurredAt: sub.createdAt,
      action: 'SUBSTITUTION_CREATED',
      actorUserId: sub.creatorId,
      actorIp: '10.20.0.42',
      entityType: 'Substitution',
      entityId: sub.id,
      metadata: { eventId: o.event.id, date: o.ymd },
    })
  }
}

// ─── Estudiantes ────────────────────────────────────────────────────────────

type StudentSim = {
  id: string
  enrollmentId: string
  offeringId: string
  firstName: string
  lastName: string
  documentId: string | null
  enrolledAt: Date
  /** Probabilidad de una falta suelta y de llegar tarde, según cómo viene en el año. */
  absenceRate: number
  lateRate: number
}

type DayState = { kind: 'P' | 'A' | 'L' | 'E'; lateMinutes?: number; leavesMinutesBefore?: number }

type RangeSim = { id: string; studentId: string; from: string; to: string; reason: string; notes: string | null; createdById: string; createdAt: Date }

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

async function loadStudents(schoolYearId: string): Promise<StudentSim[]> {
  const [enrollments, history] = await Promise.all([
    prisma.studentEnrollment.findMany({
      where: { schoolYearId, enrollmentStatus: 'ACTIVE' },
      select: { id: true, courseOfferingId: true, createdAt: true, student: { select: { id: true, firstName: true, lastName: true, documentId: true } } },
    }),
    prisma.$queryRaw<Array<{ studentId: string; days: number; absent: number; late: number }>>(
      Prisma.sql`SELECT e."studentId" "studentId", count(DISTINCT s."occurrenceYmd")::int days,
          count(DISTINCT s."occurrenceYmd") FILTER (WHERE e.status IN ('ABSENT', 'ABSENT_JUSTIFIED'))::int absent,
          count(DISTINCT s."occurrenceYmd") FILTER (WHERE e.status = 'LATE')::int late
        FROM "StudentAttendanceEntry" e JOIN "StudentAttendanceSession" s ON s.id = e."sessionId"
        WHERE s."schoolYearId" = ${schoolYearId} GROUP BY 1`,
    ),
  ])
  const byStudent = new Map(history.map((h) => [h.studentId, h]))
  return enrollments.map((en) => {
    const h = byStudent.get(en.student.id)
    const days = h?.days ?? 0
    // Las faltas del año incluyen rachas y viajes: la falta suelta es algo menos. El piso es bajo
    // a propósito: la mayoría casi no falta y unos pocos faltan mucho, como en el seed.
    const absenceRate = days >= 20 ? clamp((h!.absent / days) * 0.5, 0.002, 0.25) : 0.025
    const lateRate = days >= 20 ? clamp(h!.late / days, 0.004, 0.15) : 0.02
    return {
      id: en.student.id,
      enrollmentId: en.id,
      offeringId: en.courseOfferingId,
      firstName: en.student.firstName,
      lastName: en.student.lastName,
      documentId: en.student.documentId ?? null,
      enrolledAt: en.createdAt,
      absenceRate,
      lateRate,
    }
  })
}

/** Una racha (enfermedad de varios días) o un viaje que empieza ese día, y cuántos días hábiles dura. */
function spanStarting(kind: 'streak' | 'trip', s: StudentSim, ymd: string, epoch: string): number {
  if (ymd < epoch) return 0
  const rng = rngFor(`${kind}|${s.id}|${ymd}`)
  const p = kind === 'trip' ? P.studentTrip : 0.0015 + s.absenceRate * 0.04
  return rng.chance(p) ? rng.int(2, 5) : 0
}

/** Si el día cae dentro de una racha o un viaje que empezó hasta cuatro días hábiles antes. */
function insideSpan(ctx: Ctx, kind: 'streak' | 'trip', s: StudentSim, ymd: string): boolean {
  const i = ctx.schoolDayIndex.get(ymd)
  if (i === undefined) return false
  for (let back = 0; back <= 4 && i - back >= 0; back += 1) {
    if (spanStarting(kind, s, ctx.schoolDays[i - back]!, ctx.epoch) > back) return true
  }
  return false
}

/** Cómo vino el estudiante ese día: presente, ausente, tarde o se retiró antes. */
function dayState(ctx: Ctx, s: StudentSim, ymd: string): DayState {
  if (insideSpan(ctx, 'trip', s, ymd) || insideSpan(ctx, 'streak', s, ymd)) return { kind: 'A' }
  const rng = rngFor(`day|${s.id}|${ymd}`)
  if (rng.chance(s.absenceRate)) return { kind: 'A' }
  if (rng.chance(s.lateRate)) return { kind: 'L', lateMinutes: rng.int(8, 30) }
  if (rng.chance(P.studentLeavesEarly)) return { kind: 'E', leavesMinutesBefore: rng.int(5, 60) }
  return { kind: 'P' }
}

/** Los justificativos que adscripción cargó hasta ahora: viajes avisados, certificados de rachas y de faltas sueltas. */
function studentJustificationPlans(ctx: Ctx, students: StudentSim[], out: Output, knownRangeIds: ReadonlySet<string>): RangeSim[] {
  const ranges: RangeSim[] = []
  const firstDay = maxYmd(ctx.epoch, addDays(ctx.from, -10))
  const days = ctx.schoolDays.filter((d) => d >= firstDay && d <= addDays(TODAY, 10))
  const epochStart = dayStart(ctx.epoch)
  const officeOn = (ymd: string, rng: Rng) => wall(nextSchoolDay(ctx, ymd), rng.int(8, 12), rng.int(0, 59))
  for (const s of students) {
    for (const ymd of days) {
      const creator = adscriptoFor(ctx, s.offeringId, ymd)
      const tripLength = spanStarting('trip', s, ymd, ctx.epoch)
      if (tripLength > 0) {
        const rng = rngFor(`trip-range|${s.id}|${ymd}`)
        const createdAt = officeOn(addDays(ymd, -rng.int(3, 9)), rng)
        if (createdAt >= epochStart && due(createdAt)) {
          ranges.push({ id: stableId(`range-trip|${s.id}|${ymd}`), studentId: s.id, from: ymd, to: schoolDayAfter(ctx, ymd, tripLength - 1), reason: rng.pick(D.JUSTIFICATION_REASONS_PLANNED), notes: 'Aviso de la familia por nota.', createdById: creator, createdAt })
        }
      }
      const streakLength = spanStarting('streak', s, ymd, ctx.epoch)
      if (streakLength > 0) {
        const rng = rngFor(`streak-range|${s.id}|${ymd}`)
        const to = schoolDayAfter(ctx, ymd, streakLength - 1)
        const createdAt = officeOn(addDays(to, rng.int(1, 3)), rng)
        if (rng.chance(P.streakJustified) && due(createdAt)) {
          ranges.push({ id: stableId(`range-streak|${s.id}|${ymd}`), studentId: s.id, from: ymd, to, reason: rng.pick(D.JUSTIFICATION_REASONS_MEDICAL), notes: rng.chance(0.3) ? 'Reposo indicado por el médico.' : null, createdById: creator, createdAt })
        }
      }
      if (ymd > TODAY || ymd < ctx.epoch || insideSpan(ctx, 'trip', s, ymd) || insideSpan(ctx, 'streak', s, ymd) || dayState(ctx, s, ymd).kind !== 'A') continue
      // Falta suelta: a veces la familia trae una constancia.
      const rng = rngFor(`single|${s.id}|${ymd}`)
      if (!rng.chance(P.singleJustified)) continue
      const createdAt = officeOn(addDays(ymd, rng.int(1, 3)), rng)
      if (!due(createdAt)) continue
      if (rng.chance(P.singleAsRange)) {
        ranges.push({ id: stableId(`range-single|${s.id}|${ymd}`), studentId: s.id, from: ymd, to: ymd, reason: rng.pick(D.JUSTIFICATION_REASONS_MEDICAL), notes: null, createdById: creator, createdAt })
      } else {
        out.singleJustifications.push({ studentId: s.id, ymd, reason: rng.pick(['Constancia médica presentada', 'Nota de la familia', 'Trámite familiar con aviso']), createdById: creator, createdAt })
      }
    }
  }
  out.plannedRanges = ranges
  for (const r of ranges.filter((x) => !knownRangeIds.has(x.id))) {
    out.ranges.push({ id: r.id, studentId: r.studentId, schoolYearId: ctx.schoolYearId, fromYmd: r.from, toYmd: r.to, reason: r.reason, notes: r.notes, createdByUserId: r.createdById, createdAt: r.createdAt })
    out.auditRow(`range|${r.id}`, {
      occurredAt: r.createdAt,
      action: 'STUDENT_ATTENDANCE_RANGE_JUSTIFIED',
      actorUserId: r.createdById,
      actorIp: '10.20.0.42',
      entityType: 'StudentAbsenceJustificationRange',
      entityId: r.id,
      metadata: { studentId: r.studentId, fromYmd: r.from, toYmd: r.to },
    })
  }
  return ranges
}

const RETIRO = ['su madre', 'su padre', 'su abuela', 'un familiar autorizado'] as const

/** Cuándo se pasó la lista: casi siempre en clase; a veces al terminar, al día siguiente o nunca. */
function rollCallTime(o: Occ, lateMinutes: number): Date | null {
  const rng = rngFor(`roll|${o.key}`)
  if (rng.chance(P.rollNever)) return null
  const roll = rng.next()
  if (roll < P.rollNextDay) return plusMinutes(o.endAt, rng.int(16, 40) * 60 + rng.int(0, 59))
  if (roll < P.rollNextDay + P.rollAfterClass) return plusMinutes(o.endAt, rng.int(20, 240))
  return plusSeconds(plusMinutes(o.startAt, lateMinutes + rng.int(3, 14)), rng.int(0, 59))
}

type RollCallInput = {
  students: StudentSim[]
  existingSessions: Map<string, string>
  ranges: Array<{ id: string; studentId: string; from: string; to: string; reason: string; notes: string | null; createdById: string | null; createdAt: Date }>
}

function teacherLateMinutes(o: Occ): number {
  const rng = rngFor(`marks|${o.key}`)
  return rng.chance(P.teacherLate) ? rng.int(6, 18) : 0
}

function entryStatus(o: Occ, state: DayState, first: Occ | undefined, last: Occ | undefined, sessionId: string, studentId: string) {
  const afternoon = DateTime.fromJSDate(o.startAt).setZone(TZ).hour >= 13
  if (state.kind === 'A') return { status: 'ABSENT' as StudentAttendanceStatus, note: null }
  if (state.kind === 'L' && first === o) {
    return { status: 'LATE' as StudentAttendanceStatus, note: `Llegó a las ${hhmm(plusMinutes(o.startAt, state.lateMinutes!))}.` }
  }
  if (state.kind === 'E' && last && first && last !== first) {
    const leaveAt = plusMinutes(last.startAt, -state.leavesMinutesBefore!)
    if (afternoon || o.startAt.getTime() >= leaveAt.getTime()) {
      const near = !afternoon && o.startAt.getTime() - leaveAt.getTime() < 50 * 60_000
      return { status: 'ABSENT' as StudentAttendanceStatus, note: near ? `Se retiró a las ${hhmm(leaveAt)} con ${rngFor(`retiro|${studentId}|${o.ymd}`).pick(RETIRO)}.` : null }
    }
  }
  if (rngFor(`noise|${sessionId}|${studentId}`).chance(P.studentBackLate)) return { status: 'LATE' as StudentAttendanceStatus, note: 'Volvió tarde del recreo.' }
  return { status: 'PRESENT' as StudentAttendanceStatus, note: null }
}

function rollCalls(ctx: Ctx, out: Output, input: RollCallInput) {
  const byOffering = new Map<string, StudentSim[]>()
  for (const s of input.students) byOffering.set(s.offeringId, [...(byOffering.get(s.offeringId) ?? []), s])
  for (const list of byOffering.values()) list.sort((a, b) => a.lastName.localeCompare(b.lastName, 'es') || a.firstName.localeCompare(b.firstName, 'es'))

  // Primera y última clase de la mañana de cada grupo y día: la llegada tarde y el retiro.
  const morning = new Map<string, Occ[]>()
  for (const o of ctx.occs) {
    if (o.event.type !== 'CLASE' || !o.event.offeringId || DateTime.fromJSDate(o.startAt).setZone(TZ).hour >= 13) continue
    const k = `${o.event.offeringId}|${o.ymd}`
    morning.set(k, [...(morning.get(k) ?? []), o])
  }
  const sessionsOfGroupDay = new Map<string, Array<{ id: string; startAt: Date }>>()
  for (const o of ctx.occs) {
    const existing = input.existingSessions.get(o.key)
    if (existing && o.event.offeringId) {
      const k = `${o.event.offeringId}|${o.ymd}`
      sessionsOfGroupDay.set(k, [...(sessionsOfGroupDay.get(k) ?? []), { id: existing, startAt: o.startAt }])
    }
  }

  for (const o of ctx.occs) {
    if (o.event.type !== 'CLASE' || !o.event.offeringId || input.existingSessions.has(o.key)) continue
    // La lista de una persona real la pasa ella.
    if (!ctx.people.get(o.titularId)?.seeded) continue
    const takenBy = o.mode === 'UNCOVERED' ? adscriptoFor(ctx, o.event.offeringId, o.ymd) : o.workerId!
    if (!ctx.people.get(takenBy)?.seeded) continue
    const takenAt = rollCallTime(o, o.mode === 'TITULAR' ? teacherLateMinutes(o) : 0)
    if (!takenAt || !due(takenAt)) continue
    writeSession(ctx, out, input, { o, takenBy, takenAt, byOffering, morning, sessionsOfGroupDay })
  }
}

function writeSession(
  ctx: Ctx,
  out: Output,
  input: RollCallInput,
  args: { o: Occ; takenBy: string; takenAt: Date; byOffering: Map<string, StudentSim[]>; morning: Map<string, Occ[]>; sessionsOfGroupDay: Map<string, Array<{ id: string; startAt: Date }>> },
) {
  const { o, takenBy, takenAt } = args
  const groupDay = `${o.event.offeringId}|${o.ymd}`
  const sessionId = stableId(`session|${o.key}`)
  const earlier = (args.sessionsOfGroupDay.get(groupDay) ?? []).filter((s) => s.startAt < o.startAt).sort((a, b) => b.startAt.getTime() - a.startAt.getTime())[0]
  const copied = Boolean(earlier) && rngFor(`copy|${o.key}`).chance(P.rollCopied)
  args.sessionsOfGroupDay.set(groupDay, [...(args.sessionsOfGroupDay.get(groupDay) ?? []), { id: sessionId, startAt: o.startAt }])

  const roster = (args.byOffering.get(o.event.offeringId!) ?? []).filter((s) => s.enrolledAt <= o.startAt)
  const morningOccs = args.morning.get(groupDay) ?? []
  const first = morningOccs[0]
  const last = morningOccs[morningOccs.length - 1]
  out.sessions.push({
    id: sessionId,
    eventId: o.event.id,
    eventFamilyId: o.event.familyId,
    occurrenceYmd: o.ymd,
    occurrenceDate: dayStart(o.ymd),
    startAt: o.startAt,
    endAt: o.endAt,
    schoolYearId: ctx.schoolYearId,
    courseOfferingId: o.event.offeringId,
    orientationId: o.event.orientationId,
    courseOrientationId: o.event.courseOrientationId,
    subjectId: o.event.subjectId,
    status: 'TAKEN',
    source: copied ? 'COPIED_FROM_PREVIOUS' : 'MANUAL',
    copiedFromSessionId: copied ? earlier!.id : null,
    takenByUserId: takenBy,
    takenAt,
    rosterSize: roster.length,
    notes: o.mode === 'UNCOVERED' ? 'Clase sin docente: la lista la pasó adscripción.' : null,
    createdAt: takenAt,
  })

  const rangeJustified: string[] = []
  for (const s of roster) {
    const entryId = stableId(`entry|${o.key}|${s.id}`)
    let { status, note } = entryStatus(o, dayState(ctx, s, o.ymd), first, last, sessionId, s.id)
    if (status === 'ABSENT') {
      // Un justificativo previo entra al pasar lista, como en `saveRollCall`.
      const range = input.ranges.find((r) => r.studentId === s.id && r.from <= o.ymd && o.ymd <= r.to && r.createdAt <= takenAt)
      if (range) {
        status = 'ABSENT_JUSTIFIED'
        rangeJustified.push(s.id)
        out.studentJustifications.push({ id: stableId(`sj|${entryId}`), entryId, type: 'ABSENCE', reason: range.reason, notes: range.notes, previousStatus: 'ABSENT', newStatus: 'ABSENT_JUSTIFIED', createdByUserId: range.createdById, createdAt: takenAt, rangeId: range.id })
      }
    }
    out.entries.push({
      id: entryId,
      sessionId,
      studentId: s.id,
      studentEnrollmentId: s.enrollmentId,
      status,
      note,
      studentLastName: s.lastName,
      studentFirstName: s.firstName,
      studentDocumentId: s.documentId,
      markedByUserId: takenBy,
      markedAt: takenAt,
      createdAt: takenAt,
    })
  }
  out.auditRow(`session|${sessionId}`, {
    occurredAt: takenAt,
    action: 'STUDENT_ROLL_CALL_TAKEN',
    actorUserId: takenBy,
    actorIp: '10.20.0.57',
    entityType: 'StudentAttendanceSession',
    entityId: sessionId,
    metadata: {
      eventId: o.event.id,
      occurrenceYmd: o.ymd,
      sessionId,
      entries: roster.length,
      rosterSize: roster.length,
      source: copied ? 'COPIED_FROM_PREVIOUS' : 'MANUAL',
      outsideWindow: false,
      byAdmin: o.mode === 'UNCOVERED',
      revertedJustifications: [],
      rangeJustified,
    },
  })
}

// ─── Escritura ──────────────────────────────────────────────────────────────

async function writeAll(ctx: Ctx, out: Output) {
  await prisma.medicalLeave.createMany({ data: out.leaves, skipDuplicates: true })
  await prisma.substitution.createMany({ data: out.substitutions, skipDuplicates: true })
  await inChunks(out.attendance, 2000, (chunk) => prisma.attendance.createMany({ data: chunk, skipDuplicates: true }))
  await inChunks(out.punches, 2000, (chunk) => prisma.biometricPunch.createMany({ data: chunk, skipDuplicates: true }))
  await prisma.attendanceIncident.createMany({ data: out.incidents, skipDuplicates: true })
  await prisma.studentAbsenceJustificationRange.createMany({ data: out.ranges, skipDuplicates: true })
  // Cabecera, marcas y justificaciones de cada lista juntas: una lista nunca queda a medias.
  await inChunks(out.sessions, 200, async (chunk) => {
    const ids = new Set(chunk.map((s) => s.id))
    const entries = out.entries.filter((e) => ids.has(e.sessionId))
    const entryIds = new Set(entries.map((e) => e.id))
    await prisma.$transaction([
      prisma.studentAttendanceSession.createMany({ data: chunk, skipDuplicates: true }),
      prisma.studentAttendanceEntry.createMany({ data: entries, skipDuplicates: true }),
      prisma.studentAttendanceJustification.createMany({ data: out.studentJustifications.filter((j) => entryIds.has(j.entryId)), skipDuplicates: true }),
    ])
  })
  await inChunks(out.audit, 2000, (chunk) => prisma.auditLog.createMany({ data: chunk, skipDuplicates: true }))
}

/** Lo que pasa después: justificativos del personal, incidentes resueltos y certificados de alumnos. */
async function applyLater(ctx: Ctx, out: Output): Promise<{ staff: number; incidents: number; students: number }> {
  let staff = 0
  for (const j of out.staffJustifications.filter((x) => due(x.createdAt))) {
    const done = await prisma.attendance.updateMany({
      where: { id: j.attendanceId, status: 'ABSENT_NOT_JUSTIFIED' },
      data: { status: 'ABSENT_JUSTIFIED', notes: `Sin marca de entrada.\nJustificación: ${j.reason}` },
    })
    if (done.count === 0) continue
    staff += 1
    const justificationId = stableId(`aj|${j.attendanceId}`)
    await prisma.attendanceJustification.createMany({
      data: [{ id: justificationId, attendanceId: j.attendanceId, type: 'ABSENCE', reason: j.reason, previousStatus: 'ABSENT_NOT_JUSTIFIED', newStatus: 'ABSENT_JUSTIFIED', createdByUserId: ctx.secretaryId, createdAt: j.createdAt }],
      skipDuplicates: true,
    })
    await prisma.auditLog.createMany({
      data: [{ id: stableId(`audit|aj|${j.attendanceId}`), occurredAt: j.createdAt, action: 'ATTENDANCE_JUSTIFIED', actorUserId: ctx.secretaryId, actorIp: '10.20.0.31', userAgent: USER_AGENT, entityType: 'Attendance', entityId: j.attendanceId, metadata: { reason: j.reason, previousStatus: 'ABSENT_NOT_JUSTIFIED', newStatus: 'ABSENT_JUSTIFIED', justificationId } }],
      skipDuplicates: true,
    })
  }

  let incidents = 0
  for (const r of out.incidentResolutions.filter((x) => due(x.resolvedAt))) {
    const done = await prisma.attendanceIncident.updateMany({ where: { id: r.id, status: 'OPEN' }, data: { status: 'RESOLVED', resolvedAt: r.resolvedAt, resolvedBy: ctx.resolverId } })
    incidents += done.count
  }

  // Un justificativo cargado después de pasar la lista justifica las ausencias ya marcadas.
  let students = 0
  const later = [
    ...out.plannedRanges.map((r) => ({ rangeId: r.id as string | null, studentId: r.studentId, from: r.from, to: r.to, reason: r.reason, notes: r.notes, createdById: r.createdById as string | null, createdAt: r.createdAt })),
    ...out.singleJustifications.map((j) => ({ rangeId: null, studentId: j.studentId, from: j.ymd, to: j.ymd, reason: j.reason, notes: null, createdById: j.createdById, createdAt: j.createdAt })),
  ]
  for (const j of later) {
    const entries = await prisma.studentAttendanceEntry.findMany({
      where: { studentId: j.studentId, status: 'ABSENT', session: { occurrenceYmd: { gte: j.from, lte: j.to } } },
      select: { id: true, markedAt: true, sessionId: true },
    })
    for (const entry of entries) {
      const done = await prisma.studentAttendanceEntry.updateMany({ where: { id: entry.id, status: 'ABSENT' }, data: { status: 'ABSENT_JUSTIFIED' } })
      if (done.count === 0) continue
      students += 1
      const at = entry.markedAt > j.createdAt ? entry.markedAt : j.createdAt
      const justificationId = stableId(`sj|${entry.id}`)
      await prisma.studentAttendanceJustification.createMany({
        data: [{ id: justificationId, entryId: entry.id, type: 'ABSENCE', reason: j.reason, notes: j.notes, previousStatus: 'ABSENT', newStatus: 'ABSENT_JUSTIFIED', createdByUserId: j.createdById, createdAt: at, rangeId: j.rangeId }],
        skipDuplicates: true,
      })
      if (!j.rangeId) {
        await prisma.auditLog.createMany({
          data: [{ id: stableId(`audit|sj|${entry.id}`), occurredAt: at, action: 'STUDENT_ATTENDANCE_JUSTIFIED', actorUserId: j.createdById, actorIp: '10.20.0.42', userAgent: USER_AGENT, entityType: 'StudentAttendanceEntry', entityId: entry.id, metadata: { reason: j.reason, previousStatus: 'ABSENT', newStatus: 'ABSENT_JUSTIFIED', justificationId, absenceWeightHundredths: null, sessionId: entry.sessionId, studentId: j.studentId } }],
          skipDuplicates: true,
        })
      }
    }
  }
  return { staff, incidents, students }
}

// ─── main ───────────────────────────────────────────────────────────────────

async function loadStaffMarks(from: string): Promise<StaffMarks> {
  const [rows, device] = await Promise.all([
    prisma.attendance.findMany({
      where: { date: { gte: dayStart(from), lte: dayStart(TODAY) }, eventId: { not: null } },
      select: { userId: true, eventId: true, date: true, type: true },
    }),
    // Las marcas simuladas no salen de un reloj: el único lector es el real, y sus fichadas son
    // de verdad. Si se vuelve a sembrar uno de mentira, poné acá su código.
    SIM_DEVICE_CODE
      ? prisma.biometricDevice.findUnique({ where: { code: SIM_DEVICE_CODE }, select: { id: true, mappings: { where: { isActive: true }, select: { id: true, userId: true, deviceUserId: true } } } })
      : null,
  ])
  return {
    existing: new Set(rows.map((r) => markKey(r.userId, r.eventId!, uruguayYmdOfInstant(r.date), r.type))),
    mappings: new Map((device?.mappings ?? []).map((m) => [m.userId, { id: m.id, deviceUserId: m.deviceUserId }])),
    deviceId: device?.id ?? null,
  }
}

async function main() {
  if (!DRY_RUN && process.env.SIM_CONFIRM !== 'liceo-de-prueba') {
    throw new Error('Este script escribe asistencias de prueba. Revisá con --dry-run y corré con SIM_CONFIRM=liceo-de-prueba.')
  }
  const { from, epoch } = resolveWindow()
  const year = await prisma.schoolYear.findFirst({ where: { status: 'ACTIVE' }, select: { id: true, label: true } })
  if (!year) {
    log('No hay ciclo activo: nada que simular.')
    return
  }
  const people = await loadPeople()
  if (![...people.values()].some((p) => p.seeded)) throw new Error(`[sim] No hay cuentas ${SEEDED_SUFFIX}: esto no es el liceo de prueba.`)

  const schoolDays = await loadSchoolDays(from)
  const schoolDayIndex = new Map(schoolDays.map((d, i) => [d, i]))
  const occs = await loadEvents(year.id, from, people, new Set(schoolDays))
  const actors = await loadActors(year.id, people)
  const base = { from, epoch, people, schoolDays, schoolDayIndex }
  const leaves = await loadLeaves(base, occs)
  const ctx: Ctx = { ...base, ...actors, schoolYearId: year.id, occs, leaves, leaveByDay: indexLeaves(leaves, schoolDays) }

  const [subRows, sessionRows, dbRanges, marks, students] = await Promise.all([
    prisma.substitution.findMany({ where: { date: { gte: dayStart(from), lte: dayStart(TODAY) } }, select: { eventId: true, date: true, substituteUserId: true } }),
    prisma.studentAttendanceSession.findMany({ where: { occurrenceYmd: { gte: from, lte: TODAY } }, select: { id: true, eventId: true, occurrenceYmd: true } }),
    prisma.studentAbsenceJustificationRange.findMany({
      where: { schoolYearId: year.id, revokedAt: null, toYmd: { gte: addDays(from, -15) } },
      select: { id: true, studentId: true, fromYmd: true, toYmd: true, reason: true, notes: true, createdByUserId: true, createdAt: true },
    }),
    loadStaffMarks(from),
    loadStudents(year.id),
  ])
  const existingSubs = new Map(subRows.map((s) => [`${s.eventId}|${uruguayYmdOfInstant(s.date)}`, s]))
  assignTeachers(ctx, existingSubs)

  const out = new Output()
  substitutionsAndLeaves(ctx, out)
  staffAttendance(ctx, out, marks)
  const simRanges = studentJustificationPlans(ctx, students, out, new Set(dbRanges.map((r) => r.id)))
  rollCalls(ctx, out, {
    students,
    existingSessions: new Map(sessionRows.map((s) => [`${s.eventId}|${s.occurrenceYmd}`, s.id])),
    ranges: [
      ...dbRanges.map((r) => ({ id: r.id, studentId: r.studentId, from: r.fromYmd, to: r.toYmd, reason: r.reason, notes: r.notes, createdById: r.createdByUserId, createdAt: r.createdAt })),
      ...simRanges.filter((r) => !dbRanges.some((d) => d.id === r.id)).map((r) => ({ id: r.id, studentId: r.studentId, from: r.from, to: r.to, reason: r.reason, notes: r.notes, createdById: r.createdById, createdAt: r.createdAt })),
    ],
  })

  const summary = [
    `${year.label}, ${from} → ${TODAY} (desde ${epoch})`,
    `${ctx.occs.length} clases y jornadas`,
    `${out.attendance.length} marcas del personal`,
    `${out.leaves.length} licencias nuevas`,
    `${out.substitutions.length} suplencias`,
    `${out.incidents.length} docentes sin marca`,
    `${out.sessions.length} listas (${out.entries.length} marcas de estudiantes)`,
    `${out.ranges.length} justificativos nuevos`,
  ].join(' · ')
  if (DRY_RUN) {
    log(`[dry-run] ${summary}`)
    return
  }
  await writeAll(ctx, out)
  const later = await applyLater(ctx, out)
  if (marks.deviceId) await prisma.biometricDevice.update({ where: { id: marks.deviceId }, data: { lastSeenAt: NOW } })
  log(`${summary} · justificadas después: ${later.staff} del personal y ${later.students} de estudiantes · ${later.incidents} incidentes resueltos`)
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
