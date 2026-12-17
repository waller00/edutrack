import { describe, it, expect, beforeEach, vi } from 'vitest'

type Row = { id: string; date: Date; type: string; reason: string; notes: string | null; schoolYearId: string | null }

/** Una tabla chica en memoria: lo que importa es qué filas quedan. */
const { table, prismaMock } = vi.hoisted(() => {
  const table: { rows: any[] } = { rows: [] }
  const inWindow = (row: any, where: any) => row.date >= where.date.gte && row.date < where.date.lt
  const byId = (row: any, where: any) => where.id.in.includes(row.id)
  const nonWorkingDay = {
    findMany: vi.fn(async ({ where }: any) =>
      table.rows.filter((row) => inWindow(row, where)).sort((a, b) => a.date.getTime() - b.date.getTime()),
    ),
    deleteMany: vi.fn(async ({ where }: any) => {
      const before = table.rows.length
      table.rows = table.rows.filter((row) => !byId(row, where))
      return { count: before - table.rows.length }
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      table.rows = table.rows.map((row) => (byId(row, where) ? { ...row, ...data } : row))
    }),
    createMany: vi.fn(async ({ data }: any) => {
      table.rows.push(...data)
    }),
  }
  const prismaMock: any = { $queryRaw: vi.fn(), nonWorkingDay }
  prismaMock.$transaction = vi.fn(async (fn: any) => fn(prismaMock))
  return { table, prismaMock }
})
vi.mock('../db/prisma.js', () => ({ prisma: prismaMock }))
vi.mock('@prisma/client', () => ({
  Prisma: { sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }) },
}))

import {
  deleteNonWorkingDays,
  findNonWorkingDayForDate,
  findNonWorkingDayForInstant,
  isNonWorkingDate,
  loadNonWorkingYmds,
  saveNonWorkingRange,
  utcDay,
} from './non-working-days.js'

const row = (ymd: string, over: Partial<Row> = {}, hour = '00'): Row => ({
  id: `r-${ymd}`,
  date: new Date(`${ymd}T${hour}:00:00.000Z`),
  type: 'NON_WORKING_DAY',
  reason: 'Vacaciones de julio',
  notes: null,
  schoolYearId: null,
  ...over,
})
const marked = () =>
  [...table.rows].sort((a, b) => a.date.getTime() - b.date.getTime()).map((r) => `${r.date.toISOString().slice(0, 10)} ${r.reason}`)

beforeEach(() => {
  vi.clearAllMocks()
  table.rows = []
})

describe('un día', () => {
  it('utcDay: trunca a medianoche UTC', () => {
    expect(utcDay(new Date('2026-06-08T15:30:45.123Z')).toISOString()).toBe('2026-06-08T00:00:00.000Z')
  })

  it('findNonWorkingDayForDate: devuelve la fila o null', async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([
      { id: 'n1', date: new Date('2026-06-08'), type: 'HOLIDAY', reason: 'Feriado', notes: null },
    ])
    expect((await findNonWorkingDayForDate(new Date('2026-06-08')))?.id).toBe('n1')

    prismaMock.$queryRaw.mockResolvedValueOnce([])
    expect(await findNonWorkingDayForDate(new Date('2026-06-08'))).toBeNull()
  })

  it('findNonWorkingDayForDate: busca en las 24 horas del día (hay filas a las 00:00 y a las 03:00 UTC)', async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([])
    await findNonWorkingDayForDate(new Date('2026-06-08T00:00:00.000Z'))
    const [from, to] = prismaMock.$queryRaw.mock.calls[0][0].values as Date[]
    expect([from!.toISOString(), to!.toISOString()]).toEqual(['2026-06-08T00:00:00.000Z', '2026-06-09T00:00:00.000Z'])
  })

  it('findNonWorkingDayForDate: si el query falla, el error se propaga (no se toma como día hábil)', async () => {
    prismaMock.$queryRaw.mockRejectedValueOnce(new Error('db down'))
    await expect(findNonWorkingDayForDate(new Date('2026-06-08'))).rejects.toThrow('db down')
  })

  it('findNonWorkingDayForInstant: una clase nocturna mira el feriado de SU día, no el de mañana', async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([])
    // 21:30 del 7 de junio en Uruguay = 00:30 UTC del 8.
    await findNonWorkingDayForInstant(new Date('2026-06-08T00:30:00.000Z'))
    const day = prismaMock.$queryRaw.mock.calls[0][0].values[0] as Date
    expect(day.toISOString()).toBe('2026-06-07T00:00:00.000Z')
  })

  it('isNonWorkingDate: refleja si hay fila', async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([{ id: 'n1' }])
    expect(await isNonWorkingDate(new Date('2026-06-08'))).toBe(true)
    prismaMock.$queryRaw.mockResolvedValueOnce([])
    expect(await isNonWorkingDate(new Date('2026-06-08'))).toBe(false)
  })
})

