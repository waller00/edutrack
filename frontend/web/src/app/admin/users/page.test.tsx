import { useOptionalAuth } from '@/contexts/AuthContext'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AdminUsersPage from './page'
import { api } from '@/lib/api/client'

vi.mock('@/components/auth/RoleGuard', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div data-testid="guard">{children}</div>,
}))

vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuth: vi.fn(() => ({ me: { role: 'ADMIN', permissions: [{ id: 'users.create', scope: 'all' }, { id: 'users.update', scope: 'all' }, { id: 'users.security', scope: 'all' }] } })) }))

vi.mock('@/lib/api/client', () => ({ api: vi.fn() }))

const mockedApi = vi.mocked(api)

const orgRoles = [
  { code: 'TEACHER', label: 'Docente', active: true },
  { code: 'STAFF', label: 'Administrativo', active: true },
]

const row = {
  id: 'u1',
  email: 'e@test.com',
  username: 'user1',
  role: 'TEACHER',
  firstName: 'Ana',
  lastName: 'L',
  emailVerifiedAt: '2024-06-01T00:00:00.000Z',
  isApproved: true,
  isActive: true,
}

function openActions(name = 'Ana L') {
  fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: `Más acciones de ${name}` }))
  return within(screen.getByRole('dialog', { name: `Acciones de ${name}` }))
}

/** La confirmación es un diálogo de la app (ya no `confirm()` ni `prompt()` del navegador). */
async function confirmDialog(title: RegExp | string) {
  return within(await screen.findByRole('dialog', { name: title }))
}

