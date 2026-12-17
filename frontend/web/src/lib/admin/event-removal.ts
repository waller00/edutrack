/**
 * Qué dice la Agenda antes de cancelar o eliminar actividades (`GET /events/removal-preview`).
 *
 * Una serie que ya tuvo clases no se cancela entera: termina y lo que viene queda en una versión
 * cancelada (`backend/src/services/events/series-removal.ts`). Lo que todavía no empezó se cancela
 * entero. Lo que ya pasó entero se cancela también, pero sale de la asistencia del personal y de
 * la liquidación: la confirmación lo dice antes, porque eso es sólo para lo cargado por error.
 */

export type RemovalMode = 'END' | 'CANCEL' | 'CANCEL_PAST'

export type RemovalPreviewItem = {
  id: string
  title: string
  isRecurring: boolean
  alreadyCancelled: boolean
  mode: RemovalMode
  /** Último día que conserva (YYYY-MM-DD). Sólo con `END`. */
  endsOn: string | null
  pastOccurrences: number
  futureSubstitutions: number
}

export type RemovalAction = 'cancel' | 'delete'

export type RemovalCopy = {
  title: string
  message: string
  confirmLabel: string
  tone: 'danger' | 'default'
}

const KEEPS_PAST = 'quedan en la asistencia del personal y en la liquidación'
const LEAVES_PAST = 'salen de la asistencia del personal y de la liquidación'

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

function ymdToDisplay(ymd: string): string {
  const [y, m, d] = ymd.split('-')
  return `${d}/${m}/${y}`
}