describe('loadNonWorkingYmds', () => {
  it('los dos extremos enteros, y cada fila cierra sólo su día', async () => {
    table.rows = [row('2026-06-28'), row('2026-06-29'), row('2026-07-03', {}, '03'), row('2026-07-04')]
    expect([...(await loadNonWorkingYmds('2026-06-29', '2026-07-03'))]).toEqual(['2026-06-29', '2026-07-03'])
  })
})

describe('saveNonWorkingRange', () => {
  const RANGE = { from: '2026-12-30', to: '2027-01-02', type: 'NON_WORKING_DAY' as const, reason: '  Fin de año ' }

  it('marca todos los días del período, también de un año al otro y el fin de semana', async () => {
    const saved = await saveNonWorkingRange({ ...RANGE, notes: '  ', schoolYearId: 'sy' })
    expect(saved).toMatchObject({ from: '2026-12-30', to: '2027-01-02', days: 4 })
    expect(saved.ids).toHaveLength(4)
    expect(marked()).toEqual(['2026-12-30 Fin de año', '2026-12-31 Fin de año', '2027-01-01 Fin de año', '2027-01-02 Fin de año'])
    expect(table.rows[0]).toMatchObject({ date: new Date('2026-12-30T00:00:00.000Z'), notes: null, schoolYearId: 'sy' })
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1)
  })

  it('un solo día es un período de un día', async () => {
    expect(await saveNonWorkingRange({ ...RANGE, to: RANGE.from })).toMatchObject({ days: 1 })
  })

  it('un día ya marcado a las 03:00 no se duplica: se completa el período alrededor', async () => {
    table.rows = [row('2026-06-29', {}, '03'), row('2026-07-01', {}, '03')]
    const saved = await saveNonWorkingRange({ from: '2026-06-29', to: '2026-07-01', type: 'NON_WORKING_DAY', reason: 'Vacaciones de julio' })
    expect(marked()).toEqual(['2026-06-29 Vacaciones de julio', '2026-06-30 Vacaciones de julio', '2026-07-01 Vacaciones de julio'])
    expect(saved.ids).toEqual(expect.arrayContaining(['r-2026-06-29', 'r-2026-07-01']))
  })

  it('un feriado con otro motivo no se pisa en silencio: avisa cuál es y no guarda nada', async () => {
    table.rows = [
      row('2026-07-18', { reason: 'Jura de la Constitución', type: 'HOLIDAY' }),
      row('2026-07-21', { reason: 'Paro' }),
      row('2026-07-22', { reason: 'Paro' }),
    ]
    const range = { from: '2026-07-17', to: '2026-07-22', type: 'NON_WORKING_DAY' as const, reason: 'Vacaciones' }
    await expect(saveNonWorkingRange(range)).rejects.toMatchObject({
      statusCode: 409,
      code: 'DAYS_ALREADY_MARKED',
      message: 'En esas fechas ya está marcado «Jura de la Constitución» (18/07/2026), «Paro» (21/07/2026 al 22/07/2026).',
    })
    expect(table.rows).toHaveLength(3)

    await saveNonWorkingRange({ ...range, replace: true })
    expect(table.rows).toHaveLength(6)
    expect(new Set(table.rows.map((r) => `${r.type} ${r.reason}`))).toEqual(new Set(['NON_WORKING_DAY Vacaciones']))
  })

  it('editar un período: los días que quedan afuera se borran y los nuevos se agregan', async () => {
    table.rows = [row('2026-06-29'), row('2026-06-30'), row('2026-07-01'), row('2026-08-25', { reason: 'Feriado' })]
    await saveNonWorkingRange({
      from: '2026-06-30',
      to: '2026-07-02',
      type: 'NON_WORKING_DAY',
      reason: 'Vacaciones de invierno',
      editingIds: ['r-2026-06-29', 'r-2026-06-30', 'r-2026-07-01'],
    })
    expect(marked()).toEqual([
      '2026-06-30 Vacaciones de invierno',
      '2026-07-01 Vacaciones de invierno',
      '2026-07-02 Vacaciones de invierno',
      '2026-08-25 Feriado',
    ])
  })

  it('fechas al revés o un período de años no se guardan', async () => {
    await expect(saveNonWorkingRange({ ...RANGE, from: '2026-07-10', to: '2026-07-01' })).rejects.toMatchObject({ code: 'INVALID_RANGE' })
    await expect(saveNonWorkingRange({ ...RANGE, from: '2026-07-01', to: '2036-07-10' })).rejects.toMatchObject({ code: 'RANGE_TOO_LONG' })
    expect(prismaMock.$transaction).not.toHaveBeenCalled()
  })
})

it('deleteNonWorkingDays: borra el período entero y deja el resto', async () => {
  table.rows = [row('2026-06-29'), row('2026-06-30'), row('2026-08-25')]
  expect(await deleteNonWorkingDays(['r-2026-06-29', 'r-2026-06-30'])).toBe(2)
  expect(marked()).toEqual(['2026-08-25 Vacaciones de julio'])
})
