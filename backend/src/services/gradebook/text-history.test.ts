import { describe, expect, it, vi } from 'vitest'
import { recordTextRevisions, textChanges } from './text-history.js'

describe('textChanges', () => {
  it('sólo los campos que cambiaron, sin contar espacios de más', () => {
    expect(
      textChanges(
        { PLANNING_FORMATIVE: 'Unidad 1', PLANNING_REPLANNING: 'Más tiempo', PLANNING_ATTACHMENTS: null },
        { PLANNING_FORMATIVE: ' Unidad 1 ', PLANNING_REPLANNING: 'Menos tiempo', PLANNING_ATTACHMENTS: '' },
      ),
    ).toEqual([{ field: 'PLANNING_REPLANNING', previousText: 'Más tiempo', newText: 'Menos tiempo' }])
  })

  it('escribir por primera vez queda, con el anterior vacío', () => {
    expect(textChanges({}, { GROUP_REPORT: 'Buen grupo.' })).toEqual([
      { field: 'GROUP_REPORT', previousText: null, newText: 'Buen grupo.' },
    ])
  })
})

describe('recordTextRevisions', () => {
  it('una fila por campo, con el período del informe', async () => {
    const tx = { gradeBookTextRevision: { createMany: vi.fn().mockResolvedValue({ count: 1 }) } }
    const fields = await recordTextRevisions(tx as never, {
      gradeBookId: 'gb-1',
      gradeBookPeriodId: 'gbp-1',
      before: { GROUP_REPORT: 'Buen grupo.' },
      after: { GROUP_REPORT: null },
      origin: 'ADMIN_CORRECTION',
      actorUserId: 'd-1',
    })

    expect(fields).toEqual(['GROUP_REPORT'])
    expect(tx.gradeBookTextRevision.createMany.mock.calls[0][0].data).toEqual([
      {
        gradeBookId: 'gb-1',
        gradeBookPeriodId: 'gbp-1',
        field: 'GROUP_REPORT',
        previousText: 'Buen grupo.',
        newText: null,
        origin: 'ADMIN_CORRECTION',
        changedByUserId: 'd-1',
      },
    ])
  })

  it('sin cambios no escribe nada', async () => {
    const tx = { gradeBookTextRevision: { createMany: vi.fn() } }
    expect(
      await recordTextRevisions(tx as never, {
        gradeBookId: 'gb-1',
        before: { PLANNING_FORMATIVE: 'A' },
        after: { PLANNING_FORMATIVE: 'A' },
        origin: 'TEACHER',
        actorUserId: 'u-1',
      }),
    ).toEqual([])
    expect(tx.gradeBookTextRevision.createMany).not.toHaveBeenCalled()
  })
})
