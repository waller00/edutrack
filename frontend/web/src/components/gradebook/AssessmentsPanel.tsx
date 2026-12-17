'use client'

import { useCallback, useEffect, useState } from 'react'
import { ClipboardList, Loader2, Plus } from 'lucide-react'
import { api } from '@/lib/api/client'
import { gradablePeriods, type LibretaPeriod } from '@/lib/gradebook/period-blocks'
import { todayYmdUruguay } from '@/lib/libreta/absence-day'
import { useOptionalLibreta } from '@/contexts/LibretaContext'
import GradeSheet from './GradeSheet'

type Period = LibretaPeriod
type Scale = { id: string; name: string; kind: 'NUMERIC' | 'ORDINAL'; decimals: number }
type ActivityType = { id: string; name: string; scope: 'GLOBAL' | 'TEACHER' }

type Assessment = {
  id: string
  periodId: string
  period: Period | null
  date: string
  title: string
  activityType: { id: string; name: string } | null
  gradingScale: Scale | null
  gradedCount: number
  /** Las notas sueltas de la carta no se listan acá: esta planilla es la del grupo. */
  scope?: 'GROUP' | 'INDIVIDUAL'
}

type Options = {
  periods: Period[]
  scales: Scale[]
  activityTypes: ActivityType[]
  /** Escala del nivel de la libreta (1–10 o 1–12). */
  periodScale?: Scale | null
}

/** La escala del nivel; sólo si no está sembrada, la primera numérica activa. */
function levelScaleId(options: Options): string {
  const fallback = options.scales.find((s) => s.kind === 'NUMERIC') ?? options.scales[0]
  return options.periodScale?.id ?? fallback?.id ?? ''
}

