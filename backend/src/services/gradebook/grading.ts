import type { GradeRevisionOrigin, Prisma, PrismaClient } from '@prisma/client'
import { prisma as defaultPrisma } from '../../db/prisma.js'
import { resolveLevel } from '../academic-config/grade-value.js'
import { enqueueMoodlePush, markMoodlePush } from './moodle-push.js'

/**
 * Escritura de calificaciones (RF-042, RF-043) con historial de cambios (§6.2, §6.3).
 *
 * Regla central: **nada se sobrescribe en silencio**. Toda escritura que cambie un valor ya
 * cargado deja una fila en `GradeRevision` con el valor anterior, el nuevo, el autor y el origen.
 * La primera carga también deja la suya (`initialEntry`): no corrige nada, pero es lo único que
 * dice quién puso la nota, porque la fila guarda sólo al último que la tocó.
 */

export class GradingError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
  }
}

export type IncomingGrade = {
  studentId: string
  /** Valor en centésimos; `null` borra la calificación dejándola "sin calificar". */
  valueHundredths?: number | null
  scaleLevelId?: string | null
  isAbsent?: boolean
  /**
   * `undefined` o `null`: el comentario queda como está (la planilla del grupo no lo toca). `''` lo
   * borra; un texto lo reemplaza. `null` no borra a propósito: una pestaña con la versión anterior
   * mandaba `null` en cada fila y borraría comentarios ajenos.
   */
  comment?: string | null
  /** Sólo la importación desde Moodle: el valor que trajo, para saber después si se corrigió acá. */
  importedValueHundredths?: number
}

export type RosterEntry = {
  studentId: string
  studentEnrollmentId: string
  firstName: string
  lastName: string
  documentId: string | null
}

export type ScaleLevelRow = {
  id: string
  minValueHundredths: number
  maxValueHundredths: number
}

export type SaveGradesParams = {
  assessmentId: string
  entries: readonly IncomingGrade[]
  roster: readonly RosterEntry[]
  scale: {
    id: string
    kind: 'NUMERIC' | 'ORDINAL'
    minValueHundredths: number | null
    maxValueHundredths: number | null
    levels: readonly ScaleLevelRow[]
  }
  actorUserId: string
  origin: GradeRevisionOrigin
  /** Motivo de la corrección; obligatorio cuando la escritura es de administración. */
  reason?: string | null
}

export type SaveGradesResult = {
  created: number
  updated: number
  unchanged: number
  /** Correcciones: cambios a notas que ya estaban. La primera carga no cuenta. */
  revisions: number
}

/**
 * Valida un valor contra la escala de la evaluación.
 *
 * En una escala ordinal (semáforo) el valor tiene que caer exactamente en un tramo; en una
 * numérica alcanza con estar dentro del rango declarado. Un valor fuera de escala no es un
 * detalle cosmético: rompe el descriptor automático y los umbrales de alerta.
 */
export function assertValueWithinScale(
  valueHundredths: number,
  scale: SaveGradesParams['scale'],
): void {
  if (scale.minValueHundredths != null && valueHundredths < scale.minValueHundredths) {
    throw new GradingError(400, 'VALUE_OUT_OF_SCALE', 'La calificación está por debajo del mínimo de la escala.')
  }
  if (scale.maxValueHundredths != null && valueHundredths > scale.maxValueHundredths) {
    throw new GradingError(400, 'VALUE_OUT_OF_SCALE', 'La calificación supera el máximo de la escala.')
  }
  if (scale.kind === 'ORDINAL' && !resolveLevel(valueHundredths, scale.levels)) {
    throw new GradingError(400, 'VALUE_NOT_A_LEVEL', 'La escala sólo admite los valores de sus niveles.')
  }
}

/** Nadie puede calificar a quien no está en el grupo (espeja `STUDENT_NOT_IN_ROSTER` del pase de lista). */
export function assertStudentsInRoster(
  entries: readonly IncomingGrade[],
  roster: readonly RosterEntry[],
): void {
  const allowed = new Set(roster.map((r) => r.studentId))
  const strangers = entries.filter((e) => !allowed.has(e.studentId)).map((e) => e.studentId)
  if (strangers.length > 0) {
    throw new GradingError(
      409,
      'STUDENT_NOT_IN_ROSTER',
      'Hay estudiantes que no pertenecen al grupo de esta libreta.',
      { studentIds: strangers },
    )
  }
}

type ExistingGrade = {
  id: string
  valueHundredths: number | null
  scaleLevelId: string | null
  isAbsent: boolean
}

type StoredGrade = ExistingGrade & { comment: string | null; importedValueHundredths: number | null }

/** Valores ya resueltos que se van a guardar (con el tramo derivado, no el que mandó el cliente). */
export type ResolvedGrade = {
  valueHundredths: number | null
  scaleLevelId: string | null
  isAbsent: boolean
}

