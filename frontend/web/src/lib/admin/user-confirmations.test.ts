import { describe, expect, it } from 'vitest'
import { accountLock, confirmationContent } from './user-confirmations'
import type { AdminUserRow } from './users-display'

const user = (extra: Partial<AdminUserRow> = {}) =>
  ({ id: 'u1', email: 'ana@liceo.uy', role: 'TEACHER', firstName: 'Ana', lastName: 'Rey', isApproved: true, isActive: true, emailVerifiedAt: '2026-01-01', ...extra }) as AdminUserRow

describe('accountLock', () => {
  it('la propia cuenta nunca se da de baja desde la pantalla', () => {
    expect(accountLock(user({ id: 'yo' }), { id: 'yo', canManageProfiles: true })).toBe('OWN')
  })

  it('las cuentas aprobadas de gestión las toca sólo quien gestiona perfiles', () => {
    for (const role of ['SECRETARIA', 'DIRECCION', 'ADSCRIPTO']) {
      expect(accountLock(user({ role }), { id: 'otro', canManageProfiles: false }), role).toBe('MANAGEMENT')
      expect(accountLock(user({ role }), { id: 'otro', canManageProfiles: true }), role).toBeNull()
    }
  })

  it('una solicitud pendiente y un docente no están trabados', () => {
    expect(accountLock(user({ role: 'DIRECCION', isApproved: false }), { id: 'otro', canManageProfiles: false })).toBeNull()
    expect(accountLock(user(), { id: 'otro', canManageProfiles: false })).toBeNull()
  })
})

describe('confirmationContent', () => {
  it('bloquear y desbloquear dicen qué pasa, con botones distintos', () => {
    expect(confirmationContent({ kind: 'lock', user: user(), lock: true })).toMatchObject({ confirmLabel: 'Bloquear', tone: 'danger' })
    expect(confirmationContent({ kind: 'lock', user: user(), lock: false })).toEqual({
      title: '¿Desbloquear a Ana Rey?',
      message: 'Vuelve a poder entrar ahora.',
      confirmLabel: 'Desbloquear',
      tone: 'default',
    })
  })

  it('guardar la ficha lista los cambios, uno por renglón', () => {
    expect(confirmationContent({ kind: 'save', user: user(), changes: ['Nombre: Ana → Anita', 'Rol: Docente → Personal'] }).message).toBe(
      '• Nombre: Ana → Anita\n• Rol: Docente → Personal',
    )
  })

  it('la baja pone la pregunta como título y lo que se conserva y cancela en el texto', () => {
    const content = confirmationContent({ kind: 'deactivate', user: user(), impact: null, fromEdit: false })
    expect(content.title).toBe('¿Dar de baja a Ana Rey?')
    expect(content.message).toMatch(/^Se conserva todo lo que ya pasó/)
    expect(content).toMatchObject({ confirmLabel: 'Dar de baja', tone: 'danger' })
  })

  it('rechazar avisa si va a llegar correo', () => {
    expect(confirmationContent({ kind: 'reject', user: user() }).message).toMatch(/Le va a llegar un correo/)
    expect(confirmationContent({ kind: 'reject', user: user({ emailVerifiedAt: null }) }).message).toMatch(/No se le manda correo/)
  })
})
