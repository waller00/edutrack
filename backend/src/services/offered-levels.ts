import type { AcademicLevel } from '@prisma/client'
import { prisma } from '../db/prisma.js'

/**
 * Los niveles (ciclo básico, bachillerato) que el liceo dicta: los de algún curso ofertado.
 *
 * Con un ciclo, los de ese ciclo; sin él, los de los ciclos en curso o planificados. Si no hay
 * ningún curso ofertado todavía (un ciclo que se está armando) devuelve `null`: no se esconde nada,
 * porque no se sabe qué va a dictar.
 */
export async function offeredLevels(schoolYearId?: string | null): Promise<Set<AcademicLevel> | null> {
  const offerings = await prisma.courseOffering.findMany({
    where: {
      isOffered: true,
      isActive: true,
      ...(schoolYearId ? { schoolYearId } : { schoolYear: { status: { in: ['ACTIVE', 'PLANNED'] } } }),
    },
    select: { course: { select: { level: true } } },
  })
  if (offerings.length === 0) return null
  return new Set(offerings.map((offering) => offering.course.level).filter((level): level is AcademicLevel => level !== null))
}

/** ¿Se muestra algo de este nivel? Lo que no tiene nivel, siempre. */
export function isLevelOffered(level: AcademicLevel | null, levels: Set<AcademicLevel> | null): boolean {
  return level === null || levels === null || levels.has(level)
}
