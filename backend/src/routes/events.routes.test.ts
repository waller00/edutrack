import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import express from "express";
import cookieParser from "cookie-parser";
import { signAccessToken } from "../test-utils/bearer-token.js";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    $transaction: vi.fn(async (cb) => cb(prismaMock)),
    // Feriados (`findNonWorkingDayForDate`): ninguno. Antes faltaba y el error se tragaba en modo test.
    $queryRaw: vi.fn().mockResolvedValue([]),
    user: { findFirst: vi.fn() },
    course: { findFirst: vi.fn() },
    courseOffering: { findFirst: vi.fn(), findUnique: vi.fn() },
    courseOrientation: { findFirst: vi.fn() },
    subject: { findFirst: vi.fn(), findMany: vi.fn() },
    schoolYear: { findUnique: vi.fn().mockResolvedValue(null) },
    auditLog: { create: vi.fn().mockResolvedValue({ id: "audit-1" }) },
    inAppNotification: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
    event: {
      create: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      count: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    substitution: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    attendance: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
  },
}));

vi.mock("../db/prisma.js", () => ({ prisma: prismaMock }));
const { ownerMock } = vi.hoisted(() => ({ ownerMock: vi.fn() }));
vi.mock("../services/gradebook/scope-owner.js", () => ({ findGradeBookOwner: ownerMock }));
vi.mock("../services/school-year-service.js", () => ({
  getActiveSchoolYearId: vi.fn().mockResolvedValue("sy-default"),
  resolveSchoolYearIdForList: vi.fn().mockResolvedValue("sy-default"),
  getActiveSchoolYear: vi.fn().mockResolvedValue({ id: "sy-default", code: 2026, status: "ACTIVE" }),
  // Delega en el mock de courseOffering.findFirst para preservar el contrato de los tests de curso.
  assertCourseOfferedInSchoolYear: vi.fn((_p, courseId, schoolYearId) =>
    prismaMock.courseOffering.findFirst({ where: { courseId, schoolYearId } })),
  isYmdWithinSchoolYear: vi.fn(() => true),
}));
vi.mock("@prisma/client", () => ({
  Prisma: { sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }) },
  AuditAction: {
    EVENT_CREATED: "EVENT_CREATED",
    EVENT_UPDATED: "EVENT_UPDATED",
    EVENT_CANCELLED: "EVENT_CANCELLED",
    EVENT_DELETED: "EVENT_DELETED",
  },
}));

import eventsRoutes from "./events.js";

/** Perfil a medida: docente al que administración le dio editar y suspender sus eventos (de fábrica no los tiene). */
function editorTok(role: "TEACHER" | "STAFF" = "TEACHER") {
  return signAccessToken({ sub: "u1", email: "u@u.com", role, permissions: { "events.update": "own", "events.cancel": "own" } });
}
import { isYmdWithinSchoolYear } from "../services/school-year-service.js";
const isYmdWithinSchoolYearMock = vi.mocked(isYmdWithinSchoolYear);

function app() {
  const a = express();
  a.use(express.json());
  a.use(cookieParser());
  a.use("/events", eventsRoutes);
  return a;
}

const iso = "2025-12-15T14:00:00.000Z";
const futureEventStart = new Date("2099-06-15T13:00:00.000Z");
const futureEventEnd = new Date("2099-06-15T14:00:00.000Z");
const minimalEvent = {
  title: "Clase test",
  type: "CLASE",
  startDate: "2099-06-15",
  startTime: "10:00",
  endTime: "11:00",
  isRecurring: false,
  daysOfWeek: [],
  recurrenceType: "NONE" as const,
};

