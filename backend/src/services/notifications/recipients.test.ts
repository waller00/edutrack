import { describe, expect, it, vi } from 'vitest'
import { usersWithPermission } from './recipients.js'

function db(rows: Array<{ id: string }>) {
  return { user: { findMany: vi.fn().mockResolvedValue(rows) } }
}

describe('usersWithPermission', () => {
  it('busca por permiso y alcance, con la misma regla que la autorización', async () => {
    const fake = db([{ id: 'sec-1' }, { id: 'adm-1' }])

    expect(await usersWithPermission('attendance.update', 'all', fake as never)).toEqual(['sec-1', 'adm-1'])
    expect(fake.user.findMany.mock.calls[0][0].where).toEqual({
      isActive: true,
      isApproved: true,
      orgRole: {
        active: true,
        grants: { some: { enabled: true, permission: { code: 'attendance.update' }, scope: 'ALL' } },
      },
    })
  })

  it('con alcance «any» cuenta también a quien lo tiene sólo para lo suyo', async () => {
    const fake = db([])
    await usersWithPermission('attendance.read', 'any', fake as never)
    expect(fake.user.findMany.mock.calls[0][0].where.orgRole.grants.some).toEqual({
      enabled: true,
      permission: { code: 'attendance.read' },
    })
  })
})
