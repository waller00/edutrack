import { Router } from 'express'
import { z } from 'zod'
import { authGuard, requirePermission, userPermissionScope } from '../middlewares/auth.js'
import { prisma } from '../db/prisma.js'
import { reconcileAttendancesForMedicalLeave } from '../services/medicalLeaveReconciliation.js'
import { recordAuditEvent } from '../services/audit-log.js'
import { AuditAction, type Prisma } from '@prisma/client'
import { activeOnDays, queryDayYmd, schoolYearDays } from '../services/medical-leave-dates.js'
import { notifyUsers } from '../services/notifications/notify.js'
import { attachRoleCode, selectOrgRoleCode } from '../identity/user-role-prisma.js'
import { assignLeaveCoverage, coverageSummaries, loadLeaveCoverage, releaseLeaveCoverage } from '../services/leave-coverage.js'
import { storedDayYmd } from '../services/medical-leave-dates.js'

function licenseUpdatePreview(reason: string): string {
  return reason.length > 120 ? `${reason.slice(0, 120)}…` : reason
}

const r = Router()
const MEDICAL_LEAVE_ADMIN_REASON = 'Licencia médica presentada'

function myLicensesPathForRole(role: string | undefined): string {
  if (role === 'ADMIN') return '/admin/licenses'
  if (role) return '/me/licenses'
  return '/'
}

function medicalLeaveWithRoleCode<L extends { user: Parameters<typeof attachRoleCode>[0] }>(l: L) {
  return { ...l, user: attachRoleCode(l.user) }
}

/** Página y tamaño válidos: antes un `pageSize` sin tope (o no numérico) llegaba tal cual a Prisma. */
function pageParams(query: Record<string, unknown>): { page: number; pageSize: number } {
  const page = Math.max(1, Math.trunc(Number(query.page)) || 1)
  const pageSize = Math.min(100, Math.max(1, Math.trunc(Number(query.pageSize)) || 20))
  return { page, pageSize }
}

// Esquemas de validación
const medicalLeaveSchema = z.object({
  userId: z.string().uuid(),
  type: z.enum(['MEDICAL_LEAVE', 'WORK_LEAVE', 'OTHER']),
  startDate: z.string().datetime(),
  endDate: z.string().datetime(),
  reason: z.string().max(500).nullish(),
  notes: z.string().max(5000).nullish(),
})

const medicalLeaveUpdateSchema = z.object({
  type: z.enum(['MEDICAL_LEAVE', 'WORK_LEAVE', 'OTHER']).optional(),
  startDate: z.string().datetime().optional(),
  endDate: z.string().datetime().optional(),
  reason: z.string().max(500).nullish(),
  notes: z.string().max(5000).nullish(),
})

