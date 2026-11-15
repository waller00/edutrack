import { Router } from 'express'
import { cancelActiveWork, deactivationImpact, type DeactivationImpact } from '../services/user-deactivation.js'
import { Prisma, AuditAction } from '@prisma/client'
import { prisma } from '../db/prisma.js'
import { authGuard, requireAnyPermission, requirePermission, userPermissionScope } from '../middlewares/auth.js'
import { requireSchoolYearAccess } from '../middlewares/school-year-access.js'
import { z } from 'zod'
import { onlyDigits, isValidUruguayanCI } from '../identity/uruguay-ci.js'
import { isMoodleSyncEnabledFromEnv, getMoodleOperationalSettings } from '../config/system-settings.js'
import { getOrCreateSystemSettings } from '../config/system-settings.js'
import {
  INSTITUTION_TIMEZONE_OPTIONS,
  isSupportedInstitutionTimezone,
  normalizeInstitutionTimezone,
  refreshInstitutionTimezoneCache,
} from '../config/institution-timezone.js'
import { normalizePermissionId } from '../identity/profile-permissions-defaults.js'
import {
  createProfileRoleWithPermissions,
  createCustomPermissionForRole,
  listActiveRolesMetaOrdered,
  listPermissionCatalog,
  loadProfilePermissionsStore,
  profilePermissionsResponse,
  replaceRolePermissionGrants,
  roleHasPermissionAssignment,
  updateRolePermissionGrant,
} from '../identity/profile-permissions-repository.js'
import { attachRoleCode, selectOrgRoleCode } from '../identity/user-role-prisma.js'
import { normalizeOrgRoleCode, resolveRoleIdByCode, validateOrgRoleCode } from '../identity/org-role-service.js'
import { BUILTIN_ORG_ROLE_CODES, RETIRED_ORG_ROLE_CODES } from '../identity/org-role-seed.js'
import {
  AUDIT_ACTION_LABELS,
  getAuditActionCatalog,
  parseAuditActionFilter,
  recordAuditEvent,
} from '../services/audit-log.js'
import { ensureMoodleUserById } from '../services/moodle.js'
import { sendApprovalEmail, sendRejectionEmail } from '../notifications/account-decision.js'
import {
  getMoodleHealthStatus,
  isMoodleIntegrationEnabled,
  reconcileMoodle,
} from '../integrations/moodle/index.js'
import { createKeycloakUser, deleteKeycloakUserByEmail, freeKeycloakUsernameIfOrphan, syncKeycloakUserIdentityByEmail } from '../auth/keycloak.js'
import { isAppKeycloakAccount, linkKeycloakAccount } from '../auth/keycloak-provisioning.js'
import { deleteSessionsForUser } from '../auth/session-store.js'
import { usernameSchema } from '../auth/account-validation.js'
import { firstZodIssueMessage } from '../auth/password-policy.js'
import adminStudentsRoutes from './admin-students.js'
import adminInstitutionRoutes from './admin-institution.js'
import adminStudentAccommodationsRoutes from './admin-student-accommodations.js'
import adminTuitionRoutes from './admin-tuition.js'
import adminStudentAttendanceRoutes from './admin-student-attendance.js'
import adminSchoolYearsRoutes from './admin-school-years.js'
import adminAcademicConfigRoutes from './admin-academic-config.js'
import adminGradeBookRoutes from './admin-gradebook.js'
import adminGradeBookCorrectionsRoutes, { correctionsGuard } from './admin-gradebook-corrections.js'
import adminAcademicAnalyticsRoutes from './admin-academic-analytics.js'
import adminStudentReportsRoutes from './admin-student-reports.js'
import adminStudentIndicatorsRoutes from './admin-student-indicators.js'

const r = Router()
r.use(authGuard)

type ManualMoodleReconcileState = {
  running: boolean
  startedAt: string | null
  finishedAt: string | null
  lastSummary: Record<string, number> | null
  lastError: string | null
}

const manualMoodleReconcileState: ManualMoodleReconcileState = {
  running: false,
  startedAt: null,
  finishedAt: null,
  lastSummary: null,
  lastError: null,
}

