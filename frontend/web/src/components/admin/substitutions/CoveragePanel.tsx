'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import SidePanel from '@/components/common/SidePanel'
import DateRangePicker from '@/components/forms/DateRangePicker'
import { PendingButtonContent } from '@/components/common/PendingButtonContent'
import { getTodayYmdInUruguay } from '@/lib/forms/datetime-uy'
import { api } from '@/lib/api/client'
import { formatValidationErrorFromApi } from '@/lib/api/validation-message'
import {
  buildAssignments,
  datesInRange,
  dayChipLabel,
  defaultChoices,
  defaultRange,
  rangePresets,
  selectedCount,
  seriesLabel,
  seriesSchedule,
  type Coverage,
  type CoverageSeries,
  type DateRange,
  type SeriesChoice,
} from '@/lib/substitutions/leave-coverage'

const TITLE_ID = 'coverage-panel-title'

type Teacher = { id: string; name: string }

/** De dónde sale el período: una licencia, o uno que se elige acá (sin licencia). */
export type CoverageSource = { kind: 'leave'; leaveId: string } | { kind: 'period' }

type PeriodForm = { userId: string; range: DateRange; reason: string }

type Props = {
  /** `null` cierra el panel. */
  source: CoverageSource | null
  teachers: readonly Teacher[]
  onClose: () => void
  onSaved: (message: string) => void
}

