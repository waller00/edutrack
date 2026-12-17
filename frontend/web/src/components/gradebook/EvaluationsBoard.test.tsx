import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import EvaluationsBoard from './EvaluationsBoard'
import type { GradeBookDetail } from '@/lib/gradebook/types'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

const apiMock = vi.fn()
vi.mock('@/lib/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))

vi.mock('@/lib/api/binary', () => ({
  apiBlob: vi.fn().mockResolvedValue(null),
}))

const EMS_SCALE = {
  id: 'sc-12',
  name: 'Numérica 1 a 12',
  kind: 'NUMERIC',
  decimals: 0,
  minValueHundredths: 100,
  maxValueHundredths: 1200,
  levels: [],
}

function detail(): GradeBookDetail {
  return {
    id: 'gb-1',
    status: 'ACTIVE',
    schoolYear: { id: 'sy-1', code: 2026, label: '2026' },
    course: { id: 'c1', name: '5 EMS', code: '5EMS', level: 'EMS' },
    courseOfferingId: 'off-1',
    orientation: null,
    subject: { id: 'sub-1', name: 'Física', code: 'FIS' },
    teacher: { id: 't1', name: 'Jorge', username: 'jorge' },
    access: { level: 'OWNER', canGrade: true },
    studentCount: 1,
    students: [
      { studentId: 's1', studentEnrollmentId: 'e1', firstName: 'Ana', lastName: 'Benítez', documentId: null, hasPhoto: false },
    ],
  }
}

type Board = { assessments: unknown[]; grades: unknown[] }

function respond(board: Board = { assessments: [], grades: [] }) {
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    const url = String(path)
    if (init?.method === 'POST' && url.endsWith('/assessments')) return { data: { id: 'nueva' } }
    if (init?.method) return {}
    // Sin Moodle configurado el panel de importación se oculta.
    if (url.includes('/moodle/preview')) throw new Error('Moodle no disponible')
    if (url.includes('/grades-board')) return { ...board, periodGrades: [], periodStates: [] }
    if (url.includes('/options')) {
      return {
        periods: [{ id: 'p1', code: 'MAR_ABR', name: 'Marzo – Abril', kind: 'TRAMO' }],
        // La primera activa es la 1–10: antes la libreta la elegía también para bachillerato.
        scales: [{ ...EMS_SCALE, id: 'sc-10', name: 'Numérica 1 a 10', maxValueHundredths: 1000 }, EMS_SCALE],
        activityTypes: [{ id: 'oral', code: 'ORAL', name: 'Oral', scope: 'GLOBAL', category: 'ORAL' }],
        periodScale: EMS_SCALE,
      }
    }
    if (url.includes('/mine') || url.endsWith('/assessments')) return { data: [] }
    return {}
  })
}

function callBody(method: string, suffix: string) {
  const call = apiMock.mock.calls.find(
    ([path, init]) => String(path).endsWith(suffix) && (init as RequestInit | undefined)?.method === method,
  )
  return call ? JSON.parse(String((call[1] as RequestInit).body)) : null
}

