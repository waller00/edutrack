import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import express from "express";
import cookieParser from "cookie-parser";
import { signAccessToken } from "../test-utils/bearer-token.js";

/**
 * La marca del personal la pone el reloj. Si no la tomó, Secretaría (o Administración) la carga a
 * mano con la hora real y un motivo. Nadie carga su propia marca.
 */

const EVENT_ID = "00000000-0000-4000-8000-0000000000e1";
const TEACHER_ID = "00000000-0000-4000-8000-0000000000a1";
const SUBSTITUTE_ID = "00000000-0000-4000-8000-0000000000a2";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    event: { findUnique: vi.fn(), findMany: vi.fn() },
    substitution: { findUnique: vi.fn(), findMany: vi.fn() },
    attendance: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    medicalLeave: { findMany: vi.fn() },
    systemSettings: { upsert: vi.fn() },
    studentAttendanceSession: { findMany: vi.fn() },
    schoolYear: { findFirst: vi.fn(), findUnique: vi.fn() },
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
  },
}));

vi.mock("../db/prisma.js", () => ({ prisma: prismaMock }));

import attendanceRoutes from "./attendance.js";

function app() {
  const a = express();
  a.use(express.json());
  a.use(cookieParser());
  a.use("/attendance", attendanceRoutes);
  return a;
}

const tokenFor = (role: string, sub = "sec-1", permissions?: Record<string, "own" | "all">) =>
  `Bearer ${signAccessToken({ sub, email: `${sub}@liceo.test`, role: role as "ADMIN", ...(permissions ? { permissions } : {}) })}`;

const SECRETARIA = () => tokenFor("SECRETARIA");

/** Clase del 10/12/2026 de 10:00 a 11:30 (Uruguay); "ahora" son las 12:00 de ese día. */
const NOW = "2026-12-10T15:00:00.000Z";
const CLASS_START = new Date("2026-12-10T13:00:00.000Z");
const CLASS_END = new Date("2026-12-10T14:30:00.000Z");

function classEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: EVENT_ID,
    title: "Matemática 3.º B",
    type: "CLASE",
    status: "SCHEDULED",
    isRecurring: false,
    recurrenceType: "NONE",
    parentEventId: null,
    startDate: CLASS_START,
    startTime: CLASS_START,
    endTime: CLASS_END,
    assignedUserId: TEACHER_ID,
    schoolYearId: "sy-1",
    childEvents: [],
    ...overrides,
  };
}

const body = (overrides: Record<string, unknown> = {}) => ({
  userId: TEACHER_ID,
  eventId: EVENT_ID,
  date: "2026-12-10",
  type: "CHECK_IN",
  time: "10:12",
  reason: "Corte de luz en la portería",
  ...overrides,
});

/** Lo que se escribió en la auditoría con esa acción: los valores del INSERT y su metadata. */
function auditOf(action: string) {
  const call = prismaMock.$executeRaw.mock.calls.find(([, ...values]) => values.includes(action));
  if (!call) return null;
  const values = call.slice(1);
  return { actor: values[2], metadata: JSON.parse(String(values.at(-1))) };
}

