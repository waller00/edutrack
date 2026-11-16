import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CoveragePanel from './CoveragePanel'
import { api } from '@/lib/api/client'

vi.mock('@/lib/api/client', () => ({ api: vi.fn() }))
const mockedApi = vi.mocked(api)

const COVERAGE = {
  period: { leaveId: 'l1', scope: 'teacher', userId: 'mariana', label: 'Mariana Machado', from: '2026-11-16', to: '2026-11-27', reason: 'Licencia médica', active: true },
  series: [
    {
      eventId: 'bio',
      title: 'Biología - 7.º EBI',
      titularId: 'mariana',
      titularName: 'Mariana Machado',
      courseName: '7 EBI',
      subjectName: 'Biología',
      daysOfWeek: [2, 4],
      startTime: '2026-03-02T12:10:00.000Z',
      endTime: '2026-03-02T12:55:00.000Z',
      occurrences: [
        { ymd: '2026-11-17', past: true, substitution: null },
        { ymd: '2026-11-19', past: false, substitution: { id: 's1', substituteUserId: 'x', substituteName: 'Hernán', fromThisLeave: false } },
        { ymd: '2026-11-24', past: false, substitution: null },
      ],
    },
    {
      eventId: 'fis',
      title: 'Física - 8.º EBI',
      titularId: 'mariana',
      titularName: 'Mariana Machado',
      courseName: '8 EBI',
      subjectName: 'Física',
      daysOfWeek: [1],
      startTime: '2026-03-02T13:00:00.000Z',
      endTime: '2026-03-02T13:45:00.000Z',
      occurrences: [{ ymd: '2026-11-23', past: false, substitution: null }],
    },
  ],
}

const TEACHERS = [
  { id: 'mariana', name: 'Mariana Machado' },
  { id: 'silvana', name: 'Silvana Ottonello' },
]

function setup(onSaved = vi.fn(), onClose = vi.fn()) {
  render(<CoveragePanel source={{ kind: 'leave', leaveId: 'l1' }} teachers={TEACHERS} onClose={onClose} onSaved={onSaved} />)
  return { onSaved, onClose }
}