describe('<EvaluationsBoard /> navegación entre estudiantes', () => {
  it('recorre las cartas, respeta los extremos y conserva el período seleccionado', async () => {
    respond()
    const user = userEvent.setup()
    const book = detail()
    book.students.push({ studentId: 's2', studentEnrollmentId: 'e2', firstName: 'Luis', lastName: 'Pérez', documentId: null })
    book.studentCount = book.students.length
    render(<EvaluationsBoard gradeBookId="gb-1" detail={book} />)

    const nav = await screen.findByRole('navigation', { name: 'Navegar entre estudiantes' })
    const previous = within(nav).getByRole('button', { name: 'Alumno anterior' })
    const next = within(nav).getByRole('button', { name: 'Alumno siguiente' })
    const period = screen.getByRole('combobox', { name: 'Filtrar por período' })
    await user.selectOptions(period, 'p1')

    await user.click(next)
    expect(nav).toHaveTextContent('Estudiante 1 de 2')
    expect(previous).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Agregar calificación a Benítez, Ana' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Agregar calificación a Pérez, Luis' })).not.toBeInTheDocument()

    await user.click(next)
    expect(nav).toHaveTextContent('Estudiante 2 de 2')
    expect(next).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Agregar calificación a Pérez, Luis' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Agregar calificación a Benítez, Ana' })).not.toBeInTheDocument()
    expect(period).toHaveValue('p1')

    await user.click(previous)
    expect(nav).toHaveTextContent('Estudiante 1 de 2')
    expect(previous).toBeDisabled()
    expect(next).toBeEnabled()
    expect(period).toHaveValue('p1')

    await user.click(screen.getByRole('combobox', { name: 'Alumno' }))
    await user.click(screen.getByRole('option', { name: 'Todos los alumnos' }))
    expect(nav).toHaveTextContent('2 estudiantes')
    expect(screen.getByRole('button', { name: 'Agregar calificación a Benítez, Ana' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Agregar calificación a Pérez, Luis' })).toBeInTheDocument()
  })

  it('deshabilita ambas direcciones cuando no hay estudiantes', async () => {
    respond()
    const book = { ...detail(), students: [], studentCount: 0 }
    render(<EvaluationsBoard gradeBookId="gb-1" detail={book} />)

    const nav = await screen.findByRole('navigation', { name: 'Navegar entre estudiantes' })
    expect(within(nav).getByRole('button', { name: 'Alumno anterior' })).toBeDisabled()
    expect(within(nav).getByRole('button', { name: 'Alumno siguiente' })).toBeDisabled()
    expect(screen.getByText('No hay estudiantes para mostrar.')).toBeInTheDocument()
  })
})

