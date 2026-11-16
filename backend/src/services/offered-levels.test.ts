import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prismaMock } = vi.hoisted(() => ({ prismaMock: { courseOffering: { findMany: vi.fn() } } }))
vi.mock('../db/prisma.js', () => ({ prisma: prismaMock }))

import { isLevelOffered, offeredLevels } from './offered-levels.js'

beforeEach(() => vi.clearAllMocks())

describe('offeredLevels', () => {
  it('los niveles de los cursos ofertados del ciclo', async () => {
    prismaMock.courseOffering.findMany.mockResolvedValue([{ course: { level: 'EBI' } }, { course: { level: 'EBI' } }, { course: { level: null } }])
    expect(await offeredLevels('sy-1')).toEqual(new Set(['EBI']))
    expect(prismaMock.courseOffering.findMany.mock.calls[0][0].where).toEqual({ isOffered: true, isActive: true, schoolYearId: 'sy-1' })
  })

  it('sin ciclo, los de los ciclos en curso o planificados', async () => {
    prismaMock.courseOffering.findMany.mockResolvedValue([{ course: { level: 'EMS' } }])
    expect(await offeredLevels()).toEqual(new Set(['EMS']))
    expect(prismaMock.courseOffering.findMany.mock.calls[0][0].where).toEqual({
      isOffered: true,
      isActive: true,
      schoolYear: { status: { in: ['ACTIVE', 'PLANNED'] } },
    })
  })

  it('sin ningún curso ofertado no se sabe qué se dicta: no esconde nada', async () => {
    prismaMock.courseOffering.findMany.mockResolvedValue([])
    const levels = await offeredLevels('sy-1')
    expect(levels).toBeNull()
    expect(isLevelOffered('EMS', levels)).toBe(true)
  })

  it('lo que no tiene nivel se muestra siempre', () => {
    const levels = new Set(['EBI'] as const)
    expect(isLevelOffered('EBI', new Set(levels))).toBe(true)
    expect(isLevelOffered('EMS', new Set(levels))).toBe(false)
    expect(isLevelOffered(null, new Set(levels))).toBe(true)
  })
})