function startManualMoodleReconcile(syncStudents: boolean): boolean {
  if (manualMoodleReconcileState.running) return false
  manualMoodleReconcileState.running = true
  manualMoodleReconcileState.startedAt = new Date().toISOString()
  manualMoodleReconcileState.finishedAt = null
  manualMoodleReconcileState.lastError = null

  void (async () => {
    try {
      const summary = await reconcileMoodle({ syncStudents })
      manualMoodleReconcileState.lastSummary = summary as unknown as Record<string, number>
      console.log(
        `[moodle] manual reconcile: cursos=${summary.courses} docentes=${summary.teacherEnrolments} ` +
          `docentes-revocados=${summary.teacherRevocations} ` +
          `suplentes=${summary.substituteEnrolments} revocados=${summary.substituteRevocations} ` +
          `estudiantes=${summary.studentEnrolments} sin-cuenta=${summary.studentsWithoutAccount} ` +
          `errores=${summary.errors}`,
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      manualMoodleReconcileState.lastError = message.slice(0, 1000)
      console.error('[admin] moodle/reconcile async:', error)
    } finally {
      manualMoodleReconcileState.running = false
      manualMoodleReconcileState.finishedAt = new Date().toISOString()
    }
  })()

  return true
}

async function resolveActiveOrgRole(roleCodeRaw: string) {
  const code = roleCodeRaw.trim().toUpperCase()
  return prisma.orgRole.findFirst({ where: { code, active: true } })
}

async function buildAdminUserUpdateData(id: string, payload: {
  role?: string
  username?: string
  nationalId?: string
  firstName?: string
  lastName?: string
  isApproved?: boolean
  isActive?: boolean
  emailVerified?: boolean
}) {
  const data: Record<string, unknown> = {}
  if (payload.role) {
    const code = normalizeOrgRoleCode(payload.role)
    validateOrgRoleCode(code)
    const rid = await resolveRoleIdByCode(code)
    if (!rid) throw new Error('UNKNOWN_ROLE_CODE')
    data.roleId = rid
  }
  if (payload.username) data.username = payload.username
  if (payload.firstName) data.firstName = payload.firstName
  if (payload.lastName) data.lastName = payload.lastName
  if (payload.firstName || payload.lastName) {
    const current = await prisma.user.findUnique({ where: { id }, select: { firstName: true, lastName: true } })
    const firstName = payload.firstName ?? current?.firstName ?? ''
    const lastName = payload.lastName ?? current?.lastName ?? ''
    data.name = `${firstName} ${lastName}`.trim()
  }
  if (payload.nationalId) {
    if (!isValidUruguayanCI(payload.nationalId)) throw new Error('INVALID_CI')
    data.nationalId = onlyDigits(payload.nationalId)
  }
  if (typeof payload.isApproved === 'boolean') {
    data.isApproved = payload.isApproved
    if (!payload.isApproved) {
      data.approvedAt = null
    } else {
      const cur = await prisma.user.findUnique({
        where: { id },
        select: { isApproved: true },
      })
      if (!cur?.isApproved) {
        data.approvedAt = new Date()
      }
    }
  }
  if (typeof payload.isActive === 'boolean') {
    data.isActive = payload.isActive
  }
  if (typeof payload.emailVerified === 'boolean') {
    if (payload.emailVerified) {
      // Si ya estaba verificado, conservar la fecha original; si no, marcar ahora.
      const cur = await prisma.user.findUnique({ where: { id }, select: { emailVerifiedAt: true } })
      data.emailVerifiedAt = cur?.emailVerifiedAt ?? new Date()
    } else {
      data.emailVerifiedAt = null
    }
  }
  return data
}

/** Nombres semánticos para auditoría (alineados con la UI). */
const USER_AUDIT_FIELD_ALIASES: Record<string, string> = {
  roleId: 'role',
}

function nationalIdComparable(raw: unknown): string {
  if (raw == null || raw === '') return ''
  return onlyDigits(String(raw))
}

function dateComparableMs(raw: unknown): number | null {
  if (raw == null) return null
  if (raw instanceof Date) {
    const t = raw.getTime()
    return Number.isNaN(t) ? null : t
  }
  if (typeof raw === 'string' || typeof raw === 'number') {
    const t = new Date(raw).getTime()
    return Number.isNaN(t) ? null : t
  }
  return null
}

/** Solo campos cuyo valor en `data` difiere del usuario en BD (el front suele mandar el formulario completo). */
function computeAuditUserFieldsChanged(
  before: {
    roleId?: string | null
    username?: string | null
    firstName?: string | null
    lastName?: string | null
    name?: string | null
    nationalId?: string | null
    nationalIdDocumentExpiresAt?: Date | string | null
    emailVerifiedAt?: Date | string | null
    isApproved?: boolean | null
    approvedAt?: Date | string | null
    isActive?: boolean | null
  },
  data: Record<string, unknown>,
): string[] {
  const out: string[] = []
  for (const key of Object.keys(data)) {
    const newVal = data[key]
    const oldVal = (before as Record<string, unknown>)[key]
    let changed = false
    switch (key) {
      case 'nationalId':
        changed = nationalIdComparable(oldVal) !== nationalIdComparable(newVal)
        break
      case 'nationalIdDocumentExpiresAt':
      case 'emailVerifiedAt':
      case 'approvedAt':
        changed = dateComparableMs(oldVal) !== dateComparableMs(newVal)
        break
      case 'isApproved':
      case 'isActive':
        changed = Boolean(oldVal) !== Boolean(newVal)
        break
      default:
        if (newVal === undefined) continue
        changed = String(oldVal ?? '') !== String(newVal ?? '')
    }
    if (changed) out.push(USER_AUDIT_FIELD_ALIASES[key] ?? key)
  }
  return out
}

function messageForUniqueViolation(err: Prisma.PrismaClientKnownRequestError): string {
  const raw = err.meta?.target as string | string[] | undefined
  let parts: string[] = []
  if (Array.isArray(raw)) parts = raw.map(String)
  else if (raw != null) parts = [String(raw)]
  const joined = parts.join(' ')
  if (joined.includes('nationalId')) {
    return 'Esa cédula ya está asignada a otro usuario. Quitá la cédula del otro usuario primero o usá una cédula distinta.'
  }
  if (joined.includes('username')) {
    return 'Ese nombre de usuario ya está en uso por otro usuario.'
  }
  if (joined.includes('email')) {
    return 'Ese correo ya está registrado en otro usuario.'
  }
  return 'Ese dato ya existe en otro usuario (restricción única en la base).'
}

async function buildProfilePayload() {
  const rolesMeta = await listActiveRolesMetaOrdered()
  const store = await loadProfilePermissionsStore()
  const permissionCatalog = await listPermissionCatalog()
  return { ...profilePermissionsResponse(store, rolesMeta), permissionCatalog }
}

async function replyProfilePayload(res: { json: (b: unknown) => void }) {
  res.json(await buildProfilePayload())
}

// --- Roles de organización (CRUD liviano para roles custom) ---
// Los retirados (Inspección) no se listan: el arranque los borra en cuanto quedan sin usuarios.
// La lista la piden también Usuarios (el perfil al crear o editar una cuenta): Secretaría gestiona
// cuentas sin gestionar perfiles. Son sólo códigos y nombres.
r.get(
  '/org-roles',
  requireAnyPermission([
    ['profiles.manage', 'all'],
    ['users.create', 'all'],
    ['users.update', 'all'],
  ]),
  async (_req, res) => {
    const rows = await prisma.orgRole.findMany({
      where: { code: { notIn: [...RETIRED_ORG_ROLE_CODES] } },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      select: { id: true, code: true, label: true, builtIn: true, active: true, sortOrder: true },
    })
    res.json(rows)
  },
)

r.post('/org-roles', requirePermission('profiles.manage', 'all'), async (req, res) => {
  const parsed = z.object({
    code: z.string().min(2).max(48),
    label: z.string().min(2).max(80),
  }).safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: firstZodIssueMessage(parsed.error) })
  try {
    const code = normalizeOrgRoleCode(parsed.data.code)
    validateOrgRoleCode(code)
    const row = await prisma.orgRole.create({
      data: {
        code,
        label: parsed.data.label.trim(),
        builtIn: false,
        active: true,
        sortOrder: 100,
      },
    })
    res.status(201).json(row)
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      return res.status(409).json({ message: 'Ya existe un rol con ese código' })
    }
    if (e instanceof Error && e.message === 'INVALID_ROLE_CODE') {
      return res.status(400).json({ message: 'Código de rol inválido (usa A-Z, números y _, empieza con letra).' })
    }
    throw e
  }
})

r.patch('/org-roles/:code', requirePermission('profiles.manage', 'all'), async (req, res) => {
  const code = normalizeOrgRoleCode(req.params.code)
  const parsed = z.object({
    label: z.string().min(2).max(80).optional(),
    active: z.boolean().optional(),
  }).safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: firstZodIssueMessage(parsed.error) })
  try {
    const existing = await prisma.orgRole.findUnique({ where: { code } })
    if (!existing) return res.status(404).json({ message: 'Rol no encontrado' })
    if (existing.builtIn && parsed.data.active === false) {
      return res.status(403).json({ message: 'No se puede desactivar un rol del sistema.' })
    }
    // El arranque vuelve a poner el nombre de cada perfil del sistema: renombrarlo duraba hasta
    // el próximo deploy. Su nombre es fijo.
    if (existing.builtIn && parsed.data.label !== undefined && parsed.data.label !== existing.label) {
      return res.status(403).json({ message: 'Los perfiles del sistema no se renombran.' })
    }
    const row = await prisma.orgRole.update({
      where: { code },
      data: {
        ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
        ...(parsed.data.active !== undefined ? { active: parsed.data.active } : {}),
      },
    })
    res.json(row)
  } catch (e) {
    throw e
  }
})

r.delete('/org-roles/:code', requirePermission('profiles.manage', 'all'), async (req, res) => {
  const code = normalizeOrgRoleCode(req.params.code)
  const existing = await prisma.orgRole.findUnique({ where: { code } })
  if (!existing) return res.status(404).json({ message: 'Rol no encontrado' })
  if (existing.builtIn) return res.status(403).json({ message: 'No se puede eliminar un rol del sistema.' })
  const cnt = await prisma.user.count({ where: { roleId: existing.id } })
  if (cnt > 0) return res.status(409).json({ message: 'Hay usuarios con este rol; reasignálos antes.' })
  await prisma.orgRole.delete({ where: { id: existing.id } })
  res.json({ ok: true })
})

