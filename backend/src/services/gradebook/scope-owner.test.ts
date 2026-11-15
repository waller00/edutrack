import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prismaMock, offeringMock } = vi.hoisted(() => ({
  prismaMock: {
    gradeBook: { findUnique: vi.fn() },
    courseOrientation: { findFirst: vi.fn() },
  },
  offeringMock: vi.fn(),
}))

vi.mock('../../db/prisma.js', () => ({ prisma: prismaMock }))
vi.mock('../school-year-service.js', () => ({ findActiveCourseOffering: offeringMock }))

import { findGradeBookOwner } from './scope-owner.js'

const BOOK = {
  id: 'gb-1',
  status: 'ACTIVE',
  teacherUserId: 'mariana',
  teacher: { name: 'Mariana Machado', firstName: null, lastName: null, email: 'm@liceo.test' },
  subject: { name: 'Biología' },
  courseOffering: { course: { name: '7 EBI' } },
}

const INPUT = { schoolYearId: 'sy', courseId: 'c7', subjectId: 'bio', teacherUserId: 'jorge' }

beforeEach(() => {
  vi.clearAllMocks()
  offeringMock.mockResolvedValue({ id: 'off-7' })
  prismaMock.gradeBook.findUnique.mockResolvedValue(BOOK)
})

describe('findGradeBookOwner', () => {
  it('dice de quién es la libreta del grupo y la asignatura', async () => {
    expect(await findGradeBookOwner(INPUT)).toEqual({
      gradeBookId: 'gb-1',
      teacherUserId: 'mariana',
      teacherName: 'Mariana Machado',
      subjectName: 'Biología',
      courseName: '7 EBI',
    })
    // La misma clave que la provisión y Moodle: oferta + asignatura.
    expect(prismaMock.gradeBook.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { scopeKey: 'et-subject-offering-off-7-bio' } }))
  })

  it('si el docente ya es el titular, o no hay libreta, no pregunta nada', async () => {
    expect(await findGradeBookOwner({ ...INPUT, teacherUserId: 'mariana' })).toBeNull()
    prismaMock.gradeBook.findUnique.mockResolvedValue(null)
    expect(await findGradeBookOwner(INPUT)).toBeNull()
  })

  it('una libreta archivada o sin titular no cuenta', async () => {
    prismaMock.gradeBook.findUnique.mockResolvedValue({ ...BOOK, status: 'ARCHIVED' })
    expect(await findGradeBookOwner(INPUT)).toBeNull()
    prismaMock.gradeBook.findUnique.mockResolvedValue({ ...BOOK, teacherUserId: null, teacher: null })
    expect(await findGradeBookOwner(INPUT)).toBeNull()
  })

  it('sin oferta del curso en el ciclo no hay libreta', async () => {
    offeringMock.mockResolvedValue(null)
    expect(await findGradeBookOwner(INPUT)).toBeNull()
    expect(prismaMock.gradeBook.findUnique).not.toHaveBeenCalled()
  })

  it('con orientación, busca la libreta de esa orientación del curso', async () => {
    prismaMock.courseOrientation.findFirst.mockResolvedValue({ id: 'co-1' })
    await findGradeBookOwner({ ...INPUT, orientationId: 'or-1' })
    expect(prismaMock.gradeBook.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { scopeKey: 'et-subject-offering-off-7-bio-corientation-co-1' } }),
    )
  })

  it('el nombre sale de nombre y apellido, o del correo', async () => {
    prismaMock.gradeBook.findUnique.mockResolvedValue({ ...BOOK, teacher: { name: null, firstName: 'Ana', lastName: 'Pérez', email: 'a@x' } })
    expect((await findGradeBookOwner(INPUT))?.teacherName).toBe('Ana Pérez')
    prismaMock.gradeBook.findUnique.mockResolvedValue({ ...BOOK, teacher: { name: null, firstName: null, lastName: null, email: 'a@x' } })
    expect((await findGradeBookOwner(INPUT))?.teacherName).toBe('a@x')
  })
})
