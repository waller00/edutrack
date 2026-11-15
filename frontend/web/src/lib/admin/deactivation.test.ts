import { describe, expect, it } from 'vitest'
import { deactivationConfirmMessage, deactivationNotice } from './deactivation'

const IMPACT = { seriesEnded: 3, eventsCancelled: 1, substitutions: 2, biometric: true }

describe('deactivationConfirmMessage', () => {
  it('dice qué se conserva y qué se cancela, con los números', () => {
    const text = deactivationConfirmMessage('Ana Pérez', IMPACT)
    expect(text).toContain('¿Dar de baja a Ana Pérez?')
    expect(text).toContain('Se conserva todo lo que ya pasó')
    expect(text).toContain('• 3 clases o jornadas semanales: terminan hoy')
    expect(text).toContain('• 1 actividad que empezaba más adelante')
    expect(text).toContain('• 2 suplencias previstas')
    expect(text).toContain('• Su huella en el reloj deja de marcar')
    expect(text).toContain('Si después lo das de alta, eso no vuelve')
  })

  it('en singular, y sin nada por delante lo dice', () => {
    expect(deactivationConfirmMessage('Ana', { ...IMPACT, seriesEnded: 1, eventsCancelled: 0, substitutions: 0, biometric: false })).toContain(
      '• 1 clase o jornada semanal: termina hoy',
    )
    expect(deactivationConfirmMessage('Ana', { seriesEnded: 0, eventsCancelled: 0, substitutions: 0, biometric: false })).toContain(
      'No tiene clases ni suplencias por delante.',
    )
  })

  it('si no se pudo consultar, explica lo mismo sin números', () => {
    expect(deactivationConfirmMessage('Ana', null)).toContain('sus clases y jornadas desde mañana, sus suplencias previstas y su huella en el reloj')
  })
})

describe('deactivationNotice', () => {
  it('resume lo que se canceló', () => {
    expect(deactivationNotice('Ana', IMPACT)).toBe('Ana fue dado de baja (4 actividades canceladas, 2 suplencias borradas, huella desactivada).')
    expect(deactivationNotice('Ana', { seriesEnded: 1, eventsCancelled: 0, substitutions: 1, biometric: false })).toBe(
      'Ana fue dado de baja (1 actividad cancelada, 1 suplencia borrada).',
    )
    expect(deactivationNotice('Ana', { seriesEnded: 0, eventsCancelled: 0, substitutions: 0, biometric: false })).toBe('Ana fue dado de baja.')
    expect(deactivationNotice('Ana', undefined)).toBe('Ana fue dado de baja.')
  })
})