describe('<EvaluationsBoard />', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('la carta crea una nota suelta con la escala del nivel: en bachillerato hay 11 y 12', async () => {
    respond()
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)

    await user.click(await screen.findByRole('button', { name: 'Agregar calificación a Benítez, Ana' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Calificación' }), '12')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(callBody('PUT', '/assessments/nueva/grades')).not.toBeNull())
    expect(callBody('POST', '/assessments')).toMatchObject({ scope: 'INDIVIDUAL', gradingScaleId: 'sc-12' })
    expect(callBody('PUT', '/assessments/nueva/grades').entries[0]).toMatchObject({
      valueHundredths: 1200,
      isAbsent: false,
    })
  })

  it('filtra los bloques por período y permite volver a verlos todos', async () => {
    respond()
    const original = apiMock.getMockImplementation()!
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const response = await original(path, init)
      if (path.endsWith('/options')) return {
        ...response,
        periods: [...response.periods, { id: 'p2', code: 'JULIO', name: 'Julio', kind: 'TRAMO' }],
      }
      return response
    })
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)
    const filter = await screen.findByRole('combobox', { name: 'Filtrar por período' })
    expect(screen.getByTitle('C: conducta en Marzo – Abril')).toBeInTheDocument()
    expect(screen.getByTitle('C: conducta en Julio')).toBeInTheDocument()
    await user.selectOptions(filter, 'p2')
    expect(screen.queryByTitle('C: conducta en Marzo – Abril')).not.toBeInTheDocument()
    expect(screen.getByTitle('C: conducta en Julio')).toBeInTheDocument()
    await user.selectOptions(filter, '')
    expect(screen.getByTitle('C: conducta en Marzo – Abril')).toBeInTheDocument()
  })

  it('el detalle del alumno también sigue el filtro de período', async () => {
    // Listaba (y dejaba editar y borrar) las notas del otro semestre aunque se mirara uno solo.
    const assessment = (id: string, periodId: string, title: string, date: string) => ({
      id, periodId, period: null, date, title, scope: 'GROUP', activityType: null, gradingScale: EMS_SCALE,
    })
    const grade = (assessmentId: string) => ({
      assessmentId, studentId: 's1', valueHundredths: 800, isAbsent: false, comment: null,
      gradedAt: '2026-04-10T15:00:00.000Z', gradedByName: 'Jorge',
    })
    respond({
      assessments: [assessment('a1', 'p1', 'Escrito de abril', '2026-04-10'), assessment('a2', 'p2', 'Escrito de julio', '2026-07-10')],
      grades: [grade('a1'), grade('a2')],
    })
    const original = apiMock.getMockImplementation()!
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const response = await original(path, init)
      if (path.endsWith('/options')) return {
        ...response,
        periods: [...response.periods, { id: 'p2', code: 'JULIO', name: 'Julio', kind: 'TRAMO' }],
      }
      return response
    })
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)

    const filter = await screen.findByRole('combobox', { name: 'Filtrar por período' })
    await user.click(await screen.findByRole('button', { name: /Mostrar detalle/ }))
    // Una fila del detalle (con su "Editar calificación") por cada nota del alumno.
    expect(screen.getAllByRole('button', { name: 'Editar calificación' })).toHaveLength(2)

    await user.selectOptions(filter, 'p2')
    expect(screen.getAllByRole('button', { name: 'Editar calificación' })).toHaveLength(1)

    await user.selectOptions(filter, '')
    expect(screen.getAllByRole('button', { name: 'Editar calificación' })).toHaveLength(2)
  })

  it('el "+" abre una ventana emergente, con el foco adentro, que Escape cierra', async () => {
    respond()
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)

    await user.click(await screen.findByRole('button', { name: 'Agregar calificación a Benítez, Ana' }))
    const dialog = screen.getByRole('dialog', { name: 'Nueva calificación' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(within(dialog).getByText('Benítez, Ana')).toBeInTheDocument()
    expect(dialog.contains(document.activeElement)).toBe(true)

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Nueva calificación' })).not.toBeInTheDocument()
  })

  it('"No rindió" se guarda como tal, sin nota', async () => {
    respond()
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)

    await user.click(await screen.findByRole('button', { name: 'Agregar calificación a Benítez, Ana' }))
    await user.click(screen.getByRole('checkbox', { name: 'No rindió' }))
    expect(screen.getByRole('combobox', { name: 'Calificación' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(callBody('PUT', '/assessments/nueva/grades')).not.toBeNull())
    expect(callBody('PUT', '/assessments/nueva/grades').entries[0]).toMatchObject({
      valueHundredths: null,
      isAbsent: true,
    })
  })

  it('editar la nota de una evaluación del grupo no le cambia título ni fecha a todos', async () => {
    respond({
      assessments: [
        {
          id: 'escrito',
          periodId: 'p1',
          period: null,
          date: '2026-04-10',
          title: 'Escrito 1',
          scope: 'GROUP',
          activityType: null,
          gradingScale: EMS_SCALE,
        },
      ],
      grades: [
        {
          assessmentId: 'escrito',
          studentId: 's1',
          valueHundredths: 800,
          isAbsent: false,
          comment: null,
          gradedAt: '2026-04-10T15:00:00.000Z',
          gradedByName: 'Jorge',
        },
      ],
    })
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)

    await user.click(await screen.findByRole('button', { name: /Mostrar detalle/ }))
    await user.click(screen.getByRole('button', { name: 'Editar calificación' }))
    const form = screen.getByText(/Editar calificación — Benítez, Ana/).closest('form')!
    expect(within(form).queryByLabelText('Fecha')).not.toBeInTheDocument()
    await user.selectOptions(within(form).getByRole('combobox', { name: 'Calificación' }), '11')
    await user.click(within(form).getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() => expect(callBody('PUT', '/assessments/escrito/grades')).not.toBeNull())
    expect(callBody('PATCH', '/assessments/escrito')).toBeNull()
    expect(callBody('PUT', '/assessments/escrito/grades').entries[0]).toMatchObject({ valueHundredths: 1100, comment: '' })
  })
})

