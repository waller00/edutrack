import type { GradeRevisionOrigin, Prisma } from '@prisma/client'
import { periodGradePatch, type PeriodGradeInput } from './period-closure.js'

/**
 * Escritura de C, R, conducta e informe con historial (§6.2).
 *
 * Antes el cierre hacía un `upsert` y listo: la R —la nota oficial— se podía cambiar sin dejar
 * rastro. Ahora cada guardado que cambia algo deja una `PeriodGradeRevision` con lo anterior y lo
 * nuevo. La primera carga también (sin anterior): la fila guarda sólo al último que la tocó
 * (`updatedBy`, uno para C, R, conducta e informe), y sin la revisión no quedaba quién cargó cada dato.
 */

type Stored = {
  valueHundredths: number | null
  meetingValueHundredths: number | null
  conductValueHundredths: number | null
  conceptualJudgement: string | null
}

export type PeriodGradeRevisionData = {
  previousValueHundredths?: number | null
  newValueHundredths?: number | null
  previousMeetingValueHundredths?: number | null
  newMeetingValueHundredths?: number | null
  previousConductValueHundredths?: number | null
  newConductValueHundredths?: number | null
  judgementChanged: boolean
  previousJudgement?: string | null
  newJudgement?: string | null
}

const NUMERIC_FIELDS = [
  ['valueHundredths', 'previousValueHundredths', 'newValueHundredths'],
  ['meetingValueHundredths', 'previousMeetingValueHundredths', 'newMeetingValueHundredths'],
  ['conductValueHundredths', 'previousConductValueHundredths', 'newConductValueHundredths'],
] as const

const textOf = (value: string | null | undefined) => (value ?? '').trim()

const NOTHING: Stored = {
  valueHundredths: null,
  meetingValueHundredths: null,
  conductValueHundredths: null,
  conceptualJudgement: null,
}

function numericChanges(stored: Stored, patch: PeriodGradeInput, data: PeriodGradeRevisionData): boolean {
  let changed = false
  for (const [field, before, after] of NUMERIC_FIELDS) {
    if (patch[field] === undefined) continue
    const old = stored[field]
    const next = patch[field] ?? null
    if (old === next) continue
    data[before] = old
    data[after] = next
    changed = true
  }
  return changed
}

function judgementChange(stored: Stored, patch: PeriodGradeInput, data: PeriodGradeRevisionData): boolean {
  if (patch.conceptualJudgement === undefined) return false
  if (textOf(stored.conceptualJudgement) === textOf(patch.conceptualJudgement)) return false
  data.judgementChanged = true
  data.previousJudgement = stored.conceptualJudgement
  data.newJudgement = patch.conceptualJudgement ?? null
  return true
}

/**
 * Qué cambia el guardado, campo por campo, con lo anterior y lo nuevo. Un campo que se carga por
 * primera vez queda con el anterior en nulo: es lo que dice quién lo puso. `null` si no cambió nada.
 */
export function periodGradeRevision(previous: Stored | null, patch: PeriodGradeInput): PeriodGradeRevisionData | null {
  const stored = previous ?? NOTHING
  const data: PeriodGradeRevisionData = { judgementChanged: false }
  const numeric = numericChanges(stored, patch, data)
  const judgement = judgementChange(stored, patch, data)
  return numeric || judgement ? data : null
}

/** ¿Corrige algo que ya tenía dato? Cargar por primera vez queda en el historial, pero no es corregir. */
export function isCorrection(data: PeriodGradeRevisionData): boolean {
  const numeric = NUMERIC_FIELDS.some(([, before]) => data[before] != null)
  return numeric || (data.judgementChanged && textOf(data.previousJudgement) !== '')
}

export type PeriodGradeWrite = {
  student: { studentId: string; lastName: string; firstName: string; documentId: string | null }
  entry: PeriodGradeInput
}

/**
 * Guarda las filas de un período dentro de la transacción del llamador, con su historial.
 * Devuelve cuántas correcciones quedaron registradas (las primeras cargas no cuentan).
 */
export async function writePeriodGrades(
  tx: Prisma.TransactionClient,
  params: {
    gradeBookPeriodId: string
    rows: readonly PeriodGradeWrite[]
    actorUserId: string | null
    origin: GradeRevisionOrigin
    /** Motivo de una corrección de administración: queda en la revisión. */
    reason?: string | null
  },
): Promise<number> {
  const existing = await tx.periodGrade.findMany({
    where: { gradeBookPeriodId: params.gradeBookPeriodId, studentId: { in: params.rows.map((r) => r.student.studentId) } },
    select: {
      studentId: true,
      valueHundredths: true,
      meetingValueHundredths: true,
      conductValueHundredths: true,
      conceptualJudgement: true,
    },
  })
  const byStudent = new Map(existing.map((row) => [row.studentId, row]))

  let revisions = 0
  for (const { student, entry } of params.rows) {
    // Parcial: guardar sólo R no borra la C que ya estaba.
    const patch = periodGradePatch(entry)
    const data = { ...patch, updatedByUserId: params.actorUserId }
    await tx.periodGrade.upsert({
      where: { gradeBookPeriodId_studentId: { gradeBookPeriodId: params.gradeBookPeriodId, studentId: student.studentId } },
      update: data,
      create: {
        gradeBookPeriodId: params.gradeBookPeriodId,
        studentId: student.studentId,
        // Snapshot de identidad, igual que en las calificaciones parciales.
        studentLastName: student.lastName,
        studentFirstName: student.firstName,
        studentDocumentId: student.documentId,
        ...data,
      },
    })
    const revision = periodGradeRevision(byStudent.get(student.studentId) ?? null, patch)
    if (!revision) continue
    await tx.periodGradeRevision.create({
      data: {
        gradeBookPeriodId: params.gradeBookPeriodId,
        studentId: student.studentId,
        origin: params.origin,
        changedByUserId: params.actorUserId,
        reason: params.reason ?? null,
        ...revision,
      },
    })
    if (isCorrection(revision)) revisions += 1
  }
  return revisions
}
