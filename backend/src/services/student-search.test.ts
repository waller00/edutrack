import { describe, expect, it } from 'vitest'
import { studentMatchesSearch } from './student-search.js'

const ana = { firstName: 'Ana María', lastName: 'Pérez Núñez', documentId: '51234567' }

describe('studentMatchesSearch', () => {
  it('encuentra por nombre y apellido, en cualquier orden y como se ve en la lista', () => {
    for (const q of ['Ana Pérez', 'perez ana', 'Pérez, Ana', 'Pérez Núñez, Ana María', 'ANA']) {
      expect(studentMatchesSearch(ana, q), q).toBe(true)
    }
  })

  it('no pide las tildes', () => {
    expect(studentMatchesSearch(ana, 'perez nunez')).toBe(true)
  })

  it('encuentra por cédula con puntos y guion, o por una parte', () => {
    for (const q of ['5.123.456-7', '51234567', '5.123']) expect(studentMatchesSearch(ana, q), q).toBe(true)
  })

  it('todas las palabras tienen que estar', () => {
    expect(studentMatchesSearch(ana, 'ana gómez')).toBe(false)
    expect(studentMatchesSearch(ana, '999')).toBe(false)
    expect(studentMatchesSearch({ ...ana, documentId: null }, '5123')).toBe(false)
  })

  it('sin texto, están todos', () => {
    expect(studentMatchesSearch(ana, '  ')).toBe(true)
    expect(studentMatchesSearch(ana, undefined)).toBe(true)
  })
})
