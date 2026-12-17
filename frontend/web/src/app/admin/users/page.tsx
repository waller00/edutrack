'use client'

import { useOptionalAuth } from '@/contexts/AuthContext'
import { hasPermission } from '@/lib/auth/permissions'
import RoleGuard from '@/components/auth/RoleGuard'
import UserActionsMenu from '@/components/admin/UserActionsMenu'
import BiometricLinkSection from '@/components/profile/BiometricLinkSection'
import { useCallback, useEffect, useId, useState } from 'react'
import { api } from '@/lib/api/client'
import {
  ADMIN_USERS_PAGE_SIZE,
  buildAdminUserEditChanges,
  buildAdminUsersQueryParams,
  cloneAdminUser,
  countActiveUserFilters,
  displayUserName,
  getActiveBadgeClass,
  getAdminUserSaveErrorMessage,
  getApprovalBadgeClass,
  getLockBadgeClass,
  getLockLabel,
  getVerificationBadgeClass,
  isAccountLocked,
  type AdminUserRow,
  type AdminUsersListFilters,
  type TriState,
} from '@/lib/admin/users-display'
import { getRoleLabel } from '@/lib/roles/display'
import { REGISTER_USERNAME_PATTERN, REGISTER_USERNAME_REGEX } from '@/lib/auth/register-form-validation'
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Fingerprint,
  KeyRound,
  Loader2,
  Lock,
  Pencil,
  Plus,
  SlidersHorizontal,
  Search,
  TriangleAlert,
  Unlock,
  X,
} from 'lucide-react'
import ScrollRegion from '@/components/common/ScrollRegion'
import ModuleHeader from '@/components/common/ModuleHeader'
import { deactivationNotice, type DeactivationImpact } from '@/lib/admin/deactivation'
import ConfirmDialog from '@/components/common/ConfirmDialog'
import { ACCOUNT_LOCK_HINT, accountLock, confirmationContent, type UserConfirmation } from '@/lib/admin/user-confirmations'

type Notice = { text: string; tone: 'success' | 'error' }

const ICON_ACTION_BTN =
  'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border shadow-sm transition-colors focus:outline-none focus:ring-2'

type OrgRoleRow = { code: string; label: string; active: boolean }

const defaultFilters = (approved: TriState = ''): AdminUsersListFilters => ({
  q: '',
  role: 'ALL',
  approved,
  active: '',
  verified: '',
  locked: '',
  docExpiring: '',
  page: 1,
})

export default function AdminUsersPage() {
  return <RoleGuard permission="users.read" permissionScope="all"><AdminUsersPageContent /></RoleGuard>
}

