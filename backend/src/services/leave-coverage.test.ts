import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prismaMock, createMock, notifyMock } = vi.hoisted(() => {
  const prismaMock = {
    medicalLeave: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    course: { findUnique: vi.fn() },
    subject: { findUnique: vi.fn() },
    event: { findMany: vi.fn(), findUnique: vi.fn() },
    nonWorkingDay: { findMany: vi.fn() },
    substitution: { findMany: vi.fn(), deleteMany: vi.fn() },
    attendance: { deleteMany: vi.fn() },
    $transaction: vi.fn(),
  }
  return { prismaMock, createMock: vi.fn(), notifyMock: vi.fn() }
})

vi.mock('../db/prisma.js', () => ({ prisma: prismaMock }))
vi.mock('./notifications/notify.js', () => ({ notifyUsers: notifyMock }))
vi.mock('./school-year-service.js', () => ({
  getActiveSchoolYearId: vi.fn().mockResolvedValue('sy-2026'),
  findActiveCourseOffering: vi.fn().mockResolvedValue({ id: 'off-7' }),
}))
vi.mock('./substitutions.js', async () => {
  const { SubstitutionError } = await import('./substitution-occurrence.js')
  return { createSubstitution: createMock, SubstitutionError }
})

import { assignLeaveCoverage, assignPeriodCoverage, coverageSummaries, loadLeaveCoverage, loadPeriodCoverage, releaseLeaveCoverage } from './leave-coverage.js'
import { SubstitutionError } from './substitution-occurrence.js'

// Licencia del lunes 16 al viernes 27 de noviembre (guardada al mediodía UTC, como la pantalla).
const LEAVE = {
  id: 'lic-1',
  userId: 'mariana',
  startDate: new Date('2026-11-16T12:00:00.000Z'),
  endDate: new Date('2026-11-27T12:00:00.000Z'),
  status: 'ACTIVE',
  reason: 'Licencia médica presentada',
  user: { name: 'Mariana Machado', firstName: null, lastName: null, email: 'm@liceo.test' },
}

/** Biología de 7.º, martes y jueves de 9:10 a 9:55, todo el año. */
const BIO = {
  id: 'ev-bio',
  title: 'Biología - 7.º EBI',
  type: 'CLASE',
  status: 'SCHEDULED',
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
  assignedUserId: 'mariana',
  assignedUser: { name: 'Mariana Machado', email: 'm@liceo.test' },
  subject: { name: 'Biología' },
  courseOffering: { course: { name: '7 EBI' } },
}

const NOW = new Date('2026-11-19T15:00:00.000Z') // jueves 19 a las 12:00: ya pasaron las del 17 y el 19

beforeEach(() => {
  vi.clearAllMocks()
  prismaMock.medicalLeave.findUnique.mockResolvedValue(LEAVE)
  prismaMock.event.findMany.mockResolvedValue([BIO])
  prismaMock.nonWorkingDay.findMany.mockResolvedValue([])
  prismaMock.substitution.findMany.mockResolvedValue([])
  prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock))
  createMock.mockResolvedValue({ id: 'sub' })
})