describe('CoveragePanel: licencia', () => {
  afterEach(() => vi.useRealTimers())

  beforeEach(() => {
    // Viernes 20/11, con la licencia (16 al 27) en curso. Sólo la fecha: las esperas siguen reales.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-20T15:00:00.000Z'))
    mockedApi.mockReset()
    mockedApi.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/medical-leaves/l1/coverage' && init?.method === 'POST') return { created: 2, skipped: 0 } as never
      if (url === '/medical-leaves/l1/coverage') return COVERAGE as never
      if (url.startsWith('/substitutions/') && init?.method === 'DELETE') return { ok: true } as never
      return {} as never
    })
  })

  it('muestra sus clases de esos días, con lo ya cubierto y los días por cubrir', async () => {
    setup()
    expect(await screen.findByText('Biología · 7 EBI')).toBeInTheDocument()
    expect(screen.getByText('Mariana Machado · del 16/11/2026 al 27/11/2026')).toBeInTheDocument()
    expect(screen.getByText('Mar y Jue · 09:10–09:55')).toBeInTheDocument()
    expect(screen.getByText(/Jue 19\/11 · Hernán/)).toBeInTheDocument()
    // Lo que todavía no pasó viene marcado; lo que pasó, no.
    expect(screen.getByRole('checkbox', { name: /Mar 24\/11/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Mar 17\/11/ })).not.toBeChecked()
    // La titular no se ofrece como suplente.
    const select = screen.getByLabelText('Suplente', { selector: '#coverage-bio' })
    expect(within(select).queryByText('Mariana Machado')).toBeNull()
  })

  it('con un suplente para todas asigna los días marcados', async () => {
    const { onSaved } = setup()
    await screen.findByText('Biología · 7 EBI')
    expect(screen.getByRole('button', { name: 'Asignar suplencias' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Mismo suplente para todas'), { target: { value: 'silvana' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Mar 17\/11/ }))
    expect(screen.getByText('Se van a cubrir 3 clases.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Asignar suplencias' }))
    await waitFor(() =>
      expect(mockedApi).toHaveBeenCalledWith('/medical-leaves/l1/coverage', {
        method: 'POST',
        body: JSON.stringify({
          assignments: [
            { eventId: 'bio', substituteUserId: 'silvana', dates: ['2026-11-17', '2026-11-24'] },
            { eventId: 'fis', substituteUserId: 'silvana', dates: ['2026-11-23'] },
          ],
        }),
      }),
    )
    expect(onSaved).toHaveBeenCalledWith('✅ Suplencias asignadas: 2 clases.')
  })

  it('marcar el período en el calendario elige los días de esa clase', async () => {
    setup()
    await screen.findByText('Biología · 7 EBI')
    const bio = screen.getByText('Biología · 7 EBI').closest('li')!
    fireEvent.click(within(bio).getByRole('button', { name: /^Período/ }))
    fireEvent.change(within(bio).getByLabelText('Fecha inicio'), { target: { value: '16/11/2026' } })
    fireEvent.change(within(bio).getByLabelText('Fecha fin'), { target: { value: '18/11/2026' } })
    fireEvent.click(within(bio).getByRole('button', { name: 'Aplicar' }))
    expect(within(bio).getByRole('checkbox', { name: /Mar 17\/11/ })).toBeChecked()
    expect(within(bio).getByRole('checkbox', { name: /Mar 24\/11/ })).not.toBeChecked()
  })

  it('"Mismo período para todas" lo aplica a cada clase', async () => {
    setup()
    await screen.findByText('Biología · 7 EBI')
    fireEvent.click(screen.getByRole('button', { name: /Mismo período para todas/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Toda la licencia' }))
    expect(screen.getByRole('checkbox', { name: /Mar 17\/11/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Mar 24\/11/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Lun 23\/11/ })).toBeChecked()
  })

  it('quita una suplencia ya asignada', async () => {
    setup()
    await screen.findByText('Biología · 7 EBI')
    fireEvent.click(screen.getByRole('button', { name: 'Quitar la suplencia del Jue 19/11' }))
    await waitFor(() => expect(mockedApi).toHaveBeenCalledWith('/substitutions/s1', { method: 'DELETE' }))
  })

  it('sin clases en esos días lo dice; un error se muestra', async () => {
    mockedApi.mockImplementation(async () => ({ ...COVERAGE, series: [] }) as never)
    setup()
    expect(await screen.findByText('Mariana Machado: no hay clases en esos días.')).toBeInTheDocument()
  })

  it('si falla la carga, lo dice', async () => {
    mockedApi.mockRejectedValue(new Error('caída'))
    setup()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
  })

  it('se cierra con el botón', async () => {
    const { onClose } = setup()
    await screen.findByText('Biología · 7 EBI')
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(onClose).toHaveBeenCalled()
  })
})

describe('CoveragePanel: suplencia por período, sin licencia', () => {
  afterEach(() => vi.useRealTimers())

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-20T15:00:00.000Z'))
    mockedApi.mockReset()
    mockedApi.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/substitutions/coverage' && init?.method === 'POST') return { created: 1, skipped: 0 } as never
      if (url.startsWith('/substitutions/coverage?')) {
        return { ...COVERAGE, period: { leaveId: null, scope: 'teacher', userId: 'mariana', label: 'Mariana Machado', from: '2026-11-23', to: '2026-11-27', reason: 'Curso', active: true } } as never
      }
      return {} as never
    })
  })

  it('pide a quién, período y motivo; después funciona igual y el titular queda sin justificar', async () => {
    const onSaved = vi.fn()
    render(<CoveragePanel source={{ kind: 'period' }} teachers={TEACHERS} onClose={vi.fn()} onSaved={onSaved} />)
    expect(screen.getByRole('dialog', { name: 'Suplencia por período' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ver sus clases' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('A quién se cubre'), { target: { value: 'mariana' } })
    fireEvent.click(screen.getByRole('button', { name: /^Período/ }))
    fireEvent.change(screen.getByLabelText('Fecha inicio'), { target: { value: '23/11/2026' } })
    fireEvent.change(screen.getByLabelText('Fecha fin'), { target: { value: '27/11/2026' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }))
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Curso' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ver sus clases' }))

    expect(await screen.findByText('Biología · 7 EBI')).toBeInTheDocument()
    expect(mockedApi).toHaveBeenCalledWith('/substitutions/coverage?userId=mariana&from=2026-11-23&to=2026-11-27&reason=Curso')
    expect(screen.getByText(/la falta le cuenta sin justificar, salvo que tenga licencia/)).toBeInTheDocument()
    expect(screen.getByText('Mariana Machado · del 23/11/2026 al 27/11/2026 · Curso')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Suplente', { selector: '#coverage-bio' }), { target: { value: 'silvana' } })
    fireEvent.click(screen.getByRole('button', { name: 'Asignar suplencias' }))
    await waitFor(() =>
      expect(mockedApi).toHaveBeenCalledWith('/substitutions/coverage', {
        method: 'POST',
        body: JSON.stringify({ userId: 'mariana', from: '2026-11-23', to: '2026-11-27', reason: 'Curso', assignments: [{ eventId: 'bio', substituteUserId: 'silvana', dates: ['2026-11-24'] }] }),
      }),
    )
    expect(onSaved).toHaveBeenCalledWith('✅ Suplencias asignadas: 1 clase.')

    fireEvent.click(screen.getByRole('button', { name: 'Cambiar qué se cubre o el período' }))
    expect(screen.getByLabelText('A quién se cubre')).toBeInTheDocument()
  })
})

