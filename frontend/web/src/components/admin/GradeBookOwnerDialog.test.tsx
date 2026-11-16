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
    expect(screen.getByText(/No se crea esta clase: Jorge Marrero cubre las de Mariana Machado en esas fechas/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Período de la suplencia/ })).toHaveTextContent('16/11/2026 – 27/11/2026')
    fireEvent.click(screen.getByRole('button', { name: 'Registrar suplencia' }))
    expect(props.onSubstitute).toHaveBeenCalledWith({ from: '2026-11-16', to: '2026-11-27' })
  })

  it('el período se elige en el calendario de rango, del día al día', () => {
    const props = setup()
    fireEvent.click(screen.getByRole('radio', { name: /Suplencia/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Período de la suplencia/ }))
    fireEvent.change(screen.getByLabelText('Fecha inicio'), { target: { value: '18/11/2026' } })
    fireEvent.change(screen.getByLabelText('Fecha fin'), { target: { value: '04/12/2026' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Registrar suplencia' }))
    expect(props.onSubstitute).toHaveBeenCalledWith({ from: '2026-11-18', to: '2026-12-04' })
  })

  it('el Escape que cierra el calendario no cierra el cartel', () => {
    const props = setup()
    fireEvent.click(screen.getByRole('radio', { name: /Suplencia/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Período de la suplencia/ }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Elegir período' })).toBeNull()
    expect(props.onCancel).not.toHaveBeenCalled()
  })

  it('queda encima del formulario de la actividad', () => {
    setup()
    const backdrop = screen.getByRole('dialog', { name: 'Esta libreta ya tiene titular' }).parentElement!
    expect(backdrop).toHaveAttribute('role', 'presentation')
    expect(backdrop.style.zIndex).toBe('2147483647')
  })

  it('sin fecha de fin (una clase hasta el cierre del ciclo) pide elegirla y ofrece atajos', () => {
    const props = setup({ defaultTo: '', schoolYearEnd: '2026-12-15' })
    fireEvent.click(screen.getByRole('radio', { name: /Suplencia/ }))
    expect(screen.getByText('Elegí hasta cuándo cubre. Si se queda todo el año, es Reemplazar.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Registrar suplencia' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: /^Período de la suplencia/ }))
    expect(screen.getByRole('button', { name: 'Hasta fin del ciclo' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Una semana' }))
    fireEvent.click(screen.getByRole('button', { name: 'Registrar suplencia' }))
    expect(props.onSubstitute).toHaveBeenCalledWith({ from: '2026-11-16', to: '2026-11-22' })
  })

  it('muestra el error y se cierra con Cancelar o Escape', () => {
    const props = setup({ error: 'El titular no tiene clases de esta libreta en esas fechas' })
    expect(screen.getByRole('alert')).toHaveTextContent('no tiene clases')
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(props.onCancel).toHaveBeenCalledTimes(2)
  })
})
