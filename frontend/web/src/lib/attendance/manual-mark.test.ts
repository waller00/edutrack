import { describe, expect, it } from 'vitest'
import {
  hasMarkOfType,
  manualMarkDescription,
  manualMarkPreview,
  notesBesidesManualMark,
  presenceNeedsMark,
  type ManualMarkClass,
} from './manual-mark'

/** Para el test, la "hora de Uruguay" es la del texto: «2026-12-10T10:00» → «10:00». */
const formatTime = (iso: string) => iso.slice(11, 16)

const cls = (overrides: Partial<ManualMarkClass> = {}): ManualMarkClass => ({
  eventId: 'e1',
  title: 'Matemática',
  subject: 'Matemática',
  course: '3.º B',
  orientation: null,
  startAt: '2026-12-10T10:00',
  endAt: '2026-12-10T11:30',
  opensAt: '2026-12-10T08:30',
  isSubstitution: false,
  blockedReason: null,
  blockedMessage: null,
  entry: null,
  exit: null,
  ...overrides,
})

const preview = (overrides: Partial<Parameters<typeof manualMarkPreview>[0]> = {}) =>
  manualMarkPreview({
    cls: cls(),
    type: 'CHECK_IN',
    time: '10:00',
    date: '2026-12-10',
    today: '2026-12-11',
    nowHhmm: '09:00',
    lateToleranceMinutes: 5,
    earlyExitToleranceMinutes: 5,
    formatTime,
    ...overrides,
  })

describe('manualMarkPreview: lo mismo que va a decir el servidor', () => {
  it('dice cómo va a quedar la entrada', () => {
    expect(preview({ time: '10:04' })).toEqual({ ok: true, message: 'Va a quedar «Presente».' })
    expect(preview({ time: '10:12' })).toEqual({ ok: true, message: 'Va a quedar «Tarde»: 12 min después del inicio (10:00).' })
  })

  it('no acepta una entrada antes de que abra ni después del fin', () => {
    expect(preview({ time: '08:20' })).toEqual({ ok: false, message: 'La entrada de esta clase se acepta desde las 08:30.' })
    expect(preview({ time: '11:40' }).ok).toBe(false)
  })

  it('no acepta una hora que todavía no llegó', () => {
    expect(preview({ today: '2026-12-10', nowHhmm: '10:30', time: '10:45' })).toEqual({ ok: false, message: 'Esa hora todavía no llegó.' })
  })

  it('la salida: anticipada, a tiempo, y nunca antes de la entrada', () => {
    expect(preview({ type: 'CHECK_OUT', time: '11:00' })).toEqual({
      ok: true,
      message: 'Va a quedar «Salida anticipada»: 30 min antes del fin (11:30).',
    })
    expect(preview({ type: 'CHECK_OUT', time: '11:28' })).toEqual({ ok: true, message: 'Va a quedar «Salida».' })
    const withEntry = cls({ entry: { id: 'a1', time: '2026-12-10T10:20', status: 'LATE', origin: 'READER', isAbsence: false } })
    expect(preview({ cls: withEntry, type: 'CHECK_OUT', time: '10:10' }).ok).toBe(false)
  })
})

describe('marcas cargadas a mano', () => {
  const manual = {
    manualRecordedAt: '2026-12-10T15:00:00Z',
    manualReason: 'Corte de luz',
    manualRecordedBy: { id: 's1', name: 'Ana' },
    notes: 'Cargada a mano: Corte de luz',
  }

  it('dicen quién y por qué, y no repiten su nota', () => {
    expect(manualMarkDescription(manual)).toBe('Cargada a mano por Ana: Corte de luz')
    expect(manualMarkDescription({})).toBeNull()
    expect(notesBesidesManualMark(manual)).toBeNull()
    expect(notesBesidesManualMark({ ...manual, notes: 'Otra nota' })).toBe('Otra nota')
  })

  it('una ausencia sin marca del reloj no pasa a presente con Editar', () => {
    expect(presenceNeedsMark({ status: 'ABSENT_NOT_JUSTIFIED' })).toBe(true)
    expect(presenceNeedsMark({ status: 'ABSENT_NOT_JUSTIFIED', biometricPunch: { id: 'p1' } })).toBe(false)
    expect(presenceNeedsMark({ status: 'LATE' })).toBe(false)
  })

  it('una clase con esa marca no admite otra; una ausencia guardada sí se reemplaza', () => {
    const absent = cls({ entry: { id: 'a1', time: '2026-12-10T10:00', status: 'ABSENT_NOT_JUSTIFIED', origin: 'OTHER', isAbsence: true } })
    expect(hasMarkOfType(absent, 'CHECK_IN')).toBe(false)
    const present = cls({ entry: { id: 'a1', time: '2026-12-10T10:00', status: 'PRESENT', origin: 'READER', isAbsence: false } })
    expect(hasMarkOfType(present, 'CHECK_IN')).toBe(true)
    expect(hasMarkOfType(present, 'CHECK_OUT')).toBe(false)
  })
})
