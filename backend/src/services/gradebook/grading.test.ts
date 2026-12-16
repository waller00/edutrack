import { beforeEach, describe, expect, it, vi } from 'vitest'

const { moodleEnabledMock, enqueueGradePushMock } = vi.hoisted(() => ({
  moodleEnabledMock: vi.fn(() => false),
  enqueueGradePushMock: vi.fn(),
}))
vi.mock('../../integrations/moodle/client.js', () => ({ isMoodleIntegrationEnabled: moodleEnabledMock }))
vi.mock('../../integrations/moodle/outbox.js', () => ({ enqueueGradePush: enqueueGradePushMock }))

import { CLEARED_NOT_PUSHED } from './moodle-push.js'
import {
  assertStudentsInRoster,
  assertValueWithinScale,
  GradingError,
  hasChanges,
  saveGrades,
} from './grading.js'

const NUMERIC = {
  id: 'sc-1',
  kind: 'NUMERIC' as const,
  minValueHundredths: 100,
  maxValueHundredths: 1000,
  levels: [
    { id: 'l-bajo', minValueHundredths: 100, maxValueHundredths: 599 },
    { id: 'l-alto', minValueHundredths: 600, maxValueHundredths: 1000 },
  ],
}

const ORDINAL = {
  id: 'sc-2',
  kind: 'ORDINAL' as const,
  minValueHundredths: 100,
  maxValueHundredths: 300,
  levels: [
    { id: 'rojo', minValueHundredths: 100, maxValueHundredths: 100 },
    { id: 'amarillo', minValueHundredths: 200, maxValueHundredths: 200 },
    { id: 'verde', minValueHundredths: 300, maxValueHundredths: 300 },
  ],
}

const ROSTER = [
  { studentId: 's1', studentEnrollmentId: 'e1', firstName: 'Ana', lastName: 'Benítez', documentId: '1-2' },
  { studentId: 's2', studentEnrollmentId: 'e2', firstName: 'Beto', lastName: 'Cardozo', documentId: null },
]

function code(fn: () => void): string {
  try {
    fn()
    return 'NO_LANZO'
  } catch (error) {
    return (error as GradingError).code
  }
}

describe('assertValueWithinScale', () => {
  it('acepta un valor dentro del rango', () => {
    expect(() => assertValueWithinScale(750, NUMERIC)).not.toThrow()
  })

  it('rechaza por debajo y por encima del rango', () => {
    expect(code(() => assertValueWithinScale(50, NUMERIC))).toBe('VALUE_OUT_OF_SCALE')
    expect(code(() => assertValueWithinScale(1100, NUMERIC))).toBe('VALUE_OUT_OF_SCALE')
  })

  it('en una escala ordinal sólo admite los valores de sus niveles', () => {
    expect(() => assertValueWithinScale(200, ORDINAL)).not.toThrow()
    expect(code(() => assertValueWithinScale(250, ORDINAL))).toBe('VALUE_NOT_A_LEVEL')
  })
})

describe('assertStudentsInRoster', () => {
  it('acepta a los del grupo', () => {
    expect(() => assertStudentsInRoster([{ studentId: 's1' }], ROSTER)).not.toThrow()
  })

  it('rechaza a un ajeno y dice cuál', () => {
    try {
      assertStudentsInRoster([{ studentId: 's1' }, { studentId: 'intruso' }], ROSTER)
      throw new Error('debió lanzar')
    } catch (error) {
      expect((error as GradingError).code).toBe('STUDENT_NOT_IN_ROSTER')
      expect((error as GradingError).details).toEqual({ studentIds: ['intruso'] })
    }
  })
})