describe('<EvaluationsBoard /> con suplencia', () => {
  const PERIOD = { id: 'p1', code: 'MAR_ABR', name: 'Marzo – Abril', kind: 'TRAMO' }
  const substituteAssessment = {
    id: 'a-sup',
    periodId: 'p1',
    period: PERIOD,
    date: '2026-04-10',
    title: 'Escrito de la suplencia',
    scope: 'GROUP',
    activityType: { id: 'oral', code: 'ORAL', name: 'Oral', category: 'ORAL' },
    gradingScale: EMS_SCALE,
    author: { id: 'sup-1', name: 'Bruno Suplente', isSubstitute: true },
  }
  const board = {
    assessments: [substituteAssessment],
    grades: [
      { assessmentId: 'a-sup', studentId: 's1', valueHundredths: 900, isAbsent: false, comment: null, gradedAt: '2026-04-10T12:00:00.000Z', gradedByName: 'Bruno Suplente' },
    ],
  }

  beforeEach(() => {
    apiMock.mockReset()
  })

  it('el suplente ve sólo sus notas: sin conducta, rendimiento, impresión ni Moodle', async () => {
    respond(board)
    const substitute = { ...detail(), access: { level: 'SUBSTITUTE' as const, canGrade: true, ownWorkOnly: true } }
    render(<EvaluationsBoard gradeBookId="gb-1" detail={substitute} />)

    expect(await screen.findByRole('heading', { name: 'Tus notas de suplencia' })).toBeInTheDocument()
    expect(await screen.findByLabelText(/^9\. /)).toBeInTheDocument()
    expect(screen.queryByLabelText('R: rendimiento de Marzo – Abril')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Imprimir evaluaciones del alumno' })).not.toBeInTheDocument()
    expect(screen.queryByText('Importar desde Moodle')).not.toBeInTheDocument()
    // Las inasistencias en la asignatura son del titular: ni se piden.
    expect(apiMock.mock.calls.some(([path]) => String(path).includes('/subject-attendance'))).toBe(false)
  })

  it('la carta dice las inasistencias del alumno en la asignatura: arriba las del año y en cada período las suyas', async () => {
    respond()
    const original = apiMock.getMockImplementation()!
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (String(path).endsWith('/subject-attendance')) {
        return {
          students: [
            {
              studentId: 's1',
              total: { absent: 3, justified: 1, late: 2, classes: 30 },
              periods: { p1: { absent: 1, justified: 0, late: 0, classes: 12 } },
            },
          ],
        }
      }
      return original(path, init)
    })
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)

    const total = await screen.findByText('Inasistencias del año en Física:')
    expect(total.parentElement).toHaveTextContent(
      'Inasistencias del año en Física: 3 sin justificar · 1 justificada · 2 llegadas tarde',
    )
    expect(screen.getByText('Inasistencias:').parentElement).toHaveTextContent('Inasistencias: 1 sin justificar')
  })

  it('si no llegan las inasistencias, la carta se muestra igual', async () => {
    respond()
    const original = apiMock.getMockImplementation()!
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (String(path).endsWith('/subject-attendance')) throw new Error('falló')
      return original(path, init)
    })
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)

    expect(await screen.findByRole('button', { name: 'Agregar calificación a Benítez, Ana' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText(/^Inasistencias/)).not.toBeInTheDocument()
  })

  it('el titular ve marcadas las notas que cargó el suplente', async () => {
    respond(board)
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)

    // La nota en la carta lo dice al enfocarla.
    expect(await screen.findByLabelText(/Suplente: Bruno Suplente/)).toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: 'Mostrar detalle' })[0])
    expect(screen.getByText('Suplente: Bruno Suplente')).toBeInTheDocument()
  })
})

