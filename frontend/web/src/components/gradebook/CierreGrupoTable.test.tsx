import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import CierreGrupoTable, { currentPeriodId, rowPatch } from './CierreGrupoTable'

const apiMock = vi.fn()
vi.mock('@/lib/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))

const ENTREGA = {
  id: 'p-e1',
  code: 'ENTREGA_1',
  name: '1.ª Entrega',
  kind: 'ENTREGA' as const,
  isMeeting: true,
  requiresGeneralGrade: true,
  requiresConceptualJudgement: true,
  judgementLabel: 'Informe de actuación',
  startsOn: '2026-03-01',
  endsOn: '2026-05-31',
}

const ROWS = [
  { studentId: 's1', lastName: 'Benítez', firstName: 'Ana', assessmentCount: 3, valueHundredths: null, meetingValueHundredths: 800, conceptualJudgement: 'Bien.', conductValueHundredths: null },
  { studentId: 's2', lastName: 'Cabrera', firstName: 'Luis', assessmentCount: 1, valueHundredths: null, meetingValueHundredths: null, conceptualJudgement: null, conductValueHundredths: null },
]

function respond(canEdit = true, groupReport: { body: string | null; updatedAt: string | null; required: boolean } = { body: null, updatedAt: null, required: true }) {
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method === 'PUT' && String(path).endsWith('/group-report')) {
      return { data: { body: JSON.parse(String(init.body)).body, updatedAt: '2026-05-10T15:00:00.000Z' } }
    }
    if (init?.method === 'PUT') return { ok: true }
    if (String(path).endsWith('/options')) {
      return {
        periods: [ENTREGA, { ...ENTREGA, id: 'p-e2', code: 'ENTREGA_2', name: '2.ª Entrega', startsOn: '2026-06-01', endsOn: '2026-08-31' }],
        periodScale: { minValueHundredths: 100, maxValueHundredths: 1200 },
        conduct: [
          { valueHundredths: 300, label: '3' },
          { valueHundredths: 400, label: '4' },
        ],
      }
    }
    return { period: ENTREGA, state: { status: 'OPEN' }, canEdit, students: ROWS, groupReport }
  })
}

