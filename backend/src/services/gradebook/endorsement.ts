/**
 * Visado de la libreta (RF-080 a RF-083).
 *
 * El historial es **append-only**: el estado vigente de cada sección es su última fila. Una
 * observación posterior a un visado no lo borra, lo sucede. Y un visado vale para el cierre que se
 * miró: si la libreta se reabre o se vuelve a cerrar, queda en el historial pero deja de valer
 * (`standingStates`). Todo acá es lógica pura.
 */

export type Section = 'GRADES' | 'CLOSURE' | 'JUDGEMENTS' | 'PLANNING' | 'GROUP_REPORT' | 'ALL'
export type Status = 'PENDING' | 'OBSERVED' | 'CORRECTED' | 'ENDORSED'

/**
 * Secciones que deben estar conformes para poder visar el período (RF-082). Además de las notas,
 * Dirección sigue si el docente dio lo que planificó (`PLANNING`) y si hizo el informe general del
 * grupo que se lleva a la reunión (`GROUP_REPORT`).
 */
export const MANDATORY_SECTIONS: readonly Section[] = ['GRADES', 'CLOSURE', 'JUDGEMENTS', 'PLANNING', 'GROUP_REPORT']

/**
 * Los mismos nombres que ve la pantalla (`ENDORSEMENT_SECTION_LABELS` del front): el aviso al
 * docente dice qué parte le observaron, y "Calificaciones" y "Cierre" parecían lo mismo.
 */
export const SECTION_LABELS: Record<Section, string> = {
  GRADES: 'Notas de las evaluaciones',
  CLOSURE: 'C y R del cierre',
  JUDGEMENTS: 'Juicios',
  PLANNING: 'Planificación y desarrollo',
  GROUP_REPORT: 'Informe del grupo',
  ALL: 'Visado del período',
}

export const STATUS_LABELS: Record<Status, string> = {
  PENDING: 'Pendiente',
  OBSERVED: 'Observado',
  CORRECTED: 'Corregido',
  ENDORSED: 'Visado',
}

export class EndorsementError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
  }
}

export type EndorsementRow = {
  section: Section
  status: Status
  occurredAt: Date
}

/**
 * Estado vigente por sección: la fila más reciente de cada una.
 *
 * Las secciones sin ninguna fila no aparecen; el llamador las trata como `PENDING`, que es el
 * estado inicial implícito y no hace falta materializar.
 */
export function currentStates<T extends EndorsementRow>(rows: readonly T[]): Map<Section, T> {
  const latest = new Map<Section, T>()
  for (const row of rows) {
    const current = latest.get(row.section)
    if (!current || row.occurredAt.getTime() >= current.occurredAt.getTime()) {
      latest.set(row.section, row)
    }
  }
  return latest
}

/** Lo que hace falta del período para saber si un visado sigue valiendo. */
export type EndorsedPeriod = { status: string; closedAt: Date | null }

/** ¿Sigue valiendo este visado? Sólo si es del cierre de hoy y nadie observó nada después. */
function endorsementStands(endorsement: EndorsementRow, rows: readonly EndorsementRow[], period: EndorsedPeriod): boolean {
  if (period.status !== 'CLOSED') return false
  const endorsedAt = endorsement.occurredAt.getTime()
  if (period.closedAt && period.closedAt.getTime() > endorsedAt) return false
  // El del período cubre todas sus partes: observar cualquiera después lo deja sin efecto.
  return endorsement.section !== 'ALL' || !rows.some((row) => row.status === 'OBSERVED' && row.occurredAt.getTime() > endorsedAt)
}

/**
 * Estado de cada sección contando sólo los visados que siguen valiendo; es el que se muestra y con
 * el que se decide.
 *
 * Visar es dar por bueno un cierre que se miró. Con `currentStates` solo, una libreta visada que se
 * reabría y se volvía a cerrar seguía "Visada" con notas que nadie había revisado, y sin botón para
 * visarla de nuevo. Una observación, en cambio, sigue viva hasta que se da por corregida.
 */
export function standingStates<T extends EndorsementRow>(rows: readonly T[], period: EndorsedPeriod): Map<Section, T> {
  const states = currentStates(rows)
  for (const [section, row] of [...states]) {
    if (row.status === 'ENDORSED' && !endorsementStands(row, rows, period)) states.delete(section)
  }
  return states
}

/** Cuándo se había visado el período, si ese visado ya no vale: la pantalla lo dice al revisarla. */
export function lapsedEndorsementAt(rows: readonly EndorsementRow[], period: EndorsedPeriod): Date | null {
  const last = currentStates(rows).get('ALL')
  return last?.status === 'ENDORSED' && !endorsementStands(last, rows, period) ? last.occurredAt : null
}

export function statusOf(states: ReadonlyMap<Section, EndorsementRow>, section: Section): Status {
  return states.get(section)?.status ?? 'PENDING'
}