describe('hasChanges', () => {
  const existing = { id: 'g1', valueHundredths: 700, scaleLevelId: 'l-alto', isAbsent: false }

  it('sin cambios devuelve false', () => {
    expect(hasChanges(existing, { valueHundredths: 700, scaleLevelId: 'l-alto', isAbsent: false })).toBe(false)
  })

  it('detecta cambio de valor, de ausencia y borrado', () => {
    expect(hasChanges(existing, { valueHundredths: 800, scaleLevelId: 'l-alto', isAbsent: false })).toBe(true)
    expect(hasChanges(existing, { valueHundredths: 700, scaleLevelId: 'l-alto', isAbsent: true })).toBe(true)
    expect(hasChanges(existing, { valueHundredths: null, scaleLevelId: null, isAbsent: false })).toBe(true)
  })
})

describe('saveGrades', () => {
  const { txMock, prismaMock } = vi.hoisted(() => {
    const txMock = {
      assessment: { findUnique: vi.fn() },
      assessmentGrade: { findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
      gradeRevision: { create: vi.fn() },
    }
    return {
      txMock,
      prismaMock: { $transaction: vi.fn(async (fn: any) => fn(txMock)) },
    }
  })

  const base = {
    assessmentId: 'a-1',
    roster: ROSTER,
    scale: NUMERIC,
    actorUserId: 'teacher-1',
    origin: 'TEACHER' as const,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(txMock))
    txMock.assessmentGrade.findMany.mockResolvedValue([])
    txMock.assessmentGrade.create.mockResolvedValue({ id: 'g-new' })
    moodleEnabledMock.mockReturnValue(false)
  })

  describe('una evaluación importada de Moodle', () => {
    const imported = { source: 'MOODLE_IMPORT', moodleGradeItemId: 2254 }
    const stored = { id: 'g1', studentId: 's1', valueHundredths: 700, scaleLevelId: 'l-alto', isAbsent: false, importedValueHundredths: 700 }

    beforeEach(() => {
      moodleEnabledMock.mockReturnValue(true)
      txMock.assessment.findUnique.mockResolvedValue(imported)
      txMock.assessmentGrade.findMany.mockResolvedValue([stored])
    })

    it('corregir una nota la deja pendiente y la encola para Moodle, después de guardar', async () => {
      await saveGrades({ ...base, entries: [{ studentId: 's1', valueHundredths: 900 }] }, prismaMock as any)

      expect(txMock.assessmentGrade.updateMany).toHaveBeenCalledWith({
        where: { assessmentId: 'a-1', studentId: { in: ['s1'] } },
        data: { moodlePushStatus: 'PENDING', moodlePushMessage: null },
      })
      expect(enqueueGradePushMock).toHaveBeenCalledWith('a-1', 's1')
    })

    it('una nota nueva en la evaluación importada también se pasa', async () => {
      txMock.assessmentGrade.findMany.mockResolvedValue([])

      await saveGrades({ ...base, entries: [{ studentId: 's2', valueHundredths: 800 }] }, prismaMock as any)

      expect(enqueueGradePushMock).toHaveBeenCalledWith('a-1', 's2')
    })

    it('"No rindió" no se pasa: queda dicho junto a la nota', async () => {
      await saveGrades({ ...base, entries: [{ studentId: 's1', valueHundredths: null, isAbsent: true }] }, prismaMock as any)

      expect(txMock.assessmentGrade.updateMany).toHaveBeenCalledWith({
        where: { assessmentId: 'a-1', studentId: { in: ['s1'] } },
        data: { moodlePushStatus: 'SKIPPED', moodlePushMessage: CLEARED_NOT_PUSHED },
      })
      expect(enqueueGradePushMock).not.toHaveBeenCalled()
    })

    it('lo que escribe la importación no se devuelve a Moodle', async () => {
      await saveGrades(
        { ...base, origin: 'MOODLE_IMPORT', entries: [{ studentId: 's1', valueHundredths: 900, importedValueHundredths: 900 }] },
        prismaMock as any,
      )

      expect(txMock.assessment.findUnique).not.toHaveBeenCalled()
      expect(enqueueGradePushMock).not.toHaveBeenCalled()
    })

    it('la corrección de administración también se pasa', async () => {
      await saveGrades(
        { ...base, origin: 'ADMIN_CORRECTION', reason: 'Error de carga', entries: [{ studentId: 's1', valueHundredths: 900 }] },
        prismaMock as any,
      )

      expect(enqueueGradePushMock).toHaveBeenCalledWith('a-1', 's1')
    })

    it('cambiar sólo el comentario no se pasa a Moodle', async () => {
      await saveGrades({ ...base, entries: [{ studentId: 's1', valueHundredths: 700, comment: 'Revisar' }] }, prismaMock as any)

      expect(txMock.assessmentGrade.update.mock.calls[0][0].data).toEqual({ comment: 'Revisar' })
      expect(txMock.assessmentGrade.updateMany).not.toHaveBeenCalled()
      expect(enqueueGradePushMock).not.toHaveBeenCalled()
    })

    it('sin cambios no se encola nada', async () => {
      await saveGrades({ ...base, entries: [{ studentId: 's1', valueHundredths: 700 }] }, prismaMock as any)

      expect(txMock.assessment.findUnique).not.toHaveBeenCalled()
      expect(enqueueGradePushMock).not.toHaveBeenCalled()
    })

    it('una evaluación cargada en EduTrack no se pasa a ningún lado', async () => {
      txMock.assessment.findUnique.mockResolvedValue({ source: 'MANUAL', moodleGradeItemId: null })

      await saveGrades({ ...base, entries: [{ studentId: 's1', valueHundredths: 900 }] }, prismaMock as any)

      expect(txMock.assessmentGrade.updateMany).not.toHaveBeenCalled()
      expect(enqueueGradePushMock).not.toHaveBeenCalled()
    })

    it('con la integración apagada no marca nada', async () => {
      moodleEnabledMock.mockReturnValue(false)

      await saveGrades({ ...base, entries: [{ studentId: 's1', valueHundredths: 900 }] }, prismaMock as any)

      expect(txMock.assessmentGrade.updateMany).not.toHaveBeenCalled()
      expect(enqueueGradePushMock).not.toHaveBeenCalled()
    })
  })

  it('la primera carga deja su revisión (quién puso la nota), sin contarla como corrección', async () => {
    const res = await saveGrades(
      { ...base, entries: [{ studentId: 's1', valueHundredths: 700, comment: 'Buen trabajo' }] },
      prismaMock as any,
    )

    expect(res).toMatchObject({ created: 1, updated: 0, revisions: 0 })
    expect(txMock.gradeRevision.create).toHaveBeenCalledTimes(1)
    expect(txMock.gradeRevision.create.mock.calls[0][0].data).toMatchObject({
      assessmentGradeId: 'g-new',
      assessmentId: 'a-1',
      studentId: 's1',
      initialEntry: true,
      previousValueHundredths: null,
      previousIsAbsent: null,
      newValueHundredths: 700,
      newIsAbsent: false,
      commentChanged: true,
      previousComment: null,
      newComment: 'Buen trabajo',
      origin: 'TEACHER',
      changedByUserId: 'teacher-1',
    })
  })

  describe('el comentario', () => {
    const stored = {
      id: 'g1',
      studentId: 's1',
      valueHundredths: 700,
      scaleLevelId: 'l-alto',
      isAbsent: false,
      comment: 'Entregó tarde',
      importedValueHundredths: null,
    }

    beforeEach(() => {
      txMock.assessmentGrade.findMany.mockResolvedValue([stored])
    })

    it('cambiar sólo el comentario lo guarda y deja revisión, sin tocar quién calificó', async () => {
      const res = await saveGrades(
        { ...base, entries: [{ studentId: 's1', valueHundredths: 700, comment: 'Entregó a tiempo' }] },
        prismaMock as any,
      )

      expect(res).toMatchObject({ updated: 1, unchanged: 0, revisions: 1 })
      expect(txMock.assessmentGrade.update.mock.calls[0][0].data).toEqual({ comment: 'Entregó a tiempo' })
      expect(txMock.gradeRevision.create.mock.calls[0][0].data).toMatchObject({
        initialEntry: false,
        previousValueHundredths: 700,
        newValueHundredths: 700,
        commentChanged: true,
        previousComment: 'Entregó tarde',
        newComment: 'Entregó a tiempo',
      })
    })

    it('un comentario vacío lo borra', async () => {
      await saveGrades({ ...base, entries: [{ studentId: 's1', valueHundredths: 700, comment: '  ' }] }, prismaMock as any)

      expect(txMock.assessmentGrade.update.mock.calls[0][0].data).toEqual({ comment: null })
      expect(txMock.gradeRevision.create.mock.calls[0][0].data).toMatchObject({ previousComment: 'Entregó tarde', newComment: null })
    })

    it('sin comentario (o con null, como la planilla del grupo) no se toca: cambiar la nota lo conserva', async () => {
      await saveGrades({ ...base, entries: [{ studentId: 's1', valueHundredths: 900, comment: null }] }, prismaMock as any)

      expect(txMock.assessmentGrade.update.mock.calls[0][0].data).not.toHaveProperty('comment')
      expect(txMock.gradeRevision.create.mock.calls[0][0].data).toMatchObject({ commentChanged: false, newValueHundredths: 900 })
    })

    it('el mismo comentario no deja revisión', async () => {
      const res = await saveGrades(
        { ...base, entries: [{ studentId: 's1', valueHundredths: 700, comment: 'Entregó tarde' }] },
        prismaMock as any,
      )

      expect(res).toMatchObject({ unchanged: 1, revisions: 0 })
      expect(txMock.assessmentGrade.update).not.toHaveBeenCalled()
      expect(txMock.gradeRevision.create).not.toHaveBeenCalled()
    })
  })

  it('guarda el snapshot de identidad del estudiante', async () => {
    await saveGrades({ ...base, entries: [{ studentId: 's1', valueHundredths: 700 }] }, prismaMock as any)

    expect(txMock.assessmentGrade.create.mock.calls[0][0].data).toMatchObject({
      studentLastName: 'Benítez',
      studentFirstName: 'Ana',
      studentDocumentId: '1-2',
      studentEnrollmentId: 'e1',
    })
  })

  it('deriva el tramo del valor en una escala numérica, sin confiar en el cliente', async () => {
    await saveGrades({ ...base, entries: [{ studentId: 's1', valueHundredths: 700 }] }, prismaMock as any)
    expect(txMock.assessmentGrade.create.mock.calls[0][0].data.scaleLevelId).toBe('l-alto')
  })

  it('modificar una nota deja la revisión con el valor anterior y el nuevo', async () => {
    txMock.assessmentGrade.findMany.mockResolvedValue([
      { id: 'g1', studentId: 's1', valueHundredths: 500, scaleLevelId: 'l-bajo', isAbsent: false },
    ])

    const res = await saveGrades(
      { ...base, entries: [{ studentId: 's1', valueHundredths: 900 }], reason: 'error de carga' },
      prismaMock as any,
    )

    expect(res).toMatchObject({ created: 0, updated: 1, revisions: 1 })
    expect(txMock.gradeRevision.create.mock.calls[0][0].data).toMatchObject({
      assessmentGradeId: 'g1',
      previousValueHundredths: 500,
      newValueHundredths: 900,
      previousScaleLevelId: 'l-bajo',
      newScaleLevelId: 'l-alto',
      reason: 'error de carga',
      origin: 'TEACHER',
      changedByUserId: 'teacher-1',
    })
  })

  it('reenviar el mismo valor no escribe ni audita', async () => {
    txMock.assessmentGrade.findMany.mockResolvedValue([
      { id: 'g1', studentId: 's1', valueHundredths: 700, scaleLevelId: 'l-alto', isAbsent: false },
    ])

    const res = await saveGrades({ ...base, entries: [{ studentId: 's1', valueHundredths: 700 }] }, prismaMock as any)

    expect(res).toMatchObject({ unchanged: 1, updated: 0, revisions: 0 })
    expect(txMock.assessmentGrade.update).not.toHaveBeenCalled()
  })

  it('guarda el valor que trajo Moodle sólo cuando viene: el docente no lo escribe', async () => {
    await saveGrades(
      { ...base, origin: 'MOODLE_IMPORT', entries: [{ studentId: 's1', valueHundredths: 700, importedValueHundredths: 700 }] },
      prismaMock as any,
    )
    expect(txMock.assessmentGrade.create.mock.calls[0][0].data.importedValueHundredths).toBe(700)

    vi.clearAllMocks()
    prismaMock.$transaction.mockImplementation(async (fn: any) => fn(txMock))
    txMock.assessmentGrade.findMany.mockResolvedValue([])
    await saveGrades({ ...base, entries: [{ studentId: 's1', valueHundredths: 700 }] }, prismaMock as any)
    expect(txMock.assessmentGrade.create.mock.calls[0][0].data).not.toHaveProperty('importedValueHundredths')
  })

  it('con la misma nota, sólo pone al día el valor importado y no deja revisión', async () => {
    txMock.assessmentGrade.findMany.mockResolvedValue([
      { id: 'g1', studentId: 's1', valueHundredths: 700, scaleLevelId: 'l-alto', isAbsent: false, importedValueHundredths: null },
    ])

    const res = await saveGrades(
      { ...base, origin: 'MOODLE_IMPORT', entries: [{ studentId: 's1', valueHundredths: 700, importedValueHundredths: 700 }] },
      prismaMock as any,
    )

    expect(res).toMatchObject({ unchanged: 1, updated: 0, revisions: 0 })
    expect(txMock.assessmentGrade.update).toHaveBeenCalledWith({ where: { id: 'g1' }, data: { importedValueHundredths: 700 } })
    expect(txMock.gradeRevision.create).not.toHaveBeenCalled()
  })

  it('borrar una nota también deja revisión', async () => {
    txMock.assessmentGrade.findMany.mockResolvedValue([
      { id: 'g1', studentId: 's1', valueHundredths: 700, scaleLevelId: 'l-alto', isAbsent: false },
    ])

    await saveGrades({ ...base, entries: [{ studentId: 's1', valueHundredths: null }] }, prismaMock as any)

    expect(txMock.gradeRevision.create.mock.calls[0][0].data).toMatchObject({
      previousValueHundredths: 700,
      newValueHundredths: null,
    })
  })

  it('rechaza el lote entero si hay un estudiante ajeno, sin escribir nada', async () => {
    await expect(
      saveGrades({ ...base, entries: [{ studentId: 's1', valueHundredths: 700 }, { studentId: 'x' }] }, prismaMock as any),
    ).rejects.toMatchObject({ code: 'STUDENT_NOT_IN_ROSTER' })
    expect(prismaMock.$transaction).not.toHaveBeenCalled()
  })

  it('rechaza ausente con calificación: son estados excluyentes', async () => {
    await expect(
      saveGrades({ ...base, entries: [{ studentId: 's1', valueHundredths: 700, isAbsent: true }] }, prismaMock as any),
    ).rejects.toMatchObject({ code: 'ABSENT_WITH_VALUE' })
  })

  it('todo el lote va en una transacción', async () => {
    await saveGrades(
      { ...base, entries: [{ studentId: 's1', valueHundredths: 700 }, { studentId: 's2', valueHundredths: 800 }] },
      prismaMock as any,
    )
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1)
    expect(txMock.assessmentGrade.create).toHaveBeenCalledTimes(2)
  })

  it('marca el origen ADMIN_CORRECTION cuando escribe administración', async () => {
    txMock.assessmentGrade.findMany.mockResolvedValue([
      { id: 'g1', studentId: 's1', valueHundredths: 500, scaleLevelId: 'l-bajo', isAbsent: false },
    ])
    await saveGrades(
      { ...base, entries: [{ studentId: 's1', valueHundredths: 900 }], origin: 'ADMIN_CORRECTION', reason: 'reclamo' },
      prismaMock as any,
    )
    expect(txMock.gradeRevision.create.mock.calls[0][0].data.origin).toBe('ADMIN_CORRECTION')
  })
})
