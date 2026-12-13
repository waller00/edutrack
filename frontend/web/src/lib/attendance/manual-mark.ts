/**
 * Marcas del personal cargadas a mano por Secretaría o Administración, porque el reloj no las tomó.
 * Nadie marca su propia asistencia: el docente sólo las ve, con quién las cargó y por qué.
 */
export type ManualMarkFields = {
  manualRecordedAt?: string | null
  manualReason?: string | null
  manualRecordedBy?: { id: string; name: string | null } | null
}

/** La nota que deja la carga en la marca, para que también se lea en la liquidación. */
export const MANUAL_MARK_NOTE_PREFIX = 'Cargada a mano: '

export function isManualMark(record: ManualMarkFields): boolean {
  return Boolean(record.manualRecordedAt)
}

/** «Cargada a mano por Ana Pérez: corte de luz». Sin carga a mano, `null`. */
export function manualMarkDescription(record: ManualMarkFields): string | null {
  if (!isManualMark(record)) return null
  const name = record.manualRecordedBy?.name?.trim()
  const reason = record.manualReason?.trim()
  return `Cargada a mano${name ? ` por ${name}` : ''}${reason ? `: ${reason}` : ''}`
}

/** Las notas de la marca sin la que dejó la carga: eso ya se dice aparte y no se repite. */
export function notesBesidesManualMark(record: ManualMarkFields & { notes?: string | null }): string | null {
  const notes = record.notes?.trim() || null
  if (!notes || !isManualMark(record)) return notes
  return notes === `${MANUAL_MARK_NOTE_PREFIX}${record.manualReason?.trim() ?? ''}` ? null : notes
}

export type ManualMarkType = 'CHECK_IN' | 'CHECK_OUT'

/** De dónde salió una marca: del reloj, cargada a mano, u otra (anterior a la carga, o calculada). */
export type ManualMarkOrigin = 'READER' | 'MANUAL' | 'OTHER'

export type ManualMarkSummary = {
  id: string
  time: string
  status: string
  origin: ManualMarkOrigin
  /** Una ausencia guardada: la carga la reemplaza. */
  isAbsence: boolean
}

/** Una clase de la persona ese día, como la devuelve `GET /attendance/manual-mark/options`. */
export type ManualMarkClass = {
  eventId: string
  title: string
  subject: string | null
  course: string | null
  orientation: string | null
  startAt: string
  endAt: string
  /** Desde cuándo se acepta la entrada: la misma anticipación que el reloj. */
  opensAt: string
  isSubstitution: boolean
  blockedReason: 'NON_WORKING_DAY' | 'ON_LICENSE' | 'COVERED_BY_SUBSTITUTE' | null
  blockedMessage: string | null
  entry: ManualMarkSummary | null
  exit: ManualMarkSummary | null
}

export type ManualMarkOptions = {
  date: string
  /** Los días que se pueden cargar: de hace 30 días (lo que acepta el reloj) a hoy. */
  earliestDate: string
  latestDate: string
  lateToleranceMinutes: number
  earlyExitToleranceMinutes: number
  classes: ManualMarkClass[]
}

const ORIGIN_LABEL: Record<ManualMarkOrigin, string> = { READER: 'reloj', MANUAL: 'cargada a mano', OTHER: 'registrada' }

/** «Entrada 10:02 · reloj». */
export function manualMarkSummaryLabel(type: ManualMarkType, summary: ManualMarkSummary, formatTime: (iso: string) => string): string {
  const noun = type === 'CHECK_IN' ? 'Entrada' : 'Salida'
  if (summary.isAbsence) return `${noun}: ausencia guardada (la carga la reemplaza)`
  return `${noun} ${formatTime(summary.time)} · ${ORIGIN_LABEL[summary.origin]}`
}

