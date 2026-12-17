import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useMeetingStudent } from './useMeetingStudent'
import { api } from '@/lib/api/client'

vi.mock('@/lib/api/client', () => ({ api: vi.fn() }))
const mockedApi = vi.mocked(api)

const QUERY = { courseOfferingId: 'off-1', courseOrientationId: 'co-1', periodId: 'p-1' }

function open(studentId: string | null) {
  return renderHook(({ id }: { id: string | null }) => useMeetingStudent(QUERY, id), { initialProps: { id: studentId } })
}

describe('useMeetingStudent', () => {
  beforeEach(() => {
    mockedApi.mockReset()
    let version = 0
    mockedApi.mockImplementation(async (path: string) => ({ path, version: ++version }) as any)
  })

  it('ida y vuelta entre alumnos, con el panel abierto, no vuelve a pedir', async () => {
    const { result, rerender } = open('st-1')
    await waitFor(() => expect(result.current.detail.status).toBe('ready'))
    rerender({ id: 'st-2' })
    await waitFor(() => expect(mockedApi).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.detail.status).toBe('ready'))

    rerender({ id: 'st-1' })
    await waitFor(() => expect(result.current.detail).toMatchObject({ status: 'ready', data: { version: 1 } }))
    expect(mockedApi).toHaveBeenCalledTimes(2)
  })

  it('cerrado y vuelto a abrir trae lo de ahora, no lo que había', async () => {
    const { result, rerender } = open('st-1')
    await waitFor(() => expect(result.current.detail).toMatchObject({ data: { version: 1 } }))

    rerender({ id: null })
    expect(result.current.detail.status).toBe('idle')
    rerender({ id: 'st-1' })
    await waitFor(() => expect(result.current.detail).toMatchObject({ status: 'ready', data: { version: 2 } }))
  })

  it('después de una corrección lo vuelve a pedir sin «cargando»', async () => {
    const { result } = open('st-1')
    await waitFor(() => expect(result.current.detail.status).toBe('ready'))

    act(() => result.current.refresh())
    expect(result.current.detail.status).toBe('ready')
    await waitFor(() => expect(result.current.detail).toMatchObject({ data: { version: 2 } }))
  })
})
