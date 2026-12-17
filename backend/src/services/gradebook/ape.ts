import { prisma } from '../../db/prisma.js'
import { describeValue, isReportCardPeriod, officialPeriodValue, previousReportCardPeriod } from './period-closure.js'

/**
 * Quiénes van a los Acompañamientos Pedagógicos Específicos (APE) en la materia de una libreta.
 *
 * A la APE de diciembre va quien no llegó a la suficiencia (R en alerta, la misma regla que
 * «Seguimiento del grupo») en la última reunión de boletín, o a quien el liceo le cargó la materia
 * como baja en su ficha. A la de febrero, los mismos menos los que ya la salvaron en diciembre.
 *
 * Es sólo para mostrar: la planilla de cierre abre con ellos y deja ver a todo el grupo. No limita a
 * quién se califica ni pide nada para cerrar, porque a quién se deriva lo decide el liceo.
 */

type ScaleLevels = Parameters<typeof describeValue>[1]

type ApePeriod = {
  id: string
  name: string
  code: string
  kind: string
  sortOrder: number
  isMeeting: boolean
  requiresGeneralGrade: boolean
  requiresConceptualJudgement: boolean
}

type PeriodValue = { periodId: string; studentId: string; meetingValueHundredths: number | null }

type PendingRow = { studentId: string; apeDecember: string | null }

export type ApeGroup = {
  /** La reunión de boletín de la que sale quién va. */
  reference: { periodId: string; name: string }
  /** Los que van, en el orden de la lista, con la R que traían (`null`: sin R, derivado por el liceo). */
  students: { studentId: string; valueHundredths: number | null }[]
  /** Los que no tienen R en esa reunión y nadie derivó: no se sabe si van. */
  withoutGrade: number
}

/** Diciembre y febrero de EBI. En EMS no hay APE: esos períodos son exámenes. */
export function isApePeriod(period: { code: string }): boolean {
  return period.code.startsWith('APE')
}

/** `null` si el período no es una APE o si todavía no hay con qué saber quién va. */
export function apeGroup(input: {
  period: ApePeriod
  periods: readonly ApePeriod[]
  values: readonly PeriodValue[]
  pending: readonly PendingRow[]
  levels: ScaleLevels
  roster: readonly { studentId: string }[]
}): ApeGroup | null {
  const { period, levels } = input
  if (!isApePeriod(period)) return null
  const reference = previousReportCardPeriod(period, input.periods)
  if (!reference) return null

  const valuesOf = (periodId: string) =>
    new Map(input.values.filter((v) => v.periodId === periodId).map((v) => [v.studentId, officialPeriodValue(v)]))
  const isAlert = (value: number) => Boolean(describeValue(value, levels)?.isAlert)

  const before = valuesOf(reference.id)
  const pending = new Map(input.pending.map((row) => [row.studentId, row]))
  const graded = input.roster.some((s) => before.get(s.studentId) != null)
  if (!graded && pending.size === 0) return null

  const earlierApes = input.periods.filter((p) => isApePeriod(p) && p.sortOrder < period.sortOrder).map((p) => valuesOf(p.id))
  const alreadyPassed = (studentId: string) =>
    earlierApes.length > 0 &&
    (pending.get(studentId)?.apeDecember === 'PASSED' ||
      earlierApes.some((values) => {
        const value = values.get(studentId)
        return value != null && !isAlert(value)
      }))

  const students: ApeGroup['students'] = []
  let withoutGrade = 0
  for (const { studentId } of input.roster) {
    const value = before.get(studentId) ?? null
    const goes = pending.has(studentId) || (value != null && isAlert(value))
    if (goes && !alreadyPassed(studentId)) students.push({ studentId, valueHundredths: value })
    if (!goes && value == null) withoutGrade++
  }
  return { reference: { periodId: reference.id, name: reference.name }, students, withoutGrade }
}

const PERIOD_SELECT = {
  id: true,
  name: true,
  code: true,
  kind: true,
  sortOrder: true,
  isMeeting: true,
  requiresGeneralGrade: true,
  requiresConceptualJudgement: true,
} as const

/** Lee lo que hace falta de esta libreta y de esta materia; si el período no es una APE, nada. */
export async function loadApeGroup(input: {
  book: { id: string; schoolYearId: string; subjectId: string }
  period: ApePeriod & { level: string }
  levels: ScaleLevels
  roster: readonly { studentId: string }[]
}): Promise<ApeGroup | null> {
  const { book, period, levels, roster } = input
  if (!isApePeriod(period)) return null
  const periods = await prisma.academicPeriod.findMany({
    where: { schoolYearId: book.schoolYearId, level: period.level as never, isActive: true },
    select: PERIOD_SELECT,
  })
  const relevant = periods.filter((p) => isApePeriod(p) || isReportCardPeriod(p)).map((p) => p.id)
  const [states, pending] = await Promise.all([
    prisma.gradeBookPeriod.findMany({
      where: { gradeBookId: book.id, periodId: { in: relevant } },
      select: { periodId: true, grades: { select: { studentId: true, meetingValueHundredths: true } } },
    }),
    prisma.studentPendingSubject.findMany({
      where: { schoolYearId: book.schoolYearId, subjectId: book.subjectId, origin: 'FAILED_THIS_YEAR' },
      select: { studentId: true, apeDecember: true },
    }),
  ])
  return apeGroup({
    period,
    periods,
    values: states.flatMap((state) => state.grades.map((grade) => ({ periodId: state.periodId, ...grade }))),
    pending,
    levels,
    roster,
  })
}
