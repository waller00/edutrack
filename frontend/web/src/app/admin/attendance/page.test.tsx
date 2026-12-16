import { useOptionalAuth } from '@/contexts/AuthContext'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AdminAttendance from './page'
import { api } from '@/lib/api/client'

vi.mock('@/components/auth/RoleGuard', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div data-testid="guard">{children}</div>,
}))
vi.mock('@/components/common/PaginationControls', () => ({
  default: () => <nav data-testid="pagination" />,
}))

vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuth: vi.fn(() => ({ me: { role: 'ADMIN', permissions: [{ id: 'attendance.update', scope: 'all' }, { id: 'attendance.delete', scope: 'all' }, { id: 'exports.create', scope: 'all' }] } })) }))

vi.mock('@/lib/api/client', () => ({ api: vi.fn() }))
const mockedApi = vi.mocked(api)

const schoolYearContextMock = vi.hoisted(() => ({ current: null as any }))
vi.mock('@/contexts/AdminSchoolYearContext', () => ({
  useOptionalAdminSchoolYear: () => schoolYearContextMock.current,
}))

describe('AdminAttendance', () => {
  beforeEach(() => {
    mockedApi.mockReset()
    vi.restoreAllMocks()
    schoolYearContextMock.current = null
  })

  it('espera al ciclo lectivo y recién entonces pide la tabla y el resumen, una vez cada uno', async () => {
    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('attendance/all')) return { total: 0, page: 1, pageSize: 20, data: [] }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url).includes('attendance/stats'))
        return { totalAttendances: 0, presentCount: 0, absentCount: 0, lateCount: 0, medicalLeaveCount: 0, attendanceRate: 0, lateRate: 0, absenceRate: 0 }
      return {}
    })
    const attendanceCalls = () =>
      mockedApi.mock.calls.map(([url]) => String(url)).filter((url) => /attendance\/(all|stats)/.test(url))
    schoolYearContextMock.current = { loading: true, schoolYearQuery: '', allYears: false, selectedId: null, activeId: null }

    const { rerender } = render(<AdminAttendance />)

    await screen.findByRole('heading', { name: 'Asistencia del personal' })
    expect(screen.getByText('Cargando…')).toBeInTheDocument()
    expect(attendanceCalls()).toEqual([])

    schoolYearContextMock.current = { loading: false, schoolYearQuery: 'schoolYearId=sy-1', allYears: false, selectedId: 'sy-1', activeId: 'sy-1' }
    rerender(<AdminAttendance />)

    expect(await screen.findByText('0 registros totales')).toBeInTheDocument()
    expect(attendanceCalls()).toHaveLength(2)
    expect(attendanceCalls().filter((url) => url.includes('attendance/all'))).toHaveLength(1)
    expect(attendanceCalls().every((url) => url.includes('schoolYearId=sy-1'))).toBe(true)
  })

  it('carga asistencias vacías y muestra la pantalla de asistencias', async () => {
    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('attendance/all')) {
        return { total: 0, page: 1, pageSize: 20, data: [] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url).includes('attendance/stats'))
        return { totalAttendances: 0, presentCount: 0, absentCount: 0, lateCount: 0, medicalLeaveCount: 0, attendanceRate: 0, lateRate: 0, absenceRate: 0 }
      return {}
    })

    render(<AdminAttendance />)

    expect(await screen.findByRole('heading', { name: 'Asistencia del personal' })).toBeInTheDocument()
    expect((await screen.findAllByText('No hay registros de asistencia')).length).toBeGreaterThan(0)
    expect(screen.getByText('0 registros totales')).toBeInTheDocument()
  })

  it('muestra fila de asistencia', async () => {
    const rec = {
      id: 'a1',
      type: 'CHECK_IN' as const,
      status: 'PRESENT' as const,
      date: '2025-06-01',
      time: '2025-06-01T08:00:00.000Z',
      user: { id: 'u1', name: 'Pedro', email: 'p@b.com', role: 'STAFF' },
      event: { id: 'e1', title: 'Turno mañana', type: 'JORNADA_LABORAL', startTime: '2025-06-01T08:30:00.000Z', endTime: '2025-06-01T15:00:00.000Z' },
    }

    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('attendance/all')) {
        return { total: 1, page: 1, pageSize: 20, data: [rec] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url).includes('attendance/stats'))
        return { totalAttendances: 0, presentCount: 0, absentCount: 0, lateCount: 0, medicalLeaveCount: 0, attendanceRate: 0, lateRate: 0, absenceRate: 0 }
      return {}
    })

    render(<AdminAttendance />)

    expect((await screen.findAllByText('Turno mañana')).length).toBeGreaterThan(0)
    const row = screen.getAllByRole('row').find((r) => r.textContent?.includes('Pedro'))
    expect(row?.textContent).toMatch(/Presente/)
    expect(row?.textContent).toMatch(/Sin salida/)
    // Arriba de "Sin salida", a qué hora termina el turno (15:00 UTC = 12:00 en Uruguay).
    expect(row?.textContent).toMatch(/Planificado: 12:00Sin salida/)
  })

  it('no muestra tasa de presencia nula al filtrar por usuario', async () => {
    // Como lo da GET /admin/users: nombre y apellido, sin `name`.
    const user = { id: 'u1', firstName: 'Pedro', lastName: 'Gómez', email: 'p@b.com', role: 'STAFF', username: 'pedro' }

    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('attendance/all')) {
        return { total: 0, page: 1, pageSize: 20, data: [] }
      }
      if (String(url).includes('admin/users')) return { data: [user] }
      if (String(url).includes('reports/user-events/u1')) return []
      if (String(url).includes('attendance/stats')) {
        return {
          totalAttendances: 0,
          presentCount: 0,
          absentCount: 0,
          lateCount: 0,
          medicalLeaveCount: 0,
          attendanceRate: null,
          lateRate: null,
          absenceRate: null,
        } as never
      }
      return {}
    })

    render(<AdminAttendance />)

    fireEvent.focus(await screen.findByPlaceholderText('Buscar por nombre o usuario'))
    fireEvent.click(await screen.findByRole('option', { name: 'Pedro Gómez @pedro' }))

    await waitFor(() => {
      expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/attendance/stats?'))
      expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('userId=u1'))
    })
    expect(screen.getAllByText('0%').length).toBeGreaterThan(0)
    expect(screen.queryByText('null%')).not.toBeInTheDocument()
  })

  it('muestra ausencias virtuales y permite seleccionarlas', async () => {
    const rec = {
      id: 'absence:ev1_2026-05-20',
      type: 'CHECK_IN' as const,
      status: 'ABSENT_NOT_JUSTIFIED' as const,
      date: '2026-05-20',
      time: '2026-05-20T18:00:00.000Z',
      notes: 'Ausencia pendiente: no se registró asistencia para este evento vencido',
      user: { id: 'u1', name: 'Jorge', email: 'j@b.com', role: 'TEACHER' },
      event: {
        id: 'ev1',
        title: 'Ingles Tercero C',
        type: 'CLASE',
        startTime: '2026-05-20T18:00:00.000Z',
        endTime: '2026-05-20T19:00:00.000Z',
      },
    }

    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('attendance/all')) {
        return { total: 1, page: 1, pageSize: 20, data: [rec] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url).includes('attendance/stats'))
        return { totalAttendances: 1, presentCount: 0, absentCount: 1, lateCount: 0, medicalLeaveCount: 0, attendanceRate: 0, lateRate: 0, absenceRate: 100 }
      return {}
    })

    render(<AdminAttendance />)

    expect((await screen.findAllByText('Ingles Tercero C')).length).toBeGreaterThan(0)
    const row = screen.getAllByRole('row').find((r) => r.textContent?.includes('Jorge'))
    expect(row?.textContent).toMatch(/Ausente/)
    expect(row?.textContent).toMatch(/Sin salida/)
    expect(row?.textContent).toMatch(/Editar/)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar asistencia de Jorge' }))
    expect(screen.getByRole('checkbox', { name: 'Seleccionar asistencia de Jorge' })).toBeChecked()
    expect(screen.getByText('1 seleccionadas')).toBeInTheDocument()
  })

  it('no intenta borrar ausencias virtuales porque no tienen registro real', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const rec = {
      id: 'absence:ev1_2026-05-20',
      type: 'CHECK_IN' as const,
      status: 'ABSENT_NOT_JUSTIFIED' as const,
      date: '2026-05-20',
      time: '2026-05-20T18:00:00.000Z',
      notes: 'Ausencia pendiente: no se registró asistencia para este evento vencido',
      user: { id: 'u1', name: 'Jorge', email: 'j@b.com', role: 'TEACHER' },
      event: {
        id: 'ev1',
        title: 'Ingles Tercero C',
        type: 'CLASE',
        startTime: '2026-05-20T18:00:00.000Z',
        endTime: '2026-05-20T19:00:00.000Z',
      },
    }

    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('attendance/all')) {
        return { total: 1, page: 1, pageSize: 20, data: [rec] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url).includes('attendance/stats'))
        return { totalAttendances: 1, presentCount: 0, absentCount: 1, lateCount: 0, medicalLeaveCount: 0, attendanceRate: 0, lateRate: 0, absenceRate: 100 }
      return {}
    })

    render(<AdminAttendance />)
    await screen.findAllByText('Ingles Tercero C')

    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar asistencia de Jorge' }))
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar seleccionadas' }))

    expect(await screen.findByText(/no eliminar hasta registrarlas/)).toBeInTheDocument()
    expect(mockedApi).not.toHaveBeenCalledWith('/attendance/absence:ev1_2026-05-20', expect.anything())
    expect(window.confirm).not.toHaveBeenCalled()
  })

  it('materializa una ausencia virtual antes de editarla', async () => {
    const rec = {
      id: 'absence:ev1_2026-05-20',
      type: 'CHECK_IN' as const,
      status: 'ABSENT_NOT_JUSTIFIED' as const,
      date: '2026-05-20',
      time: '2026-05-20T18:00:00.000Z',
      notes: 'Ausencia pendiente: no se registró asistencia para este evento vencido',
      user: { id: '00000000-0000-4000-8000-000000000011', name: 'Jorge', email: 'j@b.com', role: 'TEACHER' },
      event: {
        id: '00000000-0000-4000-8000-0000000000e1',
        title: 'Ingles Tercero C',
        type: 'CLASE',
        startTime: '2026-05-20T18:00:00.000Z',
        endTime: '2026-05-20T19:00:00.000Z',
      },
    }
    const materialized = { ...rec, id: 'att-1' }

    mockedApi.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('attendance/all')) {
        return { total: 1, page: 1, pageSize: 20, data: [rec] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url).includes('attendance/stats'))
        return { totalAttendances: 1, presentCount: 0, absentCount: 1, lateCount: 0, medicalLeaveCount: 0, attendanceRate: 0, lateRate: 0, absenceRate: 100 }
      if (String(url) === '/attendance/materialize-absence' && init?.method === 'POST') return materialized
      return {}
    })

    render(<AdminAttendance />)
    await screen.findAllByText('Ingles Tercero C')

    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Editar' }))

    await waitFor(() =>
      expect(mockedApi).toHaveBeenCalledWith(
        '/attendance/materialize-absence',
        expect.objectContaining({ method: 'POST' }),
      ),
    )
    expect(await screen.findByText('Editar Asistencia')).toBeInTheDocument()
  })

  it('agrupa entrada y salida de una misma asistencia en una fila', async () => {
    const entry = {
      id: 'a1',
      type: 'CHECK_IN' as const,
      status: 'PRESENT' as const,
      date: '2025-06-01',
      time: '2025-06-01T08:00:00.000Z',
      notes: 'Ingreso registrado',
      user: { id: 'u1', name: 'Pedro', email: 'p@b.com', role: 'STAFF' },
      event: {
        id: 'e1',
        title: 'Turno mañana',
        type: 'JORNADA_LABORAL',
        startTime: '2025-06-01T08:00:00.000Z',
        endTime: '2025-06-01T12:00:00.000Z',
      },
    }
    const exit = {
      ...entry,
      id: 'a2',
      type: 'CHECK_OUT' as const,
      status: 'EXIT' as const,
      time: '2025-06-01T12:00:00.000Z',
      notes: 'Salida registrada',
    }

    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('attendance/all')) {
        return { total: 2, page: 1, pageSize: 20, data: [exit, entry] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url).includes('attendance/stats'))
        return { totalAttendances: 1, presentCount: 1, absentCount: 0, lateCount: 0, medicalLeaveCount: 0, attendanceRate: 100, lateRate: 0, absenceRate: 0 }
      return {}
    })

    render(<AdminAttendance />)

    expect((await screen.findAllByText('Turno mañana')).length).toBeGreaterThan(0)
    const rows = screen.getAllByRole('row').filter((r) => r.textContent?.includes('Pedro'))
    expect(rows).toHaveLength(1)
    expect(rows[0].textContent).toMatch(/Presente/)
    expect(rows[0].textContent).toMatch(/Salida/)
    expect(rows[0].textContent).toMatch(/Ingreso registrado \/ Salida registrada/)
  })

  it('muestra clases correlativas como filas separadas y proyecta la salida por clase', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    const entry = {
      id: 'a1',
      type: 'CHECK_IN' as const,
      status: 'PRESENT' as const,
      date: '2025-06-01',
      time: '2025-06-01T21:35:00.000Z',
      notes: 'Entrada automática',
      user: { id: 'u1', name: 'Jorge', email: 'j@b.com', role: 'TEACHER' },
      event: {
        id: 'class-1',
        title: 'Prueba clase correlativa',
        type: 'CLASE',
        startTime: '2025-06-01T21:25:00.000Z',
        endTime: '2025-06-01T21:50:00.000Z',
      },
    }
    const correlatedEntry = {
      id: 'a2',
      type: 'CHECK_IN' as const,
      status: 'PRESENT' as const,
      date: '2025-06-01',
      time: '2025-06-01T21:50:00.000Z',
      notes: 'Presencia correlacionada por permanencia biométrica',
      user: entry.user,
      event: {
        id: 'class-2',
        title: 'Prueba clase correlativa 2',
        type: 'CLASE',
        startTime: '2025-06-01T21:50:00.000Z',
        endTime: '2025-06-01T22:00:00.000Z',
      },
    }
    const exit = {
      id: 'a3',
      type: 'CHECK_OUT' as const,
      status: 'EARLY_EXIT' as const,
      date: '2025-06-01',
      time: '2025-06-01T21:54:00.000Z',
      notes: 'Salida automática - SALIDA ANTICIPADA',
      user: entry.user,
      event: {
        id: 'class-2',
        title: 'Prueba clase correlativa 2',
        type: 'CLASE',
        startTime: '2025-06-01T21:50:00.000Z',
        endTime: '2025-06-01T22:00:00.000Z',
      },
    }

    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('attendance/all')) {
        return { total: 3, page: 1, pageSize: 20, data: [exit, correlatedEntry, entry] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url).includes('attendance/stats'))
        return { totalAttendances: 1, presentCount: 1, absentCount: 0, lateCount: 0, medicalLeaveCount: 0, attendanceRate: 100, lateRate: 0, absenceRate: 0 }
      return {}
    })

    render(<AdminAttendance />)

    expect((await screen.findAllByText('Prueba clase correlativa')).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Prueba clase correlativa 2').length).toBeGreaterThan(0)
    expect(screen.getByText('Permanencia correlacionada')).toBeInTheDocument()
    const rows = screen.getAllByRole('row').filter((r) => r.textContent?.includes('Jorge'))
    expect(rows).toHaveLength(2)

    const firstClassRow = rows.find((r) => r.textContent?.includes('Prueba clase correlativa') && !r.textContent?.includes('Prueba clase correlativa 2'))
    const secondClassRow = rows.find((r) => r.textContent?.includes('Prueba clase correlativa 2'))

    expect(firstClassRow?.textContent).toMatch(/Presente/)
    expect(firstClassRow?.textContent).toMatch(/Salida/)
    expect(firstClassRow?.textContent).not.toMatch(/Salida Anticipada/)
    expect(firstClassRow?.textContent).toMatch(/Entrada automática \/ Salida automática - SALIDA ANTICIPADA/)
    // No debe pisar: la clase 1 muestra su fin planificado (18:50), no la salida real del día (18:54).
    expect(firstClassRow?.textContent).toMatch(/18:50/)
    expect(firstClassRow?.textContent).not.toMatch(/18:54/)

    expect(secondClassRow?.textContent).toMatch(/Presente/)
    expect(secondClassRow?.textContent).toMatch(/Salida Anticipada/)
    // La salida real del día se imputa a la última clase del tramo.
    expect(secondClassRow?.textContent).toMatch(/18:54/)
    expect(secondClassRow?.textContent).toMatch(/Presencia correlacionada por permanencia biométrica \/ Salida automática - SALIDA ANTICIPADA/)

    fireEvent.click(within(firstClassRow!).getByRole('button', { name: 'Mostrar detalle de eventos' }))

    expect(
      screen.getByText(/Salida esperada: cubierta por la permanencia continua del día/),
    ).toBeInTheDocument()
    expect(screen.getAllByText('Entrada').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Salida').length).toBeGreaterThan(0)

    fireEvent.click(within(firstClassRow!).getByRole('checkbox', { name: 'Seleccionar asistencia de Jorge' }))
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar seleccionadas' }))

    await waitFor(() => {
      expect(mockedApi).toHaveBeenCalledWith('/attendance/a1', expect.objectContaining({ method: 'DELETE' }))
    })
    expect(mockedApi).not.toHaveBeenCalledWith(expect.stringContaining('derived-checkout:'), expect.anything())
  })

  it('muestra entradas duplicadas como filas separadas para poder corregirlas', async () => {
    const entry = {
      id: 'a1',
      type: 'CHECK_IN' as const,
      status: 'PRESENT' as const,
      date: '2025-06-01',
      time: '2025-06-01T08:00:00.000Z',
      notes: 'Ingreso registrado',
      user: { id: 'u1', name: 'Pedro', email: 'p@b.com', role: 'STAFF' },
      event: {
        id: 'e1',
        title: 'Turno mañana',
        type: 'JORNADA_LABORAL',
        startTime: '2025-06-01T08:00:00.000Z',
      },
    }
    const duplicate = {
      ...entry,
      id: 'a2',
      time: '2025-06-01T08:20:00.000Z',
      notes: 'Entrada duplicada',
    }

    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('attendance/all')) {
        return { total: 2, page: 1, pageSize: 20, data: [duplicate, entry] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url).includes('attendance/stats'))
        return { totalAttendances: 2, presentCount: 2, absentCount: 0, lateCount: 0, medicalLeaveCount: 0, attendanceRate: 100, lateRate: 0, absenceRate: 0 }
      return {}
    })

    render(<AdminAttendance />)

    expect((await screen.findAllByText('Turno mañana')).length).toBeGreaterThanOrEqual(2)
    const rows = screen.getAllByRole('row').filter((r) => r.textContent?.includes('Pedro'))
    expect(rows).toHaveLength(2)
    expect(screen.getAllByText('Entrada duplicada').length).toBeGreaterThan(0)
  })

  it.each([
    { label: 'asistencias a Excel', option: 'Exportar asistencias a Excel', format: 'XLSX', reportKey: 'attendance_detail' },
    { label: 'asistencias a PDF', option: 'Exportar asistencias a PDF', format: 'PDF', reportKey: 'attendance_detail' },
    { label: 'novedades a Excel', option: 'Exportar novedades a Excel', format: 'XLSX', reportKey: 'payroll_novedades' },
    { label: 'novedades a CSV', option: 'Exportar novedades a CSV', format: 'CSV', reportKey: 'payroll_novedades' },
  ])('exporta $label con el período aplicado', async ({ option, format, reportKey }) => {
    const blob = new Blob(['xlsx'])
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      blob: () => Promise.resolve(blob),
      headers: new Headers(),
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('attendance/all')) {
        return { total: 0, page: 1, pageSize: 20, data: [] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url).includes('attendance/stats'))
        return { totalAttendances: 0, presentCount: 0, absentCount: 0, lateCount: 0, medicalLeaveCount: 0, attendanceRate: 0, lateRate: 0, absenceRate: 0 }
      if (String(url) === '/exports') return { exportId: 'exp-1' }
      if (String(url) === '/exports/exp-1') return { status: 'DONE', downloadUrl: '/exports/exp-1/download' }
      return {}
    })

    render(<AdminAttendance />)
    await screen.findByRole('heading', { name: 'Asistencia del personal' })

    fireEvent.click(screen.getByRole('button', { name: /Período/ }))
    fireEvent.change(screen.getByLabelText('Fecha inicio'), { target: { value: '01/10/2026' } })
    fireEvent.change(screen.getByLabelText('Fecha fin'), { target: { value: '09/10/2026' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }))
    expect(screen.queryByRole('button', { name: 'Exportar asistencias a Excel' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Exportar' }))
    fireEvent.click(screen.getByRole('button', { name: option }))
    expect(screen.queryByRole('dialog', { name: 'Opciones de exportación' })).not.toBeInTheDocument()

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled()
      const call = fetchMock.mock.calls[0][0] as string
      expect(call).toContain('localhost:4000/exports/exp-1/download')
    })
    expect(mockedApi).toHaveBeenCalledWith('/exports', expect.objectContaining({ method: 'POST' }))
    const exportCall = mockedApi.mock.calls.find(([url]) => url === '/exports')!
    expect(JSON.parse(exportCall[1]!.body as string)).toMatchObject({
      reportKey, format, from: '2026-10-01', to: '2026-10-09',
    })
    expect(mockedApi).toHaveBeenCalledWith(expect.stringMatching(/attendance\/all\?.*startDate=2026-10-01.*endDate=2026-10-09/))
  })

  it('elimina asistencias seleccionadas tras confirmar', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const rec = {
      id: 'a1',
      type: 'CHECK_IN' as const,
      status: 'PRESENT' as const,
      date: '2025-06-01',
      time: '2025-06-01T08:00:00.000Z',
      user: { id: 'u1', name: 'Pedro', email: 'p@b.com', role: 'STAFF' },
      event: { id: 'e1', title: 'Turno mañana', type: 'JORNADA_LABORAL', startTime: '2025-06-01T08:30:00.000Z' },
    }

    mockedApi.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('attendance/all')) {
        return { total: 1, page: 1, pageSize: 20, data: [rec] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url).includes('attendance/stats'))
        return { totalAttendances: 0, presentCount: 0, absentCount: 0, lateCount: 0, medicalLeaveCount: 0, attendanceRate: 0, lateRate: 0, absenceRate: 0 }
      if (String(url).endsWith('/attendance/a1') && init?.method === 'DELETE') return {}
      return {}
    })

    render(<AdminAttendance />)
    await screen.findAllByText('Pedro')

    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar asistencia de Pedro' }))
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar seleccionadas' }))

    await waitFor(() =>
      expect(mockedApi).toHaveBeenCalledWith('/attendance/a1', expect.objectContaining({ method: 'DELETE' })),
    )
  })

  it('selecciona todas las asistencias desde la cabecera', async () => {
    const rec1 = {
      id: 'a1',
      type: 'CHECK_IN' as const,
      status: 'PRESENT' as const,
      date: '2025-06-01',
      time: '2025-06-01T08:00:00.000Z',
      user: { id: 'u1', name: 'Pedro', email: 'p@b.com', role: 'STAFF' },
      event: { id: 'e1', title: 'Turno mañana', type: 'JORNADA_LABORAL', startTime: '2025-06-01T08:30:00.000Z' },
    }
    const rec2 = {
      ...rec1,
      id: 'a2',
      user: { id: 'u2', name: 'Ana', email: 'a@b.com', role: 'TEACHER' },
    }

    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('attendance/all')) {
        return { total: 2, page: 1, pageSize: 20, data: [rec1, rec2] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url).includes('attendance/stats'))
        return { totalAttendances: 2, presentCount: 2, absentCount: 0, lateCount: 0, medicalLeaveCount: 0, attendanceRate: 100, lateRate: 0, absenceRate: 0 }
      return {}
    })

    render(<AdminAttendance />)
    await screen.findAllByText('Pedro')

    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar todas las asistencias' }))

    expect(screen.getByRole('checkbox', { name: 'Seleccionar asistencia de Pedro' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Seleccionar asistencia de Ana' })).toBeChecked()
  })

})

