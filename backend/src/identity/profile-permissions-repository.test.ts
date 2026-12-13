import { describe, it, expect, beforeEach, vi } from 'vitest'

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    orgRole: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), upsert: vi.fn() },
    permission: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), upsert: vi.fn(), updateMany: vi.fn() },
    rolePermission: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn(), upsert: vi.fn(), create: vi.fn(), count: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('../db/prisma.js', () => ({ prisma: prismaMock }))
vi.mock('./org-role-seed.js', () => ({
  ensureBuiltinOrgRoles: vi.fn().mockResolvedValue(undefined),
  RETIRED_ORG_ROLE_CODES: ['INSPECCION'],
}))

import {
  listPermissionCatalog,
  profilePermissionsResponse,
  updateRolePermissionGrant,
  replaceRolePermissionGrants,
  createProfileRoleWithPermissions,
  createCustomPermissionForRole,
  roleHasPermissionAssignment,
  loadProfilePermissionsStore,
  upsertCanonicalProfilePermissions,
  ensureDefaultProfilePermissionsIfNeeded,
} from './profile-permissions-repository.js'
import { BUILTIN_PROFILE_ROLES } from './profile-permissions-defaults.js'

beforeEach(() => {
  vi.clearAllMocks()
  prismaMock.$transaction.mockImplementation(async (input: any) =>
    typeof input === 'function' ? input(prismaMock) : Promise.all(input),
  )
})

describe('profilePermissionsResponse (puro)', () => {
  it('marca source system/custom según defaults built-in', () => {
    const store = {
      ADMIN: [{ id: 'users.read', module: 'Usuarios', action: 'read', label: 'Ver', enabled: true, scope: 'all' as const }],
      COORD: [{ id: 'x.y', module: 'X', action: 'y', label: 'XY', enabled: true, scope: 'own' as const }],
    }
    const out = profilePermissionsResponse(store, [
      { code: 'ADMIN', label: 'Admin' },
      { code: 'COORD', label: 'Coordinación' },
    ])
    expect(out.roles[0].permissions[0].source).toBe('system')
    expect(out.roles[1].permissions[0].source).toBe('custom')
  })

  it('rol sin filas en store → permissions vacío', () => {
    const out = profilePermissionsResponse({}, [{ code: 'STAFF', label: 'Staff' }])
    expect(out.roles[0].permissions).toEqual([])
  })

  it('dice qué permisos fija el sistema en cada perfil, con su motivo', () => {
    const out = profilePermissionsResponse({}, [
      { code: 'ADMIN', label: 'Administrador', builtIn: true },
      { code: 'DIRECCION', label: 'Dirección', builtIn: true },
      { code: 'COORD', label: 'Coordinación', builtIn: false },
    ])
    const [admin, direccion, coord] = out.roles
    expect(admin.builtIn).toBe(true)
    expect(admin.locks['gradebook.grade']).toMatchObject({ enabled: true, scope: 'all' })
    expect(direccion.locks['gradebook.grade']).toMatchObject({ enabled: true, scope: 'all', reason: expect.stringMatching(/libretas y estudiantes/) })
    expect(direccion.locks['tuition.manage']).toMatchObject({ enabled: false, reason: expect.stringMatching(/mensualidades/) })
    expect(coord.builtIn).toBe(false)
    expect(coord.locks).toEqual({})
  })

  it('un permiso que dejó de ser del perfil y sigue prendido no queda fijo: se puede apagar', () => {
    const store = {
      TEACHER: [{ id: 'events.update', module: 'Agenda', action: 'update', label: 'Editar', enabled: true, scope: 'own' as const }],
    }
    const out = profilePermissionsResponse(store, [{ code: 'TEACHER', label: 'Docente', builtIn: true }])
    expect(out.roles[0].locks['events.update']).toBeUndefined()
    expect(out.roles[0].locks['events.create']).toMatchObject({ enabled: false, reason: 'No corresponde a este perfil.' })
  })
})

