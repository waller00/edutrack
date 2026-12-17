import { formatGrade } from '@/lib/gradebook/grade-scale'
import type { ApeGroup } from '@/lib/gradebook/ape'

/** Por qué va cada uno: la R que traía o, sin ella, que lo derivó el liceo. */
export function apeReason(ape: ApeGroup, studentId: string): string | null {
  const student = ape.students.find((s) => s.studentId === studentId)
  if (!student) return null
  return student.valueHundredths == null
    ? 'Va a APE: lo derivó el liceo'
    : `Va a APE: venía con R ${formatGrade(student.valueHundredths)}`
}

/** «6 de 31 van a APE en esta materia.» */
export function apeCountText(count: number, total: number): string {
  return `${count} de ${total} ${count === 1 ? 'va' : 'van'} a APE en esta materia.`
}

function withoutGradeText(count: number): string {
  return count === 1 ? '1 alumno no tiene R en esa reunión.' : `${count} alumnos no tienen R en esa reunión.`
}

/** Cuántos van a la APE y el cambio entre verlos sólo a ellos o a todo el grupo. Sólo cambia lo que se ve. */
export function ApeFilterBar({
  summary,
  detail,
  count,
  total,
  wholeGroup,
  onChange,
}: {
  summary: string
  detail?: string | null
  count: number
  total: number
  wholeGroup: boolean
  onChange: (wholeGroup: boolean) => void
}) {
  const option = (active: boolean) =>
    `min-h-9 rounded px-3 py-1.5 text-xs font-medium ${active ? 'bg-teal-700 text-white' : 'text-slate-700 hover:bg-slate-100'}`
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
      <div className="min-w-0">
        <p>{summary}</p>
        {detail && <p className="text-xs text-amber-900">{detail}</p>}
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

/**
 * Arriba de una planilla de notas de una APE: cuántos van y por qué. Se puede calificar a cualquiera y
 * el cierre no pide nada distinto.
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
  /** En el cierre: de los que van, cuántos ya tienen R guardada en este período. */
  graded?: number
  wholeGroup: boolean
  onChange: (wholeGroup: boolean) => void
}) {
  const count = ape.students.length
  const detail = [
    count > 0 ? `Por la R de ${ape.reference.name} o porque los derivó el liceo.` : null,
    count > 0 && graded !== undefined ? `Con R en este período: ${graded} de ${count}.` : null,
    ape.withoutGrade > 0 ? withoutGradeText(ape.withoutGrade) : null,
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <ApeFilterBar
      summary={count === 0 ? `Nadie va a APE en esta materia, según la R de ${ape.reference.name}.` : apeCountText(count, total)}
      detail={detail}
      count={count}
      total={total}
      wholeGroup={wholeGroup}
      onChange={onChange}
    />
  )
}