describe('<CierreGrupoTable />', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-05-10T15:00:00.000Z'))
  })

  it('carga C (conducta), R (rendimiento) e informe de todo el grupo y guarda sólo lo que cambió', async () => {
    respond()
    const user = userEvent.setup()
    render(<CierreGrupoTable gradeBookId="gb-1" />)

    await waitFor(() => expect(screen.getByLabelText('R (rendimiento) de Cabrera, Luis')).toBeInTheDocument())
    expect(screen.getByLabelText('R (rendimiento) de Benítez, Ana')).toHaveValue('8')

    await user.selectOptions(screen.getByLabelText('R (rendimiento) de Cabrera, Luis'), '11')
    await user.selectOptions(screen.getByLabelText('C (conducta) de Cabrera, Luis'), '4')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => {
      const put = apiMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')
      expect(put?.[0]).toBe('/gradebook/gb-1/periods/p-e1/grades')
      expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({
        entries: [{ studentId: 's2', meetingValueHundredths: 1100, conductValueHundredths: 400 }],
      })
    })
  })

  it('el docente escribe el informe general del grupo, que la reunión pide para cerrar', async () => {
    respond()
    const user = userEvent.setup()
    render(<CierreGrupoTable gradeBookId="gb-1" />)

    expect(await screen.findByText('▲ Falta: se pide para cerrar la reunión')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Texto del informe del grupo'), 'Grupo trabajador.')
    await user.click(screen.getByRole('button', { name: 'Guardar informe' }))

    await waitFor(() => {
      const put = apiMock.mock.calls.find(([path]) => String(path).endsWith('/group-report'))
      expect(put?.[0]).toBe('/gradebook/gb-1/periods/p-e1/group-report')
      expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({ body: 'Grupo trabajador.' })
    })
    expect(await screen.findByText('✓ Cargado')).toBeInTheDocument()
  })

  it('pide confirmar antes de cambiar de período con cambios sin guardar', async () => {
    respond()
    const confirm = vi.spyOn(globalThis, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    render(<CierreGrupoTable gradeBookId="gb-1" />)
    await waitFor(() => expect(screen.getByLabelText('R (rendimiento) de Cabrera, Luis')).toBeInTheDocument())

    await user.selectOptions(screen.getByLabelText('R (rendimiento) de Cabrera, Luis'), '7')
    await user.selectOptions(screen.getByLabelText('Período'), '2.ª Entrega')

    expect(confirm).toHaveBeenCalled()
    expect(screen.getByLabelText('Período')).toHaveValue('p-e1')
    confirm.mockRestore()
  })

  it('sin permiso se lee, no se edita', async () => {
    respond(false, { body: 'Buen grupo.', updatedAt: null, required: true })
    render(<CierreGrupoTable gradeBookId="gb-1" />)
    await waitFor(() => expect(screen.getByText('Bien.')).toBeInTheDocument())
    expect(screen.queryByLabelText('R (rendimiento) de Benítez, Ana')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument()
    expect(screen.getByText('Buen grupo.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Texto del informe del grupo')).not.toBeInTheDocument()
  })

  it('en la revisión del visado muestra el período pedido y nunca edita, aunque se pueda', async () => {
    respond(true, { body: 'Buen grupo.', updatedAt: null, required: true })
    render(<CierreGrupoTable gradeBookId="gb-1" periodId="p-e2" readOnly />)
    await waitFor(() => expect(screen.getByText('Bien.')).toBeInTheDocument())
    expect(apiMock).toHaveBeenCalledWith('/gradebook/gb-1/periods/p-e2')
    expect(screen.queryByLabelText('Período')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('R (rendimiento) de Benítez, Ana')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Texto del informe del grupo')).not.toBeInTheDocument()
    expect(screen.getByText('Buen grupo.')).toBeInTheDocument()
  })
})

describe('<CierreGrupoTable /> desde el panel de cierre', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('abre en el período pedido y avisa cuando guarda', async () => {
    respond()
    const onSaved = vi.fn()
    const user = userEvent.setup()
    render(<CierreGrupoTable gradeBookId="gb-1" initialPeriodId="p-e2" onSaved={onSaved} />)

    await waitFor(() => expect(apiMock).toHaveBeenCalledWith('/gradebook/gb-1/periods/p-e2'))
    expect(screen.getByLabelText('Período')).toHaveValue('p-e2')

    await user.selectOptions(await screen.findByLabelText('R (rendimiento) de Cabrera, Luis'), '9')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
  })
})

describe('<CierreGrupoTable /> y el cierre', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('al cerrarse la reunión vuelve a leer el mismo período y queda de sólo lectura', async () => {
    respond()
    const { rerender } = render(<CierreGrupoTable gradeBookId="gb-1" initialPeriodId="p-e2" reloadKey={0} />)
    expect(await screen.findByLabelText('R (rendimiento) de Cabrera, Luis')).toBeInTheDocument()

    respond(false)
    rerender(<CierreGrupoTable gradeBookId="gb-1" initialPeriodId="p-e2" reloadKey={1} />)
    await waitFor(() => expect(screen.queryByLabelText('R (rendimiento) de Cabrera, Luis')).not.toBeInTheDocument())
    expect(screen.getByLabelText('Período')).toHaveValue('p-e2')
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument()
  })

  it('avisa de lo que está sin guardar, también del informe del grupo', async () => {
    respond()
    const onDirtyChange = vi.fn()
    const user = userEvent.setup()
    render(<CierreGrupoTable gradeBookId="gb-1" onDirtyChange={onDirtyChange} />)
    await user.type(await screen.findByLabelText('Texto del informe del grupo'), 'Buen año.')
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))
    await user.click(screen.getByRole('button', { name: 'Guardar informe' }))
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
  })
})

