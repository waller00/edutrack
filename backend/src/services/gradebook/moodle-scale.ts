/**
 * Conversión entre la escala de un ítem de Moodle y la de una evaluación de la libreta.
 *
 * Las dos direcciones son la misma cuenta, **proporcional al máximo**: la importación lleva la nota
 * de Moodle a la libreta (`rescaleToTarget`) y el pase de una corrección la devuelve a Moodle
 * (`toMoodleRaw`). Que una sea la inversa exacta de la otra es lo que hace que una nota corregida
 * en EduTrack y pasada a Moodle vuelva a leerse igual al reimportar.
 */

export type ScaleRange = { minHundredths: number; maxHundredths: number }

/** Rango de un ítem de Moodle, en su propia escala (casi siempre 0 a 100 o 0 a 10). */
export type MoodleItemRange = { gradeMin: number; gradeMax: number }

/**
 * Convierte una nota de la escala de Moodle a la de la evaluación.
 *
 * Moodle suele puntuar sobre 100 y la libreta sobre 12 o 10, así que copiar el crudo daría un 80
 * en una escala de 1 a 12. La conversión es **proporcional al máximo**: `nota / máximo × máximo de
 * la escala`. Con las dos escalas sobre 10, un 7 sigue siendo 7; 50 sobre 100 es 6 sobre 12. Lo
 * que queda por debajo del mínimo de la escala (un 0 en Moodle) sube a ese mínimo, y nada pasa del
 * máximo. Antes se estiraba también el mínimo (0–10 → 1–10) y un 7 quedaba 7,3. El docente ve el
 * resultado en la previsualización antes de confirmar.
 */
export function rescaleToTarget(
  raw: number,
  source: { min: number; max: number },
  target: ScaleRange,
): number {
  // Un ítem sin máximo no se puede proyectar: se lleva al mínimo del destino.
  if (source.max <= 0 || source.max <= source.min) return target.minHundredths
  const projected = Math.round((raw / source.max) * target.maxHundredths)
  return Math.min(Math.max(projected, target.minHundredths), target.maxHundredths)
}

/** Moodle guarda las notas con 5 decimales: más precisión no se conserva. */
const MOODLE_DECIMALS = 1e5

/**
 * La inversa de `rescaleToTarget`: la nota de la libreta, en centésimos, llevada al ítem de Moodle.
 *
 * `valor / máximo de la escala × máximo del ítem`, acotado al rango del ítem. Un 9 sobre 12 es 75
 * sobre 100, y al reimportar esos 75 vuelven a ser exactamente 9: por eso se redondea a los 5
 * decimales que guarda Moodle y no a enteros (un 7 sobre 12 son 58,33333).
 */
export function toMoodleRaw(valueHundredths: number, target: Pick<ScaleRange, 'maxHundredths'>, item: MoodleItemRange): number {
  if (target.maxHundredths <= 0 || item.gradeMax <= item.gradeMin) return item.gradeMin
  const projected = (valueHundredths / target.maxHundredths) * item.gradeMax
  const bounded = Math.min(Math.max(projected, item.gradeMin), item.gradeMax)
  return Math.round(bounded * MOODLE_DECIMALS) / MOODLE_DECIMALS
}

/** ¿Moodle ya tiene ese valor? Compara con la precisión que guarda Moodle. */
export function sameMoodleGrade(a: number, b: number): boolean {
  return Math.abs(a - b) < 1 / MOODLE_DECIMALS
}
