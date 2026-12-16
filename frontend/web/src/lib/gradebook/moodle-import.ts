import {
  ACTIVITY_CATEGORY_LABEL,
  ACTIVITY_CATEGORY_TITLE,
  activityCategory,
} from './activity-category'

/**
 * La importación de notas de Moodle: qué tipo de evaluación se propone para cada actividad, cómo se
 * llama cada clase de actividad y por qué todavía no se puede importar. El tipo define la columna
 * de la planilla (Or, Otras, Ev, Prueba): antes no se elegía y todo caía en Otras.
 */

export type MoodleActivityType = { id: string; code: string; name: string; category?: string | null }

type MoodleItemKind = { itemType: string; itemModule: string | null }

/** Cada clase de actividad de Moodle, con el nombre que le conoce el docente. */
const MODULE_LABELS: Readonly<Record<string, string>> = {
  assign: 'Tarea',
  quiz: 'Cuestionario',
  forum: 'Foro',
  workshop: 'Taller',
  lesson: 'Lección',
  h5pactivity: 'H5P',
  scorm: 'SCORM',
  glossary: 'Glosario',
  data: 'Base de datos',
  lti: 'Herramienta externa',
}

export function moodleModuleLabel(item: MoodleItemKind): string {
  if (item.itemType !== 'mod' || !item.itemModule) return 'Columna manual'
  return MODULE_LABELS[item.itemModule] ?? 'Actividad'
}

function fold(text: string): string {
  return text.normalize('NFD').replaceAll(/[̀-ͯ]/g, '').toLowerCase()
}

/** Lo que dice el nombre, en orden: la primera pista que aparece y está en el catálogo gana. */
const NAME_HINTS: ReadonlyArray<{ pattern: RegExp; codes: readonly string[] }> = [
  { pattern: /semestral/, codes: ['PRUEBA'] },
  { pattern: /escrito|parcial|prueba|examen|evaluacion escrita/, codes: ['ESCRITO'] },
  { pattern: /exposicion|presentacion|disertacion/, codes: ['EXPOSICION', 'ORAL'] },
  { pattern: /\boral/, codes: ['ORAL'] },
  { pattern: /participacion|foro/, codes: ['PARTICIPACION', 'ORAL'] },
  { pattern: /laboratorio|practico/, codes: ['LABORATORIO'] },
  { pattern: /proyecto/, codes: ['PROYECTO'] },
  { pattern: /en clase/, codes: ['TRABAJO_EN_CLASE'] },
  { pattern: /domiciliario|deberes|para la casa/, codes: ['TRABAJO_DOMICILIARIO'] },
]

/** Si el nombre no dice nada, la clase de actividad: un cuestionario es un escrito; un foro, participación. */
const MODULE_HINTS: Readonly<Record<string, readonly string[]>> = {
  quiz: ['ESCRITO'],
  forum: ['PARTICIPACION', 'ORAL'],
  assign: ['TAREA_MOODLE', 'TRABAJO_DOMICILIARIO'],
  workshop: ['TRABAJO_DOMICILIARIO', 'TAREA_MOODLE'],
}

/** Todo lo demás: una tarea de Moodle o, si el catálogo no la tiene, algún tipo de Otras. */
const FALLBACK_CODES: readonly string[] = ['TAREA_MOODLE', 'TRABAJO_DOMICILIARIO']

function firstByCode(types: readonly MoodleActivityType[], codes: readonly string[]): string | null {
  for (const code of codes) {
    const found = types.find((type) => type.code.toUpperCase() === code)
    if (found) return found.id
  }
  return null
}

/**
 * El tipo que se propone para una actividad de Moodle: por lo que dice su nombre («Escrito 1» →
 * Escrito) o, si no dice nada, por la clase de actividad (un cuestionario es un escrito, una tarea
 * es «Tarea de Moodle»). Es una propuesta: el docente la cambia antes de importar.
 */
export function suggestActivityTypeId(
  item: { name: string; itemModule: string | null },
  types: readonly MoodleActivityType[],
): string {
  const name = fold(item.name)
  for (const hint of NAME_HINTS) {
    if (!hint.pattern.test(name)) continue
    const found = firstByCode(types, hint.codes)
    if (found) return found
  }
  return (
    firstByCode(types, MODULE_HINTS[item.itemModule ?? ''] ?? []) ??
    firstByCode(types, FALLBACK_CODES) ??
    types.find((type) => activityCategory(type) === 'other')?.id ??
    types[0]?.id ??
    ''
  )
}

/** «Va a Ev (evaluaciones escritas)»: la columna de la planilla en la que cae un tipo. */
export function destinationText(type: Pick<MoodleActivityType, 'code' | 'category'>): string {
  const category = activityCategory(type)
  if (category === 'other') return 'Va a Otras'
  return `Va a ${ACTIVITY_CATEGORY_LABEL[category]} (${ACTIVITY_CATEGORY_TITLE[category].toLowerCase()})`
}

/**
 * Por qué todavía no se puede importar, en el orden en que se resuelve; `null` si se puede. Lo dice
 * la pantalla junto al botón: un botón gris sin motivo obliga a adivinar qué falta.
 */
export function importBlockedReason(params: {
  selectedCount: number
  /** El nombre de una actividad marcada sin tipo, si la hay. */
  missingTypeFor: string | null
  /** Alguna marcada se importa por primera vez: necesita tramo. */
  needsPeriod: boolean
  periodId: string
  scaleId: string
}): string | null {
  if (params.selectedCount === 0) return 'Marcá al menos una actividad.'
  if (params.missingTypeFor) return `Elegí el tipo de «${params.missingTypeFor}».`
  if (params.needsPeriod && !params.periodId) return 'Elegí el tramo para las actividades nuevas.'
  if (!params.scaleId) return 'Elegí la escala.'
  return null
}
