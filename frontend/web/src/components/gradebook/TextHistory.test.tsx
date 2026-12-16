import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import TextHistory from './TextHistory'

const apiMock = vi.fn()
vi.mock('@/lib/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))

describe('<TextHistory />', () => {
  it('se carga al abrirlo y muestra quién cambió el texto, con el anterior y el nuevo', async () => {
    apiMock.mockResolvedValue({
      data: [
        {
          id: 'tr-1',
          field: 'GROUP_REPORT',
          previousText: 'Buen grupo.',
          newText: 'Grupo con altibajos.',
          origin: 'ADMIN_CORRECTION',
          changedByName: 'Laura Directora',
          changedAt: '2026-05-21T15:00:00.000Z',
        },
      ],
    })
    render(<TextHistory gradeBookId="gb-1" section="group-report" periodId="p-1" />)
    expect(apiMock).not.toHaveBeenCalled()

    await userEvent.click(screen.getByText('Historial de cambios'))

    expect(apiMock).toHaveBeenCalledWith('/gradebook/gb-1/text-history?section=group-report&periodId=p-1')
    expect(await screen.findByText('Informe del grupo')).toBeInTheDocument()
    expect(screen.getByText(/Laura Directora \(corrección de administración\)/)).toBeInTheDocument()
    expect(screen.getByText('Buen grupo.')).toBeInTheDocument()
    expect(screen.getByText('Grupo con altibajos.')).toBeInTheDocument()
  })

  it('sin cambios lo dice, y un texto vacío se lee «(vacío)»', async () => {
    apiMock.mockResolvedValueOnce({ data: [] })
    const { unmount } = render(<TextHistory gradeBookId="gb-1" section="planning" />)
    await userEvent.click(screen.getByText('Historial de cambios'))
    expect(apiMock).toHaveBeenLastCalledWith('/gradebook/gb-1/text-history?section=planning')
    expect(await screen.findByText('Sin cambios registrados.')).toBeInTheDocument()
    unmount()

    apiMock.mockResolvedValueOnce({
      data: [
        {
          id: 'tr-2',
          field: 'PLANNING_FORMATIVE',
          previousText: null,
          newText: 'Unidad 1',
          origin: 'TEACHER',
          changedByName: null,
          changedAt: '2026-03-02T15:00:00.000Z',
        },
      ],
    })
    render(<TextHistory gradeBookId="gb-1" section="planning" />)
    await userEvent.click(screen.getByText('Historial de cambios'))
    expect(await screen.findByText('Planificación formativa')).toBeInTheDocument()
    expect(screen.getByText('(vacío)')).toBeInTheDocument()
    expect(screen.getByText(/Sin autor/)).toBeInTheDocument()
  })

  it('si falla, lo dice', async () => {
    apiMock.mockRejectedValueOnce(new Error('No se pudo cargar el historial'))
    render(<TextHistory gradeBookId="gb-1" section="planning" />)
    await userEvent.click(screen.getByText('Historial de cambios'))
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo cargar el historial')
  })
})