describe('AdminUsersPage', () => {
  beforeEach(() => {
    mockedApi.mockReset()
    vi.stubGlobal('confirm', vi.fn(() => true))
    vi.stubGlobal('prompt', vi.fn(() => null))
    vi.stubGlobal('alert', vi.fn())
  })

  afterEach(() => {
    // Ninguna acción de la pantalla vuelve a los cuadros del navegador.
    expect(globalThis.confirm).not.toHaveBeenCalled()
    expect(globalThis.prompt).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('carga roles y usuarios', async () => {
    mockedApi.mockResolvedValueOnce(orgRoles).mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [row] })

    render(<AdminUsersPage />)

    expect((await screen.findAllByText('user1')).length).toBeGreaterThan(0)
    const table = screen.getByRole('table')
    expect(table).toHaveTextContent('Activo')
    expect(within(table).getAllByRole('columnheader')).toHaveLength(4)
    expect(mockedApi).toHaveBeenCalledWith('/admin/org-roles')
    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/admin/users?'))
  })

  it('muestra tres botones junto a los resultados, arranca en Todos y conserva el estado al paginar', async () => {
    mockedApi.mockImplementation(async (url) => {
      if (url === '/admin/org-roles') return orgRoles as never
      const params = new URL(String(url), 'http://localhost').searchParams
      return { total: 41, page: Number(params.get('page')), pageSize: 20, data: [row] } as never
    })
    render(<AdminUsersPage />)
    await screen.findAllByText('user1')
    expect(screen.queryByLabelText('Mostrar')).toBeNull()
    const buttons = within(screen.getByRole('group', { name: 'Filtrar usuarios por aprobación' })).getAllByRole('button')
    expect(buttons.map((button) => button.textContent)).toEqual(['Todos', 'Aprobados', 'Pendientes'])
    expect(buttons[0]).toHaveAttribute('aria-pressed', 'true')
    expect(mockedApi).toHaveBeenLastCalledWith('/admin/users?page=1&pageSize=20')
    fireEvent.click(buttons[2])
    await waitFor(() => expect(buttons[2]).toHaveAttribute('aria-pressed', 'true'))
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
    await waitFor(() => expect(mockedApi).toHaveBeenLastCalledWith('/admin/users?page=2&pageSize=20&approved=false'))
    fireEvent.click(buttons[0])
    await waitFor(() => expect(mockedApi).toHaveBeenLastCalledWith('/admin/users?page=1&pageSize=20'))
    expect(buttons[0]).toHaveAttribute('aria-pressed', 'true')
    expect(buttons[2]).toHaveAttribute('aria-pressed', 'false')
  })

  it('marca en verde el botón cuando el usuario tiene huella vinculada', async () => {
    mockedApi
      .mockResolvedValueOnce(orgRoles)
      .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [{ ...row, biometricLinked: true }] })

    render(<AdminUsersPage />)

    await screen.findAllByText('user1')
    const button = within(screen.getByRole('table')).getByRole('button', { name: 'Huella vinculada' })
    expect(button).toHaveClass('bg-emerald-600')
    expect(button).toHaveClass('text-white')
    expect(button).toHaveClass('shrink-0')
    expect(button).toHaveClass('h-9')
    expect(button).toHaveClass('w-9')
  })

  it('muestra botón de huella reconocible sin vincular', async () => {
    mockedApi
      .mockResolvedValueOnce(orgRoles)
      .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [{ ...row, biometricLinked: false }] })

    render(<AdminUsersPage />)

    await screen.findAllByText('user1')
    const button = within(screen.getByRole('table')).getByRole('button', { name: 'Vincular huella' })
    expect(button).toHaveClass('bg-amber-50')
    expect(button).toHaveClass('text-amber-700')
    expect(button).not.toHaveClass('bg-emerald-600')
    expect(button).toHaveClass('h-9')
    expect(button).toHaveClass('w-9')
  })

  it('aplicar filtros actualiza query', async () => {
    mockedApi
      .mockResolvedValueOnce(orgRoles)
      .mockResolvedValueOnce({ total: 0, page: 1, pageSize: 20, data: [] })
      .mockResolvedValueOnce({ total: 0, page: 1, pageSize: 20, data: [] })

    render(<AdminUsersPage />)
    await waitFor(() => expect(mockedApi).toHaveBeenCalledTimes(2))

    fireEvent.change(screen.getByLabelText('Búsqueda'), { target: { value: 'ana' } })
    fireEvent.change(screen.getByLabelText('Rol'), { target: { value: 'STAFF' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }))

    await waitFor(() => {
      const last = mockedApi.mock.calls[mockedApi.mock.calls.length - 1]?.[0] as string
      expect(last).toContain('q=ana')
      expect(last).toContain('role=STAFF')
    })
  })

  it('abre edición y guarda', async () => {
    mockedApi
      .mockResolvedValueOnce(orgRoles)
      .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [row] })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [{ ...row, username: 'newname' }] })

    render(<AdminUsersPage />)
    await screen.findAllByText('user1')

    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Editar usuario' }))
    expect(await screen.findByRole('heading', { name: 'Editar usuario' })).toBeInTheDocument()

    fireEvent.change(screen.getByDisplayValue('user1'), { target: { value: 'newname' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))

    // Antes de guardar, el diálogo dice qué cambia; recién al confirmar se manda.
    const dialog = await confirmDialog('¿Guardar los cambios de Ana L?')
    expect(mockedApi).not.toHaveBeenCalledWith(`/admin/users/${row.id}`, expect.any(Object))
    fireEvent.click(dialog.getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() => expect(mockedApi).toHaveBeenCalledWith(`/admin/users/${row.id}`, expect.any(Object)))
  })

  it('rechaza una solicitud pendiente con motivo y avisa que se mandó el correo', async () => {
    const pendingRow = { ...row, isApproved: false }
    mockedApi
      .mockResolvedValueOnce(orgRoles)
      .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [pendingRow] })
      .mockResolvedValueOnce({ ok: true, notified: true })
      .mockResolvedValueOnce({ total: 0, page: 1, pageSize: 20, data: [] })

    render(<AdminUsersPage />)
    await screen.findAllByText('user1')

    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Rechazar solicitud' }))

    const dialog = await confirmDialog('¿Rechazar la solicitud de Ana L?')
    expect(dialog.getByText(/Le va a llegar un correo/)).toBeInTheDocument()
    expect(dialog.getByText('Se incluye en el correo que le llega.')).toBeInTheDocument()
    fireEvent.change(dialog.getByLabelText('Motivo (opcional)'), { target: { value: '  No trabaja en el liceo  ' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Rechazar' }))

    await waitFor(() =>
      expect(mockedApi).toHaveBeenCalledWith(`/admin/users/${row.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'No trabaja en el liceo' }),
      }),
    )
    expect(await screen.findByText(/Se le avisó por correo/)).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: /Rechazar la solicitud/ })).toBeNull()
  })

  it('al rechazar sin correo verificado lo aclara y cancelar no hace nada', async () => {
    const unverified = { ...row, isApproved: false, emailVerifiedAt: null }
    mockedApi
      .mockResolvedValueOnce(orgRoles)
      .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [unverified] })

    render(<AdminUsersPage />)
    await screen.findAllByText('user1')

    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Rechazar solicitud' }))

    const dialog = await confirmDialog('¿Rechazar la solicitud de Ana L?')
    expect(dialog.getByText(/No se le manda correo/)).toBeInTheDocument()
    expect(dialog.queryByText('Se incluye en el correo que le llega.')).toBeNull()
    fireEvent.click(dialog.getByRole('button', { name: 'Cancelar' }))

    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Rechazar la solicitud/ })).toBeNull())
    expect(mockedApi).not.toHaveBeenCalledWith(`/admin/users/${row.id}/reject`, expect.any(Object))
  })

  it('no muestra Rechazar a una cuenta aprobada', async () => {
    mockedApi.mockResolvedValueOnce(orgRoles).mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [row] })

    render(<AdminUsersPage />)
    await screen.findAllByText('user1')

    expect(openActions().queryByRole('button', { name: 'Rechazar solicitud' })).toBeNull()
  })

  it('pasarlo a inactivo desde la ficha también explica la baja', async () => {
    mockedApi.mockImplementation(async (url: string) => {
      if (url.endsWith('/deactivation-impact')) return { seriesEnded: 1, eventsCancelled: 0, substitutions: 0, biometric: false } as never
      if (url.startsWith('/admin/users')) return { total: 1, page: 1, pageSize: 20, data: [row] } as never
      return orgRoles as never
    })
    render(<AdminUsersPage />)
    await screen.findAllByText('user1')
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Editar usuario' }))
    fireEvent.change(document.getElementById('edit-user-estado-cuenta')!, { target: { value: 'false' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    const dialog = await confirmDialog('¿Dar de baja a Ana L?')
    expect(dialog.getByText(/1 clase o jornada semanal: termina hoy/)).toBeInTheDocument()
    fireEvent.click(dialog.getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '¿Dar de baja a Ana L?' })).toBeNull())
    expect(mockedApi).not.toHaveBeenCalledWith(`/admin/users/${row.id}`, expect.objectContaining({ method: 'PUT' }))
  })

  it('no guarda edición con usuario inválido', async () => {
    mockedApi
      .mockResolvedValueOnce(orgRoles)
      .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [row] })

    render(<AdminUsersPage />)
    await screen.findAllByText('user1')

    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Editar usuario' }))
    fireEvent.change(screen.getByDisplayValue('user1'), { target: { value: 'no valido!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))

    expect(await screen.findByText(/Usuario inválido/i)).toBeInTheDocument()
    expect(mockedApi).not.toHaveBeenCalledWith(`/admin/users/${row.id}`, expect.any(Object))
  })

  it('un alta rechazada dice por qué en el mismo formulario', async () => {
    // "ana@liceo" pasa la validación del navegador; antes el error quedaba en la ventana de edición, cerrada.
    mockedApi
      .mockResolvedValueOnce(orgRoles)
      .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [row] })
      .mockRejectedValueOnce({
        message: 'El correo no es válido: tiene que tener la forma nombre@ejemplo.com.',
        status: 400,
        specific: true,
      })

    render(<AdminUsersPage />)
    await screen.findAllByText('user1')
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo usuario' }))
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'ana@liceo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Crear' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('El correo no es válido')
    expect(screen.getByLabelText('Correo')).toHaveAttribute('aria-invalid', 'true')
    expect(mockedApi).toHaveBeenCalledWith('/admin/users', expect.objectContaining({ method: 'POST' }))

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo usuario' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('error al guardar', async () => {
    mockedApi
      .mockResolvedValueOnce(orgRoles)
      .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [row] })
      .mockRejectedValueOnce({ message: '409 conflict' })

    render(<AdminUsersPage />)
    await screen.findAllByText('user1')
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Editar usuario' }))
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    fireEvent.click((await confirmDialog('¿Guardar los cambios de Ana L?')).getByRole('button', { name: 'Guardar cambios' }))

    // El error queda en la ficha, que sigue abierta.
    expect(await screen.findByText(/registrados/i)).toBeInTheDocument()
  })

  it('bloqueo llama API', async () => {
    mockedApi
      .mockResolvedValueOnce(orgRoles)
      .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [row] })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [row] })

    render(<AdminUsersPage />)
    await screen.findAllByText('user1')

    fireEvent.click(openActions().getByRole('button', { name: 'Bloquear 15 min' }))
    fireEvent.click((await confirmDialog('¿Bloquear a Ana L 15 minutos?')).getByRole('button', { name: 'Bloquear' }))
    await waitFor(() => expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/lock'), expect.any(Object)))
  })

  it('toggle aprobación llama API', async () => {
    mockedApi
      .mockResolvedValueOnce(orgRoles)
      .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [row] })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [{ ...row, isApproved: false }] })

    render(<AdminUsersPage />)
    await screen.findAllByText('user1')

    fireEvent.click(openActions().getByRole('button', { name: 'Volver a pendiente' }))
    fireEvent.click((await confirmDialog('¿Pasar a Ana L a pendiente?')).getByRole('button', { name: 'Pasar a pendiente' }))

    await waitFor(() =>
      expect(mockedApi).toHaveBeenCalledWith(`/admin/users/${row.id}`, expect.objectContaining({ method: 'PUT' })),
    )
  })

  it('los botones separan usuarios aprobados de pendientes sin excluir correos sin verificar', async () => {
    mockedApi
      .mockResolvedValueOnce(orgRoles)
      .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [row] })
      .mockResolvedValueOnce({ total: 0, page: 1, pageSize: 20, data: [] })

    render(<AdminUsersPage />)
    await screen.findAllByText('user1')

    fireEvent.click(screen.getByRole('button', { name: 'Pendientes' }))

    await waitFor(() => {
      const last = mockedApi.mock.calls.at(-1)?.[0] as string
      expect(last).toContain('approved=false')
      expect(last).not.toContain('verified=')
    })
  })

  it('no deja aprobar una cuenta que todavía no verificó el correo', async () => {
    mockedApi
      .mockResolvedValueOnce(orgRoles)
      .mockResolvedValueOnce({
        total: 1,
        page: 1,
        pageSize: 20,
        data: [{ ...row, isApproved: false, emailVerifiedAt: null }],
      })

    render(<AdminUsersPage />)
    await screen.findAllByText('user1')

    expect(within(screen.getByRole('table')).queryByRole('button', { name: 'Aprobar' })).toBeNull()
    expect(within(screen.getByRole('table')).getByText('Correo sin verificar')).toBeInTheDocument()
    expect(mockedApi).not.toHaveBeenCalledWith(`/admin/users/${row.id}`, expect.anything())
  })

  it('muestra el banner de feedback al restablecer contraseña', async () => {
    mockedApi
      .mockResolvedValueOnce(orgRoles)
      .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [row] })
      .mockResolvedValueOnce({ ok: true, message: 'Se envió el correo de restablecimiento.' })

    render(<AdminUsersPage />)
    await screen.findAllByText('user1')

    fireEvent.click(openActions().getByRole('button', { name: 'Restablecer contraseña' }))
    const dialog = await confirmDialog('Restablecer contraseña')
    expect(dialog.getByText('¿Enviar el correo de restablecimiento de contraseña a e@test.com?')).toBeInTheDocument()
    fireEvent.click(dialog.getByRole('button', { name: 'Enviar correo' }))

    expect(await screen.findByText('Se envió el correo de restablecimiento.')).toBeInTheDocument()
  })

  it('renderiza las tarjetas mobile además de la tabla', async () => {
    mockedApi
      .mockResolvedValueOnce(orgRoles)
      .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [row] })

    render(<AdminUsersPage />)

    // username aparece en la fila de tabla y en la tarjeta mobile
    const matches = await screen.findAllByText('user1')
    expect(matches.length).toBeGreaterThanOrEqual(2)
  })

  it('pliega los filtros secundarios, conserva los aplicados al cerrarlos y permite limpiarlos', async () => {
    mockedApi.mockResolvedValueOnce(orgRoles).mockResolvedValue({ total: 0, page: 1, pageSize: 20, data: [] })
    render(<AdminUsersPage />)
    await waitFor(() => expect(mockedApi).toHaveBeenCalledTimes(2))

    const summary = screen.getByText('Más filtros')
    const details = summary.closest('details')!
    expect(details).not.toHaveAttribute('open')
    fireEvent.click(summary)
    expect(details).toHaveAttribute('open')
    fireEvent.change(screen.getByLabelText('Bloqueo temporal'), { target: { value: 'true' } })
    fireEvent.change(screen.getByLabelText('Documento de identidad'), { target: { value: 'true' } })
    expect(mockedApi).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: 'Todos' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }))
    await waitFor(() => expect(mockedApi).toHaveBeenLastCalledWith(expect.stringContaining('locked=true&docExpiring=true')))
    fireEvent.click(screen.getByText('Más filtros · 2 activos'))
    expect(details).not.toHaveAttribute('open')
    expect(screen.getByText('Más filtros · 2 activos')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar' }))
    await waitFor(() => expect(mockedApi).toHaveBeenLastCalledWith('/admin/users?page=1&pageSize=20'))
    expect(screen.getByRole('button', { name: 'Todos' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('Bloqueo temporal')).toHaveValue('')
    expect(screen.getByLabelText('Documento de identidad')).toHaveValue('')
  })

  it('conserva búsqueda y rol al cambiar de lista y Limpiar mantiene la lista de pendientes', async () => {
    mockedApi.mockResolvedValueOnce(orgRoles).mockResolvedValue({ total: 0, page: 1, pageSize: 20, data: [] })
    render(<AdminUsersPage />)
    await waitFor(() => expect(mockedApi).toHaveBeenCalledTimes(2))
    expect(mockedApi).toHaveBeenLastCalledWith('/admin/users?page=1&pageSize=20')
    fireEvent.change(screen.getByLabelText('Búsqueda'), { target: { value: 'ana' } })
    fireEvent.change(screen.getByLabelText('Rol'), { target: { value: 'STAFF' } })
    fireEvent.click(screen.getByRole('button', { name: 'Pendientes' }))
    await waitFor(() => expect(mockedApi).toHaveBeenLastCalledWith('/admin/users?page=1&pageSize=20&q=ana&role=STAFF&approved=false'))
    fireEvent.click(screen.getByText('Más filtros'))
    fireEvent.change(screen.getByLabelText('Correo verificado'), { target: { value: 'false' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }))
    await waitFor(() => expect(mockedApi).toHaveBeenLastCalledWith('/admin/users?page=1&pageSize=20&q=ana&role=STAFF&approved=false&verified=false'))
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar' }))
    await waitFor(() => expect(mockedApi).toHaveBeenLastCalledWith('/admin/users?page=1&pageSize=20&approved=false'))
    expect(screen.getByRole('button', { name: 'Pendientes' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Aprobados' }))
    await waitFor(() => expect(mockedApi).toHaveBeenLastCalledWith('/admin/users?page=1&pageSize=20&approved=true'))
  })

  it.each([true, false])('una solicitud pendiente solo ofrece acciones de revisión (correo verificado: %s)', async (verified) => {
    mockedApi.mockResolvedValueOnce(orgRoles).mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [{ ...row, isApproved: false, isActive: false, emailVerifiedAt: verified ? row.emailVerifiedAt : null }] })
    render(<AdminUsersPage />)
    await screen.findAllByText('user1')
    expect(screen.getAllByRole('button', { name: 'Revisar solicitud' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Rechazar solicitud' })).toHaveLength(2)
    expect(screen.queryAllByRole('button', { name: 'Aprobar' })).toHaveLength(verified ? 2 : 0)
    expect(screen.queryByRole('button', { name: /huella|Más acciones|contraseña|Bloquear|Dar de|Eliminar/ })).toBeNull()
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Revisar solicitud' }))
    expect(screen.getByRole('heading', { name: 'Revisar solicitud' })).toBeInTheDocument()
    expect(screen.queryByText('Estado cuenta')).toBeNull()
    expect(screen.queryByText('Aprobación')).toBeNull()
    expect(mockedApi).toHaveBeenCalledTimes(2)
  })

  it('aprobar retira la solicitud de pendientes y recarga esa misma lista', async () => {
    let approved = false
    mockedApi.mockImplementation(async (url, options) => {
      if (url === '/admin/org-roles') return orgRoles as never
      if (url === '/admin/users/u1' && options?.method === 'PUT') {
        approved = true
        return {} as never
      }
      const showingPending = new URL(String(url), 'http://localhost').searchParams.get('approved') === 'false'
      const data = showingPending && !approved ? [{ ...row, isApproved: false }] : []
      return { total: data.length, page: 1, pageSize: 20, data } as never
    })
    render(<AdminUsersPage />)
    await waitFor(() => expect(mockedApi).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('button', { name: 'Pendientes' }))
    await screen.findAllByText('user1')
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Aprobar' }))
    const dialog = await confirmDialog('Aprobar solicitud')
    expect(dialog.getByText('¿Aprobar a Ana L como Docente? Le va a llegar un correo avisándole.')).toBeInTheDocument()
    fireEvent.click(dialog.getByRole('button', { name: 'Aprobar' }))
    await waitFor(() => expect(screen.queryAllByText('user1')).toHaveLength(0))
    expect(mockedApi).toHaveBeenCalledWith('/admin/users/u1', { method: 'PUT', body: JSON.stringify({ isApproved: true }) })
    expect(mockedApi).toHaveBeenLastCalledWith('/admin/users?page=1&pageSize=20&approved=false')
    expect(screen.getByRole('button', { name: 'Pendientes' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('el menú cierra con Escape o al hacer clic afuera y no cambia la cuenta', async () => {
    mockedApi.mockResolvedValueOnce(orgRoles).mockResolvedValue({ total: 1, page: 1, pageSize: 20, data: [row] })
    render(<AdminUsersPage />)
    await screen.findAllByText('user1')
    const trigger = within(screen.getByRole('table')).getByRole('button', { name: 'Más acciones de Ana L' })
    const actions = openActions()
    expect(actions.getByRole('button', { name: 'Volver a pendiente' })).toHaveFocus()
    expect(actions.queryByRole('button', { name: 'Eliminar definitivamente' })).toBeNull()
    fireEvent(window, new Event('resize'))
    expect(screen.getByRole('dialog', { name: 'Acciones de Ana L' })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger).toHaveFocus()
    openActions()
    fireEvent.pointerDown(screen.getByRole('heading', { name: 'Usuarios' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(mockedApi).toHaveBeenCalledTimes(2)
  })

  it('al dar de baja dice qué se cancela y después lo que se canceló', async () => {
    const impact = { seriesEnded: 2, eventsCancelled: 0, substitutions: 1, biometric: true }
    mockedApi.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/deactivation-impact')) return impact as never
      if (init?.method === 'PUT') return { ok: true, deactivation: impact } as never
      if (url.startsWith('/admin/users')) return { total: 1, page: 1, pageSize: 20, data: [row] } as never
      return orgRoles as never
    })
    render(<AdminUsersPage />)
    await screen.findAllByText('user1')
    fireEvent.click(openActions().getByRole('button', { name: 'Dar de baja' }))
    const dialog = await confirmDialog('¿Dar de baja a Ana L?')
    expect(dialog.getByText(/2 clases o jornadas semanales: terminan hoy/)).toBeInTheDocument()
    expect(dialog.getByText(/1 suplencia prevista/)).toBeInTheDocument()
    fireEvent.click(dialog.getByRole('button', { name: 'Dar de baja' }))
    expect(await screen.findByText(/fue dado de baja \(2 actividades canceladas, 1 suplencia borrada, huella desactivada\)/)).toBeInTheDocument()
  })

  it('la baja se confirma en el diálogo, y a una cuenta de baja no se la borra: sólo se la da de alta', async () => {
    mockedApi.mockResolvedValueOnce(orgRoles).mockResolvedValue({ total: 1, page: 1, pageSize: 20, data: [row] })
    const view = render(<AdminUsersPage />)
    await screen.findAllByText('user1')
    fireEvent.click(openActions().getByRole('button', { name: 'Dar de baja' }))
    // Antes de confirmar consulta qué se cancelaría; si no confirma, no cambia nada.
    const dialog = await confirmDialog('¿Dar de baja a Ana L?')
    expect(dialog.getByText(/Se conserva todo lo que ya pasó/)).toBeInTheDocument()
    expect(mockedApi).toHaveBeenCalledWith(`/admin/users/${row.id}/deactivation-impact`)
    fireEvent.click(dialog.getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(mockedApi).not.toHaveBeenCalledWith(`/admin/users/${row.id}`, expect.objectContaining({ method: 'PUT' }))
    view.unmount()

    mockedApi.mockReset()
    mockedApi.mockResolvedValueOnce(orgRoles).mockResolvedValueOnce({ total: 1, page: 1, pageSize: 20, data: [{ ...row, isActive: false }] }).mockResolvedValueOnce({}).mockResolvedValueOnce({ total: 0, data: [] })
    render(<AdminUsersPage />)
    await screen.findAllByText('user1')
    expect(within(screen.getByRole('table')).getByText('De baja')).toBeInTheDocument()
    const actions = openActions()
    expect(actions.queryByRole('button', { name: /Eliminar/ })).toBeNull()
    fireEvent.click(actions.getByRole('button', { name: 'Dar de alta' }))
    fireEvent.click((await confirmDialog('¿Dar de alta a Ana L?')).getByRole('button', { name: 'Dar de alta' }))
    await waitFor(() => expect(mockedApi).toHaveBeenCalledWith('/admin/users/u1', { method: 'PUT', body: JSON.stringify({ isActive: true }) }))
    expect(mockedApi).not.toHaveBeenCalledWith('/admin/users/u1', { method: 'DELETE' })
  })

  describe('las bajas que sólo da Administración', () => {
    const secretaria = { ...row, id: 'sec', email: 'sec@test.com', username: 'sec', role: 'SECRETARIA', firstName: 'Sara', lastName: 'Sec' }
    const otraSecretaria = { ...row, id: 'sec2', email: 'sec2@test.com', username: 'sec2', role: 'SECRETARIA', firstName: 'Olga', lastName: 'Otra' }
    const direccion = { ...row, id: 'dir', email: 'dir@test.com', username: 'dir', role: 'DIRECCION', firstName: 'Dora', lastName: 'Dir' }
    const docente = { ...row, id: 'doc', email: 'doc@test.com', username: 'doc', firstName: 'Tomás', lastName: 'Doc' }
    const withPermissions = (id: string, role: string, extra: string[] = []) => ({
      me: {
        id,
        role,
        permissions: ['users.read', 'users.update', 'users.security', ...extra].map((permission) => ({ id: permission, scope: 'all' as const })),
      },
      loading: false,
      error: false,
      refresh: vi.fn(),
    })

    beforeEach(() => {
      mockedApi.mockImplementation(async (url: string) =>
        url.startsWith('/admin/users') ? ({ total: 4, page: 1, pageSize: 20, data: [secretaria, otraSecretaria, direccion, docente] } as never) : (orgRoles as never),
      )
    })

    it('Secretaría no se da de baja a sí misma, ni a otra Secretaría ni a Dirección; a un docente sí', async () => {
      vi.mocked(useOptionalAuth).mockReturnValue(withPermissions('sec', 'SECRETARIA') as never)
      render(<AdminUsersPage />)
      await screen.findAllByText('Sara Sec')

      for (const name of ['Sara Sec', 'Olga Otra', 'Dora Dir']) {
        const actions = openActions(name)
        expect(actions.queryByRole('button', { name: 'Dar de baja' }), name).toBeNull()
        expect(actions.queryByRole('button', { name: 'Volver a pendiente' }), name).toBeNull()
        // Lo demás sigue: restablecer la contraseña no saca a nadie.
        expect(actions.getByRole('button', { name: 'Restablecer contraseña' })).toBeInTheDocument()
        fireEvent.keyDown(document, { key: 'Escape' })
      }
      const teacher = openActions('Tomás Doc')
      expect(teacher.getByRole('button', { name: 'Dar de baja' })).toBeInTheDocument()
      expect(teacher.getByRole('button', { name: 'Volver a pendiente' })).toBeInTheDocument()
    })

    it('en la ficha de Dirección, Secretaría no cambia perfil, aprobación ni estado, y se le dice por qué', async () => {
      vi.mocked(useOptionalAuth).mockReturnValue(withPermissions('sec', 'SECRETARIA') as never)
      render(<AdminUsersPage />)
      await screen.findAllByText('Dora Dir')
      const dirRow = within(screen.getByRole('table')).getAllByRole('row').find((r) => r.textContent?.includes('Dora Dir'))!
      fireEvent.click(within(dirRow).getByRole('button', { name: 'Editar usuario' }))

      expect(await screen.findByRole('heading', { name: 'Editar usuario' })).toBeInTheDocument()
      expect(document.getElementById('edit-user-rol')).toBeDisabled()
      expect(document.getElementById('edit-user-aprobacion')).toBeDisabled()
      expect(document.getElementById('edit-user-estado-cuenta')).toBeDisabled()
      expect(screen.getByText(/las da de baja, las pasa a pendiente o les cambia el perfil sólo Administración/)).toBeInTheDocument()
      // El nombre sí se edita.
      expect(document.getElementById('edit-user-nombre')).not.toBeDisabled()
    })

    it('Administración sí da de baja a una Secretaría, pero no se da de baja a sí misma', async () => {
      vi.mocked(useOptionalAuth).mockReturnValue(withPermissions('sec2', 'ADMIN', ['profiles.manage']) as never)
      render(<AdminUsersPage />)
      await screen.findAllByText('Sara Sec')

      expect(openActions('Sara Sec').getByRole('button', { name: 'Dar de baja' })).toBeInTheDocument()
      fireEvent.keyDown(document, { key: 'Escape' })
      // Simulando que la cuenta en sesión es una de la lista: la propia nunca ofrece la baja.
      expect(openActions('Olga Otra').queryByRole('button', { name: 'Dar de baja' })).toBeNull()
    })
  })
})

it('un perfil que solo consulta usuarios no ve acciones de gestión o seguridad', async () => {
  vi.mocked(useOptionalAuth).mockReturnValue({ me: { role: 'CONSULTA', permissions: [{ id: 'users.read', scope: 'all' }] }, loading: false, error: false, refresh: vi.fn() })
  mockedApi.mockImplementation(async (url) => url.startsWith('/admin/users') ? { total: 2, data: [row, { ...row, id: 'pending', isApproved: false }] } as never : orgRoles as never)
  render(<AdminUsersPage />)
  await screen.findAllByText('Ana L')
  expect(screen.queryByRole('button', { name: /Nuevo usuario|Editar usuario|Revisar solicitud|Rechazar solicitud|Aprobar|Más acciones|Vincular huella/ })).not.toBeInTheDocument()
})
