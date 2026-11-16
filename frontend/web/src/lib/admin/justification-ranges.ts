import { formatYmdDisplay } from '@/lib/libreta/absence-day'

/**
 * La lista de justificativos de estudiantes (`GET /admin/student-attendance/justification-ranges`),
 * con los mismos filtros que las licencias del personal: período, curso, estado y una búsqueda por
 * nombre, cédula o motivo (sin tildes: la hace el backend).
 */

/** Activos: se siguen aplicando al pasar lista. Revocados: ya no. */
export type RangeStatus = '' | 'active' | 'revoked'

export type RangeFilters = {
  /** Nombre, apellido, cédula o motivo. */
  q: string
  startDate: string
  endDate: string
  courseOfferingId: string
  status: RangeStatus
}

export const EMPTY_RANGE_FILTERS: RangeFilters = { q: '', startDate: '', endDate: '', courseOfferingId: '', status: '' }

/** Justificativos por página, como las licencias. */
export const RANGE_PAGE_SIZE = 50

export const RANGE_STATUS_OPTIONS: ReadonlyArray<{ value: RangeStatus; label: string }> = [
  { value: '', label: 'Todos' },
  { value: 'active', label: 'Activos' },
  { value: 'revoked', label: 'Revocados' },
]

/** La consulta de la lista: sólo los filtros puestos. */
export function buildRangeListQuery(filters: RangeFilters, page: number, pageSize = RANGE_PAGE_SIZE): string {
  const params = new URLSearchParams()
  const q = filters.q.trim()
  if (q) params.set('q', q)
  if (filters.startDate) params.set('from', filters.startDate)
  if (filters.endDate) params.set('to', filters.endDate)
  if (filters.courseOfferingId) params.set('courseOfferingId', filters.courseOfferingId)
  if (filters.status) params.set('status', filters.status)
  params.set('page', String(page))
  params.set('pageSize', String(pageSize))
  return params.toString()
}

/** Cuántos filtros hay puestos, sin el estado: ése tiene sus botones a la vista. */
export function activeRangeFilterCount(filters: RangeFilters): number {
  return [filters.q.trim(), filters.startDate || filters.endDate, filters.courseOfferingId].filter(Boolean).length
}

/** "05/10/26" o "05/10/26 al 07/10/26". */
export function rangePeriodLabel(fromYmd: string, toYmd: string): string {
  return fromYmd === toYmd ? formatYmdDisplay(fromYmd) : `${formatYmdDisplay(fromYmd)} al ${formatYmdDisplay(toYmd)}`
}

/** Lo marcado en el calendario: un solo día es un justificativo de ese día. */
export function rangeDates(range: { startDate: string; endDate: string }): { fromYmd: string; toYmd: string } {
  const fromYmd = range.startDate || range.endDate
  return { fromYmd, toYmd: range.endDate || fromYmd }
}

export function rangesCountLabel(total: number): string {
  return `${total} ${total === 1 ? 'justificativo' : 'justificativos'}`
}

/** Al guardar: cuántas faltas ya marcadas justificó, o que las va a justificar al pasar lista. */
export function savedRangeMessage(justifiedCount: number): string {
  if (justifiedCount === 1) return 'Justificativo cargado. Se justificó 1 falta ya marcada en esos días.'
  if (justifiedCount > 1) return `Justificativo cargado. Se justificaron ${justifiedCount} faltas ya marcadas en esos días.`
  return 'Justificativo cargado. Las faltas de esos días van a quedar justificadas al pasar lista.'
}
