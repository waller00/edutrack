import { Router, type Response } from "express";
import { z } from "zod";
import { authGuard, requirePermission } from "../middlewares/auth.js";
import { prisma } from "../db/prisma.js";
import {
  deleteNonWorkingDays,
  MAX_NON_WORKING_RANGE_DAYS,
  NonWorkingDaysError,
  nonWorkingWindow,
  type NonWorkingRangeInput,
  saveNonWorkingRange,
} from "../services/non-working-days.js";

const r = Router();

/** Un día que existe: "2026-02-31" no es el 3 de marzo. */
function isCalendarDay(ymd: string) {
  const date = new Date(`${ymd}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === ymd;
}

const dateOnlySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDay, "La fecha no existe");
const idsSchema = z.array(z.string().min(1).max(64)).min(1).max(MAX_NON_WORKING_RANGE_DAYS * 2);

const detailShape = {
  type: z.enum(["HOLIDAY", "NON_WORKING_DAY"]).default("NON_WORKING_DAY"),
  reason: z.string().trim().min(1).max(160),
  notes: z.string().max(1000).optional().nullable(),
  schoolYearId: z.string().uuid().optional().nullable(),
  /** Ya se avisó que hay días marcados con otro motivo y se aceptó reemplazarlos. */
  replace: z.boolean().optional(),
};

const rangeSchema = z.object({ from: dateOnlySchema, to: dateOnlySchema, ...detailShape });
const updateSchema = rangeSchema.extend({ ids: idsSchema });
const removeSchema = z.object({ ids: idsSchema });

function serializeNonWorkingDay<T extends { date: Date }>(row: T) {
  return {
    ...row,
    date: row.date.toISOString().slice(0, 10),
  };
}

function sendError(res: Response, label: string, error: unknown) {
  if (error instanceof NonWorkingDaysError) {
    return res.status(error.statusCode).json({ message: error.message, code: error.code });
  }
  // Dos personas marcaron el mismo día a la vez: la segunda no duplica.
  if ((error as { code?: string })?.code === "P2002") {
    return res.status(409).json({ message: "Alguien más marcó uno de esos días recién. Actualizá la pantalla y probá de nuevo." });
  }
  console.error(`[non-working-days ${label}]`, error);
  return res.status(500).json({ message: "Error interno del servidor" });
}

/** Un `date` suelto es un período de un día. */
function asRange(body: unknown) {
  const { date, ...rest } = (body ?? {}) as Record<string, unknown>;
  return date === undefined ? rest : { from: date, to: date, ...rest };
}

const invalid = (res: Response, error: z.ZodError) => res.status(400).json({ message: "Datos inválidos", errors: error.errors });

r.get("/", authGuard, requirePermission("licenses.read", "all"), async (req, res) => {
  const year = new Date().getUTCFullYear();
  const query = z
    .object({ from: dateOnlySchema.default(`${year}-01-01`), to: dateOnlySchema.default(`${year}-12-31`) })
    .safeParse({ from: req.query.from || undefined, to: req.query.to || undefined });
  if (!query.success) return invalid(res, query.error);

  try {
    const schoolYearId = typeof req.query.schoolYearId === "string" && req.query.schoolYearId ? req.query.schoolYearId : null;
    const rows = await prisma.nonWorkingDay.findMany({
      where: { date: nonWorkingWindow(query.data.from, query.data.to), ...(schoolYearId ? { schoolYearId } : {}) },
      select: { id: true, date: true, type: true, reason: true, notes: true, schoolYearId: true, createdAt: true, updatedAt: true },
      orderBy: { date: "asc" },
    });
    res.json({ data: rows.map(serializeNonWorkingDay) });
  } catch (error) {
    sendError(res, "GET", error);
  }
});

/** Marca un período (o un solo día). */
r.post("/", authGuard, requirePermission("licenses.create", "all"), async (req, res) => {
  const parsed = rangeSchema.safeParse(asRange(req.body));
  if (!parsed.success) return invalid(res, parsed.error);

  try {
    const saved = await saveNonWorkingRange(parsed.data as NonWorkingRangeInput);
    res.status(201).json({ ok: true, id: saved.ids[0], ...saved });
  } catch (error) {
    sendError(res, "POST", error);
  }
});

/** Cambia un período ya marcado: fechas, tipo, motivo o notas. Los días que quedan afuera se borran. */
r.put("/", authGuard, requirePermission("licenses.update", "all"), async (req, res) => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error);

  try {
    const { ids, ...range } = parsed.data;
    const saved = await saveNonWorkingRange({ ...(range as NonWorkingRangeInput), editingIds: ids });
    res.json({ ok: true, ...saved });
  } catch (error) {
    sendError(res, "PUT", error);
  }
});

/** Borra un período entero: todos sus días juntos. */
r.post("/remove", authGuard, requirePermission("licenses.delete", "all"), async (req, res) => {
  const parsed = removeSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error);

  try {
    res.json({ ok: true, deleted: await deleteNonWorkingDays(parsed.data.ids) });
  } catch (error) {
    sendError(res, "REMOVE", error);
  }
});

r.delete("/:id", authGuard, requirePermission("licenses.delete", "all"), async (req, res) => {
  try {
    await deleteNonWorkingDays([req.params.id]);
    res.json({ ok: true });
  } catch (error) {
    sendError(res, "DELETE", error);
  }
});

export default r;
