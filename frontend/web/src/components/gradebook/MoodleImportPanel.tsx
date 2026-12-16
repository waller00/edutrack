'use client'

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Download, Loader2, Lock } from 'lucide-react'
import { api } from '@/lib/api/client'
import ScrollRegion from '@/components/common/ScrollRegion'
import { formatGrade } from '@/lib/gradebook/grade-scale'
import {
  destinationText,
  importBlockedReason,
  moodleModuleLabel,
  suggestActivityTypeId,
  type MoodleActivityType,
} from '@/lib/gradebook/moodle-import'
import ActivityTypeOptions from './ActivityTypeOptions'

type RowStatus = 'NEW' | 'UPDATE' | 'UNCHANGED' | 'EDITED_IN_EDUTRACK'

type PreviewRow = {
  studentId: string
  studentName: string
  moodleRaw: number
  valueHundredths: number
  currentValueHundredths: number | null
  status: RowStatus
}

type Summary = { new: number; update: number; unchanged: number; editedInEduTrack: number }

/** La evaluación que la actividad ya generó en la libreta: reimportarla la actualiza. */
type ExistingImport = {
  assessmentId: string
  activityTypeId: string | null
  periodId: string
  periodName: string | null
  /** Su tramo está cerrado (o la libreta archivada): no se puede reimportar. */
  locked: boolean
}

type PreviewItem = {
  moodleGradeItemId: number
  name: string
  moodleMin: number
  moodleMax: number
  itemType: string
  itemModule: string | null
  /** Si una corrección en EduTrack se puede pasar a Moodle: sólo las actividades, no las columnas manuales. */
  canPushToMoodle: boolean
  existing: ExistingImport | null
  matched: number
  unmatched: number
  /** Vienen cuando hay escala elegida: lo mismo que va a hacer la importación, alumno por alumno. */
  rows?: PreviewRow[]
  summary?: Summary
}

type ImportResult = {
  name: string
  created: number
  updated: number
  skippedUnmatched: number
  skippedEditedInEduTrack?: number
  typeChanged?: boolean
}

type Preview = {
  moodleCourseId: number
  items: PreviewItem[]
  studentsWithoutMoodleAccount: number
}

type Option = { id: string; name: string }

/** Siempre en texto: el estado no puede depender sólo del color. */
const STATUS_TEXT: Record<RowStatus, string> = {
  NEW: 'Nueva',
  UPDATE: 'Se actualiza',
  UNCHANGED: 'Sin cambios',
  EDITED_IN_EDUTRACK: 'Corregida en EduTrack: no se toca',
}

const STATUS_CLASS: Record<RowStatus, string> = {
  NEW: 'text-emerald-800',
  UPDATE: 'text-blue-800',
  UNCHANGED: 'text-gray-500',
  EDITED_IN_EDUTRACK: 'text-amber-800',
}

/** Una corrección que ya se pasó a Moodle se ve igual de los dos lados: se dice. */
function statusText(row: PreviewRow): string {
  if (row.status === 'EDITED_IN_EDUTRACK' && row.valueHundredths === row.currentValueHundredths) {
    return 'Corregida en EduTrack · ya está igual en Moodle'
  }
  return STATUS_TEXT[row.status]
}

export function summaryText(summary: Summary): string {
  const parts: string[] = []
  if (summary.new > 0) parts.push(`${summary.new} nueva(s)`)
  if (summary.update > 0) parts.push(`${summary.update} se actualiza(n)`)
  if (summary.unchanged > 0) parts.push(`${summary.unchanged} sin cambios`)
  if (summary.editedInEduTrack > 0) parts.push(`${summary.editedInEduTrack} corregida(s) en EduTrack (no se toca)`)
  return parts.join(' · ')
}