describe('<EvaluationsBoard /> calificar a todo el grupo', () => {
  function twoStudents(): GradeBookDetail {
    const base = detail()
    return {
      ...base,
      studentCount: 2,
      students: [
        ...base.students,
        { studentId: 's2', studentEnrollmentId: 'e2', firstName: 'Bruno', lastName: 'Cabrera', documentId: null, hasPhoto: false },
      ],
    }
  }

  beforeEach(() => {
    apiMock.mockReset()
  })

  it('crea una actividad del grupo y guarda la nota de cada uno de una vez', async () => {
    respond()
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={twoStudents()} />)

    await user.click(await screen.findByRole('button', { name: 'Calificar a todo el grupo' }))
    const dialog = screen.getByRole('dialog', { name: 'Calificar a todo el grupo' })
    expect(within(dialog).getByText('0 de 2 con nota o "no rindió"')).toBeInTheDocument()

    await user.selectOptions(within(dialog).getByLabelText('Nota de Benítez, Ana'), '9')
    await user.click(within(dialog).getAllByLabelText('No rindió')[1])
    expect(within(dialog).getByText('2 de 2 con nota o "no rindió"')).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Título'), 'Escrito 1')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Calificar a todo el grupo' })).not.toBeInTheDocument())
    expect(callBody('POST', '/assessments')).toMatchObject({ title: 'Escrito 1', scope: 'GROUP', periodId: 'p1', gradingScaleId: 'sc-12' })
    expect(callBody('PUT', '/assessments/nueva/grades')).toEqual({
      entries: [
        { studentId: 's1', valueHundredths: 900, isAbsent: false },
        { studentId: 's2', valueHundredths: null, isAbsent: true },
      ],
    })
  })

  it('los que quedan sin nota no se mandan: quedan pendientes', async () => {
    respond()
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={twoStudents()} />)

    await user.click(await screen.findByRole('button', { name: 'Calificar a todo el grupo' }))
    const dialog = screen.getByRole('dialog', { name: 'Calificar a todo el grupo' })
    await user.selectOptions(within(dialog).getByLabelText('Nota de Cabrera, Bruno'), '7')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(callBody('PUT', '/assessments/nueva/grades')).not.toBeNull())
    expect(callBody('PUT', '/assessments/nueva/grades').entries).toEqual([
      { studentId: 's2', valueHundredths: 700, isAbsent: false },
    ])
  })

  describe('en una APE', () => {
    const APE = {
      reference: { periodId: 'p4', name: '4.ª Entrega' },
      students: [{ studentId: 's2', valueHundredths: 400 }],
      withoutGrade: 0,
    }

    /** El mismo liceo, con un período de APE al que va sólo Cabrera. */
    function respondWithApe() {
      respond()
      const plain = apiMock.getMockImplementation()!
      apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
        const body = await plain(path, init)
        if (init?.method) return body
        if (String(path).includes('/grades-board')) return { ...body, apeGroups: { ape: APE } }
        if (String(path).includes('/options')) {
          return { ...body, periods: [...body.periods, { id: 'ape', code: 'APE_DICIEMBRE', name: 'APE de diciembre', kind: 'TRAMO' }] }
        }
        return body
      })
    }

    it('calificar al grupo abre con los que van, y sólo ellos llevan nota', async () => {
      respondWithApe()
      const user = userEvent.setup()
      render(<EvaluationsBoard gradeBookId="gb-1" detail={twoStudents()} />)

      await user.click(await screen.findByRole('button', { name: 'Calificar a todo el grupo' }))
      const dialog = screen.getByRole('dialog', { name: 'Calificar a todo el grupo' })
      await user.selectOptions(within(dialog).getByLabelText(/^Período/), 'ape')

      expect(within(dialog).getByText('1 de 2 va a APE en esta materia.')).toBeInTheDocument()
      expect(within(dialog).getByText(/Una actividad para los que van a APE/)).toBeInTheDocument()
      expect(within(dialog).queryByLabelText('Nota de Benítez, Ana')).not.toBeInTheDocument()
      await user.selectOptions(within(dialog).getByLabelText('Nota de Cabrera, Bruno'), '6')
      expect(within(dialog).getByText('1 de 1 con nota o "no rindió"')).toBeInTheDocument()
      await user.click(within(dialog).getByRole('button', { name: 'Guardar' }))

      await waitFor(() => expect(callBody('PUT', '/assessments/nueva/grades')).not.toBeNull())
      expect(callBody('POST', '/assessments')).toMatchObject({ periodId: 'ape' })
      expect(callBody('PUT', '/assessments/nueva/grades').entries).toEqual([
        { studentId: 's2', valueHundredths: 600, isAbsent: false },
      ])
    })

    it('«Todos» trae al resto del grupo, y otro período no filtra', async () => {
      respondWithApe()
      const user = userEvent.setup()
      render(<EvaluationsBoard gradeBookId="gb-1" detail={twoStudents()} />)

      await user.click(await screen.findByRole('button', { name: 'Calificar a todo el grupo' }))
      const dialog = screen.getByRole('dialog', { name: 'Calificar a todo el grupo' })
      await user.selectOptions(within(dialog).getByLabelText(/^Período/), 'ape')
      await user.click(within(dialog).getByRole('button', { name: 'Todos (2)' }))
      expect(within(dialog).getByLabelText('Nota de Benítez, Ana')).toBeInTheDocument()

      await user.click(within(dialog).getByRole('button', { name: 'Sólo APE (1)' }))
      await user.selectOptions(within(dialog).getByLabelText(/^Período/), 'p1')
      expect(within(dialog).getByLabelText('Nota de Benítez, Ana')).toBeInTheDocument()
    })

    it('con el período de la APE elegido, las cartas son las de los que van', async () => {
      respondWithApe()
      const user = userEvent.setup()
      render(<EvaluationsBoard gradeBookId="gb-1" detail={twoStudents()} />)

      await user.selectOptions(await screen.findByRole('combobox', { name: 'Filtrar por período' }), 'ape')
      expect(screen.getByText('1 de 2 estudiantes')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Agregar calificación a Cabrera, Bruno' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Agregar calificación a Benítez, Ana' })).not.toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Todos (2)' }))
      expect(screen.getByRole('button', { name: 'Agregar calificación a Benítez, Ana' })).toBeInTheDocument()
    })
  })
})