describe('listPermissionCatalog', () => {
  it('mapea code/module/action/label/source', async () => {
    prismaMock.permission.findMany.mockResolvedValueOnce([
      { code: 'users.read', module: 'Usuarios', action: 'read', isSystem: true, roleGrants: [{ label: 'Ver usuarios' }] },
      { code: 'x.y', module: 'X', action: 'y', isSystem: false, roleGrants: [] },
    ])
    const out = await listPermissionCatalog()
    expect(out[0]).toMatchObject({ id: 'users.read', label: 'Ver usuarios', source: 'system' })
    expect(out[1]).toMatchObject({ id: 'x.y', label: 'x.y', source: 'custom' })
  })

  it('no ofrece los permisos que ninguna ruta consulta', async () => {
    prismaMock.permission.findMany.mockResolvedValueOnce([])
    await listPermissionCatalog()
    expect(prismaMock.permission.findMany.mock.calls[0][0].where).toEqual({
      code: { notIn: ['licenses.approve', 'attendance.biometric', 'attendance.create'] },
    })
  })
})

describe('updateRolePermissionGrant', () => {
  it('null si rol inexistente', async () => {
    prismaMock.orgRole.findFirst.mockResolvedValueOnce(null)
    expect(await updateRolePermissionGrant('NOPE', 'users.read', { enabled: false })).toBeNull()
  })
  it('null si permiso inexistente', async () => {
    prismaMock.orgRole.findFirst.mockResolvedValueOnce({ id: 'r1' })
    prismaMock.permission.findUnique.mockResolvedValueOnce(null)
    expect(await updateRolePermissionGrant('ADMIN', 'nope', {})).toBeNull()
  })
  it('null si no hay grant existente', async () => {
    prismaMock.orgRole.findFirst.mockResolvedValueOnce({ id: 'r1' })
    prismaMock.permission.findUnique.mockResolvedValueOnce({ id: 'p1' })
    prismaMock.rolePermission.findUnique.mockResolvedValueOnce(null)
    expect(await updateRolePermissionGrant('ADMIN', 'users.read', {})).toBeNull()
  })
  it('actualiza enabled/scope/label cuando existe', async () => {
    prismaMock.orgRole.findFirst.mockResolvedValueOnce({ id: 'r1' })
    prismaMock.permission.findUnique.mockResolvedValueOnce({ id: 'p1' })
    prismaMock.rolePermission.findUnique.mockResolvedValueOnce({ roleId: 'r1', permissionId: 'p1' })
    prismaMock.rolePermission.update.mockResolvedValueOnce({})
    const res = await updateRolePermissionGrant('ADMIN', 'users.read', { enabled: false, scope: 'all', label: 'X' })
    expect(res).not.toBeNull()
    expect(prismaMock.rolePermission.update).toHaveBeenCalled()
  })
  it('no toca un permiso que fija el sistema, salvo su nombre visible', async () => {
    const existing = () => {
      prismaMock.orgRole.findFirst.mockResolvedValueOnce({ id: 'r1' })
      prismaMock.permission.findUnique.mockResolvedValueOnce({ id: 'p1' })
      prismaMock.rolePermission.findUnique.mockResolvedValueOnce({ roleId: 'r1', permissionId: 'p1' })
    }
    existing()
    const locked = await updateRolePermissionGrant('DIRECCION', 'tuition.manage', { enabled: true })
    expect(locked).toMatchObject({ locked: { reason: expect.stringMatching(/mensualidades/) } })
    expect(prismaMock.rolePermission.update).not.toHaveBeenCalled()

    existing()
    prismaMock.rolePermission.update.mockResolvedValueOnce({})
    await updateRolePermissionGrant('DIRECCION', 'gradebook.grade', { label: 'Calificar' })
    expect(prismaMock.rolePermission.update).toHaveBeenCalledTimes(1)
  })
})

