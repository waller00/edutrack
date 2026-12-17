import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import PlanificacionSection from './PlanificacionSection'
import { api } from '@/lib/api/client'

vi.mock('@/lib/api/client', () => ({ api: vi.fn() }))
const mockedApi = vi.mocked(api)

const { leaveGuard } = vi.hoisted(() => ({ leaveGuard: vi.fn() }))
vi.mock('@/contexts/LibretaContext', () => ({ useLibreta: () => ({ gradeBookId: 'gb-1' }), useLeaveGuard: leaveGuard }))

const LOADED = {
  data: { formative: 'Unidad 1: cinemática', replanning: null, attachments: null },
  canEdit: true,
}

describe('<PlanificacionSection />', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('carga la planificación existente en los campos', async () => {
    mockedApi.mockResolvedValue(LOADED)

    render(<PlanificacionSection />)

    expect(await screen.findByLabelText('A — Planificación formativa')).toHaveValue('Unidad 1: cinemática')
    // Los nulos del backend entran como cadena vacía, nunca como "null" escrito en el textarea.
    expect(screen.getByLabelText('B — Replanificación')).toHaveValue('')
    expect(screen.getByLabelText('Material adjunto')).toHaveValue('')
  })

  it('guarda lo editado con PUT', async () => {
    mockedApi.mockResolvedValueOnce(LOADED).mockResolvedValueOnce({})

    render(<PlanificacionSection />)
    const replanning = await screen.findByLabelText('B — Replanificación')

    fireEvent.change(replanning, { target: { value: 'Se corrió la unidad 3 por paro docente.' } })
    fireEvent.click(screen.getByRole('button', { name: /Guardar planificación/ }))

    await waitFor(() => expect(mockedApi).toHaveBeenCalledTimes(2))
    const [path, init] = mockedApi.mock.calls[1]
    expect(path).toBe('/gradebook/gb-1/planning')
    expect(init?.method).toBe('PUT')
    expect(JSON.parse(String(init?.body))).toEqual({
      formative: 'Unidad 1: cinemática',
      replanning: 'Se corrió la unidad 3 por paro docente.',
      attachments: '',
    })
    expect(await screen.findByRole('status')).toHaveTextContent('Planificación guardada.')
  })

  it('con cambios sin guardar avisa a la libreta, para que pregunte antes de irse', async () => {
    mockedApi.mockResolvedValue(LOADED)
    render(<PlanificacionSection />)

    const replanning = await screen.findByLabelText('B — Replanificación')
    expect(leaveGuard).toHaveBeenLastCalledWith(false, expect.any(String))
    fireEvent.change(replanning, { target: { value: 'Se corrió la unidad 3.' } })
    expect(leaveGuard).toHaveBeenLastCalledWith(true, expect.stringContaining('sin guardar en la planificación'))
  })

  it('sin permiso de edición deshabilita los campos y esconde el botón', async () => {
    mockedApi.mockResolvedValue({ ...LOADED, canEdit: false })

    render(<PlanificacionSection />)

    expect(await screen.findByLabelText('A — Planificación formativa')).toBeDisabled()
    expect(screen.getByLabelText('Material adjunto')).toBeDisabled()
    expect(screen.queryByRole('button', { name: /Guardar planificación/ })).not.toBeInTheDocument()
  })

  it('avisa si la carga falla', async () => {
    mockedApi.mockRejectedValue(new Error('Sin acceso a la libreta'))

    render(<PlanificacionSection />)

    expect(await screen.findByRole('alert')).toHaveTextContent('Sin acceso a la libreta')
  })

  it('avisa si el guardado falla y no deja el botón trabado', async () => {
    mockedApi.mockResolvedValueOnce(LOADED).mockRejectedValueOnce(new Error('Ciclo cerrado'))

    render(<PlanificacionSection />)
    fireEvent.change(await screen.findByLabelText('A — Planificación formativa'), { target: { value: 'Unidad 1 y 2' } })

    fireEvent.click(screen.getByRole('button', { name: /Guardar planificación/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Ciclo cerrado')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Guardar planificación/ })).not.toBeDisabled(),
    )
  })

  it('sin cambios no hay nada que guardar, y dice quién la modificó por última vez', async () => {
    mockedApi.mockResolvedValue({
      ...LOADED,
      data: { ...LOADED.data, updatedAt: '2026-05-02T15:00:00.000Z', updatedByName: 'Dirección Liceo' },
    })

    render(<PlanificacionSection />)
    await screen.findByLabelText('A — Planificación formativa')

    expect(screen.getByRole('button', { name: /Guardar planificación/ })).toBeDisabled()
    expect(screen.getByText(/Modificada por Dirección Liceo el/)).toBeInTheDocument()
  })

  it('explica que EduTrack no guarda archivos', async () => {
    mockedApi.mockResolvedValue(LOADED)

    render(<PlanificacionSection />)

    expect(await screen.findByText(/EduTrack no almacena archivos/)).toBeInTheDocument()
  })
})
