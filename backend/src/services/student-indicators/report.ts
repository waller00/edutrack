import { prisma } from '../../db/prisma.js'
import { loadAbsenceStreaks, loadAbsenceThresholds, loadGradeDrops, loadLowGrades } from '../student-reports/reports.js'
import type { ReportDoc } from '../reports/model.js'
import { loadAcademicComparison, loadAcademicDashboard, type Ambiguous, type ComparisonDimension, type Level } from './academic.js'
import { loadAttendanceTrend, loadRisk, loadSubjectsApe, loadTrajectory } from './loaders.js'
import {
  buildStudentReport,
  type IndicatorAccess,
  type IndicatorSectionId,
  type ReportPeriod,
  type StudentReportData,
} from './report-sections.js'

/**
 * Carga lo que muestra "Indicadores de estudiantes" para el ciclo y el boletín elegidos, con los
 * mismos servicios que la pantalla y sólo para las secciones que quien descarga puede ver. Desde
 * el Resumen es el informe completo; desde otra sección, sólo se calcula lo de esa sección.
 */

const DIMENSIONS: readonly ComparisonDimension[] = ['SUBJECT', 'COURSE', 'YEAR']

const solved = <T extends object>(result: T | Ambiguous): T | null => ('ambiguous' in result ? null : result)

type Academic = Pick<StudentReportData, 'dashboard' | 'comparisons'>

const NO_ACADEMIC: Academic = { dashboard: null, comparisons: null }

/** Cada dato del informe y el permiso de su fuente. */
type Piece = 'risk' | 'trend' | 'streaks' | 'thresholds' | 'subjectsApe' | 'lowGrades' | 'drops' | 'academic' | 'trajectory'

const ALL_PIECES: readonly Piece[] = ['risk', 'trend', 'streaks', 'thresholds', 'subjectsApe', 'lowGrades', 'drops', 'academic', 'trajectory']

/** Lo que usa cada sección sola (el Resumen usa todo). */
const SECTION_PIECES: Record<Exclude<IndicatorSectionId, 'resumen'>, readonly Piece[]> = {
  rendimiento: ['academic', 'lowGrades', 'drops'],
  materias: ['subjectsApe', 'thresholds', 'streaks', 'risk'],
  asistencia: ['trend', 'streaks', 'thresholds'],
  trayectoria: ['trajectory'],
  riesgo: ['risk'],
}

function pieceAllowed(piece: Piece, access: IndicatorAccess): boolean {
  if (piece === 'academic' || piece === 'trajectory') return access.analytics
  // "Quiénes bajaron" sale de los reportes pero va en Rendimiento: pide los dos permisos.
  if (piece === 'drops') return access.reports && access.analytics
  return access.reports
}

function piecesFor(section: IndicatorSectionId | undefined, access: IndicatorAccess): Set<Piece> {
  const wanted = section && section !== 'resumen' ? SECTION_PIECES[section] : ALL_PIECES
  return new Set(wanted.filter((piece) => pieceAllowed(piece, access)))
}

/** El tablero de notas y las tres comparaciones; entre años, el mismo boletín en cada ciclo. */
async function loadAcademic(schoolYearId: string, period: ReportPeriod | null): Promise<Academic> {
  if (!period) return NO_ACADEMIC
  const level = (period.level ?? undefined) as Level | undefined
  const years = await prisma.schoolYear.findMany({ select: { id: true } })
  const yearsFor = (dimension: ComparisonDimension) => (dimension === 'YEAR' ? years.map((year) => year.id) : [schoolYearId])
  const [dashboard, ...comparisons] = await Promise.all([
    loadAcademicDashboard({ periodId: period.id, level }, schoolYearId),
    ...DIMENSIONS.map((dimension) => loadAcademicComparison({ dimension, years: yearsFor(dimension), periodId: period.id, level })),
  ])
  const byDimension: Academic['comparisons'] = {}
  DIMENSIONS.forEach((dimension, i) => {
    const comparison = solved(comparisons[i])
    if (comparison) byDimension[dimension] = comparison
  })
  return { dashboard: solved(dashboard), comparisons: byDimension }
}

export async function loadStudentIndicatorsReport(params: {
  schoolYearId: string
  period: ReportPeriod | null
  access: IndicatorAccess
  generatedAt: Date
  /** La pestaña desde donde se descarga; sin ella (o con `resumen`), el informe completo. */
  section?: IndicatorSectionId
}): Promise<ReportDoc> {
  const { schoolYearId, period, access, section } = params
  const needs = piecesFor(section, access)
  const periodId = period?.id
  const [year, risk, trend, streaks, thresholds, subjectsApe, lowGrades, drops, academic, trajectory] = await Promise.all([
    prisma.schoolYear.findUnique({ where: { id: schoolYearId }, select: { id: true, label: true } }),
    needs.has('risk') ? loadRisk(schoolYearId, periodId) : null,
    needs.has('trend') ? loadAttendanceTrend(schoolYearId) : null,
    needs.has('streaks') ? loadAbsenceStreaks(schoolYearId) : null,
    needs.has('thresholds') ? loadAbsenceThresholds(schoolYearId) : null,
    needs.has('subjectsApe') ? loadSubjectsApe(schoolYearId) : null,
    periodId && needs.has('lowGrades') ? loadLowGrades(periodId) : null,
    periodId && needs.has('drops') ? loadGradeDrops(periodId) : null,
    needs.has('academic') ? loadAcademic(schoolYearId, period) : NO_ACADEMIC,
    needs.has('trajectory') ? loadTrajectory(schoolYearId) : null,
  ])
  return buildStudentReport(
    {
      access,
      year: year ?? { id: schoolYearId, label: 'Ciclo lectivo' },
      period,
      generatedAt: params.generatedAt,
      risk,
      trend,
      streaks,
      thresholds,
      subjectsApe,
      lowGrades,
      drops,
      ...academic,
      trajectory,
    },
    section,
  )
}
