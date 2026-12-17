import { prisma } from '../../db/prisma.js'
import { resolveMoodleAcademicScope } from '../../integrations/moodle/scope.js'
import { loadRosterForScope } from '../student-attendance/roster.js'
import { describeValue, isReportCardPeriod, officialPeriodValue, previousReportCardPeriod } from './period-closure.js'
import { periodScaleFor } from './period-scale.js'

/**
 * Quiénes van a los Acompañamientos Pedagógicos Específicos (APE) en la materia de una libreta.
 *
 * A la APE de diciembre va quien no llegó a la suficiencia (R en alerta, la misma regla que
 * «Seguimiento del grupo») en la última reunión de boletín, o a quien el liceo le cargó la materia
 * como baja en su ficha. A la de febrero, los mismos menos los que ya la salvaron en diciembre.
 *
 * Es sólo para mostrar: el cierre, las planillas de notas y la lista de esos días abren con ellos y
 * dejan ver a todo el grupo. No limita a quién se califica ni pide nada para cerrar, porque a quién se
 * deriva lo decide el liceo.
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

type ApeBook = { id: string; schoolYearId: string; subjectId: string }

/** Los períodos del ciclo para ese nivel. */
function loadLevelPeriods(schoolYearId: string, level: string): Promise<ApePeriod[]> {
  return prisma.academicPeriod.findMany({
    where: { schoolYearId, level: level as never, isActive: true },
    select: PERIOD_SELECT,
  })
}

/** Las R de esta libreta y lo que el liceo cargó de esta materia: con eso se arma cualquier APE del ciclo. */
async function loadApeInputs(book: ApeBook, periods: readonly ApePeriod[]) {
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
  return {
    values: states.flatMap((state) => state.grades.map((grade) => ({ periodId: state.periodId, ...grade }))),
    pending,
  }
}

/** Lee lo que hace falta de esta libreta y de esta materia; si el período no es una APE, nada. */
export async function loadApeGroup(input: {
  book: ApeBook
  period: ApePeriod & { level: string }
  levels: ScaleLevels
  roster: readonly { studentId: string }[]
}): Promise<ApeGroup | null> {
  const { book, period, levels, roster } = input
  if (!isApePeriod(period)) return null
  const periods = await loadLevelPeriods(book.schoolYearId, period.level)
  return apeGroup({ period, periods, ...(await loadApeInputs(book, periods)), levels, roster })
}

/** Quiénes van a cada APE de una libreta, por período: Calificaciones abre las planillas con ellos. */
export async function loadApeGroups(
  book: ApeBook & {
    courseOfferingId: string
    orientationId: string | null
    courseOrientationId: string | null
    level: string | null
  },
): Promise<Record<string, ApeGroup>> {
  if (!book.level) return {}
  const periods = await loadLevelPeriods(book.schoolYearId, book.level)
  const apes = periods.filter(isApePeriod)
  if (apes.length === 0) return {}
  const [inputs, roster, scale] = await Promise.all([
    loadApeInputs(book, periods),
    loadRosterForScope(book),
    periodScaleFor(book.level),
  ])
  const levels = (scale?.levels ?? []) as ScaleLevels
  const groups: Record<string, ApeGroup> = {}
  for (const period of apes) {
    const group = apeGroup({ period, periods, ...inputs, levels, roster })
    if (group) groups[period.id] = group
  }
  return groups
}

export type ClassApe = { period: { id: string; name: string }; studentIds: string[] }

/**
 * Quiénes van a la APE en la materia de una clase, si ese día cae en un período de APE: la lista abre
 * con ellos. Sin notas, sólo quiénes: la lista la puede estar pasando un suplente.
 */
export async function loadClassApe(input: {
  cohort: {
    schoolYearId: string
    courseOfferingId: string | null
    subjectId: string | null
    orientationId: string | null
    courseOrientationId: string | null
  }
  ymd: string
  roster: readonly { studentId: string }[]
}): Promise<ClassApe | null> {
  const { cohort, ymd, roster } = input
  const scope = resolveMoodleAcademicScope(cohort)
  if (!scope || roster.length === 0) return null
  const current = await prisma.academicPeriod.findMany({
    where: {
      schoolYearId: cohort.schoolYearId,
      isActive: true,
      code: { startsWith: 'APE' },
      startsOn: { lte: new Date(`${ymd}T23:59:59.999Z`) },
      endsOn: { gte: new Date(`${ymd}T00:00:00.000Z`) },
    },
    select: { ...PERIOD_SELECT, level: true },
  })
  if (current.length === 0) return null

  // La libreta de esa clase: la misma clave que las genera a partir del horario.
  const book = await prisma.gradeBook.findUnique({
    where: { scopeKey: scope.key },
    select: { id: true, schoolYearId: true, subjectId: true, courseOffering: { select: { course: { select: { level: true } } } } },
  })
  const period = current.find((p) => p.level === book?.courseOffering?.course?.level)
  if (!book || !period) return null

  const scale = await periodScaleFor(period.level)
  const group = await loadApeGroup({ book, period, levels: (scale?.levels ?? []) as ScaleLevels, roster })
  if (!group) return null
  return { period: { id: period.id, name: period.name }, studentIds: group.students.map((s) => s.studentId) }
}

/**
 * Saber quién va a la APE es una ayuda para mostrar: si falla, la lista o la planilla abre con todo el
 * grupo, en vez de no abrir.
 */
export async function apeOrWholeGroup<T>(wholeGroup: T, load: () => Promise<T>): Promise<T> {
  try {
    return await load()
  } catch (error) {
    console.error('[ape] no se pudo saber quién va; se muestra todo el grupo:', error)
    return wholeGroup
  }
}
