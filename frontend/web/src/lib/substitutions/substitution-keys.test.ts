import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api/client'
import { loadSubstitutionKeys, substitutionKey } from './substitution-keys'

vi.mock('@/lib/api/client', () => ({ api: vi.fn() }))
const mockedApi = vi.mocked(api)

const row = (i: number) => ({ eventId: `ev${i}`, date: '2026-11-17T03:00:00.000Z' })

describe('loadSubstitutionKeys', () => {
  beforeEach(() => mockedApi.mockReset())

  it('arma las claves de cada clase y día', async () => {
    mockedApi.mockResolvedValue({ total: 1, page: 1, pageSize: 100, data: [row(1)] } as never)
    expect(await loadSubstitutionKeys('2026-11-01', '2026-11-30')).toEqual(new Set([substitutionKey('ev1', '2026-11-17')]))
    expect(mockedApi).toHaveBeenCalledWith('/substitutions?from=2026-11-01&to=2026-11-30&page=1&pageSize=100')
  })

  it('recorre todas las páginas', async () => {
    mockedApi
      .mockResolvedValueOnce({ total: 150, page: 1, pageSize: 100, data: Array.from({ length: 100 }, (_, i) => row(i)) } as never)
      .mockResolvedValueOnce({ total: 150, page: 2, pageSize: 100, data: Array.from({ length: 50 }, (_, i) => row(100 + i)) } as never)
    const keys = await loadSubstitutionKeys('2026-11-01', '2026-11-30')
    expect(keys.size).toBe(150)
    expect(mockedApi).toHaveBeenCalledTimes(2)
  })
})
