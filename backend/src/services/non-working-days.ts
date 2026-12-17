import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { uruguayYmdOfInstant } from "../config/app-timezone.js";

/**
 * Feriados y días no laborables. En la base hay **una fila por día** (todo lo que los consulta
 * pregunta por un día); un período (Turismo, vacaciones) es el mismo tipo, motivo y notas en días
 * seguidos, y se guarda, se edita y se borra entero.
 *
 * El día de una fila es su **día UTC**. Se escribe a medianoche UTC, pero hay filas viejas guardadas
 * al inicio del día en Uruguay (03:00 UTC): por eso un día se busca en su franja de 24 horas, nunca
 * por igualdad exacta.
 */

const DAY_MS = 86_400_000;

/** Más que las vacaciones de verano es casi seguro un año mal escrito. */
export const MAX_NON_WORKING_RANGE_DAYS = 120;

export function utcDay(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 0, 0, 0, 0));
}

const dayOfYmd = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`);
const ymdOf = (date: Date) => date.toISOString().slice(0, 10);

/** Los días `from`–`to` enteros, los dos incluidos, para filtrar `NonWorkingDay.date`. */
export function nonWorkingWindow(from: string, to: string) {
  return { gte: dayOfYmd(from), lt: new Date(dayOfYmd(to).getTime() + DAY_MS) };
}

/** Los días no laborables (`YYYY-MM-DD`) entre dos fechas, las dos incluidas. */
export async function loadNonWorkingYmds(from: string, to: string): Promise<Set<string>> {
  const rows = await prisma.nonWorkingDay.findMany({
    where: { date: nonWorkingWindow(from, to) },
    select: { date: true },
  });
  return new Set(rows.map((row) => ymdOf(row.date)));
}

/**
 * Feriado o día no laborable de una fecha ya armada como día: medianoche UTC del día civil
 * (`new Date(`${ymd}T00:00:00.000Z`)`) o el inicio del día en Uruguay. Para el instante en que
 * empieza una clase usar `findNonWorkingDayForInstant`.
 */
export async function findNonWorkingDayForDate(date: Date) {
  const day = utcDay(date);
  const nextDay = new Date(day.getTime() + DAY_MS);
  const rows = await prisma.$queryRaw<Array<{ id: string; date: Date; type: string; reason: string; notes: string | null }>>(
    Prisma.sql`
      SELECT id, date, type, reason, notes
      FROM "NonWorkingDay"
      WHERE date >= ${day} AND date < ${nextDay}
      ORDER BY date ASC
      LIMIT 1
    `,
  );
  return rows[0] ?? null;
}

export async function isNonWorkingDate(date: Date) {
  return Boolean(await findNonWorkingDayForDate(date));
}

/**
 * Feriado del día civil (zona institucional) en que cae un instante. Con el día UTC, una clase
 * nocturna (21:30 en Uruguay son las 00:30 UTC del día siguiente) miraba el feriado de mañana.
 */
export async function findNonWorkingDayForInstant(at: Date) {
  return findNonWorkingDayForDate(new Date(`${uruguayYmdOfInstant(at)}T00:00:00.000Z`));
}

export async function isNonWorkingInstant(at: Date) {
  return Boolean(await findNonWorkingDayForInstant(at));
}

export class NonWorkingDaysError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "NonWorkingDaysError";
  }
}

export type NonWorkingRangeInput = {
  from: string;
  to: string;
  type: "HOLIDAY" | "NON_WORKING_DAY";
  reason: string;
  notes?: string | null;
  schoolYearId?: string | null;
  /** Las filas del período que se está editando: los días que queden afuera se borran. */
  editingIds?: readonly string[];
  /** Reemplazar los días que ya estaban marcados con otro motivo. Sin esto, se avisa y no se guarda. */
  replace?: boolean;
};

type ExistingDay = { id: string; date: Date; type: string; reason: string; notes: string | null };

function eachYmd(from: string, to: string): string[] {
  const days: string[] = [];
  for (let at = dayOfYmd(from).getTime(); at <= dayOfYmd(to).getTime(); at += DAY_MS) days.push(ymdOf(new Date(at)));
  return days;
}

const dmy = (ymd: string) => ymd.split("-").reverse().join("/");

/** «Semana de Turismo» (30/03/2026 al 03/04/2026), por cada motivo ya marcado. */
function describeDays(days: readonly ExistingDay[]): string {
  const byReason = new Map<string, string[]>();
  for (const day of days) byReason.set(day.reason, [...(byReason.get(day.reason) ?? []), ymdOf(day.date)]);
  return [...byReason]
    .map(([reason, ymds]) => {
      const [first, last] = [ymds[0]!, ymds.at(-1)!];
      return `«${reason}» (${first === last ? dmy(first) : `${dmy(first)} al ${dmy(last)}`})`;
    })
    .join(", ");
}

/**
 * Marca un período: cada día queda con el mismo tipo, motivo y notas. Un día ya marcado se
 * actualiza en su fila (nunca se duplica). Todo o nada.
 */
export async function saveNonWorkingRange(input: NonWorkingRangeInput): Promise<{ ids: string[]; from: string; to: string; days: number }> {
  const { from, to } = input;
  if (from > to) {
    throw new NonWorkingDaysError(400, "INVALID_RANGE", "La fecha de fin debe ser igual o posterior al inicio.");
  }
  const days = eachYmd(from, to);
  if (days.length > MAX_NON_WORKING_RANGE_DAYS) {
    throw new NonWorkingDaysError(
      400,
      "RANGE_TOO_LONG",
      `Un período puede tener hasta ${MAX_NON_WORKING_RANGE_DAYS} días y marcaste ${days.length}. Revisá las fechas.`,
    );
  }

  const data = {
    type: input.type,
    reason: input.reason.trim(),
    notes: input.notes?.trim() || null,
    schoolYearId: input.schoolYearId || null,
  };
  const editing = new Set(input.editingIds ?? []);

  return prisma.$transaction(async (tx) => {
    const existing: ExistingDay[] = await tx.nonWorkingDay.findMany({
      where: { date: nonWorkingWindow(from, to) },
      select: { id: true, date: true, type: true, reason: true, notes: true },
      orderBy: { date: "asc" },
    });
    const others = existing.filter(
      (day) =>
        !editing.has(day.id) && (day.type !== data.type || day.reason !== data.reason || (day.notes ?? null) !== data.notes),
    );
    if (others.length > 0 && !input.replace) {
      throw new NonWorkingDaysError(409, "DAYS_ALREADY_MARKED", `En esas fechas ya está marcado ${describeDays(others)}.`);
    }

    const kept = existing.map((day) => day.id);
    const dropped = [...editing].filter((id) => !kept.includes(id));
    if (dropped.length > 0) await tx.nonWorkingDay.deleteMany({ where: { id: { in: dropped } } });
    if (kept.length > 0) await tx.nonWorkingDay.updateMany({ where: { id: { in: kept } }, data });

    const marked = new Set(existing.map((day) => ymdOf(day.date)));
    const created = days.filter((ymd) => !marked.has(ymd)).map((ymd) => ({ id: crypto.randomUUID(), date: dayOfYmd(ymd), ...data }));
    if (created.length > 0) await tx.nonWorkingDay.createMany({ data: created });

    return { ids: [...kept, ...created.map((row) => row.id)], from, to, days: days.length };
  });
}

/** Borra días por id (los de un período, juntos). Devuelve cuántos había. */
export async function deleteNonWorkingDays(ids: readonly string[]): Promise<number> {
  const { count } = await prisma.nonWorkingDay.deleteMany({ where: { id: { in: [...ids] } } });
  return count;
}
