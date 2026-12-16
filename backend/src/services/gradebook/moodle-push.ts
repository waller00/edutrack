import type { GradeRevisionOrigin, Prisma } from '@prisma/client'
import { isMoodleIntegrationEnabled } from '../../integrations/moodle/client.js'
import { enqueueGradePush } from '../../integrations/moodle/outbox.js'

/**
 * Corregir en EduTrack una nota importada de Moodle la pasa a Moodle.
 *
 * `saveGrades` llama a `markMoodlePush` dentro de su transacción, con lo que cambió, y a
 * `enqueueMoodlePush` después de confirmarla. Así toda escritura de notas —la del docente, la
 * corrección de administración o dirección desde la reunión— pasa por acá sin que cada ruta se
 * acuerde. Lo que escribe la importación (`origin: MOODLE_IMPORT`) no se devuelve a Moodle.
 *
 * El pase en sí lo hace la cola (`integrations/moodle/grade-push.ts`); acá sólo queda la nota en
 * `PENDING` para que la libreta diga que se está pasando.
 */

/** Lo que dice la libreta junto a una nota que pasó a "No rindió" o quedó vacía. */
export const CLEARED_NOT_PUSHED = 'En Moodle queda la nota que tenía: "No rindió" y las notas vacías no se pasan.'

export type MoodlePushChanges = {
  /** Notas creadas o cambiadas con un valor: se pasan. */
  valueStudentIds: readonly string[]
  /** Notas que pasaron a "No rindió" o quedaron sin valor: no se pasan, y se dice. */
  clearedStudentIds: readonly string[]
}

/**
 * Marca las notas que van a Moodle y devuelve a quiénes hay que encolar. Vacío si lo escribió la
 * importación misma, si la evaluación no vino de Moodle o si la integración está apagada: ahí no hay
 * nada que pasar ni que mostrar.
 */
export async function markMoodlePush(
  tx: Prisma.TransactionClient,
  write: { assessmentId: string; origin: GradeRevisionOrigin },
  changes: MoodlePushChanges,
): Promise<string[]> {
  if (write.origin === 'MOODLE_IMPORT') return []
  if (changes.valueStudentIds.length === 0 && changes.clearedStudentIds.length === 0) return []
  if (!isMoodleIntegrationEnabled()) return []
  const { assessmentId } = write
  const assessment = await tx.assessment.findUnique({
    where: { id: assessmentId },
    select: { source: true, moodleGradeItemId: true },
  })
  if (assessment?.source !== 'MOODLE_IMPORT' || assessment.moodleGradeItemId == null) return []

  if (changes.valueStudentIds.length > 0) {
    await tx.assessmentGrade.updateMany({
      where: { assessmentId, studentId: { in: [...changes.valueStudentIds] } },
      data: { moodlePushStatus: 'PENDING', moodlePushMessage: null },
    })
  }
  if (changes.clearedStudentIds.length > 0) {
    await tx.assessmentGrade.updateMany({
      where: { assessmentId, studentId: { in: [...changes.clearedStudentIds] } },
      data: { moodlePushStatus: 'SKIPPED', moodlePushMessage: CLEARED_NOT_PUSHED },
    })
  }
  return [...changes.valueStudentIds]
}

/** Ya confirmada la transacción, encola el pase de cada nota marcada. */
export async function enqueueMoodlePush(assessmentId: string, studentIds: readonly string[]): Promise<void> {
  for (const studentId of studentIds) await enqueueGradePush(assessmentId, studentId)
}
