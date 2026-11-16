'use client'

import Link from 'next/link'
import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { FileCheck2, Loader2, Plus, Search, X } from 'lucide-react'
import { api } from '@/lib/api/client'
import { formatValidationErrorFromApi } from '@/lib/api/validation-message'
import { withSchoolYear } from '@/lib/admin/school-year-query'
import { useOptionalAdminSchoolYear } from '@/contexts/AdminSchoolYearContext'
import { todayYmdUruguay } from '@/lib/libreta/absence-day'
import {
  EMPTY_RANGE_FILTERS,
  RANGE_STATUS_OPTIONS,
  activeRangeFilterCount,
  buildRangeListQuery,
  rangeDates,
  rangePeriodLabel,
  rangesCountLabel,
  savedRangeMessage,
  type RangeFilters,
} from '@/lib/admin/justification-ranges'
import { PendingButtonContent } from '@/components/common/PendingButtonContent'
import DateRangePicker from '@/components/forms/DateRangePicker'
import ScrollRegion from '@/components/common/ScrollRegion'
import { studentMatches } from '@/components/forms/StudentCombobox'

export type RangeStudent = {
  id: string
  firstName: string
  lastName: string
  documentId: string | null
  courseName?: string | null
}

export type JustificationRange = {
  id: string
  studentId: string
  fromYmd: string
  toYmd: string
  reason: string
  notes: string | null
  createdAt: string
  revokedAt: string | null
  student?: RangeStudent
}

type RangeList = {
  data: JustificationRange[]
  pagination: { page: number; pageSize: number; total: number; totalPages: number }
  summary: { total: number; active: number; revoked: number }
}

type Group = { id: string; name: string }

const REASON_PRESETS = ['Licencia médica', 'Viaje familiar', 'Duelo', 'Trámite']
const NEW_RANGE_TITLE_ID = 'new-justification-title'

function fullName(s: RangeStudent): string {
  return `${s.lastName}, ${s.firstName}`
}

