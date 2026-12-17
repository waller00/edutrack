import { describe, expect, it, vi } from 'vitest'
import {
  endSeries,
  planRemoval,
  previewRemovals,
  SeriesChangedError,
  type RemovableEvent,
} from './series-removal.js'

/** Hora de Uruguay (UTC−3) a instante. */
const uy = (ymd: string, hhmm = '00:00') => new Date(`${ymd}T${hhmm}:00.000-03:00`)

/** Lunes y miércoles de 10:00 a 11:00 desde el lunes 2 de marzo, sin fin. */
function series(overrides: Partial<RemovableEvent> = {}): RemovableEvent {
  return {
    id: 'ev-1',
    status: 'SCHEDULED',
    isRecurring: true,
    recurrenceType: 'WEEKLY',
    daysOfWeek: [1, 3],
    startDate: uy('2026-03-02', '10:00'),
    startTime: uy('2026-03-02', '10:00'),
    endTime: uy('2026-03-02', '11:00'),
    recurrenceEnd: null,
    effectiveFrom: null,
    effectiveUntil: null,
    supersededById: null,
    ...overrides,
  }
}

function single(start: Date): RemovableEvent {
  return series({ isRecurring: false, recurrenceType: 'NONE', daysOfWeek: [], startDate: start, startTime: start })
}

describe('planRemoval', () => {
  it('una clase suelta que todavía no pasó se cancela entera', () => {
    expect(planRemoval(single(uy('2026-12-20', '10:00')), new Set(), uy('2026-12-17', '15:00'))).toEqual({
      mode: 'CANCEL',
      endsOn: null,
      pastOccurrences: 0,
    })
  })

  it('una clase suelta que ya pasó avisa que sale de la asistencia', () => {
    expect(planRemoval(single(uy('2026-12-10', '10:00')), new Set(), uy('2026-12-17', '15:00'))).toEqual({
      mode: 'CANCEL_PAST',
      endsOn: null,
      pastOccurrences: 1,
    })
  })

  it('una serie en curso termina hoy y cuenta las clases que ya se dieron', () => {
    // Jueves: hoy no hay clase. Lunes y miércoles del 2/3 al 16/12 son 84.
    expect(planRemoval(series(), new Set(), uy('2026-12-17', '15:00'))).toEqual({
      mode: 'END',
      endsOn: '2026-12-17',
      pastOccurrences: 84,
    })
  })

  it('si la clase de hoy todavía no empezó, la serie termina ayer', () => {
    // Miércoles 16 a las 8: la clase de las 10 no queda.
    expect(planRemoval(series(), new Set(), uy('2026-12-16', '08:00'))).toEqual({
      mode: 'END',
      endsOn: '2026-12-15',
      pastOccurrences: 83,
    })
  })

  it('si la clase de hoy ya empezó, queda', () => {
    expect(planRemoval(series(), new Set(), uy('2026-12-16', '10:30'))).toEqual({
      mode: 'END',
      endsOn: '2026-12-16',
      pastOccurrences: 84,
    })
  })

  it('una serie que todavía no empezó se cancela entera', () => {
    const later = series({ startDate: uy('2027-03-01', '10:00'), startTime: uy('2027-03-01', '10:00') })
    expect(planRemoval(later, new Set(), uy('2026-12-17', '15:00')).mode).toBe('CANCEL')
  })

  it('una serie que empieza hoy más tarde todavía no empezó', () => {
    const today = series({ startDate: uy('2026-12-16', '10:00'), startTime: uy('2026-12-16', '10:00') })
    expect(planRemoval(today, new Set(), uy('2026-12-16', '08:00')).mode).toBe('CANCEL')
  })

  it('una serie que ya terminó avisa que sale de la asistencia', () => {
    const ended = series({ recurrenceEnd: new Date('2026-07-01T02:59:59.999Z') })
    const plan = planRemoval(ended, new Set(), uy('2026-12-17', '15:00'))
    expect(plan.mode).toBe('CANCEL_PAST')
    expect(plan.pastOccurrences).toBeGreaterThan(0)
  })

  it('una serie que termina hoy (ya cortada) no se vuelve a cortar', () => {
    const cut = series({ recurrenceEnd: new Date('2026-12-18T02:59:59.999Z') })
    expect(planRemoval(cut, new Set(), uy('2026-12-17', '15:00')).mode).toBe('CANCEL_PAST')
  })

  it('la versión vieja de una serie editada ya terminó', () => {
    const old = series({ supersededById: 'ev-2', effectiveUntil: uy('2026-10-01') })
    expect(planRemoval(old, new Set(), uy('2026-12-17', '15:00')).mode).toBe('CANCEL_PAST')
  })

  it('la versión vigente de una serie editada cuenta desde su vigencia', () => {
    // Vigente desde el lunes 14/12: sus clases son el 14 y el 16.
    const current = series({ effectiveFrom: uy('2026-12-14') })
    expect(planRemoval(current, new Set(), uy('2026-12-17', '15:00'))).toEqual({
      mode: 'END',
      endsOn: '2026-12-17',
      pastOccurrences: 2,
    })
  })

  it('un día suspendido no cuenta como clase dada', () => {
    const suspended = new Set([uy('2026-12-16', '10:00').toISOString()])
    expect(planRemoval(series(), suspended, uy('2026-12-17', '15:00')).pastOccurrences).toBe(83)
  })

  it('si todos los días que pasaron estaban suspendidos, se cancela entera', () => {
    const fresh = series({ startDate: uy('2026-12-14', '10:00'), startTime: uy('2026-12-14', '10:00') })
    const suspended = new Set([uy('2026-12-14', '10:00').toISOString(), uy('2026-12-16', '10:00').toISOString()])
    expect(planRemoval(fresh, suspended, uy('2026-12-17', '15:00')).mode).toBe('CANCEL')
  })

  it('una clase de hoy suspendida no hace terminar la serie ayer', () => {
    const suspended = new Set([uy('2026-12-16', '10:00').toISOString()])
    expect(planRemoval(series(), suspended, uy('2026-12-16', '08:00')).endsOn).toBe('2026-12-16')
  })
})

