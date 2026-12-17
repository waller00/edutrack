import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api/client'
import NonWorkingDaysPanel from './NonWorkingDaysPanel'

vi.mock('@/lib/api/client', () => ({ api: vi.fn() }))
const mockedApi = vi.mocked(api)

const JULY = ['2026-06-29', '2026-06-30', '2026-07-01', '2026-07-02', '2026-07-03', '2026-07-06'].map((date) => ({
  id: `jul-${date}`,
  date,
  type: 'NON_WORKING_DAY',
  reason: 'Vacaciones de julio',
  notes: 'Receso',
  schoolYearId: 'sy-2026',
}))
const HOLIDAY = { id: 'oct', date: '2026-10-12', type: 'HOLIDAY', reason: 'Día de la diversidad cultural', notes: null, schoolYearId: 'sy-2026' }

const PROPS = {
  canCreate: true,
  canUpdate: true,
  canDelete: true,
  schoolYearPeriod: { from: '2026-03-01', to: '2026-12-15' },
  schoolYearQuery: 'schoolYearId=sy-2026',
  schoolYearId: 'sy-2026',
}

type Write = { url: string; method?: string; body: Record<string, unknown> }
let writes: Write[]
/** Lo que contesta cada escritura, en orden; sin nada, sale bien. */
let failures: Array<Error | null>

beforeEach(() => {
  vi.restoreAllMocks()
  writes = []
  failures = []
  mockedApi.mockReset()
  mockedApi.mockImplementation(async (url: string, init?: RequestInit) => {
    if (!init) return { data: [...JULY, HOLIDAY] }
    writes.push({ url, method: init.method, body: JSON.parse(String(init.body)) })
    const failure = failures.shift()
    if (failure) throw failure
    return { ok: true }
  })
})

const table = () => within(screen.getByRole('table'))
const reads = () => mockedApi.mock.calls.filter(([, init]) => !init).map(([url]) => String(url))

async function renderPanel(props: Partial<typeof PROPS> = {}) {
  render(<NonWorkingDaysPanel {...PROPS} {...props} />)
  await screen.findAllByText('29/06/2026 al 06/07/2026')
}

function pickDays(trigger: RegExp, from: string, to?: string) {
  fireEvent.click(screen.getByRole('button', { name: trigger }))
  fireEvent.change(screen.getByLabelText('Fecha inicio'), { target: { value: from } })
  if (to) fireEvent.change(screen.getByLabelText('Fecha fin'), { target: { value: to } })
  fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }))
}

function fillNew(from: string, to: string | undefined, reason: string) {
  fireEvent.click(screen.getByText('Marcar feriado o día no laborable'))
  pickDays(/^Qué días/, from, to)
  fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: reason } })
  fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
}

const alreadyMarked = () =>
  Object.assign(new Error('En esas fechas ya está marcado «Feriado» (25/08/2026).'), { status: 409, data: { code: 'DAYS_ALREADY_MARKED' } })