describe('<EvaluationsBoard /> no ofrece lo que después falla', () => {
  beforeEach(() => {
    apiMock.mockReset()
  })

  it('una nota de un período cerrado no se edita ni se borra: dice por qué', async () => {
    respond({
      assessments: [
        {
          id: 'escrito',
          periodId: 'p1',
          period: null,
          date: '2026-04-10',
          title: 'Escrito 1',
          scope: 'GROUP',
          activityType: null,
          gradingScale: EMS_SCALE,
          canEdit: false,
          blockedReason: 'PERIOD_CLOSED',
          editableUntil: '2026-05-10T12:00:00.000Z',
        },
      ],
      grades: [
        { assessmentId: 'escrito', studentId: 's1', valueHundredths: 800, isAbsent: false, comment: null, gradedAt: '2026-04-10T15:00:00.000Z', gradedByName: 'Jorge' },
      ],
    })
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)

    await user.click(await screen.findByRole('button', { name: /Mostrar detalle/ }))
    expect(screen.getByText('Período cerrado')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Editar calificación' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Borrar calificación' })).not.toBeInTheDocument()
  })

  it('sin tramos abiertos, la nota nueva no se puede guardar y lo dice', async () => {
    const base = respond
    base()
    const plain = apiMock.getMockImplementation()!
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (String(path).includes('/grades-board')) {
        return { assessments: [], grades: [], periodGrades: [], periodStates: [{ periodId: 'p1', status: 'CLOSED', canEdit: false }] }
      }
      return plain(path, init)
    })
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)

    await user.click(await screen.findByRole('button', { name: 'Agregar calificación a Benítez, Ana' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/No hay tramos abiertos/)).toBeInTheDocument()
  })

  it('una nota suelta no se puede pasar a un tramo cerrado: no se ofrece', async () => {
    respond()
    const plain = apiMock.getMockImplementation()!
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (String(path).includes('/grades-board')) {
        return {
          assessments: [
            {
              id: 'oral-1', periodId: 'p1', period: null, date: '2026-04-10', title: 'Oral', scope: 'INDIVIDUAL',
              activityType: { id: 'oral', name: 'Oral', category: 'ORAL' }, gradingScale: EMS_SCALE, canEdit: true,
            },
          ],
          grades: [
            { assessmentId: 'oral-1', studentId: 's1', valueHundredths: 800, isAbsent: false, comment: null, gradedAt: '2026-04-10T15:00:00.000Z', gradedByName: 'Jorge' },
          ],
          periodGrades: [],
          periodStates: [
            { periodId: 'p1', status: 'OPEN', canEdit: true },
            { periodId: 'p2', status: 'CLOSED', canEdit: false },
            { periodId: 'p3', status: 'OPEN', canEdit: true },
          ],
          editWindowDays: 30,
        }
      }
      const body = await plain(path, init)
      return String(path).includes('/options')
        ? {
            ...body,
            periods: [
              ...body.periods,
              { id: 'p2', code: 'MAY_JUN', name: 'Mayo – Junio', kind: 'TRAMO' },
              { id: 'p3', code: 'JUL_AGO', name: 'Julio – Agosto', kind: 'TRAMO' },
            ],
          }
        : body
    })
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)

    await user.click(await screen.findByRole('button', { name: /Mostrar detalle/ }))
    await user.click(screen.getByRole('button', { name: 'Editar calificación' }))

    // El otro «Período» de la pantalla es el filtro, que tiene su propio nombre.
    const period = screen.getAllByLabelText('Período').find((select) => !select.hasAttribute('aria-label'))!
    expect(within(period).getAllByRole('option').map((option) => option.textContent)).toEqual(['Marzo – Abril', 'Julio – Agosto'])
    // La fecha vieja que ya tiene no le impide guardar.
    expect(screen.getByLabelText('Fecha')).toHaveAttribute('min', '2026-04-10')
  })
})


