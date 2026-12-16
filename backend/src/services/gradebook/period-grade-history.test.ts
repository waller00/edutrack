import { describe, expect, it, vi } from 'vitest'
import { isCorrection, periodGradeRevision, writePeriodGrades } from './period-grade-history.js'

const STORED = { valueHundredths: 800, meetingValueHundredths: 900, conductValueHundredths: null, conceptualJudgement: 'Avanza.' }

describe('periodGradeRevision', () => {
  it('cambiar la R deja lo anterior y lo nuevo', () => {
    expect(periodGradeRevision(STORED, { meetingValueHundredths: 700 })).toEqual({
      judgementChanged: false,
      previousMeetingValueHundredths: 900,
      newMeetingValueHundredths: 700,
    })
  })

  it('borrar una nota también es una corrección', () => {
    expect(periodGradeRevision(STORED, { valueHundredths: null })).toMatchObject({
      previousValueHundredths: 800,
      newValueHundredths: null,
    })
  })

  it('cargar por primera vez queda en el historial (es lo que dice quién lo puso), pero no es corregir', () => {
    const conduct = periodGradeRevision(STORED, { conductValueHundredths: 300 })
    expect(conduct).toEqual({ judgementChanged: false, previousConductValueHundredths: null, newConductValueHundredths: 300 })
    expect(isCorrection(conduct!)).toBe(false)

    const first = periodGradeRevision(null, { valueHundredths: 800, conceptualJudgement: 'Avanza.' })
    expect(first).toMatchObject({ previousValueHundredths: null, newValueHundredths: 800, judgementChanged: true, previousJudgement: null })
    expect(isCorrection(first!)).toBe(false)
  })

  it('una carga junto con una corrección cuenta como corrección', () => {
    const mixed = periodGradeRevision(STORED, { conductValueHundredths: 300, meetingValueHundredths: 1000 })
    expect(isCorrection(mixed!)).toBe(true)
    expect(isCorrection(periodGradeRevision(STORED, { conceptualJudgement: 'Otro.' })!)).toBe(true)
  })

  it('reenviar lo mismo no deja revisión', () => {
    expect(periodGradeRevision(STORED, { valueHundredths: 800, conceptualJudgement: ' Avanza. ' })).toBeNull()
  })

  it('el informe guarda los dos textos', () => {
    expect(periodGradeRevision(STORED, { conceptualJudgement: 'Avanza con autonomía.' })).toEqual({
      judgementChanged: true,
      previousJudgement: 'Avanza.',
      newJudgement: 'Avanza con autonomía.',
    })
  })
})

describe('writePeriodGrades', () => {
  const student = { studentId: 's1', lastName: 'Benítez', firstName: 'Ana', documentId: null }

  function tx(existing: unknown[]) {
    return {
      periodGrade: { findMany: vi.fn().mockResolvedValue(existing), upsert: vi.fn().mockResolvedValue({}) },
      periodGradeRevision: { create: vi.fn().mockResolvedValue({}) },
    }
  }

  it('guarda parcial y registra la corrección con su origen', async () => {
    const db = tx([{ studentId: 's1', ...STORED }])
    const revisions = await writePeriodGrades(db as never, {
      gradeBookPeriodId: 'gbp-1',
      rows: [{ student, entry: { meetingValueHundredths: 1000 } }],
      actorUserId: 'u-1',
      origin: 'TEACHER',
    })

    expect(revisions).toBe(1)
    expect(db.periodGrade.upsert.mock.calls[0][0].update).toEqual({ meetingValueHundredths: 1000, updatedByUserId: 'u-1' })
    expect(db.periodGradeRevision.create.mock.calls[0][0].data).toMatchObject({
      gradeBookPeriodId: 'gbp-1',
      studentId: 's1',
      origin: 'TEACHER',
      previousMeetingValueHundredths: 900,
      newMeetingValueHundredths: 1000,
    })
  })

  it('la primera carga crea la fila con el snapshot y deja quién la cargó, sin contarla como corrección', async () => {
    const db = tx([])
    const corrections = await writePeriodGrades(db as never, {
      gradeBookPeriodId: 'gbp-1',
      rows: [{ student, entry: { valueHundredths: 700 } }],
      actorUserId: 'u-1',
      origin: 'TEACHER',
    })
    expect(db.periodGrade.upsert.mock.calls[0][0].create).toMatchObject({ studentLastName: 'Benítez', valueHundredths: 700 })
    expect(db.periodGradeRevision.create.mock.calls[0][0].data).toMatchObject({
      studentId: 's1',
      changedByUserId: 'u-1',
      previousValueHundredths: null,
      newValueHundredths: 700,
    })
    expect(corrections).toBe(0)
  })

  it('reenviar lo mismo no deja revisión', async () => {
    const db = tx([{ studentId: 's1', ...STORED }])
    await writePeriodGrades(db as never, {
      gradeBookPeriodId: 'gbp-1',
      rows: [{ student, entry: { valueHundredths: 800 } }],
      actorUserId: 'u-1',
      origin: 'TEACHER',
    })
    expect(db.periodGradeRevision.create).not.toHaveBeenCalled()
  })
})
