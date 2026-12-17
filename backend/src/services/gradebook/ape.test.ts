import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    academicPeriod: { findMany: vi.fn() },
    gradeBook: { findUnique: vi.fn() },
    gradeBookPeriod: { findMany: vi.fn() },
    gradingScale: { findFirst: vi.fn() },
    studentEnrollment: { findMany: vi.fn() },
    studentPendingSubject: { findMany: vi.fn() },
  },
}))
vi.mock('../../db/prisma.js', () => ({ prisma: prismaMock }))

import { apeGroup, apeOrWholeGroup, isApePeriod, loadApeGroup, loadApeGroups, loadClassApe } from './ape.js'

const meeting = { isMeeting: true, requiresGeneralGrade: true, requiresConceptualJudgement: true }
const apeRules = { isMeeting: true, requiresGeneralGrade: false, requiresConceptualJudgement: false }
const tramo = { isMeeting: false, requiresGeneralGrade: false, requiresConceptualJudgement: false }

const E3 = { id: 'e3', code: 'ENTREGA_3', name: '3.ª Entrega', kind: 'ENTREGA', sortOrder: 80, ...meeting }
const OCT = { id: 'oct', code: 'OCTUBRE_NOVIEMBRE', name: 'Octubre – Noviembre', kind: 'TRAMO', sortOrder: 90, ...tramo }
const E4 = { id: 'e4', code: 'ENTREGA_4', name: '4.ª Entrega', kind: 'ENTREGA', sortOrder: 100, ...meeting }
const DIC = { id: 'dic', code: 'APE_DICIEMBRE', name: 'APE diciembre', kind: 'TRAMO', sortOrder: 110, ...apeRules }
const FEB = { id: 'feb', code: 'APE_FEBRERO', name: 'APE febrero', kind: 'TRAMO', sortOrder: 120, ...apeRules }
const PERIODS = [E3, OCT, E4, DIC, FEB]

const level = (id: string, min: number, max: number, isAlert: boolean) => ({
  id,
  label: id,
  descriptor: null,
  minValueHundredths: min,
  maxValueHundredths: max,
  colorToken: null,
  iconToken: null,
  isPassing: !isAlert,
  isAlert,
  sortOrder: min,
})
const LEVELS = [level('insuficiente', 100, 299, true), level('en-proceso', 300, 499, true), level('suficiente', 500, 1000, false)] as never

const ROSTER = ['ana', 'bruno', 'carla', 'diego'].map((studentId) => ({ studentId }))
const at = (periodId: string, values: Record<string, number | null>) =>
  Object.entries(values).map(([studentId, meetingValueHundredths]) => ({ periodId, studentId, meetingValueHundredths }))

const base = { periods: PERIODS, pending: [], levels: LEVELS, roster: ROSTER }

describe('isApePeriod', () => {
  it('son las APE, no los exámenes de EMS ni las entregas', () => {
    expect([DIC, FEB].every(isApePeriod)).toBe(true)
    expect([E4, OCT, { code: 'EXAMENES_DICIEMBRE' }].some(isApePeriod)).toBe(false)
  })
})

describe('apeGroup', () => {
  it('en diciembre van los que no llegaron a la suficiencia en la última reunión, con su R', () => {
    const ape = apeGroup({ ...base, period: DIC, values: at('e4', { ana: 800, bruno: 300, carla: 499, diego: 500 }) })
    expect(ape).toEqual({
      reference: { periodId: 'e4', name: '4.ª Entrega' },
      students: [
        { studentId: 'bruno', valueHundredths: 300 },
        { studentId: 'carla', valueHundredths: 499 },
      ],
      withoutGrade: 0,
    })
  })

  it('cuenta la última reunión, no una anterior que ya remontó', () => {
    const values = [...at('e3', { ana: 300, bruno: 800 }), ...at('e4', { ana: 600, bruno: 400, carla: 700, diego: 700 })]
    expect(apeGroup({ ...base, period: DIC, values })?.students.map((s) => s.studentId)).toEqual(['bruno'])
  })

  it('suma a quien el liceo derivó aunque tenga R suficiente, y avisa de los que no tienen R', () => {
    const ape = apeGroup({
      ...base,
      period: DIC,
      values: at('e4', { ana: 700, bruno: 400, carla: null }),
      pending: [{ studentId: 'ana', apeDecember: null }],
    })
    expect(ape?.students).toEqual([
      { studentId: 'ana', valueHundredths: 700 },
      { studentId: 'bruno', valueHundredths: 400 },
    ])
    expect(ape?.withoutGrade).toBe(2)
  })

  it('salvarla en diciembre no lo saca de la planilla de diciembre', () => {
    const ape = apeGroup({
      ...base,
      period: DIC,
      values: [...at('e4', { ana: 700, bruno: 400, carla: 700, diego: 700 }), ...at('dic', { bruno: 700 })],
      pending: [{ studentId: 'bruno', apeDecember: 'PASSED' }],
    })
    expect(ape?.students.map((s) => s.studentId)).toEqual(['bruno'])
  })

  it('en febrero quedan los que no la salvaron en diciembre, por la R o por lo que cargó el liceo', () => {
    const ape = apeGroup({
      ...base,
      period: FEB,
      values: [...at('e4', { ana: 400, bruno: 300, carla: 400, diego: 400 }), ...at('dic', { ana: 600, bruno: 400 })],
      pending: [
        { studentId: 'carla', apeDecember: 'PASSED' },
        { studentId: 'diego', apeDecember: 'NOT_TAKEN' },
      ],
    })
    expect(ape?.students.map((s) => s.studentId)).toEqual(['bruno', 'diego'])
  })

  it('si aprobaron todos, la lista es vacía (no es lo mismo que no saber)', () => {
    expect(apeGroup({ ...base, period: DIC, values: at('e4', { ana: 800, bruno: 800, carla: 800, diego: 800 }) })?.students).toEqual([])
  })

  it('sin R cargada ni derivados, en otro período o sin reunión anterior, no filtra', () => {
    expect(apeGroup({ ...base, period: DIC, values: at('e4', { ana: null }) })).toBeNull()
    expect(apeGroup({ ...base, period: E4, values: at('e4', { ana: 300 }) })).toBeNull()
    expect(apeGroup({ ...base, periods: [DIC, FEB], period: DIC, values: at('e4', { ana: 300 }) })).toBeNull()
  })
})

