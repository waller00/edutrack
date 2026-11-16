import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import JustificationRangesPanel from './JustificationRangesPanel'
import { api } from '@/lib/api/client'

const nav = vi.hoisted(() => ({ query: 'tab=justificaciones', replace: vi.fn() }))
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.query),
  usePathname: () => '/admin/student-attendance',
  useRouter: () => ({ replace: nav.replace, push: vi.fn() }),
}))
vi.mock('@/lib/api/client', () => ({ api: vi.fn() }))
vi.mock('@/contexts/AdminSchoolYearContext', () => ({ useOptionalAdminSchoolYear: () => null }))
const mockedApi = vi.mocked(api)

const STUDENT = { id: 'st-1', firstName: 'Ana', lastName: 'Díaz', documentId: '5123', courseName: '7 EBI' }
const RANGE = {
  id: 'r-1',
  studentId: 'st-1',
  fromYmd: '2026-10-05',
  toYmd: '2026-10-07',
  reason: 'Viaje familiar',
  notes: 'Constancia en secretaría',
  createdAt: '2026-10-05T12:00:00.000Z',
  revokedAt: null,
  student: STUDENT,
}

let list: { data: unknown[]; pagination: Record<string, number>; summary: Record<string, number> }

function listOf(data: unknown[], pagination: Partial<Record<string, number>> = {}) {
  return {
    data,
    pagination: { page: 1, pageSize: 50, total: data.length, totalPages: 1, ...pagination },
    summary: { total: pagination.total ?? data.length, active: data.length, revoked: 0 },
  }
}

/** Las consultas de la lista, en orden: lo que va después de `?`. */
function listQueries(): string[] {
  return mockedApi.mock.calls
    .map(([path]) => String(path))
    .filter((path) => path.startsWith('/admin/student-attendance/justification-ranges?'))
    .map((path) => path.split('?')[1])
}

beforeEach(() => {
  vi.clearAllMocks()
  nav.query = 'tab=justificaciones'
  list = listOf([RANGE])
  mockedApi.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.startsWith('/admin/student-attendance/groups')) return { data: [{ id: 'co-7', name: '7 EBI' }, { id: 'co-8', name: '8 EBI' }] } as never
    if (path.includes('/justification-ranges/students')) return { data: [STUDENT] } as never
    if (init?.method === 'POST' && path.endsWith('/revoke')) return {} as never
    if (init?.method === 'POST') return { justifiedCount: 2, range: { id: 'r-2' } } as never
    if (path.startsWith('/admin/student-attendance/justification-ranges?')) return list as never
    return {} as never
  })
})

describe('<JustificationRangesPanel /> la lista', () => {
  it('muestra los justificativos del ciclo; el nombre abre la ficha del estudiante', async () => {
    render(<JustificationRangesPanel />)

    const link = await screen.findByRole('link', { name: 'Díaz, Ana' })
    expect(link).toHaveAttribute('href', '/admin/student-attendance?studentId=st-1')
    expect(screen.getByText('7 EBI · 5123')).toBeInTheDocument()
    expect(screen.getByText('05/10/26 al 07/10/26')).toBeInTheDocument()
    expect(screen.getByText('Viaje familiar')).toBeInTheDocument()
    expect(screen.getByText('Activo')).toBeInTheDocument()
    expect(screen.getByText('1 justificativo')).toBeInTheDocument()
    expect(listQueries()).toEqual(['page=1&pageSize=50'])
  })

  it('busca por nombre, cédula o motivo al dejar de escribir', async () => {
    render(<JustificationRangesPanel />)
    await screen.findByRole('link', { name: 'Díaz, Ana' })

    fireEvent.change(screen.getByRole('searchbox', { name: 'Estudiante o motivo' }), { target: { value: 'diaz viaje' } })

    await waitFor(() => expect(listQueries()).toContain('q=diaz+viaje&page=1&pageSize=50'))
  })

  it('filtra por curso, por estado y por período con el calendario', async () => {
    render(<JustificationRangesPanel />)
    await screen.findByRole('link', { name: 'Díaz, Ana' })

    fireEvent.change(await screen.findByLabelText('Curso'), { target: { value: 'co-8' } })
    await waitFor(() => expect(listQueries()).toContain('courseOfferingId=co-8&page=1&pageSize=50'))

    fireEvent.click(within(screen.getByRole('group', { name: 'Filtrar justificativos por estado' })).getByRole('button', { name: 'Revocados' }))
    await waitFor(() => expect(listQueries()).toContain('courseOfferingId=co-8&status=revoked&page=1&pageSize=50'))

    fireEvent.click(screen.getByRole('button', { name: /^Período/ }))
    fireEvent.change(screen.getByLabelText('Fecha inicio'), { target: { value: '01/10/2026' } })
    fireEvent.change(screen.getByLabelText('Fecha fin'), { target: { value: '31/10/2026' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }))
    await waitFor(() =>
      expect(listQueries()).toContain('from=2026-10-01&to=2026-10-31&courseOfferingId=co-8&status=revoked&page=1&pageSize=50'),
    )
    expect(screen.getByText('2 filtros activos')).toBeInTheDocument()

    // Limpiar deja el estado, que tiene sus botones a la vista.
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar' }))
    await waitFor(() => expect(listQueries().at(-1)).toBe('status=revoked&page=1&pageSize=50'))
  })

  it('sin resultados, distingue un ciclo sin justificativos de un filtro que no encuentra', async () => {
    list = listOf([])
    render(<JustificationRangesPanel />)
    expect(await screen.findByText('Todavía no se cargó ningún justificativo en este ciclo.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Activos' }))
    expect(await screen.findByText('No hay justificativos con esos filtros.')).toBeInTheDocument()
  })

  it('pagina de a 50', async () => {
    list = listOf([RANGE], { total: 120, totalPages: 3 })
    render(<JustificationRangesPanel />)
    const pages = await screen.findByRole('navigation', { name: 'Páginas de justificativos' })
    expect(pages).toHaveTextContent('Página 1 de 3 · 120 justificativos')

    fireEvent.click(within(pages).getByRole('button', { name: 'Siguiente' }))
    await waitFor(() => expect(listQueries()).toContain('page=2&pageSize=50'))
  })

  it('revocar pide confirmación en la fila y vuelve a cargar la lista', async () => {
    render(<JustificationRangesPanel />)
    fireEvent.click(await screen.findByRole('button', { name: 'Revocar el justificativo de Ana Díaz' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sí, revocar' }))

    await waitFor(() =>
      expect(mockedApi).toHaveBeenCalledWith('/admin/student-attendance/justification-ranges/r-1/revoke', { method: 'POST' }),
    )
    expect(await screen.findByRole('status')).toHaveTextContent('Justificativo revocado')
    await waitFor(() => expect(listQueries()).toHaveLength(2))
  })

  it('si la lista no carga, lo dice', async () => {
    mockedApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/admin/student-attendance/justification-ranges?')) throw new Error('No se pudieron cargar los justificativos')
      return { data: [] } as never
    })
    render(<JustificationRangesPanel />)
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron cargar los justificativos')
  })

  it('un justificativo revocado no se vuelve a revocar', async () => {
    list = listOf([{ ...RANGE, revokedAt: '2026-10-06T12:00:00.000Z' }])
    render(<JustificationRangesPanel />)
    expect(await screen.findByText('Revocado')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Revocar el justificativo/ })).not.toBeInTheDocument()
  })
})