// Obtener todas las licencias médicas (solo admin)
r.get('/all', authGuard, requirePermission('licenses.read', 'all'), async (req, res) => {
  try {
    const { userId, type, status, startDate, endDate, schoolYearId } = req.query
    const { page, pageSize } = pageParams(req.query)

    // "Desde" y "Hasta" son el período consultado: entra toda licencia vigente algún día de ese
    // rango. Antes eran "empieza después de" y "termina antes de", y una licencia que cruzaba el
    // borde quedaba afuera.
    const and: Prisma.MedicalLeaveWhereInput[] = activeOnDays(queryDayYmd(startDate), queryDayYmd(endDate))

    // La licencia no tiene ciclo propio: entra si está vigente algún día del ciclo.
    if (typeof schoolYearId === 'string' && schoolYearId) {
      const sy = await prisma.schoolYear.findUnique({
        where: { id: schoolYearId },
        select: { code: true, startsOn: true, endsOn: true },
      })
      if (!sy) return res.status(404).json({ message: 'Ciclo lectivo no encontrado' })
      const days = schoolYearDays(sy)
      and.push(...activeOnDays(days.from, days.to))
    }

    const where: Prisma.MedicalLeaveWhereInput = {
      ...(typeof userId === 'string' && userId ? { userId } : {}),
      ...(typeof type === 'string' && type ? { type: type as never } : {}),
      ...(typeof status === 'string' && status ? { status: status as never } : {}),
      ...(and.length > 0 ? { AND: and } : {}),
    }

    // Los totales son de todo el filtro, no de la página: antes se contaban sobre las 20 visibles.
    const countWith = (extra: Prisma.MedicalLeaveWhereInput) => prisma.medicalLeave.count({ where: { AND: [where, extra] } })
    const [licenses, total, active, inactive, medical] = await Promise.all([
      prisma.medicalLeave.findMany({
        where,
        include: {
          user: {
            select: {
              id: true,
              name: true,
              email: true,
              ...selectOrgRoleCode,
            }
          }
        },
        // Por fecha de la licencia, no de carga: es lo que se busca al revisar un período.
        orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.medicalLeave.count({ where }),
      countWith({ status: 'ACTIVE' }),
      countWith({ status: 'INACTIVE' }),
      countWith({ type: 'MEDICAL_LEAVE' }),
    ])

    const coverage = await coverageSummaries(licenses.map((li) => li.id))
    res.json({
      data: licenses.map((li) => ({ ...medicalLeaveWithRoleCode(li), coverage: coverage.get(li.id) ?? { classes: 0, substitutes: [] } })),
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.ceil(total / pageSize)
      },
      summary: { total, active, inactive, medical },
    })
  } catch (error) {
    console.error('Error obteniendo licencias médicas:', error)
    res.status(500).json({ message: 'Error interno del servidor' })
  }
})

// Obtener licencias médicas del usuario actual
r.get('/my-leaves', authGuard, requirePermission('licenses.read'), async (req, res) => {
  try {
    const userId = req.user?.id
    if (!userId) return res.status(401).json({ message: 'No autorizado' })
    const { page, pageSize } = pageParams(req.query)

    const [licenses, total] = await Promise.all([
      prisma.medicalLeave.findMany({
        where: { userId },
        orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.medicalLeave.count({ where: { userId } })
    ])

    res.json({
      data: licenses,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.ceil(total / pageSize)
      }
    })
  } catch (error) {
    console.error('Error obteniendo licencias del usuario:', error)
    res.status(500).json({ message: 'Error interno del servidor' })
  }
})

// Crear nueva licencia médica (solo admin)
r.post('/', authGuard, requirePermission('licenses.create', 'all'), async (req, res) => {
  try {
    const parsed = medicalLeaveSchema.safeParse(req.body)
    
    if (!parsed.success) {
      return res.status(400).json({ 
        message: 'Datos inválidos',
        errors: parsed.error.errors
      })
    }

    const { userId, type, startDate, endDate, reason, notes } = parsed.data

    // Verificar que el usuario existe
    const user = await prisma.user.findUnique({
      where: { id: userId }
    })

    if (!user) {
      return res.status(404).json({ message: 'Usuario no encontrado' })
    }

    // Verificar que la fecha de inicio no sea posterior a la fecha de fin
    if (new Date(startDate) > new Date(endDate)) {
      return res.status(400).json({ message: 'La fecha de inicio no puede ser posterior a la fecha de fin' })
    }

    const normalizedReason = type === 'MEDICAL_LEAVE' ? MEDICAL_LEAVE_ADMIN_REASON : reason?.trim()
    if (!normalizedReason) {
      return res.status(400).json({ message: 'El motivo es obligatorio para este tipo de licencia' })
    }

    const license = await prisma.medicalLeave.create({
      data: {
        userId,
        type,
        startDate: new Date(startDate),
        endDate: new Date(endDate),
        reason: normalizedReason,
        notes: type === 'MEDICAL_LEAVE' ? null : notes,
        status: 'ACTIVE' as any,
        approvedBy: req.user?.id,
        approvedAt: new Date()
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            ...selectOrgRoleCode,
          }
        }
      }
    })

    const reconciliation = await reconcileAttendancesForMedicalLeave(license.id)

    const preview = licenseUpdatePreview(license.reason)
    void notifyUsers([userId], {
      type: 'LICENSE_CREATED',
      title: 'Licencia registrada',
      body: `La institución registró una licencia: ${preview}`,
      actionUrl: myLicensesPathForRole(license.user?.orgRole?.code),
    })

    recordAuditEvent({
      action: AuditAction.MEDICAL_LEAVE_CREATED,
      actorUserId: req.user?.id ?? null,
      req,
      entityType: 'MedicalLeave',
      entityId: license.id,
      metadata: { affectedUserId: userId, type: license.type },
    })

    res.status(201).json({ ...medicalLeaveWithRoleCode(license), reconciliation })
  } catch (error) {
    console.error('Error creando licencia médica:', error)
    res.status(500).json({ message: 'Error interno del servidor' })
  }
})

