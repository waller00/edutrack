'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Plus } from 'lucide-react'
import ScrollRegion from '@/components/common/ScrollRegion'
import DateRangePicker from '@/components/forms/DateRangePicker'
import { api } from '@/lib/api/client'
import { formatValidationErrorFromApi } from '@/lib/api/validation-message'
import {
  groupNonWorkingDays,
  nonWorkingDaysLabel,
  nonWorkingPeriodLabel,
  nonWorkingTypeLabel,
  widenPeriod,
  type NonWorkingDay,
  type NonWorkingDayType,
  type NonWorkingRange,
} from '@/lib/admin/non-working-days'
import { withSchoolYear } from '@/lib/admin/school-year-query'
import { getAdminFlashMessageClass } from '@/lib/admin/ui-helpers'

type Period = { from: string; to: string }

type Props = {
  canCreate: boolean
  canUpdate: boolean
  canDelete: boolean
  /** El ciclo que se está mirando: con él abre la lista. */
  schoolYearPeriod: Period
  schoolYearQuery: string
  schoolYearId: string | null
}

const EMPTY_FORM = { from: '', to: '', type: 'NON_WORKING_DAY' as NonWorkingDayType, reason: '', notes: '' }

const errorCode = (error: unknown) => (error as { data?: { code?: string } } | null)?.data?.code

