import type { PrismaClient } from '@prisma/client'
import { prisma as defaultPrisma } from '../../db/prisma.js'

/**
 * Quiénes tienen un permiso: activos, aprobados y con el permiso habilitado en un perfil activo,
 * la misma regla que la autorización (`middlewares/auth.ts`). Con `scope: 'all'`, sólo quien lo
 * tiene para todo el centro.
 *
 * Los avisos de gestión se mandan por permiso y no por rol: un aviso «a los ADMIN» le llegaba sólo
 * a la cuenta del sistema, y no a Secretaría, que es quien hace ese trabajo.
 */
export async function usersWithPermission(
  permissionCode: string,
  scope: 'all' | 'any' = 'all',
  db: PrismaClient = defaultPrisma,
): Promise<string[]> {
  const rows = await db.user.findMany({
    where: {
      isActive: true,
      isApproved: true,
      orgRole: {
        active: true,
        grants: {
          some: {
            enabled: true,
            permission: { code: permissionCode },
            ...(scope === 'all' ? { scope: 'ALL' as const } : {}),
          },
        },
      },
    },
    select: { id: true },
  })
  return rows.map((row) => row.id)
}