function previousYmd(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

/** "hoy", "ayer (la clase de hoy todavía no empezó)" o "el 15/12/2026". */
export function endsOnLabel(endsOn: string, todayYmd: string): string {
  if (endsOn === todayYmd) return 'hoy'
  if (endsOn === previousYmd(todayYmd)) return 'ayer (la clase de hoy todavía no empezó)'
  return `el ${ymdToDisplay(endsOn)}`
}

function substitutionsLine(count: number): string | null {
  if (count === 0) return null
  return count === 1
    ? 'Se borra 1 suplencia que estaba prevista.'
    : `Se borran ${count} suplencias que estaban previstas.`
}

/** Lo que pasa con una sola actividad. `verb` es "se cancela" o "se elimina". */
function singleMessage(item: RemovalPreviewItem, todayYmd: string, verb: string): string {
  if (item.alreadyCancelled) return 'Ya estaba cancelada: se marca como eliminada y nada más cambia.'
  if (item.mode === 'END') {
    return [
      `Ya tuvo ${plural(item.pastOccurrences, 'clase', 'clases')}: ${item.pastOccurrences === 1 ? 'queda en la asistencia del personal y en la liquidación' : KEEPS_PAST}.`,
      `Termina ${endsOnLabel(item.endsOn as string, todayYmd)} y lo que viene queda cancelado. «Reactivar» lo devuelve.`,
      substitutionsLine(item.futureSubstitutions),
    ]
      .filter(Boolean)
      .join('\n')
  }
  if (item.mode === 'CANCEL') {
    return item.isRecurring
      ? `Todavía no empezó: ${verb} entera. «Reactivar» la devuelve.`
      : `Todavía no pasó: ${verb}. «Reactivar» la devuelve.`
  }
  const what = item.isRecurring
    ? `Ya terminó: ${item.pastOccurrences === 1 ? 'su clase sale de la asistencia del personal y de la liquidación, como si no se hubiera dado' : `sus ${item.pastOccurrences} clases ${LEAVES_PAST}, como si no se hubieran dado`}`
    : 'Ya pasó: sale de la asistencia del personal y de la liquidación, como si no se hubiera dado'
  return `${what}. Hacelo sólo si se cargó por error. «Reactivar» la devuelve.`
}

/** Renglones de una eliminación de varias, agrupados por lo que les pasa. */
function manyMessage(items: RemovalPreviewItem[], missing: number): string {
  const live = items.filter((item) => !item.alreadyCancelled)
  const ending = live.filter((item) => item.mode === 'END')
  const fresh = live.filter((item) => item.mode === 'CANCEL')
  const past = live.filter((item) => item.mode === 'CANCEL_PAST')
  const cancelled = items.length - live.length
  const pastClasses = past.reduce((sum, item) => sum + item.pastOccurrences, 0)
  const substitutions = ending.reduce((sum, item) => sum + item.futureSubstitutions, 0)

  const lines: string[] = []
  if (ending.length > 0) {
    lines.push(
      `• ${ending.length === 1 ? '1 serie ya tuvo clases y no se borra: se corta acá' : `${ending.length} series ya tuvieron clases y no se borran: se cortan acá`}. Sus clases dadas ${KEEPS_PAST}, y lo que viene queda cancelado.`,
    )
  }
  if (fresh.length > 0) {
    lines.push(`• ${fresh.length === 1 ? '1 todavía no empezó: se elimina' : `${fresh.length} todavía no empezaron: se eliminan`}.`)
  }
  if (past.length > 0) {
    lines.push(
      `• ${past.length === 1 ? '1 ya pasó entera' : `${past.length} ya pasaron enteras`}: ${plural(pastClasses, 'clase', 'clases')} ${pastClasses === 1 ? 'sale de la asistencia del personal y de la liquidación' : LEAVES_PAST}. Sólo si se cargaron por error.`,
    )
  }
  if (cancelled > 0) lines.push(`• ${cancelled === 1 ? '1 ya estaba cancelada' : `${cancelled} ya estaban canceladas`}.`)
  if (missing > 0) lines.push(`• ${missing === 1 ? '1 ya no está en la agenda' : `${missing} ya no están en la agenda`}.`)
  const subs = substitutionsLine(substitutions)
  if (subs) lines.push(subs)
  return lines.join('\n')
}

/**
 * Título, texto y botón de la confirmación. `requested` es cuántas se pidieron: las que el
 * servidor no devolvió ya no están.
 */
export function removalDialogCopy(
  action: RemovalAction,
  items: RemovalPreviewItem[],
  todayYmd: string,
  requested = items.length,
): RemovalCopy {
  const losesPast = items.some((item) => !item.alreadyCancelled && item.mode === 'CANCEL_PAST')
  const missing = Math.max(0, requested - items.length)

  if (action === 'cancel') {
    const item = items[0]
    if (!item) {
      return { title: 'Cancelar actividad', message: 'Esta actividad ya no está en la agenda.', confirmLabel: 'Cerrar', tone: 'default' }
    }
    if (item.alreadyCancelled) {
      // La lista estaba vieja: otra persona ya la canceló.
      return {
        title: `«${item.title}» ya está cancelada`,
        message: 'No hay nada que cancelar. «Reactivar» la devuelve.',
        confirmLabel: 'Cerrar',
        tone: 'default',
      }
    }
    let confirmLabel = 'Cancelar actividad'
    if (item.mode === 'END') confirmLabel = 'Cancelar lo que viene'
    else if (item.mode === 'CANCEL_PAST') confirmLabel = 'Cancelar igual'
    return {
      title: `Cancelar «${item.title}»`,
      message: singleMessage(item, todayYmd, 'se cancela'),
      confirmLabel,
      tone: losesPast ? 'danger' : 'default',
    }
  }

  if (items.length === 1 && missing === 0) {
    return {
      title: `Eliminar «${items[0].title}»`,
      message: singleMessage(items[0], todayYmd, 'se elimina'),
      confirmLabel: items[0].mode === 'END' && !items[0].alreadyCancelled ? 'Cortar la serie' : 'Eliminar',
      tone: 'danger',
    }
  }
  return {
    title: `Eliminar ${plural(requested, 'actividad', 'actividades')}`,
    message: manyMessage(items, missing),
    confirmLabel: 'Eliminar',
    tone: 'danger',
  }
}

/** Lo que dice la Agenda después de cancelar. */
export function cancelledMessage(title: string, removal: { mode?: RemovalMode; endsOn?: string | null } | null | undefined, todayYmd: string): string {
  if (removal?.mode === 'END' && removal.endsOn) {
    return `✅ «${title}» termina ${endsOnLabel(removal.endsOn, todayYmd)}: lo que ya pasó queda y lo que viene quedó cancelado.`
  }
  return '✅ Actividad cancelada correctamente'
}

/** Lo que dice la Agenda después de eliminar varias. */
export function deletedMessage(done: Array<{ mode?: RemovalMode } | null | undefined>, failed: number): string {
  const ended = done.filter((removal) => removal?.mode === 'END').length
  const removed = done.length - ended
  const parts: string[] = []
  if (removed > 0) parts.push(removed === 1 ? 'se eliminó 1 actividad' : `se eliminaron ${removed} actividades`)
  if (ended > 0) parts.push(ended === 1 ? '1 serie se cortó y conserva lo que ya pasó' : `${ended} series se cortaron y conservan lo que ya pasó`)
  const summary = parts.join(' y ')
  const head = summary ? `${summary.charAt(0).toUpperCase()}${summary.slice(1)}.` : ''
  if (failed > 0) {
    const tail = failed === 1 ? 'Una no se pudo eliminar: volvé a intentarlo.' : `${failed} no se pudieron eliminar: volvé a intentarlo.`
    return `❌ ${head ? `${head} ` : ''}${tail}`
  }
  return `✅ ${head}`
}
