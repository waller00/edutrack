import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DateRangePicker from './DateRangePicker'

afterEach(() => vi.useRealTimers())

describe('DateRangePicker', () => {
  it('applies a calendar range across months together, without emitting draft dates', () => {
    const onChange = vi.fn()
    render(<DateRangePicker startDate="2026-10-01" endDate="2026-10-09" onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: /Período/ }))
    fireEvent.click(screen.getByRole('button', { name: '30 de octubre de 2026' }))
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Mes siguiente' }))
    fireEvent.click(screen.getByRole('button', { name: '2 de noviembre de 2026' }))
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ startDate: '2026-10-30', endDate: '2026-11-02' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('validates manually entered ranges and discards them on Escape', () => {
    const onChange = vi.fn()
    render(<DateRangePicker startDate="2026-10-01" endDate="2026-10-09" onChange={onChange} />)
    const trigger = screen.getByRole('button', { name: /Período/ })
    fireEvent.click(trigger)
    fireEvent.change(screen.getByLabelText('Fecha inicio'), { target: { value: '20/10/2026' } })
    expect(screen.getByRole('button', { name: 'Aplicar' })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent(/igual o posterior/)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onChange).not.toHaveBeenCalled()
    expect(trigger).toHaveFocus()
    fireEvent.click(trigger)
    expect(screen.getByLabelText('Fecha inicio')).toHaveValue('01/10/2026')
  })

  it('uses Uruguay dates for shortcuts even when the UTC day has changed', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-10T01:30:00Z'))
    const onChange = vi.fn()
    render(<DateRangePicker startDate="" endDate="" onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: /Período/ }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Este mes' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ startDate: '2026-10-01', endDate: '2026-10-09' })
  })

  it('un solo día marcado se aplica como ese día, del 16 al 16', () => {
    const onChange = vi.fn()
    render(<DateRangePicker startDate="" endDate="" onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: /Período/ }))
    fireEvent.change(screen.getByLabelText('Fecha inicio'), { target: { value: '16/11/2026' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ startDate: '2026-11-16', endDate: '2026-11-16' })
  })

  it('un día tocado en el calendario y Aplicar también es ese día', () => {
    const onChange = vi.fn()
    render(<DateRangePicker startDate="2026-10-01" endDate="2026-10-09" onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: /Período/ }))
    fireEvent.click(screen.getByRole('button', { name: '16 de octubre de 2026' }))
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ startDate: '2026-10-16', endDate: '2026-10-16' })
  })

  it('Quitar fechas sigue dejando el período vacío', () => {
    const onChange = vi.fn()
    render(<DateRangePicker startDate="2026-10-01" endDate="2026-10-09" onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: /Período/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Quitar fechas' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ startDate: '', endDate: '' })
  })

  it('un período sin fin se dice con openEndLabel, y el atajo keepStart conserva el inicio marcado', () => {
    const onChange = vi.fn()
    const { rerender } = render(
      <DateRangePicker
        label="Vigencia"
        startDate="2026-11-16"
        endDate=""
        openEndLabel="hasta cierre del ciclo"
        presets={[{ label: 'Hasta cierre del ciclo', startDate: '2026-11-16', endDate: '', keepStart: true }]}
        onChange={onChange}
      />,
    )
    expect(screen.getByRole('button', { name: /^Vigencia/ })).toHaveTextContent('16/11/2026 – hasta cierre del ciclo')
    fireEvent.click(screen.getByRole('button', { name: /^Vigencia/ }))
    fireEvent.click(screen.getByRole('button', { name: '20 de noviembre de 2026' }))
    fireEvent.click(screen.getByRole('button', { name: 'Hasta cierre del ciclo' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ startDate: '2026-11-20', endDate: '' })
    rerender(<DateRangePicker startDate="2026-11-16" endDate="" onChange={onChange} />)
    expect(screen.getByRole('button', { name: /^Período/ })).toHaveTextContent('Desde 16/11/2026')
  })
})
