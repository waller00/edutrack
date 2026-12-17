import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prismaMock, createMock } = vi.hoisted(() => ({
  prismaMock: {
    gradeBook: { findUnique: vi.fn() },
    event: { findMany: vi.fn() },
    nonWorkingDay: { findMany: vi.fn() },
  },
  createMock: vi.fn(),
}))

vi.mock('../db/prisma.js', () => ({ prisma: prismaMock }))
vi.mock('./substitutions.js', async () => {
  const { SubstitutionError } = await import('./substitution-occurrence.js')
  return { createSubstitution: createMock, SubstitutionError }
})

import { createGradeBookSubstitution } from './gradebook-substitution.js'
import { SubstitutionError } from './substitution-occurrence.js'

const BOOK = {
  scopeKey: 'et-subject-offering-off-7-bio',
  schoolYearId: 'sy',
  courseOfferingId: 'off-7',
  subjectId: 'bio',
  teacherUserId: 'mariana',
  status: 'ACTIVE',
}

/** Biología de 7.º, martes y jueves de 9:10 a 9:55 (hora de Uruguay), todo el año. */
const CLASS = {
  id: 'ev-bio',
  type: 'CLASE',
  status: 'SCHEDULED',
  schoolYearId: 'sy',
  courseOfferingId: 'off-7',
  subjectId: 'bio',
  orientationId: null,
  courseOrientationId: null,
  assignedUserId: 'mariana',
  isRecurring: true,
  recurrenceType: 'WEEKLY',
  daysOfWeek: [2, 4],
  startDate: new Date('2026-03-02T03:00:00.000Z'),
  startTime: new Date('2026-03-02T12:10:00.000Z'),
  endTime: new Date('2026-03-02T12:55:00.000Z'),
  recurrenceEnd: new Date('2026-12-05T02:59:59.999Z'),
  effectiveFrom: null,
  effectiveUntil: null,
  childEvents: [],
}

const INPUT = { gradeBookId: 'gb-1', substituteUserId: 'jorge', from: '2026-11-16', to: '2026-11-27', reason: 'Licencia médica' }

beforeEach(() => {
  vi.clearAllMocks()
  prismaMock.gradeBook.findUnique.mockResolvedValue(BOOK)
  prismaMock.event.findMany.mockResolvedValue([CLASS])
  prismaMock.nonWorkingDay.findMany.mockResolvedValue([])
  createMock.mockResolvedValue({ id: 'sub' })
})

describe('createGradeBookSubstitution', () => {
  it('cubre cada clase del titular en el período, una suplencia por clase', async () => {
    const result = await createGradeBookSubstitution(INPUT)
    expect(createMock.mock.calls.map(([p]) => p.occurrenceDate)).toEqual(['2026-11-17', '2026-11-19', '2026-11-24', '2026-11-26'])
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ eventId: 'ev-bio', substituteUserId: 'jorge', reason: 'Licencia médica' }))
    expect(result).toEqual({ created: 4, skipped: 0, first: '2026-11-17', last: '2026-11-26' })
    // Sólo las clases del titular de esa libreta.
    expect(prismaMock.event.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ assignedUserId: 'mariana', subjectId: 'bio', type: 'CLASE' }) }))
  })

  it('saltea feriados y respeta una clase que ya tenía suplente', async () => {
    prismaMock.nonWorkingDay.findMany.mockResolvedValue([{ date: new Date('2026-11-19T03:00:00.000Z') }])
    createMock.mockImplementation(async ({ occurrenceDate }: { occurrenceDate: string }) => {
      if (occurrenceDate === '2026-11-24') throw new SubstitutionError('Ya existe', 409, 'SUBSTITUTION_EXISTS')
      return { id: 'sub' }
    })
    const result = await createGradeBookSubstitution(INPUT)
    expect(createMock.mock.calls.map(([p]) => p.occurrenceDate)).toEqual(['2026-11-17', '2026-11-24', '2026-11-26'])
    expect(result).toMatchObject({ created: 2, skipped: 1 })
  })

  it('un feriado cierra su día y no el anterior (guardado a medianoche UTC, que en Uruguay es la víspera)', async () => {
    prismaMock.nonWorkingDay.findMany.mockResolvedValue([{ date: new Date('2026-11-20T00:00:00.000Z') }])
    await createGradeBookSubstitution(INPUT)
    expect(createMock.mock.calls.map(([p]) => p.occurrenceDate)).toEqual(['2026-11-17', '2026-11-19', '2026-11-24', '2026-11-26'])
  })

  it('cualquier otro error corta', async () => {
    createMock.mockRejectedValue(new SubstitutionError('El docente suplente no existe o no está activo'))
    await expect(createGradeBookSubstitution(INPUT)).rejects.toThrow('no existe o no está activo')
  })

  it('una clase de otra orientación de la misma oferta no es esta libreta', async () => {
    prismaMock.event.findMany.mockResolvedValue([{ ...CLASS, courseOrientationId: 'co-x' }])
    await expect(createGradeBookSubstitution(INPUT)).rejects.toMatchObject({ code: 'NO_CLASSES' })
  })

  it.each([
    [{ from: '2026-11-27', to: '2026-11-16' }, 'INVALID_RANGE'],
    [{ from: '2026-11-1', to: '2026-11-16' }, 'INVALID_RANGE'],
    [{ from: '2026-01-01', to: '2027-06-01' }, 'INVALID_RANGE'],
  ])('rechaza un período inválido %o', async (range, code) => {
    await expect(createGradeBookSubstitution({ ...INPUT, ...range })).rejects.toMatchObject({ code })
    expect(prismaMock.gradeBook.findUnique).not.toHaveBeenCalled()
  })

  it('libreta inexistente, archivada, sin titular o con el mismo docente', async () => {
    prismaMock.gradeBook.findUnique.mockResolvedValueOnce(null)
    await expect(createGradeBookSubstitution(INPUT)).rejects.toMatchObject({ statusCode: 404 })
    prismaMock.gradeBook.findUnique.mockResolvedValueOnce({ ...BOOK, status: 'ARCHIVED' })
    await expect(createGradeBookSubstitution(INPUT)).rejects.toMatchObject({ code: 'GRADEBOOK_ARCHIVED' })
    prismaMock.gradeBook.findUnique.mockResolvedValueOnce({ ...BOOK, teacherUserId: null })
    await expect(createGradeBookSubstitution(INPUT)).rejects.toMatchObject({ code: 'NO_TITULAR' })
    await expect(createGradeBookSubstitution({ ...INPUT, substituteUserId: 'mariana' })).rejects.toMatchObject({ code: 'SAME_TEACHER' })
  })
})