describe('<EvaluationsBoard /> notas que vinieron de Moodle', () => {
  const imported = {
    id: 'scratch',
    periodId: 'p1',
    period: null,
    date: '2026-04-10',
    title: 'Algoritmos en Scratch',
    scope: 'GROUP',
    source: 'MOODLE_IMPORT',
    activityType: null,
    gradingScale: EMS_SCALE,
  }
  const gradeOf = (moodlePush: unknown) => ({
    assessmentId: 'scratch',
    studentId: 's1',
    valueHundredths: 900,
    isAbsent: false,
    comment: null,
    gradedAt: '2026-04-10T15:00:00.000Z',
    gradedByName: 'Jorge',
    moodlePush,
  })

  it('el detalle marca la evaluación de Moodle y dice si la corrección ya está allá', async () => {
    respond({ assessments: [imported], grades: [gradeOf({ status: 'SKIPPED', message: 'En Moodle esa nota está bloqueada.' })] })
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)

    await user.click(await screen.findByRole('button', { name: /Mostrar detalle/ }))
    expect(screen.getByText('De Moodle')).toBeInTheDocument()
    expect(screen.getByText('Sólo en EduTrack')).toBeInTheDocument()
    expect(screen.getByText('En Moodle esa nota está bloqueada.')).toBeInTheDocument()
  })

  it('una pasada a Moodle lo dice sin motivo', async () => {
    respond({ assessments: [imported], grades: [gradeOf({ status: 'SYNCED', message: null })] })
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)

    await user.click(await screen.findByRole('button', { name: /Mostrar detalle/ }))
    expect(screen.getByText('También en Moodle')).toBeInTheDocument()
  })

  it('al editarla avisa que el cambio también va a Moodle', async () => {
    respond({ assessments: [imported], grades: [gradeOf(null)] })
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)

    await user.click(await screen.findByRole('button', { name: /Mostrar detalle/ }))
    await user.click(screen.getByRole('button', { name: 'Editar calificación' }))
    expect(screen.getByText(/Viene de Moodle\. Si cambiás la nota, también cambia en Moodle/)).toBeInTheDocument()
  })

  it('al borrarla avisa que en Moodle queda la que tenía', async () => {
    respond({ assessments: [imported], grades: [gradeOf(null)] })
    const confirm = vi.spyOn(globalThis, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)

    await user.click(await screen.findByRole('button', { name: /Mostrar detalle/ }))
    await user.click(screen.getByRole('button', { name: 'Borrar calificación' }))
    expect(confirm).toHaveBeenCalledWith('¿Borrar esta calificación? En Moodle queda la nota que tenía.')
    confirm.mockRestore()
  })

  it('una evaluación cargada en EduTrack no se marca de Moodle', async () => {
    respond({ assessments: [{ ...imported, source: 'MANUAL' }], grades: [gradeOf(null)] })
    const user = userEvent.setup()
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)

    await user.click(await screen.findByRole('button', { name: /Mostrar detalle/ }))
    expect(screen.queryByText('De Moodle')).not.toBeInTheDocument()
  })

  it('mientras una corrección se está pasando, vuelve a mirar el tablero sin el «cargando»', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    respond({ assessments: [imported], grades: [gradeOf({ status: 'PENDING', message: null })] })
    render(<EvaluationsBoard gradeBookId="gb-1" detail={detail()} />)
    await screen.findByRole('button', { name: /Mostrar detalle/ })
    const boards = () => apiMock.mock.calls.filter(([path]) => String(path).includes('/grades-board')).length
    expect(boards()).toBe(1)

    await vi.advanceTimersByTimeAsync(4100)

    await waitFor(() => expect(boards()).toBe(2))
    vi.useRealTimers()
  })
})