function AdminUsersPageContent() {
  const me = useOptionalAuth()?.me
  const canCreate = hasPermission(me, 'users.create', 'all')
  const canUpdate = hasPermission(me, 'users.update', 'all')
  const canSecurity = hasPermission(me, 'users.security', 'all')
  // Las cuentas de Secretaría, Dirección y Adscripción las da de baja Administración, y nadie se da
  // de baja a sí mismo: la pantalla no ofrece lo que el backend rechaza.
  const canManageProfiles = hasPermission(me, 'profiles.manage', 'all')
  const lockOf = (u: Pick<AdminUserRow, 'id' | 'role' | 'isApproved'>) => accountLock(u, { id: me?.id, canManageProfiles })

  const [data, setData] = useState<{ total: number; page: number; pageSize: number; data: AdminUserRow[] }>({
    total: 0,
    page: 1,
    pageSize: ADMIN_USERS_PAGE_SIZE,
    data: [],
  })
  const [filters, setFilters] = useState<AdminUsersListFilters>(defaultFilters)
  const [draftFilters, setDraftFilters] = useState<AdminUsersListFilters>(defaultFilters)
  const [orgRoles, setOrgRoles] = useState<OrgRoleRow[]>([])
  const [loading, setLoading] = useState(true)
  const [edit, setEdit] = useState<AdminUserRow | null>(null)
  const [editOrig, setEditOrig] = useState<AdminUserRow | null>(null)
  const [biometricUser, setBiometricUser] = useState<AdminUserRow | null>(null)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [creating, setCreating] = useState(false)
  const [createForm, setCreateForm] = useState({ email: '', username: '', role: 'TEACHER' })
  const [createSaving, setCreateSaving] = useState(false)
  // El error del alta va en su formulario: `msg` sólo se ve dentro de la edición, y un alta
  // rechazada (correo inválido o repetido) no mostraba nada.
  const [createError, setCreateError] = useState('')
  // Las confirmaciones son un diálogo de la app, no el `confirm()` del navegador.
  const [confirmation, setConfirmation] = useState<UserConfirmation | null>(null)
  const [confirmPending, setConfirmPending] = useState(false)
  const [rejectReason, setRejectReason] = useState('')
  const rejectReasonId = useId()
  const closeConfirmation = useCallback(() => setConfirmation(null), [])

  const load = useCallback(async (f: AdminUsersListFilters) => {
    setLoading(true)
    try {
      const qs = buildAdminUsersQueryParams(f)
      const r = await api<{ total: number; page?: number; pageSize?: number; data: AdminUserRow[] }>(`/admin/users?${qs}`)
      setData({
        total: r.total ?? 0,
        page: r.page ?? f.page,
        pageSize: r.pageSize ?? ADMIN_USERS_PAGE_SIZE,
        data: Array.isArray(r.data) ? r.data : [],
      })
      setFilters(f)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void (async () => {
      try {
        const roles = await api<OrgRoleRow[]>('/admin/org-roles')
        setOrgRoles(roles.filter((r) => r.active))
      } catch {
        setOrgRoles([])
      }
      const initial = defaultFilters()
      setDraftFilters(initial)
      await load(initial)
    })()
  }, [load])

  const roleChoicesFromApi = orgRoles.filter((r) => r.code !== 'ADMIN')
  /** Si el backend aún no devolvió roles, no dejamos selects vacíos */
  const roleChoices =
    roleChoicesFromApi.length > 0
      ? roleChoicesFromApi
      : [
          { code: 'TEACHER', label: 'Docente', active: true },
          { code: 'STAFF', label: 'Personal', active: true },
        ]

  function applyFilters() {
    void load({ ...draftFilters, page: 1 })
  }

  function resetDraftFilters() {
    const cleared = defaultFilters(draftFilters.approved)
    setDraftFilters(cleared)
    void load(cleared)
  }

  const secondaryKeys = ['active', 'verified', 'locked', 'docExpiring'] as const

  function changeUserList(approved: TriState) {
    const next = { ...defaultFilters(approved), q: draftFilters.q, role: draftFilters.role }
    setDraftFilters(next)
    void load(next)
  }

  const secondaryFilterCount = secondaryKeys.filter((key) => !!filters[key]).length

  const activeFilterCount = countActiveUserFilters({ ...filters, approved: '' })

  const totalPages = Math.max(1, Math.ceil(data.total / data.pageSize))
  const rangeStart = data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1
  const rangeEnd = Math.min(data.page * data.pageSize, data.total)

  function openEdit(u: AdminUserRow) {
    setEdit(cloneAdminUser(u))
    setEditOrig(cloneAdminUser(u))
  }
  function closeEdit() {
    setEdit(null)
    setEditOrig(null)
    setMsg('')
  }

  async function saveEdit() {
    if (!edit) return
    const username = edit.username?.trim() ?? ''
    if (username && !REGISTER_USERNAME_REGEX.test(username)) {
      setMsg('Usuario inválido. Usá 3 a 30 caracteres: letras, números, punto, guion bajo o guion.')
      return
    }
    // Pasarlo a inactivo desde la ficha también es una baja: se explica igual.
    if (Boolean(editOrig?.isActive) && edit.isActive === false) {
      setConfirmation({ kind: 'deactivate', user: edit, impact: await loadDeactivationImpact(edit), fromEdit: true })
      return
    }
    setConfirmation({ kind: 'save', user: edit, changes: buildAdminUserEditChanges(editOrig, edit) })
  }

  async function performSave(target: AdminUserRow) {
    const username = target.username?.trim() ?? ''
    setSaving(true)
    setMsg('')
    try {
      await api(`/admin/users/${target.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          role: target.role,
          username: username || undefined,
          nationalId: target.nationalId,
          firstName: target.firstName,
          lastName: target.lastName,
          isApproved: target.isApproved,
          isActive: target.isActive,
          emailVerified: !!target.emailVerifiedAt,
        }),
      })
      await load(filters)
      setNotice({ tone: 'success', text: `Se guardaron los cambios de ${displayUserName(target)}.` })
      closeEdit()
    } catch (e: unknown) {
      setMsg(getAdminUserSaveErrorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  async function createUser(e: React.FormEvent) {
    e.preventDefault()
    const username = createForm.username.trim()
    if (username && !REGISTER_USERNAME_REGEX.test(username)) {
      setCreateError('Usuario inválido. Usá 3 a 30 caracteres: letras, números, punto, guion bajo o guion.')
      return
    }
    setCreateSaving(true)
    setCreateError('')
    try {
      await api('/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          email: createForm.email.trim(),
          role: createForm.role,
          username: username || undefined,
        }),
      })
      setNotice({ tone: 'success', text: 'Usuario creado. Debe completar el registro o definir su contraseña por correo.' })
      setCreating(false)
      setCreateForm({ email: '', username: '', role: 'TEACHER' })
      await load(filters)
    } catch (err: unknown) {
      setCreateError(getAdminUserSaveErrorMessage(err))
    } finally {
      setCreateSaving(false)
    }
  }

  function closeCreate() {
    setCreating(false)
    setCreateError('')
  }

  async function performResetPassword(u: AdminUserRow) {
    try {
      const res = await api<{ ok: boolean; message?: string }>(`/admin/users/${u.id}/password/reset`, {
        method: 'POST',
        body: JSON.stringify({}),
      })
      setNotice({ tone: 'success', text: res.message || `Se envió el correo de restablecimiento a ${u.email}.` })
    } catch (err: unknown) {
      setNotice({ tone: 'error', text: getAdminUserSaveErrorMessage(err) })
    }
  }

  async function performLock(u: AdminUserRow, lock: boolean) {
    try {
      await api(`/admin/users/${u.id}/lock?lock=${lock}`, { method: 'PUT' })
      setNotice({ tone: 'success', text: lock ? `Se bloqueó a ${displayUserName(u)} por 15 minutos.` : `Se desbloqueó a ${displayUserName(u)}.` })
      await load(filters)
    } catch (e: unknown) {
      setNotice({ tone: 'error', text: getAdminUserSaveErrorMessage(e) })
    }
  }

  async function performApproval(u: AdminUserRow, next: boolean) {
    try {
      await api(`/admin/users/${u.id}`, { method: 'PUT', body: JSON.stringify({ isApproved: next }) })
      setNotice({ tone: 'success', text: next ? `${displayUserName(u)} fue aprobado.` : `${displayUserName(u)} quedó pendiente de aprobación.` })
      await load(filters)
    } catch (e: unknown) {
      setNotice({ tone: 'error', text: getAdminUserSaveErrorMessage(e) })
    }
  }

  // Rechazar borra la solicitud (cuenta, acceso y sesiones) y le avisa a la persona si verificó el
  // correo. El backend lo permite sólo a cuentas sin aprobar y sin actividad.
  async function performReject(u: AdminUserRow, reason: string) {
    const name = displayUserName(u)
    try {
      const res = await api<{ ok: boolean; notified: boolean }>(`/admin/users/${u.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: reason.trim() || undefined }),
      })
      let text = `Se rechazó la solicitud de ${name} y se borraron sus datos.`
      if (res.notified) text += ' Se le avisó por correo.'
      else if (u.emailVerifiedAt) text += ' No se pudo enviar el correo de aviso.'
      setNotice({ tone: res.notified || !u.emailVerifiedAt ? 'success' : 'error', text })
      await load(filters)
    } catch (e: unknown) {
      setNotice({ tone: 'error', text: getAdminUserSaveErrorMessage(e) })
    }
  }

  /** La baja dice antes qué se conserva y qué se cancela, con los números de esa persona. */
  async function loadDeactivationImpact(u: AdminUserRow): Promise<DeactivationImpact | null> {
    try {
      return await api<DeactivationImpact>(`/admin/users/${u.id}/deactivation-impact`)
    } catch {
      // Sin los números igual se explica qué pasa.
      return null
    }
  }

  async function toggleActive(u: AdminUserRow) {
    if (u.isActive) {
      setConfirmation({ kind: 'deactivate', user: u, impact: await loadDeactivationImpact(u), fromEdit: false })
    } else {
      setConfirmation({ kind: 'activate', user: u })
    }
  }

  async function performActive(u: AdminUserRow, next: boolean) {
    try {
      const res = await api<{ deactivation?: DeactivationImpact }>(`/admin/users/${u.id}`, { method: 'PUT', body: JSON.stringify({ isActive: next }) })
      setNotice({ tone: 'success', text: next ? `${displayUserName(u)} fue dado de alta.` : deactivationNotice(displayUserName(u), res?.deactivation) })
      await load(filters)
    } catch (e: unknown) {
      setNotice({ tone: 'error', text: getAdminUserSaveErrorMessage(e) })
    }
  }

  function openReject(u: AdminUserRow) {
    setRejectReason('')
    setConfirmation({ kind: 'reject', user: u })
  }

  function performConfirmation(c: UserConfirmation): Promise<void> {
    switch (c.kind) {
      case 'save':
        return performSave(c.user)
      case 'deactivate':
        return c.fromEdit ? performSave(c.user) : performActive(c.user, false)
      case 'activate':
        return performActive(c.user, true)
      case 'approval':
        return performApproval(c.user, c.next)
      case 'reset-password':
        return performResetPassword(c.user)
      case 'lock':
        return performLock(c.user, c.lock)
      case 'reject':
        return performReject(c.user, rejectReason)
    }
  }

  async function runConfirmation() {
    if (!confirmation || confirmPending) return
    setConfirmPending(true)
    try {
      await performConfirmation(confirmation)
    } finally {
      setConfirmPending(false)
      setConfirmation(null)
    }
  }

  function renderRowActions(u: AdminUserRow) {
    if (!u.isApproved) {
      return (
        <div className="flex flex-wrap items-center gap-2 lg:justify-end">
          {u.emailVerifiedAt && (
            canUpdate && <button type="button" onClick={() => setConfirmation({ kind: 'approval', user: u, next: true })} className="min-h-10 rounded-lg bg-emerald-600 px-3 text-xs font-medium text-white hover:bg-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-400">
              Aprobar
            </button>
          )}
          {canUpdate && <button type="button" onClick={() => openEdit(u)} aria-label="Revisar solicitud" className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-emerald-400">
            <Pencil className="h-4 w-4" aria-hidden />Revisar
          </button>}
          {canUpdate && <button type="button" onClick={() => openReject(u)} aria-label="Rechazar solicitud" className="min-h-10 rounded-lg border border-red-200 bg-red-50 px-3 text-xs font-medium text-red-700 hover:bg-red-100 focus:outline-none focus:ring-2 focus:ring-red-300">
            Rechazar
          </button>}
        </div>
      )
    }

    const biometricLabel = u.biometricLinked ? 'Huella vinculada' : 'Vincular huella'
    const biometricButtonClass = u.biometricLinked
      ? `${ICON_ACTION_BTN} border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700 focus:ring-emerald-400`
      : `${ICON_ACTION_BTN} border-amber-300 bg-amber-50 text-amber-700 hover:border-amber-400 hover:bg-amber-100 focus:ring-amber-300`
    const locked = isAccountLocked(u.lockUntil)
    // Ni la propia cuenta ni (sin ser Administración) una de Secretaría, Dirección o Adscripción se
    // dan de baja ni pasan a pendiente desde acá. No hay borrado definitivo: la baja conserva todo.
    const statusLocked = lockOf(u) !== null
    const actions = [
      { granted: canUpdate && !statusLocked, label: 'Volver a pendiente', icon: CheckCircle2, onSelect: () => setConfirmation({ kind: 'approval', user: u, next: false }) },
      { granted: canSecurity, label: 'Restablecer contraseña', icon: KeyRound, onSelect: () => setConfirmation({ kind: 'reset-password', user: u }) },
      { granted: canSecurity, label: locked ? 'Desbloquear' : 'Bloquear 15 min', icon: locked ? Unlock : Lock, onSelect: () => setConfirmation({ kind: 'lock', user: u, lock: !locked }) },
      { granted: canUpdate && (!u.isActive || !statusLocked), label: u.isActive ? 'Dar de baja' : 'Dar de alta', icon: u.isActive ? X : CheckCircle2, onSelect: () => void toggleActive(u), destructive: u.isActive },
    ].filter((action) => action.granted)

    return (
      <div className="flex min-w-0 flex-wrap items-center justify-start gap-2 lg:justify-end">
        {canUpdate && <button type="button" onClick={() => openEdit(u)} aria-label="Editar usuario" className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-emerald-400">
          <Pencil className="h-4 w-4" aria-hidden />Editar
        </button>}
        {canUpdate && <button type="button" onClick={() => setBiometricUser(u)} className={biometricButtonClass} aria-label={biometricLabel} title={biometricLabel}>
          <Fingerprint className="h-5 w-5 shrink-0" strokeWidth={2.25} aria-hidden />
        </button>}
        {actions.length > 0 && <UserActionsMenu name={displayUserName(u)} actions={actions} />}
      </div>
    )
  }

  function renderUserStatus(u: AdminUserRow) {
    return (
      <div className="flex flex-wrap gap-1.5">
        <span className={!u.isApproved ? getApprovalBadgeClass(false) : getActiveBadgeClass(u.isActive)}>
          {!u.isApproved ? 'Pendiente de aprobación' : u.isActive ? 'Activo' : 'De baja'}
        </span>
        {!u.emailVerifiedAt && <span className={getVerificationBadgeClass(null)}>Correo sin verificar</span>}
        {u.isApproved && isAccountLocked(u.lockUntil) && <span className={getLockBadgeClass(u.lockUntil)} title={getLockLabel(u.lockUntil)}>Bloqueado</span>}
      </div>
    )
  }

  function renderUserRow(u: AdminUserRow) {
    if (u.role === 'ADMIN') return null
    return (
      <tr key={u.id} className="border-b border-slate-100 transition-colors hover:bg-slate-50/80">
        <td className="px-4 py-4 align-middle text-sm">
          <div className="break-words font-medium text-slate-900">{displayUserName(u)}</div>
          <div className="truncate text-xs text-slate-500" title={u.email}>{u.email}</div>
          <div className="mt-1 truncate font-mono text-[11px] text-slate-400" title={u.username ?? undefined}>{u.username || '—'}</div>
        </td>
        <td className="px-3 py-4 align-middle text-sm text-slate-600">{getRoleLabel(u.role)}</td>
        <td className="px-3 py-4 align-middle">{renderUserStatus(u)}</td>
        <td className="px-3 py-2.5 align-middle">{renderRowActions(u)}</td>
      </tr>
    )
  }

  function renderUserCard(u: AdminUserRow) {
    if (u.role === 'ADMIN') return null
    return (
      <div key={u.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate font-medium text-slate-900">{displayUserName(u)}</div>
            <div className="truncate text-xs text-slate-500" title={u.email}>
              {u.email}
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-slate-400">{u.username || '—'}</div>
          </div>
          <span className="inline-flex shrink-0 rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-slate-700">
            {getRoleLabel(u.role)}
          </span>
        </div>
        <div className="mt-3">{renderUserStatus(u)}</div>
        <div className="mt-3 border-t border-slate-100 pt-3">{renderRowActions(u)}</div>
      </div>
    )
  }

  // La traba sale del estado guardado: una solicitud pendiente se revisa como siempre.
  const editLock = editOrig ? lockOf(editOrig) : null
  const confirmationView = confirmation ? confirmationContent(confirmation) : null

  const selectCls =
    'min-h-11 min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 shadow-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-400/40'

  return (
    <>
      <main className="responsive-page max-w-7xl">
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <ModuleHeader id="users" />
          {canCreate && <button type="button" data-tour="users.new" onClick={() => setCreating(true)} className="btn-primary shrink-0">
            <Plus className="h-4 w-4" aria-hidden />Nuevo usuario
          </button>}
        </div>

        {notice ? (
          <div
            role="status"
            className={`mb-6 flex items-start gap-3 rounded-xl border px-4 py-3 text-sm shadow-sm ${
              notice.tone === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-red-200 bg-red-50 text-red-800'
            }`}
          >
            {notice.tone === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            ) : (
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            )}
            <span className="flex-1">{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="shrink-0 rounded p-0.5 opacity-70 transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-current"
              aria-label="Cerrar aviso"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
        ) : null}

        {canCreate && creating ? (
          <section className="mb-6 rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4 shadow-sm sm:p-5">
            <h2 className="mb-3 text-lg font-semibold text-slate-900">Alta de usuario</h2>
            <form onSubmit={createUser} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="sm:col-span-2">
                <label htmlFor="create-user-email" className="mb-1 block text-xs font-medium text-slate-600">Correo</label>
                <input
                  id="create-user-email"
                  type="email"
                  required
                  value={createForm.email}
                  onChange={(e) => setCreateForm((p) => ({ ...p, email: e.target.value }))}
                  aria-invalid={createError ? true : undefined}
                  aria-describedby={createError ? 'create-user-error' : undefined}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="create-user-username" className="mb-1 block text-xs font-medium text-slate-600">Usuario</label>
                <input
                  id="create-user-username"
                  value={createForm.username}
                  onChange={(e) => setCreateForm((p) => ({ ...p, username: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                  placeholder="Opcional"
                  minLength={3}
                  maxLength={30}
                  pattern={REGISTER_USERNAME_PATTERN}
                />
              </div>
              <div>
                <label htmlFor="create-user-role" className="mb-1 block text-xs font-medium text-slate-600">Rol</label>
                <select
                  id="create-user-role"
                  value={createForm.role}
                  onChange={(e) => setCreateForm((p) => ({ ...p, role: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                >
                  {roleChoices.map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>
              {createError && (
                <p id="create-user-error" role="alert" className="text-sm text-red-700 sm:col-span-2 lg:col-span-4">
                  {createError}
                </p>
              )}
              <div className="grid gap-2 sm:col-span-2 sm:flex sm:flex-wrap lg:col-span-4">
                <button type="submit" disabled={createSaving} className="btn-primary sm:w-auto">
                  {createSaving ? 'Creando…' : 'Crear'}
                </button>
                <button type="button" onClick={closeCreate} className="btn-secondary sm:w-auto">
                  Cancelar
                </button>
              </div>
            </form>
          </section>
        ) : null}

        <section data-tour="users.search" className="mb-6 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-5">
          <h2 className="mb-3 text-sm font-semibold text-slate-800">Buscar usuarios</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="filter-q" className="mb-1 block text-xs font-medium text-slate-600">
                Búsqueda
              </label>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
                <input
                  id="filter-q"
                  value={draftFilters.q}
                  onChange={(e) => setDraftFilters({ ...draftFilters, q: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyFilters()
                  }}
                  placeholder=" Buscar por: Correo, usuario, nombre o apellido"
                  className="min-h-11 w-full rounded-lg border border-slate-200 bg-slate-50/80 py-2 pl-9 pr-3 text-sm placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-400/40"
                />
              </div>
            </div>
            <div>
              <label htmlFor="filter-role" className="mb-1 block text-xs font-medium text-slate-600">
                Rol
              </label>
              <select
                id="filter-role"
                value={draftFilters.role}
                onChange={(e) => setDraftFilters({ ...draftFilters, role: e.target.value })}
                className={`w-full ${selectCls}`}
              >
                <option value="ALL">Todos los roles</option>
                {roleChoices.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.label} ({r.code})
                  </option>
                ))}
              </select>
            </div>
          </div>
          <details className="mt-4 border-t border-slate-100 pt-3">
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg text-sm font-medium text-slate-600 [&::-webkit-details-marker]:hidden">
              <SlidersHorizontal className="h-4 w-4" aria-hidden />
              Más filtros{secondaryFilterCount > 0 ? ` · ${secondaryFilterCount} ${secondaryFilterCount === 1 ? 'activo' : 'activos'}` : ''}
              <ChevronDown className="ml-auto h-4 w-4" aria-hidden />
            </summary>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label htmlFor="filter-active" className="mb-1 block text-xs font-medium text-slate-600">
                  Alta / baja
                </label>
                <select
                  id="filter-active"
                  value={draftFilters.active}
                  onChange={(e) => setDraftFilters({ ...draftFilters, active: e.target.value as TriState })}
                  className={`w-full ${selectCls}`}
                >
                  <option value="">Cualquiera</option>
                  <option value="true">Solo alta</option>
                  <option value="false">Solo baja</option>
                </select>
              </div>
              <div>
                <label htmlFor="filter-verified" className="mb-1 block text-xs font-medium text-slate-600">
                  Correo verificado
                </label>
                <select
                  id="filter-verified"
                  value={draftFilters.verified}
                  onChange={(e) => setDraftFilters({ ...draftFilters, verified: e.target.value as TriState })}
                  className={`w-full ${selectCls}`}
                >
                  <option value="">Cualquiera</option>
                  <option value="true">Verificado</option>
                  <option value="false">Sin verificar</option>
                </select>
              </div>
              <div>
                <label htmlFor="filter-locked" className="mb-1 block text-xs font-medium text-slate-600">
                  Bloqueo temporal
                </label>
                <select
                  id="filter-locked"
                  value={draftFilters.locked}
                  onChange={(e) => setDraftFilters({ ...draftFilters, locked: e.target.value as TriState })}
                  className={`w-full ${selectCls}`}
                >
                  <option value="">Cualquiera</option>
                  <option value="true">Bloqueado ahora</option>
                  <option value="false">Sin bloqueo activo</option>
                </select>
              </div>
              <div>
                <label htmlFor="filter-doc-expiring" className="mb-1 block text-xs font-medium text-slate-600">
                  Documento de identidad
                </label>
                <select
                  id="filter-doc-expiring"
                  value={draftFilters.docExpiring}
                  onChange={(e) => setDraftFilters({ ...draftFilters, docExpiring: e.target.value as TriState })}
                  className={`w-full ${selectCls}`}
                >
                  <option value="">Cualquiera</option>
                  <option value="true">Por vencer (90 días)</option>
                </select>
              </div>
            </div>
          </details>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <button
              type="button"
              onClick={applyFilters}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-400"
            >
              Aplicar filtros
            </button>
            <button
              type="button"
              onClick={resetDraftFilters}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-slate-300"
            >
              Limpiar
            </button>
            {activeFilterCount > 0 ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 sm:ml-1">
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-emerald-100 px-1.5 text-xs font-semibold text-emerald-700">
                  {activeFilterCount}
                </span>
                {activeFilterCount === 1 ? 'filtro activo' : 'filtros activos'}
              </span>
            ) : null}
          </div>
        </section>

        <div className="mb-3 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <div role="group" aria-label="Filtrar usuarios por aprobación" className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
              {([
                { label: 'Todos', value: '' },
                { label: 'Aprobados', value: 'true' },
                { label: 'Pendientes', value: 'false' },
              ] as const).map(({ label, value }) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={filters.approved === value}
                  disabled={loading}
                  onClick={() => changeUserList(value)}
                  className={`min-h-10 rounded-lg px-3 text-sm font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-emerald-400 disabled:cursor-wait ${
                    filters.approved === value
                      ? 'bg-white text-emerald-700 shadow-sm'
                      : 'text-slate-600 hover:bg-white/70 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="text-sm text-slate-600">
              {loading ? (
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin text-emerald-600" aria-hidden />
                  Cargando…
                </span>
              ) : data.total === 0 ? (
                'Sin resultados con los filtros actuales.'
              ) : (
                <>
                  Mostrando <strong className="font-semibold text-slate-900">{rangeStart}</strong> –{' '}
                  <strong className="font-semibold text-slate-900">{rangeEnd}</strong> de{' '}
                  <strong className="font-semibold text-slate-900">{data.total}</strong>
                </>
              )}
            </p>
          </div>
          {data.total > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={loading || data.page <= 1}
                onClick={() => void load({ ...filters, page: filters.page - 1 })}
                className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden /> Anterior
              </button>
              <span className="text-sm text-slate-600">
                Página {data.page} / {totalPages}
              </span>
              <button
                type="button"
                disabled={loading || data.page >= totalPages}
                onClick={() => void load({ ...filters, page: filters.page + 1 })}
                className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm disabled:opacity-40"
              >
                Siguiente <ChevronRight className="h-4 w-4" aria-hidden />
              </button>
            </div>
          )}
        </div>

        <div data-tour="users.list" className="hidden overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm sm:block">
          <ScrollRegion label="Tabla de usuarios" className="overflow-x-auto">
            <table className="w-full min-w-[720px] table-fixed text-sm">
              <colgroup>
                <col className="w-[32%]" />
                <col className="w-[16%]" />
                <col className="w-[24%]" />
                <col className="w-[28%]" />
              </colgroup>
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-3">Persona</th>
                  <th className="px-3 py-3">Rol</th>
                  <th className="px-3 py-3">Estado de cuenta</th>
                  <th className="px-3 py-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {!loading &&
                  (data.data ?? []).map(renderUserRow).filter(Boolean)}
                {loading && (
                  <tr>
                    <td colSpan={4} className="px-3 py-10 text-center text-sm text-slate-500">
                      <Loader2 className="mx-auto mb-2 h-6 w-6 animate-spin text-emerald-600" aria-hidden />
                      Cargando usuarios…
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </ScrollRegion>
        </div>

        <div data-tour="users.list" className="space-y-3 sm:hidden">
          {loading ? (
            <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200/80 bg-white py-10 text-sm text-slate-500 shadow-sm">
              <Loader2 className="h-5 w-5 animate-spin text-emerald-600" aria-hidden />
              Cargando usuarios…
            </div>
          ) : (
            (data.data ?? []).map(renderUserCard).filter(Boolean)
          )}
        </div>

        {canUpdate && edit && (
          <div className="responsive-modal bg-slate-900/40 backdrop-blur-[1px]">
            <div className="responsive-modal-panel max-w-lg border-slate-200">
              <h2 className="text-lg font-semibold text-slate-900">{editOrig?.isApproved ? 'Editar usuario' : 'Revisar solicitud'}</h2>
              <p className="mt-1 text-xs text-slate-500">{edit.email}</p>
              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label htmlFor="edit-user-usuario-login" className="mb-1 block text-xs font-medium text-slate-600">Usuario</label>
                  <input
                    id="edit-user-usuario-login"
                    value={edit.username ?? ''}
                    onChange={(e) => setEdit({ ...edit, username: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-400/40"
                    minLength={3}
                    maxLength={30}
                    pattern={REGISTER_USERNAME_PATTERN}
                  />
                </div>
                <div>
                  <label htmlFor="edit-user-nombre" className="mb-1 block text-xs font-medium text-slate-600">Nombre</label>
                  <input
                    id="edit-user-nombre"
                    value={edit.firstName ?? ''}
                    onChange={(e) => setEdit({ ...edit, firstName: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-400/40"
                  />
                </div>
                <div>
                  <label htmlFor="edit-user-apellido" className="mb-1 block text-xs font-medium text-slate-600">Apellido</label>
                  <input
                    id="edit-user-apellido"
                    value={edit.lastName ?? ''}
                    onChange={(e) => setEdit({ ...edit, lastName: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-400/40"
                  />
                </div>
                <div>
                  <label htmlFor="edit-user-rol" className="mb-1 block text-xs font-medium text-slate-600">Rol</label>
                  {edit.role === 'ADMIN' ? (
                    <input id="edit-user-rol" value={getRoleLabel('ADMIN')} disabled className="w-full rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-sm text-slate-500" />
                  ) : (
                    <select
                      id="edit-user-rol"
                      value={edit.role}
                      disabled={editLock !== null}
                      onChange={(e) => setEdit({ ...edit, role: e.target.value })}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-400/40 disabled:bg-slate-50 disabled:text-slate-500"
                    >
                      {!roleChoices.some((r) => r.code === edit.role) && edit.role !== 'ADMIN' ? (
                        <option value={edit.role}>{getRoleLabel(edit.role)}</option>
                      ) : null}
                      {roleChoices.map((r) => (
                        <option key={r.code} value={r.code}>
                          {r.label} ({r.code})
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <div>
                  <label htmlFor="edit-user-cedula" className="mb-1 block text-xs font-medium text-slate-600">Cédula</label>
                  <input
                    id="edit-user-cedula"
                    value={edit.nationalId ?? ''}
                    onChange={(e) => setEdit({ ...edit, nationalId: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-400/40"
                  />
                </div>
                {editOrig?.isApproved && (
                  <>
                    <div>
                      <label htmlFor="edit-user-aprobacion" className="mb-1 block text-xs font-medium text-slate-600">Aprobación</label>
                      <select
                        id="edit-user-aprobacion"
                        value={edit.isApproved ? 'true' : 'false'}
                        disabled={editLock !== null}
                        onChange={(e) => setEdit({ ...edit, isApproved: e.target.value === 'true' })}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm disabled:bg-slate-50 disabled:text-slate-500"
                      >
                        <option value="false">Pendiente</option>
                        <option value="true">Aprobado</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="edit-user-estado-cuenta" className="mb-1 block text-xs font-medium text-slate-600">Estado cuenta</label>
                      <select
                        id="edit-user-estado-cuenta"
                        value={edit.isActive ? 'true' : 'false'}
                        disabled={editLock !== null}
                        onChange={(e) => setEdit({ ...edit, isActive: e.target.value === 'true' })}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm disabled:bg-slate-50 disabled:text-slate-500"
                      >
                        <option value="true">Alta</option>
                        <option value="false">Baja</option>
                      </select>
                    </div>
                  </>
                )}
                <div>
                  <label htmlFor="edit-user-verificacion-email" className="mb-1 block text-xs font-medium text-slate-600">Verificación email</label>
                  <select
                    id="edit-user-verificacion-email"
                    value={edit.emailVerifiedAt ? 'true' : 'false'}
                    onChange={(e) =>
                      setEdit({
                        ...edit,
                        emailVerifiedAt:
                          e.target.value === 'true' ? edit.emailVerifiedAt ?? new Date().toISOString() : null,
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                  >
                    <option value="false">Sin verificar</option>
                    <option value="true">Verificado</option>
                  </select>
                  <p className="mt-1 text-[11px] text-slate-400">
                    Marcá “Verificado” para validar el email a mano si el usuario no recibe el correo.
                  </p>
                </div>
              </div>
              {editLock && <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">{ACCOUNT_LOCK_HINT[editLock]}</p>}
              {msg && <p className="mt-3 text-sm text-red-600">{msg}</p>}
              <div className="mt-6 flex flex-col justify-end gap-2 border-t border-slate-100 pt-4 sm:flex-row">
                <button
                  type="button"
                  onClick={closeEdit}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={saveEdit}
                  disabled={saving}
                  className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  {saving ? 'Guardando…' : 'Guardar cambios'}
                </button>
              </div>
            </div>
          </div>
        )}

        {canUpdate && biometricUser && (
          <div className="responsive-modal bg-slate-900/40 backdrop-blur-[1px]">
            <div className="responsive-modal-panel max-w-xl border-slate-200">
              <div className="mb-4 flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold text-slate-900">Vincular huella</h2>
                  <p className="mt-1 text-xs text-slate-500">{displayUserName(biometricUser)} · {biometricUser.email}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setBiometricUser(null)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cerrar
                </button>
              </div>
              <BiometricLinkSection
                targetUserId={biometricUser.id}
                targetUserName={displayUserName(biometricUser)}
                onChanged={() => void load(filters)}
              />
            </div>
          </div>
        )}

        {confirmation && confirmationView && (
          <ConfirmDialog
            title={confirmationView.title}
            message={confirmationView.message}
            confirmLabel={confirmationView.confirmLabel}
            tone={confirmationView.tone}
            pending={confirmPending}
            onConfirm={() => void runConfirmation()}
            onCancel={closeConfirmation}
          >
            {confirmation.kind === 'reject' && (
              <div>
                <label htmlFor={rejectReasonId} className="mb-1 block text-xs font-medium text-slate-600">
                  Motivo (opcional)
                </label>
                <textarea
                  id={rejectReasonId}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  rows={3}
                  maxLength={500}
                  disabled={confirmPending}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-400/40"
                />
                {confirmation.user.emailVerifiedAt && <p className="mt-1 text-xs text-slate-500">Se incluye en el correo que le llega.</p>}
              </div>
            )}
          </ConfirmDialog>
        )}
      </main>
    </>
  )
}