// Listar usuarios (paginado + filtro + búsqueda)
r.get('/users', requirePermission('users.read', 'all'), async (req, res) => {
  const page = Number((req.query.page as string) || 1)
  const pageSize = Math.min(Number((req.query.pageSize as string) || 20), 100)
  const role = ((req.query.role as string) || '').trim().toUpperCase() || undefined
  const q = (req.query.q as string) || ''
  const approved = (req.query.approved as string) || ''
  const active = (req.query.active as string) || ''
  const verified = (req.query.verified as string) || ''
  const locked = (req.query.locked as string) || ''
  const docExpiring = (req.query.docExpiring as string) || ''

  const and: Prisma.UserWhereInput[] = [{ NOT: { orgRole: { code: 'ADMIN' } } }]
  if (role) {
    and.push({ orgRole: { code: role } })
  }
  if (q.trim()) {
    const term = q.trim()
    const orFields: Prisma.UserWhereInput[] = [
      { email: { contains: term, mode: 'insensitive' } },
      { username: { contains: term, mode: 'insensitive' } },
      { firstName: { contains: term, mode: 'insensitive' } },
      { lastName: { contains: term, mode: 'insensitive' } },
      { name: { contains: term, mode: 'insensitive' } },
    ]
    const idDigits = term.replace(/\D/g, '')
    if (idDigits.length >= 4) {
      orFields.push({ nationalId: { contains: idDigits, mode: 'insensitive' } })
    }
    and.push({ OR: orFields })
  }
  if (approved === 'true') and.push({ isApproved: true })
  if (approved === 'false') and.push({ isApproved: false })
  if (active === 'true') and.push({ isActive: true })
  if (active === 'false') and.push({ isActive: false })
  if (verified === 'true') and.push({ emailVerifiedAt: { not: null } })
  if (verified === 'false') and.push({ emailVerifiedAt: null })

  const now = new Date()
  if (locked === 'true') {
    and.push({ lockUntil: { gt: now } })
  }
  if (locked === 'false') {
    and.push({ OR: [{ lockUntil: null }, { lockUntil: { lte: now } }] })
  }
  if (docExpiring === 'true') {
    const horizon = new Date(now)
    horizon.setUTCDate(horizon.getUTCDate() + 90)
    and.push({
      nationalIdDocumentExpiresAt: { not: null, gte: now, lte: horizon },
    })
  }

  const where: Prisma.UserWhereInput = { AND: and }
  const [total, raw] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      skip: (page - 1) * pageSize,
      take: pageSize,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        username: true,
        ...selectOrgRoleCode,
        firstName: true,
        lastName: true,
        emailVerifiedAt: true,
        createdAt: true,
        lockUntil: true,
        nationalId: true,
        nationalIdDocumentExpiresAt: true,
        isApproved: true,
        approvedAt: true,
        isActive: true,
        biometricMappings: {
          where: { isActive: true },
          select: { id: true },
          take: 1,
        },
      },
    }),
  ])
  const data = raw.map((row) => {
    const withRole = attachRoleCode(row as Parameters<typeof attachRoleCode>[0])
    const biometricLinked = Array.isArray(withRole.biometricMappings) && withRole.biometricMappings.length > 0
    const { biometricMappings: _biometricMappings, ...rest } = withRole
    return { ...rest, biometricLinked }
  })
  res.json({ total, page, pageSize, data })
})

// Gestión de perfiles: tabla Permission + RolePermission (por código de OrgRole en la URL).
// La matriz se siembra y se ajusta a la política una vez, al arrancar (`server.ts`, antes de
// escuchar). Antes se re-sembraba en cada carga: era lento y revertía lo que se acababa de guardar.
r.get('/profiles', requirePermission('profiles.manage', 'all'), async (_req, res) => {
  return replyProfilePayload(res)
})

type ProfileGrantInput = {
  id: string
  enabled: boolean
  scope?: 'own' | 'all'
  label?: string
}

const profileGrantSchema = z.object({
  id: z.string().min(2).max(120),
  enabled: z.boolean(),
  scope: z.enum(['own', 'all']).optional(),
  label: z.string().min(1).max(80).optional(),
})

function profileGrantsFromBody(grants: Array<z.infer<typeof profileGrantSchema>>): ProfileGrantInput[] {
  return grants.map((grant) => ({
    id: grant.id,
    enabled: grant.enabled,
    ...(grant.scope !== undefined ? { scope: grant.scope } : {}),
    ...(grant.label !== undefined ? { label: grant.label } : {}),
  }))
}

r.post('/profiles', requirePermission('profiles.manage', 'all'), async (req, res) => {
  const parsed = z.object({
    code: z.string().min(2).max(48),
    label: z.string().min(2).max(80),
    permissions: z.array(profileGrantSchema).default([]),
  }).safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: firstZodIssueMessage(parsed.error) })

  const code = normalizeOrgRoleCode(parsed.data.code)
  try {
    validateOrgRoleCode(code)
  } catch {
    return res.status(400).json({ message: 'Código de perfil inválido (usa A-Z, números y _, empieza con letra).' })
  }

  if (BUILTIN_ORG_ROLE_CODES.includes(code)) {
    return res.status(409).json({ message: 'Ese perfil ya existe' })
  }

  const created = await createProfileRoleWithPermissions({
    code,
    label: parsed.data.label,
    grants: profileGrantsFromBody(parsed.data.permissions),
  })
  if (created && 'error' in created && created.error === 'EXISTS') {
    return res.status(409).json({ message: 'Ese perfil ya existe' })
  }
  if (created && 'error' in created && created.error === 'NO_PERMISSION') {
    return res.status(400).json({ message: 'Hay permisos inválidos en la selección' })
  }

  return res.status(201).json(await buildProfilePayload())
})

// No invalidamos sesiones al editar la matriz: los permisos se evalúan en vivo
// contra la BD en cada request (requirePermission → userPermissionScope) y en cada
// GET /auth/me, así que el cambio tiene efecto inmediato. Solo el cambio de rol del
// usuario invalida sesión, porque ahí sí se cachea `session.role`.
// Los permisos que fija el sistema (`locks` de cada perfil) se dejan como están.
r.put('/profiles/:role/permissions', requirePermission('profiles.manage', 'all'), async (req, res) => {
  const exists = await resolveActiveOrgRole(req.params.role)
  if (!exists) return res.status(404).json({ message: 'Rol no encontrado' })

  const parsed = z.object({
    permissions: z.array(profileGrantSchema),
  }).safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: firstZodIssueMessage(parsed.error) })

  const updated = await replaceRolePermissionGrants(exists.code, profileGrantsFromBody(parsed.data.permissions))
  if (updated && 'error' in updated && updated.error === 'NO_ROLE') {
    return res.status(404).json({ message: 'Rol no encontrado' })
  }
  if (updated && 'error' in updated && updated.error === 'NO_PERMISSION') {
    return res.status(400).json({ message: 'Hay permisos inválidos en la selección' })
  }

  return replyProfilePayload(res)
})

r.put('/profiles/:role/permissions/:permissionId', requirePermission('profiles.manage', 'all'), async (req, res) => {
  const exists = await resolveActiveOrgRole(req.params.role)
  if (!exists) return res.status(404).json({ message: 'Rol no encontrado' })

  const parsed = z.object({
    enabled: z.boolean().optional(),
    scope: z.enum(['own', 'all']).optional(),
    label: z.string().min(2).max(80).optional(),
  }).safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: 'Datos inválidos' })

  const roleCode = exists.code
  const result = await updateRolePermissionGrant(roleCode, req.params.permissionId, parsed.data)
  if (!result) return res.status(404).json({ message: 'Permiso no encontrado' })
  if ('locked' in result) {
    return res.status(409).json({ message: `Lo fija el sistema: ${result.locked.reason}`, code: 'PERMISSION_LOCKED' })
  }
  return replyProfilePayload(res)
})