/** ¿El período está visado hoy, con un visado que sigue valiendo? */
export function isEndorsed(rows: readonly EndorsementRow[], period: EndorsedPeriod): boolean {
  return statusOf(standingStates(rows, period), 'ALL') === 'ENDORSED'
}

export type ActorScopes = {
  /** `gradebook.review`: observar y dar por corregido (adscripción, dirección). */
  canReview: boolean
  /** `gradebook.endorse`: visar (sólo dirección). */
  canEndorse: boolean
  /** `gradebook.inspect`: inspección. */
  canInspect: boolean
}

/**
 * ¿Puede quien pide registrar esta transición?
 *
 * La regla que sostiene la nota funcional del pliego —*"los visados de Dirección no deberán ser
 * modificables por Inspección"*— es la primera: **sobre una sección ya visada sólo puede escribir
 * quien tiene `gradebook.endorse`**. Como el historial es append-only y el estado vigente es la
 * última fila, sin esto una observación de Inspección (o de Adscripción) revertiría de hecho el
 * visado de Dirección sin tener la atribución para hacerlo. Con el período visado, `currentStatus`
 * es `ENDORSED` para cualquiera de sus partes (`statusToChange`).
 */
export function assertCanTransition(params: {
  currentStatus: Status
  nextStatus: Status
  scopes: ActorScopes
}): void {
  const { currentStatus, nextStatus, scopes } = params

  if (currentStatus === 'ENDORSED' && !scopes.canEndorse) {
    throw new EndorsementError(
      403,
      'ENDORSED_BY_DIRECTION',
      'Dirección ya la visó: sólo Dirección puede cambiar ese estado.',
    )
  }

  if (nextStatus === 'ENDORSED' && !scopes.canEndorse) {
    throw new EndorsementError(403, 'CANNOT_ENDORSE', 'Sólo Dirección puede visar una libreta.')
  }

  if (nextStatus === 'OBSERVED' && !scopes.canReview && !scopes.canInspect) {
    throw new EndorsementError(403, 'CANNOT_OBSERVE', 'No tenés atribución para observar esta libreta.')
  }

  if (nextStatus === 'CORRECTED' && !scopes.canReview && !scopes.canEndorse) {
    throw new EndorsementError(
      403,
      'CANNOT_CORRECT',
      'Marcar una observación como corregida corresponde a adscripción o dirección.',
    )
  }

  if (nextStatus === 'PENDING') {
    throw new EndorsementError(400, 'INVALID_TRANSITION', 'No se puede volver a "pendiente" a mano.')
  }
}

/**
 * El estado que se cambia al escribir en una sección: el suyo, salvo que el período entero esté
 * visado. Visar el período no deja una fila en cada parte, y mirando sólo la de la parte,
 * Adscripción podía observar una libreta que Dirección ya había visado.
 */
export function statusToChange(states: ReadonlyMap<Section, EndorsementRow>, section: Section): Status {
  return statusOf(states, 'ALL') === 'ENDORSED' ? 'ENDORSED' : statusOf(states, section)
}

/**
 * ¿Se decide sobre el cierre que se miró? La pantalla manda la fecha de cierre que tenía adelante:
 * si mientras tanto la libreta se reabrió y se volvió a cerrar, lo que se miró ya no es lo que hay.
 * Sin fecha (una pantalla de antes) no se controla.
 */
export function assertReviewedClosure(closedAt: Date | null, reviewedClosedAt: string | null | undefined): void {
  if (!reviewedClosedAt || closedAt?.getTime() === new Date(reviewedClosedAt).getTime()) return
  throw new EndorsementError(
    409,
    'REVIEW_OUTDATED',
    'El docente la volvió a cerrar mientras la mirabas. Actualizá la página y revisala de nuevo.',
  )
}

/**
 * ¿Están conformes las secciones obligatorias para el visado final? (RF-082)
 *
 * Conforme significa **no observado**: una sección sin revisar (`PENDING`) no bloquea —puede que
 * no hubiera nada que objetar—, pero una observación viva sí, hasta que se marque corregida.
 */
export function blockingSections(states: ReadonlyMap<Section, EndorsementRow>): Section[] {
  return MANDATORY_SECTIONS.filter((section) => statusOf(states, section) === 'OBSERVED')
}

export function canFinalize(states: ReadonlyMap<Section, EndorsementRow>): boolean {
  return blockingSections(states).length === 0
}

/** Antigüedad en días de un pendiente, para la grilla de dirección (§5.9). */
export function pendingAgeDays(since: Date, now: Date = new Date()): number {
  return Math.max(0, Math.floor((now.getTime() - since.getTime()) / 86_400_000))
}

/**
 * Un período abierto no se visa: visar significa dar por buena una calificación cerrada, y el
 * docente todavía puede cambiarla.
 */
export function assertPeriodClosed(periodStatus: 'OPEN' | 'CLOSED' | 'REOPENED'): void {
  if (periodStatus !== 'CLOSED') {
    throw new EndorsementError(
      409,
      'PERIOD_NOT_CLOSED',
      'El período no está cerrado: no hay nada firme para visar todavía.',
    )
  }
}
