import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prismaMock, auditMock } = vi.hoisted(() => ({
  prismaMock: {
    studentEnrollment: { findFirst: vi.fn(), findMany: vi.fn() },
    studentAbsenceJustificationRange: { create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    studentAttendanceEntry: { findMany: vi.fn(), updateMany: vi.fn(), findUniqueOrThrow: vi.fn() },
    studentAttendanceJustification: { create: vi.fn() },
    $transaction: vi.fn(),
  },
  auditMock: { recordAuditEventNow: vi.fn(), recordAuditEvent: vi.fn() },
}))

vi.mock('../../db/prisma.js', () => ({ prisma: prismaMock }))
vi.mock('../audit-log.js', () => auditMock)

import {
  activeRangesFor,
  createJustificationRange,
  listJustificationRanges,
  rangeMatchesSearch,
  revokeJustificationRange,
  searchJustifiableStudents,
} from './justification-range.js'
import { studentMatchesSearch } from '../student-search.js'

const EBI_ENROLLMENT = { schoolYearId: 'sy-1', courseOffering: { course: { level: 'EBI' } } }
const BASE = { studentId: 'st-1', fromYmd: '2026-10-05', toYmd: '2026-10-07', reason: 'Viaje familiar', actorUserId: 'adscripta-1' }

beforeEach(() => {
  vi.clearAllMocks()
  prismaMock.$transaction.mockImplementation(async (cb: any) => cb(prismaMock))
  prismaMock.studentEnrollment.findFirst.mockResolvedValue(EBI_ENROLLMENT)
  prismaMock.studentAbsenceJustificationRange.create.mockResolvedValue({ id: 'range-1' })
  prismaMock.studentAttendanceEntry.findMany.mockResolvedValue([])
  prismaMock.studentAttendanceJustification.create.mockResolvedValue({ id: 'just-1' })
  prismaMock.studentAttendanceEntry.updateMany.mockResolvedValue({ count: 1 })
  prismaMock.studentAttendanceEntry.findUniqueOrThrow.mockResolvedValue({})
})

describe('createJustificationRange', () => {
  it('carga la licencia en el ciclo elegido y no toma otra matrícula del estudiante', async () => {
    await createJustificationRange({ ...BASE, schoolYearId: 'sy-1' })
    expect(prismaMock.studentEnrollment.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { studentId: BASE.studentId, enrollmentStatus: 'ACTIVE', schoolYearId: 'sy-1' },
    }))
  })
  it('exige motivo', async () => {
    await expect(createJustificationRange({ ...BASE, reason: '  ' })).rejects.toMatchObject({ code: 'REASON_REQUIRED' })
  })

  it('rechaza un rango invertido', async () => {
    await expect(
      createJustificationRange({ ...BASE, fromYmd: '2026-10-07', toYmd: '2026-10-05' }),
    ).rejects.toMatchObject({ code: 'INVALID_RANGE' })
  })

  it('vale para cualquier nivel: un justificativo de bachillerato también se carga', async () => {
    prismaMock.studentEnrollment.findFirst.mockResolvedValue({ schoolYearId: 'sy-1' })
    await createJustificationRange(BASE)
    expect(prismaMock.studentAbsenceJustificationRange.create).toHaveBeenCalled()
  })

  it('sin matrícula activa no hay a quién justificar', async () => {
    prismaMock.studentEnrollment.findFirst.mockResolvedValue(null)
    await expect(createJustificationRange(BASE)).rejects.toMatchObject({ code: 'NO_ENROLLMENT' })
  })

  it('previa: crea el rango aunque todavía no haya marcas', async () => {
    const result = await createJustificationRange(BASE)
    expect(result.justifiedCount).toBe(0)
    expect(prismaMock.studentAbsenceJustificationRange.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ studentId: 'st-1', schoolYearId: 'sy-1', fromYmd: '2026-10-05', toYmd: '2026-10-07' }),
    })
    expect(auditMock.recordAuditEventNow).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'STUDENT_ATTENDANCE_RANGE_JUSTIFIED', entityId: 'range-1' }),
    )
  })

  it('posterior: justifica sólo las ausencias ya marcadas dentro del rango', async () => {
    prismaMock.studentAttendanceEntry.findMany.mockResolvedValue([
      { id: 'e-1', note: null },
      { id: 'e-2', note: 'avisó' },
    ])

    const result = await createJustificationRange(BASE)

    // Las tardes y las presencias no se buscan: sólo ABSENT dentro del rango.
    expect(prismaMock.studentAttendanceEntry.findMany.mock.calls[0][0].where).toEqual({
      studentId: 'st-1',
      status: 'ABSENT',
      session: { schoolYearId: 'sy-1', occurrenceYmd: { gte: '2026-10-05', lte: '2026-10-07' } },
    })
    expect(result.justifiedCount).toBe(2)
    expect(prismaMock.studentAttendanceJustification.create).toHaveBeenCalledTimes(2)
    expect(prismaMock.studentAttendanceJustification.create.mock.calls[0][0].data).toMatchObject({
      entryId: 'e-1',
      rangeId: 'range-1',
      previousStatus: 'ABSENT',
      newStatus: 'ABSENT_JUSTIFIED',
      createdByUserId: 'adscripta-1',
    })
    expect(prismaMock.studentAttendanceEntry.updateMany).toHaveBeenCalledWith({
      where: { id: 'e-2', status: 'ABSENT' },
      data: expect.objectContaining({ status: 'ABSENT_JUSTIFIED' }),
    })
  })

  it('saltea la marca que el docente cambió entre la lectura y la justificación, sin frenar el rango', async () => {
    prismaMock.studentAttendanceEntry.findMany.mockResolvedValue([
      { id: 'e-1', note: null },
      { id: 'e-2', note: null },
    ])
    // e-1 ya no es ausencia (el docente marcó que vino): el update condicional no toca nada.
    prismaMock.studentAttendanceEntry.updateMany.mockResolvedValueOnce({ count: 0 })

    const result = await createJustificationRange(BASE)

    expect(result.justifiedCount).toBe(1)
    expect(prismaMock.studentAttendanceJustification.create).toHaveBeenCalledTimes(1)
    expect(prismaMock.studentAttendanceJustification.create.mock.calls[0][0].data).toMatchObject({ entryId: 'e-2' })
  })
})