r.post('/profiles/:role/permissions', requirePermission('profiles.manage', 'all'), async (req, res) => {
  const exists = await resolveActiveOrgRole(req.params.role)
  if (!exists) return res.status(404).json({ message: 'Rol no encontrado' })

  const parsed = z.object({
    module: z.string().min(2).max(50),
    action: z.string().min(2).max(30),
    label: z.string().min(2).max(80),
    enabled: z.boolean().default(true),
    scope: z.enum(['own', 'all']).default('own'),
  }).safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: 'Datos inválidos' })

  const roleCode = exists.code
  const code = normalizePermissionId(parsed.data.module, parsed.data.action)
  if (await roleHasPermissionAssignment(roleCode, code)) {
    return res.status(409).json({ message: 'Ese permiso ya existe para el rol' })
  }
  const created = await createCustomPermissionForRole(roleCode, {
    module: parsed.data.module,
    action: parsed.data.action,
    label: parsed.data.label,
    enabled: parsed.data.enabled,
    scope: parsed.data.scope,
  })
  if (created && 'error' in created && created.error === 'NO_ROLE') {
    return res.status(404).json({ message: 'Rol no encontrado' })
  }
  if (created && 'error' in created && created.error === 'EXISTS') {
    return res.status(409).json({ message: 'Ese permiso ya existe para el rol' })
  }
  if (created && 'error' in created && created.error === 'LOCKED') {
    return res.status(409).json({ message: `Lo fija el sistema: ${created.reason}`, code: 'PERMISSION_LOCKED' })
  }
  const rolesMeta = await listActiveRolesMetaOrdered()
  const store = await loadProfilePermissionsStore()
  return res.status(201).json(profilePermissionsResponse(store, rolesMeta))
})

// Crear usuario
r.post('/users', requirePermission('users.create', 'all'), async (req, res) => {
  const parsed = z
    .object({
      // El mensaje llega tal cual a la pantalla: el de zod ("Invalid email") salía en inglés.
      email: z.string({ required_error: 'Falta el correo.' }).email('El correo no es válido: tiene que tener la forma nombre@ejemplo.com.'),
      role: z.string({ required_error: 'Falta el perfil.' }).min(2, 'Falta el perfil.'),
      username: usernameSchema.optional(),
    })
    .safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: firstZodIssueMessage(parsed.error) })
  const roleCode = normalizeOrgRoleCode(parsed.data.role)
  if (roleCode === 'ADMIN') return res.status(400).json({ message: 'Rol inválido' })

  try {
    validateOrgRoleCode(roleCode)
  } catch {
    return res.status(400).json({ message: 'Código de rol inválido' })
  }

  const roleId = await resolveRoleIdByCode(roleCode)
  if (!roleId) return res.status(400).json({ message: 'Rol no encontrado' })

  const { email, username } = parsed.data
  const exist = await prisma.user.findUnique({ where: { email } })
  if (exist) return res.status(409).json({ message: 'Correo ya registrado' })
  if (username) {
    const usernameTaken = await prisma.user.findFirst({ where: { username }, select: { id: true } })
    if (usernameTaken) return res.status(409).json({ message: 'Ese nombre de usuario ya está en uso' })
  }
  const user = await prisma.user.create({
    data: {
      email,
      roleId,
      username,
      isApproved: true,
      approvedAt: new Date(),
      isActive: true,
    },
  })
  try {
    // Si el username está ocupado en Keycloak por una cuenta huérfana (sin usuario en la app),
    // la liberamos para usar el nombre limpio. Si pertenece a un usuario real, createKeycloakUser
    // dará 409 (KEYCLOAK_USERNAME_TAKEN) y se maneja abajo.
    if (username) {
      await freeKeycloakUsernameIfOrphan(
        username,
        async (mail) => Boolean(await prisma.user.findUnique({ where: { email: mail }, select: { id: true } })),
        isAppKeycloakAccount,
      )
    }
    // Una cuenta de acceso con ese correo que es de otro usuario nunca se toma (ver createKeycloakUser).
    const kcId = await createKeycloakUser(
      {
        email,
        username,
        role: roleCode,
        emailVerified: false,
      },
      { isAppAccount: isAppKeycloakAccount },
    )
    await linkKeycloakAccount(user.id, kcId)
  } catch (e) {
    // Atomicidad: si Keycloak falla, deshacemos el alta local para no dejar usuarios
    // huérfanos (existen en la app pero no pueden acceder).
    await prisma.user
      .delete({ where: { id: user.id } })
      .catch((delErr) => console.error('[admin] rollback usuario tras fallo Keycloak:', delErr))
    // `KeycloakEmailInUseError`: el correo es de la cuenta de acceso de otro usuario.
    if ((e as { code?: string })?.code === 'KEYCLOAK_EMAIL_IN_USE') {
      return res.status(409).json({ message: 'Ese correo ya tiene una cuenta de acceso en el sistema.' })
    }
    const usernameTakenInKc = e instanceof Error && (e as { code?: string }).code === 'KEYCLOAK_USERNAME_TAKEN'
    console.error('[admin] keycloak create user:', e)
    return res.status(usernameTakenInKc ? 409 : 502).json({
      message: usernameTakenInKc
        ? 'Ese nombre de usuario ya está en uso en el sistema de acceso. Probá con otro.'
        : 'No se pudo crear el acceso del usuario. No se creó nada; intentá de nuevo.',
    })
  }
  recordAuditEvent({
    action: AuditAction.USER_CREATED_BY_ADMIN,
    actorUserId: (req as any).user?.id ?? null,
    req,
    entityType: 'User',
    entityId: user.id,
    metadata: { email: user.email },
  })
  void ensureMoodleUserById(user.id)
  res.json({ id: user.id })
})

