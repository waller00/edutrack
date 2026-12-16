/**
 * Cómo se dice en pantalla quién hizo un cambio del historial de la libreta y cuándo, el mismo en
 * el historial del alumno, de la planificación y del informe del grupo.
 */

const ORIGIN_NOTE: Record<string, string> = {
  ADMIN_CORRECTION: 'corrección de administración',
  MOODLE_IMPORT: 'importada de Moodle',
}

/** «16/12/26 10:02 · Ana Pérez (corrección de administración)». */
export function historyStamp(iso: string, name: string | null, origin: string): string {
  const when = new Intl.DateTimeFormat('es-UY', {
    timeZone: 'America/Montevideo',
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(iso))
  const who = name ?? 'Sin autor'
  const note = ORIGIN_NOTE[origin]
  return note ? `${when} · ${who} (${note})` : `${when} · ${who}`
}

/** Nombre en pantalla de cada texto con historial. */
export const TEXT_FIELD_LABELS: Record<string, string> = {
  PLANNING_FORMATIVE: 'Planificación formativa',
  PLANNING_REPLANNING: 'Replanificación',
  PLANNING_ATTACHMENTS: 'Material adjunto',
  GROUP_REPORT: 'Informe del grupo',
}

/** Nombre en pantalla de cada dato de una evaluación con historial. */
export const ASSESSMENT_FIELD_LABELS: Record<string, string> = {
  periodId: 'tramo',
  date: 'fecha',
  title: 'título',
  gradingScaleId: 'escala',
  activityTypeId: 'tipo',
  description: 'descripción',
  notes: 'notas',
}

export type AssessmentFieldChange = { from: string | null; to: string | null; fromLabel?: string | null; toLabel?: string | null }

function shownValue(field: string, value: string | null, label: string | null | undefined): string {
  if (value == null || value === '') return 'sin dato'
  // De los ids se muestra el nombre que tenían al guardarse; si se perdió, que no aparezca un id.
  if (field === 'periodId' || field === 'gradingScaleId' || field === 'activityTypeId') return label ?? 'sin nombre'
  if (field === 'date') {
    const [y, m, d] = value.split('-')
    return `${d}/${m}/${y}`
  }
  return `«${value}»`
}

/** «tramo: 1.er tramo → 2.º tramo · fecha: 04/05/2026 → 11/05/2026», en el orden de la evaluación. */
export function assessmentChangeText(changes: Record<string, AssessmentFieldChange | undefined>): string {
  return Object.keys(ASSESSMENT_FIELD_LABELS)
    .flatMap((field) => {
      const change = changes[field]
      if (!change) return []
      const from = shownValue(field, change.from, change.fromLabel)
      const to = shownValue(field, change.to, change.toLabel)
      return [`${ASSESSMENT_FIELD_LABELS[field]}: ${from} → ${to}`]
    })
    .join(' · ')
}
