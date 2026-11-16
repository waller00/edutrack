import { describe, expect, it } from 'vitest'
import {
  buildAssignments,
  datesInRange,
  dayChipLabel,
  defaultChoices,
  defaultRange,
  rangePresets,
  selectedCount,
  seriesLabel,
  seriesSchedule,
  substitutionPresets,
  uncoveredCount,
  type Coverage,
} from './leave-coverage'

const COVERAGE: Coverage = {
  period: { leaveId: 'l1', scope: 'teacher', userId: 'mariana', label: 'Mariana Machado', from: '2026-11-16', to: '2026-11-27', reason: 'Licencia médica', active: true },
  series: [
    {
      eventId: 'bio',
      title: 'Biología - 7.º EBI',
      titularId: 'mariana',
      titularName: 'Mariana Machado',
      courseName: '7 EBI',
      subjectName: 'Biología',
      daysOfWeek: [4, 2],
      startTime: '2026-03-02T12:10:00.000Z',
      endTime: '2026-03-02T12:55:00.000Z',
      occurrences: [
        { ymd: '2026-11-17', past: true, substitution: null },
        { ymd: '2026-11-19', past: false, substitution: { id: 's1', substituteUserId: 'x', substituteName: 'Silvana', fromThisLeave: true } },
        { ymd: '2026-11-24', past: false, substitution: null },
        { ymd: '2026-11-26', past: false, substitution: null },
      ],
    },
    { eventId: 'reu', title: 'Reunión', titularId: 'mariana', titularName: 'Mariana Machado', courseName: null, subjectName: null, daysOfWeek: [1], startTime: null, endTime: null, occurrences: [{ ymd: '2026-11-23', past: false, substitution: null }] },
  ],
}

const RANGE = { startDate: '', endDate: '' }

describe('leave-coverage', () => {
  it('nombra la clase y su horario', () => {
    expect(seriesLabel(COVERAGE.series[0]!)).toBe('Biología · 7 EBI')
    expect(seriesLabel(COVERAGE.series[1]!)).toBe('Reunión')
    expect(seriesSchedule(COVERAGE.series[0]!)).toBe('Mar y Jue · 09:10–09:55')
    expect(seriesSchedule({ daysOfWeek: [1, 3, 5], startTime: null, endTime: null })).toBe('Lun, Mié y Vie')
    expect(dayChipLabel('2026-11-17')).toBe('Mar 17/11')
  })

  it('el período del calendario elige los días de la clase que faltan cubrir', () => {
    expect(datesInRange(COVERAGE.series[0]!, { startDate: '2026-11-17', endDate: '2026-11-24' })).toEqual(['2026-11-17', '2026-11-24'])
    expect(datesInRange(COVERAGE.series[0]!, RANGE)).toEqual(['2026-11-17', '2026-11-24', '2026-11-26'])
  })

  it('por defecto, lo que queda de la licencia; si no está en curso, toda', () => {
    expect(defaultRange(COVERAGE, '2026-11-20')).toEqual({ startDate: '2026-11-20', endDate: '2026-11-27' })
    expect(defaultRange(COVERAGE, '2026-11-10')).toEqual({ startDate: '2026-11-16', endDate: '2026-11-27' })
    expect(defaultRange(COVERAGE, '2026-12-01')).toEqual({ startDate: '2026-11-16', endDate: '2026-11-27' })
    expect(defaultChoices(COVERAGE, '2026-11-20')).toEqual({
      bio: { substituteUserId: '', range: { startDate: '2026-11-20', endDate: '2026-11-27' }, dates: ['2026-11-24', '2026-11-26'] },
      reu: { substituteUserId: '', range: { startDate: '2026-11-20', endDate: '2026-11-27' }, dates: ['2026-11-23'] },
    })
    expect(uncoveredCount(COVERAGE)).toBe(4)
  })

  it('atajos: toda la licencia y, si está en curso, desde hoy', () => {
    expect(rangePresets(COVERAGE, '2026-11-20').map((p) => p.label)).toEqual(['Toda la licencia', 'Desde hoy'])
    expect(rangePresets(COVERAGE, '2026-12-01')).toEqual([{ label: 'Toda la licencia', startDate: '2026-11-16', endDate: '2026-11-27' }])
  })

  it('manda sólo las clases con suplente y días elegidos', () => {
    const choices = {
      bio: { substituteUserId: 'silvana', range: RANGE, dates: ['2026-11-24', '2026-11-17'] },
      reu: { substituteUserId: '', range: RANGE, dates: ['2026-11-23'] },
      otra: { substituteUserId: 'h', range: RANGE, dates: [] },
    }
    expect(buildAssignments(choices)).toEqual([{ eventId: 'bio', substituteUserId: 'silvana', dates: ['2026-11-17', '2026-11-24'] }])
    expect(selectedCount(choices)).toBe(2)
  })

  it('atajos del fin de una suplencia, contados desde su primer día', () => {
    expect(substitutionPresets('2026-11-16', '2026-12-15')).toEqual([
      { label: 'Una semana', startDate: '2026-11-16', endDate: '2026-11-22' },
      { label: 'Dos semanas', startDate: '2026-11-16', endDate: '2026-11-29' },
      { label: 'Hasta fin de mes', startDate: '2026-11-16', endDate: '2026-11-30' },
      { label: 'Hasta fin del ciclo', startDate: '2026-11-16', endDate: '2026-12-15' },
    ])
    // Sin cierre del ciclo (o ya pasado) no hay "hasta fin del ciclo"; febrero tiene 28 días.
    expect(substitutionPresets('2027-02-10', null).map((p) => p.endDate)).toEqual(['2027-02-16', '2027-02-23', '2027-02-28'])
    expect(substitutionPresets('2027-02-10', '2026-12-15').map((p) => p.label)).not.toContain('Hasta fin del ciclo')
    expect(substitutionPresets('')).toEqual([])
  })
})