// Editar datos sensibles
r.put('/users/:id', requirePermission('users.update', 'all'), async (req, res) => {
  const id = req.params.id
  const parsed = z
    .object({
      role: z.string().min(2).optional(),
      username: usernameSchema.optional(),
      nationalId: z.string().min(6).max(20).optional(),
      firstName: z.string().min(1).max(80).optional(),
      lastName: z.string().min(1).max(80).optional(),
      isApproved: z.boolean().optional(),
      isActive: z.boolean().optional(),
      emailVerified: z.boolean().optional(),
    })
    .safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: firstZodIssueMessage(parsed.error) })
  const target = await prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      ...selectOrgRoleCode,
    },
  })
  if (!target) return res.status(404).json({ message: 'Usuario no encontrado' })
  const targetRoleCode = target.orgRole?.code ?? ''

  const p = parsed.data
  const actor = (req as any).user
  const actorId = actor?.id ?? actor?.sub
  if (targetRoleCode === 'ADMIN') {
    // Secretaría también edita usuarios; la cuenta del sistema la toca sólo Administración.
    if ((await userPermissionScope(actorId, 'profiles.manage', actor?.role)) !== 'all') {
      return res.status(403).json({ message: 'La cuenta de Administración sólo la edita Administración.' })
    }
    if (p.isActive === false) {
      return res.status(403).json({ message: 'No se puede dar de baja al usuario administrador.' })
    }
    if (p.role && normalizeOrgRoleCode(p.role) !== 'ADMIN') {
      return res.status(403).json({ message: 'No se puede cambiar el rol del administrador.' })
    }
    if (p.isApproved === false) {
      return res.status(403).json({ message: 'No se puede marcar como pendiente al usuario administrador.' })
    }
  }
  if (p.role && normalizeOrgRoleCode(p.role) === 'ADMIN' && targetRoleCode !== 'ADMIN') {
    return res.status(403).json({ message: 'No se puede promover a administrador desde esta pantalla.' })
  }
  // Secretaría también edita usuarios: cambiarse el propio perfil sería darse permisos que no tiene.
  if (p.role && id === actorId && normalizeOrgRoleCode(p.role) !== targetRoleCode) {
    return res.status(403).json({ message: 'No podés cambiar tu propio perfil. Pedíselo a Administración.', code: 'OWN_ROLE_CHANGE' })
  }

  let data: Record<string, unknown>
  try {
    data = await buildAdminUserUpdateData(id, parsed.data as Parameters<typeof buildAdminUserUpdateData>[1])
  } catch (error) {
    if (error instanceof Error && error.message === 'INVALID_CI') {
      return res.status(400).json({ message: 'Cédula inválida' })
    }
    if (error instanceof Error && error.message === 'UNKNOWN_ROLE_CODE') {
      return res.status(400).json({ message: 'Rol no encontrado o inactivo' })
    }
    if (error instanceof Error && error.message === 'INVALID_ROLE_CODE') {
      return res.status(400).json({ message: 'Código de rol inválido' })
    }
    throw error
  }

  if (data.nationalId && typeof data.nationalId === 'string') {
    const other = await prisma.user.findFirst({
      where: { nationalId: data.nationalId as string, NOT: { id } },
      select: { id: true },
    })
    if (other) {
      return res.status(409).json({
        message:
          'Esa cédula ya está asignada a otro usuario. Quitá la cédula del otro usuario primero o usá una cédula distinta.',
      })
    }
  }
  if (data.username && typeof data.username === 'string') {
    const other = await prisma.user.findFirst({
      where: { username: data.username as string, NOT: { id } },
      select: { id: true },
    })
    if (other) {
      return res.status(409).json({ message: 'Ese nombre de usuario ya está en uso por otro usuario.' })
    }
  }

  const beforeSnapshot = await prisma.user.findUnique({
    where: { id },
    select: {
      roleId: true,
      email: true,
      username: true,
      firstName: true,
      lastName: true,
      name: true,
      nationalId: true,
      nationalIdDocumentExpiresAt: true,
      emailVerifiedAt: true,
      isApproved: true,
      approvedAt: true,
      isActive: true,
    },
  })
  if (!beforeSnapshot) return res.status(404).json({ message: 'Usuario no encontrado' })

  // Una cuenta nueva se aprueba recién con el correo verificado. Administración puede destrabarla
  // marcando el correo como verificado en la misma edición; sólo mira la transición, para no
  // impedir editar cuentas que ya estaban aprobadas sin verificar.
  const verifiedAfter = 'emailVerifiedAt' in data ? data.emailVerifiedAt : beforeSnapshot.emailVerifiedAt
  if (data.isApproved === true && !beforeSnapshot.isApproved && !verifiedAfter) {
    return res.status(409).json({
      message:
        'Todavía no verificó su correo. Esperá a que abra el enlace que le mandamos, o marcá el correo como verificado si lo confirmaste por otro medio.',
    })
  }

  const fieldsChangedSemantic = computeAuditUserFieldsChanged(beforeSnapshot, data)
  if (Object.keys(data).length > 0 && fieldsChangedSemantic.length === 0) {
    return res.json({ ok: true })
  }

  try {
    await prisma.user.update({ where: { id }, data: data as Prisma.UserUpdateInput })
    const emailVerifiedProvided = Object.prototype.hasOwnProperty.call(data, 'emailVerifiedAt')
    if (data.username || data.firstName || data.lastName || emailVerifiedProvided) {
      await syncKeycloakUserIdentityByEmail(beforeSnapshot.email, {
        username: typeof data.username === 'string' ? data.username : beforeSnapshot.username,
        firstName: typeof data.firstName === 'string' ? data.firstName : beforeSnapshot.firstName,
        lastName: typeof data.lastName === 'string' ? data.lastName : beforeSnapshot.lastName,
        ...(emailVerifiedProvided ? { emailVerified: data.emailVerifiedAt !== null } : {}),
      }).catch((error) => console.warn('[admin] keycloak sync user identity skipped:', error))
    }
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return res.status(409).json({ message: messageForUniqueViolation(error) })
    }
    throw error
  }
  recordAuditEvent({
    action: AuditAction.USER_UPDATED_BY_ADMIN,
    actorUserId: (req as any).user?.id ?? null,
    req,
    entityType: 'User',
    entityId: id,
    metadata: { fieldsChanged: fieldsChangedSemantic },
  })
  // Si el usuario fue dado de baja, dejado pendiente o se le cambió el rol, sus
  // sesiones BFF actuales deben invalidarse para que el cambio tenga efecto ya.
  const deactivated = data.isActive === false
  const unapproved = data.isApproved === false
  const roleChanged = typeof data.roleId === 'string' && data.roleId !== beforeSnapshot.roleId
  if (deactivated || unapproved || roleChanged) {
    void deleteSessionsForUser(id)
  }
  // Una baja de verdad (estaba activo): lo pasado queda y lo que tenía por delante se cancela.
  let deactivation: DeactivationImpact | undefined
  if (deactivated && beforeSnapshot.isActive) {
    deactivation = await cancelActiveWork(id, { actorUserId: actorId ?? null, req })
  }
  if (
    beforeSnapshot.isApproved === false &&
    parsed.data.isApproved === true
  ) {
    void ensureMoodleUserById(id)
    void sendApprovalEmail({ email: beforeSnapshot.email, firstName: beforeSnapshot.firstName }).catch((error) =>
      console.warn('[admin] correo de aprobación no enviado:', error),
    )
  }
  res.json({ ok: true, ...(deactivation ? { deactivation } : {}) })
})

/** Lo que se cancelaría al dar de baja: la pantalla lo muestra antes de confirmar. */
r.get('/users/:id/deactivation-impact', requirePermission('users.update', 'all'), async (req, res) => {
  const target = await prisma.user.findUnique({ where: { id: req.params.id }, select: { id: true } })
  if (!target) return res.status(404).json({ message: 'Usuario no encontrado' })
  res.json(await deactivationImpact(target.id))
})

/** Lo que un borrado definitivo destruiría (por cascada) o rompería (suplencias, FK Restrict). */
async function userHistoryCounts(userId: string) {
  const [eventsCreated, attendances, medicalLeaves, substitutions] = await Promise.all([
    prisma.event.count({ where: { userId } }),
    prisma.attendance.count({ where: { userId } }),
    prisma.medicalLeave.count({ where: { userId } }),
    prisma.substitution.count({
      where: { OR: [{ originalTeacherUserId: userId }, { substituteUserId: userId }] },
    }),
  ])
  return { eventsCreated, attendances, medicalLeaves, substitutions }
}