describe('NonWorkingDaysPanel', () => {
  it('los días cargados uno por uno se ven como un período, y un feriado suelto como un día', async () => {
    await renderPanel()
    const rows = table().getAllByRole('row').slice(1)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('29/06/2026 al 06/07/20268 díasNo laborableVacaciones de julioReceso')
    expect(rows[1]).toHaveTextContent('12/10/2026Feriado')
    expect(rows[1]).not.toHaveTextContent('1 día')
    expect(reads()).toEqual(['/non-working-days?from=2026-03-01&to=2026-12-15&schoolYearId=sy-2026'])
  })

  it('marca un período de una vez, y queda a la vista aunque termine fuera del ciclo', async () => {
    await renderPanel()
    fillNew('24/12/2026', '02/01/2027', ' Fin de año ')
    expect(await screen.findByRole('alert')).toHaveTextContent('✅ 24/12/2026 al 02/01/2027 (10 días): Fin de año. Guardado.')
    expect(writes).toEqual([
      { url: '/non-working-days', method: 'POST', body: { from: '2026-12-24', to: '2027-01-02', type: 'NON_WORKING_DAY', reason: 'Fin de año', schoolYearId: 'sy-2026' } },
    ])
    expect(reads().at(-1)).toContain('from=2026-03-01&to=2027-01-02')
    expect(screen.getByLabelText('Motivo')).toHaveValue('')
  })

  it('un solo día marcado es ese día', async () => {
    await renderPanel()
    fillNew('25/08/2026', undefined, 'Independencia')
    await waitFor(() => expect(writes[0]?.body).toMatchObject({ from: '2026-08-25', to: '2026-08-25' }))
  })

  it('sin días o sin motivo no guarda y dice qué falta', async () => {
    await renderPanel()
    fireEvent.click(screen.getByText('Marcar feriado o día no laborable'))
    expect(screen.getByRole('button', { name: 'Qué días Elegí los días' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Marcá los días en el calendario y escribí el motivo.')
    expect(writes).toEqual([])
  })

  it('si pisa un feriado pregunta: sin confirmar no guarda nada y conserva lo escrito', async () => {
    await renderPanel()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    failures = [alreadyMarked()]
    fillNew('24/08/2026', '28/08/2026', 'Receso')
    await waitFor(() => expect(confirm).toHaveBeenCalledWith('En esas fechas ya está marcado «Feriado» (25/08/2026).\n\n¿Reemplazarlo por «Receso»?'))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Guardar' })).toBeEnabled())
    expect(writes).toHaveLength(1)
    expect(writes[0]!.body).not.toHaveProperty('replace')
    expect(screen.getByLabelText('Motivo')).toHaveValue('Receso')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    confirm.mockReturnValue(true)
    failures = [alreadyMarked()]
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Guardado')
    expect(writes.at(-1)!.body).toMatchObject({ replace: true, reason: 'Receso' })
  })

  it('edita el período entero: abre con sus datos y manda sus días', async () => {
    await renderPanel()
    fireEvent.click(table().getByRole('button', { name: 'Editar Vacaciones de julio, 29/06/2026 al 06/07/2026' }))
    expect(screen.getByText('Editar «Vacaciones de julio»')).toBeInTheDocument()
    expect(screen.getByLabelText('Motivo')).toHaveFocus()
    expect(screen.getByLabelText('Notas (opcional)')).toHaveValue('Receso')
    pickDays(/^Qué días 29\/06\/2026/, '30/06/2026', '03/07/2026')
    fireEvent.change(screen.getByLabelText('Tipo'), { target: { value: 'HOLIDAY' } })
    fireEvent.change(screen.getByLabelText('Notas (opcional)'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    await waitFor(() =>
      expect(writes).toEqual([
        {
          url: '/non-working-days',
          method: 'PUT',
          body: { from: '2026-06-30', to: '2026-07-03', type: 'HOLIDAY', reason: 'Vacaciones de julio', schoolYearId: 'sy-2026', ids: JULY.map((d) => d.id) },
        },
      ]),
    )
    expect(await screen.findByText('Marcar feriado o día no laborable')).toBeInTheDocument()
  })

  it('cancelar la edición deja el formulario como para uno nuevo', async () => {
    await renderPanel()
    fireEvent.click(table().getByRole('button', { name: /^Editar Día de la diversidad/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.getByText('Marcar feriado o día no laborable')).toBeInTheDocument()
    expect(screen.getByLabelText('Motivo')).toHaveValue('')
    expect(writes).toEqual([])
  })

  it('elimina el período de una vez, diciendo cuántos días son', async () => {
    await renderPanel()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const button = table().getByRole('button', { name: 'Eliminar Vacaciones de julio, 29/06/2026 al 06/07/2026' })
    fireEvent.click(button)
    expect(confirm).toHaveBeenCalledWith('¿Eliminar «Vacaciones de julio», los 8 días del 29/06/2026 al 06/07/2026? Vuelven a ser días laborables.')
    expect(writes).toEqual([])

    confirm.mockReturnValue(true)
    fireEvent.click(button)
    expect(await screen.findByRole('alert')).toHaveTextContent('29/06/2026 al 06/07/2026: eliminado.')
    expect(writes).toEqual([{ url: '/non-working-days/remove', method: 'POST', body: { ids: JULY.map((d) => d.id) } }])
  })

  it('los errores se dicen, al guardar, al eliminar y al cargar', async () => {
    await renderPanel()
    failures = [new Error('Un período puede tener hasta 120 días y marcaste 400. Revisá las fechas.')]
    fillNew('01/01/2026', '04/02/2027', 'x')
    expect(await screen.findByRole('alert')).toHaveTextContent('❌ Un período puede tener hasta 120 días')

    vi.spyOn(window, 'confirm').mockReturnValue(true)
    failures = [new Error('No tenés permiso para hacer esto.')]
    fireEvent.click(table().getByRole('button', { name: /^Eliminar Día de la diversidad/ }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('❌ No tenés permiso para hacer esto.'))

    mockedApi.mockRejectedValueOnce(new Error('No hay conexión con EduTrack.'))
    pickDays(/^Período/, '01/06/2026', '30/06/2026')
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('No hay conexión con EduTrack.'))
  })

  it('sin permisos se ve la lista y nada más', async () => {
    await renderPanel({ canCreate: false, canUpdate: false, canDelete: false })
    expect(screen.queryByText('Marcar feriado o día no laborable')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Editar|Eliminar/ })).not.toBeInTheDocument()
  })
})