describe('loadApeGroup', () => {
  const book = { id: 'gb-1', schoolYearId: 'sy-1', subjectId: 'sub-1' }

  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.academicPeriod.findMany.mockResolvedValue(PERIODS)
    prismaMock.gradeBookPeriod.findMany.mockResolvedValue([
      { periodId: 'e4', grades: [{ studentId: 'bruno', meetingValueHundredths: 400 }] },
    ])
    prismaMock.studentPendingSubject.findMany.mockResolvedValue([])
  })

  it('en un período común no consulta nada', async () => {
    expect(await loadApeGroup({ book, period: { ...E4, level: 'EBI' }, levels: LEVELS, roster: ROSTER })).toBeNull()
    expect(prismaMock.academicPeriod.findMany).not.toHaveBeenCalled()
    expect(prismaMock.gradeBookPeriod.findMany).not.toHaveBeenCalled()
  })

  it('lee sólo esta libreta y esta materia, del año', async () => {
    const ape = await loadApeGroup({ book, period: { ...DIC, level: 'EBI' }, levels: LEVELS, roster: ROSTER })
    expect(ape?.students).toEqual([{ studentId: 'bruno', valueHundredths: 400 }])
    expect(prismaMock.gradeBookPeriod.findMany.mock.calls[0][0].where).toEqual({
      gradeBookId: 'gb-1',
      periodId: { in: ['e3', 'e4', 'dic', 'feb'] },
    })
    expect(prismaMock.studentPendingSubject.findMany.mock.calls[0][0].where).toEqual({
      schoolYearId: 'sy-1',
      subjectId: 'sub-1',
      origin: 'FAILED_THIS_YEAR',
    })
  })
})

const ENROLLMENTS = ['ana', 'bruno', 'carla'].map((id) => ({ id: `en-${id}`, student: { id, firstName: id, lastName: id, documentId: null } }))

describe('loadApeGroups', () => {
  const book = { id: 'gb-1', schoolYearId: 'sy-1', subjectId: 'sub-1', courseOfferingId: 'off-1', orientationId: null, courseOrientationId: null, level: 'EBI' }

  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.academicPeriod.findMany.mockResolvedValue(PERIODS)
    prismaMock.studentEnrollment.findMany.mockResolvedValue(ENROLLMENTS)
    prismaMock.gradingScale.findFirst.mockResolvedValue({ levels: LEVELS })
    prismaMock.studentPendingSubject.findMany.mockResolvedValue([])
    prismaMock.gradeBookPeriod.findMany.mockResolvedValue([
      { periodId: 'e4', grades: [{ studentId: 'ana', meetingValueHundredths: 400 }, { studentId: 'bruno', meetingValueHundredths: 300 }] },
      { periodId: 'dic', grades: [{ studentId: 'ana', meetingValueHundredths: 600 }] },
    ])
  })

  it('arma las dos APE del ciclo con una sola lectura: en febrero ya no está quien la salvó', async () => {
    const groups = await loadApeGroups(book)
    expect(Object.keys(groups)).toEqual(['dic', 'feb'])
    expect(groups.dic.students.map((s) => s.studentId)).toEqual(['ana', 'bruno'])
    expect(groups.feb.students.map((s) => s.studentId)).toEqual(['bruno'])
    expect(prismaMock.gradeBookPeriod.findMany).toHaveBeenCalledTimes(1)
  })

  it('un nivel sin APE (o un curso sin nivel) no pide nada más', async () => {
    prismaMock.academicPeriod.findMany.mockResolvedValue([E3, E4])
    expect(await loadApeGroups(book)).toEqual({})
    expect(await loadApeGroups({ ...book, level: null })).toEqual({})
    expect(prismaMock.gradeBookPeriod.findMany).not.toHaveBeenCalled()
    expect(prismaMock.studentEnrollment.findMany).not.toHaveBeenCalled()
  })

  it('sin la R de la última reunión el período queda sin grupo: se ve a todos', async () => {
    prismaMock.gradeBookPeriod.findMany.mockResolvedValue([])
    expect(await loadApeGroups(book)).toEqual({})
  })
})

