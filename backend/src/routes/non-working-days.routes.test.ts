import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import express from "express";
import cookieParser from "cookie-parser";
import { signAccessToken } from "../test-utils/bearer-token.js";

const { prismaMock } = vi.hoisted(() => {
  const prismaMock: any = {
    nonWorkingDay: { findMany: vi.fn(), createMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  };
  prismaMock.$transaction = vi.fn(async (fn: any) => fn(prismaMock));
  return { prismaMock };
});

vi.mock("../db/prisma.js", () => ({ prisma: prismaMock }));

import nonWorkingDaysRoutes from "./non-working-days.js";

function app() {
  const a = express();
  a.use(express.json());
  a.use(cookieParser());
  a.use("/non-working-days", nonWorkingDaysRoutes);
  return a;
}

const hdr = (role: "ADMIN" | "TEACHER" | "SECRETARIA") => ({
  Authorization: `Bearer ${signAccessToken({ sub: "adm", email: "a@a.com", role })}`,
});
const adminHdr = () => hdr("ADMIN");
const RANGE = { from: "2026-06-29", to: "2026-07-01", type: "NON_WORKING_DAY", reason: "Vacaciones de julio" };
const days = prismaMock.nonWorkingDay;

describe("non-working-days routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    days.findMany.mockResolvedValue([]);
    days.createMany.mockResolvedValue({ count: 0 });
    days.updateMany.mockResolvedValue({ count: 0 });
    days.deleteMany.mockResolvedValue({ count: 0 });
  });

  it("GET lista un día por fila, también los guardados a las 03:00 UTC", async () => {
    days.findMany.mockResolvedValueOnce([
      { id: "d1", date: new Date("2026-06-12T00:00:00.000Z"), type: "HOLIDAY", reason: "Feriado" },
      { id: "d2", date: new Date("2026-06-19T03:00:00.000Z"), type: "HOLIDAY", reason: "Natalicio" },
    ]);
    const res = await request(app()).get("/non-working-days").set(adminHdr());
    expect(res.status).toBe(200);
    expect(res.body.data.map((d: { date: string }) => d.date)).toEqual(["2026-06-12", "2026-06-19"]);
  });

  it("GET respeta from/to de la query, con el último día entero, y el ciclo", async () => {
    const res = await request(app()).get("/non-working-days?from=2026-01-01&to=2026-12-31&schoolYearId=sy").set(adminHdr());
    expect(res.status).toBe(200);
    expect(days.findMany.mock.calls[0][0].where).toEqual({
      date: { gte: new Date("2026-01-01T00:00:00.000Z"), lt: new Date("2027-01-01T00:00:00.000Z") },
      schoolYearId: "sy",
    });
  });

  it("GET 400 con una fecha que no existe y 500 ante error de BD", async () => {
    expect((await request(app()).get("/non-working-days?from=2026-02-31").set(adminHdr())).status).toBe(400);
    days.findMany.mockRejectedValueOnce(new Error("db"));
    expect((await request(app()).get("/non-working-days").set(adminHdr())).status).toBe(500);
  });

  it("POST 201 marca cada día del período", async () => {
    const res = await request(app()).post("/non-working-days").set(adminHdr()).send({ ...RANGE, notes: "  receso  " });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ ok: true, from: "2026-06-29", to: "2026-07-01", days: 3 });
    const created = days.createMany.mock.calls[0][0].data as Array<{ date: Date; notes: string }>;
    expect(created.map((d) => d.date.toISOString())).toEqual([
      "2026-06-29T00:00:00.000Z",
      "2026-06-30T00:00:00.000Z",
      "2026-07-01T00:00:00.000Z",
    ]);
    expect(created[0]!.notes).toBe("receso");
  });

  it("POST con `date` suelto marca ese día", async () => {
    const res = await request(app()).post("/non-working-days").set(adminHdr()).send({ date: "2026-05-01", type: "HOLIDAY", reason: "Día del trabajador" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ days: 1, from: "2026-05-01", to: "2026-05-01" });
    expect(res.body.id).toBe(res.body.ids[0]);
  });

  it("POST 400: sin fechas, fecha inválida, sin motivo, al revés", async () => {
    for (const body of [{ reason: "x" }, { date: "no-fecha", reason: "x" }, { ...RANGE, to: "2026-06-31" }, { ...RANGE, reason: "  " }, { ...RANGE, to: "2026-06-01" }]) {
      const res = await request(app()).post("/non-working-days").set(adminHdr()).send(body);
      expect(res.status).toBe(400);
    }
    expect(days.createMany).not.toHaveBeenCalled();
  });

  it("POST 409 si hay días marcados con otro motivo, y los reemplaza cuando se confirma", async () => {
    const holiday = { id: "h", date: new Date("2026-06-30T03:00:00.000Z"), type: "HOLIDAY", reason: "Feriado", notes: null };
    days.findMany.mockResolvedValue([holiday]);
    const res = await request(app()).post("/non-working-days").set(adminHdr()).send(RANGE);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ code: "DAYS_ALREADY_MARKED", message: "En esas fechas ya está marcado «Feriado» (30/06/2026)." });
    expect(days.updateMany).not.toHaveBeenCalled();

    const ok = await request(app()).post("/non-working-days").set(adminHdr()).send({ ...RANGE, replace: true });
    expect(ok.status).toBe(201);
    expect(days.updateMany).toHaveBeenCalledWith({ where: { id: { in: ["h"] } }, data: expect.objectContaining({ reason: "Vacaciones de julio" }) });
    expect(days.createMany.mock.calls[0][0].data).toHaveLength(2);
  });

  it("POST 409 si otro marcó el mismo día a la vez, y 500 ante error de BD", async () => {
    days.createMany.mockRejectedValueOnce(Object.assign(new Error("unique"), { code: "P2002" }));
    expect((await request(app()).post("/non-working-days").set(adminHdr()).send(RANGE)).status).toBe(409);
    days.findMany.mockRejectedValueOnce(new Error("db"));
    expect((await request(app()).post("/non-working-days").set(adminHdr()).send(RANGE)).status).toBe(500);
  });

  it("PUT acorta un período: borra los días que quedan afuera", async () => {
    const row = (id: string, ymd: string) => ({ id, date: new Date(`${ymd}T00:00:00.000Z`), type: "NON_WORKING_DAY", reason: "Vacaciones", notes: null });
    days.findMany.mockResolvedValueOnce([row("a", "2026-06-29"), row("b", "2026-06-30")]);
    const res = await request(app())
      .put("/non-working-days")
      .set(adminHdr())
      .send({ ...RANGE, to: "2026-06-30", ids: ["a", "b", "c"] });
    expect(res.status).toBe(200);
    expect(days.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["c"] } } });
    expect(days.updateMany.mock.calls[0][0].where).toEqual({ id: { in: ["a", "b"] } });
    expect(days.createMany).not.toHaveBeenCalled();
  });

  it("PUT 400 sin los días que se editan y 500 ante error de BD", async () => {
    expect((await request(app()).put("/non-working-days").set(adminHdr()).send(RANGE)).status).toBe(400);
    days.findMany.mockRejectedValueOnce(new Error("db"));
    expect((await request(app()).put("/non-working-days").set(adminHdr()).send({ ...RANGE, ids: ["a"] })).status).toBe(500);
  });

  it("POST /remove borra el período entero", async () => {
    days.deleteMany.mockResolvedValueOnce({ count: 2 });
    const res = await request(app()).post("/non-working-days/remove").set(adminHdr()).send({ ids: ["a", "b"] });
    expect(res.body).toEqual({ ok: true, deleted: 2 });
    expect((await request(app()).post("/non-working-days/remove").set(adminHdr()).send({ ids: [] })).status).toBe(400);
    days.deleteMany.mockRejectedValueOnce(new Error("db"));
    expect((await request(app()).post("/non-working-days/remove").set(adminHdr()).send({ ids: ["a"] })).status).toBe(500);
  });

  it("DELETE elimina por id; 500 ante error de BD", async () => {
    const res = await request(app()).delete("/non-working-days/nwd-1").set(adminHdr());
    expect(res.status).toBe(200);
    expect(days.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["nwd-1"] } } });
    days.deleteMany.mockRejectedValueOnce(new Error("db"));
    expect((await request(app()).delete("/non-working-days/nwd-1").set(adminHdr())).status).toBe(500);
  });

  it("los marca Secretaría; un docente no los ve, marca, cambia ni borra", async () => {
    expect((await request(app()).post("/non-working-days").set(hdr("SECRETARIA")).send(RANGE)).status).toBe(201);
    const teacher = hdr("TEACHER");
    const responses = await Promise.all([
      request(app()).get("/non-working-days").set(teacher),
      request(app()).post("/non-working-days").set(teacher).send(RANGE),
      request(app()).put("/non-working-days").set(teacher).send({ ...RANGE, ids: ["a"] }),
      request(app()).post("/non-working-days/remove").set(teacher).send({ ids: ["a"] }),
    ]);
    expect(responses.map((r) => r.status)).toEqual([403, 403, 403, 403]);
  });
});
