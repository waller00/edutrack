import type { Request } from 'express'
import { prisma } from '../db/prisma.js'
import { expandRecurringEvent } from '../events/events-query.js'
import { resolveMoodleAcademicScope } from '../integrations/moodle/scope.js'
import { occurrenceYmdOf } from './events/occurrence-instant.js'
import { createSubstitution, SubstitutionError } from './substitutions.js'

/**
 * Suplencia de una libreta por un período: el suplente cubre **todas** las clases del titular de
 * esa libreta (mismo grupo y asignatura) entre dos fechas. Cada clase queda como una suplencia
 * común (`createSubstitution`: marca al titular como suplido y queda auditada), así que el acceso a
 * la libreta es el de siempre: el titular la conserva y el suplente entra desde su primera clase
 * cubierta hasta 7 días después de la última (`services/gradebook/access.ts`).
 */

const YMD = /^\d{4}-\d{2}-\d{2}$/
/** Un año lectivo de clases alcanza y sobra; más es casi seguro un error de fechas. */
const MAX_DAYS = 400

/** Día civil a mediodía UTC: expandir con `YYYY-MM-DD` lo lee como la medianoche UTC, el día anterior en Uruguay. */
const civilNoon = (ymd: string) => `${ymd}T12:00:00.000Z`

export type GradeBookSubstitutionInput = {
  gradeBookId: string
  substituteUserId: string
  from: string
  to: string
  reason: string
  actorUserId?: string | null
  req?: Request
}

export type GradeBookSubstitutionResult = { created: number; skipped: number; first: string | null; last: string | null }

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

function assertRange(from: string, to: string) {
  if (!YMD.test(from) || !YMD.test(to)) throw new SubstitutionError('Las fechas deben ser YYYY-MM-DD', 400, 'INVALID_RANGE')
  if (to < from) throw new SubstitutionError('La fecha de fin es anterior a la de inicio', 400, 'INVALID_RANGE')
  if (daysBetween(from, to) > MAX_DAYS) throw new SubstitutionError('El período de la suplencia es demasiado largo', 400, 'INVALID_RANGE')
}

/** Las clases del titular de la libreta, con su día civil, dentro del período (sin feriados). */
async function titularOccurrences(book: { scopeKey: string; schoolYearId: string; courseOfferingId: string; subjectId: string; teacherUserId: string }, from: string, to: string) {
  const [events, closed] = await Promise.all([
    prisma.event.findMany({
      where: {
        schoolYearId: book.schoolYearId,
        courseOfferingId: book.courseOfferingId,
        subjectId: book.subjectId,
        assignedUserId: book.teacherUserId,
        type: 'CLASE',
        status: { not: 'CANCELLED' },
        parentEventId: null,
      },
      include: { childEvents: true },
    }),
    prisma.nonWorkingDay.findMany({
      where: { date: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T23:59:59.999Z`) } },
      select: { date: true },
    }),
  ])
  const closedDays = new Set(closed.flatMap((d) => [d.date.toISOString().slice(0, 10), occurrenceYmdOf(d.date)]))
  const occurrences: Array<{ eventId: string; ymd: string }> = []
  for (const event of events) {
    // Otro grupo de la misma oferta (otra orientación) no es esta libreta.
    if (resolveMoodleAcademicScope(event)?.key !== book.scopeKey) continue
    for (const occ of expandRecurringEvent(event, civilNoon(from), civilNoon(to)) as Array<{ startTime?: Date; startDate: Date }>) {
      const ymd = occurrenceYmdOf(new Date(occ.startTime ?? occ.startDate))
      if (ymd >= from && ymd <= to && !closedDays.has(ymd)) occurrences.push({ eventId: event.id, ymd })
    }
  }
  return occurrences.sort((a, b) => a.ymd.localeCompare(b.ymd) || a.eventId.localeCompare(b.eventId))
}

export async function createGradeBookSubstitution(input: GradeBookSubstitutionInput): Promise<GradeBookSubstitutionResult> {
  assertRange(input.from, input.to)
  const book = await prisma.gradeBook.findUnique({
    where: { id: input.gradeBookId },
    select: { scopeKey: true, schoolYearId: true, courseOfferingId: true, subjectId: true, teacherUserId: true, status: true },
  })
  if (!book) throw new SubstitutionError('Libreta no encontrada', 404, 'GRADEBOOK_NOT_FOUND')
  if (book.status !== 'ACTIVE') throw new SubstitutionError('La libreta es de un ciclo cerrado', 400, 'GRADEBOOK_ARCHIVED')
  if (!book.teacherUserId) throw new SubstitutionError('La libreta no tiene titular', 400, 'NO_TITULAR')
  if (book.teacherUserId === input.substituteUserId) {
    throw new SubstitutionError('El suplente no puede ser el mismo docente titular', 400, 'SAME_TEACHER')
  }

  const occurrences = await titularOccurrences({ ...book, teacherUserId: book.teacherUserId }, input.from, input.to)
  if (occurrences.length === 0) {
    throw new SubstitutionError('El titular no tiene clases de esta libreta en esas fechas', 400, 'NO_CLASSES')
  }

  let created = 0
  let skipped = 0
  for (const occurrence of occurrences) {
    try {
      await createSubstitution({
        eventId: occurrence.eventId,
        substituteUserId: input.substituteUserId,
        reason: input.reason,
        occurrenceDate: occurrence.ymd,
        actorUserId: input.actorUserId,
        req: input.req,
      })
      created += 1
    } catch (error) {
      // Una clase que ya tenía suplente se respeta; cualquier otro problema corta.
      if ((error as SubstitutionError)?.code !== 'SUBSTITUTION_EXISTS') throw error
      skipped += 1
    }
  }
  return { created, skipped, first: occurrences[0]!.ymd, last: occurrences[occurrences.length - 1]!.ymd }
}