function txMock(current: Record<string, unknown> | null, claimed = 1) {
  const tx = {
    event: {
      findUnique: vi.fn().mockResolvedValue(current),
      updateMany: vi.fn().mockResolvedValueOnce({ count: claimed }).mockResolvedValue({ count: 2 }),
      create: vi.fn().mockResolvedValue({ id: 'ev-future' }),
      update: vi.fn().mockResolvedValue({}),
    },
    substitution: {
      findMany: vi.fn().mockResolvedValue([
        { id: 'sub-1', eventId: 'ev-1', date: uy('2026-12-21'), originalTeacherUserId: 't1' },
      ]),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    attendance: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) },
  }
  const db = { $transaction: vi.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)) }
  return { tx, db: db as never }
}

const fullRow = {
  id: 'ev-1',
  title: 'Matemática 3°A',
  description: 'Aula 4',
  type: 'CLASE',
  status: 'SCHEDULED',
  startDate: uy('2026-03-02', '10:00'),
  endDate: null,
  startTime: uy('2026-03-02', '10:00'),
  endTime: uy('2026-03-02', '11:00'),
  location: 'Aula 4',
  userId: 'adm',
  assignedUserId: 't1',
  schoolYearId: 'sy-2026',
  courseOfferingId: 'off-1',
  orientationId: null,
  courseOrientationId: null,
  subjectId: 'sub-mat',
  recurrenceType: 'WEEKLY',
  recurrenceEnd: new Date('2026-12-16T02:59:59.999Z'),
  isRecurring: true,
  daysOfWeek: [1, 3],
  parentEventId: null,
  effectiveFrom: null,
  effectiveUntil: null,
  supersededById: null,
  revisionOf: null,
}