describe('revokeJustificationRange', () => {
  it('deja de aplicar el rango sin tocar lo ya justificado', async () => {
    prismaMock.studentAbsenceJustificationRange.findUnique.mockResolvedValue({ id: 'range-1', revokedAt: null })
    prismaMock.studentAbsenceJustificationRange.update.mockResolvedValue({ id: 'range-1' })

    await revokeJustificationRange({ rangeId: 'range-1', actorUserId: 'direccion-1' })

    expect(prismaMock.studentAbsenceJustificationRange.update).toHaveBeenCalledWith({
      where: { id: 'range-1' },
      data: { revokedAt: expect.any(Date), revokedByUserId: 'direccion-1' },
    })
    expect(prismaMock.studentAttendanceEntry.updateMany).not.toHaveBeenCalled()
  })

  it('no revoca dos veces', async () => {
    prismaMock.studentAbsenceJustificationRange.findUnique.mockResolvedValue({ id: 'range-1', revokedAt: new Date() })
    await expect(revokeJustificationRange({ rangeId: 'range-1' })).rejects.toMatchObject({ code: 'ALREADY_REVOKED' })
  })

  it('404 si no existe', async () => {
    prismaMock.studentAbsenceJustificationRange.findUnique.mockResolvedValue(null)
    await expect(revokeJustificationRange({ rangeId: 'x' })).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('activeRangesFor', () => {
  it('busca sólo rangos vigentes que cubran el día', async () => {
    prismaMock.studentAbsenceJustificationRange.findMany.mockResolvedValue([
      { id: 'r-1', studentId: 'st-1', reason: 'Viaje', createdByUserId: 'u-1' },
      { id: 'r-2', studentId: 'st-1', reason: 'Otro', createdByUserId: 'u-2' },
    ])

    const ranges = await activeRangesFor(['st-1', 'st-2'], '2026-10-06')

    expect(prismaMock.studentAbsenceJustificationRange.findMany.mock.calls[0][0].where).toEqual({
      studentId: { in: ['st-1', 'st-2'] },
      revokedAt: null,
      fromYmd: { lte: '2026-10-06' },
      toYmd: { gte: '2026-10-06' },
    })
    // Si dos rangos se pisan, vale el primero: una sola justificación por marca.
    expect(ranges.get('st-1')).toEqual({ id: 'r-1', reason: 'Viaje', createdByUserId: 'u-1' })
    expect(ranges.has('st-2')).toBe(false)
  })

  it('sin estudiantes no consulta', async () => {
    expect((await activeRangesFor([], '2026-10-06')).size).toBe(0)
    expect(prismaMock.studentAbsenceJustificationRange.findMany).not.toHaveBeenCalled()
  })
})

describe('búsqueda por nombre, cédula o motivo', () => {
  const ana = { firstName: 'Ana', lastName: 'Pérez Núñez', documentId: '5.123.456-7' }

  it('sin tildes ni mayúsculas, cada palabra en cualquier orden', () => {
    expect(studentMatchesSearch(ana, 'perez ana')).toBe(true)
    expect(studentMatchesSearch(ana, 'NUNEZ')).toBe(true)
    expect(studentMatchesSearch(ana, 'ana gomez')).toBe(false)
    expect(studentMatchesSearch(ana, '  ')).toBe(true)
  })

  it('la cédula, con o sin puntos y guion', () => {
    expect(studentMatchesSearch(ana, '51234567')).toBe(true)
    expect(studentMatchesSearch(ana, '5.123.456')).toBe(true)
    expect(studentMatchesSearch(ana, '999')).toBe(false)
  })

  it('el justificativo también se busca por su motivo', () => {
    const range = { reason: 'Viaje familiar a Córdoba', student: ana }
    expect(rangeMatchesSearch(range, 'perez viaje')).toBe(true)
    expect(rangeMatchesSearch(range, 'cordoba')).toBe(true)
    expect(rangeMatchesSearch(range, 'duelo')).toBe(false)
  })
})

describe('listJustificationRanges', () => {
  const row = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    studentId: 'st-1',
    schoolYearId: 'sy-1',
    fromYmd: '2026-10-05',
    toYmd: '2026-10-07',
    reason: 'Licencia médica',
    notes: null,
    createdAt: new Date('2026-10-05T12:00:00.000Z'),
    revokedAt: null,
    student: {
      id: 'st-1',
      firstName: 'Ana',
      lastName: 'Pérez',
      documentId: '51234567',
      enrollments: [
        { schoolYearId: 'sy-0', courseOffering: { course: { name: '1.º BD' } } },
        { schoolYearId: 'sy-1', courseOffering: { course: { name: '2.º BD' } } },
      ],
    },
    ...overrides,
  })

  it('filtra en la consulta el ciclo, el período, el estado y el grupo', async () => {
    prismaMock.studentAbsenceJustificationRange.findMany.mockResolvedValue([])
    await listJustificationRanges({
      schoolYearId: 'sy-1',
      from: '2026-10-01',
      to: '2026-10-31',
      status: 'revoked',
      courseOfferingId: 'co-1',
    })
    const query = prismaMock.studentAbsenceJustificationRange.findMany.mock.calls[0][0]
    // Entra todo justificativo que cubra algún día del período, aunque empiece antes o termine después.
    expect(query.where).toEqual({
      AND: [
        { schoolYearId: 'sy-1' },
        { fromYmd: { lte: '2026-10-31' } },
        { toYmd: { gte: '2026-10-01' } },
        { revokedAt: { not: null } },
        { student: { enrollments: { some: { courseOfferingId: 'co-1' } } } },
      ],
    })
    expect(query.orderBy).toEqual([{ fromYmd: 'desc' }, { createdAt: 'desc' }])
  })

  it('activos son los que no se revocaron; sin filtros no acota nada', async () => {
    prismaMock.studentAbsenceJustificationRange.findMany.mockResolvedValue([])
    await listJustificationRanges({ status: 'active' })
    await listJustificationRanges({})
    expect(prismaMock.studentAbsenceJustificationRange.findMany.mock.calls[0][0].where).toEqual({ AND: [{ revokedAt: null }] })
    expect(prismaMock.studentAbsenceJustificationRange.findMany.mock.calls[1][0].where).toEqual({ AND: [] })
  })

  it('busca sin tildes y muestra el curso del ciclo del justificativo', async () => {
    prismaMock.studentAbsenceJustificationRange.findMany.mockResolvedValue([
      row('r-1'),
      row('r-2', { studentId: 'st-2', student: { id: 'st-2', firstName: 'Bruno', lastName: 'Díaz', documentId: null, enrollments: [] } }),
    ])
    const result = await listJustificationRanges({ schoolYearId: 'sy-1', q: 'perez' })
    expect(result.data).toEqual([
      expect.objectContaining({
        id: 'r-1',
        reason: 'Licencia médica',
        student: { id: 'st-1', firstName: 'Ana', lastName: 'Pérez', documentId: '51234567', courseName: '2.º BD' },
      }),
    ])
    expect(result.summary).toEqual({ total: 1, active: 1, revoked: 0 })
  })

  it('pagina lo que coincide y los totales son de todo el filtro', async () => {
    prismaMock.studentAbsenceJustificationRange.findMany.mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => row(`r-${i}`, { revokedAt: i < 2 ? new Date() : null })),
    )
    const result = await listJustificationRanges({ page: 2, pageSize: 2 })
    expect(result.data.map((r) => r.id)).toEqual(['r-2', 'r-3'])
    expect(result.pagination).toEqual({ page: 2, pageSize: 2, total: 5, totalPages: 3 })
    expect(result.summary).toEqual({ total: 5, active: 3, revoked: 2 })
  })

  it('una página que ya no existe devuelve la última', async () => {
    prismaMock.studentAbsenceJustificationRange.findMany.mockResolvedValue([row('r-1')])
    const result = await listJustificationRanges({ page: 4, pageSize: 50 })
    expect(result.pagination).toEqual({ page: 1, pageSize: 50, total: 1, totalPages: 1 })
    expect(result.data).toHaveLength(1)
  })
})

