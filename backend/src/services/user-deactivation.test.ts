import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prismaMock, biometricMock, auditMock } = vi.hoisted(() => {
  const prismaMock = {
    event: { count: vi.fn(), updateMany: vi.fn() },
    substitution: { count: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
    attendance: { deleteMany: vi.fn() },
    biometricUserMapping: { count: vi.fn() },
    $transaction: vi.fn(),
  }
  return { prismaMock, biometricMock: vi.fn(), auditMock: vi.fn() }
})

vi.mock('../db/prisma.js', () => ({ prisma: prismaMock }))
vi.mock('./biometric-link.js', () => ({ deactivateUserBiometricMapping: biometricMock }))
vi.mock('./audit-log.js', () => ({ recordAuditEventNow: auditMock }))

import { cancelActiveWork, deactivationImpact } from './user-deactivation.js'

// Domingo 15/11/2026 a las 19:00 en Uruguay.
const NOW = new Date('2026-11-15T22:00:00.000Z')
const END_OF_TODAY = new Date('2026-11-16T02:59:59.999Z')
const START_OF_TOMORROW = new Date('2026-11-16T03:00:00.000Z')

beforeEach(() => {
  vi.clearAllMocks()
  prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock))
  prismaMock.event.count.mockResolvedValue(2)
  prismaMock.event.updateMany.mockResolvedValueOnce({ count: 3 }).mockResolvedValueOnce({ count: 1 })
  prismaMock.substitution.count.mockResolvedValue(1)
  prismaMock.substitution.findMany.mockResolvedValue([{ id: 's1', eventId: 'ev', date: START_OF_TOMORROW, originalTeacherUserId: 'titular' }])
  prismaMock.substitution.deleteMany.mockResolvedValue({ count: 1 })
  prismaMock.attendance.deleteMany.mockResolvedValue({ count: 1 })
  prismaMock.biometricUserMapping.count.mockResolvedValue(1)
  biometricMock.mockResolvedValue({ ok: true })
})

describe('deactivationImpact', () => {
  it('cuenta lo que se cancelaría desde mañana, sin tocar nada', async () => {
    expect(await deactivationImpact('u1', NOW)).toEqual({ seriesEnded: 2, eventsCancelled: 2, substitutions: 1, biometric: true })
    const [series, future] = prismaMock.event.count.mock.calls.map(([arg]) => arg.where)
    // Series que siguen vivas después de hoy...
    expect(series).toMatchObject({ assignedUserId: 'u1', isRecurring: true, startDate: { lt: START_OF_TOMORROW } })
    expect(series.AND[0].OR).toContainEqual({ recurrenceEnd: { gt: END_OF_TODAY } })
    // ...y lo que empieza desde mañana.
    expect(future).toMatchObject({ assignedUserId: 'u1', startDate: { gte: START_OF_TOMORROW } })
    expect(prismaMock.event.updateMany).not.toHaveBeenCalled()
  })
})

describe('cancelActiveWork', () => {
  it('termina sus series hoy, cancela lo futuro, borra sus suplencias previstas y lo saca del reloj', async () => {
    const impact = await cancelActiveWork('u1', { actorUserId: 'adm', now: NOW })
    expect(impact).toEqual({ seriesEnded: 3, eventsCancelled: 1, substitutions: 1, biometric: true })
    expect(prismaMock.event.updateMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ data: { recurrenceEnd: END_OF_TODAY } }))
    expect(prismaMock.event.updateMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ data: { status: 'CANCELLED' } }))
    // La marca "suplido" prevista del titular se va con la suplencia; no queda como falta.
    expect(prismaMock.attendance.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'titular', eventId: 'ev', date: START_OF_TOMORROW, type: 'CHECK_IN', status: 'SUBSTITUTED' },
    })
    expect(prismaMock.substitution.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['s1'] } } })
    expect(biometricMock).toHaveBeenCalledWith('u1', undefined)
    expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'u1', metadata: { deactivation: impact } }))
  })

  it('sin vínculo con el reloj lo dice', async () => {
    biometricMock.mockResolvedValue({ ok: false, reason: 'NOT_FOUND' })
    prismaMock.substitution.findMany.mockResolvedValue([])
    const impact = await cancelActiveWork('u1', { now: NOW })
    expect(impact).toMatchObject({ substitutions: 0, biometric: false })
  })
})