describe("carga a mano de marcas del personal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(NOW));
    prismaMock.systemSettings.upsert.mockResolvedValue({
      id: "default",
      attendanceNoShowGraceMinutes: 15,
      attendanceLateToleranceMinutes: 5,
      attendanceEarlyExitToleranceMinutes: 5,
      attendanceClassBridgeGapMinutes: 60,
      biometricDuplicateWindowMinutes: 5,
    });
    prismaMock.event.findUnique.mockResolvedValue(classEvent());
    prismaMock.event.findMany.mockResolvedValue([classEvent()]);
    prismaMock.substitution.findUnique.mockResolvedValue(null);
    prismaMock.substitution.findMany.mockResolvedValue([]);
    prismaMock.medicalLeave.findMany.mockResolvedValue([]);
    prismaMock.studentAttendanceSession.findMany.mockResolvedValue([]);
    prismaMock.attendance.findMany.mockResolvedValue([]);
    prismaMock.attendance.findFirst.mockResolvedValue(null);
    prismaMock.attendance.create.mockImplementation(async ({ data }: any) => ({ id: "manual-1", ...data, user: { id: data.userId, name: "Docente" }, event: { id: EVENT_ID } }));
    prismaMock.attendance.update.mockImplementation(async ({ where, data }: any) => ({ id: where.id, ...data, user: { id: TEACHER_ID }, event: { id: EVENT_ID } }));
    prismaMock.$queryRaw.mockResolvedValue([]);
    prismaMock.$executeRaw.mockResolvedValue(1);
    prismaMock.$transaction.mockImplementation(async (cb: any) => cb(prismaMock));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("quién puede", () => {
    it("el docente no puede cargar marcas, ni las suyas", async () => {
      const res = await request(app())
        .post("/attendance/manual-mark")
        .set("Authorization", tokenFor("TEACHER", TEACHER_ID))
        .send(body());
      expect(res.status).toBe(403);
      expect(prismaMock.attendance.create).not.toHaveBeenCalled();
    });

    it("Dirección tampoco: el control del personal es de Secretaría y Administración", async () => {
      const res = await request(app()).post("/attendance/manual-mark").set("Authorization", tokenFor("DIRECCION")).send(body());
      expect(res.status).toBe(403);
    });

    it("nadie marca su propia asistencia: POST /attendance/register ya no existe", async () => {
      const res = await request(app())
        .post("/attendance/register")
        .set("Authorization", tokenFor("TEACHER", TEACHER_ID, { "attendance.create": "own" }))
        .send({ type: "CHECK_IN", eventId: EVENT_ID });
      expect(res.status).toBe(404);
      expect(prismaMock.attendance.create).not.toHaveBeenCalled();
    });
  });

  describe("POST /attendance/manual-mark", () => {
    it("Secretaría carga la entrada con la hora real, el estado calculado, quién, por qué y auditoría", async () => {
      const res = await request(app()).post("/attendance/manual-mark").set("Authorization", SECRETARIA()).send(body());

      expect(res.status).toBe(201);
      const data = prismaMock.attendance.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        userId: TEACHER_ID,
        eventId: EVENT_ID,
        type: "CHECK_IN",
        // 10:12 en Uruguay: 12 minutos después del inicio, más que la tolerancia de 5.
        status: "LATE",
        schoolYearId: "sy-1",
        manualRecordedById: "sec-1",
        manualReason: "Corte de luz en la portería",
        notes: "Cargada a mano: Corte de luz en la portería",
      });
      // Como el reloj: `date` es el inicio del día civil y `time`, el instante.
      expect(data.date.toISOString()).toBe("2026-12-10T03:00:00.000Z");
      expect(data.time.toISOString()).toBe("2026-12-10T13:12:00.000Z");
      expect(data.manualRecordedAt.toISOString()).toBe(NOW);

      const audit = auditOf("ATTENDANCE_MANUAL_RECORDED");
      expect(audit?.actor).toBe("sec-1");
      expect(audit?.metadata).toMatchObject({ userId: TEACHER_ID, eventId: EVENT_ID, date: "2026-12-10", type: "CHECK_IN", time: "10:12", status: "LATE" });
    });

    it("una salida a tiempo queda como salida", async () => {
      prismaMock.attendance.findMany.mockResolvedValue([
        { id: "in-1", eventId: EVENT_ID, type: "CHECK_IN", status: "PRESENT", time: new Date("2026-12-10T12:58:00.000Z"), manualRecordedAt: null, biometricPunch: { id: "p1" } },
      ]);
      const res = await request(app())
        .post("/attendance/manual-mark")
        .set("Authorization", SECRETARIA())
        .send(body({ type: "CHECK_OUT", time: "11:30" }));
      expect(res.status).toBe(201);
      expect(prismaMock.attendance.create.mock.calls[0][0].data.status).toBe("EXIT");
    });

    it("reemplaza en la misma fila una ausencia que estaba guardada", async () => {
      prismaMock.attendance.findMany.mockResolvedValue([
        { id: "abs-1", eventId: EVENT_ID, type: "CHECK_IN", status: "ABSENT_NOT_JUSTIFIED", time: CLASS_START, manualRecordedAt: null, biometricPunch: null },
      ]);
      const res = await request(app()).post("/attendance/manual-mark").set("Authorization", SECRETARIA()).send(body({ time: "09:58" }));
      expect(res.status).toBe(201);
      expect(prismaMock.attendance.create).not.toHaveBeenCalled();
      expect(prismaMock.attendance.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "abs-1" }, data: expect.objectContaining({ status: "PRESENT", manualReason: "Corte de luz en la portería" }) }),
      );
      expect(auditOf("ATTENDANCE_MANUAL_RECORDED")?.metadata.replacedStatus).toBe("ABSENT_NOT_JUSTIFIED");
    });

    it("el suplente se carga con el horario de su suplencia y deja la fila del titular como suplida", async () => {
      prismaMock.substitution.findUnique.mockResolvedValue({
        substituteUserId: SUBSTITUTE_ID,
        startTime: CLASS_START,
        endTime: CLASS_END,
        substitute: { name: "Sofía Suplente" },
      });
      prismaMock.$queryRaw
        .mockResolvedValueOnce([]) // feriado
        .mockResolvedValueOnce([
          { id: "sub-1", originalTeacherUserId: TEACHER_ID, reason: "Licencia", startTime: CLASS_START, schoolYearId: "sy-1" },
        ]);
      const res = await request(app())
        .post("/attendance/manual-mark")
        .set("Authorization", SECRETARIA())
        .send(body({ userId: SUBSTITUTE_ID, time: "10:03" }));
      expect(res.status).toBe(201);
      expect(prismaMock.attendance.create.mock.calls[0][0].data).toMatchObject({ userId: SUBSTITUTE_ID, status: "PRESENT" });
      // La fila del titular: suplida, como cuando el suplente marca en el reloj.
      expect(prismaMock.attendance.create.mock.calls[1][0].data).toMatchObject({ userId: TEACHER_ID, status: "SUBSTITUTED" });
    });

    it.each([
      ["la hora todavía no llegó", body({ time: "12:30" }), 400, "FUTURE_TIME"],
      ["la entrada es antes de que abra (90 min antes)", body({ time: "08:20" }), 400, "BEFORE_OPENING"],
      ["la entrada es después del fin de la clase", body({ time: "11:40" }), 400, "AFTER_CLASS_END"],
      ["la salida es antes del inicio de la clase", body({ type: "CHECK_OUT", time: "09:50" }), 400, "EXIT_BEFORE_START"],
    ])("rechaza cuando %s", async (_label, payload, status, code) => {
      const res = await request(app()).post("/attendance/manual-mark").set("Authorization", SECRETARIA()).send(payload);
      expect(res.status).toBe(status);
      expect(res.body.code).toBe(code);
      expect(prismaMock.attendance.create).not.toHaveBeenCalled();
    });

    it("rechaza marcas de hace más de 30 días, lo mismo que el reloj", async () => {
      prismaMock.event.findUnique.mockResolvedValue(
        classEvent({ startDate: new Date("2026-11-02T13:00:00.000Z"), startTime: new Date("2026-11-02T13:00:00.000Z"), endTime: new Date("2026-11-02T14:30:00.000Z") }),
      );
      const res = await request(app()).post("/attendance/manual-mark").set("Authorization", SECRETARIA()).send(body({ date: "2026-11-02" }));
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("TOO_OLD");
    });

    it("rechaza si la persona no daba esa clase", async () => {
      prismaMock.event.findUnique.mockResolvedValue(classEvent({ assignedUserId: "otro" }));
      const res = await request(app()).post("/attendance/manual-mark").set("Authorization", SECRETARIA()).send(body());
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("NOT_ASSIGNED");
    });

    it("un día cubierto la marca es del suplente: al titular no se le carga", async () => {
      prismaMock.substitution.findUnique.mockResolvedValue({
        substituteUserId: SUBSTITUTE_ID,
        startTime: CLASS_START,
        endTime: CLASS_END,
        substitute: { name: "Sofía Suplente" },
      });
      const res = await request(app()).post("/attendance/manual-mark").set("Authorization", SECRETARIA()).send(body());
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("COVERED_BY_SUBSTITUTE");
      expect(res.body.message).toContain("Sofía Suplente");
    });

    it("rechaza si la clase no se dictaba ese día", async () => {
      const res = await request(app()).post("/attendance/manual-mark").set("Authorization", SECRETARIA()).send(body({ date: "2026-12-09" }));
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("NO_OCCURRENCE");
    });

    it("rechaza un día no laborable", async () => {
      prismaMock.$queryRaw.mockResolvedValueOnce([{ id: "nw-1", reason: "Feriado nacional", type: "HOLIDAY", date: CLASS_START, notes: null }]);
      const res = await request(app()).post("/attendance/manual-mark").set("Authorization", SECRETARIA()).send(body());
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("NON_WORKING_DAY");
      expect(res.body.message).toContain("Feriado nacional");
    });

    it("rechaza si tenía licencia: la clase ya cuenta como justificada", async () => {
      prismaMock.medicalLeave.findMany.mockResolvedValue([
        { id: "lic-1", startDate: new Date("2026-12-09T12:00:00.000Z"), endDate: new Date("2026-12-11T12:00:00.000Z"), status: "ACTIVE" },
      ]);
      const res = await request(app()).post("/attendance/manual-mark").set("Authorization", SECRETARIA()).send(body());
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("ON_LICENSE");
    });

    it("con una marca del reloj no carga otra: se corrige con Editar", async () => {
      prismaMock.attendance.findMany.mockResolvedValue([
        { id: "a-1", eventId: EVENT_ID, type: "CHECK_IN", status: "PRESENT", time: new Date("2026-12-10T13:02:00.000Z"), manualRecordedAt: null, biometricPunch: { id: "p1" } },
      ]);
      const res = await request(app()).post("/attendance/manual-mark").set("Authorization", SECRETARIA()).send(body());
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("MARK_EXISTS");
      expect(res.body.message).toContain("10:02 (del reloj)");
      expect(prismaMock.attendance.create).not.toHaveBeenCalled();
    });

    it("la salida no puede ser antes de la entrada", async () => {
      prismaMock.attendance.findMany.mockResolvedValue([
        { id: "in-1", eventId: EVENT_ID, type: "CHECK_IN", status: "PRESENT", time: new Date("2026-12-10T13:10:00.000Z"), manualRecordedAt: null, biometricPunch: { id: "p1" } },
      ]);
      const res = await request(app())
        .post("/attendance/manual-mark")
        .set("Authorization", SECRETARIA())
        .send(body({ type: "CHECK_OUT", time: "10:05" }));
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("EXIT_BEFORE_ENTRY");
    });

    it("el motivo es obligatorio", async () => {
      const res = await request(app()).post("/attendance/manual-mark").set("Authorization", SECRETARIA()).send(body({ reason: "   " }));
      expect(res.status).toBe(400);
      expect(prismaMock.attendance.create).not.toHaveBeenCalled();
    });
  });

  describe("GET /attendance/manual-mark/options", () => {
    it("lista las clases del día con sus marcas, de dónde salieron y desde cuándo abre la entrada", async () => {
      prismaMock.attendance.findMany.mockResolvedValue([
        { id: "a-1", eventId: EVENT_ID, type: "CHECK_IN", status: "PRESENT", time: new Date("2026-12-10T13:02:00.000Z"), manualRecordedAt: null, biometricPunch: { id: "p1" } },
      ]);
      const res = await request(app())
        .get(`/attendance/manual-mark/options?userId=${TEACHER_ID}&date=2026-12-10`)
        .set("Authorization", SECRETARIA());

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        date: "2026-12-10",
        earliestDate: "2026-11-10",
        latestDate: "2026-12-10",
        lateToleranceMinutes: 5,
        earlyExitToleranceMinutes: 5,
      });
      expect(res.body.classes).toHaveLength(1);
      expect(res.body.classes[0]).toMatchObject({
        eventId: EVENT_ID,
        isSubstitution: false,
        blockedReason: null,
        opensAt: "2026-12-10T11:30:00.000Z",
        entry: { id: "a-1", origin: "READER", isAbsence: false },
        exit: null,
      });
    });

    it("una clase cubierta por otro dice por qué no admite carga", async () => {
      prismaMock.substitution.findMany.mockResolvedValue([
        { eventId: EVENT_ID, substituteUserId: SUBSTITUTE_ID, substitute: { id: SUBSTITUTE_ID, name: "Sofía Suplente" } },
      ]);
      const res = await request(app())
        .get(`/attendance/manual-mark/options?userId=${TEACHER_ID}&date=2026-12-10`)
        .set("Authorization", SECRETARIA());
      expect(res.status).toBe(200);
      expect(res.body.classes[0]).toMatchObject({ blockedReason: "COVERED_BY_SUBSTITUTE" });
      expect(res.body.classes[0].blockedMessage).toContain("Sofía Suplente");
    });

    it("no ofrece días fuera de lo que se puede cargar", async () => {
      const res = await request(app())
        .get(`/attendance/manual-mark/options?userId=${TEACHER_ID}&date=2026-12-11`)
        .set("Authorization", SECRETARIA());
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("DATE_OUT_OF_RANGE");
    });

    it("el docente no puede pedirla", async () => {
      const res = await request(app())
        .get(`/attendance/manual-mark/options?userId=${TEACHER_ID}&date=2026-12-10`)
        .set("Authorization", tokenFor("TEACHER", TEACHER_ID));
      expect(res.status).toBe(403);
    });
  });

  describe("el rodeo de pasar una ausencia a presente se cierra", () => {
    it("PUT /attendance/:id no pasa a presente una ausencia sin marca del reloj", async () => {
      prismaMock.attendance.findUnique.mockResolvedValue({ id: "abs-1", status: "ABSENT_NOT_JUSTIFIED", notes: null, manualRecordedAt: null, biometricPunch: null });
      const res = await request(app()).put("/attendance/abs-1").set("Authorization", SECRETARIA()).send({ status: "PRESENT" });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("PRESENCE_NEEDS_MARK");
      expect(prismaMock.attendance.update).not.toHaveBeenCalled();
    });

    it("PUT /attendance/:id sí corrige una marca del reloj", async () => {
      prismaMock.attendance.findUnique.mockResolvedValue({ id: "a-1", status: "ABSENT_NOT_JUSTIFIED", notes: null, manualRecordedAt: null, biometricPunch: { id: "p1" } });
      const res = await request(app()).put("/attendance/a-1").set("Authorization", SECRETARIA()).send({ status: "PRESENT", reason: "Se confundió el estado" });
      expect(res.status).toBe(200);
      expect(prismaMock.attendance.update).toHaveBeenCalled();
    });

    it("POST /attendance/:id/note no marca tarde una ausencia sin marca", async () => {
      prismaMock.attendance.findUnique.mockResolvedValue({ id: "abs-1", type: "CHECK_IN", status: "ABSENT_NOT_JUSTIFIED", manualRecordedAt: null, biometricPunch: null });
      const res = await request(app())
        .post("/attendance/abs-1/note")
        .set("Authorization", SECRETARIA())
        .send({ note: "Vino tarde", markLate: true });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("PRESENCE_NEEDS_MARK");
    });
  });
});
