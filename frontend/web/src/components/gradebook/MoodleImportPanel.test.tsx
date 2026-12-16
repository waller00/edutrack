import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import MoodleImportPanel from './MoodleImportPanel'
import { api } from '@/lib/api/client'

vi.mock('@/lib/api/client', () => ({ api: vi.fn() }))
const mockedApi = vi.mocked(api)

const ITEM = {
  moodleGradeItemId: 10,
  name: 'Parcial 1',
  moodleMin: 0,
  moodleMax: 100,
  itemType: 'mod',
  itemModule: 'quiz',
  canPushToMoodle: true,
  existing: null,
  matched: 12,
  unmatched: 0,
}

const PREVIEW = { moodleCourseId: 7, items: [ITEM], studentsWithoutMoodleAccount: 0 }

const PERIODS = [{ id: 'p-1', name: '1.er tramo' }]
const SCALES = [{ id: 'sc-1', name: 'Numérica 1 a 12' }]
const TYPES = [
  { id: 't-escrito', code: 'ESCRITO', name: 'Escrito', category: 'ESCRITO' },
  { id: 't-oral', code: 'ORAL', name: 'Oral', category: 'ORAL' },
  { id: 't-tarea', code: 'TAREA_MOODLE', name: 'Tarea de Moodle', category: 'OTRAS' },
]

function renderPanel(onImported = vi.fn(), props: Partial<Parameters<typeof MoodleImportPanel>[0]> = {}) {
  return render(
    <MoodleImportPanel
      gradeBookId="gb-1"
      periods={PERIODS}
      scales={SCALES}
      activityTypes={TYPES}
      defaultScaleId="sc-1"
      onImported={onImported}
      {...props}
    />,
  )
}

function withItems(...items: Array<Record<string, unknown>>) {
  mockedApi.mockResolvedValue({ ...PREVIEW, items: items.map((item) => ({ ...ITEM, ...item })) } as any)
}

const importButton = () => screen.getByRole('button', { name: /^Importar/ })
const lastPost = () => {
  const post = mockedApi.mock.calls.find(([, init]) => (init as any)?.method === 'POST')
  return post ? JSON.parse((post[1] as any).body) : null
}

beforeEach(() => {
  mockedApi.mockReset()
  mockedApi.mockResolvedValue(PREVIEW as any)
})

