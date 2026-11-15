import { prisma } from '../../db/prisma.js'
import { resolveMoodleAcademicScope } from '../../integrations/moodle/scope.js'
import { findActiveCourseOffering } from '../school-year-service.js'

/**
 * ¿La libreta de esta clase ya es de otro docente?
 *
 * Una libreta es `(ciclo, oferta, orientación, asignatura)` y su titular sale de los eventos de
 * clase (`provision.ts`): una clase nueva del mismo grupo y asignatura con otro docente le pasa la
 * libreta entera al nuevo en la próxima provisión. Al crear la clase, la pantalla lo pregunta antes
 * (reemplazar o cubrir como suplencia).
 */

export type GradeBookOwner = {
  gradeBookId: string
  teacherUserId: string
  teacherName: string
  subjectName: string
  courseName: string
}

export type ScopeOwnerInput = {
  schoolYearId: string
  courseId: string
  subjectId: string
  orientationId?: string | null
  courseOrientationId?: string | null
  /** El docente de la clase nueva: si ya es el titular, no hay nada que preguntar. */
  teacherUserId?: string | null
}

const nameOf = (u: { name: string | null; firstName: string | null; lastName: string | null; email: string }) =>
  u.name || [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email

/** La orientación del curso, igual que la resuelve `POST /events`. */
async function resolveCourseOrientationId(input: ScopeOwnerInput): Promise<string | null> {
  if (input.courseOrientationId) return input.courseOrientationId
  if (!input.orientationId) return null
  const co = await prisma.courseOrientation.findFirst({
    where: {
      courseId: input.courseId,
      orientationId: input.orientationId,
      isActive: true,
      OR: [{ schoolYearId: input.schoolYearId }, { schoolYearId: null }],
    },
    select: { id: true },
  })
  return co?.id ?? null
}

export async function findGradeBookOwner(input: ScopeOwnerInput): Promise<GradeBookOwner | null> {
  const offering = await findActiveCourseOffering(prisma, input.courseId, input.schoolYearId)
  if (!offering) return null
  const scope = resolveMoodleAcademicScope({
    schoolYearId: input.schoolYearId,
    courseOfferingId: offering.id,
    subjectId: input.subjectId,
    orientationId: input.orientationId ?? null,
    courseOrientationId: await resolveCourseOrientationId(input),
  })
  if (!scope) return null
  const book = await prisma.gradeBook.findUnique({
    where: { scopeKey: scope.key },
    select: {
      id: true,
      status: true,
      teacherUserId: true,
      teacher: { select: { name: true, firstName: true, lastName: true, email: true } },
      subject: { select: { name: true } },
      courseOffering: { select: { course: { select: { name: true } } } },
    },
  })
  if (!book?.teacherUserId || !book.teacher || book.status !== 'ACTIVE') return null
  if (book.teacherUserId === input.teacherUserId) return null
  return {
    gradeBookId: book.id,
    teacherUserId: book.teacherUserId,
    teacherName: nameOf(book.teacher),
    subjectName: book.subject.name,
    courseName: book.courseOffering.course.name,
  }
}
