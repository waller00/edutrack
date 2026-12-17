/** Lo que se cancela al dar de baja a alguien (`GET /admin/users/:id/deactivation-impact`). */
export type DeactivationImpact = {
  seriesEnded: number
  eventsCancelled: number
  substitutions: number
  biometric: boolean
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Lo que tiene por delante, en renglones; vacío si no tiene nada. */
function upcomingLines(impact: DeactivationImpact): string[] {
  const lines: string[] = []
  if (impact.seriesEnded > 0) lines.push(`• ${plural(impact.seriesEnded, 'clase o jornada semanal: termina', 'clases o jornadas semanales: terminan')} hoy`)
  if (impact.eventsCancelled > 0) lines.push(`• ${plural(impact.eventsCancelled, 'actividad que empezaba más adelante', 'actividades que empezaban más adelante')}`)
  if (impact.substitutions > 0) lines.push(`• ${plural(impact.substitutions, 'suplencia prevista', 'suplencias previstas')}`)
  if (impact.biometric) lines.push('• Su huella en el reloj deja de marcar')
  return lines
}

/**
 * La confirmación de la baja: qué se conserva y qué se cancela. Sin `impact` (no se pudo
 * consultar) explica lo mismo sin números. El diálogo muestra la pregunta como título.
 */
export function deactivationConfirmParts(name: string, impact: DeactivationImpact | null): { title: string; body: string } {
  const kept = 'Se conserva todo lo que ya pasó: sus asistencias, licencias, listas pasadas, notas y libretas.'
  let upcoming: string
  if (!impact) {
    upcoming = 'Se cancela lo que tiene por delante: sus clases y jornadas desde mañana, sus suplencias previstas y su huella en el reloj.'
  } else {
    const lines = upcomingLines(impact)
    upcoming = lines.length > 0 ? `Se cancela lo que tiene por delante, desde mañana:\n${lines.join('\n')}` : 'No tiene clases ni suplencias por delante.'
  }
  return {
    title: `¿Dar de baja a ${name}?`,
    body: [kept, upcoming, 'Si después lo das de alta, eso no vuelve. Para que otro docente siga sus libretas, asignale sus clases.'].join('\n\n'),
  }
}

/** La misma confirmación en un solo texto. */
export function deactivationConfirmMessage(name: string, impact: DeactivationImpact | null): string {
  const { title, body } = deactivationConfirmParts(name, impact)
  return `${title}\n\n${body}`
}

/** El aviso después de la baja, con lo que efectivamente se canceló. */
export function deactivationNotice(name: string, impact: DeactivationImpact | undefined): string {
  if (!impact) return `${name} fue dado de baja.`
  const parts = [
    impact.seriesEnded + impact.eventsCancelled > 0 ? plural(impact.seriesEnded + impact.eventsCancelled, 'actividad cancelada', 'actividades canceladas') : null,
    impact.substitutions > 0 ? plural(impact.substitutions, 'suplencia borrada', 'suplencias borradas') : null,
    impact.biometric ? 'huella desactivada' : null,
  ].filter(Boolean)
  return parts.length > 0 ? `${name} fue dado de baja (${parts.join(', ')}).` : `${name} fue dado de baja.`
}
