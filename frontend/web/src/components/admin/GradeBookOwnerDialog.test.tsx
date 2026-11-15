import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import GradeBookOwnerDialog from './GradeBookOwnerDialog'

const owner = { gradeBookId: 'gb-1', teacherName: 'Mariana Machado', subjectName: 'Biología', courseName: '7 EBI' }

function setup(overrides: Partial<React.ComponentProps<typeof GradeBookOwnerDialog>> = {}) {
  const props = {
    owner,
    newTeacherName: 'Jorge Marrero',
    defaultFrom: '2026-11-16',
    defaultTo: '2026-11-27',
    onReplace: vi.fn(),
    onSubstitute: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  }
  render(<GradeBookOwnerDialog {...props} />)
  return props
}

describe('GradeBookOwnerDialog', () => {
  it('dice de quién es la libreta y por defecto ofrece reemplazar', () => {
    const props = setup()
    expect(screen.getByRole('dialog', { name: 'Esta libreta ya tiene titular' })).toBeInTheDocument()
    expect(screen.getByText(/Biología · 7 EBI es de/)).toBeInTheDocument()
    expect(screen.getByText('La libreta pasa a Jorge Marrero.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reemplazar' }))
    expect(props.onReplace).toHaveBeenCalled()
    expect(props.onSubstitute).not.toHaveBeenCalled()
  })

  it('la suplencia aclara que los dos tienen la libreta y manda el período', () => {
    const props = setup()
    fireEvent.click(screen.getByRole('radio', { name: /Suplencia/ }))
    expect(screen.getByText(/Los dos tienen la libreta hasta que termine/)).toBeInTheDocument()
    expect(screen.getByLabelText('Desde')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Registrar suplencia' }))
    expect(props.onSubstitute).toHaveBeenCalledWith({ from: '2026-11-16', to: '2026-11-27' })
  })

  it('sin fecha de fin no deja registrar la suplencia', () => {
    setup({ defaultTo: '' })
    fireEvent.click(screen.getByRole('radio', { name: /Suplencia/ }))
    expect(screen.getByRole('button', { name: 'Registrar suplencia' })).toBeDisabled()
  })

  it('muestra el error y se cierra con Cancelar o Escape', () => {
    const props = setup({ error: 'El titular no tiene clases de esta libreta en esas fechas' })
    expect(screen.getByRole('alert')).toHaveTextContent('no tiene clases')
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(props.onCancel).toHaveBeenCalledTimes(2)
  })
})
