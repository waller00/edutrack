import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AssessmentsPanel from './AssessmentsPanel'
import { LibretaProvider } from '@/contexts/LibretaContext'
import { api } from '@/lib/api/client'

vi.mock('@/lib/api/client', () => ({ api: vi.fn() }))
const mockedApi = vi.mocked(api)

const SCALE = { id: 'sc-1', name: 'Numérica 1 a 10', kind: 'NUMERIC', decimals: 0, minValueHundredths: 100, maxValueHundredths: 1000 }
const assessment = (id: string, title: string) => ({
  id, title, periodId: 'p1', period: { id: 'p1', name: 'Marzo – Abril', kind: 'TRAMO' }, date: '2026-04-10',
  activityType: null, gradingScale: SCALE, gradedCount: 0, scope: 'GROUP',
})

function respond() {
  mockedApi.mockImplementation(async (path: string) => {
    const url = String(path)
    if (url.endsWith('/grades')) {
      return {
        assessment: { id: 'a-1', title: 'Escrito', date: '2026-04-10', gradingScale: SCALE },
        permissions: { canEdit: true, blockedReason: null, editableUntil: '2026-05-10T12:00:00.000Z', outsideWindow: false },
        students: [{ studentId: 's1', studentEnrollmentId: 'e1', firstName: 'Ana', lastName: 'Benítez', documentId: null }],
        grades: [],
      }
    }
    if (url.endsWith('/assessments')) return { data: [assessment('a-1', 'Escrito 1'), assessment('a-2', 'Escrito 2')] }
    if (url.endsWith('/options')) return { periods: [], scales: [SCALE], activityTypes: [], periodScale: SCALE }
    return {}
  })
}

describe('<AssessmentsPanel />', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    respond()
  })

  it('abrir otra planilla con notas sin guardar pregunta antes: si no, se perdían', async () => {
    const confirm = vi.spyOn(globalThis, 'confirm').mockReturnValue(false)
    render(
      <LibretaProvider gradeBookId="gb-1">
        <AssessmentsPanel gradeBookId="gb-1" canGrade />
      </LibretaProvider>,
    )

    fireEvent.click(await screen.findByRole('button', { name: /Escrito 1/ }))
    const cell = await screen.findByLabelText('Calificación de Benítez, Ana')
    expect(confirm).not.toHaveBeenCalled()
    fireEvent.change(cell, { target: { value: '9' } })

    fireEvent.click(screen.getByRole('button', { name: /Escrito 2/ }))
    expect(confirm).toHaveBeenCalledWith('Tenés notas sin guardar en esta planilla. ¿Salir sin guardarlas?')
    expect(screen.getByLabelText('Calificación de Benítez, Ana')).toHaveValue('9')

    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: /Escrito 1/ }))
    await waitFor(() => expect(screen.queryByLabelText('Calificación de Benítez, Ana')).not.toBeInTheDocument())
  })
})