// Eliminar definitivamente un usuario. Solo admin (users.update/all), solo si ya está dado de
// baja y sin historial, para evitar borrados accidentales. Borra también la cuenta de Keycloak.
r.delete('/users/:id', requirePermission('users.update', 'all'), async (req, res) => {
  const id = req.params.id
  const target = await prisma.user.findUnique({
    where: { id },
    select: { id: true, email: true, name: true, isActive: true, ...selectOrgRoleCode },
  })
  if (!target) return res.status(404).json({ message: 'Usuario no encontrado' })
  if ((target.orgRole?.code ?? '') === 'ADMIN') {
    return res.status(403).json({ message: 'No se puede eliminar al usuario administrador.' })
  }
  if (target.isActive) {
    return res.status(409).json({
      message: 'Solo se puede eliminar un usuario que esté dado de baja. Dalo de baja primero.',
    })
  }

  // Borrar arrastra en cascada su asistencia, sus licencias y los EVENTOS que creó (con ellos, las
  // listas de estudiantes y las suplencias de esas clases), y antes se borraban a mano sus
  // suplencias. Con historial no se borra: queda dado de baja, que ya le quita el acceso.
  const history = await userHistoryCounts(id)
  if (Object.values(history).some((count) => count > 0)) {
    return res.status(409).json({
      message:
        'No se puede eliminar: el usuario tiene historial (eventos, asistencias, licencias o suplencias). Queda dado de baja.',
      code: 'USER_HAS_HISTORY',
      detail: history,
    })
  }

  try {
    await prisma.user.delete({ where: { id } })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
      return res.status(409).json({
        message: 'No se puede eliminar: el usuario tiene registros asociados que lo impiden.',
      })
    }
    throw error
  }

  // Invalida sesiones BFF y borra la cuenta de Keycloak (best-effort) para no dejar huérfanos.
  void deleteSessionsForUser(id)
  void deleteKeycloakUserByEmail(target.email).catch((error) =>
    console.warn('[admin] keycloak delete user skipped:', error),
  )

  recordAuditEvent({
    action: AuditAction.USER_DELETED_BY_ADMIN,
    actorUserId: (req as any).user?.id ?? null,
    req,
    entityType: 'User',
    entityId: id,
    metadata: { email: target.email },
  })

  res.json({ ok: true })
})

// Rechazar una solicitud de cuenta: le avisa a la persona y borra lo que cargó al registrarse.
// Sólo para cuentas sin aprobar y sin actividad. `approvedAt` no alcanza para saber si alguna vez
// se aprobó (volver a pendiente lo limpia), así que se mira que no haya nada que perder; una cuenta
// con historia se da de baja. El aviso sale sólo con el correo verificado: si no, no sabemos si esa
// dirección es de quien se registró.
r.post('/users/:id/reject', requirePermission('users.update', 'all'), async (req, res) => {
  const id = req.params.id
  const parsed = z.object({ reason: z.string().trim().max(500).optional() }).safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ message: firstZodIssueMessage(parsed.error) })

  const target = await prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      email: true,
      firstName: true,
      isApproved: true,
      emailVerifiedAt: true,
      moodleUserId: true,
      ...selectOrgRoleCode,
      _count: {
        select: {
          events: true,
          assignedEvents: true,
          attendances: true,
          medicalLeaves: true,
          gradeBooks: true,
          substitutionsAsOriginal: true,
          substitutionsAsSubstitute: true,
          studentRollCallsTaken: true,
        },
      },
    },
  })
  if (!target) return res.status(404).json({ message: 'Usuario no encontrado' })
  if ((target.orgRole?.code ?? '') === 'ADMIN') {
    return res.status(403).json({ message: 'No se puede rechazar al usuario administrador.' })
  }
  if (target.isApproved) {
    return res.status(409).json({ message: 'La cuenta ya está aprobada. Para quitarle el acceso, dala de baja.' })
  }
  const hasActivity = target.moodleUserId != null || Object.values(target._count).some((n) => n > 0)
  if (hasActivity) {
    return res.status(409).json({
      message: 'La cuenta ya tiene actividad registrada y no se puede rechazar. Dala de baja en su lugar.',
    })
  }

  try {
    await prisma.user.delete({ where: { id } })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
      return res.status(409).json({
        message: 'La cuenta ya tiene actividad registrada y no se puede rechazar. Dala de baja en su lugar.',
      })
    }
    throw error
  }

  void deleteSessionsForUser(id)
  void deleteKeycloakUserByEmail(target.email).catch((error) =>
    console.warn('[admin] keycloak delete user skipped:', error),
  )

  let notified = false
  if (target.emailVerifiedAt) {
    try {
      await sendRejectionEmail({ email: target.email, firstName: target.firstName, reason: parsed.data.reason })
      notified = true
    } catch (error) {
      console.warn('[admin] correo de rechazo no enviado:', error)
    }
  }

  recordAuditEvent({
    action: AuditAction.USER_REJECTED_BY_ADMIN,
    actorUserId: (req as any).user?.id ?? null,
    req,
    entityType: 'User',
    entityId: id,
    metadata: { email: target.email, notified },
  })

  res.json({ ok: true, notified })
})

r.put('/users/:id/lock', requirePermission('users.security', 'all'), async (req, res) => {
  const id = req.params.id
  const lock = req.query.lock === 'true'
  const u = await prisma.user.findUnique({
    where: { id },
    select: selectOrgRoleCode,
  })
  if (!u) return res.status(404).json({ message: 'Usuario no encontrado' })
  const code = u.orgRole?.code ?? ''
  if (code === 'ADMIN' && lock) {
    return res.status(403).json({ message: 'No se puede bloquear al usuario administrador.' })
  }
  await prisma.user.update({
    where: { id },
    data: { lockUntil: lock ? new Date(Date.now() + 15 * 60 * 1000) : null, failedLoginAttempts: 0 },
  })
  if (lock) {
    void deleteSessionsForUser(id)
  }
  recordAuditEvent({
    action: AuditAction.USER_ACCOUNT_LOCK_TOGGLED,
    actorUserId: (req as any).user?.id ?? null,
    req,
    entityType: 'User',
    entityId: id,
    metadata: { locked: lock },
  })
  res.json({ ok: true })
})

r.post('/users/:id/password/reset', requirePermission('users.security', 'all'), async (req, res) => {
  const id = req.params.id
  const u = await prisma.user.findUnique({
    where: { id },
    select: { ...selectOrgRoleCode, email: true },
  })
  if (!u) return res.status(404).json({ message: 'Usuario no encontrado' })
  if ((u.orgRole?.code ?? '') === 'ADMIN') {
    return res.status(403).json({ message: 'No se puede restablecer la contraseña del administrador desde esta pantalla.' })
  }
  try {
    // El correo lo manda EduTrack (Brevo): el de Keycloak necesita un SMTP que el droplet no tiene.
    const { requestPasswordReset } = await import('../auth/password-reset.js')
    if (!(await requestPasswordReset(u.email))) {
      return res.status(409).json({
        message: 'No se envió: ya se mandó un correo hace menos de un minuto, o la cuenta está inactiva o sin acceso.',
      })
    }
  } catch (e) {
    console.error('[admin] password reset email:', e)
    return res.status(503).json({ message: 'No se pudo enviar el restablecimiento de contraseña.' })
  }
  // Forzar re-login: invalidamos sesiones BFF activas del usuario.
  void deleteSessionsForUser(id)
  recordAuditEvent({
    action: AuditAction.ADMIN_PASSWORD_RESET_ISSUED,
    actorUserId: (req as any).user?.id ?? null,
    req,
    entityType: 'User',
    entityId: id,
    metadata: { via: 'email' },
  })
  res.json({ ok: true, message: 'Se envió un correo de restablecimiento de contraseña.' })
})