/**
 * ¿Cambia algo respecto de lo guardado? Sin cambio no se escribe ni se deja revisión.
 *
 * Compara contra los valores **ya resueltos**, no contra lo que mandó el cliente: en una escala
 * numérica el front no envía `scaleLevelId` (se deriva del valor), así que comparar el campo
 * crudo daría "cambió" siempre y llenaría el historial de revisiones que no cambian nada.
 */
export function hasChanges(existing: ExistingGrade, resolved: ResolvedGrade): boolean {
  return (
    existing.valueHundredths !== resolved.valueHundredths ||
    existing.scaleLevelId !== resolved.scaleLevelId ||
    existing.isAbsent !== resolved.isAbsent
  )
}

/**
 * Resuelve el tramo que corresponde a un valor numérico, para no depender del cliente.
 * En escalas ordinales el tramo viene explícito; en numéricas se deriva de la escala.
 */
function levelIdFor(incoming: IncomingGrade, scale: SaveGradesParams['scale']): string | null {
  if (incoming.scaleLevelId !== undefined && incoming.scaleLevelId !== null) return incoming.scaleLevelId
  const value = incoming.valueHundredths
  if (value == null) return null
  return resolveLevel(value, scale.levels)?.id ?? null
}

/** `importedValueHundredths` sólo se escribe si viene: el resto de las escrituras no lo toca. */
function importedValueData(entry: IncomingGrade): { importedValueHundredths?: number } {
  return entry.importedValueHundredths === undefined ? {} : { importedValueHundredths: entry.importedValueHundredths }
}

/**
 * La nota no cambió, pero quizás sí el valor que trajo Moodle (una fila importada antes de que se
 * guardara). Se pone al día sin revisión: no hay cambio de nota que registrar.
 */
function needsImportedValueSync(
  current: { importedValueHundredths: number | null },
  entry: IncomingGrade,
): boolean {
  return entry.importedValueHundredths !== undefined && current.importedValueHundredths !== entry.importedValueHundredths
}

/** El comentario que pide el lote: `undefined` si no lo toca, `null` si lo borra (`''`), o el texto. */
export function incomingComment(entry: Pick<IncomingGrade, 'comment'>): string | null | undefined {
  if (entry.comment == null) return undefined
  const text = entry.comment.trim()
  return text === '' ? null : text
}

export type CommentChange = { previousComment: string | null; newComment: string | null }

/** Qué cambia del comentario; `null` si el lote no lo toca o trae el mismo. */
export function commentChange(current: string | null, incoming: string | null | undefined): CommentChange | null {
  if (incoming === undefined || (current ?? null) === incoming) return null
  return { previousComment: current ?? null, newComment: incoming }
}

function validateEntries(params: SaveGradesParams): void {
  assertStudentsInRoster(params.entries, params.roster)
  for (const entry of params.entries) {
    if (entry.valueHundredths != null) assertValueWithinScale(entry.valueHundredths, params.scale)
    if (entry.valueHundredths != null && entry.isAbsent) {
      throw new GradingError(
        400,
        'ABSENT_WITH_VALUE',
        'Un estudiante marcado como ausente no puede llevar calificación.',
      )
    }
  }
}

/** Lo que cambió en el lote, para pasarlo a Moodle si la evaluación vino de allá. */
type ChangeLog = { valueStudentIds: string[]; clearedStudentIds: string[] }

function logChange(log: ChangeLog, studentId: string, data: ResolvedGrade): void {
  if (data.valueHundredths != null && !data.isAbsent) log.valueStudentIds.push(studentId)
  else log.clearedStudentIds.push(studentId)
}

type Tx = Prisma.TransactionClient

/** Cómo terminó cada alumno del lote. `COMMENTED` cambió sólo el comentario: no va a Moodle. */
type EntryOutcome = 'CREATED' | 'UPDATED' | 'COMMENTED' | 'UNCHANGED'

/** La fila del historial: con lo anterior (nada, en la primera carga), lo nuevo y el comentario. */
function revisionData(
  params: SaveGradesParams,
  studentId: string,
  gradeId: string,
  current: StoredGrade | null,
  next: ResolvedGrade,
  comment: CommentChange | null,
) {
  return {
    assessmentGradeId: gradeId,
    assessmentId: params.assessmentId,
    studentId,
    previousValueHundredths: current?.valueHundredths ?? null,
    newValueHundredths: next.valueHundredths,
    previousScaleLevelId: current?.scaleLevelId ?? null,
    newScaleLevelId: next.scaleLevelId,
    previousIsAbsent: current ? current.isAbsent : null,
    newIsAbsent: next.isAbsent,
    initialEntry: current === null,
    commentChanged: comment !== null,
    previousComment: comment?.previousComment ?? null,
    newComment: comment?.newComment ?? null,
    reason: params.reason ?? null,
    origin: params.origin,
    changedByUserId: params.actorUserId,
  }
}

