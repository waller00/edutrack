import type { PrismaClient } from '@prisma/client'
import { prisma as defaultPrisma } from '../../db/prisma.js'
import type { AssessmentChanges } from './assessment-history.js'

/**
 * Historial de un alumno en una libreta (§6.2), lo que muestra «Historial de cambios»:
 * - sus notas: quién las cargó (`initialEntry`), quién las cambió o borró y el comentario;
 * - su C, R, conducta e informe de cada período (carga y correcciones);
 * - los cambios de las evaluaciones que lo incluyen (tramo, escala, fecha, título, tipo).
 *
 * Incluye las evaluaciones dadas de baja: borrar una nota no borra lo que pasó con ella.
 */

/** Motivo con el que queda la revisión de una nota borrada. */
export const GRADE_DELETED_REASON = 'Nota borrada'

/** Tope por lista: el historial de un alumno en una materia rara vez pasa de unas decenas. */
const HISTORY_LIMIT = 500

type AssessmentInfo = { id: string; title: string; date: Date; scope: string }

const ymdOf = (date: Date) => date.toISOString().slice(0, 10)

function loadGradeRevisions(db: PrismaClient, assessmentIds: string[], studentId: string) {
  if (assessmentIds.length === 0) return Promise.resolve([])
  return db.gradeRevision.findMany({
    where: {
      OR: [
        { assessmentId: { in: assessmentIds }, studentId },
        // Filas de antes de `assessmentId`: se ubican por la nota, que todavía existe.
        { assessmentId: null, assessmentGrade: { assessmentId: { in: assessmentIds }, studentId } },
      ],
    },
    include: { changedBy: { select: { name: true } }, assessmentGrade: { select: { assessmentId: true } } },
    orderBy: { changedAt: 'desc' },
    take: HISTORY_LIMIT,
  })
}

function loadPeriodRevisions(db: PrismaClient, gradeBookId: string, studentId: string) {
  return db.periodGradeRevision.findMany({
    where: { studentId, gradeBookPeriod: { gradeBookId } },
    include: {
      changedBy: { select: { name: true } },
      gradeBookPeriod: { select: { period: { select: { name: true } } } },
    },
    orderBy: { changedAt: 'desc' },
    take: HISTORY_LIMIT,
  })
}

/**
 * Las evaluaciones que tocan al alumno: las del grupo, y las sueltas en las que tiene o tuvo nota
 * (una nota suelta es de un solo alumno).
 */
async function assessmentsOfStudent(
  db: PrismaClient,
  assessments: AssessmentInfo[],
  studentId: string,
  revisedIds: Set<string>,
): Promise<string[]> {
  const individual = assessments.filter((a) => a.scope !== 'GROUP').map((a) => a.id)
  const graded = individual.length
    ? await db.assessmentGrade.findMany({
        where: { studentId, assessmentId: { in: individual } },
        select: { assessmentId: true },
      })
    : []
  const own = new Set([...graded.map((g) => g.assessmentId), ...revisedIds])
  return assessments.filter((a) => a.scope === 'GROUP' || own.has(a.id)).map((a) => a.id)
}

export async function loadStudentHistory(
  params: { gradeBookId: string; studentId: string },
  db: PrismaClient = defaultPrisma,
) {
  const assessments: AssessmentInfo[] = await db.assessment.findMany({
    where: { gradeBookId: params.gradeBookId },
    select: { id: true, title: true, date: true, scope: true },
  })
  const assessmentById = new Map(assessments.map((a) => [a.id, a]))
  const [gradeRevisions, periodRevisions] = await Promise.all([
    loadGradeRevisions(db, [...assessmentById.keys()], params.studentId),
    loadPeriodRevisions(db, params.gradeBookId, params.studentId),
  ])
  const assessmentIdOf = (rev: (typeof gradeRevisions)[number]) => rev.assessmentId ?? rev.assessmentGrade?.assessmentId ?? ''
  const relevant = await assessmentsOfStudent(db, assessments, params.studentId, new Set(gradeRevisions.map(assessmentIdOf)))
  const assessmentRevisions = relevant.length
    ? await db.assessmentRevision.findMany({
        where: { assessmentId: { in: relevant } },
        include: { changedBy: { select: { name: true } } },
        orderBy: { changedAt: 'desc' },
        take: HISTORY_LIMIT,
      })
    : []

  return {
    grades: gradeRevisions.map((rev) => {
      const assessment = assessmentById.get(assessmentIdOf(rev))
      return {
        id: rev.id,
        assessmentTitle: assessment?.title ?? null,
        assessmentDate: assessment ? ymdOf(assessment.date) : null,
        previousValueHundredths: rev.previousValueHundredths,
        newValueHundredths: rev.newValueHundredths,
        previousIsAbsent: rev.previousIsAbsent,
        newIsAbsent: rev.newIsAbsent,
        initialEntry: rev.initialEntry,
        deleted: rev.reason === GRADE_DELETED_REASON,
        commentChanged: rev.commentChanged,
        previousComment: rev.previousComment,
        newComment: rev.newComment,
        reason: rev.reason,
        origin: rev.origin,
        changedByName: rev.changedBy?.name ?? null,
        changedAt: rev.changedAt.toISOString(),
      }
    }),
    periods: periodRevisions.map((rev) => ({
      id: rev.id,
      periodName: rev.gradeBookPeriod.period.name,
      previousValueHundredths: rev.previousValueHundredths,
      newValueHundredths: rev.newValueHundredths,
      previousMeetingValueHundredths: rev.previousMeetingValueHundredths,
      newMeetingValueHundredths: rev.newMeetingValueHundredths,
      previousConductValueHundredths: rev.previousConductValueHundredths,
      newConductValueHundredths: rev.newConductValueHundredths,
      judgementChanged: rev.judgementChanged,
      previousJudgement: rev.previousJudgement,
      newJudgement: rev.newJudgement,
      reason: rev.reason,
      origin: rev.origin,
      changedByName: rev.changedBy?.name ?? null,
      changedAt: rev.changedAt.toISOString(),
    })),
    assessments: assessmentRevisions.map((rev) => {
      const assessment = assessmentById.get(rev.assessmentId)
      return {
        id: rev.id,
        assessmentTitle: assessment?.title ?? null,
        assessmentDate: assessment ? ymdOf(assessment.date) : null,
        changes: rev.changes as AssessmentChanges,
        origin: rev.origin,
        changedByName: rev.changedBy?.name ?? null,
        changedAt: rev.changedAt.toISOString(),
      }
    }),
  }
}
