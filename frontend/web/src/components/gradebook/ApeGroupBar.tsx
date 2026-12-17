import { formatGrade } from '@/lib/gradebook/grade-scale'

/** Quiénes van a la APE en la materia, como los manda la planilla del período (`ape`). */
export type ApeGroup = {
  reference: { periodId: string; name: string }
  students: { studentId: string; valueHundredths: number | null }[]
  withoutGrade: number
}

/** Por qué va cada uno: la R que traía o, sin ella, que lo derivó el liceo. */
export function apeReason(ape: ApeGroup, studentId: string): string | null {
  const student = ape.students.find((s) => s.studentId === studentId)
  if (!student) return null
  return student.valueHundredths == null
    ? 'Va a APE: lo derivó el liceo'
    : `Va a APE: venía con R ${formatGrade(student.valueHundredths)}`
}

function summary(ape: ApeGroup, total: number): string {
  const count = ape.students.length
  if (count === 0) return `Nadie va a APE en esta materia, según la R de ${ape.reference.name}.`
  const verb = count === 1 ? 'va' : 'van'
  return `${count} de ${total} ${verb} a APE en esta materia.`
}

function withoutGradeText(count: number): string {
  return count === 1 ? '1 alumno no tiene R en esa reunión.' : `${count} alumnos no tienen R en esa reunión.`
}

/**
 * Arriba de la planilla de una APE: cuántos van, cuántos ya tienen R y el cambio entre verlos sólo a
 * ellos o a todo el grupo. Sólo cambia lo que se ve: se puede calificar a cualquiera y el cierre no
 * pide nada distinto.
 */
export default function ApeGroupBar({
  ape,
  total,
  graded,
  wholeGroup,
  onChange,
}: {
  ape: ApeGroup
  total: number
  /** De los que van, cuántos ya tienen R guardada en este período. */
  graded: number
  wholeGroup: boolean
  onChange: (wholeGroup: boolean) => void
}) {
  const count = ape.students.length
  const option = (active: boolean) =>
    `rounded px-3 py-1.5 text-xs font-medium ${active ? 'bg-teal-700 text-white' : 'text-slate-700 hover:bg-slate-100'}`
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
      <div className="min-w-0">
        <p>{summary(ape, total)}</p>
        {(count > 0 || ape.withoutGrade > 0) && (
          <p className="text-xs text-amber-900">
            {count > 0 && `Por la R de ${ape.reference.name} o porque los derivó el liceo. Con R en este período: ${graded} de ${count}. `}
            {ape.withoutGrade > 0 && withoutGradeText(ape.withoutGrade)}
          </p>
        )}
      </div>
      {count > 0 && (
        <fieldset className="flex shrink-0 gap-1 rounded border border-slate-300 bg-white p-0.5">
          <legend className="sr-only">Qué alumnos mostrar</legend>
          <button type="button" aria-pressed={!wholeGroup} onClick={() => onChange(false)} className={option(!wholeGroup)}>
            Sólo APE ({count})
          </button>
          <button type="button" aria-pressed={wholeGroup} onClick={() => onChange(true)} className={option(wholeGroup)}>
            Todos ({total})
          </button>
        </fieldset>
      )}
    </div>
  )
}