/** Feriados y días no laborables de la institución: se marcan, se editan y se borran por período. */
export default function NonWorkingDaysPanel({ canCreate, canUpdate, canDelete, schoolYearPeriod, schoolYearQuery, schoolYearId }: Props) {
  const [days, setDays] = useState<NonWorkingDay[]>([])
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState<Period>(schoolYearPeriod)
  const [form, setForm] = useState(EMPTY_FORM)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<NonWorkingRange | null>(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const reasonInput = useRef<HTMLInputElement>(null)
  const ranges = useMemo(() => groupNonWorkingDays(days), [days])

  async function load(period: Period) {
    setView(period)
    setLoading(true)
    try {
      const qs = new URLSearchParams(period).toString()
      const response = await api<{ data: NonWorkingDay[] }>(withSchoolYear(`/non-working-days?${qs}`, schoolYearQuery))
      setDays(response.data ?? [])
    } catch (error) {
      setMessage(formatValidationErrorFromApi(error))
    } finally {
      setLoading(false)
    }
  }

  // Cambiar de ciclo (selector global) vuelve a sus fechas.
  useEffect(() => {
    void load(schoolYearPeriod)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schoolYearQuery, schoolYearPeriod.from, schoolYearPeriod.to])

  // «Editar» está en la lista y el formulario, arriba: el foco lleva hasta él.
  useEffect(() => {
    if (editing) reasonInput.current?.focus()
  }, [editing])

  function closeForm() {
    setEditing(null)
    setForm(EMPTY_FORM)
    setFormOpen(false)
  }

  function startEditing(range: NonWorkingRange) {
    setMessage('')
    setForm({ from: range.from, to: range.to, type: range.type, reason: range.reason, notes: range.notes ?? '' })
    setFormOpen(true)
    setEditing(range)
  }

  function send(replace: boolean) {
    return api('/non-working-days', {
      method: editing ? 'PUT' : 'POST',
      body: JSON.stringify({
        from: form.from,
        to: form.to,
        type: form.type,
        reason: form.reason.trim(),
        notes: form.notes.trim() || undefined,
        // Uno nuevo es del ciclo elegido, para que aparezca bajo ese filtro; uno editado sigue en el suyo.
        schoolYearId: (editing ? editing.schoolYearId : schoolYearId) ?? undefined,
        ids: editing?.ids,
        replace: replace || undefined,
      }),
    })
  }

  /** Si hay días marcados con otro motivo, pregunta antes de reemplazarlos. `false`: no se guardó. */
  async function sendAskingToReplace(): Promise<boolean> {
    try {
      await send(false)
      return true
    } catch (error) {
      if (errorCode(error) !== 'DAYS_ALREADY_MARKED') throw error
      if (!confirm(`${(error as Error).message}\n\n¿Reemplazarlo por «${form.reason.trim()}»?`)) return false
      await send(true)
      return true
    }
  }

  async function save() {
    setMessage('')
    if (!form.from || !form.to || !form.reason.trim()) {
      setMessage('❌ Marcá los días en el calendario y escribí el motivo.')
      return
    }
    setSaving(true)
    try {
      if (!(await sendAskingToReplace())) return
      setMessage(`✅ ${nonWorkingPeriodLabel(form)} (${nonWorkingDaysLabel(form)}): ${form.reason.trim()}. Guardado.`)
      const saved = { from: form.from, to: form.to }
      closeForm()
      await load(widenPeriod(view, saved))
    } catch (error) {
      setMessage(formatValidationErrorFromApi(error))
    } finally {
      setSaving(false)
    }
  }

  async function remove(range: NonWorkingRange) {
    const what = range.from === range.to ? 'el' : `los ${nonWorkingDaysLabel(range)} del`
    if (!confirm(`¿Eliminar «${range.reason}», ${what} ${nonWorkingPeriodLabel(range)}? Vuelven a ser días laborables.`)) return
    setMessage('')
    try {
      await api('/non-working-days/remove', { method: 'POST', body: JSON.stringify({ ids: range.ids }) })
      setMessage(`✅ ${nonWorkingPeriodLabel(range)}: eliminado.`)
      if (editing) closeForm()
      await load(view)
    } catch (error) {
      setMessage(formatValidationErrorFromApi(error))
    }
  }

  const actions = (range: NonWorkingRange) => (
    <div className="flex shrink-0 gap-3 text-sm font-medium">
      {canUpdate && (
        <button type="button" onClick={() => startEditing(range)} aria-label={`Editar ${range.reason}, ${nonWorkingPeriodLabel(range)}`} className="text-emerald-700 hover:text-emerald-900">
          Editar
        </button>
      )}
      {canDelete && (
        <button type="button" onClick={() => void remove(range)} aria-label={`Eliminar ${range.reason}, ${nonWorkingPeriodLabel(range)}`} className="text-red-700 hover:text-red-900">
          Eliminar
        </button>
      )}
    </div>
  )

  return (
    <section className="space-y-4">
      {message && (
        <div className={`whitespace-pre-line rounded border p-4 ${getAdminFlashMessageClass(message)}`} role="alert">
          {message}
        </div>
      )}

      {(canCreate || editing) && (
        <details
          open={formOpen}
          onToggle={(event) => setFormOpen(event.currentTarget.open)}
          className="rounded-xl border border-gray-100 bg-white p-4 shadow-sm sm:p-5"
        >
          <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold text-gray-900 [&::-webkit-details-marker]:hidden">
            <Plus className="h-4 w-4 text-emerald-600" aria-hidden />
            {editing ? `Editar «${editing.reason}»` : 'Marcar feriado o día no laborable'}
            <ChevronDown className="ml-auto h-4 w-4" aria-hidden />
          </summary>
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
            <div className="lg:col-span-2">
              <DateRangePicker
                label="Qué días"
                emptyLabel="Elegí los días"
                startDate={form.from}
                endDate={form.to}
                presets={[]}
                onChange={({ startDate, endDate }) => setForm({ ...form, from: startDate, to: endDate })}
              />
              <p className="mt-1 text-xs text-gray-500">Marcá el primero y el último. Si es un solo día, marcá ese.</p>
            </div>
            <div>
              <label htmlFor="non-working-type" className="mb-1 block text-sm font-medium text-slate-700">Tipo</label>
              <select
                id="non-working-type"
                value={form.type}
                onChange={(e) => setForm({ ...form, type: e.target.value as NonWorkingDayType })}
                className="select-field min-h-11"
              >
                <option value="NON_WORKING_DAY">Día no laborable</option>
                <option value="HOLIDAY">Feriado</option>
              </select>
            </div>
            <div className="md:col-span-2 lg:col-span-4">
              <label htmlFor="non-working-reason" className="mb-1 block text-sm font-medium text-slate-700">Motivo</label>
              <input
                id="non-working-reason"
                ref={reasonInput}
                type="text"
                maxLength={160}
                value={form.reason}
                onChange={(e) => setForm({ ...form, reason: e.target.value })}
                className="input-field"
                placeholder="Ej: Vacaciones de julio"
              />
            </div>
            <div className="md:col-span-2 lg:col-span-4">
              <label htmlFor="non-working-notes" className="mb-1 block text-sm font-medium text-slate-700">Notas (opcional)</label>
              <textarea
                id="non-working-notes"
                maxLength={1000}
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                className="input-field"
                rows={2}
              />
            </div>
            <div className="flex flex-wrap gap-2 md:col-span-2 lg:col-span-4">
              <button type="button" disabled={saving} onClick={() => void save()} className="btn-primary w-full disabled:opacity-50 sm:w-auto">
                {editing ? 'Guardar cambios' : 'Guardar'}
              </button>
              {editing && (
                <button type="button" onClick={closeForm} className="btn-secondary w-full sm:w-auto">
                  Cancelar
                </button>
              )}
            </div>
          </div>
        </details>
      )}

      <div className="rounded-xl border border-gray-100 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 p-4 sm:px-5">
          <h2 className="text-lg font-semibold text-gray-900">Calendario no laborable</h2>
          <div className="w-full sm:max-w-sm">
            <DateRangePicker
              startDate={view.from}
              endDate={view.to}
              onChange={({ startDate, endDate }) => void load({ from: startDate || schoolYearPeriod.from, to: endDate || schoolYearPeriod.to })}
            />
          </div>
        </div>
        <ScrollRegion label="Tabla de días no laborables" className="hidden overflow-x-auto sm:block">
          <table className="w-full min-w-[720px] table-fixed divide-y divide-gray-200">
            <colgroup>
              <col className="w-[24%]" />
              <col className="w-[13%]" />
              <col className="w-[26%]" />
              <col className="w-[21%]" />
              <col className="w-[16%]" />
            </colgroup>
            <thead className="bg-gray-50">
              <tr>
                {['Días', 'Tipo', 'Motivo', 'Notas', 'Acciones'].map((heading) => (
                  <th key={heading} className="px-4 py-2.5 text-left text-xs font-medium uppercase text-gray-500">{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 bg-white">
              {loading || ranges.length === 0 ? (
                <tr><td colSpan={5} className="px-4 py-5 text-center text-gray-500">{loading ? 'Cargando…' : 'No hay días marcados'}</td></tr>
              ) : (
                ranges.map((range) => (
                  <tr key={range.ids[0]}>
                    <td className="px-4 py-3 text-sm text-gray-900">
                      {nonWorkingPeriodLabel(range)}
                      {range.from !== range.to && <span className="block text-xs text-gray-500">{nonWorkingDaysLabel(range)}</span>}
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-900">{nonWorkingTypeLabel(range.type)}</td>
                    <td className="break-words px-4 py-3 text-sm text-gray-900">{range.reason}</td>
                    <td className="break-words px-4 py-3 text-sm text-gray-600">{range.notes || '-'}</td>
                    <td className="px-4 py-3">{actions(range)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </ScrollRegion>

        <div className="space-y-3 p-4 sm:hidden">
          {loading || ranges.length === 0 ? (
            <div className="py-5 text-center text-sm text-gray-500">{loading ? 'Cargando…' : 'No hay días marcados'}</div>
          ) : (
            ranges.map((range) => (
              <div key={range.ids[0]} className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium text-gray-900">{nonWorkingPeriodLabel(range)}</div>
                    <div className="text-xs text-gray-500">
                      {nonWorkingTypeLabel(range.type)}
                      {range.from !== range.to && ` · ${nonWorkingDaysLabel(range)}`}
                    </div>
                  </div>
                  {actions(range)}
                </div>
                <div className="mt-2 text-sm text-gray-900">{range.reason}</div>
                {range.notes ? <div className="mt-1 text-sm text-gray-600">{range.notes}</div> : null}
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  )
}
