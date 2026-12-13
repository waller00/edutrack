'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '@/lib/api/client'
import DateField from '@/components/forms/DateField'
import { PendingButtonContent } from '@/components/common/PendingButtonContent'
import { formatTimeInUruguay, getTodayYmdInUruguay } from '@/lib/forms/datetime-uy'
import { focusOnMount } from '@/lib/forms/focus-on-mount'
import {
  hasMarkOfType,
  manualMarkPreview,
  manualMarkSummaryLabel,
  type ManualMarkClass,
  type ManualMarkOptions,
  type ManualMarkType,
} from '@/lib/attendance/manual-mark'

export type RegisterStaffMarkPerson = { id: string; name: string }

/** Lo que viene precargado desde una fila «Sin marca»: persona, día y clase. */
export type RegisterStaffMarkInitial = {
  userId?: string
  date?: string
  eventId?: string
  type?: ManualMarkType
}

type Props = {
  people: readonly RegisterStaffMarkPerson[]
  initial?: RegisterStaffMarkInitial
  onClose: () => void
  /** Se guardó: el mensaje para la pantalla. */
  onSaved: (message: string) => void
}

const TITLE_ID = 'register-mark-title'
const INTRO_ID = 'register-mark-intro'
const REASON_MAX = 300
const DAY_MS = 86_400_000
const TYPES: readonly { value: ManualMarkType; label: string }[] = [
  { value: 'CHECK_IN', label: 'Entrada' },
  { value: 'CHECK_OUT', label: 'Salida' },
]

function classLabel(cls: ManualMarkClass): string {
  const when = `${formatTimeInUruguay(cls.startAt)}–${formatTimeInUruguay(cls.endAt)}`
  const what = [cls.subject ?? cls.title, cls.course, cls.orientation].filter(Boolean).join(' · ')
  const blocked = cls.blockedMessage ? ` — ${cls.blockedMessage}` : ''
  return `${when} · ${what}${cls.isSubstitution ? ' (suplencia)' : ''}${blocked}`
}

/** Las marcas que ya tiene la clase: «Entrada 10:02 · reloj · Salida: sin marca». */
function classMarksLine(cls: ManualMarkClass): string {
  const entry = cls.entry ? manualMarkSummaryLabel('CHECK_IN', cls.entry, formatTimeInUruguay) : 'Entrada: sin marca'
  const exit = cls.exit ? manualMarkSummaryLabel('CHECK_OUT', cls.exit, formatTimeInUruguay) : 'Salida: sin marca'
  return `${entry} · ${exit}`
}

