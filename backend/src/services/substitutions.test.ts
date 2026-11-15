import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prismaMock } = vi.hoisted(() => {
  const prismaMock = {
    event: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    substitution: { findUnique: vi.fn(), create: vi.fn(), delete: vi.fn(), findUniqueOrThrow: vi.fn() },
    attendance: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
  }
  return { prismaMock }
})

vi.mock('../db/prisma.js', () => ({ prisma: prismaMock }))
vi.mock('./non-working-days.js', () => ({ findNonWorkingDayForInstant: vi.fn().mockResolvedValue(null) }))
vi.mock('./audit-log.js', () => ({ recordAuditEventNow: vi.fn().mockResolvedValue(undefined) }))

import { createSubstitution, deleteSubstitution } from './substitutions.js'

const EVENT = {
  id: 'ev-bio',
  title: 'Biología',
  type: 'CLASE',
  status: 'SCHEDULED',
  assignedUserId: 'mariana',
  schoolYearId: 'sy',
  courseOfferingId: 'off',
  subjectId: 'bio',
  startDate: new Date('2026-03-02T03:00:00.000Z'),
  startTime: new Date('2026-03-02T12:10:00.000Z'),
  endTime: new Date('2026-03-02T12:55:00.000Z'),
  isRecurring: true,
  daysOfWeek: [2, 4],
}

beforeEach(() => {
  vi.clearAllMocks()
  prismaMock.event.findUnique.mockResolvedValue(EVENT)
  prismaMock.user.findUnique.mockResolvedValue({ id: 'silvana', isActive: true, isApproved: true })
  prismaMock.substitution.findUnique.mockResolvedValue(null)
  prismaMock.substitution.create.mockResolvedValue({ id: 'sub-1' })
  prismaMock.substitution.findUniqueOrThrow.mockResolvedValue({ id: 'sub-1' })
  prismaMock.attendance.findFirst.mockResolvedValue(null)
  prismaMock.attendance.create.mockResolvedValue({ id: 'att-1' })
  prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock))
})

describe('createSubstitution', () => {
  it('por una licencia guarda la licencia y la ausencia del titular no dice "sin justificar"', async () => {
    await createSubstitution({ eventId: 'ev-bio', substituteUserId: 'silvana', reason: 'Licencia médica presentada', occurrenceDate: '2026-11-17', medicalLeaveId: 'lic-1' })
    expect(prismaMock.substitution.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ medicalLeaveId: 'lic-1' }) }))
    expect(prismaMock.attendance.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'SUBSTITUTED', notes: 'Ausencia por licencia (suplida): Licencia médica presentada' }) }),
    )
  })

  it('sin licencia, como siempre', async () => {
    await createSubstitution({ eventId: 'ev-bio', substituteUserId: 'silvana', reason: 'Trámite', occurrenceDate: '2026-11-17' })
    expect(prismaMock.substitution.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ medicalLeaveId: null }) }))
    expect(prismaMock.attendance.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ notes: 'Ausencia prevista sin justificar (suplida): Trámite' }) }),
    )
  })
})

describe('deleteSubstitution', () => {
  it('reconoce la marca que dejó una suplencia por licencia', async () => {
    prismaMock.substitution.findUnique.mockResolvedValue({ id: 'sub-1', eventId: 'ev-bio', originalTeacherUserId: 'mariana', substituteUserId: 'silvana', date: new Date(), event: { id: 'ev-bio', title: 'Biología' } })
    prismaMock.attendance.findFirst.mockResolvedValue({ id: 'att-1', notes: 'Ausencia por licencia (suplida): Licencia médica presentada' })
    await deleteSubstitution({ id: 'sub-1' })
    expect(prismaMock.attendance.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'att-1' } }))
  })

  it('una marca puesta a mano no se toca', async () => {
    prismaMock.substitution.findUnique.mockResolvedValue({ id: 'sub-1', eventId: 'ev-bio', originalTeacherUserId: 'mariana', substituteUserId: 'silvana', date: new Date(), event: { id: 'ev-bio', title: 'Biología' } })
    prismaMock.attendance.findFirst.mockResolvedValue({ id: 'att-1', notes: 'Marcado por administración' })
    await deleteSubstitution({ id: 'sub-1' })
    expect(prismaMock.attendance.update).not.toHaveBeenCalled()
  })
})
