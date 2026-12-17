import { describe, it, expect, beforeEach, vi } from 'vitest'
import request from 'supertest'
import express from 'express'
import cookieParser from 'cookie-parser'
import { signAccessToken } from '../test-utils/bearer-token.js'

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    $transaction: vi.fn(async (cb: any) => cb(prismaMock)),
    course: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), findUnique: vi.fn(), update: vi.fn(), count: vi.fn() },
    courseOffering: { findFirst: vi.fn(), update: vi.fn(), upsert: vi.fn() },
    subject: { findMany: vi.fn(), create: vi.fn(), findFirst: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
    subjectCourseAssignment: { create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findMany: vi.fn() },
    orientation: { update: vi.fn(), delete: vi.fn() },
    courseOrientation: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn(), delete: vi.fn() },
    event: { count: vi.fn() },
    gradeBook: { count: vi.fn() },
    studentEnrollment: { count: vi.fn() },
    studentAttendanceSession: { count: vi.fn() },
  },
}))

vi.mock('../db/prisma.js', () => ({ prisma: prismaMock }))
vi.mock('../services/school-year-service.js', () => ({
  getActiveSchoolYearId: vi.fn().mockResolvedValue('sy-default'),
  resolveSchoolYearIdForList: vi.fn().mockResolvedValue('sy-default'),
  ensureCourseOffering: vi.fn().mockResolvedValue({ id: 'off-1', courseId: '00000000-0000-4000-8000-0000000000c1', schoolYearId: 'sy-default', isActive: true }),
}))

import coursesRoutes from './courses.js'

function app() {
  const a = express()
  a.use(express.json())
  a.use(cookieParser())
  a.use('/courses', coursesRoutes)
  return a
}

const courseId = '00000000-0000-4000-8000-0000000000c1'
const subjectId = '00000000-0000-4000-8000-0000000000a1'

