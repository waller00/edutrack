import { normalizeOrgRoleCode } from './org-role-service.js'

/**
 * Perfiles que ven datos de todo el centro. Secretaría también edita usuarios, así que entre ellos
 * podían dejarse afuera: darlos de baja, pasarlos a pendiente o cambiarles el perfil es de
 * Administración (`profiles.manage`).
 */
export const MANAGEMENT_ROLE_CODES: ReadonlySet<string> = new Set(['SECRETARIA', 'DIRECCION', 'ADSCRIPTO'])

export type AccountStatusChange = { isActive?: boolean; isApproved?: boolean; role?: string }

export type AccountStatusTarget = { id: string; isActive: boolean; isApproved: boolean; roleCode: string }

export type AccountStatusBlock = { code: 'OWN_ACCOUNT_STATUS' | 'MANAGEMENT_ACCOUNT_ADMIN_ONLY'; message: string }

/**
 * Lo que la edición de un usuario no deja hacer, o `null` si puede seguir.
 *
 * - Nadie se da de baja ni se pasa a pendiente a sí mismo: quedaba afuera en el acto (la sesión se
 *   cierra y el ingreso se rechaza) y sólo otra persona podía volver a darlo de alta.
 * - Una cuenta **aprobada** de Secretaría, Dirección o Adscripción la da de baja, la pasa a
 *   pendiente o le cambia el perfil sólo Administración. El perfil también, porque si no la baja
 *   se hacía en dos pasos: pasarla a Docente y darla de baja. Una solicitud todavía pendiente se
 *   sigue revisando como siempre.
 *
 * Sólo cuenta lo que cambia: la ficha manda el estado actual en cada guardado, y reenviarlo no es
 * dar de baja. `canManageProfiles` se consulta sólo si hace falta.
 */
export async function accountStatusBlock(params: {
  change: AccountStatusChange
  target: AccountStatusTarget
  actorId: string | null | undefined
  canManageProfiles: () => Promise<boolean>
}): Promise<AccountStatusBlock | null> {
  const { change, target } = params
  const removesAccess =
    (change.isActive === false && target.isActive) || (change.isApproved === false && target.isApproved)
  if (removesAccess && target.id === params.actorId) {
    return {
      code: 'OWN_ACCOUNT_STATUS',
      message: 'No podés darte de baja ni pasarte a pendiente. Pedíselo a Administración.',
    }
  }
  const changesRole = Boolean(change.role) && normalizeOrgRoleCode(change.role ?? '') !== target.roleCode
  const managementAccount = MANAGEMENT_ROLE_CODES.has(target.roleCode) && target.isApproved
  if (managementAccount && (removesAccess || changesRole) && !(await params.canManageProfiles())) {
    return {
      code: 'MANAGEMENT_ACCOUNT_ADMIN_ONLY',
      message:
        'Dar de baja, pasar a pendiente o cambiarle el perfil a una cuenta de Secretaría, Dirección o Adscripción es de Administración.',
    }
  }
  return null
}
