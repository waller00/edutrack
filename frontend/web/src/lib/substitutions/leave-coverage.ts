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

/** Lo que se elige para cada clase: quién la cubre y qué días. */
export type SeriesChoice = { substituteUserId: string; dates: string[] }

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

/** Por defecto, en cada clase, los días que faltan cubrir y todavía no pasaron. */
export function defaultChoices(coverage: LeaveCoverage): Record<string, SeriesChoice> {
  return Object.fromEntries(
    coverage.series.map((series) => [
      series.eventId,
      { substituteUserId: '', dates: series.occurrences.filter((o) => !o.substitution && !o.past).map((o) => o.ymd) },
    ]),
  )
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