describe('loadClassApe', () => {
  const cohort = { schoolYearId: 'sy-1', courseOfferingId: 'off-1', subjectId: 'sub-1', orientationId: null, courseOrientationId: null }

  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.academicPeriod.findMany.mockImplementation(async ({ where }: any) =>
      where.code ? [{ ...DIC, level: 'EBI' }] : PERIODS,
    )
    prismaMock.gradeBook.findUnique.mockResolvedValue({ id: 'gb-1', schoolYearId: 'sy-1', subjectId: 'sub-1', courseOffering: { course: { level: 'EBI' } } })
    prismaMock.gradingScale.findFirst.mockResolvedValue({ levels: LEVELS })
    prismaMock.studentPendingSubject.findMany.mockResolvedValue([])
    prismaMock.gradeBookPeriod.findMany.mockResolvedValue([
      { periodId: 'e4', grades: [{ studentId: 'bruno', meetingValueHundredths: 400 }, { studentId: 'ana', meetingValueHundredths: 900 }] },
    ])
  })

  it('dice quiénes van, sin sus notas, buscando el día y la libreta de esa clase', async () => {
    expect(await loadClassApe({ cohort, ymd: '2026-12-18', roster: ROSTER })).toEqual({
      period: { id: 'dic', name: 'APE diciembre' },
      studentIds: ['bruno'],
    })
    expect(prismaMock.academicPeriod.findMany.mock.calls[0][0].where).toEqual({
      schoolYearId: 'sy-1',
      isActive: true,
      code: { startsWith: 'APE' },
      startsOn: { lte: new Date('2026-12-18T23:59:59.999Z') },
      endsOn: { gte: new Date('2026-12-18T00:00:00.000Z') },
    })
    expect(prismaMock.gradeBook.findUnique.mock.calls[0][0].where).toEqual({ scopeKey: 'et-subject-offering-off-1-sub-1' })
  })

  it('un día fuera de la APE, una clase sin materia, sin libreta o de otro nivel muestran a todos', async () => {
    prismaMock.academicPeriod.findMany.mockResolvedValueOnce([])
    expect(await loadClassApe({ cohort, ymd: '2026-11-18', roster: ROSTER })).toBeNull()
    expect(prismaMock.gradeBook.findUnique).not.toHaveBeenCalled()

    expect(await loadClassApe({ cohort: { ...cohort, subjectId: null }, ymd: '2026-12-18', roster: ROSTER })).toBeNull()
    expect(await loadClassApe({ cohort, ymd: '2026-12-18', roster: [] })).toBeNull()

    prismaMock.gradeBook.findUnique.mockResolvedValueOnce(null)
    expect(await loadClassApe({ cohort, ymd: '2026-12-18', roster: ROSTER })).toBeNull()
    prismaMock.gradeBook.findUnique.mockResolvedValueOnce({ id: 'gb-2', schoolYearId: 'sy-1', subjectId: 'sub-1', courseOffering: { course: { level: 'EMS' } } })
    expect(await loadClassApe({ cohort, ymd: '2026-12-18', roster: ROSTER })).toBeNull()
  })

  it('sin la R de la última reunión no filtra', async () => {
    prismaMock.gradeBookPeriod.findMany.mockResolvedValue([])
    expect(await loadClassApe({ cohort, ymd: '2026-12-18', roster: ROSTER })).toBeNull()
  })
})

describe('apeOrWholeGroup', () => {
  it('si no se puede saber quién va, la planilla abre igual con todo el grupo', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await apeOrWholeGroup(null, async () => { throw new Error('base caída') })).toBeNull()
    expect(await apeOrWholeGroup({}, async () => ({ dic: 1 }))).toEqual({ dic: 1 })
    expect(log).toHaveBeenCalledTimes(1)
    log.mockRestore()
  })
})