/** Alta de un justificativo para el estudiante elegido: el período se marca en el calendario. */
export function RangeForm({ student, onSaved, onCancel, initialDate }: { student: RangeStudent; onSaved: (message: string) => void; onCancel?: () => void; initialDate?: string }) {
  const id = useId()
  const scopedQuery = useOptionalAdminSchoolYear()?.schoolYearScopedQuery ?? ''
  const schoolYearId = new URLSearchParams(scopedQuery).get('schoolYearId')
  const [period, setPeriod] = useState(() => {
    const day = initialDate ?? todayYmdUruguay()
    return { startDate: day, endDate: day }
  })
  const [reason, setReason] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const reasonRef = useRef<HTMLInputElement>(null)
  const focusOnMount = Boolean(onCancel)
  useEffect(() => {
    if (!focusOnMount) return
    formRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    reasonRef.current?.focus({ preventScroll: true })
  }, [student.id, initialDate, focusOnMount])

  const { fromYmd, toYmd } = rangeDates(period)
  const canSave = !saving && Boolean(fromYmd) && reason.trim().length >= 3

  async function submit() {
    setSaving(true)
    setError(null)
    try {
      const res = await api<{ justifiedCount: number }>('/admin/student-attendance/justification-ranges', {
        method: 'POST',
        body: JSON.stringify({ studentId: student.id, fromYmd, toYmd, reason, notes: notes.trim() || null, ...(schoolYearId ? { schoolYearId } : {}) }),
      })
      setReason('')
      setNotes('')
      onSaved(savedRangeMessage(res.justifiedCount))
    } catch (e) {
      setError(formatValidationErrorFromApi(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form ref={formRef} className="space-y-3" onSubmit={(event) => { event.preventDefault(); if (canSave) void submit() }}>
      <p className="text-sm text-gray-600">Marcá el día o el período y el motivo. Se justifican las faltas ya registradas y las que se registren en esos días.</p>
      <DateRangePicker label="Período del justificativo" startDate={period.startDate} endDate={period.endDate} presets={[]} onChange={setPeriod} />
      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">Motivos frecuentes</legend>
        {REASON_PRESETS.map((preset) => (
          <button key={preset} type="button" onClick={() => setReason(preset)} className={`rounded-full border px-3 py-1.5 text-xs font-medium ${reason === preset ? 'border-emerald-400 bg-emerald-50 text-emerald-800' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}>{preset}</button>
        ))}
      </fieldset>
      <div className="space-y-1">
        <label htmlFor={`${id}-reason`} className="block text-xs font-medium uppercase tracking-wide text-gray-500">Motivo *</label>
        <input
          ref={reasonRef}
          id={`${id}-reason`}
          className="input-field w-full text-sm"
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Certificado médico, viaje familiar, trámite…"
        />
      </div>
      <div className="space-y-1">
        <label htmlFor={`${id}-notes`} className="block text-xs font-medium uppercase tracking-wide text-gray-500">Notas</label>
        <textarea id={`${id}-notes`} className="input-field w-full text-sm" rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      <div className="flex justify-end gap-2">
        {onCancel && <button type="button" disabled={saving} className="btn-secondary text-sm" onClick={onCancel}>Cancelar</button>}
        <button type="submit" className="btn-primary text-sm" disabled={!canSave}>
          <PendingButtonContent pending={saving} pendingText="Guardando…" idle="Cargar justificativo" />
        </button>
      </div>
    </form>
  )
}

/** "Revocar" con la confirmación en la misma fila: lo ya justificado no cambia. */
function RevokeAction({ onRevoke, label }: { onRevoke: () => void; label?: string }) {
  const [confirming, setConfirming] = useState(false)
  if (!confirming) {
    return (
      <button type="button" aria-label={label} className="py-1 text-xs font-semibold text-red-700 hover:underline" onClick={() => setConfirming(true)}>
        Revocar
      </button>
    )
  }
  return (
    <span className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-gray-600">¿Revocar? Lo ya justificado no cambia.</span>
      <button type="button" className="font-semibold text-red-700 hover:underline" onClick={onRevoke}>
        Sí, revocar
      </button>
      <button type="button" className="text-gray-600 hover:underline" onClick={() => setConfirming(false)}>
        No
      </button>
    </span>
  )
}

/** Un justificativo en la ficha del estudiante. */
export function RangeRow({ range, onRevoke }: { range: JustificationRange; onRevoke?: (id: string) => void }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
      <div className="min-w-0">
        <p className="font-medium text-gray-900">
          {rangePeriodLabel(range.fromYmd, range.toYmd)}
          {range.revokedAt && <span className="ml-2 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600">Revocado</span>}
        </p>
        <p className="text-gray-600">{range.reason}</p>
        {range.notes && <p className="mt-1 whitespace-pre-wrap text-xs text-gray-500">{range.notes}</p>}
      </div>
      {!range.revokedAt && onRevoke && <RevokeAction onRevoke={() => onRevoke(range.id)} />}
    </li>
  )
}

function StatusBadge({ revoked }: { revoked: boolean }) {
  return revoked
    ? <span className="inline-flex rounded-full bg-gray-100 px-2 py-1 text-xs font-medium text-gray-600">Revocado</span>
    : <span className="inline-flex rounded-full bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-800">Activo</span>
}

function RangeFiltersCard({
  search,
  onSearch,
  filters,
  groups,
  onChange,
  onClear,
}: {
  search: string
  onSearch: (value: string) => void
  filters: RangeFilters
  groups: Group[]
  onChange: (values: Partial<RangeFilters>) => void
  onClear: () => void
}) {
  const id = useId()
  const active = activeRangeFilterCount({ ...filters, q: search })
  return (
    <div className="rounded-xl border border-gray-100 bg-white p-4 shadow-sm sm:p-5">
      <h3 className="mb-3 text-sm font-semibold text-slate-800">Buscar justificativos</h3>
      <div className="grid gap-3 md:grid-cols-3">
        <div>
          <label htmlFor={`${id}-q`} className="mb-1 block text-sm font-medium text-slate-700">Estudiante o motivo</label>
          <span className="relative block">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
            <input
              id={`${id}-q`}
              type="search"
              value={search}
              maxLength={80}
              onChange={(event) => onSearch(event.target.value)}
              placeholder="Nombre, cédula o motivo"
              className="input-field min-h-11 w-full pl-9"
            />
          </span>
        </div>
        <DateRangePicker startDate={filters.startDate} endDate={filters.endDate} onChange={onChange} />
        <div>
          <label htmlFor={`${id}-course`} className="mb-1 block text-sm font-medium text-slate-700">Curso</label>
          <select id={`${id}-course`} value={filters.courseOfferingId} onChange={(event) => onChange({ courseOfferingId: event.target.value })} className="select-field min-h-11">
            <option value="">Todos los cursos</option>
            {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
          </select>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="button" onClick={onClear} disabled={active === 0} className="btn-secondary text-sm disabled:cursor-not-allowed disabled:opacity-50">Limpiar</button>
        {active > 0 && <span className="text-xs text-slate-500">{active} {active === 1 ? 'filtro activo' : 'filtros activos'}</span>}
      </div>
    </div>
  )
}

function RangeListRow({ range, fichaHref, onRevoke }: { range: JustificationRange; fichaHref: (studentId: string) => string; onRevoke: (id: string) => void }) {
  const student = range.student
  const name = student ? `${student.firstName} ${student.lastName}` : 'el estudiante'
  const cell = 'block px-3 py-1 sm:table-cell sm:py-3'
  return (
    <tr className="block py-2 sm:table-row sm:py-0">
      <td className={cell}>
        {student ? <Link href={fichaHref(student.id)} className="font-semibold text-emerald-800 hover:underline">{fullName(student)}</Link> : <span className="text-slate-500">Estudiante</span>}
        <p className="mt-0.5 text-xs text-slate-500">{[student?.courseName, student?.documentId].filter(Boolean).join(' · ') || 'Sin curso'}</p>
      </td>
      <td className={`${cell} text-slate-700`}>
        <span className="text-slate-500 sm:hidden">Período: </span>
        {rangePeriodLabel(range.fromYmd, range.toYmd)}
      </td>
      <td className={`${cell} text-slate-700`}>
        <span className="break-words">{range.reason}</span>
        {range.notes && (
          <details className="mt-1 text-xs">
            <summary className="cursor-pointer font-medium text-slate-500">Ver notas</summary>
            <p className="mt-1 whitespace-pre-wrap break-words text-slate-600">{range.notes}</p>
          </details>
        )}
      </td>
      <td className={cell}><StatusBadge revoked={Boolean(range.revokedAt)} /></td>
      <td className={cell}>{!range.revokedAt && <RevokeAction label={`Revocar el justificativo de ${name}`} onRevoke={() => onRevoke(range.id)} />}</td>
    </tr>
  )
}

function RangeResults({
  list,
  loading,
  error,
  filtered,
  fichaHref,
  onRevoke,
  onPage,
}: {
  list: RangeList | null
  loading: boolean
  error: string | null
  filtered: boolean
  fichaHref: (studentId: string) => string
  onRevoke: (id: string) => void
  onPage: (page: number) => void
}) {
  if (error) return <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>
  if (!list) {
    return (
      <p role="status" className="flex items-center justify-center gap-2 py-8 text-sm text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin text-emerald-600" aria-hidden />
        Cargando justificativos…
      </p>
    )
  }
  if (list.data.length === 0) {
    return (
      <p className="rounded-xl border border-gray-100 bg-white py-8 text-center text-sm text-slate-500">
        {filtered ? 'No hay justificativos con esos filtros.' : 'Todavía no se cargó ningún justificativo en este ciclo.'}
      </p>
    )
  }
  const { page, totalPages, total } = list.pagination
  return (
    <div className="overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm" aria-busy={loading}>
      <ScrollRegion label="Justificativos de estudiantes" className="overflow-x-auto">
        <table className="block w-full text-left text-sm sm:table sm:min-w-[720px]">
          <thead className="hidden bg-gray-50 text-xs font-medium uppercase text-gray-500 sm:table-header-group">
            <tr>
              {['Estudiante', 'Período', 'Motivo', 'Estado', 'Acciones'].map((label) => <th key={label} scope="col" className="px-3 py-2.5">{label}</th>)}
            </tr>
          </thead>
          <tbody className="block divide-y divide-gray-100 sm:table-row-group">
            {list.data.map((range) => <RangeListRow key={range.id} range={range} fichaHref={fichaHref} onRevoke={onRevoke} />)}
          </tbody>
        </table>
      </ScrollRegion>
      {totalPages > 1 && (
        <nav aria-label="Páginas de justificativos" className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 px-4 py-3 text-sm text-gray-600">
          <span>Página {page} de {totalPages} · {rangesCountLabel(total)}</span>
          <span className="flex gap-2">
            <button type="button" disabled={loading || page <= 1} onClick={() => onPage(page - 1)} className="btn-secondary text-sm disabled:cursor-not-allowed disabled:opacity-50">Anterior</button>
            <button type="button" disabled={loading || page >= totalPages} onClick={() => onPage(page + 1)} className="btn-secondary text-sm disabled:cursor-not-allowed disabled:opacity-50">Siguiente</button>
          </span>
        </nav>
      )}
    </div>
  )
}

type PickableStudent = RangeStudent & { courseOfferingId: string | null }

/** La lista para elegir al estudiante: siempre a la vista, con su scroll, sin desplegable que se corte. */
function StudentPickList({
  students,
  groups,
  onPick,
}: {
  students: PickableStudent[] | null
  groups: Group[]
  onPick: (student: PickableStudent) => void
}) {
  const id = useId()
  const [courseId, setCourseId] = useState('')
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const loaded = students !== null
  useEffect(() => {
    if (loaded) searchRef.current?.focus()
  }, [loaded])

  const visible = (students ?? []).filter(
    (student) =>
      (!courseId || student.courseOfferingId === courseId) &&
      studentMatches({ studentId: student.id, firstName: student.firstName, lastName: student.lastName, documentId: student.documentId }, query),
  )
  const countText = `${visible.length} ${visible.length === 1 ? 'estudiante' : 'estudiantes'}`

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]">
        <div>
          <label htmlFor={`${id}-course`} className="mb-1 block text-sm font-medium text-slate-700">Curso</label>
          <select id={`${id}-course`} value={courseId} onChange={(event) => setCourseId(event.target.value)} className="select-field min-h-11">
            <option value="">Todos los cursos</option>
            {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-q`} className="mb-1 block text-sm font-medium text-slate-700">Buscar estudiante</label>
          <span className="relative block">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
            <input
              ref={searchRef}
              id={`${id}-q`}
              type="search"
              value={query}
              maxLength={80}
              disabled={!loaded}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                // Enter elige al único que coincide.
                if (event.key === 'Enter' && visible.length === 1) {
                  event.preventDefault()
                  onPick(visible[0]!)
                }
              }}
              placeholder={loaded ? 'Nombre, apellido o cédula' : 'Cargando estudiantes…'}
              className="input-field min-h-11 w-full pl-9"
            />
          </span>
        </div>
      </div>
      <p className="text-xs text-slate-500" aria-live="polite">{loaded ? countText : 'Cargando estudiantes…'}</p>
      <ul aria-label="Estudiantes" className="max-h-[50vh] min-h-[12rem] divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
        {loaded && visible.length === 0 && <li className="px-4 py-6 text-center text-sm text-slate-500">Ningún estudiante coincide.</li>}
        {visible.map((student) => (
          <li key={student.id}>
            <button
              type="button"
              onClick={() => onPick(student)}
              className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-emerald-50 focus:bg-emerald-50 focus:outline-none"
            >
              <span className="min-w-0 truncate font-medium text-slate-900">{fullName(student)}</span>
              <span className="shrink-0 text-xs text-slate-500">{[student.courseName, student.documentId].filter(Boolean).join(' · ')}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * "Nuevo justificativo": un cartel al medio. Primero el estudiante (curso, buscador y la lista a la
 * vista); elegido, el período, el motivo y las notas, con "Cambiar estudiante" para volver.
 */
function NewRangeDialog({ open, groups, onClose, onSaved }: { open: boolean; groups: Group[]; onClose: () => void; onSaved: (message: string) => void }) {
  const year = useOptionalAdminSchoolYear()?.schoolYearScopedQuery ?? ''
  const [students, setStudents] = useState<PickableStudent[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [student, setStudent] = useState<PickableStudent | null>(null)

  useEffect(() => {
    if (!open) {
      setStudent(null)
      return
    }
    let alive = true
    setLoadError(null)
    api<{ data: PickableStudent[] }>(withSchoolYear('/admin/student-attendance/justification-ranges/students', year))
      .then((res) => {
        if (alive) setStudents(res.data)
      })
      .catch(() => {
        if (!alive) return
        setStudents([])
        setLoadError('No se pudo cargar la lista de estudiantes. Volvé a intentar.')
      })
    return () => {
      alive = false
    }
  }, [open, year])

  useEffect(() => {
    if (!open) return
    // El Escape que cierra el calendario no cierra además el cartel.
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  return createPortal(
    <div role="presentation" className="responsive-modal" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby={NEW_RANGE_TITLE_ID} className="responsive-modal-panel max-w-2xl space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 id={NEW_RANGE_TITLE_ID} className="text-lg font-semibold text-gray-900">Nuevo justificativo</h2>
            <p className="text-sm text-slate-500">{student ? 'Marcá el período y el motivo.' : 'Elegí al estudiante.'}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar" className="rounded-lg p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600">
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>
        {loadError && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{loadError}</p>}
        {student ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm">
              <span className="font-medium text-emerald-900">
                {fullName(student)}
                {student.courseName ? ` · ${student.courseName}` : ''}
              </span>
              <button type="button" className="text-xs font-semibold text-emerald-800 hover:underline" onClick={() => setStudent(null)}>
                Cambiar estudiante
              </button>
            </div>
            <RangeForm key={student.id} student={student} onCancel={onClose} onSaved={onSaved} />
          </>
        ) : (
          <>
            <StudentPickList students={students} groups={groups} onPick={setStudent} />
            <div className="flex justify-end">
              <button type="button" className="btn-secondary text-sm" onClick={onClose}>Cancelar</button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}

/**
 * Justificativos de inasistencia: el certificado médico, la constancia de viaje o de duelo que
 * justifica las faltas de un estudiante en un período. Los cargan administración, dirección y
 * adscripción, para cualquier nivel, antes o después:
 * - cargado después, justifica en el momento las faltas ya marcadas en esos días;
 * - cargado antes, las faltas de esos días quedan justificadas al pasar lista.
 * La llegada tarde no se justifica.
 *
 * Funciona como las licencias del personal: la lista con período, curso, estado y búsqueda por
 * nombre, cédula o motivo, y "Nuevo justificativo" con el período en el calendario.
 * `?action=nuevo` abre la carga directo (el botón de "Por estudiante").
 */
export default function JustificationRangesPanel() {
  const schoolYearQuery = useOptionalAdminSchoolYear()?.schoolYearQuery ?? ''
  const params = useSearchParams()
  const pathname = usePathname() ?? '/admin/student-attendance'
  const router = useRouter()
  const [filters, setFilters] = useState<RangeFilters>(EMPTY_RANGE_FILTERS)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [refresh, setRefresh] = useState(0)
  const [list, setList] = useState<RangeList | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [groups, setGroups] = useState<Group[]>([])
  const [creating, setCreating] = useState(() => params?.get('action') === 'nuevo')

  // Los grupos son del ciclo: al cambiar de ciclo, el elegido deja de existir.
  useEffect(() => {
    let alive = true
    api<{ data: Group[] }>(withSchoolYear('/admin/student-attendance/groups', schoolYearQuery))
      .then((res) => {
        if (alive) setGroups(res.data)
      })
      .catch(() => {
        if (alive) setGroups([])
      })
    setFilters((current) => (current.courseOfferingId ? { ...current, courseOfferingId: '' } : current))
    setPage(1)
    return () => {
      alive = false
    }
  }, [schoolYearQuery])

  // La búsqueda se manda al dejar de escribir.
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilters((current) => (current.q.trim() === search.trim() ? current : { ...current, q: search }))
      setPage(1)
    }, 300)
    return () => clearTimeout(timer)
  }, [search])

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    api<RangeList>(withSchoolYear(`/admin/student-attendance/justification-ranges?${buildRangeListQuery(filters, page)}`, schoolYearQuery))
      .then((res) => {
        if (alive) setList(res)
      })
      .catch((e) => {
        if (alive) {
          setList(null)
          setError(formatValidationErrorFromApi(e))
        }
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [filters, page, schoolYearQuery, refresh])

  function updateFilters(values: Partial<RangeFilters>) {
    setFilters((current) => ({ ...current, ...values }))
    setPage(1)
  }

  function clearFilters() {
    setSearch('')
    setFilters((current) => ({ ...EMPTY_RANGE_FILTERS, status: current.status }))
    setPage(1)
  }

  function fichaHref(studentId: string): string {
    const next = new URLSearchParams(params?.toString())
    next.delete('tab')
    next.delete('action')
    next.set('studentId', studentId)
    return `${pathname}?${next}`
  }

  function closeNew() {
    setCreating(false)
    if (params?.get('action') !== 'nuevo') return
    const next = new URLSearchParams(params.toString())
    next.delete('action')
    router.replace(`${pathname}?${next}`, { scroll: false })
  }

  async function revoke(id: string) {
    setMessage(null)
    setActionError(null)
    try {
      await api(`/admin/student-attendance/justification-ranges/${id}/revoke`, { method: 'POST' })
      setMessage('Justificativo revocado. Las faltas que ya justificó no cambian.')
      setRefresh((value) => value + 1)
    } catch (e) {
      setActionError(formatValidationErrorFromApi(e))
    }
  }

  const filtered = activeRangeFilterCount(filters) > 0 || filters.status !== ''

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <FileCheck2 className="mt-1 h-5 w-5 shrink-0 text-emerald-600" aria-hidden />
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Justificativos</h2>
            <p className="mt-1 max-w-2xl text-sm text-slate-600">
              Certificado médico, viaje, duelo… Toda falta de esos días queda justificada: las ya marcadas, al cargarlo; las
              que se marquen después, al pasar lista. La llegada tarde no se justifica.
            </p>
          </div>
        </div>
        <button type="button" onClick={() => setCreating(true)} className="btn-primary inline-flex items-center gap-2">
          <Plus className="h-4 w-4" aria-hidden />
          Nuevo justificativo
        </button>
      </header>

      {message && <p role="status" className="rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900">{message}</p>}
      {actionError && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{actionError}</p>}

      <RangeFiltersCard search={search} onSearch={setSearch} filters={filters} groups={groups} onChange={updateFilters} onClear={clearFilters} />

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <fieldset className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
          <legend className="sr-only">Filtrar justificativos por estado</legend>
          {RANGE_STATUS_OPTIONS.map(({ value, label }) => (
            <button
              key={label}
              type="button"
              aria-pressed={filters.status === value}
              onClick={() => updateFilters({ status: value })}
              className={`min-h-10 rounded-lg px-3 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-400 ${filters.status === value ? 'bg-white text-emerald-700 shadow-sm' : 'text-slate-600 hover:bg-white/70'}`}
            >
              {label}
            </button>
          ))}
        </fieldset>
        <p className="text-sm text-slate-500">{loading ? 'Cargando…' : rangesCountLabel(list?.summary.total ?? 0)}</p>
      </div>

      <RangeResults list={list} loading={loading} error={error} filtered={filtered} fichaHref={fichaHref} onRevoke={(id) => void revoke(id)} onPage={setPage} />

      <NewRangeDialog
        open={creating}
        groups={groups}
        onClose={closeNew}
        onSaved={(text) => {
          setMessage(text)
          setActionError(null)
          closeNew()
          setRefresh((value) => value + 1)
        }}
      />
    </section>
  )
}