/** "Importado: 3 nueva(s), 1 actualizada(s). 1 corregida(s) en EduTrack no se tocaron. 1 cambió de tipo." */
export function importResultText(results: readonly ImportResult[]): string {
  const created = results.reduce((acc, r) => acc + r.created, 0)
  const updated = results.reduce((acc, r) => acc + r.updated, 0)
  const kept = results.reduce((acc, r) => acc + (r.skippedEditedInEduTrack ?? 0), 0)
  const retyped = results.filter((r) => r.typeChanged).length
  const parts = [`Importado: ${created} nueva(s), ${updated} actualizada(s).`]
  if (kept > 0) parts.push(`${kept} corregida(s) en EduTrack no se tocaron.`)
  if (retyped > 0) parts.push(retyped === 1 ? '1 actividad cambió de tipo.' : `${retyped} actividades cambiaron de tipo.`)
  return parts.join(' ')
}

const number = (n: number) => n.toLocaleString('es-UY', { maximumFractionDigits: 2 })

function formatMoodle(raw: number, max: number): string {
  return `${number(raw)} / ${number(max)}`
}

/** «Ya importada como Escrito en 1.er tramo»: dónde quedó la vez anterior. */
function existingText(existing: ExistingImport, types: readonly MoodleActivityType[]): string {
  const type = types.find((t) => t.id === existing.activityTypeId)
  const where = existing.periodName ? ` en ${existing.periodName}` : ''
  return type ? `Ya importada como ${type.name}${where}.` : `Ya importada sin tipo (en Otras)${where}.`
}

