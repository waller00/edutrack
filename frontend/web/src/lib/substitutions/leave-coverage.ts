import { formatClockHhMmInUruguayFromIso } from '@/lib/forms/datetime-uy'
import { compareCodeUnits } from '@/lib/format/strings'

/**
 * Quién cubre las clases de un docente en un período: el de su licencia
 * (`GET /medical-leaves/:id/coverage`) o uno sin licencia (`GET /substitutions/coverage`).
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
  /** Quién da esta clase: con "curso y materia" pueden ser varios docentes. */
  titularId: string
  titularName: string
  courseName: string | null
  subjectName: string | null
  daysOfWeek: number[]
  startTime: string | null
  endTime: string | null
  occurrences: CoverageOccurrence[]
}

/** Qué se cubre: las clases de un docente, las de un curso y materia, o una sola clase. */
export type CoverageScope = 'teacher' | 'group' | 'event'

export type CoveragePeriod = {
  /** La licencia que se cubre; `null`, suplencia por período sin licencia. */
  leaveId: string | null
  scope: CoverageScope
  /** El docente, si se cubre a un docente. */
  userId: string | null
  /** Qué se cubre, dicho para la pantalla: el docente, "Biología · 7 EBI" o la clase. */
  label: string
  from: string
  to: string
  reason: string
  active: boolean
}

export type Coverage = { period: CoveragePeriod; series: CoverageSeries[] }

/** Un período marcado en el calendario de rango ("del 1 al 8"). */
export type DateRange = { startDate: string; endDate: string }

/** Lo que se elige para cada clase: quién la cubre, en qué período y qué días. */
export type SeriesChoice = { substituteUserId: string; range: DateRange; dates: string[] }

const DAY_NAMES = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb']

/** "Biología · 7 EBI"; sin asignatura o curso, el título del evento. */
export function seriesLabel(series: Pick<CoverageSeries, 'title' | 'subjectName' | 'courseName'>): string {
  if (series.subjectName && series.courseName) return `${series.subjectName} · ${series.courseName}`
  return series.title
}

/** "Mar y Jue · 09:10–09:55". */
export function seriesSchedule(series: Pick<CoverageSeries, 'daysOfWeek' | 'startTime' | 'endTime'>): string {
  const days = [...series.daysOfWeek].sort((a, b) => a - b).map((d) => DAY_NAMES[d] ?? '')
  const daysText = days.length > 1 ? `${days.slice(0, -1).join(', ')} y ${days[days.length - 1]}` : days[0] ?? ''
  const time = series.startTime && series.endTime ? `${formatClockHhMmInUruguayFromIso(series.startTime)}–${formatClockHhMmInUruguayFromIso(series.endTime)}` : ''
  return [daysText, time].filter(Boolean).join(' · ')
}

/** "Mar 17/11": el día de la semana sale de la fecha civil, sin zona horaria. */
export function dayChipLabel(ymd: string): string {
  const weekday = new Date(`${ymd}T12:00:00.000Z`).getUTCDay()
  return `${DAY_NAMES[weekday]} ${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`
}

/** Los días de la clase dentro del período que faltan cubrir. */
export function datesInRange(series: Pick<CoverageSeries, 'occurrences'>, range: DateRange): string[] {
  return series.occurrences
    .filter((o) => !o.substitution && (!range.startDate || o.ymd >= range.startDate) && (!range.endDate || o.ymd <= range.endDate))
    .map((o) => o.ymd)
}

/** El período por defecto: lo que queda (desde hoy), o todo si ya terminó o no empezó. */
export function defaultRange(coverage: Pick<Coverage, 'period'>, today: string): DateRange {
  const { from, to } = coverage.period
  const start = today > from && today <= to ? today : from
  return { startDate: start, endDate: to }
}

/** Atajos del calendario: todo el período y, si está en curso, desde hoy. */
export function rangePresets(coverage: Pick<Coverage, 'period'>, today: string): Array<DateRange & { label: string }> {
  const { from, to, leaveId } = coverage.period
  const presets = [{ label: leaveId ? 'Toda la licencia' : 'Todo el período', startDate: from, endDate: to }]
  if (today > from && today <= to) presets.push({ label: 'Desde hoy', startDate: today, endDate: to })
  return presets
}

/** Un día civil más `days`, sin zona horaria. */
function addDays(ymd: string, days: number): string {
  const date = new Date(`${ymd}T12:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** El último día del mes de `ymd`. */
function endOfMonth(ymd: string): string {
  const [year, month] = ymd.split('-').map(Number)
  return new Date(Date.UTC(year, month, 0, 12)).toISOString().slice(0, 10)
}

/**
 * Atajos para el fin de una suplencia, contados desde su primer día. Una suplencia siempre
 * termina: "hasta fin del ciclo" sólo si el ciclo tiene fecha de cierre.
 */
export function substitutionPresets(from: string, schoolYearEnd?: string | null): Array<DateRange & { label: string }> {
  if (!from) return []
  const presets = [
    { label: 'Una semana', startDate: from, endDate: addDays(from, 6) },
    { label: 'Dos semanas', startDate: from, endDate: addDays(from, 13) },
    { label: 'Hasta fin de mes', startDate: from, endDate: endOfMonth(from) },
  ]
  if (schoolYearEnd && schoolYearEnd >= from) presets.push({ label: 'Hasta fin del ciclo', startDate: from, endDate: schoolYearEnd })
  return presets
}

/** Por defecto, en cada clase, lo que falta cubrir de lo que queda del período. */
export function defaultChoices(coverage: Coverage, today: string): Record<string, SeriesChoice> {
  const range = defaultRange(coverage, today)
  return Object.fromEntries(coverage.series.map((series) => [series.eventId, { substituteUserId: '', range, dates: datesInRange(series, range) }]))
}

/** Lo que se manda: cada clase con suplente elegido y algún día marcado. */
export function buildAssignments(choices: Record<string, SeriesChoice>): Array<{ eventId: string; substituteUserId: string; dates: string[] }> {
  return Object.entries(choices)
    .filter(([, choice]) => choice.substituteUserId && choice.dates.length > 0)
    .map(([eventId, choice]) => ({ eventId, substituteUserId: choice.substituteUserId, dates: [...choice.dates].sort(compareCodeUnits) }))
}

/** Cuántas clases se van a cubrir con lo elegido. */
export function selectedCount(choices: Record<string, SeriesChoice>): number {
  return buildAssignments(choices).reduce((sum, a) => sum + a.dates.length, 0)
}

/** Cuántas clases del período quedan sin cubrir. */
export function uncoveredCount(coverage: Coverage): number {
  return coverage.series.reduce((sum, s) => sum + s.occurrences.filter((o) => !o.substitution).length, 0)
}

/** Los titulares de las clases: nunca se ofrecen como suplentes de su propia clase. */
export function titularIds(coverage: Pick<Coverage, 'series'>): Set<string> {
  return new Set(coverage.series.map((s) => s.titularId))
}