describe('<JustificationRangesPanel /> nuevo justificativo', () => {
  async function openAndPickStudent() {
    render(<JustificationRangesPanel />)
    fireEvent.click(await screen.findByRole('button', { name: /Nuevo justificativo/ }))
    const panel = await screen.findByRole('dialog', { name: 'Nuevo justificativo' })
    fireEvent.change(within(panel).getByLabelText('Estudiante'), { target: { value: 'diaz' } })
    fireEvent.click(await within(panel).findByRole('button', { name: /Díaz, Ana/ }))
    return panel
  }

  it('elige al estudiante, marca el período en el calendario y guarda', async () => {
    const panel = await openAndPickStudent()
    expect(mockedApi).toHaveBeenCalledWith('/admin/student-attendance/justification-ranges/students?q=diaz')
    expect(within(panel).getByText('Díaz, Ana · 7 EBI')).toBeInTheDocument()

    fireEvent.click(within(panel).getByRole('button', { name: /^Período del justificativo/ }))
    fireEvent.change(within(panel).getByLabelText('Fecha inicio'), { target: { value: '05/10/2026' } })
    fireEvent.change(within(panel).getByLabelText('Fecha fin'), { target: { value: '07/10/2026' } })
    fireEvent.click(within(panel).getByRole('button', { name: 'Aplicar' }))
    fireEvent.click(within(panel).getByRole('button', { name: 'Viaje familiar' }))
    fireEvent.click(within(panel).getByRole('button', { name: 'Cargar justificativo' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Se justificaron 2 faltas ya marcadas en esos días.')
    const post = mockedApi.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(post?.[0]).toBe('/admin/student-attendance/justification-ranges')
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({
      studentId: 'st-1',
      fromYmd: '2026-10-05',
      toYmd: '2026-10-07',
      reason: 'Viaje familiar',
      notes: null,
    })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nuevo justificativo' })).not.toBeInTheDocument())
    await waitFor(() => expect(listQueries()).toHaveLength(2))
  })

  it('avisa cuando ningún estudiante coincide', async () => {
    mockedApi.mockImplementation(async (path: string) => {
      if (path.includes('/justification-ranges/students')) return { data: [] } as never
      if (path.startsWith('/admin/student-attendance/justification-ranges?')) return list as never
      return { data: [] } as never
    })
    render(<JustificationRangesPanel />)
    fireEvent.click(await screen.findByRole('button', { name: /Nuevo justificativo/ }))
    const panel = await screen.findByRole('dialog', { name: 'Nuevo justificativo' })
    fireEvent.change(within(panel).getByLabelText('Estudiante'), { target: { value: 'zzz' } })
    expect(await within(panel).findByText('Ningún estudiante con matrícula activa coincide.')).toBeInTheDocument()
  })

  it('sin motivo no deja guardar', async () => {
    const panel = await openAndPickStudent()
    expect(within(panel).getByRole('button', { name: 'Cargar justificativo' })).toBeDisabled()
  })

  it('«Cambiar estudiante» vuelve al buscador', async () => {
    const panel = await openAndPickStudent()
    fireEvent.click(within(panel).getByRole('button', { name: 'Cambiar estudiante' }))
    expect(within(panel).getByLabelText('Estudiante')).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: 'Cargar justificativo' })).not.toBeInTheDocument()
  })

  it('con ?action=nuevo abre la carga directo, y al cerrarla saca el parámetro', async () => {
    nav.query = 'tab=justificaciones&action=nuevo'
    render(<JustificationRangesPanel />)
    const panel = await screen.findByRole('dialog', { name: 'Nuevo justificativo' })

    fireEvent.click(within(panel).getByRole('button', { name: 'Cerrar' }))

    expect(nav.replace).toHaveBeenCalledWith('/admin/student-attendance?tab=justificaciones', { scroll: false })
    expect(screen.queryByRole('dialog', { name: 'Nuevo justificativo' })).not.toBeInTheDocument()
  })
})
