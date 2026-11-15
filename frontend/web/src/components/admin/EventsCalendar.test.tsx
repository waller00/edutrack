import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import EventsCalendar, { type CalendarEvent } from './EventsCalendar'
import { getTodayYmdInUruguay } from '@/lib/forms/datetime-uy'

/** Una clase única hoy: siempre cae en el mes que muestra el calendario. */
function todayClass(): CalendarEvent {
  const today = getTodayYmdInUruguay()
  return {
    id: 'ev-bio',
    title: 'Biología 7.º',
    startDate: today,
    startTime: `${today}T12:10:00.000Z`,
    endTime: `${today}T12:55:00.000Z`,
    isRecurring: false,
    recurrenceType: 'NONE',
    daysOfWeek: [],
    type: 'CLASE',
    status: 'SCHEDULED',
  }
}

describe('EventsCalendar', () => {
  it('marca "Suplida" la clase que tiene suplente ese día', () => {
    const today = getTodayYmdInUruguay()
    render(<EventsCalendar events={[todayClass()]} substitutedKeys={new Set([`ev-bio|${today}`])} />)
    const chip = screen.getByRole('button', { name: /Biología 7\.º/ })
    expect(chip).toHaveTextContent('Suplida')
    expect(chip).toHaveAttribute('title', expect.stringContaining('· Suplida'))
  })

  it('sin suplente no la marca, y avisa qué días se ven', () => {
    const onRange = vi.fn()
    render(<EventsCalendar events={[todayClass()]} substitutedKeys={new Set()} onVisibleRangeChange={onRange} />)
    expect(screen.getByRole('button', { name: /Biología 7\.º/ })).not.toHaveTextContent('Suplida')
    expect(onRange).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/))
    const [from, to] = onRange.mock.calls[0] as [string, string]
    expect(from <= getTodayYmdInUruguay() && getTodayYmdInUruguay() <= to).toBe(true)
  })
})