function RowsTable({ item }: { item: PreviewItem }) {
  return (
    <ScrollRegion label={`Notas de ${item.name}`} className="overflow-x-auto rounded border border-gray-200">
      <table className="w-full min-w-[520px] text-xs">
        <thead className="bg-gray-50 text-left text-gray-500">
          <tr>
            <th scope="col" className="px-2 py-1.5 font-medium">Alumno</th>
            <th scope="col" className="px-2 py-1.5 font-medium">Moodle</th>
            <th scope="col" className="px-2 py-1.5 font-medium">Queda</th>
            <th scope="col" className="px-2 py-1.5 font-medium">Hoy en EduTrack</th>
            <th scope="col" className="px-2 py-1.5 font-medium">Estado</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {(item.rows ?? []).map((row) => (
            <tr key={row.studentId}>
              <td className="px-2 py-1.5 text-gray-900">{row.studentName}</td>
              <td className="px-2 py-1.5 text-gray-700">{formatMoodle(row.moodleRaw, item.moodleMax)}</td>
              <td className="px-2 py-1.5 font-medium text-gray-900">{formatGrade(row.valueHundredths)}</td>
              <td className="px-2 py-1.5 text-gray-700">{formatGrade(row.currentValueHundredths)}</td>
              <td className={`px-2 py-1.5 ${STATUS_CLASS[row.status]}`}>{statusText(row)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  )
}

function StepTitle({ children }: { children: React.ReactNode }) {
  return <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500">{children}</h4>
}

/** Paso 1: dónde van las actividades nuevas. Las ya importadas quedan donde están. */
function TargetFields({
  periods,
  scales,
  periodId,
  scaleId,
  onPeriod,
  onScale,
}: {
  periods: Option[]
  scales: Option[]
  periodId: string
  scaleId: string
  onPeriod: (id: string) => void
  onScale: (id: string) => void
}) {
  const periodFieldId = useId()
  const scaleFieldId = useId()
  return (
    <div className="space-y-2">
      <StepTitle>1. Dónde van</StepTitle>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor={periodFieldId} className="mb-1 block text-xs text-gray-600">Tramo</label>
          <select
            id={periodFieldId}
            value={periodId}
            onChange={(e) => onPeriod(e.target.value)}
            className="rounded border border-gray-300 px-2 py-1.5 text-sm"
          >
            <option value="">Elegí…</option>
            {periods.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={scaleFieldId} className="mb-1 block text-xs text-gray-600">Escala</label>
          <select
            id={scaleFieldId}
            value={scaleId}
            onChange={(e) => onScale(e.target.value)}
            className="rounded border border-gray-300 px-2 py-1.5 text-sm"
          >
            <option value="">Elegí…</option>
            {scales.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </div>
      </div>
      <p className="text-xs text-gray-500">
        Las notas se convierten proporcionalmente a la escala. Las actividades que ya importaste quedan en su tramo y
        con su escala.
      </p>
      {periods.length === 0 && (
        <p className="text-xs text-amber-800">
          No hay tramos abiertos: sólo se pueden reimportar las actividades que ya están en la libreta.
        </p>
      )}
    </div>
  )
}

/** El tipo de una actividad marcada, con la columna a la que va y qué pasa si después se corrige. */
function TypeField({
  item,
  typeId,
  types,
  onType,
}: {
  item: PreviewItem
  typeId: string
  types: readonly MoodleActivityType[]
  onType: (id: string) => void
}) {
  const fieldId = useId()
  const type = types.find((t) => t.id === typeId)
  return (
    <div className="ml-7 space-y-1 rounded-lg border border-emerald-100 bg-emerald-50/50 px-3 py-2">
      <label htmlFor={fieldId} className="block text-xs font-medium text-gray-700">
        Tipo de evaluación<span className="sr-only"> de {item.name}</span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <select
          id={fieldId}
          value={typeId}
          onChange={(e) => onType(e.target.value)}
          className="rounded border border-gray-300 bg-white px-2 py-1.5 text-sm"
        >
          {!typeId && <option value="">Elegí…</option>}
          <ActivityTypeOptions activityTypes={types} />
        </select>
        {type && <span className="text-xs font-medium text-emerald-800">{destinationText(type)}</span>}
      </div>
      <p className="text-xs text-gray-600">
        {item.canPushToMoodle
          ? 'Si después corregís una nota en EduTrack, también cambia en Moodle.'
          : 'Es una columna cargada a mano en Moodle: si corregís una nota en EduTrack, queda sólo acá.'}
      </p>
    </div>
  )
}

function ItemRow({
  item,
  typeId,
  types,
  onToggle,
  onType,
}: {
  item: PreviewItem
  /** `undefined`: la actividad no está marcada. */
  typeId: string | undefined
  types: readonly MoodleActivityType[]
  onToggle: () => void
  onType: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const checkboxId = useId()
  const checked = typeId !== undefined
  const locked = item.existing?.locked ?? false
  const hasRows = (item.rows?.length ?? 0) > 0
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <li className={`space-y-2 px-3 py-3 ${checked ? 'bg-emerald-50/30' : ''}`}>
      <div className="flex items-start gap-3">
        <input
          id={checkboxId}
          type="checkbox"
          checked={checked}
          disabled={locked}
          onChange={onToggle}
          className="mt-1 h-4 w-4 rounded border-gray-300"
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <label htmlFor={checkboxId} className="block text-sm font-medium text-gray-900">
            {item.name}
          </label>
          <p className="text-xs text-gray-600">
            {moodleModuleLabel(item)} · {number(item.moodleMin)} a {number(item.moodleMax)} en Moodle · {item.matched}{' '}
            nota(s)
            {item.unmatched > 0 && ` · ${item.unmatched} sin alumno en el grupo`}
          </p>
          {item.existing && <p className="text-xs text-gray-600">{existingText(item.existing, types)}</p>}
          {locked && (
            <p className="inline-flex items-center gap-1 text-xs text-amber-800">
              <Lock className="h-3.5 w-3.5" aria-hidden />
              Su tramo está cerrado: no se puede reimportar.
            </p>
          )}
        </div>
      </div>
      {checked && <TypeField item={item} typeId={typeId} types={types} onType={onType} />}
      {item.summary && hasRows && (
        <div className="ml-7 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-gray-700">{summaryText(item.summary)}</span>
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            className="inline-flex items-center gap-0.5 text-emerald-700 hover:underline"
          >
            <Chevron className="h-3.5 w-3.5" aria-hidden />
            {open ? 'Ocultar notas' : 'Ver notas'}
          </button>
        </div>
      )}
      {open && hasRows && (
        <div className="ml-7">
          <RowsTable item={item} />
        </div>
      )}
    </li>
  )
}

/** Paso 3: el botón dice cuántas actividades trae y, mientras no se pueda, por qué. */
function ImportFooter({
  count,
  reason,
  busy,
  onImport,
}: {
  count: number
  reason: string | null
  busy: boolean
  onImport: () => void
}) {
  let label = 'Importar'
  if (count === 1) label = 'Importar 1 actividad'
  else if (count > 1) label = `Importar ${count} actividades`
  return (
    <div className="space-y-2 border-t border-gray-100 pt-3">
      <StepTitle>3. Confirmar</StepTitle>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onImport}
          disabled={reason !== null || busy}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-emerald-700 disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />}
          {label}
        </button>
        {reason && <p className="text-xs text-gray-600">{reason}</p>}
      </div>
    </div>
  )
}

/** Marca o desmarca una actividad; al marcarla, con su tipo de antes o el que se propone. */
function toggled(selected: ReadonlyMap<number, string>, item: PreviewItem, types: readonly MoodleActivityType[]): Map<number, string> {
  const next = new Map(selected)
  if (next.has(item.moodleGradeItemId)) next.delete(item.moodleGradeItemId)
  else next.set(item.moodleGradeItemId, item.existing?.activityTypeId ?? suggestActivityTypeId(item, types))
  return next
}

/** Por qué todavía no se puede importar lo marcado (`null` si se puede). */
function blockedReason(params: {
  chosen: readonly PreviewItem[]
  selected: ReadonlyMap<number, string>
  types: readonly MoodleActivityType[]
  periodId: string
  scaleId: string
}): string | null {
  // Sin catálogo de tipos no se puede elegir: se importa sin tipo, como antes.
  const untyped = params.types.length > 0 ? params.chosen.find((item) => !params.selected.get(item.moodleGradeItemId)) : undefined
  return importBlockedReason({
    selectedCount: params.chosen.length,
    missingTypeFor: untyped?.name ?? null,
    needsPeriod: params.chosen.some((item) => !item.existing),
    periodId: params.periodId,
    scaleId: params.scaleId,
  })
}

/**
 * Importación Moodle → libreta.
 *
 * En tres pasos: dónde van (tramo y escala de las nuevas), qué traer (cada actividad con su tipo de
 * evaluación, que define la columna de la planilla) y confirmar. Antes de confirmar se ve, alumno
 * por alumno, la nota convertida, la que tiene hoy y si se crea, se actualiza o no se toca porque
 * alguien la corrigió en la libreta. Esas correcciones, además, se pasan a Moodle.
 */
export default function MoodleImportPanel({
  gradeBookId,
  periods,
  scales,
  activityTypes,
  defaultScaleId = '',
  onImported,
}: {
  gradeBookId: string
  /** Sólo los tramos abiertos: la pantalla no ofrece lo que después falla. */
  periods: Option[]
  scales: Option[]
  activityTypes: readonly MoodleActivityType[]
  /** La escala del nivel de la libreta, preelegida: importar en 1–10 a bachillerato es un error. */
  defaultScaleId?: string
  onImported: () => void
}) {
  const titleId = useId()
  const [preview, setPreview] = useState<Preview | null>(null)
  const [unavailable, setUnavailable] = useState<string | null>(null)
  /** Actividades marcadas, con el tipo elegido para cada una. */
  const [selected, setSelected] = useState<Map<number, string>>(new Map())
  const [periodId, setPeriodId] = useState('')
  const [scaleId, setScaleId] = useState(defaultScaleId)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const latest = useRef(0)

  // Con escala, el detalle alumno por alumno viene convertido a esa escala: cambiarla lo vuelve a pedir.
  const load = useCallback(async () => {
    const request = ++latest.current
    setLoading(true)
    const query = scaleId ? `?gradingScaleId=${encodeURIComponent(scaleId)}` : ''
    try {
      const next = await api<Preview>(`/gradebook/${gradeBookId}/moodle/preview${query}`)
      if (request !== latest.current) return
      setPreview(next)
      setUnavailable(null)
    } catch (err) {
      if (request !== latest.current) return
      // Sin Moodle configurado o sin curso sincronizado el panel se oculta: la libreta funciona igual.
      setUnavailable(err instanceof Error ? err.message : 'Moodle no disponible')
    } finally {
      if (request === latest.current) setLoading(false)
    }
  }, [gradeBookId, scaleId])

  useEffect(() => {
    void load()
  }, [load])

  const items = useMemo(() => preview?.items ?? [], [preview])
  const chosen = items.filter((item) => selected.has(item.moodleGradeItemId))
  const reason = blockedReason({ chosen, selected, types: activityTypes, periodId, scaleId })

  function toggle(item: PreviewItem) {
    setSelected(toggled(selected, item, activityTypes))
  }

  function chooseType(item: PreviewItem, typeId: string) {
    setSelected(new Map(selected).set(item.moodleGradeItemId, typeId))
  }

  async function runImport() {
    setBusy(true)
    setMessage(null)
    try {
      const res = await api<{ data: ImportResult[] }>(`/gradebook/${gradeBookId}/moodle/import`, {
        method: 'POST',
        body: JSON.stringify({
          items: chosen.map((item) => ({
            moodleGradeItemId: item.moodleGradeItemId,
            activityTypeId: selected.get(item.moodleGradeItemId) || null,
          })),
          periodId: periodId || null,
          gradingScaleId: scaleId,
        }),
      })
      setMessage({ kind: 'ok', text: importResultText(res.data) })
      setSelected(new Map())
      await load()
      onImported()
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'No se pudo importar' })
    } finally {
      setBusy(false)
    }
  }

  // Sólo la primera vez: al cambiar la escala el panel queda a la vista mientras se recalcula.
  if (loading && !preview && !unavailable) {
    return (
      <p className="flex items-center gap-2 py-4 text-sm text-gray-500">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        Consultando Moodle…
      </p>
    )
  }

  if (unavailable || !preview) {
    return (
      <p className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600">
        Importación desde Moodle no disponible: {unavailable}
      </p>
    )
  }

  return (
    <section aria-labelledby={titleId} className="space-y-4 rounded-xl border border-gray-200 bg-white p-4">
      <header className="space-y-1">
        <h3 id={titleId} className="flex items-center gap-2 text-sm font-semibold text-gray-900">
          <Download className="h-4 w-4 text-gray-400" aria-hidden />
          Importar notas desde Moodle
        </h3>
        <p className="text-xs text-gray-600">
          Elegí qué actividades traer y de qué tipo es cada una: el tipo decide la columna de la planilla. Antes de
          confirmar ves, alumno por alumno, cómo queda cada nota.
        </p>
      </header>

      {preview.studentsWithoutMoodleAccount > 0 && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span aria-hidden>▲ </span>
          {preview.studentsWithoutMoodleAccount} estudiante(s) del grupo no tienen cuenta Moodle sincronizada: sus notas
          no se van a poder traer.
        </p>
      )}

      {message && (
        <p
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={`rounded-lg px-3 py-2 text-sm ${message.kind === 'error' ? 'bg-red-50 text-red-800' : 'bg-green-50 text-green-800'}`}
        >
          {message.text}
        </p>
      )}

      {items.length === 0 ? (
        <p className="text-sm text-gray-500">El curso de Moodle no tiene actividades con nota.</p>
      ) : (
        <>
          <TargetFields
            periods={periods}
            scales={scales}
            periodId={periodId}
            scaleId={scaleId}
            onPeriod={setPeriodId}
            onScale={setScaleId}
          />
          <fieldset className="space-y-2">
            <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">2. Qué traer</legend>
            <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
              {items.map((item) => (
                <ItemRow
                  key={item.moodleGradeItemId}
                  item={item}
                  typeId={selected.get(item.moodleGradeItemId)}
                  types={activityTypes}
                  onToggle={() => toggle(item)}
                  onType={(typeId) => chooseType(item, typeId)}
                />
              ))}
            </ul>
          </fieldset>
          <ImportFooter count={chosen.length} reason={reason} busy={busy} onImport={() => void runImport()} />
        </>
      )}
    </section>
  )
}