describe('courses / subjects', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.course.findUnique.mockResolvedValue({ id: courseId, level: 'EMS' })
    prismaMock.courseOffering.findFirst.mockResolvedValue({ id: 'off-1', courseId, schoolYearId: 'sy-default' })
    prismaMock.subjectCourseAssignment.create.mockResolvedValue({ id: 'as-1' })
    prismaMock.subjectCourseAssignment.findMany.mockResolvedValue([])
  })

  it('GET /courses/:id/subjects 404 si curso no visible', async () => {
    prismaMock.course.findFirst.mockResolvedValueOnce(null)
    const tok = signAccessToken({ sub: 'a', email: 'a@a.com', role: 'ADMIN' })
    const res = await request(app())
      .get(`/courses/${courseId}/subjects`)
      .set('Authorization', `Bearer ${tok}`)
    expect(res.status).toBe(404)
  })

  it('GET /courses/:id/subjects lista', async () => {
    prismaMock.course.findFirst.mockResolvedValueOnce({ id: courseId })
    prismaMock.subject.findMany.mockResolvedValueOnce([
      { id: subjectId, name: 'Matemática', code: 'MAT', description: null, sortOrder: 0, isActive: true, courseId },
    ])
    const tok = signAccessToken({ sub: 's', email: 's@s.com', role: 'SECRETARIA' })
    const res = await request(app())
      .get(`/courses/${courseId}/subjects?schoolYearId=${'sy-default'}`)
      .set('Authorization', `Bearer ${tok}`)
    expect(res.status).toBe(200)
    expect(Array.isArray(res.body)).toBe(true)
    expect(res.body[0].name).toBe('Matemática')
  })

  it('la lista de gestión dice en cuántos cursos más está cada asignatura (el nombre es del catálogo)', async () => {
    prismaMock.course.findFirst.mockResolvedValueOnce({ id: courseId })
    prismaMock.subject.findMany.mockResolvedValueOnce([
      { id: subjectId, name: 'Matemática', code: 'MAT', description: null, sortOrder: 0, isActive: true, courseId: null, courseAssignments: [] },
    ])
    prismaMock.subjectCourseAssignment.findMany.mockResolvedValueOnce([
      { subjectId, courseId, level: null },
      { subjectId, courseId: 'curso-b', level: null },
      // Otro ciclo del mismo curso B: cuenta una vez.
      { subjectId, courseId: 'curso-b', level: null },
      { subjectId, courseId: 'curso-c', level: null },
      { subjectId, courseId: null, level: 'EMS' },
    ])
    const tok = signAccessToken({ sub: 'a', email: 'a@a.com', role: 'ADMIN' })
    const res = await request(app())
      .get(`/courses/${courseId}/subjects?all=1&includeNotOffered=1`)
      .set('Authorization', `Bearer ${tok}`)
    expect(res.status).toBe(200)
    expect(res.body[0]).toMatchObject({ name: 'Matemática', otherCourses: 3 })
  })

  it('Dirección lee los cursos y sus orientaciones para la matrícula, no el resto del catálogo', async () => {
    // No tiene el módulo Cursos, pero gestiona estudiantes: el curso y la orientación de cada uno.
    prismaMock.course.findMany.mockResolvedValueOnce([{ id: courseId, name: '7.º', isActive: true, offerings: [] }])
    prismaMock.course.findFirst.mockResolvedValueOnce({ id: courseId })
    prismaMock.courseOrientation.findMany.mockResolvedValueOnce([])
    const tok = signAccessToken({ sub: 'd', email: 'd@d.com', role: 'DIRECCION' })
    expect((await request(app()).get('/courses').set('Authorization', `Bearer ${tok}`)).status).toBe(200)
    const orientations = await request(app()).get(`/courses/${courseId}/orientations`).set('Authorization', `Bearer ${tok}`)
    expect(orientations.status).toBe(200)
    for (const path of [`/courses/${courseId}/subjects`, '/courses/orientations']) {
      const res = await request(app()).get(path).set('Authorization', `Bearer ${tok}`)
      expect(res.status, path).toBe(403)
    }
  })

  it('quien gestiona cursos sin ser ADMIN (Secretaría) elige el ciclo y ve lo inactivo', async () => {
    const { resolveSchoolYearIdForList } = await import('../services/school-year-service.js')
    prismaMock.course.findMany.mockResolvedValueOnce([])
    const tok = signAccessToken({ sub: 's', email: 's@s.com', role: 'SECRETARIA' })
    const res = await request(app())
      .get('/courses?all=1&includeNotOffered=1&schoolYearId=sy-2025')
      .set('Authorization', `Bearer ${tok}`)
    expect(res.status).toBe(200)
    expect(vi.mocked(resolveSchoolYearIdForList)).toHaveBeenCalledWith(
      prismaMock,
      expect.objectContaining({ institutionWide: true, requestedSchoolYearId: 'sy-2025' }),
    )
    // `all=1` e `includeNotOffered=1`: sin filtrar por activo ni por oferta del ciclo.
    expect(prismaMock.course.findMany.mock.calls[0][0].where).toEqual({})
  })

  it('el docente no lee el catálogo de cursos', async () => {
    const tok = signAccessToken({ sub: 't', email: 't@t.com', role: 'TEACHER' })
    for (const path of ['/courses', `/courses/${courseId}/subjects`, `/courses/${courseId}/orientations`]) {
      const res = await request(app()).get(path).set('Authorization', `Bearer ${tok}`)
      expect(res.status, path).toBe(403)
    }
    expect(prismaMock.subject.findMany).not.toHaveBeenCalled()
  })

  it('POST /courses/:id/subjects ADMIN crea', async () => {
    prismaMock.course.findFirst.mockResolvedValue({ id: courseId })
    prismaMock.subject.create.mockResolvedValue({
      id: subjectId,
      name: 'Historia',
      code: null,
      description: null,
      sortOrder: 1,
      isActive: true,
      courseId,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const tok = signAccessToken({ sub: 'a', email: 'a@a.com', role: 'ADMIN' })
    const res = await request(app())
      .post(`/courses/${courseId}/subjects`)
      .set('Authorization', `Bearer ${tok}`)
      .send({ name: 'Historia', sortOrder: 1 })
    expect(res.status).toBe(201)
    expect(res.body.name).toBe('Historia')
  })

  it('POST /courses/:id/subjects 403 TEACHER', async () => {
    prismaMock.course.findFirst.mockResolvedValue({ id: courseId })
    const tok = signAccessToken({ sub: 't', email: 't@t.com', role: 'TEACHER' })
    const res = await request(app())
      .post(`/courses/${courseId}/subjects`)
      .set('Authorization', `Bearer ${tok}`)
      .send({ name: 'X' })
    expect(res.status).toBe(403)
    expect(prismaMock.subject.create).not.toHaveBeenCalled()
  })

  /** Filas de la asignatura: este curso en 2026 (el ciclo pedido) y en 2025, otro curso y todo el nivel. */
  const rows = [
    { id: '00000000-0000-4000-8000-000000002025', courseId, level: null, orientationId: null, schoolYearId: 'sy-2025' },
    { id: '00000000-0000-4000-8000-000000002026', courseId, level: null, orientationId: null, schoolYearId: 'sy-default' },
    { id: '00000000-0000-4000-8000-0000000000e5', courseId: null, level: 'EMS', orientationId: null, schoolYearId: 'sy-default' },
  ]
  const admin = () => signAccessToken({ sub: 'a', email: 'a@a.com', role: 'ADMIN' })

  function subjectFound() {
    prismaMock.course.findFirst.mockResolvedValue({ id: courseId })
    prismaMock.subject.findFirst.mockResolvedValue({ id: subjectId, courseId: null })
    prismaMock.subject.update.mockResolvedValue({ id: subjectId, name: 'Historia del Arte', courseId: null })
    prismaMock.subjectCourseAssignment.findMany.mockResolvedValue(rows)
  }

  it('PUT /courses/:id/subjects/:sid ADMIN: el nombre es del catálogo, el estado y el orden del plan del curso', async () => {
    subjectFound()
    const res = await request(app())
      .put(`/courses/${courseId}/subjects/${subjectId}?assignmentId=00000000-0000-4000-8000-000000002026`)
      .set('Authorization', `Bearer ${admin()}`)
      .send({ name: 'Historia del Arte', code: 'HART', sortOrder: 2, isActive: false })
    expect(res.status).toBe(200)
    expect(res.body.assignmentId).toBe('00000000-0000-4000-8000-000000002026')
    // La asignatura del catálogo no se desactiva ni se reordena para todos.
    expect(prismaMock.subject.update.mock.calls[0][0].data).toEqual({ name: 'Historia del Arte', code: 'HART' })
    expect(prismaMock.subjectCourseAssignment.update).toHaveBeenCalledTimes(1)
    expect(prismaMock.subjectCourseAssignment.update).toHaveBeenCalledWith({
      where: { id: '00000000-0000-4000-8000-000000002026' },
      data: { sortOrder: 2, isActive: false, isOffered: false, visibleInFilters: false },
    })
  })

  it('PUT sólo con el nombre no toca ninguna asignación (antes reactivaba una cualquiera)', async () => {
    subjectFound()
    const res = await request(app())
      .put(`/courses/${courseId}/subjects/${subjectId}`)
      .set('Authorization', `Bearer ${admin()}`)
      .send({ name: 'Historia del Arte' })
    expect(res.status).toBe(200)
    expect(prismaMock.subjectCourseAssignment.update).not.toHaveBeenCalled()
  })

  it('PUT del estado de una asignatura de todo el nivel pide decirlo', async () => {
    subjectFound()
    prismaMock.course.count.mockResolvedValue(6)
    const res = await request(app())
      .put(`/courses/${courseId}/subjects/${subjectId}?assignmentId=00000000-0000-4000-8000-0000000000e5`)
      .set('Authorization', `Bearer ${admin()}`)
      .send({ isActive: false })
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ code: 'LEVEL_WIDE_SUBJECT', level: 'EMS', courses: 6 })
    expect(prismaMock.subjectCourseAssignment.update).not.toHaveBeenCalled()
  })

  it('DELETE /courses/:id/subjects/:sid ADMIN quita sólo la del curso en ese ciclo', async () => {
    subjectFound()
    const res = await request(app())
      .delete(`/courses/${courseId}/subjects/${subjectId}?assignmentId=00000000-0000-4000-8000-000000002026`)
      .set('Authorization', `Bearer ${admin()}`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, scope: 'COURSE' })
    expect(prismaMock.subjectCourseAssignment.update).toHaveBeenCalledWith({
      where: { id: '00000000-0000-4000-8000-000000002026' },
      data: { isActive: false, isOffered: false, visibleInFilters: false },
    })
    // Ni otro ciclo, ni todo el nivel, ni la asignatura del catálogo.
    expect(prismaMock.subjectCourseAssignment.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.subject.update).not.toHaveBeenCalled()
  })

  it('DELETE sin id elige la del curso en el ciclo pedido, no la del nivel ni la de otro ciclo', async () => {
    subjectFound()
    const res = await request(app())
      .delete(`/courses/${courseId}/subjects/${subjectId}`)
      .set('Authorization', `Bearer ${admin()}`)
    expect(res.status).toBe(200)
    expect(prismaMock.subjectCourseAssignment.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: '00000000-0000-4000-8000-000000002026' } }))
  })

  it('DELETE de una de todo el nivel: 409 si no se dice, y con alcance=nivel se quita', async () => {
    subjectFound()
    prismaMock.subjectCourseAssignment.findMany.mockResolvedValue([rows[2]])
    prismaMock.course.count.mockResolvedValue(6)
    const blocked = await request(app())
      .delete(`/courses/${courseId}/subjects/${subjectId}`)
      .set('Authorization', `Bearer ${admin()}`)
    expect(blocked.status).toBe(409)
    expect(blocked.body.message).toBe('Esta asignatura está en el plan de todo el nivel EMS (6 cursos): cambiarla desde un curso la cambia en todos.')
    expect(prismaMock.subjectCourseAssignment.update).not.toHaveBeenCalled()

    const done = await request(app())
      .delete(`/courses/${courseId}/subjects/${subjectId}?alcance=nivel`)
      .set('Authorization', `Bearer ${admin()}`)
    expect(done.status).toBe(200)
    expect(done.body.scope).toBe('LEVEL')
    expect(prismaMock.subjectCourseAssignment.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: '00000000-0000-4000-8000-0000000000e5' } }))
  })

  it('DELETE de una asignatura vieja del curso (sin asignaciones) la desactiva; de otro curso, 404', async () => {
    prismaMock.course.findFirst.mockResolvedValue({ id: courseId })
    prismaMock.subject.findFirst.mockResolvedValue({ id: subjectId, courseId })
    prismaMock.subject.update.mockResolvedValue({})
    const own = await request(app()).delete(`/courses/${courseId}/subjects/${subjectId}`).set('Authorization', `Bearer ${admin()}`)
    expect(own.status).toBe(200)
    expect(prismaMock.subject.update).toHaveBeenCalledWith({ where: { id: subjectId }, data: { isActive: false } })

    prismaMock.subject.findFirst.mockResolvedValue({ id: subjectId, courseId: 'otro-curso' })
    const other = await request(app()).delete(`/courses/${courseId}/subjects/${subjectId}`).set('Authorization', `Bearer ${admin()}`)
    expect(other.status).toBe(404)
  })
})

