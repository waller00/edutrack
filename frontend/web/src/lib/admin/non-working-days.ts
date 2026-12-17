import { ymdToDmy } from '@/lib/forms/date-mask'

/**
 * Feriados y días no laborables. El sistema guarda una fila por día (así los consulta todo: pase de
 * lista, reloj, agenda); acá se juntan en períodos: los días seguidos con el mismo tipo, motivo y
 * notas son uno solo ("Vacaciones de julio", del 29/06 al 10/07).
 */

export type NonWorkingDayType = 'HOLIDAY' | 'NON_WORKING_DAY'

export type NonWorkingDay = {
  id: string
  date: string
  type: NonWorkingDayType
  reason: string
  notes?: string | null
  schoolYearId?: string | null
}

export type NonWorkingRange = {
  /** Los días que lo forman: con ellos se edita o se borra entero. */
  ids: string[]
  from: string
  to: string
  type: NonWorkingDayType
  reason: string
  notes: string | null
  schoolYearId: string | null
}

const DAY_MS = 86_400_000
const atUtc = (ymd: string) => Date.parse(`${ymd}T00:00:00.000Z`)

/** ¿`next` sigue a `last`? También si en el medio hay sólo sábado y domingo, que no hay clases. */
function follows(last: string, next: string): boolean {
  for (let at = atUtc(last) + DAY_MS; at < atUtc(next); at += DAY_MS) {
    const weekday = new Date(at).getUTCDay()
    if (weekday !== 0 && weekday !== 6) return false
  }
  return true
}

const sameDetail = (range: NonWorkingRange, day: NonWorkingDay) =>
  range.type === day.type &&
  range.reason === day.reason &&
  range.notes === (day.notes || null) &&
  range.schoolYearId === (day.schoolYearId ?? null)

export function groupNonWorkingDays(days: readonly NonWorkingDay[]): NonWorkingRange[] {
  const sorted = days.map((day) => ({ ...day, date: day.date.slice(0, 10) })).sort((a, b) => atUtc(a.date) - atUtc(b.date))
  const ranges: NonWorkingRange[] = []
  for (const day of sorted) {
    const last = ranges.at(-1)
    if (last && sameDetail(last, day) && follows(last.to, day.date)) {
      last.ids.push(day.id)
      last.to = day.date
    } else {
      ranges.push({
        ids: [day.id],
        from: day.date,
        to: day.date,
        type: day.type,
        reason: day.reason,
        notes: day.notes || null,
        schoolYearId: day.schoolYearId ?? null,
      })
    }
  }
  return ranges
}

type Period = { from: string; to: string }

/** "12/10/2026" o "29/06/2026 al 10/07/2026". */
export function nonWorkingPeriodLabel({ from, to }: Period): string {
  return from === to ? ymdToDmy(from) : `${ymdToDmy(from)} al ${ymdToDmy(to)}`
}

/** "1 día", "12 días": del primero al último, los dos incluidos. */
export function nonWorkingDaysLabel({ from, to }: Period): string {
  const days = Math.round((atUtc(to) - atUtc(from)) / DAY_MS) + 1
  return days === 1 ? '1 día' : `${days} días`
}

export function nonWorkingTypeLabel(type: NonWorkingDayType): string {
  return type === 'HOLIDAY' ? 'Feriado' : 'No laborable'
}

/** El período que se mira, estirado si hace falta para que se vea lo que se acaba de guardar. */
export function widenPeriod(view: Period, saved: Period): Period {
  return { from: saved.from < view.from ? saved.from : view.from, to: saved.to > view.to ? saved.to : view.to }
}