function useClassOptions(userId: string, date: string) {
  const [options, setOptions] = useState<ManualMarkOptions | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setOptions(null)
    setError(null)
    if (!userId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return
    let cancelled = false
    setLoading(true)
    api<ManualMarkOptions>(`/attendance/manual-mark/options?userId=${encodeURIComponent(userId)}&date=${date}`)
      .then((data) => {
        // Sin lista de clases no se ofrece nada: nunca una pantalla rota.
        if (!cancelled) setOptions({ ...data, classes: Array.isArray(data?.classes) ? data.classes : [] })
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'No se pudieron cargar sus clases de ese día.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [userId, date])

  return { options, loading, error }
}

/**
 * Secretaría carga la marca de alguien del personal porque el reloj no la tomó. Es opcional: sin
 * marca, la clase es una ausencia. Ofrece sólo lo que después se puede guardar y dice, antes de
 * guardar, cómo va a quedar.
 */
export default function RegisterStaffMarkDialog({ people, initial, onClose, onSaved }: Props) {
  const today = getTodayYmdInUruguay()
  const earliest = getTodayYmdInUruguay(new Date(Date.now() - 30 * DAY_MS))
  const [userId, setUserId] = useState(initial?.userId ?? '')
  const [date, setDate] = useState(initial?.date ?? today)
  const [eventId, setEventId] = useState(initial?.eventId ?? '')
  const [type, setType] = useState<ManualMarkType>(initial?.type ?? 'CHECK_IN')
  const [time, setTime] = useState('')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [portalReady, setPortalReady] = useState(false)
  const { options, loading, error: optionsError } = useClassOptions(userId, date)

  useEffect(() => setPortalReady(true), [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // El Escape que cierra el calendario no cierra además el cartel.
      if (event.key === 'Escape' && !event.defaultPrevented) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const selected = options?.classes.find((cls) => cls.eventId === eventId) ?? null

  // La clase elegida tiene que ser de la lista de esa persona ese día, y una que admita carga.
  useEffect(() => {
    if (!options) return
    const current = options.classes.find((cls) => cls.eventId === eventId)
    if (current && !current.blockedReason) return
    setEventId(options.classes.find((cls) => !cls.blockedReason)?.eventId ?? '')
    // Sólo cuando llega otra lista: elegir a mano una clase no la vuelve a pisar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options])

  // Si ya tiene esa marca y le falta la otra, se ofrece la que falta.
  useEffect(() => {
    if (!selected || !hasMarkOfType(selected, type)) return
    const other: ManualMarkType = type === 'CHECK_IN' ? 'CHECK_OUT' : 'CHECK_IN'
    if (!hasMarkOfType(selected, other)) setType(other)
  }, [selected, type])

  const loadable = Boolean(selected && !selected.blockedReason && !hasMarkOfType(selected, type))
  const preview =
    loadable && selected && options && time
      ? manualMarkPreview({
          cls: selected,
          type,
          time,
          date,
          today,
          nowHhmm: formatTimeInUruguay(new Date()),
          lateToleranceMinutes: options.lateToleranceMinutes,
          earlyExitToleranceMinutes: options.earlyExitToleranceMinutes,
          formatTime: formatTimeInUruguay,
        })
      : null
  const canSave = loadable && Boolean(preview?.ok) && reason.trim().length > 0 && !saving

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!canSave) return
    setSaving(true)
    setError(null)
    try {
      await api('/attendance/manual-mark', {
        method: 'POST',
        body: JSON.stringify({ userId, eventId, date, type, time, reason: reason.trim() }),
      })
      const person = people.find((p) => p.id === userId)?.name ?? 'la persona'
      onSaved(`✅ ${type === 'CHECK_IN' ? 'Entrada' : 'Salida'} de las ${time} cargada a mano para ${person}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la marca.')
    } finally {
      setSaving(false)
    }
  }

  if (!portalReady) return null

  return createPortal(
    <div role="presentation" className="responsive-modal" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby={TITLE_ID} aria-describedby={INTRO_ID} className="responsive-modal-panel max-w-lg">
        <form onSubmit={submit} className="space-y-4">
          <div>
            <h2 id={TITLE_ID} className="text-lg font-semibold text-slate-900">
              Registrar marca
            </h2>
            <p id={INTRO_ID} className="mt-1 text-sm text-slate-600">
              Para cuando el reloj no tomó a alguien. Queda como «Cargada a mano», con tu nombre y el motivo, y la persona la
              ve en sus asistencias. Si después llega la marca del reloj, vale la del reloj.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="register-mark-person" className="mb-1 block text-xs font-medium text-slate-600">
                Persona
              </label>
              <select
                id="register-mark-person"
                ref={initial?.userId ? undefined : focusOnMount}
                value={userId}
                onChange={(event) => setUserId(event.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              >
                <option value="">Elegí a quién</option>
                {people.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="register-mark-date" className="mb-1 block text-xs font-medium text-slate-600">
                Día
              </label>
              <DateField
                id="register-mark-date"
                value={date}
                onChange={setDate}
                min={options?.earliestDate ?? earliest}
                max={options?.latestDate ?? today}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label htmlFor="register-mark-class" className="mb-1 block text-xs font-medium text-slate-600">
              Clase
            </label>
            <select
              id="register-mark-class"
              value={eventId}
              onChange={(event) => setEventId(event.target.value)}
              disabled={!options || options.classes.length === 0}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm disabled:bg-slate-50"
            >
              {!options && <option value="">{userId ? 'Buscando sus clases…' : 'Elegí primero a la persona'}</option>}
              {options && options.classes.length === 0 && <option value="">No tiene clases ese día</option>}
              {options?.classes.map((cls) => (
                <option key={cls.eventId} value={cls.eventId} disabled={Boolean(cls.blockedReason)}>
                  {classLabel(cls)}
                </option>
              ))}
            </select>
            {loading && <p className="mt-1 text-xs text-slate-500">Buscando sus clases…</p>}
            {optionsError && (
              <p role="alert" className="mt-1 text-xs text-red-700">
                {optionsError}
              </p>
            )}
            {selected && <p className="mt-1 text-xs text-slate-500">{classMarksLine(selected)}</p>}
          </div>

          <fieldset className="space-y-2">
            <legend className="mb-1 text-xs font-medium text-slate-600">Marca</legend>
            <div className="flex flex-wrap gap-2">
              {TYPES.map(({ value, label }) => {
                const taken = selected ? hasMarkOfType(selected, value) : false
                return (
                  <div key={value} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 has-[:checked]:border-emerald-400 has-[:checked]:bg-emerald-50">
                    <input
                      id={`register-mark-type-${value}`}
                      type="radio"
                      name="register-mark-type"
                      checked={type === value}
                      disabled={taken}
                      onChange={() => setType(value)}
                    />
                    <label htmlFor={`register-mark-type-${value}`} className="text-sm text-slate-800">
                      {label}
                      {taken ? ' (ya tiene: se corrige con «Editar»)' : ''}
                    </label>
                  </div>
                )
              })}
            </div>
          </fieldset>

          <div>
            <label htmlFor="register-mark-time" className="mb-1 block text-xs font-medium text-slate-600">
              Hora
            </label>
            <input
              id="register-mark-time"
              ref={initial?.userId ? focusOnMount : undefined}
              type="time"
              value={time}
              onChange={(event) => setTime(event.target.value)}
              className="w-40 rounded-lg border border-slate-200 px-3 py-2 text-sm"
            />
            {preview?.message && (
              <p role="status" className={`mt-1 text-xs ${preview.ok ? 'text-slate-600' : 'text-amber-800'}`}>
                {preview.message}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="register-mark-reason" className="mb-1 block text-xs font-medium text-slate-600">
              Motivo
            </label>
            <textarea
              id="register-mark-reason"
              value={reason}
              maxLength={REASON_MAX}
              rows={3}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Ej.: el reloj estaba sin luz; firmó la planilla en Secretaría."
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary text-sm" onClick={onClose}>
              Cancelar
            </button>
            <button type="submit" className="btn-primary text-sm" disabled={!canSave}>
              <PendingButtonContent pending={saving} pendingText="Guardando…" idle="Registrar marca" />
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}
