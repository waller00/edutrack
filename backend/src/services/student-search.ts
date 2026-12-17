import { foldForSearch } from '../lib/strings.js'

/**
 * Buscar estudiantes como los escribe la gente: "ana pérez", "perez", "Pérez, Ana" o la cédula con
 * puntos. Se compara acá y no en la base porque `contains` no ignora tildes y mira un campo por vez:
 * "ana pérez" no está entero ni en el nombre ni en el apellido.
 */

export type SearchableStudent = { firstName: string; lastName: string; documentId: string | null }

/**
 * ¿Están todas las palabras buscadas? Cada una en el texto (sin tildes ni mayúsculas) o, si es
 * un número, en la cédula sin puntos ni guion: "5.123.456-7" encuentra la cédula 51234567.
 */
export function matchesEveryWord(text: string, documentId: string | null, q: string | undefined): boolean {
  const words = foldForSearch(q ?? '').split(/[\s,]+/).filter(Boolean)
  if (words.length === 0) return true
  const folded = foldForSearch(text)
  const digits = (documentId ?? '').replaceAll(/\D/g, '')
  return words.every((word) => {
    if (folded.includes(word)) return true
    const wordDigits = word.replaceAll(/[.-]/g, '')
    return /^\d+$/.test(wordDigits) && digits.includes(wordDigits)
  })
}

/** "perez ana" y "ana pérez" encuentran a Ana Pérez; también su cédula. */
export function studentMatchesSearch(student: SearchableStudent, q: string | undefined): boolean {
  return matchesEveryWord(`${student.lastName} ${student.firstName}`, student.documentId, q)
}
