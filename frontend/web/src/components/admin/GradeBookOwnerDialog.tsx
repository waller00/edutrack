'use client'

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen } from 'lucide-react'
import DateField from '@/components/forms/DateField'
import { PendingButtonContent } from '@/components/common/PendingButtonContent'

export type GradeBookOwner = {
  gradeBookId: string
  teacherName: string
  subjectName: string
  courseName: string
}

type Choice = 'replace' | 'substitute'

type Props = {
  owner: GradeBookOwner
  /** El docente de la clase nueva. */
  newTeacherName: string
  defaultFrom: string
  defaultTo: string
  pending?: boolean
  error?: string
  onReplace: () => void
  onSubstitute: (range: { from: string; to: string }) => void
  onCancel: () => void
}

/**
 * Al crear una clase cuya libreta ya es de otro docente: reemplazarlo (la libreta pasa entera al
 * nuevo) o cubrirlo como suplencia (el nuevo cubre sus clases entre dos fechas y los dos la usan).
 */
export default function GradeBookOwnerDialog({
  owner,
  newTeacherName,
  defaultFrom,
  defaultTo,
  pending = false,
  error,
  onReplace,
  onSubstitute,
  onCancel,
}: Props) {
  const [choice, setChoice] = useState<Choice>('replace')
  const [from, setFrom] = useState(defaultFrom)
  const [to, setTo] = useState(defaultTo)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    cancelRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  const rangeMissing = choice === 'substitute' && (!from || !to || to < from)
  const confirm = () => (choice === 'replace' ? onReplace() : onSubstitute({ from, to }))

  return createPortal(
    <div className="responsive-modal" role="dialog" aria-modal="true" aria-labelledby="gradebook-owner-title">
      <div className="responsive-modal-panel max-w-md space-y-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-amber-100">
            <BookOpen className="h-5 w-5 text-amber-700" aria-hidden />
          </div>
          <div className="min-w-0">
            <h2 id="gradebook-owner-title" className="text-lg font-semibold text-gray-900">
              Esta libreta ya tiene titular
            </h2>
            <p className="mt-1 text-sm text-gray-600">
              {owner.subjectName} · {owner.courseName} es de <strong>{owner.teacherName}</strong>.
            </p>
          </div>
        </div>

        <fieldset className="space-y-2">
          <legend className="sr-only">Qué hacer con la libreta</legend>
          <label className="flex cursor-pointer gap-3 rounded-lg border border-gray-200 p-3 has-[:checked]:border-indigo-400 has-[:checked]:bg-indigo-50">
            <input type="radio" name="gradebook-owner" checked={choice === 'replace'} onChange={() => setChoice('replace')} />
            <span className="text-sm">
              <span className="block font-medium text-gray-900">Reemplazar</span>
              <span className="text-gray-600">La libreta pasa a {newTeacherName}.</span>
            </span>
          </label>
          <label className="flex cursor-pointer gap-3 rounded-lg border border-gray-200 p-3 has-[:checked]:border-indigo-400 has-[:checked]:bg-indigo-50">
            <input type="radio" name="gradebook-owner" checked={choice === 'substitute'} onChange={() => setChoice('substitute')} />
            <span className="text-sm">
              <span className="block font-medium text-gray-900">Suplencia</span>
              <span className="text-gray-600">
                {newTeacherName} cubre sus clases. Los dos tienen la libreta hasta que termine (más 7 días).
              </span>
            </span>
          </label>
        </fieldset>

        {choice === 'substitute' && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="gradebook-owner-from" className="mb-1 block text-xs font-medium text-gray-700">Desde</label>
              <DateField id="gradebook-owner-from" value={from} onChange={setFrom} />
            </div>
            <div>
              <label htmlFor="gradebook-owner-to" className="mb-1 block text-xs font-medium text-gray-700">Hasta</label>
              <DateField id="gradebook-owner-to" value={to} onChange={setTo} min={from || undefined} />
            </div>
          </div>
        )}

        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <button ref={cancelRef} type="button" className="btn-secondary text-sm" onClick={onCancel}>
            Cancelar
          </button>
          <button type="button" className="btn-primary text-sm" disabled={pending || rangeMissing} onClick={confirm}>
            <PendingButtonContent pending={pending} pendingText="Guardando…" idle={choice === 'replace' ? 'Reemplazar' : 'Registrar suplencia'} />
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
