import { Cloud, CloudOff, RefreshCw, type LucideIcon } from 'lucide-react'

export type MoodlePushStatus = 'PENDING' | 'SYNCED' | 'SKIPPED' | 'FAILED'

/** Si la corrección hecha en EduTrack de una nota importada ya está en Moodle. */
export type MoodlePush = { status: MoodlePushStatus; message: string | null }

const LABEL: Record<MoodlePushStatus, string> = {
  PENDING: 'Se está pasando a Moodle…',
  SYNCED: 'También en Moodle',
  SKIPPED: 'Sólo en EduTrack',
  FAILED: 'No se pudo pasar a Moodle',
}

const ICON: Record<MoodlePushStatus, LucideIcon> = {
  PENDING: RefreshCw,
  SYNCED: Cloud,
  SKIPPED: CloudOff,
  FAILED: CloudOff,
}

const TONE: Record<MoodlePushStatus, string> = {
  PENDING: 'text-slate-600',
  SYNCED: 'text-emerald-800',
  SKIPPED: 'text-amber-800',
  FAILED: 'text-red-700',
}

/**
 * Junto a una nota importada de Moodle que se corrigió en EduTrack: si la corrección ya llegó a
 * Moodle y, si no, por qué. Con ícono y texto, nunca sólo color (RNF 7.2).
 */
export default function MoodlePushNote({ push }: { push: MoodlePush | null | undefined }) {
  if (!push) return null
  const Icon = ICON[push.status]
  return (
    <span className={`mt-0.5 flex items-start gap-1 text-xs ${TONE[push.status]}`}>
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>
        {LABEL[push.status]}
        {push.message && push.status !== 'SYNCED' && <span className="block text-slate-600">{push.message}</span>}
      </span>
    </span>
  )
}

type MoodleSource = { source?: 'MANUAL' | 'MOODLE_IMPORT' }

/** La evaluación vino de Moodle: corregir una nota la pasa también allá. */
export function isFromMoodle(assessment: MoodleSource): boolean {
  return assessment.source === 'MOODLE_IMPORT'
}

/** Chip «De Moodle» junto al tipo de la evaluación; nada si se cargó en EduTrack. */
export function MoodleSourceChip({ assessment }: { assessment: MoodleSource }) {
  if (!isFromMoodle(assessment)) return null
  return (
    <span className="ml-2 whitespace-nowrap rounded-full bg-orange-50 px-2 py-0.5 text-xs font-medium text-orange-800 ring-1 ring-orange-200">
      De Moodle
    </span>
  )
}

/** En el editor de una nota importada: lo que pasa en Moodle al guardar. */
export function MoodleEditNote({ assessment }: { assessment: MoodleSource }) {
  if (!isFromMoodle(assessment)) return null
  return (
    <p className="rounded border border-orange-200 bg-orange-50 px-2 py-1.5 text-xs text-orange-900">
      Viene de Moodle. Si cambiás la nota, también cambia en Moodle; «No rindió» y borrarla no se pasan.
    </p>
  )
}

/** La pregunta antes de borrar una nota: si vino de Moodle, allá queda la que tenía. */
export function deleteGradeQuestion(assessment: MoodleSource): string {
  return isFromMoodle(assessment)
    ? '¿Borrar esta calificación? En Moodle queda la nota que tenía.'
    : '¿Borrar esta calificación?'
}