const ymdLabel = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`

const EMPTY_FORM: PeriodForm = { userId: '', range: { startDate: '', endDate: '' }, reason: '' }

function coverageUrl(source: CoverageSource, form: PeriodForm): string {
  if (source.kind === 'leave') return `/medical-leaves/${source.leaveId}/coverage`
  const q = new URLSearchParams({ userId: form.userId, from: form.range.startDate, to: form.range.endDate })
  if (form.reason.trim()) q.set('reason', form.reason.trim())
  return `/substitutions/coverage?${q}`
}

/**
 * Quién cubre las clases de un docente en un período: el de su licencia o uno sin licencia.
 * Funciona igual en los dos casos: sus clases de esos días, cada una con su suplente, su período y
 * sus días. Cada día cubierto es una suplencia común: la clase queda suplida, el suplente pasa la
 * lista y marca, y entra a la libreta y a Moodle por ese tiempo. Lo único que cambia con licencia
 * es que al titular la ausencia le cuenta justificada.
 */
export default function CoveragePanel({ source, teachers, onClose, onSaved }: Props) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const [form, setForm] = useState<PeriodForm>(EMPTY_FORM)
  const [coverage, setCoverage] = useState<Coverage | null>(null)
  const [choices, setChoices] = useState<Record<string, SeriesChoice>>({})
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(async (from: CoverageSource, periodForm: PeriodForm, keepChoices = false) => {
    setLoading(true)
    setError('')
    try {
      const data = await api<Coverage>(coverageUrl(from, periodForm))
      setCoverage(data)
      if (!keepChoices) setChoices(defaultChoices(data, getTodayYmdInUruguay()))
    } catch (e: unknown) {
      setError(formatValidationErrorFromApi(e) || 'No se pudieron cargar sus clases.')
    } finally {
      setLoading(false)
    }
  }, [])

  const leaveId = source?.kind === 'leave' ? source.leaveId : null
  useEffect(() => {
    setCoverage(null)
    setForm(EMPTY_FORM)
    setError('')
    if (leaveId) void load({ kind: 'leave', leaveId }, EMPTY_FORM)
  }, [leaveId, source?.kind, load])

  const period = coverage?.period
  const options = teachers.filter((t) => t.id !== period?.userId)
  const toCover = selectedCount(choices)
  const today = getTodayYmdInUruguay()
  const presets = coverage ? rangePresets(coverage, today) : []
  const formReady = Boolean(form.userId && form.range.startDate && form.range.endDate)

  function setChoice(eventId: string, patch: Partial<SeriesChoice>) {
    setChoices((prev) => ({ ...prev, [eventId]: { ...(prev[eventId] ?? { substituteUserId: '', range: { startDate: '', endDate: '' }, dates: [] }), ...patch } }))
  }

  /** Marcar el período en el calendario elige los días de esa clase en ese rango. */
  function setRange(series: CoverageSeries, range: DateRange) {
    setChoice(series.eventId, { range, dates: datesInRange(series, range) })
  }

  function setAllRanges(range: DateRange) {
    if (!coverage) return
    setChoices((prev) =>
      Object.fromEntries(coverage.series.map((series) => [series.eventId, { ...(prev[series.eventId] ?? { substituteUserId: '' }), range, dates: datesInRange(series, range) }])),
    )
  }

  function toggleDate(eventId: string, ymd: string) {
    const dates = choices[eventId]?.dates ?? []
    setChoice(eventId, { dates: dates.includes(ymd) ? dates.filter((d) => d !== ymd) : [...dates, ymd] })
  }

  function setAllSubstitutes(substituteUserId: string) {
    setChoices((prev) => Object.fromEntries(Object.entries(prev).map(([id, c]) => [id, { ...c, substituteUserId }])))
  }

  async function save() {
    if (!source || !coverage) return
    setSaving(true)
    setError('')
    try {
      const assignments = buildAssignments(choices)
      const res =
        source.kind === 'leave'
          ? await api<{ created: number; skipped: number }>(`/medical-leaves/${source.leaveId}/coverage`, { method: 'POST', body: JSON.stringify({ assignments }) })
          : await api<{ created: number; skipped: number }>('/substitutions/coverage', {
              method: 'POST',
              body: JSON.stringify({ userId: coverage.period.userId, from: coverage.period.from, to: coverage.period.to, reason: coverage.period.reason, assignments }),
            })
      const skipped = res.skipped > 0 ? ` (${res.skipped} ya estaban cubiertas)` : ''
      onSaved(`✅ Suplencias asignadas: ${res.created} ${res.created === 1 ? 'clase' : 'clases'}${skipped}.`)
      await load(source, form)
    } catch (e: unknown) {
      setError(formatValidationErrorFromApi(e) || 'No se pudieron asignar las suplencias.')
    } finally {
      setSaving(false)
    }
  }

  async function removeSubstitution(substitutionId: string) {
    if (!source) return
    setRemovingId(substitutionId)
    setError('')
    try {
      await api(`/substitutions/${substitutionId}`, { method: 'DELETE' })
      await load(source, form, true)
    } catch (e: unknown) {
      setError(formatValidationErrorFromApi(e) || 'No se pudo quitar la suplencia.')
    } finally {
      setRemovingId(null)
    }
  }

  const title = source?.kind === 'leave' ? 'Suplencias de la licencia' : 'Suplencia por período'
  const justified = period?.leaveId
    ? `la falta de ${period.userName} la justifica la licencia`
    : `a ${period?.userName ?? ''} la falta le cuenta sin justificar, salvo que tenga licencia esos días`

  return (
    <SidePanel open={source !== null} onClose={onClose} labelledBy={TITLE_ID} initialFocusRef={closeRef} widthClass="max-w-xl">
      <div className="flex min-h-0 flex-1 flex-col text-sm">
        <header className="flex shrink-0 items-start justify-between gap-2 border-b border-gray-100 px-4 py-3">
          <div className="min-w-0">
            <h2 id={TITLE_ID} className="text-lg font-semibold text-gray-900">
              {title}
            </h2>
            {period && (
              <p className="text-gray-500">
                {period.userName} · del {ymdLabel(period.from)} al {ymdLabel(period.to)}
                {period.leaveId ? '' : ` · ${period.reason}`}
              </p>
            )}
          </div>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Cerrar" className="rounded-lg p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600">
            <X className="h-5 w-5" aria-hidden />
          </button>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
          {source?.kind === 'period' && !coverage && (
            <PeriodFormFields
              form={form}
              teachers={teachers}
              ready={formReady}
              loading={loading}
              onChange={setForm}
              onSubmit={() => void load(source, form)}
            />
          )}
          {source?.kind === 'period' && coverage && (
            <button type="button" className="text-xs font-medium text-emerald-700 hover:underline" onClick={() => setCoverage(null)}>
              Cambiar docente o período
            </button>
          )}
          {loading && !coverage && source?.kind === 'leave' && (
            <p className="flex items-center gap-2 text-gray-500">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Cargando sus clases…
            </p>
          )}
          {error && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-red-700">
              {error}
            </p>
          )}
          {coverage && coverage.series.length === 0 && <p className="text-gray-600">{coverage.period.userName} no tiene clases en esos días.</p>}
          {coverage && coverage.series.length > 0 && (
            <>
              <p className="text-gray-600">
                Cada día cubierto queda como clase suplida: {justified}. El suplente pasa la lista, marca en esas clases y entra a
                la libreta del grupo y a Moodle hasta 7 días después de su última clase.
              </p>
              {coverage.series.length > 1 && (
                <div className="grid gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="coverage-all" className="mb-1 block text-sm font-medium text-slate-700">
                      Mismo suplente para todas
                    </label>
                    <select id="coverage-all" className="input-field" defaultValue="" onChange={(e) => setAllSubstitutes(e.target.value)}>
                      <option value="">Elegir…</option>
                      {options.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <DateRangePicker label="Mismo período para todas" {...defaultRange(coverage, today)} presets={presets} onChange={setAllRanges} />
                </div>
              )}
              <ul className="space-y-3">
                {coverage.series.map((series) => (
                  <SeriesCard
                    key={series.eventId}
                    series={series}
                    choice={choices[series.eventId] ?? { substituteUserId: '', range: { startDate: '', endDate: '' }, dates: [] }}
                    options={options}
                    presets={presets}
                    removingId={removingId}
                    onSubstitute={(id) => setChoice(series.eventId, { substituteUserId: id })}
                    onRange={(range) => setRange(series, range)}
                    onToggleDate={(ymd) => toggleDate(series.eventId, ymd)}
                    onRemove={(id) => void removeSubstitution(id)}
                  />
                ))}
              </ul>
            </>
          )}
        </div>

        {coverage && coverage.series.length > 0 && (
          <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-gray-100 px-4 py-3">
            <span className="text-gray-600">{toCover === 0 ? 'Elegí suplente y días.' : `Se van a cubrir ${toCover} ${toCover === 1 ? 'clase' : 'clases'}.`}</span>
            <button type="button" className="btn-primary text-sm" disabled={toCover === 0 || saving} onClick={() => void save()}>
              <PendingButtonContent pending={saving} pendingText="Asignando…" idle="Asignar suplencias" />
            </button>
          </footer>
        )}
      </div>
    </SidePanel>
  )
}

/** Sin licencia: a quién se cubre, en qué período y por qué. */
function PeriodFormFields({
  form,
  teachers,
  ready,
  loading,
  onChange,
  onSubmit,
}: Readonly<{ form: PeriodForm; teachers: readonly Teacher[]; ready: boolean; loading: boolean; onChange: (form: PeriodForm) => void; onSubmit: () => void }>) {
  return (
    <div className="space-y-3">
      <div>
        <label htmlFor="coverage-titular" className="mb-1 block text-sm font-medium text-slate-700">
          A quién se cubre
        </label>
        <select id="coverage-titular" className="input-field" value={form.userId} onChange={(e) => onChange({ ...form, userId: e.target.value })}>
          <option value="">Elegir docente…</option>
          {teachers.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </div>
      <DateRangePicker label="Período" startDate={form.range.startDate} endDate={form.range.endDate} presets={[]} onChange={(range) => onChange({ ...form, range })} />
      <div>
        <label htmlFor="coverage-reason" className="mb-1 block text-sm font-medium text-slate-700">
          Motivo
        </label>
        <input
          id="coverage-reason"
          className="input-field"
          maxLength={200}
          placeholder="Ej.: curso de actualización"
          value={form.reason}
          onChange={(e) => onChange({ ...form, reason: e.target.value })}
        />
      </div>
      <button type="button" className="btn-primary text-sm" disabled={!ready || loading} onClick={onSubmit}>
        <PendingButtonContent pending={loading} pendingText="Buscando…" idle="Ver sus clases" />
      </button>
    </div>
  )
}

function SeriesCard({
  series,
  choice,
  options,
  presets,
  removingId,
  onSubstitute,
  onRange,
  onToggleDate,
  onRemove,
}: Readonly<{
  series: CoverageSeries
  choice: SeriesChoice
  options: readonly Teacher[]
  presets: Array<DateRange & { label: string }>
  removingId: string | null
  onSubstitute: (substituteUserId: string) => void
  onRange: (range: DateRange) => void
  onToggleDate: (ymd: string) => void
  onRemove: (substitutionId: string) => void
}>) {
  const selectId = `coverage-${series.eventId}`
  return (
    <li className="space-y-2 rounded-xl border border-gray-200 p-3">
      <div>
        <p className="font-medium text-gray-900">{seriesLabel(series)}</p>
        <p className="text-xs text-gray-500">{seriesSchedule(series)}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={selectId} className="mb-1 block text-sm font-medium text-slate-700">
            Suplente
          </label>
          <select id={selectId} className="input-field" value={choice.substituteUserId} onChange={(e) => onSubstitute(e.target.value)}>
            <option value="">Sin suplente</option>
            {options.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
        {/* Del 1 al 8 en el calendario: marca los días de esta clase en ese rango. */}
        <DateRangePicker label="Período" startDate={choice.range.startDate} endDate={choice.range.endDate} presets={presets} onChange={onRange} />
      </div>
      <fieldset>
        <legend className="mb-1 text-xs font-medium text-gray-700">Días</legend>
        <div className="flex flex-wrap gap-1.5">
          {series.occurrences.map((occ) =>
            occ.substitution ? (
              <span key={occ.ymd} className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-1 text-xs text-emerald-900">
                {dayChipLabel(occ.ymd)} · {occ.substitution.substituteName}
                <button
                  type="button"
                  disabled={removingId === occ.substitution.id}
                  onClick={() => onRemove(occ.substitution!.id)}
                  aria-label={`Quitar la suplencia del ${dayChipLabel(occ.ymd)}`}
                  className="rounded p-0.5 hover:bg-emerald-100 disabled:opacity-50"
                >
                  <X className="h-3 w-3" aria-hidden />
                </button>
              </span>
            ) : (
              <label key={occ.ymd} className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-gray-200 px-2 py-1 text-xs has-[:checked]:border-indigo-400 has-[:checked]:bg-indigo-50">
                <input type="checkbox" checked={choice.dates.includes(occ.ymd)} onChange={() => onToggleDate(occ.ymd)} />
                {dayChipLabel(occ.ymd)}
                {occ.past && <span className="text-gray-400">(ya pasó)</span>}
              </label>
            ),
          )}
        </div>
      </fieldset>
    </li>
  )
}