describe('replaceRolePermissionGrants', () => {
  it('NO_ROLE si rol inexistente', async () => {
    prismaMock.orgRole.findFirst.mockResolvedValueOnce(null)
    expect(await replaceRolePermissionGrants('NOPE', [])).toEqual({ error: 'NO_ROLE' })
  })
  it('NO_PERMISSION si hay códigos inexistentes', async () => {
    prismaMock.orgRole.findFirst.mockResolvedValueOnce({ id: 'r1' })
    prismaMock.permission.findMany.mockResolvedValueOnce([{ code: 'a.b', id: 'p1' }])
    const res = await replaceRolePermissionGrants('ADMIN', [
      { id: 'a.b', enabled: true },
      { id: 'missing', enabled: true },
    ])
    expect(res).toMatchObject({ error: 'NO_PERMISSION', missing: ['missing'] })
  })
  it('ok hace upsert en transacción', async () => {
    prismaMock.orgRole.findFirst.mockResolvedValueOnce({ id: 'r1' })
    prismaMock.permission.findMany.mockResolvedValueOnce([{ code: 'a.b', id: 'p1' }])
    prismaMock.rolePermission.upsert.mockResolvedValue({})
    prismaMock.rolePermission.updateMany.mockResolvedValue({ count: 0 })
    const res = await replaceRolePermissionGrants('ADMIN', [{ id: 'a.b', enabled: true, scope: 'all', label: 'AB' }])
    expect(res).toEqual({ ok: true })
    expect(prismaMock.rolePermission.upsert).toHaveBeenCalled()
  })
  it('deja como están los permisos que fija el sistema', async () => {
    prismaMock.orgRole.findFirst.mockResolvedValueOnce({ id: 'r1' })
    prismaMock.permission.findMany.mockResolvedValueOnce([
      { code: 'gradebook.grade', id: 'p-grade' },
      { code: 'users.read', id: 'p-users' },
      { code: 'messaging.use', id: 'p-msg' },
    ])
    prismaMock.rolePermission.upsert.mockResolvedValue({})
    // Dirección está fija permiso por permiso: sólo sus avisos y mensajes se pueden tocar.
    await replaceRolePermissionGrants('DIRECCION', [
      { id: 'gradebook.grade', enabled: false },
      { id: 'users.read', enabled: true, scope: 'all' },
      { id: 'messaging.use', enabled: true, scope: 'own' },
    ])
    const touched = prismaMock.rolePermission.upsert.mock.calls.map(([args]: any) => args.where.roleId_permissionId.permissionId)
    expect(touched).toEqual(['p-msg'])
  })
  it('un permiso que dejó de ser del perfil se puede apagar, pero no prender', async () => {
    prismaMock.orgRole.findFirst.mockResolvedValue({ id: 'r1' })
    prismaMock.permission.findMany.mockResolvedValue([{ code: 'events.update', id: 'p-ev' }])
    prismaMock.rolePermission.upsert.mockResolvedValue({})

    await replaceRolePermissionGrants('TEACHER', [{ id: 'events.update', enabled: true, scope: 'own' }])
    expect(prismaMock.rolePermission.upsert).not.toHaveBeenCalled()

    await replaceRolePermissionGrants('TEACHER', [{ id: 'events.update', enabled: false }])
    expect(prismaMock.rolePermission.upsert).toHaveBeenCalledTimes(1)
  })
})

describe('createProfileRoleWithPermissions', () => {
  it('NO_PERMISSION con códigos faltantes', async () => {
    prismaMock.permission.findMany.mockResolvedValueOnce([])
    const res = await createProfileRoleWithPermissions({ code: 'COORD', label: 'C', grants: [{ id: 'x.y', enabled: true }] })
    expect(res).toMatchObject({ error: 'NO_PERMISSION' })
  })
  it('crea rol + grants', async () => {
    prismaMock.permission.findMany.mockResolvedValueOnce([{ code: 'x.y', id: 'p1' }])
    prismaMock.orgRole.findFirst.mockResolvedValueOnce({ sortOrder: 100 })
    prismaMock.orgRole.create.mockResolvedValueOnce({ id: 'r-new' })
    prismaMock.rolePermission.create.mockResolvedValue({})
    const res = await createProfileRoleWithPermissions({ code: 'COORD', label: 'C', grants: [{ id: 'x.y', enabled: true }] })
    expect(res).toEqual({ ok: true })
  })
  it('EXISTS ante P2002', async () => {
    prismaMock.permission.findMany.mockResolvedValueOnce([{ code: 'x.y', id: 'p1' }])
    prismaMock.$transaction.mockRejectedValueOnce({ code: 'P2002' })
    const res = await createProfileRoleWithPermissions({ code: 'COORD', label: 'C', grants: [{ id: 'x.y', enabled: true }] })
    expect(res).toEqual({ error: 'EXISTS' })
  })
})