describe("events routes (prisma mock)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.course.findFirst.mockResolvedValue(null);
    prismaMock.courseOffering.findFirst.mockResolvedValue(null);
    prismaMock.subject.findFirst.mockResolvedValue(null);
    // Por defecto, la agenda está libre: la validación de solapes no encuentra conflictos.
    prismaMock.event.findMany.mockResolvedValue([]);
  });

  it("POST /events 400 validación zod", async () => {
    const tok = signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });
    const res = await request(app()).post("/events").set("Authorization", `Bearer ${tok}`).send({});
    expect(res.status).toBe(400);
  });

  it("POST /events TEACHER no asigna a otro usuario", async () => {
    const tok = signAccessToken({ sub: "t1", email: "t@t.com", role: "TEACHER" });
    const other = "00000000-0000-4000-8000-000000000002";
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send({ ...minimalEvent, assignedUserId: other });
    expect(res.status).toBe(403);
  });

  it("POST /events ADMIN crea", async () => {
    prismaMock.event.create.mockResolvedValue({
      id: "ev1",
      title: "X",
      userId: "adm",
      assignedUserId: null,
      user: {},
      assignedUser: null,
    });
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send(minimalEvent);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe("ev1");
    expect(prismaMock.inAppNotification.createMany).not.toHaveBeenCalled();
    expect(prismaMock.course.findFirst).not.toHaveBeenCalled();
  });

  it("POST /events 400 si la fecha cae fuera del rango del ciclo lectivo", async () => {
    prismaMock.schoolYear.findUnique.mockResolvedValue({
      startsOn: new Date("2026-03-01T00:00:00.000Z"),
      endsOn: new Date("2026-12-15T00:00:00.000Z"),
    });
    isYmdWithinSchoolYearMock.mockReturnValueOnce(false);
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send(minimalEvent);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/ciclo lectivo/i);
    expect(prismaMock.event.create).not.toHaveBeenCalled();
  });

  it("POST /events 400 si courseId no existe o está inactivo", async () => {
    const courseId = "00000000-0000-4000-8000-0000000000c1";
    prismaMock.course.findFirst.mockResolvedValueOnce(null);
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send({ ...minimalEvent, courseId });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Curso/i);
    expect(prismaMock.event.create).not.toHaveBeenCalled();
  });

  it("POST /events 400 si subjectId sin courseId", async () => {
    const subId = "00000000-0000-4000-8000-0000000000a1";
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send({ ...minimalEvent, subjectId: subId });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/curso/i);
    expect(prismaMock.event.create).not.toHaveBeenCalled();
  });

  it("POST /events 400 si subjectId no pertenece al curso", async () => {
    const courseId = "00000000-0000-4000-8000-0000000000c2";
    const subId = "00000000-0000-4000-8000-0000000000a1";
    prismaMock.courseOffering.findFirst.mockResolvedValueOnce({ id: "off-1", courseId, schoolYearId: "sy-default" });
    prismaMock.subject.findFirst.mockResolvedValueOnce(null);
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send({ ...minimalEvent, courseId, subjectId: subId });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Asignatura/i);
    expect(prismaMock.event.create).not.toHaveBeenCalled();
  });

  it("POST /events ADMIN crea con courseId activo", async () => {
    const courseId = "00000000-0000-4000-8000-0000000000c2";
    prismaMock.courseOffering.findFirst.mockResolvedValueOnce({ id: "off-1", courseId, schoolYearId: "sy-default" });
    prismaMock.event.create.mockResolvedValue({
      id: "ev1",
      title: "X",
      userId: "adm",
      assignedUserId: null,
      user: {},
      assignedUser: null,
      courseOffering: { id: "off-1", courseId, course: { id: courseId, name: "Curso", code: "c1" } },
    });
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send({ ...minimalEvent, courseId });
    expect(res.status).toBe(200);
    expect(prismaMock.event.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ courseOfferingId: "off-1", schoolYearId: "sy-default" }),
      }),
    );
  });

  it("POST /events ADMIN asigna a otro usuario y crea aviso en app", async () => {
    const teacherId = "00000000-0000-4000-8000-000000000002";
    prismaMock.event.create.mockResolvedValue({
      id: "ev2",
      title: "Reunión pedagógica",
      userId: "adm",
      assignedUserId: teacherId,
      user: { id: "adm", orgRole: { code: "ADMIN" } },
      assignedUser: { id: teacherId, name: "Doc", email: "t@t.com", orgRole: { code: "TEACHER" } },
    });
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send({ ...minimalEvent, title: "Reunión pedagógica", assignedUserId: teacherId });
    expect(res.status).toBe(200);
    expect(prismaMock.inAppNotification.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          userId: teacherId,
          type: "EVENT_ASSIGNED",
          actionUrl: "/me/events",
        }),
      ],
    });
  });

  it("POST /events 500 si create falla", async () => {
    prismaMock.event.create.mockRejectedValueOnce(new Error("db"));
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send(minimalEvent);
    expect(res.status).toBe(500);
  });

  it("POST /events 400 si el ciclo de la query no existe", async () => {
    prismaMock.schoolYear.findUnique.mockResolvedValueOnce(null);
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events?schoolYearId=sy-x")
      .set("Authorization", `Bearer ${tok}`)
      .send(minimalEvent);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/no encontrado/i);
  });

  it("POST /events 400 si el ciclo de la query está cerrado", async () => {
    prismaMock.schoolYear.findUnique.mockResolvedValueOnce({ id: "sy-x", status: "CLOSED" });
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events?schoolYearId=sy-x")
      .set("Authorization", `Bearer ${tok}`)
      .send(minimalEvent);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/cerrado/i);
  });

  it("POST /events resuelve courseOrientationId", async () => {
    const courseId = "00000000-0000-4000-8000-0000000000c1";
    prismaMock.courseOffering.findFirst.mockResolvedValueOnce({ id: "off-1", courseId, schoolYearId: "sy-default" });
    prismaMock.courseOrientation.findFirst.mockResolvedValueOnce({ id: "co1", orientationId: "or1", courseId });
    prismaMock.event.create.mockResolvedValue({ id: "ev1", title: "X", userId: "adm", user: {}, assignedUser: null });
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send({ ...minimalEvent, courseId, courseOrientationId: "00000000-0000-4000-8000-0000000000a1" });
    expect(res.status).toBe(200);
  });

  it("POST /events 400 si courseOrientationId no está disponible", async () => {
    const courseId = "00000000-0000-4000-8000-0000000000c1";
    prismaMock.courseOffering.findFirst.mockResolvedValueOnce({ id: "off-1", courseId, schoolYearId: "sy-default" });
    prismaMock.courseOrientation.findFirst.mockResolvedValueOnce(null);
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send({ ...minimalEvent, courseId, courseOrientationId: "00000000-0000-4000-8000-0000000000a1" });
    expect(res.status).toBe(400);
  });

  it("POST /events resuelve orientationId con curso", async () => {
    const courseId = "00000000-0000-4000-8000-0000000000c1";
    prismaMock.courseOffering.findFirst.mockResolvedValueOnce({ id: "off-1", courseId, schoolYearId: "sy-default" });
    prismaMock.courseOrientation.findFirst.mockResolvedValueOnce({ id: "co1" });
    prismaMock.event.create.mockResolvedValue({ id: "ev1", title: "X", userId: "adm", user: {}, assignedUser: null });
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send({ ...minimalEvent, courseId, orientationId: "00000000-0000-4000-8000-0000000000b1" });
    expect(res.status).toBe(200);
  });

  it("POST /events 400 si la fecha y hora de inicio están en el pasado", async () => {
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send({
        ...minimalEvent,
        startDate: "2020-01-01",
        startTime: "08:00",
        endTime: "09:00",
      });
    expect(res.status).toBe(400);
    expect(String(res.body.message)).toMatch(/pasado/i);
    expect(prismaMock.event.create).not.toHaveBeenCalled();
  });

  it("POST /events 400 si hora fin <= hora inicio", async () => {
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send({ ...minimalEvent, startTime: "11:00", endTime: "10:00" });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Hora fin/i);
  });

  it("POST /events 400 si es repetitivo sin recurrenceType", async () => {
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send({ ...minimalEvent, isRecurring: true, recurrenceType: "NONE" });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/recurrenceType/i);
  });

  it("POST /events recurrente semanal infiere el día desde la fecha base", async () => {
    prismaMock.event.create.mockResolvedValue({ id: "ev1", title: "X", userId: "adm", user: {}, assignedUser: null });
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send({ ...minimalEvent, isRecurring: true, recurrenceType: "WEEKLY", daysOfWeek: [] });
    expect(res.status).toBe(200);
    const data = prismaMock.event.create.mock.calls.at(-1)?.[0].data;
    expect(data.daysOfWeek.length).toBeGreaterThan(0);
  });

  it("POST /events 400 si recurrenceEnd es anterior a la fecha base", async () => {
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send({ ...minimalEvent, isRecurring: true, recurrenceType: "WEEKLY", daysOfWeek: [1], recurrenceEnd: "2025-12-01" });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/recurrenceEnd/i);
  });

  it("POST /events resuelve asignatura activa en el curso", async () => {
    const courseId = "00000000-0000-4000-8000-0000000000c1";
    const subjectId = "00000000-0000-4000-8000-0000000000d1";
    prismaMock.courseOffering.findFirst.mockResolvedValueOnce({ id: "off-1", courseId, schoolYearId: "sy-default" });
    prismaMock.courseOffering.findUnique.mockResolvedValueOnce({ schoolYearId: "sy-default", course: { level: "CICLO_BASICO" } });
    prismaMock.subject.findFirst.mockResolvedValueOnce({
      id: subjectId,
      courseId,
      courseAssignments: [
        { associationType: "DIRECT", level: "CICLO_BASICO", courseId, orientationId: null, schoolYearId: "sy-default", isActive: true, isOffered: true, visibleInFilters: true },
      ],
    });
    prismaMock.event.create.mockResolvedValue({ id: "ev1", title: "X", userId: "adm", user: {}, assignedUser: null });
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .post("/events")
      .set("Authorization", `Bearer ${tok}`)
      .send({ ...minimalEvent, courseId, subjectId });
    expect(res.status).toBe(200);
  });

  it("PUT /events/:id valida asignatura contra el curso", async () => {
    const courseId = "00000000-0000-4000-8000-0000000000c0";
    const subjectId = "00000000-0000-4000-8000-0000000000d2";
    prismaMock.event.findUnique.mockResolvedValue({
      id: "e1",
      userId: "u1",
      assignedUserId: null,
      schoolYearId: "sy-2025",
      courseOfferingId: "off-1",
      courseOffering: { courseId },
      orientationId: null,
      courseOrientationId: null,
      subjectId: null,
      _count: { attendances: 0 },
      startDate: new Date("2025-12-15T13:00:00.000Z"),
      startTime: new Date("2025-12-15T13:00:00.000Z"),
      endTime: new Date("2025-12-15T14:00:00.000Z"),
      isRecurring: false,
      recurrenceType: "NONE",
      recurrenceEnd: null,
      daysOfWeek: [],
      status: "SCHEDULED",
    });
    prismaMock.courseOffering.findUnique.mockResolvedValueOnce({ schoolYearId: "sy-2025", course: { level: "CICLO_BASICO" } });
    prismaMock.subject.findFirst.mockResolvedValueOnce({
      id: subjectId,
      courseId,
      courseAssignments: [
        { associationType: "DIRECT", level: "CICLO_BASICO", courseId, orientationId: null, schoolYearId: "sy-2025", isActive: true, isOffered: true, visibleInFilters: true },
      ],
    });
    prismaMock.event.update.mockResolvedValue({ id: "e1" });
    const tok = editorTok();
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${tok}`)
      .send({ subjectId });
    expect(res.status).toBe(200);
  });

  it("PUT /events/:id 400 si la asignatura no pertenece al curso", async () => {
    const courseId = "00000000-0000-4000-8000-0000000000c0";
    prismaMock.event.findUnique.mockResolvedValue({
      id: "e1",
      userId: "u1",
      assignedUserId: null,
      schoolYearId: "sy-2025",
      courseOfferingId: "off-1",
      courseOffering: { courseId },
      orientationId: null,
      courseOrientationId: null,
      subjectId: null,
      _count: { attendances: 0 },
      startDate: new Date("2025-12-15T13:00:00.000Z"),
      startTime: new Date("2025-12-15T13:00:00.000Z"),
      endTime: new Date("2025-12-15T14:00:00.000Z"),
      isRecurring: false,
      recurrenceType: "NONE",
      recurrenceEnd: null,
      daysOfWeek: [],
      status: "SCHEDULED",
    });
    prismaMock.courseOffering.findUnique.mockResolvedValueOnce({ schoolYearId: "sy-2025", course: { level: "CICLO_BASICO" } });
    prismaMock.subject.findFirst.mockResolvedValueOnce(null);
    const tok = editorTok();
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${tok}`)
      .send({ subjectId: "00000000-0000-4000-8000-0000000000d2" });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Asignatura/i);
  });

  it("GET /events/my-events expande lista", async () => {
    prismaMock.event.findMany.mockResolvedValue([
      {
        id: "e1",
        isRecurring: false,
        daysOfWeek: [],
        startDate: iso,
        user: {},
        assignedUser: null,
        _count: { attendances: 0 },
      },
    ]);
    const tok = signAccessToken({ sub: "u1", email: "u@u.com", role: "TEACHER" });
    const res = await request(app())
      .get("/events/my-events")
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it("GET /events/my-events aplica filtros de tipo y status", async () => {
    prismaMock.event.findMany.mockResolvedValue([]);
    const tok = signAccessToken({ sub: "u1", email: "u@u.com", role: "TEACHER" });
    const res = await request(app())
      .get("/events/my-events?type=CLASE&status=SCHEDULED")
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(200);
    const where = prismaMock.event.findMany.mock.calls[0][0].where;
    expect(where.type).toBe("CLASE");
    expect(where.status).toBe("SCHEDULED");
    expect(where.schoolYearId).toBe("sy-default");
  });

  it("GET /events/my-events aplica filtro courseId", async () => {
    prismaMock.event.findMany.mockResolvedValue([]);
    const cid = "00000000-0000-4000-8000-0000000000c1";
    const tok = signAccessToken({ sub: "u1", email: "u@u.com", role: "TEACHER" });
    const res = await request(app())
      .get(`/events/my-events?courseId=${cid}`)
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(200);
    const where = prismaMock.event.findMany.mock.calls[0][0].where;
    expect(where.courseOffering.courseId).toBe(cid);
  });

  it("GET /events/my-events incluye suplencias y filtra por rango", async () => {
    prismaMock.event.findMany.mockResolvedValue([]);
    prismaMock.substitution.findMany.mockResolvedValueOnce([
      {
        date: new Date("2025-12-16T00:00:00.000Z"),
        startTime: new Date("2025-12-16T13:00:00.000Z"),
        endTime: new Date("2025-12-16T14:00:00.000Z"),
        event: {
          id: "ev-sup",
          title: "Clase cubierta",
          startDate: new Date("2025-12-16T13:00:00.000Z"),
          user: {},
          assignedUser: null,
        },
      },
    ]);
    const tok = signAccessToken({ sub: "u1", email: "u@u.com", role: "TEACHER" });
    const res = await request(app())
      .get("/events/my-events?startDate=2025-12-15&endDate=2025-12-20&type=CLASE")
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(200);
    expect(res.body.some((e: { isSubstitution?: boolean }) => e.isSubstitution)).toBe(true);
  });

  it("GET /events/my-events 500 si falla la consulta", async () => {
    prismaMock.event.findMany.mockRejectedValueOnce(new Error("db"));
    const tok = signAccessToken({ sub: "u1", email: "u@u.com", role: "TEACHER" });
    const res = await request(app())
      .get("/events/my-events")
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(500);
  });

  it("GET /events/my-events admite courseId repetido en la query", async () => {
    prismaMock.event.findMany.mockResolvedValue([]);
    const cid = "00000000-0000-4000-8000-0000000000c1";
    const tok = signAccessToken({ sub: "u1", email: "u@u.com", role: "TEACHER" });
    const res = await request(app())
      .get(`/events/my-events?courseId=${cid}&courseId=${cid}`)
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(200);
  });

  it("GET /events/all con allYears y filtros de usuario", async () => {
    prismaMock.event.count.mockResolvedValue(0);
    prismaMock.event.findMany.mockResolvedValue([]);
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .get("/events/all?allYears=1&userId=u1&assignedUserId=u2")
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(200);
    const where = prismaMock.event.findMany.mock.calls[0][0].where;
    expect(where.userId).toBe("u1");
    expect(where.assignedUserId).toBe("u2");
    expect(where.schoolYearId).toBeUndefined();
  });

  it("GET /events/all tolera fallo al marcar vencidos", async () => {
    prismaMock.event.updateMany.mockRejectedValueOnce(new Error("db"));
    prismaMock.event.count.mockResolvedValue(0);
    prismaMock.event.findMany.mockResolvedValue([]);
    const tok = signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .get("/events/all")
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(200);
  });

  it("GET /events/all ADMIN", async () => {
    prismaMock.event.count.mockResolvedValue(1);
    prismaMock.event.findMany.mockResolvedValue([]);
    const tok = signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });
    const res = await request(app()).get("/events/all").set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
  });

  it("GET /events/all aplica filtros", async () => {
    prismaMock.event.count.mockResolvedValue(0);
    prismaMock.event.findMany.mockResolvedValue([]);
    const tok = signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .get("/events/all?userId=u1&assignedUserId=u2&type=CLASE&status=SCHEDULED&startDate=2025-01-01T00:00:00.000Z&endDate=2025-01-31T00:00:00.000Z")
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(200);
    const where = prismaMock.event.findMany.mock.calls[0][0].where;
    expect(where.userId).toBe("u1");
    expect(where.assignedUserId).toBe("u2");
    expect(where.type).toBe("CLASE");
    expect(where.status).toBe("SCHEDULED");
    expect(where.AND[0].OR[0].startDate.gte).toBeInstanceOf(Date);
    expect(where.AND[0].OR[0].startDate.lte).toBeInstanceOf(Date);
    expect(where.AND[0].OR[1].startDate.lte).toBeInstanceOf(Date);
    expect(where.AND[0].OR[1].OR[1].recurrenceEnd.gte).toBeInstanceOf(Date);
    expect(where.schoolYearId).toBe("sy-default");
  });

  it("GET /events/all expande recurrentes y devuelve la próxima instancia del rango", async () => {
    prismaMock.event.count.mockResolvedValue(1);
    prismaMock.event.findMany.mockResolvedValue([
      {
        id: "rec-1",
        title: "Sociología",
        type: "CLASE",
        status: "SCHEDULED",
        isRecurring: true,
        recurrenceType: "WEEKLY",
        recurrenceEnd: new Date("2026-06-30T23:59:59.000Z"),
        daysOfWeek: [1],
        startDate: new Date("2026-03-03T00:00:00.000Z"),
        startTime: new Date("2026-03-03T10:00:00.000Z"),
        endTime: new Date("2026-03-03T11:30:00.000Z"),
        user: {},
        assignedUser: null,
        childEvents: [],
        _count: { attendances: 0 },
      },
    ]);
    const tok = signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });
    const rangeStart = "2026-05-23T12:00:00.000Z";
    const res = await request(app())
      .get(`/events/all?startDate=${rangeStart}&endDate=2026-05-30T12:00:00.000Z&status=SCHEDULED`)
      .set("Authorization", `Bearer ${tok}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].id).toContain("rec-1_");
    expect(new Date(res.body.data[0].startDate).getTime()).toBeGreaterThanOrEqual(new Date(rangeStart).getTime());
    expect(res.body.data[0].startDate).not.toContain("2026-03-03");
  });

  it("GET /events/all aplica filtro courseId", async () => {
    prismaMock.event.count.mockResolvedValue(0);
    prismaMock.event.findMany.mockResolvedValue([]);
    const cid = "00000000-0000-4000-8000-0000000000c2";
    const tok = signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .get(`/events/all?courseId=${cid}`)
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(200);
    const where = prismaMock.event.findMany.mock.calls[0][0].where;
    expect(where.courseOffering.courseId).toBe(cid);
  });

  it("GET /events/all 500 si falla prisma", async () => {
    prismaMock.event.count.mockRejectedValueOnce(new Error("db"));
    const tok = signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });
    const res = await request(app()).get("/events/all").set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(500);
  });

  it("GET /events/:id 500 si falla findUnique", async () => {
    prismaMock.event.findUnique.mockRejectedValueOnce(new Error("db"));
    const tok = signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .get("/events/00000000-0000-4000-8000-000000000099")
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(500);
  });

  it("GET /events/:id 404", async () => {
    prismaMock.event.findUnique.mockResolvedValue(null);
    const tok = signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .get("/events/00000000-0000-4000-8000-000000000099")
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(404);
  });

  it("GET /events/:id 403 sin permiso", async () => {
    prismaMock.event.findUnique.mockResolvedValue({
      id: "e1",
      userId: "other",
      assignedUserId: null,
      user: {},
      assignedUser: null,
      attendances: [],
    });
    const tok = signAccessToken({ sub: "u1", email: "u@u.com", role: "TEACHER" });
    const res = await request(app())
      .get("/events/00000000-0000-4000-8000-000000000099")
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(403);
  });

  it("GET /events/:id devuelve evento cuando el usuario asignado tiene permiso", async () => {
    prismaMock.event.findUnique.mockResolvedValue({
      id: "e1",
      userId: "other",
      assignedUserId: "u1",
      user: {},
      assignedUser: {},
      attendances: [],
    });
    const tok = signAccessToken({ sub: "u1", email: "u@u.com", role: "TEACHER" });
    const res = await request(app())
      .get("/events/00000000-0000-4000-8000-000000000099")
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe("e1");
  });

  it("PUT /events/:id reemplazo histórico copia los campos enviados", async () => {
    prismaMock.event.findUnique.mockResolvedValue({
      id: "e1",
      title: "Clase vieja",
      description: "desc vieja",
      type: "CLASE",
      userId: "u1",
      assignedUserId: null,
      location: "Aula 1",
      schoolYearId: "sy-2025",
      courseOfferingId: "off-1",
      courseOffering: { courseId: "00000000-0000-4000-8000-0000000000c0" },
      orientationId: null,
      courseOrientationId: null,
      subjectId: null,
      _count: { attendances: 1 },
      startDate: futureEventStart,
      startTime: futureEventStart,
      endTime: futureEventEnd,
      isRecurring: true,
      recurrenceType: "WEEKLY",
      recurrenceEnd: null,
      daysOfWeek: [1],
      status: "SCHEDULED",
    });
    prismaMock.event.create.mockResolvedValueOnce({ id: "e2", title: "Clase nueva", assignedUserId: "00000000-0000-4000-8000-000000000099", user: {}, assignedUser: null });
    prismaMock.event.update.mockResolvedValueOnce({ id: "e1", status: "CANCELLED" });
    const tok = editorTok();
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${tok}`)
      .send({
        title: "Clase nueva",
        description: "desc nueva",
        type: "CLASE",
        assignedUserId: "00000000-0000-4000-8000-000000000099",
        startDate: "2099-06-16",
        startTime: "09:00",
        endTime: "10:00",
        isRecurring: true,
        recurrenceType: "WEEKLY",
        daysOfWeek: [2],
        recurrenceEnd: "2026-06-10",
      });
    expect(res.status).toBe(200);
    expect(res.body.historicalReplacement).toBe(true);
    expect(prismaMock.event.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ title: "Clase nueva", type: "CLASE" }) }),
    );
  });

  it("GET /events/:id ADMIN devuelve evento con relaciones expandidas", async () => {
    prismaMock.event.findUnique.mockResolvedValue({
      id: "e1",
      title: "Clase",
      userId: "u9",
      assignedUserId: "u8",
      courseOffering: { id: "off-1", courseId: "c1", course: { id: "c1", name: "1A", code: "1A" } },
      user: { id: "u9", name: "Dueño", email: "d@d.com", orgRole: { code: "TEACHER" } },
      assignedUser: { id: "u8", name: "Asignado", email: "a@a.com", orgRole: { code: "STAFF" } },
      attendances: [
        { id: "att-1", user: { id: "u8", name: "Asignado", email: "a@a.com", orgRole: { code: "STAFF" } } },
      ],
    });
    const tok = signAccessToken({ sub: "adm", email: "adm@a.com", role: "ADMIN" });
    const res = await request(app())
      .get("/events/e1")
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(200);
    expect(res.body.courseId).toBe("c1");
    expect(res.body.user.role).toBe("TEACHER");
    expect(res.body.assignedUser.role).toBe("STAFF");
  });

  it("PUT /events/:id 400 con body inválido", async () => {
    const tok = signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${tok}`)
      .send({ title: "" });
    expect(res.status).toBe(400);
  });

  it("PUT /events/:id 404 si no existe", async () => {
    prismaMock.event.findUnique.mockResolvedValue(null);
    const tok = signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${tok}`)
      .send({ title: "Nuevo" });
    expect(res.status).toBe(404);
  });

  it("PUT /events/:id 403 sin permisos", async () => {
    prismaMock.event.findUnique.mockResolvedValue({
      userId: "other",
      assignedUserId: "another",
    });
    const tok = editorTok();
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${tok}`)
      .send({ title: "Nuevo" });
    expect(res.status).toBe(403);
  });

  it("PUT /events/:id 400 si se mueve el inicio al pasado", async () => {
    const futureStart = new Date("2099-06-15T13:00:00.000Z");
    prismaMock.event.findUnique.mockResolvedValue({
      userId: "u1",
      assignedUserId: null,
      startDate: futureStart,
      startTime: futureStart,
      endTime: new Date("2099-06-15T14:00:00.000Z"),
      isRecurring: false,
      recurrenceType: "NONE",
      recurrenceEnd: null,
      daysOfWeek: [],
      status: "SCHEDULED",
      schoolYearId: "sy-default",
      courseOfferingId: null,
      courseOffering: null,
      orientationId: null,
      courseOrientationId: null,
      subjectId: null,
      _count: { attendances: 0 },
    });
    const tok = editorTok();
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${tok}`)
      .send({
        startDate: "2020-01-01",
        startTime: "08:00",
        endTime: "09:00",
      });
    expect(res.status).toBe(400);
    expect(String(res.body.message)).toMatch(/pasado/i);
    expect(prismaMock.event.update).not.toHaveBeenCalled();
  });

  it("PUT /events/:id actualiza fechas y payload", async () => {
    const futureStart = new Date("2099-06-15T13:00:00.000Z");
    prismaMock.event.findUnique.mockResolvedValue({
      userId: "u1",
      assignedUserId: null,
      startDate: futureStart,
      startTime: futureStart,
      endTime: new Date("2099-06-15T14:00:00.000Z"),
      isRecurring: false,
      recurrenceType: "NONE",
      recurrenceEnd: null,
      daysOfWeek: [],
      status: "SCHEDULED",
      schoolYearId: "sy-default",
      courseOfferingId: null,
      courseOffering: null,
      orientationId: null,
      courseOrientationId: null,
      subjectId: null,
      _count: { attendances: 0 },
    });
    prismaMock.event.update.mockResolvedValue({ id: "e1", title: "Nuevo" });
    const tok = editorTok();
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${tok}`)
      .send({ title: "Nuevo", startDate: "2099-06-16", startTime: "10:00", endTime: "11:00" });
    expect(res.status).toBe(200);
    expect(prismaMock.event.update).toHaveBeenCalled();
  });

  it("PUT /events/:id permite limpiar descripción y desasignar usuario", async () => {
    prismaMock.event.findUnique.mockResolvedValue({
      userId: "u1",
      assignedUserId: "00000000-0000-4000-8000-000000000010",
      startDate: new Date("2025-12-15T13:00:00.000Z"),
      startTime: new Date("2025-12-15T13:00:00.000Z"),
      endTime: new Date("2025-12-15T14:00:00.000Z"),
      isRecurring: false,
      recurrenceType: "NONE",
      recurrenceEnd: null,
      daysOfWeek: [],
      status: "SCHEDULED",
    });
    prismaMock.event.update.mockResolvedValue({ id: "e1", description: null, assignedUserId: null });
    const tok = editorTok();

    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${tok}`)
      .send({ description: "", assignedUserId: "" });

    expect(res.status).toBe(200);
    expect(prismaMock.event.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          description: null,
          assignedUserId: null,
        }),
      }),
    );
  });

  it("PUT /events/:id reemplaza logicamente al mover de ciclo si tiene asistencias", async () => {
    const courseId = "00000000-0000-4000-8000-0000000000c1";
    prismaMock.event.findUnique.mockResolvedValue({
      id: "e1",
      title: "Clase",
      description: null,
      type: "CLASE",
      userId: "u1",
      assignedUserId: null,
      location: null,
      schoolYearId: "sy-2025",
      courseOfferingId: "off-old",
      courseOffering: { courseId: "00000000-0000-4000-8000-0000000000c0" },
      subjectId: null,
      _count: { attendances: 1 },
      startDate: new Date("2025-12-15T13:00:00.000Z"),
      startTime: new Date("2025-12-15T13:00:00.000Z"),
      endTime: new Date("2025-12-15T14:00:00.000Z"),
      isRecurring: false,
      recurrenceType: "NONE",
      recurrenceEnd: null,
      daysOfWeek: [],
      status: "SCHEDULED",
    });
    prismaMock.event.create.mockResolvedValueOnce({ id: "e2", title: "Clase", assignedUserId: null });
    prismaMock.event.update.mockResolvedValueOnce({ id: "e1", status: "CANCELLED" });
    prismaMock.courseOffering.findFirst.mockResolvedValueOnce({
      id: "off-new",
      courseId,
      schoolYearId: "sy-2026",
    });
    const tok = editorTok();

    const res = await request(app())
      .put(`/events/e1?schoolYearId=sy-2026`)
      .set("Authorization", `Bearer ${tok}`)
      .send({ courseId });

    expect(res.status).toBe(200);
    expect(res.body.historicalReplacement).toBe(true);
    expect(res.body.replacedEventId).toBe("e1");
    expect(prismaMock.event.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ schoolYearId: "sy-2026", courseOfferingId: "off-new" }),
      }),
    );
    // Versionado: la versión vieja se cierra (effectiveUntil) y apunta a la nueva (supersededById).
    expect(prismaMock.event.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "e1" },
        data: expect.objectContaining({ supersededById: "e2" }),
      }),
    );
  });

  it("PUT /events/:id reemplaza logicamente al cambiar horario si tiene asistencias", async () => {
    prismaMock.event.findUnique.mockResolvedValue({
      id: "e1",
      title: "Clase",
      description: null,
      type: "CLASE",
      userId: "u1",
      assignedUserId: null,
      location: null,
      schoolYearId: "sy-2026",
      courseOfferingId: null,
      courseOffering: null,
      subjectId: null,
      _count: { attendances: 1 },
      startDate: futureEventStart,
      startTime: futureEventStart,
      endTime: futureEventEnd,
      isRecurring: false,
      recurrenceType: "NONE",
      recurrenceEnd: null,
      daysOfWeek: [],
      status: "SCHEDULED",
    });
    prismaMock.event.create.mockResolvedValueOnce({ id: "e2", title: "Clase", assignedUserId: null });
    prismaMock.event.update.mockResolvedValueOnce({ id: "e1", status: "CANCELLED" });
    const tok = editorTok();

    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${tok}`)
      .send({ startTime: "10:30" });

    expect(res.status).toBe(200);
    expect(res.body.historicalReplacement).toBe(true);
    expect(prismaMock.event.create).toHaveBeenCalled();
    expect(prismaMock.event.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "e1" },
        data: expect.objectContaining({ supersededById: "e2" }),
      }),
    );
  });

  it("PUT /events/:id permite editar texto si tiene asistencias", async () => {
    prismaMock.event.findUnique.mockResolvedValue({
      userId: "u1",
      assignedUserId: null,
      schoolYearId: "sy-2026",
      courseOfferingId: null,
      courseOffering: null,
      subjectId: null,
      _count: { attendances: 1 },
      startDate: new Date("2025-12-15T10:00:00.000Z"),
      startTime: new Date("2025-12-15T10:00:00.000Z"),
      endTime: new Date("2025-12-15T11:00:00.000Z"),
      isRecurring: false,
      recurrenceType: "NONE",
      recurrenceEnd: null,
      daysOfWeek: [],
      status: "SCHEDULED",
    });
    prismaMock.event.update.mockResolvedValue({ id: "e1", title: "Titulo corregido" });
    const tok = editorTok();

    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${tok}`)
      .send({ title: "Titulo corregido", description: "Nota" });

    expect(res.status).toBe(200);
    expect(prismaMock.event.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ title: "Titulo corregido", description: "Nota" }),
      }),
    );
  });

  it("PUT /events/:id 500 si update falla", async () => {
    prismaMock.event.findUnique.mockResolvedValue({
      userId: "u1",
      assignedUserId: null,
    });
    prismaMock.event.update.mockRejectedValueOnce(new Error("db"));
    const tok = editorTok();
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${tok}`)
      .send({ title: "Nuevo" });
    expect(res.status).toBe(500);
  });

  const existingForPut = (extra: Record<string, unknown> = {}) => ({
    id: "e1",
    title: "Clase",
    description: null,
    type: "CLASE",
    userId: "u1",
    assignedUserId: null,
    location: null,
    schoolYearId: "sy-2025",
    courseOfferingId: "off-1",
    courseOffering: { courseId: "00000000-0000-4000-8000-0000000000c0" },
    orientationId: null,
    courseOrientationId: null,
    subjectId: null,
    _count: { attendances: 0 },
    startDate: new Date("2025-12-15T13:00:00.000Z"),
    startTime: new Date("2025-12-15T13:00:00.000Z"),
    endTime: new Date("2025-12-15T14:00:00.000Z"),
    isRecurring: false,
    recurrenceType: "NONE",
    recurrenceEnd: null,
    daysOfWeek: [],
    status: "SCHEDULED",
    ...extra,
  });
  const putTok = () => editorTok();

  it("PUT /events/:id resuelve courseOrientationId válido", async () => {
    prismaMock.event.findUnique.mockResolvedValue(existingForPut());
    prismaMock.courseOrientation.findFirst.mockResolvedValueOnce({ id: "co1", orientationId: "or1" });
    prismaMock.event.update.mockResolvedValue({ id: "e1" });
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${putTok()}`)
      .send({ courseOrientationId: "00000000-0000-4000-8000-0000000000a1" });
    expect(res.status).toBe(200);
    expect(prismaMock.event.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ courseOrientationId: "co1", orientationId: "or1" }) }),
    );
  });

  it("PUT /events/:id 400 si la courseOrientationId no está disponible", async () => {
    prismaMock.event.findUnique.mockResolvedValue(existingForPut());
    prismaMock.courseOrientation.findFirst.mockResolvedValueOnce(null);
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${putTok()}`)
      .send({ courseOrientationId: "00000000-0000-4000-8000-0000000000a1" });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Orientación no disponible/i);
  });

  it("PUT /events/:id limpia la orientación con courseOrientationId null", async () => {
    prismaMock.event.findUnique.mockResolvedValue(existingForPut({ courseOrientationId: "co-old" }));
    prismaMock.event.update.mockResolvedValue({ id: "e1" });
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${putTok()}`)
      .send({ courseOrientationId: null });
    expect(res.status).toBe(200);
    expect(prismaMock.event.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ courseOrientationId: null }) }),
    );
  });

  it("PUT /events/:id resuelve orientationId válido para el curso", async () => {
    prismaMock.event.findUnique.mockResolvedValue(existingForPut());
    prismaMock.courseOrientation.findFirst.mockResolvedValueOnce({ id: "co1" });
    prismaMock.event.update.mockResolvedValue({ id: "e1" });
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${putTok()}`)
      .send({ orientationId: "00000000-0000-4000-8000-0000000000b1" });
    expect(res.status).toBe(200);
  });

  it("PUT /events/:id 400 si la orientationId no está disponible", async () => {
    prismaMock.event.findUnique.mockResolvedValue(existingForPut());
    prismaMock.courseOrientation.findFirst.mockResolvedValueOnce(null);
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${putTok()}`)
      .send({ orientationId: "00000000-0000-4000-8000-0000000000b1" });
    expect(res.status).toBe(400);
  });

  it("PUT /events/:id 400 si orientationId sin curso resuelto", async () => {
    prismaMock.event.findUnique.mockResolvedValue(
      existingForPut({ courseOfferingId: null, courseOffering: null }),
    );
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${putTok()}`)
      .send({ orientationId: "00000000-0000-4000-8000-0000000000b1" });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/requiere curso/i);
  });

  it("PUT /events/:id 400 si subjectId sin curso asociado", async () => {
    prismaMock.event.findUnique.mockResolvedValue(
      existingForPut({ courseOfferingId: null, courseOffering: null }),
    );
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${putTok()}`)
      .send({ subjectId: "00000000-0000-4000-8000-0000000000d1" });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Seleccioná un curso/i);
  });

  it("PUT /events/:id limpia curso, asignatura y orientación con courseId null", async () => {
    prismaMock.event.findUnique.mockResolvedValue(
      existingForPut({ subjectId: "s-old", orientationId: "or-old" }),
    );
    prismaMock.event.update.mockResolvedValue({ id: "e1" });
    const res = await request(app())
      .put("/events/e1")
      .set("Authorization", `Bearer ${putTok()}`)
      .send({ courseId: null });
    expect(res.status).toBe(200);
    expect(prismaMock.event.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ subjectId: null, orientationId: null, courseOrientationId: null }),
      }),
    );
  });

  it("PUT /events/:id/cancel 404 si no existe", async () => {
    prismaMock.event.findUnique.mockResolvedValue(null);
    const tok = editorTok();
    const res = await request(app())
      .put("/events/e1/cancel")
      .set("Authorization", `Bearer ${tok}`)
      .send({});
    expect(res.status).toBe(404);
  });

  it("PUT /events/:id/cancel 403 si no tiene permisos", async () => {
    prismaMock.event.findUnique.mockResolvedValue({
      userId: "other",
      assignedUserId: null,
      status: "SCHEDULED",
      description: "Desc",
    });
    const tok = editorTok();
    const res = await request(app())
      .put("/events/e1/cancel")
      .set("Authorization", `Bearer ${tok}`)
      .send({ reason: "No va" });
    expect(res.status).toBe(403);
  });

  it("PUT /events/:id/cancel agrega motivo al description", async () => {
    prismaMock.event.findUnique.mockResolvedValue({
      userId: "u1",
      assignedUserId: null,
      status: "SCHEDULED",
      description: "Desc",
    });
    prismaMock.event.update.mockResolvedValue({ id: "e1", status: "CANCELLED" });
    const tok = editorTok();
    const res = await request(app())
      .put("/events/e1/cancel")
      .set("Authorization", `Bearer ${tok}`)
      .send({ reason: "No va" });
    expect(res.status).toBe(200);
    expect(prismaMock.event.update).toHaveBeenCalled();
  });

  it("PUT /events/:id/cancel conserva description si no hay motivo", async () => {
    prismaMock.event.findUnique.mockResolvedValue({
      userId: "u1",
      assignedUserId: null,
      status: "SCHEDULED",
      description: "Desc",
    });
    prismaMock.event.update.mockResolvedValue({ id: "e1", status: "CANCELLED", description: "Desc" });
    const tok = editorTok();
    const res = await request(app())
      .put("/events/e1/cancel")
      .set("Authorization", `Bearer ${tok}`)
      .send({});
    expect(res.status).toBe(200);
    expect(prismaMock.event.update.mock.calls[0][0].data.description).toBe("Desc");
  });

  it("PUT /events/:id/cancel 500 si update falla", async () => {
    prismaMock.event.findUnique.mockResolvedValue({
      userId: "u1",
      assignedUserId: null,
      status: "SCHEDULED",
      description: "Desc",
    });
    prismaMock.event.update.mockRejectedValueOnce(new Error("db"));
    const tok = editorTok();
    const res = await request(app())
      .put("/events/e1/cancel")
      .set("Authorization", `Bearer ${tok}`)
      .send({ reason: "No va" });
    expect(res.status).toBe(500);
  });

  it("DELETE /events/:id maneja errores internos", async () => {
    prismaMock.event.findUnique.mockResolvedValueOnce({
      id: "e1",
      title: "Evento",
      status: "SCHEDULED",
      description: null,
    });
    prismaMock.event.update.mockRejectedValueOnce(new Error("db"));
    const tok = signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .delete("/events/e1")
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(500);
  });

  it("DELETE /events/:id responde 404 si no existe", async () => {
    prismaMock.event.findUnique.mockResolvedValueOnce(null);
    const tok = signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .delete("/events/e1")
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(404);
    expect(res.body.message).toMatch(/no encontrado/i);
  });

  it("PUT /events/:id/cancel ya cancelado 400", async () => {
    prismaMock.event.findUnique.mockResolvedValue({
      userId: "u1",
      assignedUserId: null,
      status: "CANCELLED",
      description: "",
    });
    const tok = editorTok();
    const res = await request(app())
      .put("/events/e1/cancel")
      .set("Authorization", `Bearer ${tok}`)
      .send({});
    expect(res.status).toBe(400);
  });

  it("DELETE /events/:id ADMIN", async () => {
    prismaMock.event.findUnique.mockResolvedValueOnce({
      id: "e1",
      title: "Evento",
      status: "SCHEDULED",
      description: "Desc",
    });
    prismaMock.event.update.mockResolvedValueOnce({ id: "e1", status: "CANCELLED" });
    const tok = signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });
    const res = await request(app())
      .delete("/events/e1")
      .set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(200);
    expect(res.body.softDeleted).toBe(true);
    expect(prismaMock.event.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "CANCELLED",
          description: expect.stringContaining("[Eliminado logicamente]"),
        }),
      }),
    );
    expect(prismaMock.event.delete).not.toHaveBeenCalled();
  });

  it("DELETE /events/:id se audita como eliminación, no como alta", async () => {
    prismaMock.event.findUnique.mockResolvedValueOnce({ id: "e1", title: "Evento", status: "SCHEDULED", description: null });
    prismaMock.event.update.mockResolvedValueOnce({ id: "e1", status: "CANCELLED" });
    const tok = signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });
    await request(app()).delete("/events/e1").set("Authorization", `Bearer ${tok}`);

    const actions = prismaMock.auditLog.create.mock.calls.map((call: any[]) => call[0].data.action);
    expect(actions).toContain("EVENT_DELETED");
    expect(actions).not.toContain("EVENT_CREATED");
  });

  it("PUT /events/:id/cancel queda en la auditoría", async () => {
    prismaMock.event.findUnique.mockResolvedValue({ userId: "u1", assignedUserId: null, status: "SCHEDULED", description: "", startDate: futureEventStart, startTime: futureEventStart });
    prismaMock.event.update.mockResolvedValue({ id: "e1", title: "Matemática", status: "CANCELLED" });
    const tok = editorTok();
    await request(app()).put("/events/e1/cancel").set("Authorization", `Bearer ${tok}`).send({ reason: "Paro" });

    expect(prismaMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "EVENT_CANCELLED",
          entityId: "e1",
          metadata: { title: "Matemática", reason: "Paro", removal: { mode: "CANCEL", endsOn: null, pastOccurrences: 0 } },
        }),
      }),
    );
  });

  it("DELETE /events/purge-all no existe fuera del entorno de pruebas", async () => {
    const previous = process.env.ALLOW_ADMIN_TESTING_TOOLS;
    process.env.ALLOW_ADMIN_TESTING_TOOLS = "0";
    try {
      const tok = signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });
      const res = await request(app()).delete("/events/purge-all").set("Authorization", `Bearer ${tok}`);
      expect(res.status).toBe(403);
    } finally {
      if (previous === undefined) delete process.env.ALLOW_ADMIN_TESTING_TOOLS;
      else process.env.ALLOW_ADMIN_TESTING_TOOLS = previous;
    }
  });

  describe("POST /events/import", () => {
    beforeEach(() => {
      // Aísla del estado dejado por otros tests: mockReset limpia también la cola "once"
      // (clearAllMocks no lo hace), evitando fugas de mockResolvedValueOnce previas.
      for (const m of [
        prismaMock.schoolYear.findUnique,
        prismaMock.user.findFirst,
        prismaMock.course.findFirst,
        prismaMock.courseOffering.findFirst,
        prismaMock.courseOffering.findUnique,
        prismaMock.courseOrientation.findFirst,
        prismaMock.subject.findMany,
        prismaMock.subject.findFirst,
        prismaMock.event.create,
      ]) {
        m.mockReset();
      }
      isYmdWithinSchoolYearMock.mockReturnValue(true);
      prismaMock.schoolYear.findUnique.mockResolvedValue(null);
      prismaMock.user.findFirst.mockResolvedValue(null);
      prismaMock.course.findFirst.mockResolvedValue(null);
      prismaMock.courseOffering.findFirst.mockResolvedValue(null);
      prismaMock.courseOffering.findUnique.mockResolvedValue(null);
      prismaMock.courseOrientation.findFirst.mockResolvedValue(null);
      prismaMock.subject.findMany.mockResolvedValue([]);
      prismaMock.event.create.mockResolvedValue({ id: "ev-x", title: "X" });
    });
    const adminTok = () => signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" });
    const row = (over: Record<string, unknown> = {}) => ({
      titulo: "Reunión importada",
      tipo: "REUNION",
      fecha: "2026-05-10",
      hora_inicio: "10:00",
      hora_fin: "11:00",
      ...over,
    });

    it("400 si el body no valida (rows vacío)", async () => {
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [] });
      expect(res.status).toBe(400);
    });

    it("400 si el ciclo lectivo de la query no existe", async () => {
      prismaMock.schoolYear.findUnique.mockResolvedValueOnce(null);
      const res = await request(app())
        .post("/events/import?schoolYearId=sy-x")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [row()] });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/no encontrado/i);
    });

    it("400 si el ciclo lectivo está cerrado", async () => {
      prismaMock.schoolYear.findUnique.mockResolvedValueOnce({ id: "sy-x", status: "CLOSED" });
      const res = await request(app())
        .post("/events/import?schoolYearId=sy-x")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [row()] });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/cerrado/i);
    });

    it("400 acumulando errores de fila (falta título, hora inválida)", async () => {
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [{ tipo: "REUNION", fecha: "2026-05-10", hora_inicio: "x", hora_fin: "11:00" }] });
      expect(res.status).toBe(400);
      expect(res.body.errors).toHaveLength(1);
      expect(res.body.errors[0].message).toMatch(/titulo|hora_inicio/i);
    });

    it("400 si hora_fin <= hora_inicio", async () => {
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [row({ hora_inicio: "11:00", hora_fin: "10:00" })] });
      expect(res.status).toBe(400);
      expect(res.body.errors[0].message).toMatch(/hora_fin/i);
    });

    it("dryRun: valida sin crear", async () => {
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ dryRun: true, rows: [row()] });
      expect(res.status).toBe(200);
      expect(res.body.dryRun).toBe(true);
      expect(res.body.validCount).toBe(1);
      expect(prismaMock.event.create).not.toHaveBeenCalled();
    });

    it("201 crea los eventos válidos (incluye fila recurrente)", async () => {
      prismaMock.event.create
        .mockResolvedValueOnce({ id: "ev-1", title: "Reunión importada" })
        .mockResolvedValueOnce({ id: "ev-2", title: "Clase semanal" });
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({
          rows: [
            row(),
            row({ titulo: "Clase semanal", tipo: "CLASE", repite: "si", dias: "lunes,miercoles", fin_repeticion: "2026-06-10" }),
          ],
        });
      expect(res.status).toBe(201);
      expect(res.body.createdCount).toBe(2);
      expect(prismaMock.event.create).toHaveBeenCalledTimes(2);
    });

    it("201 acepta fecha DD/MM/YYYY y tipo 'jornada-laboral'", async () => {
      prismaMock.event.create.mockResolvedValue({ id: "ev-dd", title: "Jornada" });
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [row({ titulo: "Jornada", tipo: "jornada-laboral", fecha: "10/05/2026" })] });
      expect(res.status).toBe(201);
      expect(res.body.createdCount).toBe(1);
    });

    it("201 con fin_repeticion 'ciclo' no fija fecha de fin", async () => {
      prismaMock.event.create.mockResolvedValue({ id: "ev-c", title: "Clase" });
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [row({ tipo: "CLASE", repite: "si", dias: "lunes", fin_repeticion: "ciclo" })] });
      expect(res.status).toBe(201);
      const data = prismaMock.event.create.mock.calls.at(-1)?.[0].data;
      expect(data.recurrenceEnd).toBeNull();
    });

    it("400 si fin_repeticion no es una fecha válida", async () => {
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [row({ tipo: "CLASE", repite: "si", dias: "lunes", fin_repeticion: "basura" })] });
      expect(res.status).toBe(400);
      expect(res.body.errors[0].message).toMatch(/fin_repeticion inválido/i);
    });

    it("400 si fin_repeticion es anterior a la fecha base", async () => {
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [row({ tipo: "CLASE", repite: "si", dias: "lunes", fecha: "2026-05-10", fin_repeticion: "2026-05-01" })] });
      expect(res.status).toBe(400);
      expect(res.body.errors[0].message).toMatch(/posterior/i);
    });

    it("400 si fin_repeticion es anterior a la fecha", async () => {
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [row({ repite: "si", fin_repeticion: "2026-05-01" })] });
      expect(res.status).toBe(400);
      expect(res.body.errors[0].message).toMatch(/fin_repeticion/i);
    });

    it("500 si la transacción falla", async () => {
      prismaMock.event.create.mockRejectedValueOnce(new Error("db down"));
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [row()] });
      expect(res.status).toBe(500);
    });

    it("201 resolviendo asignado, curso y orientación", async () => {
      prismaMock.user.findFirst.mockResolvedValue({ id: "u9" });
      prismaMock.course.findFirst.mockResolvedValue({ id: "c1" });
      prismaMock.courseOffering.findFirst.mockResolvedValue({ id: "off1" });
      prismaMock.courseOrientation.findFirst.mockResolvedValue({ id: "co1", orientationId: "o1" });
      prismaMock.event.create.mockResolvedValueOnce({ id: "ev-imp", title: "Reunión importada" });
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [row({ asignado_a: "jdoe", curso: "1A", orientacion: "Científico", tipo: "CLASE" })] });
      expect(res.status).toBe(201);
      expect(res.body.createdCount).toBe(1);
    });

    it("400 si la asignatura no pertenece al alcance (resolveImportSubject)", async () => {
      prismaMock.course.findFirst.mockResolvedValue({ id: "c1" });
      prismaMock.courseOffering.findFirst.mockResolvedValue({ id: "off1" });
      prismaMock.subject.findMany.mockResolvedValue([]); // ningún candidato
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [row({ curso: "1A", asignatura: "Inexistente" })] });
      expect(res.status).toBe(400);
      expect(res.body.errors[0].message).toMatch(/asignatura no pertenece/i);
    });

    it("400 si asignado_a no existe", async () => {
      prismaMock.user.findFirst.mockResolvedValue(null);
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [row({ asignado_a: "fantasma" })] });
      expect(res.status).toBe(400);
      expect(res.body.errors[0].message).toMatch(/asignado_a no encontrado/i);
    });

    it("400 si el curso no existe/ofertado", async () => {
      prismaMock.course.findFirst.mockResolvedValue(null);
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [row({ curso: "ZZZ" })] });
      expect(res.status).toBe(400);
      expect(res.body.errors[0].message).toMatch(/curso no encontrado/i);
    });

    it("400 si la orientación no requiere curso o la asignatura no tiene curso", async () => {
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [row({ orientacion: "Científico", asignatura: "Mate" })] });
      expect(res.status).toBe(400);
      expect(res.body.errors[0].message).toMatch(/orientacion requiere curso|asignatura requiere curso/i);
    });

    it("400 si dos filas del mismo archivo se superponen para el mismo docente", async () => {
      prismaMock.user.findFirst.mockResolvedValue({ id: "u-dup" });
      prismaMock.event.findMany.mockResolvedValue([]); // sin conflictos en base
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({
          rows: [
            row({ titulo: "Clase A", tipo: "CLASE", asignado_a: "jdoe", hora_inicio: "10:00", hora_fin: "11:00" }),
            row({ titulo: "Clase B", tipo: "CLASE", asignado_a: "jdoe", hora_inicio: "10:30", hora_fin: "11:30" }),
          ],
        });
      expect(res.status).toBe(400);
      expect(res.body.errors[0].message).toMatch(/se superpone con otra fila/i);
      expect(prismaMock.event.create).not.toHaveBeenCalled();
    });

    it("400 si una fila choca con un evento ya existente del docente", async () => {
      prismaMock.user.findFirst.mockResolvedValue({ id: "u-existing" });
      prismaMock.event.findMany.mockResolvedValue([
        {
          id: "ev-existente",
          title: "Clase previa",
          type: "CLASE",
          assignedUserId: "u-existing",
          startTime: new Date("2026-05-10T13:00:00.000Z"), // 10:00 hora Uruguay
          endTime: new Date("2026-05-10T14:00:00.000Z"),
          startDate: new Date("2026-05-10T13:00:00.000Z"),
          isRecurring: false,
          daysOfWeek: [],
          effectiveFrom: null,
          effectiveUntil: null,
          recurrenceEnd: null,
          schoolYearId: "sy-default",
          courseOfferingId: null,
          courseOrientationId: null,
          revisionOf: null,
        },
      ]);
      const res = await request(app())
        .post("/events/import")
        .set("Authorization", `Bearer ${adminTok()}`)
        .send({ rows: [row({ titulo: "Clase nueva", tipo: "CLASE", asignado_a: "jdoe", hora_inicio: "10:30", hora_fin: "11:30" })] });
      expect(res.status).toBe(400);
      expect(res.body.errors[0].message).toMatch(/docente ya tiene un evento que se superpone/i);
      expect(prismaMock.event.create).not.toHaveBeenCalled();
    });
  });

  describe("excepciones por ocurrencia", () => {
    const recurringParent = {
      id: "ev-rec",
      title: "Clase semanal",
      type: "CLASE",
      status: "SCHEDULED",
      description: null,
      userId: "a",
      assignedUserId: null,
      schoolYearId: "sy-default",
      startDate: new Date("2099-06-15T13:00:00.000Z"),
      startTime: new Date("2099-06-15T13:00:00.000Z"),
      endTime: new Date("2099-06-15T14:00:00.000Z"),
      isRecurring: true,
      recurrenceType: "DAILY",
      daysOfWeek: [] as number[],
      recurrenceEnd: new Date("2099-12-31T00:00:00.000Z"),
      effectiveFrom: null,
      effectiveUntil: null,
    };
    const adminTok2 = () => signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });

    it("POST /:id/occurrences/:ymd/cancel crea una excepción CANCELLED", async () => {
      prismaMock.event.findUnique.mockResolvedValue(recurringParent);
      (prismaMock.event as any).findFirst = vi.fn().mockResolvedValue(null);
      prismaMock.event.create.mockResolvedValue({ id: "child-1" });

      const res = await request(app())
        .post("/events/ev-rec/occurrences/2099-06-20/cancel")
        .set("Authorization", `Bearer ${adminTok2()}`)
        .send({ reason: "Feriado" });

      expect(res.status).toBe(200);
      const data = prismaMock.event.create.mock.calls[0][0].data;
      expect(data.parentEventId).toBe("ev-rec");
      expect(data.status).toBe("CANCELLED");
    });

    it("POST /:id/occurrences/:ymd/cancel 400 si el evento no es recurrente", async () => {
      prismaMock.event.findUnique.mockResolvedValue({ ...recurringParent, isRecurring: false, recurrenceType: "NONE" });
      const res = await request(app())
        .post("/events/ev-rec/occurrences/2099-06-20/cancel")
        .set("Authorization", `Bearer ${adminTok2()}`)
        .send({});
      expect(res.status).toBe(400);
    });

    it("POST /:id/occurrences/:ymd/cancel 400 si no hay ocurrencia en esa fecha", async () => {
      prismaMock.event.findUnique.mockResolvedValue(recurringParent);
      const res = await request(app())
        .post("/events/ev-rec/occurrences/2099-06-10/cancel") // antes del inicio
        .set("Authorization", `Bearer ${adminTok2()}`)
        .send({});
      expect(res.status).toBe(400);
    });

    it("PUT /:id/occurrences/:ymd guarda un override de horario/título", async () => {
      prismaMock.event.findUnique.mockResolvedValue(recurringParent);
      (prismaMock.event as any).findFirst = vi.fn().mockResolvedValue(null);
      prismaMock.event.create.mockResolvedValue({ id: "child-2" });

      const res = await request(app())
        .put("/events/ev-rec/occurrences/2099-06-20")
        .set("Authorization", `Bearer ${adminTok2()}`)
        .send({ title: "Clase movida", startTime: "15:00", endTime: "16:00" });

      expect(res.status).toBe(200);
      const data = prismaMock.event.create.mock.calls[0][0].data;
      expect(data.title).toBe("Clase movida");
      expect(data.status).toBe("SCHEDULED");
    });

    it("DELETE /:id/occurrences/:ymd 404 si no hay excepción", async () => {
      prismaMock.event.findUnique.mockResolvedValue(recurringParent);
      (prismaMock.event as any).findFirst = vi.fn().mockResolvedValue(null);
      const res = await request(app())
        .delete("/events/ev-rec/occurrences/2099-06-20")
        .set("Authorization", `Bearer ${adminTok2()}`);
      expect(res.status).toBe(404);
    });
  });

  describe("GET /events/gradebook-owner", () => {
    const q = "courseId=11111111-1111-4111-8111-111111111111&subjectId=22222222-2222-4222-8222-222222222222&assignedUserId=33333333-3333-4333-8333-333333333333";
    const admin = () => signAccessToken({ sub: "admin-1", email: "a@a.com", role: "ADMIN" });

    it("dice de quién es la libreta, en el ciclo activo", async () => {
      ownerMock.mockResolvedValue({ gradeBookId: "gb-1", teacherName: "Mariana Machado", subjectName: "Biología", courseName: "7 EBI", teacherUserId: "m" });
      const res = await request(app()).get(`/events/gradebook-owner?${q}`).set("Authorization", `Bearer ${admin()}`);
      expect(res.status).toBe(200);
      expect(res.body.owner).toMatchObject({ gradeBookId: "gb-1", teacherName: "Mariana Machado" });
      expect(ownerMock).toHaveBeenCalledWith(expect.objectContaining({ schoolYearId: "sy-default", teacherUserId: "33333333-3333-4333-8333-333333333333" }));
    });

    it("400 sin curso o asignatura, y 500 sin detalle interno", async () => {
      expect((await request(app()).get("/events/gradebook-owner").set("Authorization", `Bearer ${admin()}`)).status).toBe(400);
      vi.spyOn(console, "error").mockImplementation(() => {});
      ownerMock.mockRejectedValue(new Error("relation does not exist"));
      const res = await request(app()).get(`/events/gradebook-owner?${q}`).set("Authorization", `Bearer ${admin()}`);
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: "Error interno del servidor" });
    });
  });

  describe("cancelar o eliminar una serie que ya tuvo clases", () => {
    const admin = () => signAccessToken({ sub: "a", email: "a@a.com", role: "ADMIN" });
    /** Los lunes de 10 a 11 desde enero de 2026, sin fin: hoy (jueves 17/12) ya tuvo clases. */
    const runningSeries = {
      id: "ev-s",
      title: "Matemática 3°A",
      status: "SCHEDULED",
      description: "Aula 4",
      type: "CLASE",
      userId: "a",
      assignedUserId: "t1",
      schoolYearId: "sy-2026",
      courseOfferingId: "off-1",
      orientationId: null,
      courseOrientationId: null,
      subjectId: "sub-1",
      location: null,
      endDate: null,
      isRecurring: true,
      recurrenceType: "WEEKLY",
      daysOfWeek: [1],
      startDate: new Date("2026-01-05T13:00:00.000Z"),
      startTime: new Date("2026-01-05T13:00:00.000Z"),
      endTime: new Date("2026-01-05T14:00:00.000Z"),
      recurrenceEnd: null,
      effectiveFrom: null,
      effectiveUntil: null,
      supersededById: null,
      revisionOf: null,
    };

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-17T18:00:00.000Z"));
      prismaMock.event.findUnique.mockResolvedValue(runningSeries);
      prismaMock.event.create.mockResolvedValue({ id: "ev-s-future" });
      prismaMock.event.update.mockResolvedValue({});
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("Cancelar la corta hoy: no la marca cancelada y lo que viene pasa a una versión cancelada", async () => {
      prismaMock.event.updateMany.mockResolvedValueOnce({ count: 1 });
      const res = await request(app()).put("/events/ev-s/cancel").set("Authorization", `Bearer ${admin()}`).send({ reason: "Renuncia" });

      expect(res.status).toBe(200);
      expect(res.body.removal).toMatchObject({ mode: "END", endsOn: "2026-12-17", futureVersionId: "ev-s-future" });
      // Ninguna escritura deja la serie cancelada entera.
      for (const [args] of prismaMock.event.update.mock.calls) {
        expect(args.where.id === "ev-s" && args.data.status === "CANCELLED").toBe(false);
      }
      expect(prismaMock.event.updateMany).toHaveBeenCalledWith({
        where: { id: "ev-s", supersededById: null, status: { not: "CANCELLED" } },
        data: { recurrenceEnd: new Date("2026-12-18T02:59:59.999Z") },
      });
      expect(prismaMock.event.create.mock.calls[0][0].data).toMatchObject({
        status: "CANCELLED",
        description: "Aula 4\n\nCancelado: Renuncia",
        revisionOf: "ev-s",
        effectiveFrom: new Date("2026-12-18T03:00:00.000Z"),
      });
      const actions = prismaMock.auditLog.create.mock.calls.map((call: any[]) => call[0].data);
      expect(actions).toContainEqual(
        expect.objectContaining({
          action: "EVENT_CANCELLED",
          metadata: expect.objectContaining({ removal: expect.objectContaining({ mode: "END", endsOn: "2026-12-17" }) }),
        }),
      );
    });

    it("Eliminar tampoco se lleva lo pasado", async () => {
      prismaMock.event.updateMany.mockResolvedValueOnce({ count: 1 });
      const res = await request(app()).delete("/events/ev-s").set("Authorization", `Bearer ${admin()}`);

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ softDeleted: true, removal: { mode: "END", endsOn: "2026-12-17" } });
      expect(res.body.message).toMatch(/termina el 17\/12\/2026/);
      expect(prismaMock.event.create.mock.calls[0][0].data.description).toContain("[Eliminado logicamente]");
      for (const [args] of prismaMock.event.update.mock.calls) {
        expect(args.where.id === "ev-s" && args.data.status === "CANCELLED").toBe(false);
      }
    });

    it("si otra persona la cambió en el medio, 409 y no se crea nada", async () => {
      prismaMock.event.updateMany.mockResolvedValueOnce({ count: 0 });
      const res = await request(app()).put("/events/ev-s/cancel").set("Authorization", `Bearer ${admin()}`).send({});
      expect(res.status).toBe(409);
      expect(prismaMock.event.create).not.toHaveBeenCalled();
    });

    it("una serie que ya terminó se cancela entera, como antes", async () => {
      prismaMock.event.findUnique.mockResolvedValue({ ...runningSeries, recurrenceEnd: new Date("2026-07-01T02:59:59.999Z") });
      prismaMock.event.update.mockResolvedValue({ id: "ev-s", title: "Matemática 3°A", status: "CANCELLED" });
      const res = await request(app()).put("/events/ev-s/cancel").set("Authorization", `Bearer ${admin()}`).send({});
      expect(res.status).toBe(200);
      expect(res.body.removal).toMatchObject({ mode: "CANCEL_PAST" });
      expect(prismaMock.event.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "ev-s" }, data: expect.objectContaining({ status: "CANCELLED" }) }),
      );
      expect(prismaMock.event.create).not.toHaveBeenCalled();
    });

    it("la edición no la pasa a cancelada por atrás", async () => {
      const res = await request(app()).put("/events/ev-s").set("Authorization", `Bearer ${admin()}`).send({ status: "CANCELLED" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("USE_CANCEL");
      expect(prismaMock.event.update).not.toHaveBeenCalled();
    });

    it("editar una actividad ya cancelada sin tocar el estado sigue andando", async () => {
      prismaMock.event.findUnique.mockResolvedValue({
        ...runningSeries,
        status: "CANCELLED",
        subjectId: null,
        courseOfferingId: null,
        courseOffering: null,
        _count: { attendances: 0 },
      });
      prismaMock.event.update.mockResolvedValue({ id: "ev-s", title: "Matemática", status: "CANCELLED", user: {}, assignedUser: null });
      const res = await request(app()).put("/events/ev-s").set("Authorization", `Bearer ${admin()}`).send({ title: "Matemática", status: "CANCELLED" });
      expect(res.status).toBe(200);
    });

    describe("GET /events/removal-preview", () => {
      it("dice qué pasa con cada una antes de confirmar", async () => {
        prismaMock.event.findMany.mockResolvedValueOnce([runningSeries]).mockResolvedValueOnce([]);
        prismaMock.substitution.findMany.mockResolvedValueOnce([{ eventId: "ev-s", date: new Date("2026-12-21T03:00:00.000Z") }]);
        const res = await request(app()).get("/events/removal-preview?ids=ev-s,ev-s").set("Authorization", `Bearer ${admin()}`);
        expect(res.status).toBe(200);
        expect(res.body.items).toEqual([
          expect.objectContaining({ id: "ev-s", mode: "END", endsOn: "2026-12-17", futureSubstitutions: 1, isRecurring: true }),
        ]);
        expect(prismaMock.event.findMany.mock.calls[0][0].where).toEqual({ id: { in: ["ev-s"] } });
      });

      it("a quien ve sólo lo suyo no le cuenta lo ajeno", async () => {
        prismaMock.event.findMany.mockResolvedValueOnce([]);
        const tok = signAccessToken({ sub: "t1", email: "t@t.com", role: "TEACHER" });
        const res = await request(app()).get("/events/removal-preview?ids=ev-s").set("Authorization", `Bearer ${tok}`);
        expect(res.status).toBe(200);
        expect(prismaMock.event.findMany.mock.calls[0][0].where).toEqual({
          id: { in: ["ev-s"] },
          OR: [{ userId: "t1" }, { assignedUserId: "t1" }],
        });
      });

      it("400 sin actividades", async () => {
        const res = await request(app()).get("/events/removal-preview").set("Authorization", `Bearer ${admin()}`);
        expect(res.status).toBe(400);
      });
    });
  });
});