describe('MoodleImportPanel', () => {
  it('muestra cada actividad con su clase, su rango y cuántas notas trae', async () => {
    renderPanel()
    expect(await screen.findByText('Parcial 1')).toBeInTheDocument()
    expect(screen.getByText(/Cuestionario · 0 a 100 en Moodle · 12\s+nota\(s\)/)).toBeInTheDocument()
  })

  it('la previsualización no escribe nada', async () => {
    renderPanel()
    await screen.findByText('Parcial 1')
    expect(mockedApi.mock.calls.every(([, init]) => (init as any)?.method !== 'POST')).toBe(true)
  })

  it('al marcar una actividad propone el tipo y dice a qué columna va', async () => {
    renderPanel()
    fireEvent.click(await screen.findByLabelText('Parcial 1'))

    // «Parcial» es un escrito.
    expect(screen.getByLabelText('Tipo de evaluación de Parcial 1')).toHaveValue('t-escrito')
    expect(screen.getByText('Va a Ev (evaluaciones escritas)')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Tipo de evaluación de Parcial 1'), { target: { value: 't-oral' } })
    expect(screen.getByText('Va a Or (orales)')).toBeInTheDocument()
  })

  it('una tarea sin pista en el nombre se propone como Tarea de Moodle, en Otras', async () => {
    withItems({ name: 'Algoritmos en Scratch', itemModule: 'assign' })
    renderPanel()
    fireEvent.click(await screen.findByLabelText('Algoritmos en Scratch'))

    expect(screen.getByLabelText('Tipo de evaluación de Algoritmos en Scratch')).toHaveValue('t-tarea')
    expect(screen.getByText('Va a Otras')).toBeInTheDocument()
  })

  it('una ya importada dice cómo y dónde quedó, y al marcarla propone su tipo', async () => {
    withItems({
      existing: { assessmentId: 'a-1', activityTypeId: 't-oral', periodId: 'p-0', periodName: 'Diagnóstico de abril', locked: false },
    })
    renderPanel()

    expect(await screen.findByText('Ya importada como Oral en Diagnóstico de abril.')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Parcial 1'))
    expect(screen.getByLabelText('Tipo de evaluación de Parcial 1')).toHaveValue('t-oral')
  })

  it('una ya importada sin tipo dice que está en Otras', async () => {
    withItems({ existing: { assessmentId: 'a-1', activityTypeId: null, periodId: 'p-1', periodName: '1.er tramo', locked: false } })
    renderPanel()
    expect(await screen.findByText('Ya importada sin tipo (en Otras) en 1.er tramo.')).toBeInTheDocument()
  })

  it('una ya importada de un tramo cerrado no se puede marcar', async () => {
    withItems({ existing: { assessmentId: 'a-1', activityTypeId: null, periodId: 'p-1', periodName: '1.er tramo', locked: true } })
    renderPanel()

    expect(await screen.findByLabelText('Parcial 1')).toBeDisabled()
    expect(screen.getByText('Su tramo está cerrado: no se puede reimportar.')).toBeInTheDocument()
  })

  it('avisa qué pasa con las correcciones: una actividad sí, una columna manual no', async () => {
    withItems({}, { moodleGradeItemId: 11, name: 'Concepto', itemType: 'manual', itemModule: null, canPushToMoodle: false })
    renderPanel()
    fireEvent.click(await screen.findByLabelText('Parcial 1'))
    fireEvent.click(screen.getByLabelText('Concepto'))

    expect(screen.getByText('Si después corregís una nota en EduTrack, también cambia en Moodle.')).toBeInTheDocument()
    expect(
      screen.getByText('Es una columna cargada a mano en Moodle: si corregís una nota en EduTrack, queda sólo acá.'),
    ).toBeInTheDocument()
    expect(screen.getByText(/Columna manual ·/)).toBeInTheDocument()
  })

  it('avisa de los alumnos sin cuenta Moodle', async () => {
    mockedApi.mockResolvedValue({ ...PREVIEW, studentsWithoutMoodleAccount: 3 } as any)
    renderPanel()
    expect(await screen.findByText(/3 estudiante\(s\) del grupo no tienen cuenta Moodle/)).toBeInTheDocument()
  })

  it('no deja importar hasta tener todo, y dice qué falta', async () => {
    renderPanel()
    await screen.findByText('Parcial 1')
    expect(importButton()).toBeDisabled()
    expect(screen.getByText('Marcá al menos una actividad.')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Parcial 1'))
    expect(importButton()).toBeDisabled()
    expect(screen.getByText('Elegí el tramo para las actividades nuevas.')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Tramo'), { target: { value: 'p-1' } })
    expect(importButton()).toBeEnabled()
    expect(importButton()).toHaveTextContent('Importar 1 actividad')
  })

  it('importa mandando cada actividad con su tipo, el tramo y la escala', async () => {
    const onImported = vi.fn()
    renderPanel(onImported)
    fireEvent.click(await screen.findByLabelText('Parcial 1'))
    fireEvent.change(screen.getByLabelText('Tipo de evaluación de Parcial 1'), { target: { value: 't-oral' } })
    fireEvent.change(screen.getByLabelText('Tramo'), { target: { value: 'p-1' } })

    mockedApi.mockResolvedValueOnce({ data: [{ name: 'Parcial 1', created: 12, updated: 0, skippedUnmatched: 0 }] } as any)
    fireEvent.click(importButton())

    await waitFor(() =>
      expect(lastPost()).toEqual({
        items: [{ moodleGradeItemId: 10, activityTypeId: 't-oral' }],
        periodId: 'p-1',
        gradingScaleId: 'sc-1',
      }),
    )
    await waitFor(() => expect(onImported).toHaveBeenCalled())
  })

  it('con sólo actividades ya importadas no pide tramo', async () => {
    withItems({ existing: { assessmentId: 'a-1', activityTypeId: null, periodId: 'p-0', periodName: 'Abril', locked: false } })
    renderPanel()
    fireEvent.click(await screen.findByLabelText('Parcial 1'))

    expect(importButton()).toBeEnabled()
    mockedApi.mockResolvedValueOnce({ data: [{ name: 'Parcial 1', created: 0, updated: 0, skippedUnmatched: 0, typeChanged: true }] } as any)
    fireEvent.click(importButton())

    await waitFor(() => expect(lastPost()).toMatchObject({ periodId: null, items: [{ moodleGradeItemId: 10, activityTypeId: 't-escrito' }] }))
    expect(await screen.findByRole('status')).toHaveTextContent('1 actividad cambió de tipo.')
  })

  it('sin tramos abiertos lo dice', async () => {
    renderPanel(vi.fn(), { periods: [] })
    expect(await screen.findByText(/No hay tramos abiertos/)).toBeInTheDocument()
  })

  it('pide la previsualización en la escala del nivel y la vuelve a pedir al cambiarla', async () => {
    renderPanel(vi.fn(), { scales: [...SCALES, { id: 'sc-2', name: 'Numérica 1 a 10' }] })
    await screen.findByText('Parcial 1')
    expect(mockedApi).toHaveBeenCalledWith('/gradebook/gb-1/moodle/preview?gradingScaleId=sc-1')

    fireEvent.change(screen.getByLabelText('Escala'), { target: { value: 'sc-2' } })

    await waitFor(() => expect(mockedApi).toHaveBeenCalledWith('/gradebook/gb-1/moodle/preview?gradingScaleId=sc-2'))
  })

  it('muestra alumno por alumno qué trae Moodle, cómo queda y qué le pasa, en texto', async () => {
    withItems({
      existing: { assessmentId: 'a-1', activityTypeId: 't-escrito', periodId: 'p-1', periodName: '1.er tramo', locked: false },
      summary: { new: 1, update: 0, unchanged: 0, editedInEduTrack: 2 },
      rows: [
        { studentId: 's2', studentName: 'Acosta, Bruno', moodleRaw: 80, valueHundredths: 980, currentValueHundredths: null, status: 'NEW' },
        { studentId: 's1', studentName: 'Suárez, Ana', moodleRaw: 100, valueHundredths: 1200, currentValueHundredths: 900, status: 'EDITED_IN_EDUTRACK' },
        // Corregida en EduTrack y ya pasada a Moodle: los dos lados dicen lo mismo.
        { studentId: 's3', studentName: 'Pérez, Carla', moodleRaw: 75, valueHundredths: 900, currentValueHundredths: 900, status: 'EDITED_IN_EDUTRACK' },
      ],
    })
    renderPanel()

    expect(await screen.findByText('1 nueva(s) · 2 corregida(s) en EduTrack (no se toca)')).toBeInTheDocument()
    expect(screen.queryByText('Acosta, Bruno')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Ver notas' }))

    const ana = screen.getByText('Suárez, Ana').closest('tr')!
    expect(ana).toHaveTextContent('100 / 100')
    expect(ana).toHaveTextContent('12')
    expect(ana).toHaveTextContent('9')
    expect(ana).toHaveTextContent('Corregida en EduTrack: no se toca')
    const bruno = screen.getByText('Acosta, Bruno').closest('tr')!
    expect(bruno).toHaveTextContent('9,8')
    expect(bruno).toHaveTextContent('Nueva')
    expect(screen.getByText('Pérez, Carla').closest('tr')!).toHaveTextContent('Corregida en EduTrack · ya está igual en Moodle')
  })

  it('al terminar dice cuántas notas corregidas en EduTrack no se tocaron', async () => {
    renderPanel()
    fireEvent.click(await screen.findByLabelText('Parcial 1'))
    fireEvent.change(screen.getByLabelText('Tramo'), { target: { value: 'p-1' } })

    mockedApi.mockResolvedValueOnce({
      data: [{ name: 'Parcial 1', created: 0, updated: 2, skippedUnmatched: 0, skippedEditedInEduTrack: 1 }],
    } as any)
    fireEvent.click(importButton())

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Importado: 0 nueva(s), 2 actualizada(s). 1 corregida(s) en EduTrack no se tocaron.',
    )
  })

  it('sin Moodle configurado se oculta en vez de romper la libreta', async () => {
    mockedApi.mockRejectedValue(new Error('La integración con Moodle no está configurada.'))
    renderPanel()

    expect(await screen.findByText(/no disponible: La integración con Moodle/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Importar/ })).not.toBeInTheDocument()
  })

  it('informa el error de un período cerrado sin romper el panel', async () => {
    renderPanel()
    fireEvent.click(await screen.findByLabelText('Parcial 1'))
    fireEvent.change(screen.getByLabelText('Tramo'), { target: { value: 'p-1' } })

    mockedApi.mockRejectedValueOnce(new Error('El período está cerrado.'))
    fireEvent.click(importButton())

    expect(await screen.findByRole('alert')).toHaveTextContent('El período está cerrado.')
  })
})
