import { api } from '@/lib/api/client'
import type { SubstitutionListResponse } from './types'

/** Clave de una clase en un día: `eventId|YYYY-MM-DD`. */
export const substitutionKey = (eventId: string, ymd: string) => `${eventId}|${ymd}`

/**
 * Las clases con suplente entre dos días, como claves. Recorre todas las páginas: un mes con una
 * licencia larga pasa de las 100 por página que da la API.
 */
export async function loadSubstitutionKeys(from: string, to: string, maxPages = 20): Promise<Set<string>> {
  const keys = new Set<string>()
  for (let page = 1; page <= maxPages; page += 1) {
    const q = new URLSearchParams({ from, to, page: String(page), pageSize: '100' })
    const res = await api<SubstitutionListResponse>(`/substitutions?${q}`)
    // `date` es la medianoche del día en Uruguay: su parte de fecha UTC es ese día.
    for (const row of res.data) keys.add(substitutionKey(row.eventId, String(row.date).slice(0, 10)))
    if (res.data.length < 100 || page * 100 >= res.total) break
  }
  return keys
}
