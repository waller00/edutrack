import { describe, expect, it } from 'vitest'
import {
  EMPTY_RANGE_FILTERS,
  activeRangeFilterCount,
  buildRangeListQuery,
  rangeDates,
  rangePeriodLabel,
  rangesCountLabel,
  savedRangeMessage,
} from './justification-ranges'

describe('justificativos de estudiantes', () => {
  it('la consulta lleva sólo los filtros puestos', () => {
    expect(buildRangeListQuery(EMPTY_RANGE_FILTERS, 1)).toBe('page=1&pageSize=50')
    expect(
      buildRangeListQuery(
        { q: '  pérez viaje ', startDate: '2026-10-01', endDate: '2026-10-31', courseOfferingId: 'co-1', status: 'revoked' },
        3,
        20,
      ),
    ).toBe('q=p%C3%A9rez+viaje&from=2026-10-01&to=2026-10-31&courseOfferingId=co-1&status=revoked&page=3&pageSize=20')
  })

  it('cuenta los filtros sin el estado, que está a la vista', () => {
    expect(activeRangeFilterCount(EMPTY_RANGE_FILTERS)).toBe(0)
    expect(activeRangeFilterCount({ ...EMPTY_RANGE_FILTERS, q: ' ', status: 'active' })).toBe(0)
    expect(activeRangeFilterCount({ q: 'ana', startDate: '', endDate: '2026-10-31', courseOfferingId: 'co-1', status: '' })).toBe(3)
  })

  it('un día, o del día al día', () => {
    expect(rangePeriodLabel('2026-10-05', '2026-10-05')).toBe('05/10/26')
    expect(rangePeriodLabel('2026-10-05', '2026-10-08')).toBe('05/10/26 al 08/10/26')
  })

  it('un solo día marcado en el calendario es un justificativo de ese día', () => {
    expect(rangeDates({ startDate: '2026-10-05', endDate: '2026-10-08' })).toEqual({ fromYmd: '2026-10-05', toYmd: '2026-10-08' })
    expect(rangeDates({ startDate: '2026-10-05', endDate: '' })).toEqual({ fromYmd: '2026-10-05', toYmd: '2026-10-05' })
    expect(rangeDates({ startDate: '', endDate: '2026-10-08' })).toEqual({ fromYmd: '2026-10-08', toYmd: '2026-10-08' })
    expect(rangeDates({ startDate: '', endDate: '' })).toEqual({ fromYmd: '', toYmd: '' })
  })

  it('dice cuántas faltas justificó, en singular o plural', () => {
    expect(rangesCountLabel(1)).toBe('1 justificativo')
    expect(rangesCountLabel(12)).toBe('12 justificativos')
    expect(savedRangeMessage(1)).toBe('Justificativo cargado. Se justificó 1 falta ya marcada en esos días.')
    expect(savedRangeMessage(3)).toBe('Justificativo cargado. Se justificaron 3 faltas ya marcadas en esos días.')
    expect(savedRangeMessage(0)).toMatch(/al pasar lista/)
  })
})
