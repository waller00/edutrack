import { Router } from "express";
import { z } from "zod";
import { authGuard, requirePermission } from "../middlewares/auth.js";
import {
  createSubstitution,
  deleteSubstitution,
  listSubstitutions,
} from "../services/substitutions.js";
import { createGradeBookSubstitution } from "../services/gradebook-substitution.js";
import { assignPeriodCoverage, loadPeriodCoverage } from "../services/leave-coverage.js";

const r = Router();

const createSubstitutionSchema = z.object({
  eventId: z.string().uuid(),
  substituteUserId: z.string().uuid(),
  reason: z.string().min(1),
  notes: z.string().optional(),
  occurrenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const listSubstitutionSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  eventId: z.string().uuid().optional(),
  originalTeacherUserId: z.string().uuid().optional(),
  substituteUserId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

/**
 * Los errores de negocio (con `statusCode`) se explican con su texto; uno inesperado no muestra el
 * suyo, que puede ser el de la base de datos.
 */
function substitutionError(res: any, error: any) {
  if (error?.statusCode) return res.status(error.statusCode).json({ message: error.message, code: error.code });
  return res.status(500).json({ message: "Error interno del servidor" });
}

r.get("/", authGuard, requirePermission("events.read", "all"), async (req, res) => {
  try {
    const parsed = listSubstitutionSchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ message: "Parámetros inválidos", errors: parsed.error.errors });
    }
    const body = await listSubstitutions(parsed.data);
    return res.json(body);
  } catch (error: any) {
    return substitutionError(res, error);
  }
});

r.post("/", authGuard, requirePermission("events.update", "all"), async (req, res) => {
  try {
    const parsed = createSubstitutionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Datos inválidos", errors: parsed.error.errors });
    }

    const substitution = await createSubstitution({
      eventId: parsed.data.eventId,
      substituteUserId: parsed.data.substituteUserId,
      reason: parsed.data.reason,
      notes: parsed.data.notes,
      occurrenceDate: parsed.data.occurrenceDate,
      actorUserId: req.user?.id ?? req.user?.sub ?? null,
      req,
    });

    return res.status(201).json({ substitution, message: "Suplencia registrada correctamente" });
  } catch (error: any) {
    console.error("Error registrando suplencia:", error);
    return substitutionError(res, error);
  }
});

const periodSchema = z.object({
  gradeBookId: z.string().uuid(),
  substituteUserId: z.string().uuid(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().min(1).max(200).default("Suplencia"),
});

/** Suplencia de una libreta por un período: cubre todas las clases del titular entre dos fechas. */
r.post("/period", authGuard, requirePermission("events.update", "all"), async (req, res) => {
  try {
    const parsed = periodSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Datos inválidos", errors: parsed.error.errors });
    }
    const { gradeBookId, substituteUserId, from, to, reason } = parsed.data;
    const result = await createGradeBookSubstitution({
      gradeBookId,
      substituteUserId,
      from,
      to,
      reason,
      actorUserId: req.user?.id ?? req.user?.sub ?? null,
      req,
    });
    return res.status(201).json(result);
  } catch (error: any) {
    if (!error?.statusCode) console.error("Error registrando suplencia por período:", error);
    return substitutionError(res, error);
  }
});

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** Qué se cubre: un docente, un curso y materia, o una sola clase. */
const periodFields = z.object({
  userId: z.string().uuid().optional(),
  courseId: z.string().uuid().optional(),
  subjectId: z.string().uuid().optional(),
  eventId: z.string().uuid().optional(),
  schoolYearId: z.string().uuid().optional(),
  from: ymd,
  to: ymd,
  reason: z.string().trim().max(200).optional(),
});
const hasTarget = (v: { userId?: string; courseId?: string; subjectId?: string; eventId?: string }) =>
  Boolean(v.userId || v.eventId || (v.courseId && v.subjectId));
const TARGET_MESSAGE = { message: "Elegí un docente, un curso y materia o una clase" };
const periodQuery = periodFields.refine(hasTarget, TARGET_MESSAGE);
const periodCoverageSchema = periodFields.extend({
  assignments: z
    .array(z.object({ eventId: z.string().uuid(), substituteUserId: z.string().uuid(), dates: z.array(ymd).max(400).optional() }))
    .min(1)
    .max(100),
}).refine(hasTarget, TARGET_MESSAGE);

/** Suplencia por período sin licencia: las clases del docente entre dos días y quién cubre cada una. */
r.get("/coverage", authGuard, requirePermission("events.read", "all"), async (req, res) => {
  const parsed = periodQuery.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ message: "Datos inválidos", errors: parsed.error.errors });
  try {
    const { userId, courseId, subjectId, eventId, schoolYearId, from, to, reason } = parsed.data;
    return res.json(await loadPeriodCoverage({ userId, courseId, subjectId, eventId, schoolYearId, from, to, reason }));
  } catch (error: any) {
    if (!error?.statusCode) console.error("Error consultando la suplencia por período:", error);
    return substitutionError(res, error);
  }
});

/** Asigna suplentes a las clases del período (cada clase, una suplencia común). */
r.post("/coverage", authGuard, requirePermission("events.update", "all"), async (req, res) => {
  const parsed = periodCoverageSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "Datos inválidos", errors: parsed.error.errors });
  try {
    const { userId, courseId, subjectId, eventId, schoolYearId, from, to, reason, assignments } = parsed.data;
    const result = await assignPeriodCoverage(
      { userId, courseId, subjectId, eventId, schoolYearId, from, to, reason },
      assignments.map((a) => ({ eventId: a.eventId, substituteUserId: a.substituteUserId, dates: a.dates })),
      { actorUserId: req.user?.id ?? req.user?.sub ?? null, req },
    );
    return res.status(201).json(result);
  } catch (error: any) {
    if (!error?.statusCode) console.error("Error asignando la suplencia por período:", error);
    return substitutionError(res, error);
  }
});

r.delete("/:id", authGuard, requirePermission("events.update", "all"), async (req, res) => {
  try {
    const result = await deleteSubstitution({
      id: req.params.id,
      actorUserId: req.user?.id ?? req.user?.sub ?? null,
      req,
    });
    return res.json({ ...result, message: "Suplencia eliminada" });
  } catch (error: any) {
    return substitutionError(res, error);
  }
});

export default r;