describe('loadLeaveCoverage', () => {
  it('lista las clases del docente en los días de la licencia, con quién cubre cada una', async () => {
    prismaMock.substitution.findMany.mockResolvedValue([
      { id: 's1', eventId: 'ev-bio', date: new Date('2026-11-17T03:00:00.000Z'), substituteUserId: 'silvana', medicalLeaveId: 'lic-1', substitute: { name: 'Silvana Ottonello', email: 's@x' } },
    ])
    const coverage = await loadLeaveCoverage('lic-1', NOW)
    expect(coverage.period).toMatchObject({ leaveId: 'lic-1', scope: 'teacher', userId: 'mariana', label: 'Mariana Machado', from: '2026-11-16', to: '2026-11-27', active: true })
    expect(coverage.series).toHaveLength(1)
    const [bio] = coverage.series
    expect(bio).toMatchObject({ eventId: 'ev-bio', titularId: 'mariana', titularName: 'Mariana Machado', courseName: '7 EBI', subjectName: 'Biología', daysOfWeek: [2, 4] })
    expect(bio!.occurrences.map((o) => o.ymd)).toEqual(['2026-11-17', '2026-11-19', '2026-11-24', '2026-11-26'])
    expect(bio!.occurrences[0]).toEqual({ ymd: '2026-11-17', past: true, substitution: { id: 's1', substituteUserId: 'silvana', substituteName: 'Silvana Ottonello', fromThisLeave: true } })
    expect(bio!.occurrences[2]).toMatchObject({ past: false, substitution: null })
    // Sólo las clases del titular, no las que cubre él: su filtro no se pisa con el "tiene titular".
    const where = prismaMock.event.findMany.mock.calls[0]![0].where
    expect(where.AND[0]).toEqual({ assignedUserId: 'mariana' })
    expect(where.AND[1]).toMatchObject({ type: 'CLASE', assignedUserId: { not: null } })
  })

  it('sin feriados, y una clase sin días en la licencia no aparece', async () => {
    prismaMock.nonWorkingDay.findMany.mockResolvedValue([{ date: new Date('2026-11-24T03:00:00.000Z') }])
    prismaMock.event.findMany.mockResolvedValue([
      BIO,
      // Empieza en diciembre, después de la licencia.
      { ...BIO, id: 'ev-dic', startDate: new Date('2026-12-01T03:00:00.000Z'), startTime: new Date('2026-12-01T12:10:00.000Z'), endTime: new Date('2026-12-01T12:55:00.000Z') },
    ])
    const coverage = await loadLeaveCoverage('lic-1', NOW)
    expect(coverage.series.map((s) => s.eventId)).toEqual(['ev-bio'])
    expect(coverage.series[0]!.occurrences.map((o) => o.ymd)).toEqual(['2026-11-17', '2026-11-19', '2026-11-26'])
  })

  it('un feriado cierra su día y no el anterior (guardado a medianoche UTC, que en Uruguay es la víspera)', async () => {
    prismaMock.nonWorkingDay.findMany.mockResolvedValue([{ date: new Date('2026-11-25T00:00:00.000Z') }])
    const coverage = await loadLeaveCoverage('lic-1', NOW)
    expect(coverage.series[0]!.occurrences.map((o) => o.ymd)).toContain('2026-11-24')
  })

  it('licencia inexistente', async () => {
    prismaMock.medicalLeave.findUnique.mockResolvedValue(null)
    await expect(loadLeaveCoverage('nada')).rejects.toMatchObject({ statusCode: 404, code: 'LEAVE_NOT_FOUND' })
  })
})

describe('assignLeaveCoverage', () => {
  it('sin fechas, cubre todas las clases que faltan con la licencia como motivo', async () => {
    prismaMock.substitution.findMany.mockResolvedValue([
      { id: 's1', eventId: 'ev-bio', date: new Date('2026-11-17T03:00:00.000Z'), substituteUserId: 'otro', medicalLeaveId: null, substitute: { name: 'Otro', email: 'o@x' } },
    ])
    const result = await assignLeaveCoverage('lic-1', [{ eventId: 'ev-bio', substituteUserId: 'silvana' }], { actorUserId: 'adm', now: NOW })
    expect(createMock.mock.calls.map(([p]) => p.occurrenceDate)).toEqual(['2026-11-19', '2026-11-24', '2026-11-26'])
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ eventId: 'ev-bio', substituteUserId: 'silvana', reason: 'Licencia médica presentada', medicalLeaveId: 'lic-1', actorUserId: 'adm' }))
    expect(result).toEqual({ created: 3, skipped: 0 })
    // El suplente recibe un solo aviso con lo que cubre.
    expect(notifyMock).toHaveBeenCalledTimes(1)
    expect(notifyMock).toHaveBeenCalledWith(['silvana'], expect.objectContaining({
      type: 'EVENT_ASSIGNED',
      body: 'Vas a cubrir 3 clases de Biología de 7 EBI del 19/11 al 26/11 (licencia de Mariana Machado).',
    }))
  })

  it('con fechas, sólo esas; una ya cubierta se saltea', async () => {
    prismaMock.substitution.findMany.mockResolvedValue([
      { id: 's1', eventId: 'ev-bio', date: new Date('2026-11-24T03:00:00.000Z'), substituteUserId: 'otro', medicalLeaveId: null, substitute: { name: 'Otro', email: 'o@x' } },
    ])
    const result = await assignLeaveCoverage('lic-1', [{ eventId: 'ev-bio', substituteUserId: 'silvana', dates: ['2026-11-24', '2026-11-26'] }], { now: NOW })
    expect(createMock.mock.calls.map(([p]) => p.occurrenceDate)).toEqual(['2026-11-26'])
    expect(result).toEqual({ created: 1, skipped: 1 })
    expect(notifyMock).toHaveBeenCalledWith(['silvana'], expect.objectContaining({ body: 'Vas a cubrir 1 clase de Biología de 7 EBI el 26/11 (licencia de Mariana Machado).' }))
  })

  it('valida todo antes de crear nada', async () => {
    await expect(
      assignLeaveCoverage('lic-1', [{ eventId: 'ev-bio', substituteUserId: 'silvana' }, { eventId: 'otra', substituteUserId: 'silvana' }], { now: NOW }),
    ).rejects.toMatchObject({ code: 'NOT_IN_PERIOD' })
    await expect(assignLeaveCoverage('lic-1', [{ eventId: 'ev-bio', substituteUserId: 'silvana', dates: ['2026-11-18'] }], { now: NOW })).rejects.toMatchObject({ code: 'NOT_IN_PERIOD' })
    await expect(assignLeaveCoverage('lic-1', [{ eventId: 'ev-bio', substituteUserId: 'mariana' }], { now: NOW })).rejects.toMatchObject({ code: 'SAME_TEACHER' })
    expect(createMock).not.toHaveBeenCalled()
  })

  it('una licencia dada de baja no se cubre', async () => {
    prismaMock.medicalLeave.findUnique.mockResolvedValue({ ...LEAVE, status: 'INACTIVE' })
    await expect(assignLeaveCoverage('lic-1', [{ eventId: 'ev-bio', substituteUserId: 'silvana' }], { now: NOW })).rejects.toMatchObject({ code: 'LEAVE_INACTIVE' })
  })

  it('si otra persona la cubrió mientras tanto se saltea; otro error corta', async () => {
    createMock.mockRejectedValueOnce(new SubstitutionError('Ya existe', 409, 'SUBSTITUTION_EXISTS'))
    expect(await assignLeaveCoverage('lic-1', [{ eventId: 'ev-bio', substituteUserId: 'silvana' }], { now: NOW })).toEqual({ created: 3, skipped: 1 })
    createMock.mockRejectedValueOnce(new SubstitutionError('El docente suplente no existe o no está activo'))
    await expect(assignLeaveCoverage('lic-1', [{ eventId: 'ev-bio', substituteUserId: 'silvana' }], { now: NOW })).rejects.toThrow('no está activo')
  })
})