/** Primera carga: la nota y su revisión, que es lo que deja dicho quién la puso. */
async function createGrade(
  tx: Tx,
  params: SaveGradesParams,
  entry: IncomingGrade,
  student: RosterEntry,
  next: ResolvedGrade,
  comment: CommentChange | null,
): Promise<EntryOutcome> {
  const created = await tx.assessmentGrade.create({
    data: {
      assessmentId: params.assessmentId,
      studentId: entry.studentId,
      studentEnrollmentId: student.studentEnrollmentId,
      // Snapshot: una baja posterior no reescribe esta calificación.
      studentLastName: student.lastName,
      studentFirstName: student.firstName,
      studentDocumentId: student.documentId,
      ...next,
      comment: comment?.newComment ?? null,
      gradedByUserId: params.actorUserId,
      gradedAt: new Date(),
      ...importedValueData(entry),
    },
    select: { id: true },
  })
  await tx.gradeRevision.create({ data: revisionData(params, entry.studentId, created.id, null, next, comment) })
  return 'CREATED'
}

/**
 * Una nota que ya estaba. Si cambia el valor, queda quién la calificó; si cambia sólo el
 * comentario, se guarda el comentario (antes se descartaba en silencio) sin tocar quién calificó.
 * En los dos casos queda la revisión.
 */
async function updateGrade(
  tx: Tx,
  params: SaveGradesParams,
  entry: IncomingGrade,
  current: StoredGrade,
  next: ResolvedGrade,
  comment: CommentChange | null,
): Promise<EntryOutcome> {
  const valueChanged = hasChanges(current, next)
  if (!valueChanged && !comment) {
    if (needsImportedValueSync(current, entry)) {
      await tx.assessmentGrade.update({ where: { id: current.id }, data: importedValueData(entry) })
    }
    return 'UNCHANGED'
  }
  const commentData = comment ? { comment: comment.newComment } : {}
  const data = valueChanged
    ? { ...next, ...commentData, gradedByUserId: params.actorUserId, gradedAt: new Date(), ...importedValueData(entry) }
    : { ...commentData, ...importedValueData(entry) }
  await tx.assessmentGrade.update({ where: { id: current.id }, data })
  await tx.gradeRevision.create({ data: revisionData(params, entry.studentId, current.id, current, next, comment) })
  return valueChanged ? 'UPDATED' : 'COMMENTED'
}

function tally(result: SaveGradesResult, changes: ChangeLog, studentId: string, next: ResolvedGrade, outcome: EntryOutcome) {
  if (outcome === 'UNCHANGED') {
    result.unchanged++
    return
  }
  if (outcome === 'CREATED') result.created++
  else {
    result.updated++
    result.revisions++
  }
  // Sólo un cambio de nota va a Moodle: el comentario no se pasa.
  if (outcome !== 'COMMENTED') logChange(changes, studentId, next)
}

/**
 * Guarda el lote de calificaciones de una evaluación.
 *
 * Va en una transacción: la planilla es una unidad de trabajo del docente, y una escritura a
 * medias dejaría una parte del grupo calificada y la otra no, sin forma de saber cuál. La nota y
 * su revisión se escriben juntas: no puede quedar una sin la otra.
 *
 * Si la evaluación vino de Moodle, lo que se corrige acá se pasa también a Moodle
 * (`moodle-push.ts`); lo que escribe la importación misma, no.
 */
export async function saveGrades(
  params: SaveGradesParams,
  db: PrismaClient = defaultPrisma,
): Promise<SaveGradesResult> {
  validateEntries(params)

  const rosterById = new Map(params.roster.map((r) => [r.studentId, r]))
  const result: SaveGradesResult = { created: 0, updated: 0, unchanged: 0, revisions: 0 }
  const changes: ChangeLog = { valueStudentIds: [], clearedStudentIds: [] }
  let toMoodle: string[] = []

  await db.$transaction(async (tx) => {
    const existing = await tx.assessmentGrade.findMany({
      where: { assessmentId: params.assessmentId, studentId: { in: params.entries.map((e) => e.studentId) } },
      select: {
        id: true,
        studentId: true,
        valueHundredths: true,
        scaleLevelId: true,
        isAbsent: true,
        comment: true,
        importedValueHundredths: true,
      },
    })
    const byStudent = new Map(existing.map((row) => [row.studentId, row]))

    for (const entry of params.entries) {
      const current = byStudent.get(entry.studentId) ?? null
      const next: ResolvedGrade = {
        valueHundredths: entry.valueHundredths ?? null,
        scaleLevelId: levelIdFor(entry, params.scale),
        isAbsent: entry.isAbsent ?? false,
      }
      const comment = commentChange(current?.comment ?? null, incomingComment(entry))
      const outcome = current
        ? await updateGrade(tx, params, entry, current, next, comment)
        : await createGrade(tx, params, entry, rosterById.get(entry.studentId)!, next, comment)
      tally(result, changes, entry.studentId, next, outcome)
    }

    toMoodle = await markMoodlePush(tx, params, changes)
  })

  await enqueueMoodlePush(params.assessmentId, toMoodle)
  return result
}