function NewAssessmentForm({
  options,
  onCreate,
  busy,
}: {
  options: Options
  onCreate: (body: Record<string, unknown>) => Promise<void>
  busy: boolean
}) {
  const [title, setTitle] = useState('')
  // Día civil de Uruguay: `toISOString()` da el día siguiente después de las 21 h.
  const [date, setDate] = useState(todayYmdUruguay)
  const [periodId, setPeriodId] = useState('')
  const [activityTypeId, setActivityTypeId] = useState('')
  const gradingScaleId = levelScaleId(options)

  const canSubmit = title.trim() !== '' && periodId !== '' && gradingScaleId !== '' && !busy

  return (
    <form
      className="grid gap-2 rounded-xl border border-gray-200 bg-white p-3 sm:grid-cols-5"
      onSubmit={(e) => {
        e.preventDefault()
        if (!canSubmit) return
        void onCreate({
          title: title.trim(),
          date,
          periodId,
          gradingScaleId,
          ...(activityTypeId ? { activityTypeId } : {}),
        }).then(() => setTitle(''))
      }}
    >
      <label className="sm:col-span-2">
        <span className="mb-1 block text-xs text-gray-600">Título</span>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Escrito 1"
          className="w-full rounded border border-gray-300 px-2 py-1.5 text-sm"
        />
      </label>
      <label>
        <span className="mb-1 block text-xs text-gray-600">Fecha</span>
        <input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          className="w-full rounded border border-gray-300 px-2 py-1.5 text-sm"
        />
      </label>
      <label>
        <span className="mb-1 block text-xs text-gray-600">Período</span>
        <select
          value={periodId}
          onChange={(e) => setPeriodId(e.target.value)}
          className="w-full rounded border border-gray-300 px-2 py-1.5 text-sm"
        >
          <option value="">Elegí…</option>
          {gradablePeriods(options.periods).map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
      </label>
      <label className="sm:col-span-2">
        <span className="mb-1 block text-xs text-gray-600">Tipo de actividad (opcional)</span>
        <select
          value={activityTypeId}
          onChange={(e) => setActivityTypeId(e.target.value)}
          className="w-full rounded border border-gray-300 px-2 py-1.5 text-sm"
        >
          <option value="">Sin especificar</option>
          {options.activityTypes.map((t) => (
            <option key={t.id} value={t.id}>{t.name}</option>
          ))}
        </select>
      </label>
      <div className="flex items-end sm:col-span-3">
        <button
          type="submit"
          disabled={!canSubmit}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-emerald-700 disabled:opacity-50"
        >
          <Plus className="h-4 w-4" aria-hidden />
          Crear evaluación
        </button>
      </div>
    </form>
  )
}

export default function AssessmentsPanel({
  gradeBookId,
  canGrade,
  allowCreate = true,
  onChanged,
}: {
  gradeBookId: string
  canGrade: boolean
  /** Mostrar el alta acá. Calificaciones la hace con "Calificar a todo el grupo". */
  allowCreate?: boolean
  /** Se creó una evaluación o se guardaron notas: las cartas tienen que recargarse. */
  onChanged?: () => void
}) {
  const [assessments, setAssessments] = useState<Assessment[]>([])
  const [options, setOptions] = useState<Options | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const libreta = useOptionalLibreta()
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [list, opts] = await Promise.all([
        api<{ data: Assessment[] }>(`/gradebook/${gradeBookId}/assessments`),
        api<Options>(`/gradebook/${gradeBookId}/options`),
      ])
      setAssessments(list.data.filter((a) => a.scope !== 'INDIVIDUAL'))
      setOptions(opts)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron cargar las evaluaciones')
    } finally {
      setLoading(false)
    }
  }, [gradeBookId])

  useEffect(() => {
    void load()
  }, [load])

  async function create(body: Record<string, unknown>) {
    setBusy(true)
    setError(null)
    try {
      const res = await api<{ data: Assessment }>(`/gradebook/${gradeBookId}/assessments`, {
        method: 'POST',
        body: JSON.stringify(body),
      })
      setSelected(res.data.id)
      await load()
      onChanged?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la evaluación')
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <p className="flex items-center gap-2 py-6 text-sm text-gray-500">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        Cargando evaluaciones…
      </p>
    )
  }

  return (
    <section className="space-y-3">
      <header className="flex items-center gap-2">
        <ClipboardList className="h-4 w-4 text-gray-400" aria-hidden />
        <h2 className="text-sm font-semibold text-gray-900">Evaluaciones</h2>
      </header>

      {error && (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      )}

      {canGrade && allowCreate && options && <NewAssessmentForm options={options} onCreate={create} busy={busy} />}

      {assessments.length === 0 ? (
        <p className="rounded-xl border border-gray-200 bg-white px-4 py-5 text-sm text-gray-500">
          Todavía no hay evaluaciones del grupo en esta libreta.
        </p>
      ) : (
        <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
          {assessments.map((a) => (
            <li key={a.id}>
              <button
                type="button"
                onClick={() => {
                  // Cerrar la planilla, o abrir otra, tiraba las notas escritas sin guardar.
                  if (libreta && !libreta.confirmLeave()) return
                  setSelected(selected === a.id ? null : a.id)
                }}
                aria-expanded={selected === a.id}
                className="flex w-full items-baseline gap-3 px-4 py-2 text-left transition hover:bg-gray-50"
              >
                <span className="text-sm font-medium text-gray-900">{a.title}</span>
                <span className="text-xs text-gray-500">{a.date}</span>
                {a.period && <span className="text-xs text-gray-500">· {a.period.name}</span>}
                {a.activityType && <span className="text-xs text-gray-500">· {a.activityType.name}</span>}
                <span className="ml-auto text-xs text-gray-500">{a.gradedCount} calificadas</span>
              </button>
              {selected === a.id && (
                <div className="border-t border-gray-100 bg-gray-50/50 px-4 py-3">
                  <GradeSheet
                    gradeBookId={gradeBookId}
                    assessmentId={a.id}
                    onSaved={() => {
                      void load()
                      onChanged?.()
                    }}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