describe('CoveragePanel: un curso y materia, o una sola clase', () => {
  const COURSES = [{ id: 'c7', name: '7 EBI' }]
  const loadSubjects = vi.fn(async () => [{ id: 'sbio', name: 'Biología' }])
  const GROUP = { ...COVERAGE, period: { leaveId: null, scope: 'group', userId: null, label: 'Biología · 7 EBI', from: '2026-11-23', to: '2026-11-27', reason: 'Suplencia', active: true } }

  afterEach(() => vi.useRealTimers())

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-20T15:00:00.000Z'))
    mockedApi.mockReset()
    mockedApi.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/substitutions/coverage' && init?.method === 'POST') return { created: 1, skipped: 0 } as never
      if (url.includes('eventId=bio')) return { ...GROUP, period: { ...GROUP.period, scope: 'event', label: 'Biología - 7.º EBI' }, series: [COVERAGE.series[0]] } as never
      if (url.startsWith('/substitutions/coverage?')) return GROUP as never
      return {} as never
    })
  })

  async function pickGroup(mode: RegExp) {
    render(<CoveragePanel source={{ kind: 'period' }} teachers={TEACHERS} courses={COURSES} loadSubjects={loadSubjects} schoolYearId="sy26" onClose={vi.fn()} onSaved={vi.fn()} />)
    fireEvent.click(screen.getByRole('radio', { name: mode }))
    fireEvent.change(screen.getByLabelText('Curso'), { target: { value: 'c7' } })
    await waitFor(() => expect(screen.getByRole('option', { name: 'Biología' })).toBeInTheDocument())
    fireEvent.change(screen.getByLabelText('Materia'), { target: { value: 'sbio' } })
    fireEvent.click(screen.getByRole('button', { name: /^Período/ }))
    fireEvent.change(screen.getByLabelText('Fecha inicio'), { target: { value: '23/11/2026' } })
    fireEvent.change(screen.getByLabelText('Fecha fin'), { target: { value: '27/11/2026' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Ver las clases' }))
  }

  it('curso y materia: todas sus clases, cada una con su titular', async () => {
    await pickGroup(/Un curso y materia/)
    expect(await screen.findByText('Biología · 7 EBI', { selector: 'p' })).toBeInTheDocument()
    expect(mockedApi).toHaveBeenCalledWith('/substitutions/coverage?courseId=c7&subjectId=sbio&schoolYearId=sy26&from=2026-11-23&to=2026-11-27')
    expect(screen.getAllByText(/Titular: Mariana Machado/).length).toBeGreaterThan(0)
    fireEvent.change(screen.getByLabelText('Suplente', { selector: '#coverage-bio' }), { target: { value: 'silvana' } })
    fireEvent.click(screen.getByRole('button', { name: 'Asignar suplencias' }))
    await waitFor(() =>
      expect(mockedApi).toHaveBeenCalledWith('/substitutions/coverage', expect.objectContaining({ body: expect.stringContaining('"courseId":"c7","subjectId":"sbio","schoolYearId":"sy26"') })),
    )
  })

  it('una clase: se elige entre las del curso y materia, y se cubre sólo esa', async () => {
    await pickGroup(/Una clase/)
    const select = await screen.findByLabelText('Clase')
    expect(screen.queryByRole('button', { name: 'Asignar suplencias' })).toBeNull()
    fireEvent.change(select, { target: { value: 'bio' } })
    await waitFor(() => expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/substitutions/coverage?eventId=bio&from=2026-11-23')))
    expect(await screen.findByText('Biología - 7.º EBI · del 23/11/2026 al 27/11/2026 · Suplencia')).toBeInTheDocument()
    expect(screen.queryByText('Física · 8 EBI')).toBeNull()
  })
})
