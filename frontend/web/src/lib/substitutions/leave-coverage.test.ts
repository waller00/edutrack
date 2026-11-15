import { describe, expect, it } from 'vitest'
import { buildAssignments, dayChipLabel, defaultChoices, selectedCount, seriesLabel, seriesSchedule, uncoveredCount, type LeaveCoverage } from './leave-coverage'

const COVERAGE: LeaveCoverage = {
  leave: { id: 'l1', userId: 'mariana', userName: 'Mariana Machado', from: '2026-11-16', to: '2026-11-27', status: 'ACTIVE', reason: 'Licencia médica' },
  series: [
    {
      eventId: 'bio',
      title: 'Biología - 7.º EBI',
      courseName: '7 EBI',
      subjectName: 'Biología',
      daysOfWeek: [4, 2],
      startTime: '2026-03-02T12:10:00.000Z',
      endTime: '2026-03-02T12:55:00.000Z',
      occurrences: [
        { ymd: '2026-11-17', past: true, substitution: null },
        { ymd: '2026-11-19', past: false, substitution: { id: 's1', substituteUserId: 'x', substituteName: 'Silvana', fromThisLeave: true } },
        { ymd: '2026-11-24', past: false, substitution: null },
      ],
    },
    { eventId: 'reu', title: 'Reunión', courseName: null, subjectName: null, daysOfWeek: [1], startTime: null, endTime: null, occurrences: [{ ymd: '2026-11-23', past: false, substitution: null }] },
  ],
}

describe('leave-coverage', () => {
  it('nombra la clase y su horario', () => {
    expect(seriesLabel(COVERAGE.series[0]!)).toBe('Biología · 7 EBI')
    expect(seriesLabel(COVERAGE.series[1]!)).toBe('Reunión')
    expect(seriesSchedule(COVERAGE.series[0]!)).toBe('Mar y Jue · 09:10–09:55')
    expect(seriesSchedule({ daysOfWeek: [1, 3, 5], startTime: null, endTime: null })).toBe('Lun, Mié y Vie')
    expect(dayChipLabel('2026-11-17')).toBe('Mar 17/11')
  })

  it('por defecto marca los días sin cubrir que todavía no pasaron', () => {
    expect(defaultChoices(COVERAGE)).toEqual({ bio: { substituteUserId: '', dates: ['2026-11-24'] }, reu: { substituteUserId: '', dates: ['2026-11-23'] } })
    expect(uncoveredCount(COVERAGE)).toBe(3)
  })

  it('manda sólo las clases con suplente y días elegidos', () => {
    const choices = { bio: { substituteUserId: 'silvana', dates: ['2026-11-24', '2026-11-17'] }, reu: { substituteUserId: '', dates: ['2026-11-23'] }, otra: { substituteUserId: 'h', dates: [] } }
    expect(buildAssignments(choices)).toEqual([{ eventId: 'bio', substituteUserId: 'silvana', dates: ['2026-11-17', '2026-11-24'] }])
    expect(selectedCount(choices)).toBe(2)
  })
})