describe('createCustomPermissionForRole', () => {
  it('NO_ROLE si rol inexistente', async () => {
    prismaMock.orgRole.findFirst.mockResolvedValueOnce(null)
    const res = await createCustomPermissionForRole('NOPE', { module: 'M', action: 'a', label: 'L', enabled: true, scope: 'own' })
    expect(res).toEqual({ error: 'NO_ROLE' })
  })
  it('crea permiso nuevo y grant', async () => {
    prismaMock.orgRole.findFirst.mockResolvedValueOnce({ id: 'r1' })
    prismaMock.permission.findUnique.mockResolvedValueOnce(null)
    prismaMock.permission.create.mockResolvedValueOnce({ id: 'p-new' })
    prismaMock.rolePermission.create.mockResolvedValueOnce({})
    const res = await createCustomPermissionForRole('COORD', { module: 'Reportes', action: 'export', label: 'Exportar', enabled: true, scope: 'all' })
    expect(res).toEqual({ ok: true })
  })
  it('EXISTS ante P2002 al crear grant', async () => {
    prismaMock.orgRole.findFirst.mockResolvedValueOnce({ id: 'r1' })
    prismaMock.permission.findUnique.mockResolvedValueOnce({ id: 'p1' })
    prismaMock.rolePermission.create.mockRejectedValueOnce({ code: 'P2002' })
    const res = await createCustomPermissionForRole('COORD', { module: 'M', action: 'a', label: 'L', enabled: true, scope: 'own' })
    expect(res).toEqual({ error: 'EXISTS' })
  })
  it('LOCKED si el permiso lo fija el sistema en ese perfil', async () => {
    prismaMock.orgRole.findFirst.mockResolvedValueOnce({ id: 'r1' })
    const res = await createCustomPermissionForRole('ADSCRIPTO', { module: 'gradebook', action: 'endorse', label: 'Visar', enabled: true, scope: 'all' })
    expect(res).toMatchObject({ error: 'LOCKED', reason: expect.stringMatching(/Visar libretas es de Dirección/) })
    expect(prismaMock.rolePermission.create).not.toHaveBeenCalled()
  })
})

describe('roleHasPermissionAssignment', () => {
  it('false si falta rol/permiso/grant', async () => {
    prismaMock.orgRole.findFirst.mockResolvedValueOnce(null)
    expect(await roleHasPermissionAssignment('NOPE', 'a.b')).toBe(false)
    prismaMock.orgRole.findFirst.mockResolvedValueOnce({ id: 'r1' })
    prismaMock.permission.findUnique.mockResolvedValueOnce(null)
    expect(await roleHasPermissionAssignment('ADMIN', 'nope')).toBe(false)
  })
  it('true cuando existe el grant', async () => {
    prismaMock.orgRole.findFirst.mockResolvedValueOnce({ id: 'r1' })
    prismaMock.permission.findUnique.mockResolvedValueOnce({ id: 'p1' })
    prismaMock.rolePermission.findUnique.mockResolvedValueOnce({ roleId: 'r1', permissionId: 'p1' })
    expect(await roleHasPermissionAssignment('ADMIN', 'users.read')).toBe(true)
  })
})

