import { approvalConfirmMessage, displayUserName, type AdminUserRow } from './users-display'
import { deactivationConfirmParts, type DeactivationImpact } from './deactivation'

/**
 * Las confirmaciones de la pantalla de Usuarios, que antes eran `confirm()` y `prompt()` del
 * navegador. Cada acción dice qué va a pasar con la persona y con qué botón se confirma.
 */

/** Perfiles que ven datos de todo el centro: sus cuentas las da de baja sólo Administración. */
export const MANAGEMENT_ROLE_CODES: ReadonlySet<string> = new Set(['SECRETARIA', 'DIRECCION', 'ADSCRIPTO'])

export type AccountLock = 'OWN' | 'MANAGEMENT' | null

/**
 * Por qué quien mira no puede dar de baja ni pasar a pendiente esta cuenta (ni, si es de gestión,
 * cambiarle el perfil), o `null`. Es la regla del backend (`identity/account-status-guard.ts`): la
 * pantalla no ofrece lo que después falla. Una solicitud todavía pendiente se revisa como siempre.
 */
export function accountLock(
  user: Pick<AdminUserRow, 'id' | 'role' | 'isApproved'>,
  viewer: { id?: string | null; canManageProfiles: boolean },
): AccountLock {
  if (viewer.id && user.id === viewer.id) return 'OWN'
  if (user.isApproved && MANAGEMENT_ROLE_CODES.has(String(user.role).toUpperCase()) && !viewer.canManageProfiles) return 'MANAGEMENT'
  return null
}

export const ACCOUNT_LOCK_HINT: Record<Exclude<AccountLock, null>, string> = {
  OWN: 'Tu propia cuenta no la das de baja ni la pasás a pendiente: pedíselo a Administración.',
  MANAGEMENT:
    'Las cuentas de Secretaría, Dirección y Adscripción las da de baja, las pasa a pendiente o les cambia el perfil sólo Administración.',
}

export type UserConfirmation =
  | { kind: 'save'; user: AdminUserRow; changes: string[] }
  | { kind: 'deactivate'; user: AdminUserRow; impact: DeactivationImpact | null; fromEdit: boolean }
  | { kind: 'activate'; user: AdminUserRow }
  | { kind: 'approval'; user: AdminUserRow; next: boolean }
  | { kind: 'reset-password'; user: AdminUserRow }
  | { kind: 'lock'; user: AdminUserRow; lock: boolean }
  | { kind: 'reject'; user: AdminUserRow }

export type ConfirmationContent = {
  title: string
  message: string
  confirmLabel: string
  tone: 'danger' | 'default'
}

function rejectContent(user: AdminUserRow): ConfirmationContent {
  const notice = user.emailVerifiedAt
    ? 'Le va a llegar un correo avisándole.'
    : 'No se le manda correo: todavía no verificó la dirección.'
  return {
    title: `¿Rechazar la solicitud de ${displayUserName(user)}?`,
    message: `Se borran su cuenta y los datos que cargó al registrarse. ${notice}`,
    confirmLabel: 'Rechazar',
    tone: 'danger',
  }
}

function approvalContent(user: AdminUserRow, next: boolean): ConfirmationContent {
  if (next) {
    return { title: 'Aprobar solicitud', message: approvalConfirmMessage(user), confirmLabel: 'Aprobar', tone: 'default' }
  }
  return {
    title: `¿Pasar a ${displayUserName(user)} a pendiente?`,
    message: 'No va a poder entrar hasta que se apruebe de nuevo su cuenta.',
    confirmLabel: 'Pasar a pendiente',
    tone: 'danger',
  }
}

function lockContent(user: AdminUserRow, lock: boolean): ConfirmationContent {
  const name = displayUserName(user)
  if (lock) {
    return {
      title: `¿Bloquear a ${name} 15 minutos?`,
      message: 'No va a poder entrar hasta que pasen los 15 minutos o lo desbloquees.',
      confirmLabel: 'Bloquear',
      tone: 'danger',
    }
  }
  return { title: `¿Desbloquear a ${name}?`, message: 'Vuelve a poder entrar ahora.', confirmLabel: 'Desbloquear', tone: 'default' }
}

/** Título, texto y botón de cada confirmación. */
export function confirmationContent(c: UserConfirmation): ConfirmationContent {
  const name = displayUserName(c.user)
  switch (c.kind) {
    case 'save':
      return {
        title: `¿Guardar los cambios de ${name}?`,
        message: c.changes.length > 0 ? c.changes.map((change) => `• ${change}`).join('\n') : 'No hay cambios. Se guarda igual.',
        confirmLabel: 'Guardar cambios',
        tone: 'default',
      }
    case 'deactivate': {
      const { title, body } = deactivationConfirmParts(name, c.impact)
      return { title, message: body, confirmLabel: 'Dar de baja', tone: 'danger' }
    }
    case 'activate':
      return {
        title: `¿Dar de alta a ${name}?`,
        message: 'Vuelve a poder entrar. Lo que se canceló cuando se lo dio de baja no vuelve.',
        confirmLabel: 'Dar de alta',
        tone: 'default',
      }
    case 'approval':
      return approvalContent(c.user, c.next)
    case 'reset-password':
      return {
        title: 'Restablecer contraseña',
        message: `¿Enviar el correo de restablecimiento de contraseña a ${c.user.email}?`,
        confirmLabel: 'Enviar correo',
        tone: 'default',
      }
    case 'lock':
      return lockContent(c.user, c.lock)
    case 'reject':
      return rejectContent(c.user)
  }
}