describe('<CierreGrupoTable /> en una APE', () => {
  const APE_PERIOD = {
    ...ENTREGA,
    id: 'p-ape',
    code: 'APE_DICIEMBRE',
    name: 'Diciembre · APE',
    kind: 'TRAMO' as const,
    requiresGeneralGrade: false,
    requiresConceptualJudgement: false,
    judgementLabel: null,
  }
  const GROUP = [
    { ...ROWS[0], meetingValueHundredths: null, conceptualJudgement: null },
    { ...ROWS[1] },
    { ...ROWS[1], studentId: 's3', lastName: 'Duarte', firstName: 'Eva', meetingValueHundredths: 600 },
  ]
  const reference = { periodId: 'p-e4', name: '4.ª Entrega' }

  function respondApe(ape: unknown, canEdit = true) {
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === 'PUT') return { ok: true }
      if (String(path).endsWith('/options')) {
        return { periods: [APE_PERIOD], periodScale: { minValueHundredths: 100, maxValueHundredths: 1000 }, conduct: [] }
      }
      return { period: APE_PERIOD, state: { status: 'OPEN' }, canEdit, students: GROUP, groupReport: { body: null, updatedAt: null, required: false }, ape }
    })
  }
  const two = {
    reference,
    students: [
      { studentId: 's2', valueHundredths: 300 },
      { studentId: 's3', valueHundredths: null },
    ],
    withoutGrade: 0,
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('abre sólo con los que van, dice por qué y conserva el número de lista', async () => {
    respondApe(two)
    render(<CierreGrupoTable gradeBookId="gb-1" />)

    const row = (await screen.findByRole('rowheader', { name: /Cabrera, Luis/ })).closest('tr') as HTMLTableRowElement
    expect(row).toHaveTextContent('Va a APE: venía con R 3')
    expect(row.cells[0]).toHaveTextContent('2')
    expect(screen.getByRole('rowheader', { name: /Duarte, Eva/ })).toHaveTextContent('Va a APE: lo derivó el liceo')
    expect(screen.queryByText('Benítez, Ana')).not.toBeInTheDocument()
    expect(screen.getByText(/2 de 3 van a APE en esta materia/)).toBeInTheDocument()
    expect(screen.getByText(/Por la R de 4.ª Entrega .* Con R en este período: 1 de 2/)).toBeInTheDocument()
  })

  it('«Todos» trae a los demás, y lo escrito no se pierde al volver', async () => {
    respondApe(two)
    const user = userEvent.setup()
    render(<CierreGrupoTable gradeBookId="gb-1" />)

    await user.selectOptions(await screen.findByLabelText('R (rendimiento) de Cabrera, Luis'), '6')
    await user.click(screen.getByRole('button', { name: 'Todos (3)' }))
    expect(screen.getByRole('button', { name: 'Todos (3)' })).toHaveAttribute('aria-pressed', 'true')
    await user.selectOptions(screen.getByLabelText('R (rendimiento) de Benítez, Ana'), '7')
    await user.click(screen.getByRole('button', { name: 'Sólo APE (2)' }))
    expect(screen.getByLabelText('R (rendimiento) de Cabrera, Luis')).toHaveValue('6')
    expect(screen.getByText('2 alumnos con cambios')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => {
      const put = apiMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')
      expect(put?.[0]).toBe('/gradebook/gb-1/periods/p-ape/grades')
      expect(JSON.parse(String((put?.[1] as RequestInit).body)).entries).toEqual([
        { studentId: 's1', meetingValueHundredths: 700 },
        { studentId: 's2', meetingValueHundredths: 600 },
      ])
    })
  })

  it('si no va nadie lo dice y muestra a todo el grupo', async () => {
    respondApe({ reference, students: [], withoutGrade: 1 })
    render(<CierreGrupoTable gradeBookId="gb-1" />)
    expect(await screen.findByText(/Nadie va a APE en esta materia/)).toBeInTheDocument()
    expect(screen.getByText('1 alumno no tiene R en esa reunión.')).toBeInTheDocument()
    expect(screen.getByRole('rowheader', { name: 'Benítez, Ana' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Sólo APE/ })).not.toBeInTheDocument()
  })

  it('en la revisión de Dirección también abre con los que van, sin editar', async () => {
    respondApe(two)
    render(<CierreGrupoTable gradeBookId="gb-1" periodId="p-ape" readOnly />)
    expect(await screen.findByRole('rowheader', { name: /Cabrera, Luis/ })).toBeInTheDocument()
    expect(screen.queryByText('Benítez, Ana')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('R (rendimiento) de Cabrera, Luis')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Todos (3)' })).toBeInTheDocument()
  })

  it('sin dato de APE (período común, o la API todavía sin actualizar) muestra a todos', async () => {
    respondApe(undefined)
    render(<CierreGrupoTable gradeBookId="gb-1" />)
    expect(await screen.findByRole('rowheader', { name: 'Benítez, Ana' })).toBeInTheDocument()
    expect(screen.queryByText(/van a APE/)).not.toBeInTheDocument()
  })
})

describe('currentPeriodId', () => {
  const periods = [
    { id: 'a', code: 'A', name: 'A', startsOn: '2026-03-01', endsOn: '2026-05-31' },
    { id: 'b', code: 'B', name: 'B', startsOn: '2026-06-01', endsOn: '2026-08-31' },
  ]

  it('si hoy cae en un tramo y en su entrega, elige la entrega: es lo que se cierra', () => {
    const withMeeting = [
      { id: 'tramo', code: 'T', name: 'Marzo-Abril', startsOn: '2026-03-01', endsOn: '2026-04-30' },
      { id: 'entrega', code: 'E', name: '1.ª Entrega', startsOn: '2026-03-01', endsOn: '2026-05-31', isMeeting: true },
    ]
    expect(currentPeriodId(withMeeting, '2026-04-10')).toBe('entrega')
  })

  it('elige el período que contiene hoy, o el último que ya empezó', () => {
    expect(currentPeriodId(periods, '2026-07-01')).toBe('b')
    expect(currentPeriodId(periods.map((p) => ({ ...p, endsOn: '2026-03-15' })), '2026-07-01')).toBe('b')
    expect(currentPeriodId(periods, '2026-01-01')).toBe('a')
  })
})

describe('rowPatch', () => {
  it('sin cambios no manda nada', () => {
    expect(rowPatch(ROWS[0], { meeting: '8', judgement: 'Bien.', conduct: '' })).toBeNull()
  })
})