describe('seed de matriz canónica', () => {
  function seedMocks() {
    prismaMock.orgRole.findUnique.mockResolvedValue({ id: 'r1' })
    prismaMock.permission.upsert.mockResolvedValue({ id: 'p1' })
    prismaMock.rolePermission.upsert.mockResolvedValue({})
    prismaMock.rolePermission.updateMany.mockResolvedValue({ count: 0 })
  }

  it('upsertCanonicalProfilePermissions siembra permisos de built-ins', async () => {
    seedMocks()
    await upsertCanonicalProfilePermissions()
    expect(prismaMock.permission.upsert).toHaveBeenCalled()
    expect(prismaMock.rolePermission.upsert).toHaveBeenCalled()
  })

  it('omite roles built-in inexistentes (orgRole null)', async () => {
    prismaMock.orgRole.findUnique.mockResolvedValue(null)
    await upsertCanonicalProfilePermissions()
    expect(prismaMock.permission.upsert).not.toHaveBeenCalled()
  })

  it('ensureDefaultProfilePermissionsIfNeeded con matriz existente refuerza presencia', async () => {
    seedMocks()
    prismaMock.rolePermission.count.mockResolvedValue(10)
    await ensureDefaultProfilePermissionsIfNeeded()
    expect(prismaMock.permission.upsert).toHaveBeenCalled()
  })

  it('al arrancar renombra los módulos viejos, también los de permisos que ya no están en la matriz', async () => {
    // "Asistencias" y "Pase de lista" se confundían en Roles / Perfiles igual que en el menú.
    // `attendance.create` ya no es de la matriz, así que el upsert no lo toca: va por nombre.
    seedMocks()
    prismaMock.rolePermission.count.mockResolvedValue(10)
    await ensureDefaultProfilePermissionsIfNeeded()
    const renames = prismaMock.permission.updateMany.mock.calls.map(([args]: any) => [args.where.module, args.data.module])
    expect(renames).toEqual(
      expect.arrayContaining([
        ['Asistencias', 'Asistencia del personal'],
        ['Pase de lista', 'Asistencia de estudiantes'],
        ['Analytics', 'Indicadores del personal'],
      ]),
    )
    const attendanceRead = prismaMock.permission.upsert.mock.calls.find(([args]: any) => args.where.code === 'attendance.read')
    expect(attendanceRead?.[0].update.module).toBe('Asistencia del personal')
  })

  it('al arrancar le apaga a Dirección y a Adscripción el personal, lo académico, las mensualidades y la auditoría', async () => {
    seedMocks()
    prismaMock.rolePermission.count.mockResolvedValue(10)
    await ensureDefaultProfilePermissionsIfNeeded()
    for (const role of ['DIRECCION', 'ADSCRIPTO']) {
      const revoked = prismaMock.rolePermission.updateMany.mock.calls.find(
        ([args]: any) => args.where.orgRole?.code === role && args.data.enabled === false,
      )
      const codes: string[] = revoked?.[0].where.permission.code.in ?? []
      expect(codes, role).toEqual(
        expect.arrayContaining(['users.read', 'analytics.read', 'reports.read', 'courses.read', 'tuition.manage', 'audit.read', 'settings.manage']),
      )
      // Las libretas ya no se les apagan: ahora las editan.
      expect(codes, role).not.toContain('gradebook.grade')
    }
  })

  it('al arrancar apaga en todos los perfiles los permisos que ninguna ruta consulta', async () => {
    seedMocks()
    prismaMock.rolePermission.count.mockResolvedValue(10)
    await ensureDefaultProfilePermissionsIfNeeded()
    expect(prismaMock.rolePermission.updateMany).toHaveBeenCalledWith({
      where: { enabled: true, permission: { code: { in: ['licenses.approve', 'attendance.biometric', 'attendance.create'] } } },
      data: { enabled: false },
    })
  })

  it('al arrancar le devuelve a Administración la edición de las libretas', async () => {
    seedMocks()
    prismaMock.rolePermission.count.mockResolvedValue(10)
    await ensureDefaultProfilePermissionsIfNeeded()
    for (const permission of ['gradebook.grade', 'gradebook.plan', 'gradebook.close']) {
      expect(prismaMock.rolePermission.updateMany).toHaveBeenCalledWith({
        where: {
          orgRole: { code: 'ADMIN' },
          permission: { code: permission },
          OR: [{ enabled: false }, { scope: { not: 'ALL' } }],
        },
        data: { enabled: true, scope: 'ALL' },
      })
    }
  })

  it('ensureDefaultProfilePermissionsIfNeeded sin filas hace el seed canónico', async () => {
    seedMocks()
    prismaMock.rolePermission.count.mockResolvedValue(0)
    await ensureDefaultProfilePermissionsIfNeeded()
    expect(prismaMock.rolePermission.upsert).toHaveBeenCalled()
  })

  it('siembra TODOS los roles de la matriz, no una lista fija', async () => {
    // La lista de built-ins estaba hardcodeada acá dentro: agregar un rol a la matriz no lo
    // sembraba y quedaba sin ningún permiso, sin ruido. Ahora se deriva de la propia matriz.
    seedMocks()
    await upsertCanonicalProfilePermissions()

    const seeded = prismaMock.orgRole.findUnique.mock.calls.map(([args]: any) => args.where.code)
    expect(seeded.sort()).toEqual([...BUILTIN_PROFILE_ROLES].sort())
  })

  it('siembra los permisos de libreta de cada rol nuevo', async () => {
    seedMocks()
    await upsertCanonicalProfilePermissions()

    const codes = new Set(prismaMock.permission.upsert.mock.calls.map(([args]: any) => args.where.code))
    for (const code of ['gradebook.read', 'gradebook.grade', 'gradebook.close', 'gradebook.review', 'gradebook.endorse', 'gradebook.inspect', 'gradebook.manage']) {
      expect(codes.has(code), `falta sembrar ${code}`).toBe(true)
    }

    // El visado se siembra con alcance ALL: si entrara como OWN, Dirección no podría visar
    // libretas ajenas, que es justamente lo único que hace.
    const endorseGrants = prismaMock.rolePermission.upsert.mock.calls
      .map(([args]: any) => args.create)
      .filter((c: any) => c.label === 'Visar libretas')
    expect(endorseGrants.length).toBe(2) // ADMIN y DIRECCION
    for (const grant of endorseGrants) expect(grant.scope).toBe('ALL')
  })
})

