import { describe, expect, it } from 'vitest'
import { rescaleToTarget, sameMoodleGrade, toMoodleRaw } from './moodle-scale.js'

const EMS = { minHundredths: 100, maxHundredths: 1200 }
const EBI = { minHundredths: 100, maxHundredths: 1000 }

describe('toMoodleRaw', () => {
  it('es proporcional al máximo: 9 sobre 12 son 75 sobre 100', () => {
    expect(toMoodleRaw(900, EMS, { gradeMin: 0, gradeMax: 100 })).toBe(75)
    expect(toMoodleRaw(1200, EMS, { gradeMin: 0, gradeMax: 100 })).toBe(100)
  })

  it('con las dos escalas sobre 10 la nota queda igual', () => {
    expect(toMoodleRaw(700, EBI, { gradeMin: 0, gradeMax: 10 })).toBe(7)
    expect(toMoodleRaw(950, EBI, { gradeMin: 0, gradeMax: 10 })).toBe(9.5)
  })

  it('guarda los 5 decimales de Moodle, no redondea a entero', () => {
    expect(toMoodleRaw(700, EMS, { gradeMin: 0, gradeMax: 100 })).toBe(58.33333)
  })

  it('no se sale del rango del ítem', () => {
    expect(toMoodleRaw(100, EMS, { gradeMin: 10, gradeMax: 100 })).toBe(10)
  })

  it('un ítem sin rango va a su mínimo', () => {
    expect(toMoodleRaw(900, EMS, { gradeMin: 0, gradeMax: 0 })).toBe(0)
  })

  // Lo que sostiene el pase a Moodle: lo que se escribe allá, al reimportar, se lee igual acá.
  it.each([
    ['10 ↔ 10', EBI, { gradeMin: 0, gradeMax: 10 }],
    ['100 ↔ 12', EMS, { gradeMin: 0, gradeMax: 100 }],
    ['10 ↔ 12', EMS, { gradeMin: 0, gradeMax: 10 }],
    ['20 ↔ 12', EMS, { gradeMin: 0, gradeMax: 20 }],
    ['100 ↔ 10', EBI, { gradeMin: 0, gradeMax: 100 }],
  ])('ida y vuelta exacta en %s para todos los centésimos de la escala', (_label, scale, item) => {
    for (let value = scale.minHundredths; value <= scale.maxHundredths; value++) {
      const raw = toMoodleRaw(value, scale, item)
      expect(rescaleToTarget(raw, { min: item.gradeMin, max: item.gradeMax }, scale)).toBe(value)
    }
  })
})

describe('sameMoodleGrade', () => {
  it('compara con la precisión que guarda Moodle', () => {
    expect(sameMoodleGrade(58.33333, 58.333334)).toBe(true)
    expect(sameMoodleGrade(58.33, 58.34)).toBe(false)
  })
})
