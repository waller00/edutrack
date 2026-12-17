import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../../db/prisma.js";
import { getPlannedInstances } from "../analytics/planInstances.js";
import { endSeries, loadRemovalPlan, previewRemovals, removalSelect, SeriesChangedError } from "./series-removal.js";

/**
 * Cancelar una serie que ya tuvo clases, contra Postgres real: lo pasado queda en la asistencia del
 * personal (`getPlannedInstances`), lo que viene pasa a una versión cancelada que «Reactivar»
 * devuelve, y los cambios de un día y las suplencias de ahí en adelante se cancelan. Los mocks de la
 * suite unit no ven si la copia de la serie o los filtros de Prisma andan de verdad.
 */

/** Hora de Uruguay (UTC−3) a instante. */
const uy = (ymd: string, hhmm = "00:00") => new Date(`${ymd}T${hhmm}:00.000-03:00`);
/** Jueves 17/12/2026 a las 15: el lunes 14 y el miércoles 16 ya tuvieron clase. */
const NOW = uy("2026-12-17", "15:00");

let teacherId = "";
let substituteId = "";
let seriesId = "";

beforeAll(async () => {
  const role = await prisma.orgRole.create({ data: { code: `IT_SERIES_${Date.now()}`, label: "Docente (it)" } });
  const teacher = await prisma.user.create({ data: { email: `titular.${Date.now()}@it.test`, name: "Titular IT", roleId: role.id } });
  const substitute = await prisma.user.create({ data: { email: `suplente.${Date.now()}@it.test`, name: "Suplente IT", roleId: role.id } });
  teacherId = teacher.id;
  substituteId = substitute.id;
  const sy = await prisma.schoolYear.create({ data: { code: 2087, label: "2087 (it series)" } });

  const series = await prisma.event.create({
    data: {
      title: "Matemática 3°A (it)",
      description: "Aula 4",
      type: "CLASE",
      userId: teacherId,
      assignedUserId: teacherId,
      schoolYearId: sy.id,
      isRecurring: true,
      recurrenceType: "WEEKLY",
      daysOfWeek: [1, 3],
      startDate: uy("2026-03-02", "10:00"),
      startTime: uy("2026-03-02", "10:00"),
      endTime: uy("2026-03-02", "11:00"),
    },
  });
  seriesId = series.id;

  const child = (ymd: string, status: "CANCELLED" | "SCHEDULED", startHhmm = "10:00") => ({
    parentEventId: seriesId,
    title: series.title,
    type: "CLASE" as const,
    status,
    userId: teacherId,
    assignedUserId: teacherId,
    schoolYearId: sy.id,
    startDate: uy(ymd, "10:00"),
    startTime: uy(ymd, startHhmm),
    endTime: uy(ymd, "11:00"),
  });
  // El lunes 14 estuvo suspendido; el lunes 21 se había movido a las 9.
  await prisma.event.create({ data: child("2026-12-14", "CANCELLED") });
  await prisma.event.create({ data: child("2026-12-21", "SCHEDULED", "09:00") });

  // Una suplencia que ya pasó (miércoles 16) y una prevista (miércoles 23), con la marca "suplido".
  for (const ymd of ["2026-12-16", "2026-12-23"]) {
    await prisma.substitution.create({
      data: {
        eventId: seriesId,
        originalTeacherUserId: teacherId,
        substituteUserId: substituteId,
        date: uy(ymd),
        startTime: uy(ymd, "10:00"),
        endTime: uy(ymd, "11:00"),
        reason: "Licencia",
      },
    });
    await prisma.attendance.create({
      data: { id: `att-${ymd}-${seriesId}`, userId: teacherId, eventId: seriesId, type: "CHECK_IN", status: "SUBSTITUTED", date: uy(ymd), time: uy(ymd, "10:00") },
    });
  }
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("cancelar una serie que ya tuvo clases (Postgres real)", () => {
  it("la vista previa dice que termina hoy y cuenta lo dado sin el día suspendido", async () => {
    const row = await prisma.event.findUniqueOrThrow({ where: { id: seriesId }, select: removalSelect });
    const plan = await loadRemovalPlan(prisma, row, NOW);
    // Lunes y miércoles del 2/3 al 16/12 son 84; el 14 estuvo suspendido.
    expect(plan).toEqual({ mode: "END", endsOn: "2026-12-17", pastOccurrences: 83 });

    const [preview] = await previewRemovals(prisma, [row], NOW);
    expect(preview).toMatchObject({ mode: "END", futureSubstitutions: 1, alreadyCancelled: false });
  });

  it("corta la serie: lo pasado queda, lo que viene pasa a una versión cancelada", async () => {
    const row = await prisma.event.findUniqueOrThrow({ where: { id: seriesId }, select: removalSelect });
    const plan = await loadRemovalPlan(prisma, row, NOW);
    const result = await endSeries(prisma, seriesId, plan, { note: "Cancelado: renuncia" });
    expect(result).toMatchObject({ exceptionsCancelled: 1, substitutionsRemoved: 1 });

    const current = await prisma.event.findUniqueOrThrow({ where: { id: seriesId } });
    expect(current.status).toBe("SCHEDULED");
    expect(current.recurrenceEnd).toEqual(new Date("2026-12-18T02:59:59.999Z"));
    expect(current.effectiveUntil).toEqual(uy("2026-12-17"));
    expect(current.supersededById).toBe(result.futureVersionId);

    const future = await prisma.event.findUniqueOrThrow({ where: { id: result.futureVersionId } });
    expect(future).toMatchObject({
      status: "CANCELLED",
      title: "Matemática 3°A (it)",
      assignedUserId: teacherId,
      daysOfWeek: [1, 3],
      recurrenceType: "WEEKLY",
      isRecurring: true,
      revisionOf: seriesId,
      effectiveFrom: uy("2026-12-18"),
      effectiveUntil: null,
      recurrenceEnd: null,
      description: "Aula 4\n\nCancelado: renuncia",
    });

    // El cambio del 21 se cancela; la suspensión del 14 queda como estaba.
    const children = await prisma.event.findMany({ where: { parentEventId: seriesId }, orderBy: { startDate: "asc" } });
    expect(children.map((c) => c.status)).toEqual(["CANCELLED", "CANCELLED"]);

    // La suplencia del 16 (ya pasó) queda; la del 23 se borra con su marca "suplido".
    const subs = await prisma.substitution.findMany({ where: { eventId: seriesId } });
    expect(subs.map((s) => s.date)).toEqual([uy("2026-12-16")]);
    const marks = await prisma.attendance.findMany({ where: { eventId: seriesId } });
    expect(marks.map((m) => m.date)).toEqual([uy("2026-12-16")]);
  });

  it("la asistencia del personal conserva las clases dadas y no ve las que no van a pasar", async () => {
    const instances = await getPlannedInstances({ from: "2026-12-01", to: "2026-12-31", userId: teacherId });
    const days = instances.map((i) => i.plannedDate);
    expect(days).toEqual(["2026-12-02", "2026-12-07", "2026-12-09", "2026-12-14", "2026-12-16"]);
    expect(new Set(instances.map((i) => i.eventId))).toEqual(new Set([seriesId]));
  });

  it("«Reactivar» la versión cancelada devuelve lo que viene, sin repetir lo pasado", async () => {
    const current = await prisma.event.findUniqueOrThrow({ where: { id: seriesId } });
    await prisma.event.update({ where: { id: current.supersededById! }, data: { status: "SCHEDULED" } });
    const instances = await getPlannedInstances({ from: "2026-12-14", to: "2026-12-31", userId: teacherId });
    expect(instances.map((i) => [i.plannedDate, i.eventId === seriesId ? "vieja" : "nueva"])).toEqual([
      ["2026-12-14", "vieja"],
      ["2026-12-16", "vieja"],
      ["2026-12-21", "nueva"],
      ["2026-12-23", "nueva"],
      ["2026-12-28", "nueva"],
      ["2026-12-30", "nueva"],
    ]);
    await prisma.event.update({ where: { id: current.supersededById! }, data: { status: "CANCELLED" } });
  });

  it("la versión vieja ya terminó: cancelarla de nuevo avisa que sale de la asistencia, y otro corte no hace nada", async () => {
    const row = await prisma.event.findUniqueOrThrow({ where: { id: seriesId }, select: removalSelect });
    expect((await loadRemovalPlan(prisma, row, NOW)).mode).toBe("CANCEL_PAST");
    // Un segundo corte con el plan de antes (dos personas a la vez) no duplica la versión.
    await expect(endSeries(prisma, seriesId, { mode: "END", endsOn: "2026-12-17", pastOccurrences: 83 })).rejects.toBeInstanceOf(
      SeriesChangedError,
    );
    expect(await prisma.event.count({ where: { revisionOf: seriesId } })).toBe(1);
  });
});
