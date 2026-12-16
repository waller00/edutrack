'use client'

import { useState } from 'react'
import { History, Loader2 } from 'lucide-react'
import { api } from '@/lib/api/client'
import { formatGrade } from '@/lib/gradebook/grade-scale'
import { assessmentChangeText, historyStamp, type AssessmentFieldChange } from '@/lib/gradebook/history'

type GradeChange = {
  id: string
  assessmentTitle: string | null
  assessmentDate: string | null
  previousValueHundredths: number | null
  newValueHundredths: number | null
  previousIsAbsent: boolean | null
  newIsAbsent: boolean | null
  /** Primera carga: dice quién puso la nota. */
  initialEntry?: boolean
  deleted: boolean
  commentChanged?: boolean
  previousComment?: string | null
  newComment?: string | null
  origin: string
  changedByName: string | null
  changedAt: string
}

type PeriodChange = {
  id: string
  periodName: string
  previousValueHundredths: number | null
  newValueHundredths: number | null
  previousMeetingValueHundredths: number | null
  newMeetingValueHundredths: number | null
  previousConductValueHundredths: number | null
  newConductValueHundredths: number | null
  judgementChanged: boolean
  previousJudgement?: string | null
  origin: string
  changedByName: string | null
  changedAt: string
}

type AssessmentChange = {
  id: string
  assessmentTitle: string | null
  assessmentDate: string | null
  changes: Record<string, AssessmentFieldChange | undefined>
  origin: string
  changedByName: string | null
  changedAt: string
}

type HistoryData = { grades: GradeChange[]; periods: PeriodChange[]; assessments?: AssessmentChange[] }

function gradeText(value: number | null, absent: boolean | null): string {
  if (absent) return 'no rindió'
  return value == null ? 'sin nota' : formatGrade(value)
}

function commentText(change: GradeChange): string | null {
  if (!change.commentChanged) return null
  if (change.initialEntry) return change.newComment ? `comentario «${change.newComment}»` : null
  const before = change.previousComment ? `«${change.previousComment}»` : 'sin comentario'
  const after = change.newComment ? `«${change.newComment}»` : 'sin comentario'
  return `comentario: ${before} → ${after}`
}

/** «cargada: 8 · comentario «Buen trabajo»», «7 → 9», «nota 7 borrada». */
export function gradeChangeText(change: GradeChange): string {
  const parts: string[] = []
  const before = gradeText(change.previousValueHundredths, change.previousIsAbsent)
  const after = gradeText(change.newValueHundredths, change.newIsAbsent)
  if (change.deleted) parts.push(`nota ${before} borrada`)
  else if (change.initialEntry) parts.push(`cargada: ${after}`)
  else if (before !== after) parts.push(`${before} → ${after}`)
  const comment = commentText(change)
  if (comment) parts.push(comment)
  return parts.join(' · ')
}

/** «R 9 → 11 · conducta cargada», sólo de lo que cambió en esa fila. Sin anterior, es la carga. */
export function periodChangeText(change: PeriodChange): string {
  const parts: string[] = []
  const pairs = [
    ['C', change.previousValueHundredths, change.newValueHundredths],
    ['R', change.previousMeetingValueHundredths, change.newMeetingValueHundredths],
  ] as const
  for (const [label, before, after] of pairs) {
    if (before != null) parts.push(`${label} ${formatGrade(before)} → ${after == null ? 'sin nota' : formatGrade(after)}`)
    else if (after != null) parts.push(`${label} cargada: ${formatGrade(after)}`)
  }
  if (change.previousConductValueHundredths != null) parts.push('conducta cambiada')
  else if (change.newConductValueHundredths != null) parts.push('conducta cargada')
  if (change.judgementChanged) parts.push(change.previousJudgement?.trim() ? 'informe cambiado' : 'informe cargado')
  return parts.join(' · ')
}

function assessmentLabel(title: string | null, date: string | null): string {
  return `${title ?? 'Evaluación'}${date ? ` (${date})` : ''}:`
}

/**
 * Historial de un alumno en la libreta (§6.2): quién cargó, cambió o borró cada nota (y su
 * comentario), quién cargó o corrigió C, R, conducta o informe, y los cambios de las evaluaciones
 * que lo incluyen (tramo, escala, fecha). Se carga al abrirlo.
 */
export default function StudentHistory({ gradeBookId, studentId }: { gradeBookId: string; studentId: string }) {
  const [history, setHistory] = useState<HistoryData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function load() {
    if (history || loading) return
    setLoading(true)
    try {
      setHistory(await api<HistoryData>(`/gradebook/${gradeBookId}/history?studentId=${encodeURIComponent(studentId)}`))
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar el historial')
    } finally {
      setLoading(false)
    }
  }

  const assessments = history?.assessments ?? []
  const empty = history && history.grades.length === 0 && history.periods.length === 0 && assessments.length === 0

  return (
    <details
      className="rounded border border-slate-200 bg-white px-3 py-2 text-sm"
      onToggle={(e) => {
        if ((e.target as HTMLDetailsElement).open) void load()
      }}
    >
      <summary className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700">
        <History className="h-4 w-4" aria-hidden />
        Historial de cambios
      </summary>
      <div className="mt-2 space-y-2">
        {loading && (
          <p className="flex items-center gap-2 text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            Cargando…
          </p>
        )}
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
        {empty && <p className="text-slate-500">Sin cambios registrados.</p>}
        {history && history.periods.length > 0 && (
          <ul className="space-y-1">
            {history.periods.map((change) => (
              <li key={change.id}>
                <span className="font-medium text-slate-800">{change.periodName}:</span> {periodChangeText(change)}
                <span className="block text-xs text-slate-500">{historyStamp(change.changedAt, change.changedByName, change.origin)}</span>
              </li>
            ))}
          </ul>
        )}
        {assessments.length > 0 && (
          <ul className="space-y-1">
            {assessments.map((change) => (
              <li key={change.id}>
                <span className="font-medium text-slate-800">{assessmentLabel(change.assessmentTitle, change.assessmentDate)}</span>{' '}
                evaluación cambiada — {assessmentChangeText(change.changes)}
                <span className="block text-xs text-slate-500">{historyStamp(change.changedAt, change.changedByName, change.origin)}</span>
              </li>
            ))}
          </ul>
        )}
        {history && history.grades.length > 0 && (
          <ul className="space-y-1">
            {history.grades.map((change) => (
              <li key={change.id}>
                <span className="font-medium text-slate-800">{assessmentLabel(change.assessmentTitle, change.assessmentDate)}</span>{' '}
                {gradeChangeText(change)}
                <span className="block text-xs text-slate-500">{historyStamp(change.changedAt, change.changedByName, change.origin)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  )
}