describe('searchJustifiableStudents', () => {
  const enrollment = (id: string, firstName: string, lastName: string, documentId: string | null) => ({
    courseOfferingId: 'co-7',
    student: { id, firstName, lastName, documentId },
    courseOffering: { course: { name: '7 EBI' } },
  })

  it('encuentra a Núñez escribiendo "nunez", y por cédula', async () => {
    prismaMock.studentEnrollment.findMany.mockResolvedValue([
      enrollment('st-1', 'Ana', 'Núñez', '51234567'),
      enrollment('st-2', 'Bruno', 'Díaz', '41234567'),
    ])
    expect(await searchJustifiableStudents({ q: 'nunez', schoolYearId: 'sy-1' })).toEqual([
      { id: 'st-1', firstName: 'Ana', lastName: 'Núñez', documentId: '51234567', courseOfferingId: 'co-7', courseName: '7 EBI' },
    ])
    expect((await searchJustifiableStudents({ q: '4.123', schoolYearId: 'sy-1' })).map((s) => s.id)).toEqual(['st-2'])
    expect(prismaMock.studentEnrollment.findMany.mock.calls[0][0].where).toEqual({ enrollmentStatus: 'ACTIVE', schoolYearId: 'sy-1' })
  })

  it('con texto devuelve hasta 20; sin texto, a todos con su grupo', async () => {
    prismaMock.studentEnrollment.findMany.mockResolvedValue(
      Array.from({ length: 25 }, (_, i) => enrollment(`st-${i}`, 'Ana', `García ${i}`, null)),
    )
    expect(await searchJustifiableStudents({ q: 'garcia' })).toHaveLength(20)
    const all = await searchJustifiableStudents({ q: '   ' })
    expect(all).toHaveLength(25)
    expect(all[0]).toMatchObject({ courseOfferingId: 'co-7', courseName: '7 EBI' })
  })
})
