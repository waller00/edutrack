import { describe, expect, it } from 'vitest'
import { apeStudentIds, studentsInView, type ApeGroup } from './ape'

const students = [{ studentId: 'a' }, { studentId: 'b' }, { studentId: 'c' }]
const APE: ApeGroup = {
  reference: { periodId: 'p4', name: '4.ª Entrega' },
  students: [{ studentId: 'b', valueHundredths: 400 }],
  withoutGrade: 0,
}
const ids = (rows: { student: { studentId: string } }[]) => rows.map((row) => row.student.studentId)

describe('apeStudentIds', () => {
  it('sin APE, o si no va nadie, no hay a quién filtrar', () => {
    expect(apeStudentIds(null).size).toBe(0)
    expect(apeStudentIds({ ...APE, students: [] }).size).toBe(0)
    expect([...apeStudentIds(APE)]).toEqual(['b'])
  })
})

describe('studentsInView', () => {
  it('deja a los que van, con su número de lista', () => {
    expect(studentsInView(students, new Set(['b']), false)).toEqual([{ student: { studentId: 'b' }, index: 1 }])
  })

  it('«Todos», o una APE sin nadie, muestran al grupo entero', () => {
    expect(ids(studentsInView(students, new Set(['b']), true))).toEqual(['a', 'b', 'c'])
    expect(ids(studentsInView(students, new Set(), false))).toEqual(['a', 'b', 'c'])
  })

  it('quien tiene algo sin guardar sigue a la vista aunque no vaya', () => {
    expect(ids(studentsInView(students, new Set(['b']), false, (id) => id === 'c'))).toEqual(['b', 'c'])
  })
})