/** Una marca de ese tipo que no es una ausencia: no se carga otra, se corrige con «Editar». */
export function hasMarkOfType(cls: ManualMarkClass, type: ManualMarkType): boolean {
  const summary = type === 'CHECK_IN' ? cls.entry : cls.exit
  return Boolean(summary && !summary.isAbsence)
}

function minutesOf(hhmm: string): number {
  const [hh, mm] = hhmm.split(':').map((part) => Number.parseInt(part, 10))
  return hh * 60 + mm
}

export type ManualMarkPreview = { ok: boolean; message: string }

type PreviewParams = {
  cls: ManualMarkClass
  type: ManualMarkType
  time: string
  date: string
  today: string
  nowHhmm: string
  lateToleranceMinutes: number
  earlyExitToleranceMinutes: number
  formatTime: (iso: string) => string
}

function entryPreview(params: PreviewParams, at: number, start: string, end: string): ManualMarkPreview {
  const opens = params.formatTime(params.cls.opensAt)
  if (at < minutesOf(opens)) return { ok: false, message: `La entrada de esta clase se acepta desde las ${opens}.` }
  if (at > minutesOf(end)) return { ok: false, message: `La clase terminó a las ${end}: a esa hora no es una entrada.` }
  const late = at - minutesOf(start)
  if (late > params.lateToleranceMinutes) {
    return { ok: true, message: `Va a quedar «Tarde»: ${late} min después del inicio (${start}).` }
  }
  return { ok: true, message: 'Va a quedar «Presente».' }
}

function exitPreview(params: PreviewParams, at: number, start: string, end: string): ManualMarkPreview {
  if (at < minutesOf(start)) return { ok: false, message: `La clase empezó a las ${start}: la salida tiene que ser después.` }
  const entry = params.cls.entry
  const entryTime = entry && !entry.isAbsence ? params.formatTime(entry.time) : null
  if (entryTime && at < minutesOf(entryTime)) {
    return { ok: false, message: `La entrada es de las ${entryTime}: la salida tiene que ser después.` }
  }
  const early = minutesOf(end) - at
  if (early > params.earlyExitToleranceMinutes) {
    return { ok: true, message: `Va a quedar «Salida anticipada»: ${early} min antes del fin (${end}).` }
  }
  return { ok: true, message: 'Va a quedar «Salida».' }
}

/**
 * Cómo va a quedar la marca, o por qué no se puede guardar: las mismas reglas que el servidor
 * (`services/attendance/manual-mark.ts`), así la pantalla no ofrece lo que después falla.
 * `formatTime` da la hora de Uruguay de un instante («HH:mm»).
 */
export function manualMarkPreview(params: PreviewParams): ManualMarkPreview {
  if (!/^\d{2}:\d{2}$/.test(params.time)) return { ok: false, message: 'Escribí la hora.' }
  if (params.date === params.today && params.time > params.nowHhmm) return { ok: false, message: 'Esa hora todavía no llegó.' }
  const start = params.formatTime(params.cls.startAt)
  const end = params.formatTime(params.cls.endAt)
  // Una clase que cruza la medianoche la valida el servidor.
  if (minutesOf(end) < minutesOf(start)) return { ok: true, message: '' }
  const at = minutesOf(params.time)
  return params.type === 'CHECK_IN' ? entryPreview(params, at, start, end) : exitPreview(params, at, start, end)
}

const ABSENCE_STATUSES_NEEDING_MARK = new Set(['ABSENT_NOT_JUSTIFIED', 'ABSENT_JUSTIFIED', 'SUBSTITUTED'])

/**
 * Una ausencia que no vino del reloj ni de una carga no pasa a presente con «Editar»: se registra la
 * marca con su hora y el motivo. Es la misma regla del servidor (`PRESENCE_NEEDS_MARK`).
 */
export function presenceNeedsMark(record: ManualMarkFields & { status: string; biometricPunch?: { id: string } | null }): boolean {
  return ABSENCE_STATUSES_NEEDING_MARK.has(record.status) && !record.biometricPunch && !isManualMark(record)
}