describe('releaseLeaveCoverage', () => {
  const sub = (id: string, ymd: string) => ({ id, eventId: 'ev-bio', date: new Date(`${ymd}T03:00:00.000Z`), originalTeacherUserId: 'mariana' })

  it('al acortar la licencia, borra las futuras que quedan afuera y su marca prevista', async () => {
    prismaMock.substitution.findMany.mockResolvedValue([sub('a', '2026-11-24'), sub('b', '2026-11-26')])
    expect(await releaseLeaveCoverage('lic-1', { from: '2026-11-16', to: '2026-11-24' }, NOW)).toBe(1)
    expect(prismaMock.substitution.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['b'] } } })
    expect(prismaMock.attendance.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'mariana', eventId: 'ev-bio', date: new Date('2026-11-26T03:00:00.000Z'), type: 'CHECK_IN', status: 'SUBSTITUTED' },
    })
    // Sólo mira las que todavía no pasaron.
    expect(prismaMock.substitution.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ medicalLeaveId: 'lic-1', date: { gt: expect.any(Date) } }) }))
  })

  it('dada de baja: todas las futuras; sin nada que borrar no abre transacción', async () => {
    prismaMock.substitution.findMany.mockResolvedValue([sub('a', '2026-11-24'), sub('b', '2026-11-26')])
    expect(await releaseLeaveCoverage('lic-1', undefined, NOW)).toBe(2)
    prismaMock.substitution.findMany.mockResolvedValue([])
    prismaMock.$transaction.mockClear()
    expect(await releaseLeaveCoverage('lic-1', undefined, NOW)).toBe(0)
    expect(prismaMock.$transaction).not.toHaveBeenCalled()
  })
})

describe('coverageSummaries', () => {
  it('cuenta clases y nombra a los suplentes de cada licencia', async () => {
    prismaMock.substitution.findMany.mockResolvedValue([
      { medicalLeaveId: 'l1', substitute: { name: 'Silvana', email: 's' } },
      { medicalLeaveId: 'l1', substitute: { name: 'Silvana', email: 's' } },
      { medicalLeaveId: 'l1', substitute: { name: null, firstName: 'Hernán', lastName: 'Garrido', email: 'h' } },
    ])
    const map = await coverageSummaries(['l1', 'l2'])
    expect(map.get('l1')).toEqual({ classes: 3, substitutes: ['Silvana', 'Hernán Garrido'] })
    expect(map.get('l2')).toBeUndefined()
    expect(await coverageSummaries([])).toEqual(new Map())
  })
})

