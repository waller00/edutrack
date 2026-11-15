import type { Request } from 'express'
import { prisma } from '../db/prisma.js'
import { uruguayWallToUtc, uruguayYmdEndOfDayToUtc, uruguayYmdOfInstant } from '../config/app-timezone.js'
import { recordAuditEventNow } from './audit-log.js'
import { deactivateUserBiometricMapping } from './biometric-link.js'

/**
 * Dar de baja a alguien: lo que ya pasó queda (asistencias, licencias, listas, notas, libretas) y
 * lo que tenía por delante se cancela. Sin esto, cada clase futura de quien se fue contaba como
 * ausencia, sus listas se acumulaban sin pasar y su libreta seguía a nombre de alguien que no
 * puede entrar.
 *
 * - Sus series de clases y jornadas terminan hoy (`recurrenceEnd`): las ocurrencias pasadas
 *   siguen ahí, con sus marcas y listas.
 * - Lo que empieza desde mañana (eventos sueltos o series nuevas) se cancela.
 * - Sus suplencias desde mañana, como suplente o como titular, se borran: eran previstas.
 * - Su vínculo con el reloj se desactiva, para que sus huellas no marquen.
 */

export type DeactivationImpact = {
  /** Series que terminan hoy. */
  seriesEnded: number
  /** Eventos que empezaban desde mañana y se cancelan. */
  eventsCancelled: number
  /** Suplencias desde mañana que se borran. */
  substitutions: number
  /** Tenía vínculo activo con el reloj. */
  biometric: boolean
}

function bounds(now: Date) {
  const today = uruguayYmdOfInstant(now)
  const tomorrow = uruguayYmdOfInstant(new Date(uruguayYmdEndOfDayToUtc(today).getTime() + 1))
  return { endOfToday: uruguayYmdEndOfDayToUtc(today), startOfTomorrow: uruguayWallToUtc(tomorrow, 0, 0) }
}

function scopes(userId: string, now: Date) {
  const { endOfToday, startOfTomorrow } = bounds(now)
  const live = { assignedUserId: userId, status: { not: 'CANCELLED' as const } }
  return {
    endOfToday,
    series: {
      ...live,
      isRecurring: true,
      startDate: { lt: startOfTomorrow },
      AND: [
        { OR: [{ recurrenceEnd: null }, { recurrenceEnd: { gt: endOfToday } }] },
        // Una versión vieja de la serie (cerrada por una edición) ya terminó: no se toca.
        { OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: endOfToday } }] },
      ],
    },
    future: { ...live, startDate: { gte: startOfTomorrow } },
    substitutions: {
      date: { gte: startOfTomorrow },
      OR: [{ substituteUserId: userId }, { originalTeacherUserId: userId }],
    },
  }
}

/** Lo que se cancelaría: la pantalla lo muestra antes de confirmar la baja. */
export async function deactivationImpact(userId: string, now = new Date()): Promise<DeactivationImpact> {
  const where = scopes(userId, now)
  const [seriesEnded, eventsCancelled, substitutions, mapping] = await Promise.all([
    prisma.event.count({ where: where.series }),
    prisma.event.count({ where: where.future }),
    prisma.substitution.count({ where: where.substitutions }),
    prisma.biometricUserMapping.count({ where: { userId, isActive: true } }),
  ])
  return { seriesEnded, eventsCancelled, substitutions, biometric: mapping > 0 }
}

/** Cancela lo que tenía por delante. Lo pasado no se toca. */
export async function cancelActiveWork(userId: string, opts: { actorUserId?: string | null; req?: Request; now?: Date } = {}): Promise<DeactivationImpact> {
  const where = scopes(userId, opts.now ?? new Date())
  const result = await prisma.$transaction(async (tx) => {
    const ended = await tx.event.updateMany({ where: where.series, data: { recurrenceEnd: where.endOfToday } })
    const cancelled = await tx.event.updateMany({ where: where.future, data: { status: 'CANCELLED' } })
    const subs = await tx.substitution.findMany({ where: where.substitutions, select: { id: true, eventId: true, date: true, originalTeacherUserId: true } })
    for (const sub of subs) {
      // La marca "suplido" del titular de una clase que todavía no pasó era una previsión.
      await tx.attendance.deleteMany({
        where: { userId: sub.originalTeacherUserId, eventId: sub.eventId, date: sub.date, type: 'CHECK_IN', status: 'SUBSTITUTED' },
      })
    }
    await tx.substitution.deleteMany({ where: { id: { in: subs.map((s) => s.id) } } })
    return { seriesEnded: ended.count, eventsCancelled: cancelled.count, substitutions: subs.length }
  })
  const biometric = (await deactivateUserBiometricMapping(userId, opts.req)).ok
  const impact = { ...result, biometric }
  await recordAuditEventNow({
    action: 'USER_UPDATED_BY_ADMIN',
    actorUserId: opts.actorUserId ?? null,
    req: opts.req,
    entityType: 'User',
    entityId: userId,
    metadata: { deactivation: impact },
  })
  return impact
}