r.get('/system-settings', requirePermission('settings.manage', 'all'), async (_req, res) => {
  const row = await getOrCreateSystemSettings()
  const settings = row as typeof row & {
    attendanceEarlyExitToleranceMinutes?: number | null
    biometricDuplicateWindowMinutes?: number | null
    moodleSyncEnabled?: boolean | null
    moodleReconcileIntervalMs?: number | null
    moodleSyncStudents?: boolean | null
    institutionTimezone?: string | null
    studentRollCallEditWindowHours?: number | null
    studentRollCallCopyPreviousEnabled?: boolean | null
    studentDailyAbsenceThresholdPercent?: number | null
  }
  return res.json({
    attendanceNoShowGraceMinutes: row.attendanceNoShowGraceMinutes,
    attendanceLateToleranceMinutes: row.attendanceLateToleranceMinutes,
    attendanceEarlyExitToleranceMinutes: settings.attendanceEarlyExitToleranceMinutes ?? row.attendanceLateToleranceMinutes,
    attendanceClassBridgeGapMinutes: row.attendanceClassBridgeGapMinutes,
    attendanceMonitorEnabled: row.attendanceMonitorEnabled,
    attendanceMonitorIntervalMs: row.attendanceMonitorIntervalMs,
    biometricDuplicateWindowMinutes: settings.biometricDuplicateWindowMinutes ?? 5,
    institutionTimezone: normalizeInstitutionTimezone(settings.institutionTimezone),
    institutionTimezoneOptions: INSTITUTION_TIMEZONE_OPTIONS,
    moodleConfigured: isMoodleIntegrationEnabled(),
    moodleSyncEnabled: settings.moodleSyncEnabled === true,
    moodleSyncEnabledEffective:
      settings.moodleSyncEnabled === true || isMoodleSyncEnabledFromEnv(),
    moodleSyncEnabledFromEnv: isMoodleSyncEnabledFromEnv(),
    moodleReconcileIntervalMs: settings.moodleReconcileIntervalMs ?? 900000,
    moodleSyncStudents: settings.moodleSyncStudents === true,
    studentRollCallEditWindowHours: settings.studentRollCallEditWindowHours ?? 168,
    studentRollCallCopyPreviousEnabled: settings.studentRollCallCopyPreviousEnabled !== false,
    studentDailyAbsenceThresholdPercent: settings.studentDailyAbsenceThresholdPercent ?? 50,
  })
})

r.put('/system-settings', requirePermission('settings.manage', 'all'), async (req, res) => {
  const parsed = z
    .object({
      attendanceNoShowGraceMinutes: z.number().int().min(1).max(180).optional(),
      attendanceLateToleranceMinutes: z.number().int().min(0).max(120).optional(),
      attendanceEarlyExitToleranceMinutes: z.number().int().min(0).max(120).optional(),
      attendanceClassBridgeGapMinutes: z.number().int().min(15).max(240).optional(),
      attendanceMonitorEnabled: z.boolean().optional(),
      attendanceMonitorIntervalMs: z.number().int().min(30000).max(3600000).optional(),
      biometricDuplicateWindowMinutes: z.number().int().min(0).max(120).optional(),
      moodleSyncEnabled: z.boolean().optional(),
      moodleReconcileIntervalMs: z.number().int().min(60000).max(86400000).optional(),
      moodleSyncStudents: z.boolean().optional(),
      institutionTimezone: z.string().trim().min(1).max(64).optional(),
      studentRollCallEditWindowHours: z.number().int().min(1).max(168).optional(),
      studentRollCallCopyPreviousEnabled: z.boolean().optional(),
      studentDailyAbsenceThresholdPercent: z.number().int().min(1).max(100).optional(),
    })
    .safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })

  if (
    parsed.data.institutionTimezone !== undefined &&
    !isSupportedInstitutionTimezone(parsed.data.institutionTimezone)
  ) {
    return res.status(400).json({ message: 'Zona horaria no soportada' })
  }

  const data = parsed.data
  const updated = await prisma.systemSettings.upsert({
    where: { id: 'default' },
    create: {
      id: 'default',
      attendanceNoShowGraceMinutes: data.attendanceNoShowGraceMinutes ?? 15,
      attendanceLateToleranceMinutes: data.attendanceLateToleranceMinutes ?? 5,
      attendanceEarlyExitToleranceMinutes: data.attendanceEarlyExitToleranceMinutes ?? 5,
      attendanceClassBridgeGapMinutes: data.attendanceClassBridgeGapMinutes ?? 60,
      attendanceMonitorEnabled: data.attendanceMonitorEnabled ?? true,
      attendanceMonitorIntervalMs: data.attendanceMonitorIntervalMs ?? 120000,
      biometricDuplicateWindowMinutes: data.biometricDuplicateWindowMinutes ?? 5,
      moodleSyncEnabled: data.moodleSyncEnabled ?? isMoodleSyncEnabledFromEnv(),
      moodleReconcileIntervalMs: data.moodleReconcileIntervalMs ?? 900000,
      moodleSyncStudents: data.moodleSyncStudents ?? false,
      institutionTimezone: normalizeInstitutionTimezone(data.institutionTimezone),
      studentRollCallEditWindowHours: data.studentRollCallEditWindowHours ?? 168,
      studentRollCallCopyPreviousEnabled: data.studentRollCallCopyPreviousEnabled ?? true,
      studentDailyAbsenceThresholdPercent: data.studentDailyAbsenceThresholdPercent ?? 50,
    } as any,
    update: data as any,
  })
  await refreshInstitutionTimezoneCache()
  const updatedSettings = updated as typeof updated & {
    attendanceEarlyExitToleranceMinutes?: number | null
    biometricDuplicateWindowMinutes?: number | null
    moodleSyncEnabled?: boolean | null
    moodleReconcileIntervalMs?: number | null
    moodleSyncStudents?: boolean | null
    institutionTimezone?: string | null
    studentRollCallEditWindowHours?: number | null
    studentRollCallCopyPreviousEnabled?: boolean | null
    studentDailyAbsenceThresholdPercent?: number | null
  }

  recordAuditEvent({
    action: AuditAction.SYSTEM_SETTINGS_UPDATED,
    actorUserId: (req as any).user?.id ?? null,
    req,
    entityType: 'SystemSettings',
    entityId: 'default',
    metadata: { keysChanged: Object.keys(parsed.data) },
  })

  return res.json({
    attendanceNoShowGraceMinutes: updated.attendanceNoShowGraceMinutes,
    attendanceLateToleranceMinutes: updated.attendanceLateToleranceMinutes,
    attendanceEarlyExitToleranceMinutes: updatedSettings.attendanceEarlyExitToleranceMinutes ?? updated.attendanceLateToleranceMinutes,
    attendanceClassBridgeGapMinutes: updated.attendanceClassBridgeGapMinutes,
    attendanceMonitorEnabled: updated.attendanceMonitorEnabled,
    attendanceMonitorIntervalMs: updated.attendanceMonitorIntervalMs,
    biometricDuplicateWindowMinutes: updatedSettings.biometricDuplicateWindowMinutes ?? 5,
    institutionTimezone: normalizeInstitutionTimezone(updatedSettings.institutionTimezone),
    institutionTimezoneOptions: INSTITUTION_TIMEZONE_OPTIONS,
    moodleConfigured: isMoodleIntegrationEnabled(),
    moodleSyncEnabled: updatedSettings.moodleSyncEnabled === true,
    moodleSyncEnabledEffective:
      updatedSettings.moodleSyncEnabled === true || isMoodleSyncEnabledFromEnv(),
    moodleSyncEnabledFromEnv: isMoodleSyncEnabledFromEnv(),
    moodleReconcileIntervalMs: updatedSettings.moodleReconcileIntervalMs ?? 900000,
    moodleSyncStudents: updatedSettings.moodleSyncStudents === true,
    studentRollCallEditWindowHours: updatedSettings.studentRollCallEditWindowHours ?? 168,
    studentRollCallCopyPreviousEnabled: updatedSettings.studentRollCallCopyPreviousEnabled !== false,
    studentDailyAbsenceThresholdPercent: updatedSettings.studentDailyAbsenceThresholdPercent ?? 50,
  })
})