describe('suplencia por período, sin licencia', () => {
  const INPUT = { userId: 'mariana', from: '2026-11-23', to: '2026-11-27', reason: 'Curso de actualización' }

  beforeEach(() => {
    prismaMock.user.findUnique.mockResolvedValue({ id: 'mariana', name: 'Mariana Machado', email: 'm@liceo.test' })
  })

  it('lista sus clases de esos días, igual que con licencia', async () => {
    const coverage = await loadPeriodCoverage(INPUT, NOW)
    expect(coverage.period).toEqual({ leaveId: null, scope: 'teacher', userId: 'mariana', label: 'Mariana Machado', from: '2026-11-23', to: '2026-11-27', reason: 'Curso de actualización', active: true })
    expect(coverage.series[0]!.occurrences.map((o) => o.ymd)).toEqual(['2026-11-24', '2026-11-26'])
  })

  it('asigna como una suplencia común: sin licencia, la ausencia del titular queda sin justificar', async () => {
    const result = await assignPeriodCoverage(INPUT, [{ eventId: 'ev-bio', substituteUserId: 'silvana' }], { now: NOW })
    expect(result).toEqual({ created: 2, skipped: 0 })
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ medicalLeaveId: null, reason: 'Curso de actualización', notes: 'Suplencia por período' }))
    expect(notifyMock).toHaveBeenCalledWith(['silvana'], expect.objectContaining({ body: 'Vas a cubrir 2 clases de Biología de 7 EBI del 24/11 al 26/11 (cubrís a Mariana Machado).' }))
  })

  it('sin motivo dice "Suplencia"; fechas inválidas o docente inexistente', async () => {
    expect((await loadPeriodCoverage({ ...INPUT, reason: '  ' }, NOW)).period.reason).toBe('Suplencia')
    await expect(loadPeriodCoverage({ ...INPUT, to: '2026-11-20' })).rejects.toMatchObject({ code: 'INVALID_RANGE' })
    await expect(loadPeriodCoverage({ ...INPUT, from: '2026-1-1' })).rejects.toMatchObject({ code: 'INVALID_RANGE' })
    await expect(loadPeriodCoverage({ ...INPUT, from: '2025-01-01', to: '2026-12-31' })).rejects.toMatchObject({ code: 'INVALID_RANGE' })
    prismaMock.user.findUnique.mockResolvedValue(null)
    await expect(loadPeriodCoverage(INPUT)).rejects.toMatchObject({ statusCode: 404, code: 'USER_NOT_FOUND' })
  })
})

describe('suplencia por período: un curso y materia, o una sola clase', () => {
  const RANGE = { from: '2026-11-23', to: '2026-11-27', reason: 'Curso' }

  it('curso y materia: las clases de ese grupo, con quien sea que las dé', async () => {
    prismaMock.course.findUnique.mockResolvedValue({ name: '7 EBI' })
    prismaMock.subject.findUnique.mockResolvedValue({ name: 'Biología' })
    const coverage = await loadPeriodCoverage({ ...RANGE, courseId: 'c7', subjectId: 'bio' }, NOW)
    expect(coverage.period).toMatchObject({ scope: 'group', userId: null, label: 'Biología · 7 EBI' })
    expect(prismaMock.event.findMany.mock.calls[0]![0].where.AND[0]).toEqual({ courseOfferingId: 'off-7', subjectId: 'bio' })
    // El suplente no puede ser el titular de esa clase; el aviso dice a quién cubre.
    await expect(assignPeriodCoverage({ ...RANGE, courseId: 'c7', subjectId: 'bio' }, [{ eventId: 'ev-bio', substituteUserId: 'mariana' }], { now: NOW })).rejects.toMatchObject({ code: 'SAME_TEACHER' })
    await assignPeriodCoverage({ ...RANGE, courseId: 'c7', subjectId: 'bio' }, [{ eventId: 'ev-bio', substituteUserId: 'silvana' }], { now: NOW })
    expect(notifyMock).toHaveBeenCalledWith(['silvana'], expect.objectContaining({ body: expect.stringContaining('(cubrís a Mariana Machado)') }))
  })

  it('un curso que no se dicta en el ciclo', async () => {
    prismaMock.course.findUnique.mockResolvedValue(null)
    await expect(loadPeriodCoverage({ ...RANGE, courseId: 'c7', subjectId: 'bio' })).rejects.toMatchObject({ code: 'GROUP_NOT_FOUND' })
  })

  it('una sola clase', async () => {
    prismaMock.event.findUnique.mockResolvedValue({ id: 'ev-bio', title: 'Biología - 7.º EBI', type: 'CLASE', status: 'SCHEDULED', parentEventId: null, assignedUserId: 'mariana' })
    const coverage = await loadPeriodCoverage({ ...RANGE, eventId: 'ev-bio' }, NOW)
    expect(coverage.period).toMatchObject({ scope: 'event', label: 'Biología - 7.º EBI' })
    expect(prismaMock.event.findMany.mock.calls[0]![0].where.AND[0]).toEqual({ id: 'ev-bio' })
    prismaMock.event.findUnique.mockResolvedValue({ id: 'x', title: 'Reunión', type: 'REUNION', status: 'SCHEDULED', parentEventId: null, assignedUserId: 'm' })
    await expect(loadPeriodCoverage({ ...RANGE, eventId: 'x' })).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND' })
  })

  it('sin qué cubrir', async () => {
    await expect(loadPeriodCoverage(RANGE)).rejects.toMatchObject({ code: 'INVALID_TARGET' })
  })
})
