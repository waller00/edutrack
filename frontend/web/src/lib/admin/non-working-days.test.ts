import { describe, expect, it } from 'vitest'
import {
  groupNonWorkingDays,
  nonWorkingDaysLabel,
  nonWorkingPeriodLabel,
  nonWorkingTypeLabel,
  widenPeriod,
  type NonWorkingDay,
} from './non-working-days'

const day = (date: string, over: Partial<NonWorkingDay> = {}): NonWorkingDay => ({
  id: date,
  date,
  type: 'NON_WORKING_DAY',
  reason: 'Vacaciones de julio',
  notes: null,
  ...over,
})
const periods = (days: NonWorkingDay[]) => groupNonWorkingDays(days).map((r) => `${r.from}/${r.to} ${r.reason} (${r.ids.length})`)

describe('groupNonWorkingDays', () => {
  it('dos semanas cargadas día por día, sin el fin de semana, son un solo período', () => {
    const weeks = ['06-29', '06-30', '07-01', '07-02', '07-03', '07-06', '07-07', '07-08', '07-09', '07-10']
    expect(periods(weeks.map((d) => day(`2026-${d}`)))).toEqual(['2026-06-29/2026-07-10 Vacaciones de julio (10)'])
  })

  it('con el fin de semana marcado también, y en cualquier orden', () => {
    expect(periods(['2026-07-06', '2026-07-04', '2026-07-03', '2026-07-05'].map((d) => day(d)))).toEqual([
      '2026-07-03/2026-07-06 Vacaciones de julio (4)',
    ])
  })

  it('un día hábil en el medio corta el período', () => {
    expect(periods([day('2026-04-01'), day('2026-04-03')])).toHaveLength(2)
    // El mismo feriado, un año y el siguiente.
    expect(periods([day('2025-05-01', { reason: 'Trabajadores' }), day('2026-05-01', { reason: 'Trabajadores' })])).toHaveLength(2)
  })

  it('otro motivo, tipo, notas o ciclo es otro período', () => {
    const base = day('2026-09-21')
    for (const other of [{ reason: 'Paro' }, { type: 'HOLIDAY' as const }, { notes: 'Sólo la mañana' }, { schoolYearId: 'otro' }]) {
      expect(groupNonWorkingDays([base, day('2026-09-22', other)])).toHaveLength(2)
    }
    // Sin notas es lo mismo que notas vacías.
    expect(groupNonWorkingDays([base, day('2026-09-22', { notes: '' })])).toHaveLength(1)
  })

  it('lee el día de una fecha con hora y no cambia la lista que recibe', () => {
    const days = [day('2026-10-12T03:00:00.000Z', { id: 'a', reason: 'Feriado' })]
    expect(groupNonWorkingDays(days)[0]).toMatchObject({ ids: ['a'], from: '2026-10-12', to: '2026-10-12' })
    expect(days[0]!.date).toBe('2026-10-12T03:00:00.000Z')
    expect(groupNonWorkingDays([])).toEqual([])
  })
})

it('cómo se dice un período', () => {
  const weeks = { from: '2026-06-29', to: '2026-07-10' }
  expect(nonWorkingPeriodLabel(weeks)).toBe('29/06/2026 al 10/07/2026')
  expect(nonWorkingDaysLabel(weeks)).toBe('12 días')
  const one = { from: '2026-10-12', to: '2026-10-12' }
  expect(nonWorkingPeriodLabel(one)).toBe('12/10/2026')
  expect(nonWorkingDaysLabel(one)).toBe('1 día')
  expect(nonWorkingTypeLabel('HOLIDAY')).toBe('Feriado')
  expect(nonWorkingTypeLabel('NON_WORKING_DAY')).toBe('No laborable')
})

it('lo que se acaba de guardar queda a la vista aunque caiga fuera del período que se mira', () => {
  const view = { from: '2026-03-01', to: '2026-12-15' }
  expect(widenPeriod(view, { from: '2026-05-01', to: '2026-05-01' })).toEqual(view)
  expect(widenPeriod(view, { from: '2026-12-24', to: '2027-01-02' })).toEqual({ from: '2026-03-01', to: '2027-01-02' })
  expect(widenPeriod(view, { from: '2026-02-16', to: '2026-02-17' })).toEqual({ from: '2026-02-16', to: '2026-12-15' })
})