describe('loadProfilePermissionsStore', () => {
  it('agrupa grants por código de rol activo', async () => {
    prismaMock.orgRole.findMany.mockResolvedValueOnce([
      { code: 'ADMIN', label: 'Admin' },
      { code: 'STAFF', label: 'Staff' },
    ])
    prismaMock.rolePermission.findMany.mockResolvedValueOnce([
      { label: 'Ver', enabled: true, scope: 'ALL', permission: { code: 'users.read', module: 'Usuarios', action: 'read' }, orgRole: { code: 'ADMIN' } },
      { label: 'Mis', enabled: true, scope: 'OWN', permission: { code: 'licenses.read', module: 'Licencias', action: 'read' }, orgRole: { code: 'STAFF' } },
      // rol no listado → se ignora
      { label: 'X', enabled: true, scope: 'OWN', permission: { code: 'x.y', module: 'X', action: 'y' }, orgRole: { code: 'GHOST' } },
    ])
    const store = await loadProfilePermissionsStore()
    expect(store.ADMIN).toHaveLength(1)
    expect(store.ADMIN[0]).toMatchObject({ id: 'users.read', scope: 'all', enabled: true })
    expect(store.STAFF[0]).toMatchObject({ id: 'licenses.read', scope: 'own' })
    expect(store.GHOST).toBeUndefined()
  })

  it('no lista perfiles retirados', async () => {
    prismaMock.orgRole.findMany.mockResolvedValueOnce([])
    prismaMock.rolePermission.findMany.mockResolvedValueOnce([])
    await loadProfilePermissionsStore()
    expect(prismaMock.orgRole.findMany.mock.calls[0][0].where).toEqual({ active: true, code: { notIn: ['INSPECCION'] } })
  })

  it('muestra un permiso retirado del perfil si sigue prendido, porque autoriza', async () => {
    prismaMock.orgRole.findMany.mockResolvedValueOnce([{ code: 'TEACHER', label: 'Docente' }])
    prismaMock.rolePermission.findMany.mockResolvedValueOnce([
      { label: 'Editar', enabled: true, scope: 'OWN', permission: { code: 'events.update', module: 'Agenda', action: 'update' }, orgRole: { code: 'TEACHER' } },
      { label: 'Crear', enabled: false, scope: 'OWN', permission: { code: 'events.create', module: 'Agenda', action: 'create' }, orgRole: { code: 'TEACHER' } },
      { label: 'Bio', enabled: true, scope: 'ALL', permission: { code: 'attendance.biometric', module: 'A', action: 'b' }, orgRole: { code: 'TEACHER' } },
    ])
    const store = await loadProfilePermissionsStore()
    expect(store.TEACHER.map((p) => p.id)).toEqual(['events.update'])
  })
})
