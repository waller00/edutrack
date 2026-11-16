'use client'

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen } from 'lucide-react'
import DateRangePicker from '@/components/forms/DateRangePicker'
import { PendingButtonContent } from '@/components/common/PendingButtonContent'
import { substitutionPresets } from '@/lib/substitutions/leave-coverage'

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
  /** Cierre del ciclo (YYYY-MM-DD), para el atajo «Hasta fin del ciclo». */
  schoolYearEnd?: string | null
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
  schoolYearEnd,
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
      // El Escape que cierra el calendario no cierra además el cartel.
      if (e.key === 'Escape' && !e.defaultPrevented) onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  const rangeMissing = choice === 'substitute' && (!from || !to || to < from)
  const confirm = () => (choice === 'replace' ? onReplace() : onSubstitute({ from, to }))

  return createPortal(
    // Encima del formulario de la actividad, que está en el z-index máximo: se monta después, así que gana.
    <div className="responsive-modal" role="presentation" style={{ zIndex: 2147483647 }}>
      <div className="responsive-modal-panel max-w-md space-y-4" role="dialog" aria-modal="true" aria-labelledby="gradebook-owner-title">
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
          <div className="flex gap-3 rounded-lg border border-gray-200 p-3 has-[:checked]:border-indigo-400 has-[:checked]:bg-indigo-50">
            <input id="gradebook-owner-replace" type="radio" name="gradebook-owner" checked={choice === 'replace'} onChange={() => setChoice('replace')} />
            <label htmlFor="gradebook-owner-replace" className="flex-1 cursor-pointer text-sm">
              <span className="block font-medium text-gray-900">Reemplazar</span>
              <span className="text-gray-600">La libreta pasa a {newTeacherName}.</span>
            </label>
          </div>
          <div className="flex gap-3 rounded-lg border border-gray-200 p-3 has-[:checked]:border-indigo-400 has-[:checked]:bg-indigo-50">
            <input id="gradebook-owner-substitute" type="radio" name="gradebook-owner" checked={choice === 'substitute'} onChange={() => setChoice('substitute')} />
            <label htmlFor="gradebook-owner-substitute" className="flex-1 cursor-pointer text-sm">
              <span className="block font-medium text-gray-900">Suplencia</span>
              <span className="text-gray-600">
                No se crea esta clase: {newTeacherName} cubre las de {owner.teacherName} en esas fechas. Los dos usan la
                libreta hasta 7 días después.
              </span>
            </label>
          </div>
        </fieldset>

        {choice === 'substitute' && (
          <div className="space-y-1">
            <DateRangePicker
              label="Período de la suplencia"
              startDate={from}
              endDate={to}
              presets={substitutionPresets(from || defaultFrom, schoolYearEnd)}
              onChange={(range) => {
                setFrom(range.startDate)
                setTo(range.endDate)
              }}
            />
            {!to && <p className="text-xs text-amber-800">Elegí hasta cuándo cubre. Si se queda todo el año, es Reemplazar.</p>}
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