// Actualizar licencia médica (solo admin)
r.put('/:id', authGuard, requirePermission('licenses.update', 'all'), async (req, res) => {
  try {
    const { id } = req.params
    const parsed = medicalLeaveUpdateSchema.safeParse(req.body)
    
    if (!parsed.success) {
      return res.status(400).json({ 
        message: 'Datos inválidos',
        errors: parsed.error.errors
      })
    }

    const { type, startDate, endDate, reason, notes } = parsed.data

    const license = await prisma.medicalLeave.findUnique({
      where: { id }
    })

    if (!license) {
      return res.status(404).json({ message: 'Licencia médica no encontrada' })
    }

    const nextStartDate = startDate ? new Date(startDate) : license.startDate
    const nextEndDate = endDate ? new Date(endDate) : license.endDate
    const nextType = type || license.type

    if (nextStartDate > nextEndDate) {
      return res.status(400).json({ message: 'La fecha de inicio no puede ser posterior a la fecha de fin' })
    }

    const normalizedReason =
      nextType === 'MEDICAL_LEAVE'
        ? MEDICAL_LEAVE_ADMIN_REASON
        : (reason === undefined ? license.reason : reason?.trim())
    if (!normalizedReason) {
      return res.status(400).json({ message: 'El motivo es obligatorio para este tipo de licencia' })
    }

    const updatedLicense = await prisma.medicalLeave.update({
      where: { id },
      data: {
        ...(type && { type: nextType }),
        ...(startDate && { startDate: nextStartDate }),
        ...(endDate && { endDate: nextEndDate }),
        reason: normalizedReason,
        notes: nextType === 'MEDICAL_LEAVE' ? null : notes,
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            ...selectOrgRoleCode,
          }
        }
      }
    })

    const reconciliation = await reconcileAttendancesForMedicalLeave(id)
    // Las suplencias futuras que quedaron fuera de los días nuevos se borran.
    const releasedSubstitutions = await releaseLeaveCoverage(id, {
      from: storedDayYmd(updatedLicense.startDate),
      to: storedDayYmd(updatedLicense.endDate),
    })

    const ownerId = updatedLicense.userId
    const preview = licenseUpdatePreview(updatedLicense.reason)
    void notifyUsers([ownerId], {
      type: 'LICENSE_UPDATED',
      title: 'Licencia actualizada',
      body: `La institución actualizó una licencia: ${preview}`,
      actionUrl: myLicensesPathForRole(updatedLicense.user?.orgRole?.code),
    })

    recordAuditEvent({
      action: AuditAction.MEDICAL_LEAVE_UPDATED,
      actorUserId: req.user?.id ?? null,
      req,
      entityType: 'MedicalLeave',
      entityId: id,
      metadata: { affectedUserId: ownerId },
    })

    res.json({ ...medicalLeaveWithRoleCode(updatedLicense), reconciliation, releasedSubstitutions })
  } catch (error) {
    console.error('Error actualizando licencia médica:', error)
    res.status(500).json({ message: 'Error interno del servidor' })
  }
})

