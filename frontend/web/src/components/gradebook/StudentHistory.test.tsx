import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import StudentHistory, { gradeChangeText, periodChangeText } from './StudentHistory'

const apiMock = vi.fn()
vi.mock('@/lib/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))

const CHANGE = {
  id: 'p-1',
  periodName: '1.ª Entrega',
  previousValueHundredths: null,
  newValueHundredths: null,
  previousMeetingValueHundredths: 900,
  newMeetingValueHundredths: 1100,
  previousConductValueHundredths: null,
  newConductValueHundredths: null,
  judgementChanged: true,
  previousJudgement: 'Avanza.',
  origin: 'TEACHER',
  changedByName: 'Ana G',
  changedAt: '2026-05-02T15:00:00.000Z',
}

const GRADE = {
  id: 'g-0',
  assessmentTitle: 'Escrito 1',
  assessmentDate: '2026-04-10',
  previousValueHundredths: null,
  newValueHundredths: 700,
  previousIsAbsent: null,
  newIsAbsent: false,
  initialEntry: true,
  deleted: false,
  commentChanged: false,
  previousComment: null,
  newComment: null,
  origin: 'TEACHER',
  changedByName: 'Ana G',
  changedAt: '2026-04-10T15:00:00.000Z',
}

describe('<StudentHistory />', () => {
  it('se carga al abrirlo y muestra correcciones y notas borradas', async () => {
    apiMock.mockResolvedValue({
      periods: [CHANGE],
      grades: [
        {
          id: 'g-1',
          assessmentTitle: 'Escrito 1',
          assessmentDate: '2026-04-10',
          previousValueHundredths: 700,
          newValueHundredths: null,
          previousIsAbsent: false,
          newIsAbsent: false,
          deleted: true,
          origin: 'ADMIN_CORRECTION',
          changedByName: 'Dirección',
          changedAt: '2026-04-12T15:00:00.000Z',
        },
      ],
    })
    render(<StudentHistory gradeBookId="gb-1" studentId="s1" />)
    expect(apiMock).not.toHaveBeenCalled()

    await userEvent.click(screen.getByText('Historial de cambios'))

    expect(apiMock).toHaveBeenCalledWith('/gradebook/gb-1/history?studentId=s1')
    expect(await screen.findByText(/R 9 → 11 · informe cambiado/)).toBeInTheDocument()
    expect(screen.getByText(/nota 7 borrada/)).toBeInTheDocument()
    expect(screen.getByText(/corrección de administración/)).toBeInTheDocument()
  })

  it('muestra quién cargó cada nota y los cambios de la evaluación', async () => {
    apiMock.mockResolvedValue({
      periods: [],
      grades: [GRADE],
      assessments: [
        {
          id: 'ar-1',
          assessmentTitle: 'Escrito 1',
          assessmentDate: '2026-04-10',
          changes: { periodId: { from: 'p-1', to: 'p-2', fromLabel: '1.er tramo', toLabel: '2.º tramo' } },
          origin: 'TEACHER',
          changedByName: 'Ana G',
          changedAt: '2026-04-11T15:00:00.000Z',
        },
      ],
    })
    render(<StudentHistory gradeBookId="gb-1" studentId="s1" />)
    await userEvent.click(screen.getByText('Historial de cambios'))

    expect(await screen.findByText(/cargada: 7/)).toBeInTheDocument()
    expect(screen.getByText(/evaluación cambiada — tramo: 1.er tramo → 2.º tramo/)).toBeInTheDocument()
  })

  it('sin nada registrado lo dice', async () => {
    apiMock.mockResolvedValue({ periods: [], grades: [], assessments: [] })
    render(<StudentHistory gradeBookId="gb-1" studentId="s1" />)
    await userEvent.click(screen.getByText('Historial de cambios'))
    expect(await screen.findByText(/Sin cambios registrados/)).toBeInTheDocument()
  })
})

describe('gradeChangeText', () => {
  it('la primera carga dice la nota y el comentario', () => {
    expect(gradeChangeText({ ...GRADE, commentChanged: true, newComment: 'Buen trabajo' })).toBe('cargada: 7 · comentario «Buen trabajo»')
  })

  it('un cambio sólo de comentario dice el anterior y el nuevo', () => {
    expect(
      gradeChangeText({
        ...GRADE,
        initialEntry: false,
        previousValueHundredths: 700,
        previousIsAbsent: false,
        commentChanged: true,
        previousComment: 'Entregó tarde',
        newComment: null,
      }),
    ).toBe('comentario: «Entregó tarde» → sin comentario')
  })

  it('un cambio de nota sigue leyéndose «antes → después»', () => {
    expect(gradeChangeText({ ...GRADE, initialEntry: false, previousValueHundredths: 500, previousIsAbsent: false })).toBe('5 → 7')
  })
})

describe('periodChangeText', () => {
  it('lo que se carga por primera vez se lee «cargada»', () => {
    expect(
      periodChangeText({
        ...CHANGE,
        previousMeetingValueHundredths: null,
        newMeetingValueHundredths: 1000,
        newConductValueHundredths: 300,
        previousJudgement: null,
      }),
    ).toBe('R cargada: 10 · conducta cargada · informe cargado')
  })

  it('sólo lo que cambió, y borrar se lee "sin nota"', () => {
    expect(periodChangeText({ ...CHANGE, previousValueHundredths: 800, newValueHundredths: null, previousMeetingValueHundredths: null, newMeetingValueHundredths: null, judgementChanged: false })).toBe(
      'C 8 → sin nota',
    )
  })
})
