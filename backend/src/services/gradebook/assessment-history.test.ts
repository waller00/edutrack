import { describe, expect, it, vi } from 'vitest'
import { assessmentChanges, recordAssessmentRevision, type AssessmentSnapshot } from './assessment-history.js'

const BEFORE: AssessmentSnapshot = {
  periodId: 'p-1',
  date: new Date('2026-05-04T12:00:00.000Z'),
  title: 'Escrito 1',
  gradingScaleId: 's-10',
  activityTypeId: 't-escrito',
  description: null,
  notes: null,
}

function tx() {
  return {
    academicPeriod: { findMany: vi.fn().mockResolvedValue([{ id: 'p-1', name: '1.er tramo' }, { id: 'p-2', name: '2.º tramo' }]) },
    gradingScale: { findMany: vi.fn().mockResolvedValue([{ id: 's-10', name: '1 a 10' }, { id: 's-12', name: '1 a 12' }]) },
    activityType: { findMany: vi.fn().mockResolvedValue([]) },
    assessmentRevision: { create: vi.fn().mockResolvedValue({}) },
  }
}

describe('assessmentChanges', () => {
  it('sólo lo que cambió, con la fecha como día civil', () => {
    expect(
      assessmentChanges(BEFORE, { ...BEFORE, periodId: 'p-2', date: new Date('2026-05-11T12:00:00.000Z') }),
    ).toEqual({
      periodId: { from: 'p-1', to: 'p-2' },
      date: { from: '2026-05-04', to: '2026-05-11' },
    })
  })

  it('sin cambios, vacío', () => {
    expect(assessmentChanges(BEFORE, { ...BEFORE })).toEqual({})
  })

  it('compara sólo los campos que traen las dos versiones', () => {
    expect(assessmentChanges({ activityTypeId: null }, { activityTypeId: 't-oral', title: 'Otro' })).toEqual({
      activityTypeId: { from: null, to: 't-oral' },
    })
  })
})

describe('recordAssessmentRevision', () => {
  it('guarda el antes y el después con el nombre del tramo y la escala de ese momento', async () => {
    const db = tx()
    const fields = await recordAssessmentRevision(db as never, {
      assessmentId: 'a-1',
      before: BEFORE,
      after: { ...BEFORE, periodId: 'p-2', gradingScaleId: 's-12' },
      origin: 'TEACHER',
      actorUserId: 'u-1',
    })

    expect(fields).toEqual(['periodId', 'gradingScaleId'])
    expect(db.assessmentRevision.create.mock.calls[0][0].data).toEqual({
      assessmentId: 'a-1',
      changes: {
        periodId: { from: 'p-1', to: 'p-2', fromLabel: '1.er tramo', toLabel: '2.º tramo' },
        gradingScaleId: { from: 's-10', to: 's-12', fromLabel: '1 a 10', toLabel: '1 a 12' },
      },
      origin: 'TEACHER',
      changedByUserId: 'u-1',
    })
    // Sólo consulta los nombres de lo que cambió.
    expect(db.activityType.findMany).not.toHaveBeenCalled()
  })

  it('si no cambió nada no deja fila', async () => {
    const db = tx()
    expect(
      await recordAssessmentRevision(db as never, { assessmentId: 'a-1', before: BEFORE, after: BEFORE, origin: 'TEACHER', actorUserId: 'u-1' }),
    ).toEqual([])
    expect(db.assessmentRevision.create).not.toHaveBeenCalled()
  })
})
