import { useOptionalAuth } from '@/contexts/AuthContext'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AdminEvents from './page'
import { api } from '@/lib/api/client'

vi.mock('@/components/auth/RoleGuard', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div data-testid="guard">{children}</div>,
}))
vi.mock('@/components/common/PaginationControls', () => ({
  default: () => <nav data-testid="pagination" />,
}))

vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuth: vi.fn(() => ({ me: { role: 'ADMIN', permissions: [{ id: 'events.create', scope: 'all' }, { id: 'events.update', scope: 'all' }, { id: 'events.cancel', scope: 'all' }, { id: 'events.delete', scope: 'all' }, { id: 'attendance.update', scope: 'all' }] } })) }))

vi.mock('@/lib/api/client', () => ({ api: vi.fn() }))
const mockedApi = vi.mocked(api)

const baseEvent = {
  id: 'e1',
  title: 'Clase matutina',
  description: 'Desc',
  type: 'CLASE' as const,
  status: 'SCHEDULED' as const,
  startDate: '2025-06-01T00:00:00.000Z',
  endDate: '2025-06-01T00:00:00.000Z',
  startTime: '2025-06-01T08:00:00.000Z',
  endTime: '2025-06-01T10:00:00.000Z',
  user: { id: 'adm', name: 'Admin', email: 'a@b.com', role: 'ADMIN' },
  assignedUser: { id: 't1', name: 'Teach', username: 'profe1', email: 't@b.com', role: 'TEACHER' },
  recurrenceType: 'NONE' as const,
  isRecurring: false,
  daysOfWeek: [] as number[],
  _count: { attendances: 1 },
}

function ymdOffset(offset: number): string {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Montevideo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
  const d = new Date(`${today}T00:00:00.000Z`)
  d.setUTCDate(d.getUTCDate() + offset)
  return d.toISOString().slice(0, 10)
}

