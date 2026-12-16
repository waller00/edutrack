import type { GradeRevisionOrigin, Prisma } from '@prisma/client'

/**
 * Historial de los datos de una evaluación (§6.2): `AssessmentRevision`.
 *
 * Mover una evaluación de tramo cambia en qué boletín cuentan sus notas; cambiarle la escala, cómo
 * se leen. Antes eso dejaba sólo "evaluación actualizada" en la auditoría, sin valores. Ahora cada
 * edición que cambia algo deja una fila con el antes y el después, en la misma transacción.
 */

/** Los datos de la evaluación que se siguen, en el orden en que se muestran. */
export const TRACKED_ASSESSMENT_FIELDS = [
  'periodId',
  'date',
  'title',
  'gradingScaleId',
  'activityTypeId',
  'description',
  'notes',
] as const

export type TrackedAssessmentField = (typeof TRACKED_ASSESSMENT_FIELDS)[number]

/** Un cambio: los valores guardados y, en los que son ids, el nombre que tenían al guardarse. */
export type AssessmentFieldChange = {
  from: string | null
  to: string | null
  fromLabel?: string | null
  toLabel?: string | null
}

export type AssessmentChanges = Partial<Record<TrackedAssessmentField, AssessmentFieldChange>>

export type AssessmentSnapshot = {
  periodId: string
  date: Date
  title: string
  gradingScaleId: string
  activityTypeId: string | null
  description: string | null
  notes: string | null
}

export const ASSESSMENT_SNAPSHOT_SELECT = {
  periodId: true,
  date: true,
  title: true,
  gradingScaleId: true,
  activityTypeId: true,
  description: true,
  notes: true,
} as const

function valueOf(snapshot: Partial<AssessmentSnapshot>, field: TrackedAssessmentField): string | null {
  if (field === 'date') return snapshot.date ? snapshot.date.toISOString().slice(0, 10) : null
  return snapshot[field] ?? null
}

/**
 * Qué cambió entre dos versiones de la evaluación; vacío si nada. Compara los campos que traen las
 * dos: la importación de Moodle, que sólo toca el tramo y el tipo, pasa sólo esos.
 */
export function assessmentChanges(
  before: Partial<AssessmentSnapshot>,
  after: Partial<AssessmentSnapshot>,
): AssessmentChanges {
  const changes: AssessmentChanges = {}
  for (const field of TRACKED_ASSESSMENT_FIELDS) {
    if (!(field in before) || !(field in after)) continue
    const from = valueOf(before, field)
    const to = valueOf(after, field)
    if (from !== to) changes[field] = { from, to }
  }
  return changes
}

/**
 * Congela el nombre del tramo, la escala o el tipo: si mañana se renombra o se borra, el historial
 * sigue diciendo qué era. Sólo consulta lo que cambió.
 */
async function withLabels(tx: Prisma.TransactionClient, changes: AssessmentChanges): Promise<AssessmentChanges> {
  const idsOf = (change: AssessmentFieldChange | undefined) =>
    change ? [change.from, change.to].filter((id): id is string => Boolean(id)) : []
  const [periods, scales, types] = await Promise.all([
    changes.periodId ? tx.academicPeriod.findMany({ where: { id: { in: idsOf(changes.periodId) } }, select: { id: true, name: true } }) : [],
    changes.gradingScaleId ? tx.gradingScale.findMany({ where: { id: { in: idsOf(changes.gradingScaleId) } }, select: { id: true, name: true } }) : [],
    changes.activityTypeId ? tx.activityType.findMany({ where: { id: { in: idsOf(changes.activityTypeId) } }, select: { id: true, name: true } }) : [],
  ])
  const names = new Map([...periods, ...scales, ...types].map((row) => [row.id, row.name]))
  const labelled: AssessmentChanges = { ...changes }
  for (const field of ['periodId', 'gradingScaleId', 'activityTypeId'] as const) {
    const change = changes[field]
    if (!change) continue
    labelled[field] = {
      ...change,
      fromLabel: change.from ? (names.get(change.from) ?? null) : null,
      toLabel: change.to ? (names.get(change.to) ?? null) : null,
    }
  }
  return labelled
}

/**
 * Deja la fila del historial si la edición cambió algo. Va dentro de la transacción de la edición:
 * no puede quedar una evaluación cambiada sin su antes y después.
 */
export async function recordAssessmentRevision(
  tx: Prisma.TransactionClient,
  params: {
    assessmentId: string
    before: Partial<AssessmentSnapshot>
    after: Partial<AssessmentSnapshot>
    origin: GradeRevisionOrigin
    actorUserId: string | null
  },
): Promise<TrackedAssessmentField[]> {
  const changes = assessmentChanges(params.before, params.after)
  const fields = TRACKED_ASSESSMENT_FIELDS.filter((field) => field in changes)
  if (fields.length === 0) return []
  await tx.assessmentRevision.create({
    data: {
      assessmentId: params.assessmentId,
      changes: (await withLabels(tx, changes)) as Prisma.InputJsonValue,
      origin: params.origin,
      changedByUserId: params.actorUserId,
    },
  })
  return fields
}
