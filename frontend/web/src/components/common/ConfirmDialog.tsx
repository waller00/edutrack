'use client'

import { useEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle } from 'lucide-react'
import { PendingButtonContent } from './PendingButtonContent'

type Props = {
  title: string
  /** Respeta los saltos de línea: una lista de lo que se cancela se lee renglón por renglón. */
  message: string
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'danger' | 'default'
  pending?: boolean
  /** Lo que va debajo del mensaje: un campo para el motivo, por ejemplo. */
  children?: ReactNode
  onConfirm: () => void
  onCancel: () => void
}

/**
 * Confirmación de una acción. Reemplaza a `globalThis.confirm()` y `prompt()`, que no se pueden
 * estilar, no se pueden testear y bloquean el hilo del navegador.
 *
 * El fondo cierra al hacer clic afuera y Escape cancela, salvo mientras la acción está en curso:
 * cerrarlo entonces no la frena y deja a la persona sin saber cómo terminó.
 */
export default function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  tone = 'danger',
  pending = false,
  children,
  onConfirm,
  onCancel,
}: Props) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const messageId = useId()

  useEffect(() => {
    // El foco arranca en Cancelar: la opción segura no debe activarse con un Enter distraído.
    cancelRef.current?.focus()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pending) onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel, pending])

  return createPortal(
    <div
      role="presentation"
      className="responsive-modal"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !pending) onCancel()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        className="responsive-modal-panel max-w-md space-y-4"
      >
        <div className="flex items-start gap-3">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${
              tone === 'danger' ? 'bg-red-100' : 'bg-emerald-100'
            }`}
          >
            <AlertTriangle
              className={`h-5 w-5 ${tone === 'danger' ? 'text-red-600' : 'text-emerald-600'}`}
              aria-hidden
            />
          </div>
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg font-semibold text-gray-900">
              {title}
            </h2>
            <p id={messageId} className="mt-1 whitespace-pre-line text-sm text-gray-600">
              {message}
            </p>
          </div>
        </div>

        {children}

        <div className="flex justify-end gap-2">
          <button ref={cancelRef} type="button" className="btn-secondary text-sm" disabled={pending} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`${tone === 'danger' ? 'btn-danger' : 'btn-primary'} text-sm`}
            disabled={pending}
            onClick={onConfirm}
          >
            <PendingButtonContent pending={pending} pendingText="Procesando…" idle={confirmLabel} />
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
