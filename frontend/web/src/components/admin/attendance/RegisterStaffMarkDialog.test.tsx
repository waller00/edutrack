import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RegisterStaffMarkDialog from './RegisterStaffMarkDialog'
import { api } from '@/lib/api/client'

vi.mock('@/lib/api/client', () => ({ api: vi.fn() }))
const mockedApi = vi.mocked(api)

/** "Ahora" son las 12:00 del 10/12/2026 en Uruguay (15:00 UTC). */
const NOW = new Date('2026-12-10T15:00:00.000Z')

const OPTIONS = {
  date: '2026-12-10',
  earliestDate: '2026-11-10',
  latestDate: '2026-12-10',
  lateToleranceMinutes: 5,
  earlyExitToleranceMinutes: 5,
  classes: [
    {
      eventId: 'e-covered',
      title: 'Historia 2.º A',
      subject: 'Historia',
      course: '2.º A',
      orientation: null,
      startAt: '2026-12-10T11:00:00.000Z',
      endAt: '2026-12-10T12:30:00.000Z',
      opensAt: '2026-12-10T09:30:00.000Z',
      isSubstitution: false,
      blockedReason: 'COVERED_BY_SUBSTITUTE',
      blockedMessage: 'La cubrió Sofía Suplente: la marca es de quien suplió.',
      entry: null,
      exit: null,
    },
    {
      eventId: 'e-math',
      title: 'Matemática 3.º B',
      subject: 'Matemática',
      course: '3.º B',
      orientation: null,
      startAt: '2026-12-10T13:00:00.000Z',
      endAt: '2026-12-10T14:30:00.000Z',
      opensAt: '2026-12-10T11:30:00.000Z',
      isSubstitution: false,
      blockedReason: null,
      blockedMessage: null,
      entry: null,
      exit: null,
    },
  ],
}

const people = [
  { id: 'u-ana', name: 'Ana Docente' },
  { id: 'u-beto', name: 'Beto Docente' },
]

describe('RegisterStaffMarkDialog', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    mockedApi.mockReset()
    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).startsWith('/attendance/manual-mark/options')) return OPTIONS as never
      return { id: 'manual-1' } as never
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('ofrece sólo las clases que admiten carga y dice por qué las otras no', async () => {
    render(<RegisterStaffMarkDialog people={people} initial={{ userId: 'u-ana', date: '2026-12-10' }} onClose={vi.fn()} onSaved={vi.fn()} />)

    const covered = await screen.findByRole('option', { name: /Historia · 2\.º A — La cubrió Sofía Suplente/ })
    expect(covered).toBeDisabled()
    expect(mockedApi).toHaveBeenCalledWith('/attendance/manual-mark/options?userId=u-ana&date=2026-12-10')
    // La que queda elegida es la primera que se puede cargar.
    await waitFor(() => expect(screen.getByLabelText('Clase')).toHaveValue('e-math'))
    expect(screen.getByText('Entrada: sin marca · Salida: sin marca')).toBeInTheDocument()
  })

  it('dice antes de guardar cómo va a quedar, y guarda día, hora y motivo', async () => {
    const onSaved = vi.fn()
    render(
      <RegisterStaffMarkDialog
        people={people}
        initial={{ userId: 'u-ana', date: '2026-12-10', eventId: 'e-math', type: 'CHECK_IN' }}
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    )
    await waitFor(() => expect(screen.getByLabelText('Clase')).toHaveValue('e-math'))

    const save = screen.getByRole('button', { name: 'Registrar marca' })
    fireEvent.change(screen.getByLabelText('Hora'), { target: { value: '10:12' } })
    expect(screen.getByRole('status')).toHaveTextContent('Va a quedar «Tarde»: 12 min después del inicio (10:00).')
    // Sin motivo no se guarda.
    expect(save).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'El reloj estaba sin luz' } })
    expect(save).toBeEnabled()
    fireEvent.click(save)

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('✅ Entrada de las 10:12 cargada a mano para Ana Docente.'))
    const post = mockedApi.mock.calls.find(([url]) => url === '/attendance/manual-mark')
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({
      userId: 'u-ana',
      eventId: 'e-math',
      date: '2026-12-10',
      type: 'CHECK_IN',
      time: '10:12',
      reason: 'El reloj estaba sin luz',
    })
  })

  it('no ofrece guardar una hora que no se puede cargar', async () => {
    render(<RegisterStaffMarkDialog people={people} initial={{ userId: 'u-ana', date: '2026-12-10', eventId: 'e-math' }} onClose={vi.fn()} onSaved={vi.fn()} />)
    await waitFor(() => expect(screen.getByLabelText('Clase')).toHaveValue('e-math'))
    fireEvent.change(screen.getByLabelText('Hora'), { target: { value: '08:00' } })
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Planilla firmada' } })
    expect(screen.getByRole('status')).toHaveTextContent('La entrada de esta clase se acepta desde las 08:30.')
    expect(screen.getByRole('button', { name: 'Registrar marca' })).toBeDisabled()
  })

  it('muestra el error del servidor sin cerrar', async () => {
    mockedApi.mockImplementation(async (url: string) => {
      if (String(url).startsWith('/attendance/manual-mark/options')) return OPTIONS as never
      throw new Error('Ya tiene entrada a las 10:02 (del reloj). Para cambiarla, usá «Editar».')
    })
    const onSaved = vi.fn()
    render(<RegisterStaffMarkDialog people={people} initial={{ userId: 'u-ana', date: '2026-12-10', eventId: 'e-math' }} onClose={vi.fn()} onSaved={onSaved} />)
    await waitFor(() => expect(screen.getByLabelText('Clase')).toHaveValue('e-math'))
    fireEvent.change(screen.getByLabelText('Hora'), { target: { value: '10:00' } })
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Planilla firmada' } })
    fireEvent.click(screen.getByRole('button', { name: 'Registrar marca' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Ya tiene entrada a las 10:02 (del reloj)')
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('una clase que ya tiene entrada del reloj ofrece cargar la salida', async () => {
    mockedApi.mockImplementation(async () => ({
      ...OPTIONS,
      classes: [{ ...OPTIONS.classes[1], entry: { id: 'a-1', time: '2026-12-10T13:02:00.000Z', status: 'PRESENT', origin: 'READER', isAbsence: false } }],
    }) as never)
    render(<RegisterStaffMarkDialog people={people} initial={{ userId: 'u-ana', date: '2026-12-10', eventId: 'e-math', type: 'CHECK_IN' }} onClose={vi.fn()} onSaved={vi.fn()} />)

    expect(await screen.findByText('Entrada 10:02 · reloj · Salida: sin marca')).toBeInTheDocument()
    expect(screen.getByLabelText(/Entrada \(ya tiene/)).toBeDisabled()
    await waitFor(() => expect(screen.getByLabelText('Salida')).toBeChecked())
  })
})