// Desactivar licencia médica (solo admin)
r.delete('/:id', authGuard, requirePermission('licenses.delete', 'all'), async (req, res) => {
  try {
    const { id } = req.params

    const license = await prisma.medicalLeave.findUnique({
      where: { id }
    })

    if (!license) {
      return res.status(404).json({ message: 'Licencia médica no encontrada' })
    }

    await prisma.medicalLeave.update({
      where: { id },
      data: {
        status: 'INACTIVE' as any,
        deactivatedBy: req.user?.id,
        deactivatedAt: new Date()
      } as any
    })

    // Las faltas que justificó vuelven a como estaban; antes quedaban justificadas igual.
    const reconciliation = await reconcileAttendancesForMedicalLeave(id)
    // Sus suplencias que todavía no pasaron ya no tienen motivo; las que pasaron quedan.
    const releasedSubstitutions = await releaseLeaveCoverage(id)

    recordAuditEvent({
      action: AuditAction.MEDICAL_LEAVE_DEACTIVATED,
      actorUserId: req.user?.id ?? null,
      req,
      entityType: 'MedicalLeave',
      entityId: id,
      metadata: { affectedUserId: license.userId, reverted: reconciliation.reverted, removed: reconciliation.removed, releasedSubstitutions },
    })

    res.json({ message: 'Licencia médica desactivada correctamente', reconciliation, releasedSubstitutions })
  } catch (error) {
    console.error('Error desactivando licencia médica:', error)
    res.status(500).json({ message: 'Error interno del servidor' })
  }
})

/** Errores de negocio de la cobertura con su texto; uno inesperado, genérico. */
function coverageError(res: any, error: any, label: string) {
  if (error?.statusCode) return res.status(error.statusCode).json({ message: error.message, code: error.code })
  console.error(label, error)
  return res.status(500).json({ message: 'Error interno del servidor' })
}

/** Las clases del docente en los días de la licencia y quién cubre cada una. */
r.get('/:id/coverage', authGuard, requirePermission('licenses.read', 'all'), async (req, res) => {
  try {
    res.json(await loadLeaveCoverage(req.params.id))
  } catch (error) {
    coverageError(res, error, 'Error consultando la cobertura de la licencia:')
  }
})

const coverageSchema = z.object({
  assignments: z
    .array(
      z.object({
        eventId: z.string().uuid(),
        substituteUserId: z.string().uuid(),
        dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(400).optional(),
      }),
    )
    .min(1)
    .max(100),
})

/** Asigna suplentes a las clases de la licencia (cada clase, una suplencia común). */
r.post(
  '/:id/coverage',
  authGuard,
  requirePermission('licenses.update', 'all'),
  requirePermission('events.update', 'all'),
  async (req, res) => {
    const parsed = coverageSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ message: 'Datos inválidos', errors: parsed.error.errors })
    try {
      const assignments = parsed.data.assignments.map((a) => ({ eventId: a.eventId, substituteUserId: a.substituteUserId, dates: a.dates }))
      const result = await assignLeaveCoverage(req.params.id, assignments, { actorUserId: req.user?.id ?? null, req })
      res.status(201).json(result)
    } catch (error) {
      coverageError(res, error, 'Error asignando la cobertura de la licencia:')
    }
  },
)

// Obtener licencia médica por ID
r.get('/:id', authGuard, requirePermission('licenses.read'), async (req, res) => {
  try {
    const { id } = req.params

    const license = await prisma.medicalLeave.findUnique({
      where: { id },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            ...selectOrgRoleCode,
          }
        }
      }
    })

    if (!license) {
      return res.status(404).json({ message: 'Licencia médica no encontrada' })
    }

    const licenseReadScope = req.user?.id ? await userPermissionScope(req.user.id, 'licenses.read', req.user.role) : null
    if (!req.user || (licenseReadScope !== 'all' && license.userId !== req.user.id)) {
      return res.status(403).json({ message: 'No tienes permisos para ver esta licencia' })
    }

    res.json(medicalLeaveWithRoleCode(license))
  } catch (error) {
    console.error('Error obteniendo licencia médica:', error)
    res.status(500).json({ message: 'Error interno del servidor' })
  }
})

export default r
