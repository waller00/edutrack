'use client'

import { useState } from 'react'
import { History, Loader2 } from 'lucide-react'
import { api } from '@/lib/api/client'
import { historyStamp, TEXT_FIELD_LABELS } from '@/lib/gradebook/history'

type TextRevision = {
  id: string
  field: string
  previousText: string | null
  newText: string | null
  origin: string
  changedByName: string | null
  changedAt: string
}

function shown(text: string | null): string {
  return text?.trim() ? text : '(vacío)'
}

/**
 * Versiones de la planificación o del informe del grupo de un período (§6.2): quién cambió qué y
 * cuándo, con el texto anterior y el nuevo. Con la fecha de un visado se ve qué texto había
 * entonces. Se carga al abrirlo; montarlo con otra `key` después de guardar lo vuelve a pedir.
 */
export default function TextHistory({
  gradeBookId,
  section,
  periodId,
}: {
  gradeBookId: string
  section: 'planning' | 'group-report'
  periodId?: string
}) {
  const [rows, setRows] = useState<TextRevision[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function load() {
    if (rows || loading) return
    setLoading(true)
    try {
      const query = new URLSearchParams({ section })
      if (periodId) query.set('periodId', periodId)
      const res = await api<{ data: TextRevision[] }>(`/gradebook/${gradeBookId}/text-history?${query.toString()}`)
      setRows(res.data)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar el historial')
    } finally {
      setLoading(false)
    }
  }

  return (
    <details
      className="rounded border border-slate-200 bg-white px-3 py-2 text-sm"
      onToggle={(e) => {
        if ((e.target as HTMLDetailsElement).open) void load()
      }}
    >
      <summary className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700">
        <History className="h-4 w-4" aria-hidden />
        Historial de cambios
      </summary>
      <div className="mt-2 space-y-2">
        {loading && (
          <p className="flex items-center gap-2 text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            Cargando…
          </p>
        )}
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
        {rows?.length === 0 && <p className="text-slate-500">Sin cambios registrados.</p>}
        {rows && rows.length > 0 && (
          <ul className="space-y-2">
            {rows.map((row) => (
              <li key={row.id}>
                <span className="font-medium text-slate-800">{TEXT_FIELD_LABELS[row.field] ?? row.field}</span>
                <span className="block text-xs text-slate-500">{historyStamp(row.changedAt, row.changedByName, row.origin)}</span>
                <details className="mt-1">
                  <summary className="cursor-pointer text-xs text-emerald-800">Ver el texto anterior y el nuevo</summary>
                  <div className="mt-1 grid gap-2 sm:grid-cols-2">
                    <div>
                      <span className="block text-xs font-medium text-slate-500">Antes</span>
                      <p className="whitespace-pre-wrap rounded bg-slate-50 p-2 text-slate-700">{shown(row.previousText)}</p>
                    </div>
                    <div>
                      <span className="block text-xs font-medium text-slate-500">Después</span>
                      <p className="whitespace-pre-wrap rounded bg-emerald-50 p-2 text-slate-800">{shown(row.newText)}</p>
                    </div>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  )
}