describe('AdminEvents', () => {
  beforeEach(() => {
    vi.useRealTimers()
    mockedApi.mockReset()
    vi.spyOn(window, 'confirm').mockImplementation(() => true)
  })

  it('carga y muestra cabecera o lista vacía', async () => {
    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('events/all')) {
        return { total: 0, page: 1, pageSize: 20, data: [] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      return {}
    })

    render(<AdminEvents />)

    expect(await screen.findByText('Agenda y clases')).toBeInTheDocument()
    expect(await screen.findByText('No hay actividades')).toBeInTheDocument()
  })

  it('carga solo cursos activos para crear o filtrar eventos', async () => {
    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('events/all')) {
        return { total: 0, page: 1, pageSize: 20, data: [] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url).startsWith('/courses')) return []
      return {}
    })

    render(<AdminEvents />)
    await screen.findByText('No hay actividades')

    const courseCalls = mockedApi.mock.calls.map((call) => String(call[0])).filter((url) => url.startsWith('/courses'))
    expect(courseCalls).toContain('/courses')
    expect(courseCalls.some((url) => url.includes('all=1'))).toBe(false)
  })

  it('aplica el período completo junto con los filtros adicionales y lo conserva al cambiar de vista', async () => {
    mockedApi.mockImplementation(async (url: string) => {
      if (url.includes('events/all')) return { total: 0, page: 1, pageSize: 20, data: [] }
      if (url.includes('admin/users')) return { data: [{ id: 'admin1', name: 'Dirección', role: 'ADMIN' }] }
      if (url.startsWith('/courses')) return [{ id: 'course1', name: 'Segundo A', code: '2A' }]
      if (url.startsWith('/substitutions')) return { data: [] }
      if (url.startsWith('/non-working-days')) return []
      return {}
    })

    render(<AdminEvents />)
    await screen.findByText('No hay actividades')
    fireEvent.click(screen.getByRole('button', { name: /Período/ }))
    const callsBeforeDraft = mockedApi.mock.calls.length
    fireEvent.change(screen.getByLabelText('Fecha inicio'), { target: { value: '01/10/2026' } })
    fireEvent.change(screen.getByLabelText('Fecha fin'), { target: { value: '09/10/2026' } })
    expect(mockedApi.mock.calls).toHaveLength(callsBeforeDraft)
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }))
    await waitFor(() => expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('startDate=2026-10-01&endDate=2026-10-09')))

    const moreFilters = screen.getByText('Más filtros').closest('details')!
    expect(moreFilters).not.toHaveAttribute('open')
    fireEvent.click(screen.getByText('Más filtros'))
    fireEvent.change(screen.getByLabelText('Curso', { exact: true }), { target: { value: 'course1' } })
    await waitFor(() => expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('startDate=2026-10-01&endDate=2026-10-09&courseId=course1')))
    expect(screen.getByText('Más filtros · 1 activos')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Calendario' }))
    expect(screen.queryByText('Buscar en agenda')).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Calendario de actividades' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Lista' }))
    expect(screen.getByRole('button', { name: 'Período 01/10/2026 – 09/10/2026' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }))
    expect(screen.getByRole('button', { name: 'Período Todo el período' })).toBeInTheDocument()
  })

  it('usa el atajo de próximos siete días desde el calendario de período', async () => {
    mockedApi.mockImplementation(async (url: string) => {
      if (url.includes('events/all')) return { total: 0, page: 1, pageSize: 20, data: [] }
      if (url.includes('admin/users')) return { data: [] }
      if (url.startsWith('/courses')) return []
      if (url.startsWith('/substitutions')) return { data: [] }
      return {}
    })
    render(<AdminEvents />)
    await screen.findByText('No hay actividades')
    fireEvent.click(screen.getByRole('button', { name: /Período/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Próximos 7 días' }))
    await waitFor(() => expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining(`startDate=${ymdOffset(0)}&endDate=${ymdOffset(6)}`)))
  })

  it('importa actividades desde el menú CSV y muestra el resultado', async () => {
    mockedApi.mockImplementation(async (url: string) => {
      if (url.includes('events/all')) return { total: 0, page: 1, pageSize: 20, data: [] }
      if (url.includes('admin/users')) return { data: [] }
      if (url.startsWith('/courses')) return []
      if (url.startsWith('/substitutions')) return { data: [] }
      if (url === '/events/import') return { ok: true, createdCount: 1 }
      return {}
    })
    const { container } = render(<AdminEvents />)
    await screen.findByText('No hay actividades')
    expect(screen.queryByRole('button', { name: 'Descargar formato' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Importar' }))
    expect(screen.getByRole('button', { name: 'Descargar formato' })).toBeInTheDocument()
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!
    const chooseFile = vi.spyOn(fileInput, 'click')
    fireEvent.click(screen.getByRole('button', { name: 'Importar CSV' }))
    expect(chooseFile).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog', { name: 'Opciones de importación' })).not.toBeInTheDocument()
    const csv = 'titulo;tipo;fecha;hora_inicio;hora_fin;asignado_a\nReunión;REUNION;2026-10-12;09:00;10:00;profe1'
    const file = new File([csv], 'agenda.csv', { type: 'text/csv' })
    Object.defineProperty(file, 'text', { value: async () => csv })
    fireEvent.change(fileInput, { target: { files: [file] } })
    expect(await screen.findByText('✅ Se importaron 1 eventos correctamente')).toBeInTheDocument()
    const importCall = mockedApi.mock.calls.find(([url]) => url === '/events/import')!
    expect(JSON.parse(importCall[1]!.body as string)).toEqual({ rows: [{ titulo: 'Reunión', tipo: 'REUNION', fecha: '2026-10-12', hora_inicio: '09:00', hora_fin: '10:00', asignado_a: 'profe1' }] })
  })

  /** Lo que el servidor dice que pasa con cada actividad antes de cancelarla o eliminarla. */
  const preview = (overrides: Record<string, unknown> = {}) => ({
    id: 'e1',
    title: 'Clase matutina',
    isRecurring: false,
    alreadyCancelled: false,
    mode: 'CANCEL',
    endsOn: null,
    pastOccurrences: 0,
    futureSubstitutions: 0,
    ...overrides,
  })

  it('cancela evento vía API después de confirmar', async () => {
    mockedApi.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('events/all')) {
        return { total: 1, page: 1, pageSize: 20, data: [baseEvent] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url) === '/events/removal-preview?ids=e1') return { items: [preview()] }
      if (String(url).includes('/events/e1/cancel') && init?.method === 'PUT') return { removal: { mode: 'CANCEL', endsOn: null } }
      return {}
    })

    render(<AdminEvents />)
    await screen.findAllByText('Clase matutina')

    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Cancelar' }))

    const dialog = await screen.findByRole('dialog', { name: 'Cancelar «Clase matutina»' })
    expect(within(dialog).getByText('Todavía no pasó: se cancela. «Reactivar» la devuelve.')).toBeInTheDocument()
    expect(mockedApi).not.toHaveBeenCalledWith('/events/e1/cancel', expect.anything())
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar actividad' }))

    await waitFor(() =>
      expect(mockedApi).toHaveBeenCalledWith('/events/e1/cancel', expect.objectContaining({ method: 'PUT', body: '{}' })),
    )
    expect(await screen.findByText('✅ Actividad cancelada correctamente')).toBeInTheDocument()
  })

  it('una serie que ya tuvo clases dice que lo pasado queda, y «Volver» no cancela nada', async () => {
    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('events/all')) {
        return { total: 1, page: 1, pageSize: 20, data: [baseEvent] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url).startsWith('/events/removal-preview')) {
        return { items: [preview({ isRecurring: true, mode: 'END', endsOn: ymdOffset(0), pastOccurrences: 34, futureSubstitutions: 1 })] }
      }
      return {}
    })

    render(<AdminEvents />)
    await screen.findAllByText('Clase matutina')
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Cancelar' }))

    const dialog = await screen.findByRole('dialog', { name: 'Cancelar «Clase matutina»' })
    expect(dialog).toHaveTextContent('Ya tuvo 34 clases: quedan en la asistencia del personal y en la liquidación.')
    expect(dialog).toHaveTextContent('Termina hoy y lo que viene queda cancelado.')
    expect(dialog).toHaveTextContent('Se borra 1 suplencia que estaba prevista.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Volver' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(mockedApi.mock.calls.some(([url]) => String(url).endsWith('/cancel'))).toBe(false)
  })

  it('muestra hora fin aunque el backend guarde endDate vacío para eventos del mismo día', async () => {
    const sameDayEvent = { ...baseEvent, endDate: undefined, endTime: '2025-06-01T19:00:00.000Z' }
    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('events/all')) {
        return { total: 1, page: 1, pageSize: 20, data: [sameDayEvent] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      return {}
    })

    render(<AdminEvents />)

    expect((await screen.findAllByText('Clase matutina')).length).toBeGreaterThan(0)
    expect(screen.getByText(/Fin/)).toHaveTextContent(/\d/)
    expect(screen.queryByText('Sin fecha fin')).not.toBeInTheDocument()

    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Editar' }))
    const modal = await screen.findByRole('heading', { name: 'Editar actividad' }).then((h) => h.closest('div')!.parentElement!)
    expect(within(modal).getAllByDisplayValue('2025-06-01')).toHaveLength(2)
    expect(within(modal).getByText('Mismo día que la fecha del evento.')).toBeInTheDocument()
  })

  it('muestra los próximos 7 días con sus actividades (resuelve recurrencias)', async () => {
    // Evento diario vigente: ocurre todos los días del rango → aparece en la vista.
    const dailyEvent = {
      ...baseEvent,
      isRecurring: true,
      recurrenceType: 'DAILY' as const,
      daysOfWeek: [] as number[],
      recurrenceEnd: '2099-12-31T00:00:00.000Z',
    }
    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('events/all')) {
        return { total: 1, page: 1, pageSize: 20, data: [dailyEvent] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      return {}
    })

    render(<AdminEvents />)

    const summary = await screen.findByText('Ver próximos 7 días')
    expect(summary.closest('details')).not.toHaveAttribute('open')
    fireEvent.click(summary)
    expect(screen.getByRole('heading', { name: 'Próximos 7 días' })).toBeInTheDocument()
    expect(screen.getAllByText('Clase matutina').length).toBeGreaterThan(0)
  })

  it('abre la lista del día al hacer click en una tarjeta', async () => {
    const dailyEvents = ['Clase 1', 'Clase 2', 'Clase 3', 'Clase 4'].map((title, index) => ({
      ...baseEvent,
      id: `daily-${index + 1}`,
      title,
      isRecurring: true,
      recurrenceType: 'DAILY' as const,
      daysOfWeek: [] as number[],
      recurrenceEnd: '2099-12-31T00:00:00.000Z',
      startTime: `2025-06-02T${String(8 + index).padStart(2, '0')}:00:00.000Z`,
      endTime: `2025-06-02T${String(9 + index).padStart(2, '0')}:00:00.000Z`,
      course: { id: 'c1', name: 'Tercero C', code: '3C' },
      subject: { id: 's1', name: 'Matemática', code: 'MAT' },
    }))
    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('events/all')) {
        return { total: dailyEvents.length, page: 1, pageSize: 20, data: dailyEvents }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      return {}
    })

    render(<AdminEvents />)

    fireEvent.click(await screen.findByText('Ver próximos 7 días'))
    fireEvent.click(screen.getByRole('button', { name: /Hoy/ }))

    const detail = await screen.findByRole('region', { name: /Actividades del Hoy/ })
    for (const event of dailyEvents) {
      expect(within(detail).getByText(event.title)).toBeInTheDocument()
    }
    expect(within(detail).getAllByText(/Tercero C · Matemática/)).toHaveLength(4)
  })

  it('elimina eventos seleccionados tras confirmar', async () => {
    mockedApi.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('events/all')) {
        return { total: 1, page: 1, pageSize: 20, data: [baseEvent] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url) === '/events/removal-preview?ids=e1') {
        return { items: [preview({ mode: 'CANCEL_PAST', pastOccurrences: 1 })] }
      }
      if (String(url).endsWith('/events/e1') && init?.method === 'DELETE') return { removal: { mode: 'CANCEL_PAST' } }
      return {}
    })

    render(<AdminEvents />)
    await screen.findAllByText('Clase matutina')

    fireEvent.click(within(screen.getByRole('table')).getByRole('checkbox', { name: 'Seleccionar actividad Clase matutina' }))

    // Esperar a que el botón se habilite (selección aplicada) evita un click
    // no-op por timing en CI que dejaría el DELETE sin disparar.
    const deleteButton = screen.getByRole('button', { name: 'Eliminar seleccionadas' })
    await waitFor(() => expect(deleteButton).toBeEnabled())
    fireEvent.click(deleteButton)

    // Nada de `confirm()` del navegador: la confirmación es de EduTrack y dice qué se pierde.
    const dialog = await screen.findByRole('dialog', { name: 'Eliminar «Clase matutina»' })
    expect(dialog).toHaveTextContent('Ya pasó: sale de la asistencia del personal y de la liquidación')
    expect(window.confirm).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Eliminar' }))

    await waitFor(() =>
      expect(mockedApi).toHaveBeenCalledWith('/events/e1', expect.objectContaining({ method: 'DELETE' })),
    )
    expect(await screen.findByText('✅ Se eliminó 1 actividad.')).toBeInTheDocument()
  })

  it('selecciona todos los eventos desde la cabecera', async () => {
    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('events/all')) {
        return { total: 2, page: 1, pageSize: 20, data: [baseEvent, { ...baseEvent, id: 'e2', title: 'Clase tarde' }] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      return {}
    })

    render(<AdminEvents />)
    await screen.findAllByText('Clase matutina')

    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar todas las actividades' }))

    const table = screen.getByRole('table')
    expect(within(table).getByRole('checkbox', { name: 'Seleccionar actividad Clase matutina' })).toBeChecked()
    expect(within(table).getByRole('checkbox', { name: 'Seleccionar actividad Clase tarde' })).toBeChecked()
  })

  it('reactiva evento cancelado', async () => {
    const cancelled = { ...baseEvent, status: 'CANCELLED' as const }
    mockedApi.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('events/all')) {
        return { total: 1, page: 1, pageSize: 20, data: [cancelled] }
      }
      if (String(url).includes('admin/users')) return { data: [] }
      if (String(url).endsWith('/events/e1') && init?.method === 'PUT') return {}
      return {}
    })

    render(<AdminEvents />)
    await screen.findAllByText('Clase matutina')

    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Reactivar' }))

    await waitFor(() =>
      expect(mockedApi).toHaveBeenCalledWith(
        '/events/e1',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ status: 'SCHEDULED' }),
        }),
      ),
    )
  })

  it('edita y guarda cambios', async () => {
    mockedApi.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('events/all')) {
        return { total: 1, page: 1, pageSize: 20, data: [baseEvent] }
      }
      if (String(url).includes('admin/users')) {
        return { data: [{ id: 't1', name: 'Teach', username: 'profe1', email: 't@b.com', role: 'TEACHER' }] }
      }
      if (String(url).endsWith('/events/e1') && init?.method === 'PUT') return {}
      return {}
    })

    render(<AdminEvents />)
    await screen.findAllByText('Clase matutina')

    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Editar' }))
    const modal = await screen.findByRole('heading', { name: 'Editar actividad' }).then((h) => h.closest('div')!.parentElement!)
    const assignedOption = await within(modal).findByRole('option', { name: /profe1/i })
    expect((assignedOption as HTMLOptionElement).selected).toBe(true)
    const titleInput = within(modal).getByDisplayValue('Clase matutina')
    fireEvent.change(titleInput, { target: { value: 'Clase vespertina' } })
    fireEvent.click(within(modal).getByRole('button', { name: 'Guardar Cambios' }))

    await waitFor(() => {
      const put = mockedApi.mock.calls.find(
        (c) => String(c[0]).endsWith('/events/e1') && (c[1] as RequestInit)?.method === 'PUT',
      )
      expect(put).toBeDefined()
      const body = JSON.parse((put![1] as RequestInit).body as string)
      expect(body.title).toBe('Clase vespertina')
      expect(body.assignedUserId).toBe('t1')
    })
  })

  it('permite marcar suplencia desde el calendario sin prever ausencia primero', async () => {
    const ymd = ymdOffset(1)
    const event = {
      ...baseEvent,
      id: 'future-class',
      assignedUserId: 't1',
      startDate: ymd,
      endDate: ymd,
      startTime: `${ymd}T15:00:00.000Z`,
      endTime: `${ymd}T16:00:00.000Z`,
    }
    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('events/all')) {
        return { total: 1, page: 1, pageSize: 20, data: [event] }
      }
      if (String(url).includes('admin/users')) {
        return {
          data: [
            { id: 't1', name: 'Teach', username: 'profe1', email: 't@b.com', role: 'TEACHER' },
            { id: 't2', name: 'Suplente', username: 'suplente', email: 's@b.com', role: 'TEACHER' },
          ],
        }
      }
      if (String(url).startsWith('/non-working-days')) return []
      if (String(url).startsWith('/substitutions')) return { data: [] }
      return {}
    })

    render(<AdminEvents />)
    await screen.findAllByText('Clase matutina')

    fireEvent.click(screen.getByRole('button', { name: 'Calendario' }))
    const calendar = await screen.findByRole('region', { name: 'Calendario de actividades' })
    fireEvent.click(await within(calendar).findByRole('button', { name: /Clase matutina/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar suplencia' }))

    expect(await screen.findByRole('heading', { name: 'Suplencia de clase' })).toBeInTheDocument()
  })

  it('el calendario marca los feriados y días no laborables', async () => {
    const ymd = ymdOffset(0)
    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('events/all')) return { total: 1, page: 1, pageSize: 20, data: [baseEvent] }
      if (String(url).startsWith('/non-working-days')) return { data: [{ id: 'n1', date: ymd, type: 'HOLIDAY', reason: 'Feriado' }] }
      return { data: [] }
    })
    render(<AdminEvents />)
    await screen.findAllByText('Clase matutina')
    fireEvent.click(screen.getByRole('button', { name: 'Calendario' }))
    const calendar = await screen.findByRole('region', { name: 'Calendario de actividades' })
    expect(await within(calendar).findAllByText('No laborable')).toHaveLength(1)
  })

  it('bloquea acciones del calendario para ocurrencias pasadas', async () => {
    const ymd = ymdOffset(-1)
    const event = {
      ...baseEvent,
      id: 'past-class',
      assignedUserId: 't1',
      startDate: ymd,
      endDate: ymd,
      startTime: `${ymd}T15:00:00.000Z`,
      endTime: `${ymd}T16:00:00.000Z`,
    }
    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('events/all')) {
        return { total: 1, page: 1, pageSize: 20, data: [event] }
      }
      if (String(url).includes('admin/users')) {
        return { data: [{ id: 't1', name: 'Teach', username: 'profe1', email: 't@b.com', role: 'TEACHER' }] }
      }
      if (String(url).startsWith('/non-working-days')) return []
      return {}
    })

    render(<AdminEvents />)
    await screen.findAllByText('Clase matutina')

    fireEvent.click(screen.getByRole('button', { name: 'Calendario' }))
    fireEvent.click(await screen.findByRole('button', { name: /Clase matutina/ }))

    expect(await screen.findByText(/ya pasó/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Prever ausencia/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Marcar suplencia' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Suspender solo este día/ })).not.toBeInTheDocument()
  })

  it('crea evento desde el modal', async () => {
    mockedApi.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('events/all')) {
        return { total: 0, page: 1, pageSize: 20, data: [] }
      }
      if (String(url).includes('admin/users')) {
        return { data: [{ id: 't1', name: 'Teach', username: 'profe1', email: 't@b.com', role: 'TEACHER' }] }
      }
      if (String(url) === '/events/' && init?.method === 'POST') return {}
      return {}
    })

    render(<AdminEvents />)
    await screen.findByText('No hay actividades')

    fireEvent.click(screen.getAllByRole('button', { name: 'Nueva actividad' })[0])

    const createModal = screen.getByTestId('create-event-modal')
    const selects = () => createModal.querySelectorAll('select')
    fireEvent.change(selects()[0], { target: { value: 'TEACHER' } })
    await waitFor(() => expect(selects()[2]).not.toBeDisabled())
    fireEvent.change(selects()[2], { target: { value: 't1' } })
    fireEvent.change(within(createModal).getByPlaceholderText('Ej: Turno matutino'), {
      target: { value: 'Nuevo curso' },
    })
    const startDateInput = createModal.querySelector('input[type="date"]')
    expect(startDateInput).not.toBeNull()
    fireEvent.change(startDateInput!, { target: { value: '2099-06-15' } })
    fireEvent.change(within(createModal).getByTestId('create-event-start-h'), { target: { value: '10' } })
    fireEvent.change(within(createModal).getByTestId('create-event-start-m'), { target: { value: '00' } })
    fireEvent.change(within(createModal).getByTestId('create-event-end-h'), { target: { value: '11' } })
    fireEvent.change(within(createModal).getByTestId('create-event-end-m'), { target: { value: '00' } })

    const crearBtns = screen.getAllByRole('button', { name: 'Nueva actividad' })
    fireEvent.click(crearBtns[crearBtns.length - 1])

    await waitFor(() =>
      expect(mockedApi).toHaveBeenCalledWith(
        '/events/',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('Nuevo curso'),
        }),
      ),
    )
  })
})

