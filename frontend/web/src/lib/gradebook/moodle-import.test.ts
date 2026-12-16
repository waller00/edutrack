import { describe, expect, it } from 'vitest'
import { destinationText, importBlockedReason, moodleModuleLabel, suggestActivityTypeId } from './moodle-import'

/** El catálogo global del liceo. */
const TYPES = [
  { id: 'escrito', code: 'ESCRITO', name: 'Escrito', category: 'ESCRITO' },
  { id: 'prueba', code: 'PRUEBA', name: 'Prueba semestral', category: 'PRUEBA' },
  { id: 'oral', code: 'ORAL', name: 'Oral', category: 'ORAL' },
  { id: 'domiciliario', code: 'TRABAJO_DOMICILIARIO', name: 'Trabajo domiciliario', category: 'OTRAS' },
  { id: 'en-clase', code: 'TRABAJO_EN_CLASE', name: 'Trabajo en clase', category: 'OTRAS' },
  { id: 'proyecto', code: 'PROYECTO', name: 'Proyecto', category: 'OTRAS' },
  { id: 'exposicion', code: 'EXPOSICION', name: 'Exposición', category: 'ORAL' },
  { id: 'laboratorio', code: 'LABORATORIO', name: 'Laboratorio', category: 'OTRAS' },
  { id: 'participacion', code: 'PARTICIPACION', name: 'Participación', category: 'ORAL' },
  { id: 'tarea', code: 'TAREA_MOODLE', name: 'Tarea de Moodle', category: 'OTRAS' },
]

describe('suggestActivityTypeId', () => {
  it.each([
    ['Escrito 1', 'assign', 'escrito'],
    ['Primer parcial', 'assign', 'escrito'],
    ['Prueba semestral de julio', 'quiz', 'prueba'],
    ['Evaluación oral', 'assign', 'oral'],
    ['Exposición del proyecto', 'assign', 'exposicion'],
    ['Participación en clase', null, 'participacion'],
    ['Informe de laboratorio', 'assign', 'laboratorio'],
    ['Práctico 3', 'assign', 'laboratorio'],
    ['Proyecto final', 'workshop', 'proyecto'],
    ['Trabajo en clase', 'assign', 'en-clase'],
    ['Deberes de la semana', 'assign', 'domiciliario'],
  ])('por el nombre: «%s» → %s', (name, itemModule, expected) => {
    expect(suggestActivityTypeId({ name, itemModule }, TYPES)).toBe(expected)
  })

  it.each([
    ['quiz', 'escrito'],
    ['forum', 'participacion'],
    ['assign', 'tarea'],
    ['workshop', 'domiciliario'],
    ['h5pactivity', 'tarea'],
    [null, 'tarea'],
  ])('si el nombre no dice nada, por la clase de actividad: %s → %s', (itemModule, expected) => {
    expect(suggestActivityTypeId({ name: 'Algoritmos en Scratch', itemModule }, TYPES)).toBe(expected)
  })

  it('una pista cuyo tipo no está en el catálogo sigue con la siguiente', () => {
    const sinExposicion = TYPES.filter((t) => t.code !== 'EXPOSICION')
    expect(suggestActivityTypeId({ name: 'Exposición', itemModule: 'assign' }, sinExposicion)).toBe('oral')
  })

  it('sin la tarea de Moodle en el catálogo cae en otro tipo de Otras, y sin catálogo, en nada', () => {
    const custom = [
      { id: 'mio', code: 'MIO', name: 'Mi tipo', category: 'ORAL' },
      { id: 'otras', code: 'VARIOS', name: 'Varios', category: 'OTRAS' },
    ]
    expect(suggestActivityTypeId({ name: 'Algo', itemModule: 'lesson' }, custom)).toBe('otras')
    expect(suggestActivityTypeId({ name: 'Algo', itemModule: 'lesson' }, [])).toBe('')
  })
})

describe('destinationText', () => {
  it('dice la columna de la planilla', () => {
    expect(destinationText({ code: 'ESCRITO', category: 'ESCRITO' })).toBe('Va a Ev (evaluaciones escritas)')
    expect(destinationText({ code: 'ORAL', category: 'ORAL' })).toBe('Va a Or (orales)')
    expect(destinationText({ code: 'PRUEBA', category: 'PRUEBA' })).toBe('Va a Prueba (prueba semestral)')
    expect(destinationText({ code: 'TAREA_MOODLE', category: 'OTRAS' })).toBe('Va a Otras')
  })
})

describe('moodleModuleLabel', () => {
  it('nombra la actividad como la conoce el docente', () => {
    expect(moodleModuleLabel({ itemType: 'mod', itemModule: 'assign' })).toBe('Tarea')
    expect(moodleModuleLabel({ itemType: 'mod', itemModule: 'quiz' })).toBe('Cuestionario')
    expect(moodleModuleLabel({ itemType: 'mod', itemModule: 'algo-raro' })).toBe('Actividad')
    expect(moodleModuleLabel({ itemType: 'manual', itemModule: null })).toBe('Columna manual')
  })
})

describe('importBlockedReason', () => {
  const ready = { selectedCount: 1, missingTypeFor: null, needsPeriod: true, periodId: 'p-1', scaleId: 'sc-1' }

  it('dice lo primero que falta', () => {
    expect(importBlockedReason({ ...ready, selectedCount: 0 })).toBe('Marcá al menos una actividad.')
    expect(importBlockedReason({ ...ready, missingTypeFor: 'Parcial 1' })).toBe('Elegí el tipo de «Parcial 1».')
    expect(importBlockedReason({ ...ready, periodId: '' })).toBe('Elegí el tramo para las actividades nuevas.')
    expect(importBlockedReason({ ...ready, scaleId: '' })).toBe('Elegí la escala.')
  })

  it('sin actividades nuevas no hace falta tramo', () => {
    expect(importBlockedReason({ ...ready, needsPeriod: false, periodId: '' })).toBeNull()
    expect(importBlockedReason(ready)).toBeNull()
  })
})