it('un perfil que solo lee asistencias no ve exportación, edición ni eliminación', async () => {
  vi.mocked(useOptionalAuth).mockReturnValue({ me: { role: 'CONSULTA', permissions: [{ id: 'attendance.read', scope: 'all' }] }, loading: false, error: false, refresh: vi.fn() })
  mockedApi.mockImplementation(async (url) => url.includes('attendance/all') ? { total: 1, data: [{ id: 'a1', type: 'CHECK_IN', status: 'PRESENT', date: '2026-10-09', time: '2026-10-09T12:00:00Z', user: { id: 'u1', name: 'Ana', email: 'ana@example.com', role: 'TEACHER' } }] } as never : { data: [] } as never)
  render(<AdminAttendance />)
  await screen.findAllByText('Ana')
  expect(screen.queryByRole('button', { name: /Exportar|Editar|Eliminar seleccionadas|Registrar marca/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('checkbox', { name: /Seleccionar.*asistencia/ })).not.toBeInTheDocument()
})

describe('carga a mano de marcas (Secretaría)', () => {
  const absence = {
    id: 'absence:ev1_2026-05-20',
    type: 'CHECK_IN' as const,
    status: 'ABSENT_NOT_JUSTIFIED' as const,
    date: '2026-05-20',
    time: '2026-05-20T18:00:00.000Z',
    notes: 'Ausencia pendiente: no se registró asistencia para este evento vencido',
    user: { id: '00000000-0000-4000-8000-000000000011', name: 'Jorge', email: 'j@b.com', role: 'TEACHER' },
    event: {
      id: '00000000-0000-4000-8000-0000000000e1',
      title: 'Ingles Tercero C',
      type: 'CLASE',
      startTime: '2026-05-20T18:00:00.000Z',
      endTime: '2026-05-20T19:00:00.000Z',
    },
  }
  const STATS = { totalAttendances: 1, presentCount: 0, absentCount: 1, lateCount: 0, medicalLeaveCount: 0, attendanceRate: 0, lateRate: 0, absenceRate: 100 }

  function respond(rows: unknown[], extra?: (url: string, init?: RequestInit) => unknown) {
    mockedApi.mockImplementation(async (url: string, init?: RequestInit) => {
      const fromExtra = extra?.(String(url), init)
      if (fromExtra !== undefined) return fromExtra as never
      if (String(url).includes('attendance/all')) return { total: rows.length, page: 1, pageSize: 20, data: rows } as never
      if (String(url).includes('admin/users')) return { data: [{ id: absence.user.id, name: 'Jorge', email: 'j@b.com', role: 'TEACHER' }] } as never
      if (String(url).includes('attendance/stats')) return STATS as never
      return {} as never
    })
  }

  beforeEach(() => {
    mockedApi.mockReset()
    vi.mocked(useOptionalAuth).mockReturnValue({
      me: { role: 'SECRETARIA', permissions: [{ id: 'attendance.read', scope: 'all' }, { id: 'attendance.update', scope: 'all' }] },
      loading: false,
      error: false,
      refresh: vi.fn(),
    } as never)
    schoolYearContextMock.current = null
  })

  it('una clase sin entrada ofrece cargar la marca, precargada con persona, día y clase', async () => {
    respond([absence], (url) =>
      url.startsWith('/attendance/manual-mark/options')
        ? { date: '2026-05-20', earliestDate: '2026-04-20', latestDate: '2026-05-20', lateToleranceMinutes: 5, earlyExitToleranceMinutes: 5, classes: [] }
        : undefined,
    )
    render(<AdminAttendance />)
    await screen.findAllByText('Ingles Tercero C')

    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Registrar marca' }))

    expect(await screen.findByRole('dialog', { name: 'Registrar marca' })).toBeInTheDocument()
    await waitFor(() =>
      expect(mockedApi).toHaveBeenCalledWith(`/attendance/manual-mark/options?userId=${absence.user.id}&date=2026-05-20`),
    )
    // No se materializa la ausencia para cargar la marca.
    expect(mockedApi).not.toHaveBeenCalledWith('/attendance/materialize-absence', expect.anything())
  })

  it('el encabezado ofrece «Registrar marca» a quien controla al personal', async () => {
    respond([])
    render(<AdminAttendance />)
    await screen.findByRole('heading', { name: 'Asistencia del personal' })
    fireEvent.click(screen.getByRole('button', { name: 'Registrar marca' }))
    expect(await screen.findByRole('dialog', { name: 'Registrar marca' })).toBeInTheDocument()
  })

  it('con usuarios como los da /admin/users (nombre y apellido, sin `name`) la pantalla abre y ofrece a cada uno por su nombre', async () => {
    // GET /admin/users no devuelve `name`: ordenar por `a.name.localeCompare` rompía toda la pantalla
    // ("Application error: a client-side exception has occurred") apenas había dos personas.
    respond([], (url) =>
      url.includes('admin/users')
        ? {
            data: [
              { id: 'u-2', firstName: 'Jorge', lastName: 'Pérez', email: 'jorge@liceo.test', role: 'TEACHER' },
              { id: 'u-1', firstName: 'Ana', lastName: 'Secretaria', email: 'ana@liceo.test', role: 'SECRETARIA' },
              { id: 'u-3', email: 'sin.nombre@liceo.test', role: 'STAFF' },
            ],
          }
        : undefined,
    )
    render(<AdminAttendance />)
    await screen.findByRole('heading', { name: 'Asistencia del personal' })
    await waitFor(() => expect(mockedApi.mock.calls.some(([url]) => String(url).includes('admin/users'))).toBe(true))

    fireEvent.click(screen.getByRole('button', { name: 'Registrar marca' }))
    const dialog = await screen.findByRole('dialog', { name: 'Registrar marca' })
    const people = within(within(dialog).getByLabelText('Persona')).getAllByRole('option').map((option) => option.textContent)
    expect(people).toEqual(['Elegí a quién', 'Ana Secretaria', 'Jorge Pérez', 'sin.nombre@liceo.test'])
  })

  it('una marca cargada a mano lleva su etiqueta y quién la cargó', async () => {
    respond([
      {
        id: 'manual-1',
        type: 'CHECK_IN',
        status: 'LATE',
        date: '2026-05-20',
        time: '2026-05-20T18:12:00.000Z',
        notes: 'Cargada a mano: Corte de luz',
        manualRecordedAt: '2026-05-20T21:00:00.000Z',
        manualReason: 'Corte de luz',
        manualRecordedBy: { id: 'sec-1', name: 'Ana Secretaria' },
        user: absence.user,
        event: absence.event,
      },
    ])
    render(<AdminAttendance />)
    await screen.findAllByText('Ingles Tercero C')
    const row = screen.getAllByRole('row').find((r) => r.textContent?.includes('Jorge'))
    expect(row?.textContent).toMatch(/Cargada a mano/)
    expect(row?.textContent).toMatch(/por Ana Secretaria/)
  })

  it('el editor de una ausencia sin marca del reloj no ofrece Presente: se carga la marca', async () => {
    respond([{ ...absence, id: 'att-abs-1' }], (url) =>
      url.startsWith('/attendance/manual-mark/options')
        ? { date: '2026-05-20', earliestDate: '2026-04-20', latestDate: '2026-05-20', lateToleranceMinutes: 5, earlyExitToleranceMinutes: 5, classes: [] }
        : undefined,
    )
    render(<AdminAttendance />)
    await screen.findAllByText('Ingles Tercero C')

    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Editar' }))

    const editor = (await screen.findByText('Editar Asistencia')).closest('.responsive-modal-panel') as HTMLElement
    const offered = within(within(editor).getByLabelText('Estado')).getAllByRole('option').map((option) => option.textContent)
    expect(offered).not.toContain('Presente')
    expect(offered).not.toContain('Tarde')
    expect(within(editor).getByText('¿Estuvo? Registrá la marca con su hora y el motivo.')).toBeInTheDocument()

    // Desde ahí mismo se abre la carga, con la clase de esa ausencia.
    fireEvent.click(within(editor).getByRole('button', { name: 'Registrar marca' }))
    expect(await screen.findByRole('dialog', { name: 'Registrar marca' })).toBeInTheDocument()
    expect(screen.queryByText('Editar Asistencia')).not.toBeInTheDocument()
  })
})
