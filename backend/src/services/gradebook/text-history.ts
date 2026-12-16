import type { GradeBookTextField, GradeRevisionOrigin, Prisma, PrismaClient } from '@prisma/client'
import { prisma as defaultPrisma } from '../../db/prisma.js'

/**
 * Historial de los textos de la libreta que cada guardado reemplaza entero: la planificación
 * (formativa, replanificación, material) y el informe general del grupo de cada período (§6.2).
 *
 * Antes eran un solo texto con el último que lo tocó: Dirección visaba un informe que después podía
 * cambiar sin rastro. Ahora cada guardado que cambia un campo deja `GradeBookTextRevision` con el
 * texto anterior y el nuevo, en la misma transacción. Con la fecha del visado se sabe qué texto
 * había cuando se visó.
 */

export type TextValues = Partial<Record<GradeBookTextField, string | null>>

export type TextChange = { field: GradeBookTextField; previousText: string | null; newText: string | null }

/** Los campos de la planificación, en el orden de la pantalla. */
export const PLANNING_FIELDS: readonly GradeBookTextField[] = ['PLANNING_FORMATIVE', 'PLANNING_REPLANNING', 'PLANNING_ATTACHMENTS']

const normalized = (text: string | null | undefined) => (text ?? '').trim()

/** Los campos que cambiaron (sin contar espacios de más), con el texto anterior y el nuevo. */
export function textChanges(before: TextValues, after: TextValues): TextChange[] {
  const changes: TextChange[] = []
  for (const field of Object.keys(after) as GradeBookTextField[]) {
    const previousText = before[field] ?? null
    const newText = after[field] ?? null
    if (normalized(previousText) === normalized(newText)) continue
    changes.push({ field, previousText, newText })
  }
  return changes
}

/** Deja una fila por campo que cambió. Va dentro de la transacción del guardado. */
export async function recordTextRevisions(
  tx: Prisma.TransactionClient,
  params: {
    gradeBookId: string
    /** Período del informe del grupo; la planificación es de toda la libreta. */
    gradeBookPeriodId?: string | null
    before: TextValues
    after: TextValues
    origin: GradeRevisionOrigin
    actorUserId: string | null
  },
): Promise<GradeBookTextField[]> {
  const changes = textChanges(params.before, params.after)
  if (changes.length === 0) return []
  await tx.gradeBookTextRevision.createMany({
    data: changes.map((change) => ({
      gradeBookId: params.gradeBookId,
      gradeBookPeriodId: params.gradeBookPeriodId ?? null,
      ...change,
      origin: params.origin,
      changedByUserId: params.actorUserId,
    })),
  })
  return changes.map((change) => change.field)
}

/** Las versiones de un texto, de la más nueva a la más vieja. */
export async function loadTextHistory(
  params: { gradeBookId: string; fields: readonly GradeBookTextField[]; periodId?: string | null },
  db: PrismaClient = defaultPrisma,
) {
  const rows = await db.gradeBookTextRevision.findMany({
    where: {
      gradeBookId: params.gradeBookId,
      field: { in: [...params.fields] },
      ...(params.periodId ? { gradeBookPeriod: { periodId: params.periodId } } : {}),
    },
    include: { changedBy: { select: { name: true } } },
    orderBy: { changedAt: 'desc' },
    take: 200,
  })
  return rows.map((row) => ({
    id: row.id,
    field: row.field,
    previousText: row.previousText,
    newText: row.newText,
    origin: row.origin,
    changedByName: row.changedBy?.name ?? null,
    changedAt: row.changedAt.toISOString(),
  }))
}