describe('borrar orientaciones', () => {
  const orientationId = '00000000-0000-4000-8000-0000000000a1'
  const hdr = () => ({
    Authorization: `Bearer ${signAccessToken({ sub: 'adm', id: 'adm', email: 'a@a.com', role: 'ADMIN' })}`,
  })

  beforeEach(() => {
    for (const counter of [
      prismaMock.event.count,
      prismaMock.gradeBook.count,
      prismaMock.studentEnrollment.count,
      prismaMock.studentAttendanceSession.count,
    ]) {
      counter.mockReset().mockResolvedValue(0)
    }
    prismaMock.courseOrientation.findMany.mockReset().mockResolvedValue([])
    prismaMock.orientation.update.mockReset().mockResolvedValue({})
    prismaMock.orientation.delete.mockReset().mockResolvedValue({})
  })

  it('en uso, se desactiva: borrarla convertía sus clases en tronco común', async () => {
    prismaMock.courseOrientation.findMany.mockResolvedValue([{ id: 'co-1' }])
    // La orientación no tiene uso directo, pero su orientación del curso tiene libretas.
    prismaMock.gradeBook.count.mockImplementation(async ({ where }: any) => (where.courseOrientationId === 'co-1' ? 2 : 0))

    const res = await request(app()).delete(`/courses/orientations/${orientationId}`).set(hdr())

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, deactivated: true })
    expect(prismaMock.orientation.update).toHaveBeenCalledWith({ where: { id: orientationId }, data: { isActive: false } })
    expect(prismaMock.orientation.delete).not.toHaveBeenCalled()
  })

  it('sin uso, se borra', async () => {
    const res = await request(app()).delete(`/courses/orientations/${orientationId}`).set(hdr())

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true })
    expect(prismaMock.orientation.delete).toHaveBeenCalledWith({ where: { id: orientationId } })
  })
})
