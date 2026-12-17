import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  archiveSchoolYearGradeBooks,
  countOpenPeriods,
  historicalSummary,
  unarchiveSchoolYearGradeBooks,
} from './archive.js'

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    gradeBook: { count: vi.fn(), updateMany: vi.fn() },
    gradeBookPeriod: { count: vi.fn(), findMany: vi.fn() },
    periodGrade: { count: vi.fn() },
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
  prismaMock.gradeBook.count.mockResolvedValue(0)
  prismaMock.gradeBookPeriod.count.mockResolvedValue(0)
  prismaMock.gradeBookPeriod.findMany.mockResolvedValue([])
  prismaMock.gradeBook.updateMany.mockResolvedValue({ count: 0 })
})

describe('archiveSchoolYearGradeBooks', () => {
  it('archiva sólo las activas del ciclo', async () => {
    prismaMock.gradeBook.count.mockResolvedValueOnce(10).mockResolvedValueOnce(2)
    prismaMock.gradeBook.updateMany.mockResolvedValue({ count: 8 })

    const summary = await archiveSchoolYearGradeBooks('sy-1', prismaMock as any)

    expect(summary).toMatchObject({ archived: 8, alreadyArchived: 2 })
    expect(prismaMock.gradeBook.updateMany.mock.calls[0][0]).toEqual({
      where: { schoolYearId: 'sy-1', status: 'ACTIVE' },
      data: { status: 'ARCHIVED' },
    })
  })

  it('informa los períodos abiertos pero NO bloquea el cierre', async () => {
    // Un año lectivo termina en una fecha, no cuando el último docente completó su libreta.
    prismaMock.gradeBookPeriod.count.mockResolvedValue(5)
    prismaMock.gradeBook.updateMany.mockResolvedValue({ count: 3 })

    const summary = await archiveSchoolYearGradeBooks('sy-1', prismaMock as any)

    expect(summary.openPeriods).toBe(5)
    expect(summary.archived).toBe(3)
  })

  it('reejecutar no vuelve a archivar lo ya archivado', async () => {
    prismaMock.gradeBook.count.mockResolvedValueOnce(4).mockResolvedValueOnce(4)
    prismaMock.gradeBook.updateMany.mockResolvedValue({ count: 0 })

    const summary = await archiveSchoolYearGradeBooks('sy-1', prismaMock as any)
    expect(summary).toMatchObject({ archived: 0, alreadyArchived: 4 })
  })

  it('un ciclo sin libretas no rompe', async () => {
    const summary = await archiveSchoolYearGradeBooks('sy-1', prismaMock as any)
    expect(summary).toMatchObject({ archived: 0, alreadyArchived: 0, openPeriods: 0 })
  })
})

describe('countOpenPeriods', () => {
  it('cuenta lo que no está cerrado, incluidos los reabiertos', async () => {
    prismaMock.gradeBookPeriod.count.mockResolvedValue(3)
    expect(await countOpenPeriods('sy-1', prismaMock as any)).toBe(3)
    expect(prismaMock.gradeBookPeriod.count.mock.calls[0][0].where.status).toEqual({ not: 'CLOSED' })
  })
})

describe('unarchiveSchoolYearGradeBooks', () => {
  it('devuelve las libretas a activo', async () => {
    prismaMock.gradeBook.updateMany.mockResolvedValue({ count: 7 })
    const result = await unarchiveSchoolYearGradeBooks('sy-1', prismaMock as any)

    expect(result.restored).toBe(7)
    expect(prismaMock.gradeBook.updateMany.mock.calls[0][0]).toEqual({
      where: { schoolYearId: 'sy-1', status: 'ARCHIVED' },
      data: { status: 'ACTIVE' },
    })
  })

  it('reabrir el ciclo NO reabre los períodos', async () => {
    // Cada período conserva su estado y su historial de visado.
    prismaMock.gradeBook.updateMany.mockResolvedValue({ count: 7 })
    await unarchiveSchoolYearGradeBooks('sy-1', prismaMock as any)
    expect(prismaMock.gradeBookPeriod.count).not.toHaveBeenCalled()
  })
})

describe('historicalSummary', () => {
  const visado = (iso: string) => ({ section: 'ALL', status: 'ENDORSED', occurredAt: new Date(iso) })
  const cerrado = (iso: string, endorsements: object[]) => ({ status: 'CLOSED', closedAt: new Date(iso), endorsements })

  it('resume la actividad del ciclo', async () => {
    prismaMock.gradeBook.count.mockResolvedValue(12)
    prismaMock.gradeBookPeriod.count.mockResolvedValue(30)
    prismaMock.gradeBookPeriod.findMany.mockResolvedValue([cerrado('2026-06-01T12:00:00Z', [visado('2026-06-03T12:00:00Z')])])
    prismaMock.periodGrade.count.mockResolvedValue(400)

    expect(await historicalSummary('sy-1', prismaMock as any)).toEqual({
      gradeBooks: 12,
      closedPeriods: 30,
      endorsedPeriods: 1,
      periodGrades: 400,
    })
  })

  it('cuenta períodos visados, no visados: uno visado dos veces es uno, y uno vuelto a cerrar sin revisar no cuenta', async () => {
    prismaMock.gradeBookPeriod.findMany.mockResolvedValue([
      cerrado('2026-06-10T12:00:00Z', [visado('2026-06-03T12:00:00Z'), visado('2026-06-12T12:00:00Z')]),
      cerrado('2026-06-10T12:00:00Z', [visado('2026-06-03T12:00:00Z')]),
    ])
    expect((await historicalSummary('sy-1', prismaMock as any)).endorsedPeriods).toBe(1)
    // Sólo los que tienen un visado del período completo, no los de una sección.
    expect(prismaMock.gradeBookPeriod.findMany.mock.calls[0][0].where).toMatchObject({
      status: 'CLOSED',
      endorsements: { some: { section: 'ALL', status: 'ENDORSED' } },
    })
  })
})
