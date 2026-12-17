import { describe, expect, it, vi } from 'vitest'
import { accountStatusBlock, type AccountStatusTarget } from './account-status-guard.js'

const active = (roleCode: string, id = 'u-1'): AccountStatusTarget => ({ id, isActive: true, isApproved: true, roleCode })

function check(change: Parameters<typeof accountStatusBlock>[0]['change'], target: AccountStatusTarget, opts: { actorId?: string; admin?: boolean } = {}) {
  const canManageProfiles = vi.fn(async () => opts.admin ?? false)
  return { result: accountStatusBlock({ change, target, actorId: opts.actorId ?? 'actor', canManageProfiles }), canManageProfiles }
}

describe('accountStatusBlock', () => {
  it('nadie se da de baja ni se pasa a pendiente a sí mismo, ni Administración', async () => {
    for (const change of [{ isActive: false }, { isApproved: false }]) {
      expect((await check(change, active('SECRETARIA', 'yo'), { actorId: 'yo' }).result)?.code).toBe('OWN_ACCOUNT_STATUS')
      expect((await check(change, active('TEACHER', 'yo'), { actorId: 'yo', admin: true }).result)?.code).toBe('OWN_ACCOUNT_STATUS')
    }
  })

  it('reenviar el estado actual de la propia cuenta no es darse de baja', async () => {
    expect(await check({ isActive: true, isApproved: true }, active('SECRETARIA', 'yo'), { actorId: 'yo' }).result).toBeNull()
  })

  it('una cuenta de Secretaría, Dirección o Adscripción la da de baja sólo Administración', async () => {
    for (const role of ['SECRETARIA', 'DIRECCION', 'ADSCRIPTO']) {
      expect((await check({ isActive: false }, active(role)).result)?.code, role).toBe('MANAGEMENT_ACCOUNT_ADMIN_ONLY')
      expect((await check({ isApproved: false }, active(role)).result)?.code, role).toBe('MANAGEMENT_ACCOUNT_ADMIN_ONLY')
      expect(await check({ isActive: false }, active(role), { admin: true }).result, role).toBeNull()
    }
  })

  it('cambiarle el perfil a una de esas cuentas también es de Administración: si no, la baja se hacía en dos pasos', async () => {
    expect((await check({ role: 'teacher' }, active('DIRECCION')).result)?.code).toBe('MANAGEMENT_ACCOUNT_ADMIN_ONLY')
    expect(await check({ role: 'TEACHER' }, active('DIRECCION'), { admin: true }).result).toBeNull()
    // El mismo perfil, aunque venga escrito distinto, no es un cambio.
    expect(await check({ role: ' direccion ' }, active('DIRECCION')).result).toBeNull()
  })

  it('a docentes y personal los sigue dando de baja Secretaría, sin consultar permisos de más', async () => {
    const { result, canManageProfiles } = check({ isActive: false, role: 'STAFF' }, active('TEACHER'))
    expect(await result).toBeNull()
    expect(canManageProfiles).not.toHaveBeenCalled()
  })

  it('una solicitud pendiente se sigue revisando: cambiarle el perfil o darla de baja no está trabado', async () => {
    const pending: AccountStatusTarget = { id: 'u-2', isActive: true, isApproved: false, roleCode: 'DIRECCION' }
    expect(await check({ role: 'TEACHER', isApproved: false }, pending).result).toBeNull()
  })

  it('dar de alta o aprobar no está trabado', async () => {
    const off: AccountStatusTarget = { id: 'u-3', isActive: false, isApproved: true, roleCode: 'SECRETARIA' }
    expect(await check({ isActive: true }, off).result).toBeNull()
  })
})
