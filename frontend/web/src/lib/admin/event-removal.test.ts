import { describe, expect, it } from 'vitest'
import {
  cancelledMessage,
  deletedMessage,
  endsOnLabel,
  removalDialogCopy,
  type RemovalPreviewItem,
} from './event-removal'

const today = '2026-12-17'

function item(overrides: Partial<RemovalPreviewItem> = {}): RemovalPreviewItem {
  return {
    id: 'ev-1',
    title: 'Matemática 3°A',
    isRecurring: true,
    alreadyCancelled: false,
    mode: 'END',
    endsOn: today,
    pastOccurrences: 84,
    futureSubstitutions: 0,
    ...overrides,
  }
}

describe('endsOnLabel', () => {
  it('dice hoy, ayer (con el motivo) o la fecha', () => {
    expect(endsOnLabel('2026-12-17', today)).toBe('hoy')
    expect(endsOnLabel('2026-12-16', today)).toBe('ayer (la clase de hoy todavía no empezó)')
    expect(endsOnLabel('2026-12-01', today)).toBe('el 01/12/2026')
  })
})

describe('removalDialogCopy: cancelar una', () => {
  it('una serie que ya tuvo clases: lo pasado queda y lo que viene se cancela', () => {
    const copy = removalDialogCopy('cancel', [item({ futureSubstitutions: 2 })], today)
    expect(copy.title).toBe('Cancelar «Matemática 3°A»')
    expect(copy.message).toContain('Ya tuvo 84 clases: quedan en la asistencia del personal y en la liquidación.')
    expect(copy.message).toContain('Termina hoy y lo que viene queda cancelado. «Reactivar» lo devuelve.')
    expect(copy.message).toContain('Se borran 2 suplencias que estaban previstas.')
    expect(copy.confirmLabel).toBe('Cancelar lo que viene')
    expect(copy.tone).toBe('default')
  })

  it('una sola clase dada se dice en singular', () => {
    const copy = removalDialogCopy('cancel', [item({ pastOccurrences: 1, futureSubstitutions: 1 })], today)
    expect(copy.message).toContain('Ya tuvo 1 clase: queda en la asistencia del personal y en la liquidación.')
    expect(copy.message).toContain('Se borra 1 suplencia que estaba prevista.')
  })

  it('lo que no empezó se cancela entero y se puede reactivar', () => {
    expect(removalDialogCopy('cancel', [item({ mode: 'CANCEL', endsOn: null, pastOccurrences: 0 })], today).message).toBe(
      'Todavía no empezó: se cancela entera. «Reactivar» la devuelve.',
    )
    expect(
      removalDialogCopy('cancel', [item({ mode: 'CANCEL', endsOn: null, pastOccurrences: 0, isRecurring: false })], today).message,
    ).toBe('Todavía no pasó: se cancela. «Reactivar» la devuelve.')
  })

  it('lo que ya pasó entero avisa que sale de la asistencia, en rojo', () => {
    const copy = removalDialogCopy('cancel', [item({ mode: 'CANCEL_PAST', endsOn: null, pastOccurrences: 30 })], today)
    expect(copy.message).toBe(
      'Ya terminó: sus 30 clases salen de la asistencia del personal y de la liquidación, como si no se hubieran dado. Hacelo sólo si se cargó por error. «Reactivar» la devuelve.',
    )
    expect(copy.confirmLabel).toBe('Cancelar igual')
    expect(copy.tone).toBe('danger')
    const single = removalDialogCopy('cancel', [item({ mode: 'CANCEL_PAST', endsOn: null, pastOccurrences: 1, isRecurring: false })], today)
    expect(single.message).toMatch(/^Ya pasó: sale de la asistencia del personal y de la liquidación, como si no se hubiera dado\./)
  })

  it('si otra persona ya la canceló, no ofrece cancelarla de nuevo', () => {
    const copy = removalDialogCopy('cancel', [item({ alreadyCancelled: true, mode: 'CANCEL', endsOn: null })], today)
    expect(copy).toEqual({
      title: '«Matemática 3°A» ya está cancelada',
      message: 'No hay nada que cancelar. «Reactivar» la devuelve.',
      confirmLabel: 'Cerrar',
      tone: 'default',
    })
  })

  it('si ya no está, lo dice', () => {
    expect(removalDialogCopy('cancel', [], today, 1).message).toBe('Esta actividad ya no está en la agenda.')
  })
})

describe('removalDialogCopy: eliminar', () => {
  it('una sola serie en curso no se borra: se corta', () => {
    const copy = removalDialogCopy('delete', [item()], today)
    expect(copy.title).toBe('Eliminar «Matemática 3°A»')
    expect(copy.message).toContain('Ya tuvo 84 clases')
    expect(copy.confirmLabel).toBe('Cortar la serie')
  })

  it('varias se agrupan por lo que les pasa', () => {
    const copy = removalDialogCopy(
      'delete',
      [
        item({ id: 'a', futureSubstitutions: 1 }),
        item({ id: 'b', futureSubstitutions: 2 }),
        item({ id: 'c', mode: 'CANCEL', endsOn: null, pastOccurrences: 0 }),
        item({ id: 'd', mode: 'CANCEL_PAST', endsOn: null, pastOccurrences: 12 }),
        item({ id: 'e', mode: 'CANCEL', endsOn: null, pastOccurrences: 0, alreadyCancelled: true }),
      ],
      today,
      6,
    )
    expect(copy.title).toBe('Eliminar 6 actividades')
    expect(copy.message.split('\n')).toEqual([
      '• 2 series ya tuvieron clases y no se borran: se cortan acá. Sus clases dadas quedan en la asistencia del personal y en la liquidación, y lo que viene queda cancelado.',
      '• 1 todavía no empezó: se elimina.',
      '• 1 ya pasó entera: 12 clases salen de la asistencia del personal y de la liquidación. Sólo si se cargaron por error.',
      '• 1 ya estaba cancelada.',
      '• 1 ya no está en la agenda.',
      'Se borran 3 suplencias que estaban previstas.',
    ])
    expect(copy.tone).toBe('danger')
  })
})

describe('mensajes de después', () => {
  it('cancelar una serie en curso dice hasta cuándo queda', () => {
    expect(cancelledMessage('Matemática', { mode: 'END', endsOn: today }, today)).toBe(
      '✅ «Matemática» termina hoy: lo que ya pasó queda y lo que viene quedó cancelado.',
    )
    expect(cancelledMessage('Matemática', { mode: 'CANCEL', endsOn: null }, today)).toBe('✅ Actividad cancelada correctamente')
  })

  it('eliminar varias cuenta las que se cortaron y las que fallaron', () => {
    expect(deletedMessage([{ mode: 'CANCEL' }, { mode: 'END' }, null], 0)).toBe(
      '✅ Se eliminaron 2 actividades y 1 serie se cortó y conserva lo que ya pasó.',
    )
    expect(deletedMessage([{ mode: 'CANCEL' }], 2)).toBe('❌ Se eliminó 1 actividad. 2 no se pudieron eliminar: volvé a intentarlo.')
    expect(deletedMessage([], 1)).toBe('❌ Una no se pudo eliminar: volvé a intentarlo.')
  })
})