describe('AdminEvents: suplencia por período', () => {
  it('abre el panel para cubrir a un docente entre dos días, sin licencia', async () => {
    mockedApi.mockReset()
    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).includes('events/all')) return { total: 0, page: 1, pageSize: 20, data: [] }
      return { data: [] }
    })
    render(<AdminEvents />)
    fireEvent.click(await screen.findByRole('button', { name: 'Suplencia por período' }))
    expect(await screen.findByRole('dialog', { name: 'Suplencia por período' })).toBeInTheDocument()
    expect(screen.getByLabelText('A quién se cubre')).toBeInTheDocument()
  })
})

describe('AdminEvents: la libreta de la clase ya es de otro docente', () => {
  const OWNER = { gradeBookId: 'gb-1', teacherName: 'Mariana Machado', subjectName: 'Biología', courseName: '7 EBI' }

  beforeEach(() => {
    mockedApi.mockReset()
    mockedApi.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url)
      if (u.includes('events/all')) return { total: 0, page: 1, pageSize: 20, data: [] }
      if (u.includes('admin/users')) return { data: [{ id: 't1', name: 'Jorge Marrero', username: 'jorge', email: 'j@b.com', role: 'TEACHER' }] }
      if (u.startsWith('/courses/c7/subjects')) return [{ id: 'bio', name: 'Biología', code: null }]
      if (u.startsWith('/courses/c7/orientations')) return []
      if (u.startsWith('/courses')) return [{ id: 'c7', name: '7 EBI', code: '7', isActive: true }]
      if (u.startsWith('/events/gradebook-owner')) return { owner: OWNER }
      if (u === '/substitutions/period' && init?.method === 'POST') return { created: 4, skipped: 0 }
      if (u === '/events/' && init?.method === 'POST') return {}
      return {}
    })
  })

  async function fillClass() {
    render(<AdminEvents />)
    await screen.findByText('No hay actividades')
    fireEvent.click(screen.getAllByRole('button', { name: 'Nueva actividad' })[0])
    const modal = screen.getByTestId('create-event-modal')
    fireEvent.change(modal.querySelector('#new-event-perfil-de-la-persona')!, { target: { value: 'TEACHER' } })
    await waitFor(() => expect(modal.querySelector('#new-event-asignado-a')).not.toBeDisabled())
    fireEvent.change(modal.querySelector('#new-event-tipo')!, { target: { value: 'CLASE' } })
    fireEvent.change(modal.querySelector('#new-event-asignado-a')!, { target: { value: 't1' } })
    await waitFor(() => expect(modal.querySelector('#new-event-curso-opcional option[value="c7"]')).not.toBeNull())
    fireEvent.change(modal.querySelector('#new-event-curso-opcional')!, { target: { value: 'c7' } })
    await waitFor(() => expect(modal.querySelector('#new-event-asignatura-opcional option[value="bio"]')).not.toBeNull())
    fireEvent.change(modal.querySelector('#new-event-asignatura-opcional')!, { target: { value: 'bio' } })
    fireEvent.change(within(modal).getByPlaceholderText('Ej: Turno matutino'), { target: { value: 'Biología 7' } })
    fireEvent.change(modal.querySelector('input[type="date"]')!, { target: { value: '2099-06-15' } })
    fireEvent.change(within(modal).getByTestId('create-event-start-h'), { target: { value: '10' } })
    fireEvent.change(within(modal).getByTestId('create-event-start-m'), { target: { value: '00' } })
    fireEvent.change(within(modal).getByTestId('create-event-end-h'), { target: { value: '11' } })
    fireEvent.change(within(modal).getByTestId('create-event-end-m'), { target: { value: '00' } })
    const crear = screen.getAllByRole('button', { name: 'Nueva actividad' })
    fireEvent.click(crear[crear.length - 1])
    return screen.findByRole('dialog', { name: 'Esta libreta ya tiene titular' })
  }

  it('la vigencia de una actividad que se repite se marca en el calendario de rango', async () => {
    render(<AdminEvents />)
    await screen.findByText('No hay actividades')
    fireEvent.click(screen.getAllByRole('button', { name: 'Nueva actividad' })[0])
    const modal = screen.getByTestId('create-event-modal')
    fireEvent.click(within(modal).getByLabelText('Se repite'))
    const picker = within(modal).getByRole('button', { name: /^Vigencia de la repetición/ })
    fireEvent.click(picker)
    fireEvent.change(within(modal).getByLabelText('Fecha inicio'), { target: { value: '01/03/2099' } })
    fireEvent.change(within(modal).getByLabelText('Fecha fin'), { target: { value: '30/06/2099' } })
    fireEvent.click(within(modal).getByRole('button', { name: 'Aplicar' }))
    expect(picker).toHaveTextContent('01/03/2099 – 30/06/2099')
    expect(within(modal).getByText(/Marcá el primer y el último día en que se repite/)).toBeInTheDocument()
  })

  it('pregunta antes de crear, y al reemplazar crea la clase', async () => {
    await fillClass()
    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/events/gradebook-owner?courseId=c7&subjectId=bio&assignedUserId=t1'))
    expect(mockedApi).not.toHaveBeenCalledWith('/events/', expect.anything())
    fireEvent.click(screen.getByRole('button', { name: 'Reemplazar' }))
    await waitFor(() => expect(mockedApi).toHaveBeenCalledWith('/events/', expect.objectContaining({ method: 'POST' })))
  })

  it('como suplencia no crea otra clase: cubre las del titular', async () => {
    await fillClass()
    fireEvent.click(screen.getByRole('radio', { name: /Suplencia/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Registrar suplencia' }))
    await waitFor(() =>
      expect(mockedApi).toHaveBeenCalledWith(
        '/substitutions/period',
        expect.objectContaining({ method: 'POST', body: JSON.stringify({ gradeBookId: 'gb-1', substituteUserId: 't1', from: '2099-06-15', to: '2099-06-15', reason: 'Suplencia' }) }),
      ),
    )
    expect(await screen.findByText(/Suplencia registrada: 4 clases de Biología · 7 EBI/)).toBeInTheDocument()
    expect(mockedApi).not.toHaveBeenCalledWith('/events/', expect.anything())
  })

  it('si la suplencia falla, el error queda en el diálogo', async () => {
    const base = mockedApi.getMockImplementation()!
    mockedApi.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url) === '/substitutions/period') throw new Error('El titular no tiene clases de esta libreta en esas fechas')
      return base(url, init)
    })
    const dialog = await fillClass()
    fireEvent.click(screen.getByRole('radio', { name: /Suplencia/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Registrar suplencia' }))
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Esta libreta ya tiene titular' })).toBeNull())
  })
})

it('un perfil que consulta agenda no ve creación, importación ni cambios en las actividades', async () => {
  vi.mocked(useOptionalAuth).mockReturnValue({ me: { role: 'CONSULTA', permissions: [{ id: 'events.read', scope: 'all' }] }, loading: false, error: false, refresh: vi.fn() })
  mockedApi.mockImplementation(async (url) => url.includes('events/all') ? { total: 1, data: [baseEvent] } as never : { data: [] } as never)
  render(<AdminEvents />)
  await screen.findAllByText('Clase matutina')
  expect(screen.queryByRole('button', { name: /Nueva actividad|Importar|Editar|Cancelar|Reactivar|Eliminar seleccionados/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('checkbox', { name: /Seleccionar.*actividad/ })).not.toBeInTheDocument()
})