r.get('/moodle/status', requirePermission('settings.manage', 'all'), async (_req, res) => {
  try {
    const status = await getMoodleHealthStatus()
    return res.json({ ...status, reconcile: manualMoodleReconcileState })
  } catch (error) {
    console.error('[admin] moodle/status:', error)
    return res.status(500).json({ message: 'Error obteniendo estado de Moodle' })
  }
})

r.post('/moodle/reconcile', requirePermission('settings.manage', 'all'), async (_req, res) => {
  if (!isMoodleIntegrationEnabled()) {
    return res.status(503).json({ message: 'La conexión con Moodle todavía no está configurada.' })
  }
  try {
    const moodleSettings = await getMoodleOperationalSettings()
    const started = startManualMoodleReconcile(moodleSettings.syncStudents)
    return res.status(started ? 202 : 200).json({
      message: started
        ? 'Sincronización iniciada en segundo plano'
        : 'Ya hay una sincronización en curso',
      reconcile: manualMoodleReconcileState,
    })
  } catch (error) {
    console.error('[admin] moodle/reconcile:', error)
    return res.status(500).json({
      message: error instanceof Error ? error.message : 'Error en reconciliación Moodle',
    })
  }
})

// Selector de personas de auditoría: lectura mínima, sin requerir gestión de usuarios.
r.get('/audit-logs/users', requirePermission('audit.read', 'all'), async (req, res) => {
  const parsed = z.object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(20),
    q: z.string().trim().max(120).default(''),
  }).safeParse(req.query)
  if (!parsed.success) {
    return res.status(400).json({ message: 'Parámetros inválidos', errors: parsed.error.errors })
  }
  const { page, pageSize, q } = parsed.data
  // `name` es opcional: también se busca por usuario, nombre y apellido.
  const where: Prisma.UserWhereInput = q ? {
    OR: (['name', 'email', 'username', 'firstName', 'lastName'] as const).map((field) => ({
      [field]: { contains: q, mode: 'insensitive' as const },
    })),
  } : {}
  const [total, data] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: { id: true, name: true, email: true },
    }),
  ])
  return res.json({ total, page, pageSize, data })
})

r.get('/audit-logs', requirePermission('audit.read', 'all'), async (req, res) => {
  const parsed = z
    .object({
      page: z.coerce.number().int().min(1).optional().default(1),
      pageSize: z.coerce.number().int().min(1).max(100).optional().default(25),
      action: z.string().optional(),
      actorUserId: z.string().uuid().optional(),
      from: z.string().optional(),
      to: z.string().optional(),
    })
    .safeParse(req.query)
  if (!parsed.success) {
    return res.status(400).json({ message: 'Parámetros inválidos', errors: parsed.error.errors })
  }
  const { page, pageSize, action: actionRaw, actorUserId, from, to } = parsed.data
  if (actionRaw && !parseAuditActionFilter(actionRaw)) {
    return res.status(400).json({ message: 'Tipo de acción inválido' })
  }
  const action = parseAuditActionFilter(actionRaw)

  const where: Prisma.AuditLogWhereInput = {}
  if (action) where.action = action
  if (actorUserId) where.actorUserId = actorUserId
  if (from || to) {
    where.occurredAt = {}
    if (from) {
      const d = new Date(from)
      if (Number.isNaN(d.getTime())) return res.status(400).json({ message: 'Fecha "desde" inválida' })
      where.occurredAt.gte = d
    }
    if (to) {
      const d = new Date(to)
      if (Number.isNaN(d.getTime())) return res.status(400).json({ message: 'Fecha "hasta" inválida' })
      where.occurredAt.lte = d
    }
  }

  const [total, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      orderBy: { occurredAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { actor: { select: { id: true, name: true, email: true } } },
    }),
  ])

  const data = rows.map((row) => ({
    id: row.id,
    occurredAt: row.occurredAt.toISOString(),
    action: row.action,
    actionLabel: AUDIT_ACTION_LABELS[row.action],
    actorUserId: row.actorUserId,
    actorName: row.actor?.name ?? null,
    actorEmail: row.actor?.email ?? null,
    actorIp: row.actorIp,
    userAgent: row.userAgent,
    source: row.source,
    entityType: row.entityType,
    entityId: row.entityId,
    metadata: row.metadata,
  }))

  return res.json({
    total,
    page,
    pageSize,
    actionCatalog: getAuditActionCatalog(),
    data,
  })
})

// Antes que `/students`: Dirección y Adscripción cargan adecuaciones sin gestionar estudiantes.
r.use('/students/:id/accommodations', requirePermission('students.accommodations', 'all'), adminStudentAccommodationsRoutes)
r.use('/students', requirePermission('students.manage', 'all'), adminStudentsRoutes)
// Mensualidades es su propio permiso: Dirección y Adscripción gestionan estudiantes sin los pagos.
r.use('/tuition', requirePermission('tuition.manage', 'all'), adminTuitionRoutes)
// Nombre y logo del boletín: son configuración del sistema.
r.use('/institution', requirePermission('settings.manage', 'all'), adminInstitutionRoutes)
// El router se monta con lectura y cada ruta pide lo suyo: adscripción justifica sin poder
// reabrir planillas cerradas, que sigue siendo de administración.
r.use('/student-attendance', requirePermission('student-attendance.read', 'all'), adminStudentAttendanceRoutes)
r.use('/school-years', requireSchoolYearAccess, adminSchoolYearsRoutes)
r.use('/academic-config', requirePermission('academic-config.manage', 'all'), adminAcademicConfigRoutes)
// Antes que `/gradebook`: las correcciones de la reunión son de administración (`gradebook.manage`).
r.use('/gradebook/corrections', correctionsGuard, adminGradeBookCorrectionsRoutes)
r.use('/gradebook', requirePermission('gradebook.read', 'all'), adminGradeBookRoutes)
r.use('/academic-analytics', requirePermission('academic-analytics.read', 'all'), adminAcademicAnalyticsRoutes)
r.use('/student-reports', requirePermission('student-reports.read', 'all'), adminStudentReportsRoutes)
// El informe de Indicadores de estudiantes: lo descarga quien ve la pantalla, con sus secciones.
r.use(
  '/student-indicators',
  requireAnyPermission([
    ['academic-analytics.read', 'all'],
    ['student-reports.read', 'all'],
  ]),
  adminStudentIndicatorsRoutes,
)

export default r