describe('endSeries', () => {
  const plan = { mode: 'END' as const, endsOn: '2026-12-17', pastOccurrences: 84 }
  const cutEnd = new Date('2026-12-18T02:59:59.999Z')

  it('corta la serie hoy y pasa lo que viene a una versión cancelada', async () => {
    const { tx, db } = txMock(fullRow)
    const result = await endSeries(db, 'ev-1', plan, { note: 'Cancelado: renuncia' })

    expect(tx.event.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: 'ev-1', supersededById: null, status: { not: 'CANCELLED' } },
      data: { recurrenceEnd: cutEnd },
    })
    const created = tx.event.create.mock.calls[0][0].data
    expect(created).toMatchObject({
      title: 'Matemática 3°A',
      status: 'CANCELLED',
      description: 'Aula 4\n\nCancelado: renuncia',
      assignedUserId: 't1',
      courseOfferingId: 'off-1',
      subjectId: 'sub-mat',
      daysOfWeek: [1, 3],
      revisionOf: 'ev-1',
      // Desde mañana, hasta donde terminaba la serie.
      effectiveFrom: uy('2026-12-18'),
      recurrenceEnd: fullRow.recurrenceEnd,
      effectiveUntil: fullRow.recurrenceEnd,
    })
    // La versión vieja llega hasta hoy y apunta a la nueva.
    expect(tx.event.update).toHaveBeenCalledWith({
      where: { id: 'ev-1' },
      data: { effectiveUntil: uy('2026-12-17'), supersededById: 'ev-future' },
    })
    // Los cambios de un día de mañana en adelante se cancelan.
    expect(tx.event.updateMany).toHaveBeenNthCalledWith(2, {
      where: { parentEventId: 'ev-1', startDate: { gt: cutEnd }, status: { not: 'CANCELLED' } },
      data: { status: 'CANCELLED' },
    })
    // Las suplencias de mañana en adelante se borran, con la marca "suplido" del titular.
    expect(tx.substitution.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: 'ev-1', date: { gt: cutEnd } } }),
    )
    expect(tx.attendance.deleteMany).toHaveBeenCalledWith({
      where: { userId: 't1', eventId: 'ev-1', date: uy('2026-12-21'), type: 'CHECK_IN', status: 'SUBSTITUTED' },
    })
    expect(tx.substitution.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['sub-1'] } } })
    expect(result).toEqual({ futureVersionId: 'ev-future', exceptionsCancelled: 2, substitutionsRemoved: 1 })
  })

  it('una versión de una serie editada sigue en la misma familia', async () => {
    const { tx, db } = txMock({ ...fullRow, id: 'ev-1', revisionOf: 'ev-root', effectiveFrom: uy('2026-09-01') })
    await endSeries(db, 'ev-1', plan)
    expect(tx.event.create.mock.calls[0][0].data.revisionOf).toBe('ev-root')
    expect(tx.event.create.mock.calls[0][0].data.description).toBe('Aula 4')
  })

  it('si la serie cambió mientras tanto, no hace nada', async () => {
    const { tx, db } = txMock(fullRow, 0)
    await expect(endSeries(db, 'ev-1', plan)).rejects.toBeInstanceOf(SeriesChangedError)
    expect(tx.event.create).not.toHaveBeenCalled()
  })

  it('sólo corta con un plan END', async () => {
    const { db } = txMock(fullRow)
    await expect(endSeries(db, 'ev-1', { mode: 'CANCEL', endsOn: null, pastOccurrences: 0 })).rejects.toThrow()
  })
})

describe('previewRemovals', () => {
  it('dice qué pasa con cada una y cuenta las suplencias que se borran', async () => {
    const db = {
      event: {
        findMany: vi.fn().mockResolvedValue([{ parentEventId: 'ev-1', startDate: uy('2026-12-16', '10:00') }]),
      },
      substitution: {
        findMany: vi.fn().mockResolvedValue([
          // Hoy: queda (la serie termina hoy).
          { eventId: 'ev-1', date: uy('2026-12-17') },
          { eventId: 'ev-1', date: uy('2026-12-21') },
          { eventId: 'ev-1', date: uy('2026-12-23') },
        ]),
      },
    }
    const now = uy('2026-12-17', '15:00')
    const items = await previewRemovals(
      db as never,
      [
        { ...series(), title: 'Matemática' },
        { ...single(uy('2026-12-10', '10:00')), id: 'ev-2', title: 'Reunión' },
        { ...single(uy('2026-12-20', '10:00')), id: 'ev-3', title: 'Acto', status: 'CANCELLED' },
      ],
      now,
    )
    expect(items).toEqual([
      {
        id: 'ev-1',
        title: 'Matemática',
        isRecurring: true,
        alreadyCancelled: false,
        mode: 'END',
        endsOn: '2026-12-17',
        // El miércoles 16 estaba suspendido.
        pastOccurrences: 83,
        futureSubstitutions: 2,
      },
      { id: 'ev-2', title: 'Reunión', isRecurring: false, alreadyCancelled: false, mode: 'CANCEL_PAST', endsOn: null, pastOccurrences: 1, futureSubstitutions: 0 },
      { id: 'ev-3', title: 'Acto', isRecurring: false, alreadyCancelled: true, mode: 'CANCEL', endsOn: null, pastOccurrences: 0, futureSubstitutions: 0 },
    ])
    expect(db.event.findMany).toHaveBeenCalledWith({
      where: { parentEventId: { in: ['ev-1'] }, status: 'CANCELLED' },
      select: { parentEventId: true, startDate: true },
    })
  })

  it('sin series no consulta días suspendidos ni suplencias', async () => {
    const db = { event: { findMany: vi.fn() }, substitution: { findMany: vi.fn() } }
    await previewRemovals(db as never, [{ ...single(uy('2026-12-20', '10:00')), title: 'Acto' }], uy('2026-12-17', '15:00'))
    expect(db.event.findMany).not.toHaveBeenCalled()
    expect(db.substitution.findMany).not.toHaveBeenCalled()
  })
})
