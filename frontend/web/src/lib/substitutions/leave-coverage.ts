import { formatClockHhMmInUruguayFromIso } from '@/lib/forms/datetime-uy'

/** Quién cubre las clases de un docente durante su licencia (`GET /medical-leaves/:id/coverage`). */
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
  startTime: string | null
  endTime: string | null
  occurrences: CoverageOccurrence[]
}

export type LeaveCoverage = {
  leave: { id: string; userId: string; userName: string; from: string; to: string; status: string; reason: string }
  series: CoverageSeries[]
}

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

/** El período por defecto: lo que queda de la licencia (desde hoy), o toda si ya terminó o no empezó. */
export function defaultRange(coverage: Pick<LeaveCoverage, 'leave'>, today: string): DateRange {
  const { from, to } = coverage.leave
  const start = today > from && today <= to ? today : from
  return { startDate: start, endDate: to }
}

/** Atajos del calendario: toda la licencia y, si está en curso, desde hoy. */
export function rangePresets(coverage: Pick<LeaveCoverage, 'leave'>, today: string): Array<DateRange & { label: string }> {
  const { from, to } = coverage.leave
  const presets = [{ label: 'Toda la licencia', startDate: from, endDate: to }]
  if (today > from && today <= to) presets.push({ label: 'Desde hoy', startDate: today, endDate: to })
  return presets
}

/** Por defecto, en cada clase, lo que falta cubrir de lo que queda de la licencia. */
export function defaultChoices(coverage: LeaveCoverage, today: string): Record<string, SeriesChoice> {
  const range = defaultRange(coverage, today)
  return Object.fromEntries(coverage.series.map((series) => [series.eventId, { substituteUserId: '', range, dates: datesInRange(series, range) }]))
}

/** Lo que se manda: cada clase con suplente elegido y algún día marcado. */
export function buildAssignments(choices: Record<string, SeriesChoice>): Array<{ eventId: string; substituteUserId: string; dates: string[] }> {
  return Object.entries(choices)
    .filter(([, choice]) => choice.substituteUserId && choice.dates.length > 0)
    .map(([eventId, choice]) => ({ eventId, substituteUserId: choice.substituteUserId, dates: [...choice.dates].sort() }))
}

/** Cuántas clases se van a cubrir con lo elegido. */
export function selectedCount(choices: Record<string, SeriesChoice>): number {
  return buildAssignments(choices).reduce((sum, a) => sum + a.dates.length, 0)
}

/** Cuántas clases de la licencia quedan sin cubrir. */
export function uncoveredCount(coverage: LeaveCoverage): number {
  return coverage.series.reduce((sum, s) => sum + s.occurrences.filter((o) => !o.substitution).length, 0)
}
