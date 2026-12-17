/**
 * Quiénes van a la APE (Acompañamientos Pedagógicos Específicos) de un período, en pantalla.
 *
 * Lo calcula el servidor (`services/gradebook/ape.ts`). Acá sólo se decide a quién se muestra: las
 * planillas y la lista abren con los que van, y «Todos» trae al resto. No limita a quién se califica.
 */

/** Los que van, como lo mandan las planillas de la libreta (con la R que traían). */
export type ApeGroup = {
  reference: { periodId: string; name: string }
  students: { studentId: string; valueHundredths: number | null }[]
  withoutGrade: number
}

/** Los ids de los que van. Vacío si no hay APE o si no va nadie: en los dos casos se ve a todos. */
export function apeStudentIds(ape: ApeGroup | null | undefined): ReadonlySet<string> {
  return new Set(ape?.students.map((s) => s.studentId))
}

export type NumberedStudent<T> = { student: T; index: number }

/**
 * Los alumnos a la vista, con su número de lista. Con «Sólo APE», los que van y, además, quien tenga
 * algo sin guardar (`isEdited`): lo que se va a guardar siempre está a la vista.
 */
export function studentsInView<T extends { studentId: string }>(
  students: readonly T[],
  going: ReadonlySet<string>,
  wholeGroup: boolean,
  isEdited: (studentId: string) => boolean = () => false,
): NumberedStudent<T>[] {
  const rows = students.map((student, index) => ({ student, index }))
  if (wholeGroup || going.size === 0) return rows
  return rows.filter(({ student }) => going.has(student.studentId) || isEdited(student.studentId))
}
