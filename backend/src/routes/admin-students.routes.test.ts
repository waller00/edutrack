import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import express from "express";
import cookieParser from "cookie-parser";
import { signAccessToken } from "../test-utils/bearer-token.js";

const {
  prismaMock,
  enqueueMock,
  getMappedIdMock,
  getMappedIdsMock,
  provisionMock,
  resendMock,
  verificationsMock,
  auditMock,
} = vi.hoisted(() => ({
  prismaMock: {
    student: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      delete: vi.fn(),
      count: vi.fn(),
    },
    assessmentGrade: { count: vi.fn() },
    periodGrade: { count: vi.fn() },
    studentAttendanceEntry: { count: vi.fn() },
    studentAbsenceJustificationRange: { count: vi.fn() },
    teacherMeetingRecord: { count: vi.fn() },
    studentConductRecord: { count: vi.fn() },
    user: { findFirst: vi.fn(), findUnique: vi.fn() },
    course: { findUnique: vi.fn() },
    studentPhoto: { findUnique: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
    studentAccommodation: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), deleteMany: vi.fn(), count: vi.fn() },
    studentPendingSubject: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn(), count: vi.fn() },
    schoolYear: { findMany: vi.fn() },
    studentEnrollment: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
    },
    courseOffering: { findUnique: vi.fn() },
    courseOrientation: { findFirst: vi.fn() },
    studentTuitionYear: { createMany: vi.fn(), deleteMany: vi.fn() },
    studentTuitionMonth: { findMany: vi.fn(), deleteMany: vi.fn(), count: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
  },
  enqueueMock: vi.fn(),
  getMappedIdMock: vi.fn(),
  getMappedIdsMock: vi.fn(),
  provisionMock: vi.fn(),
  resendMock: vi.fn(),
  verificationsMock: vi.fn(),
  auditMock: vi.fn(),
}));

vi.mock("../db/prisma.js", () => ({ prisma: prismaMock }));
vi.mock("../services/audit-log.js", () => ({ recordAuditEvent: auditMock }));
vi.mock("../integrations/moodle/outbox.js", () => ({ enqueueStudentUserUpsert: enqueueMock }));
vi.mock("../integrations/moodle/object-map.js", () => ({
  getMappedId: getMappedIdMock,
  getMappedIds: getMappedIdsMock,
}));
vi.mock("../integrations/moodle/student-users.js", () => ({
  getStudentMoodleVerifications: verificationsMock,
  provisionStudentMoodleAccount: provisionMock,
  resendStudentMoodleWelcome: resendMock,
}));
vi.mock("../services/school-year-service.js", () => ({
  getActiveSchoolYearId: vi.fn().mockResolvedValue("sy-1"),
  resolveSchoolYearIdForList: vi.fn().mockResolvedValue("sy-1"),
  assertCourseOfferedInSchoolYear: vi.fn().mockResolvedValue({ id: "off-1" }),
}));

import adminStudentsRoutes from "./admin-students.js";
import adminStudentAccommodationsRoutes from "./admin-student-accommodations.js";
import { authGuard, requirePermission } from "../middlewares/auth.js";

function app() {
  const a = express();
  a.use(express.json());
  a.use(cookieParser());
  // Montado igual que en admin.ts.
  a.use(
    "/admin/students/:id/accommodations",
    authGuard,
    requirePermission("students.accommodations", "all"),
    adminStudentAccommodationsRoutes,
  );
  a.use("/admin/students", authGuard, requirePermission("students.manage", "all"), adminStudentsRoutes);
  return a;
}

const tok = (role = "ADMIN", sub = "admin-1") =>
  signAccessToken({ sub, email: "a@a.com", role: role as "ADMIN" });

const STUDENT_ID = "44444444-4444-4444-8444-444444444444";

/** Fila tal como la devuelven `create` / `findUniqueOrThrow` dentro de la transacción. */
function studentRow(over: Record<string, unknown> = {}) {
  return {
    id: STUDENT_ID,
    firstName: "Ana",
    lastName: "Díaz",
    documentId: "51234561",
    username: "ana.diaz",
    email: "ana@test.com",
    contactPhone: null,
    tutorPhone: null,
    address: null,
    healthCardExpiresAt: null,
    liceoAccessNotes: null,
    internalNotes: null,
    moodleWelcomeSentAt: null,
    enrollments: [],
    tuitionYears: [],
    createdAt: new Date("2026-03-01T12:00:00Z"),
    updatedAt: new Date("2026-03-01T12:00:00Z"),
    ...over,
  };
}

const VALID_CREATE = {
  firstName: "Ana",
  lastName: "Díaz",
  documentId: "5.123.456-1",
  email: "ana@test.com",
  username: "ana.diaz",
};

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation((fn: any) => fn(prismaMock));
  prismaMock.student.create.mockResolvedValue(studentRow());
  prismaMock.student.findUniqueOrThrow.mockResolvedValue(studentRow());
  prismaMock.student.findUnique.mockResolvedValue(studentRow());
  prismaMock.student.update.mockResolvedValue(studentRow());
  prismaMock.student.findFirst.mockResolvedValue(null);
  prismaMock.user.findFirst.mockResolvedValue(null);
  prismaMock.studentTuitionMonth.findMany.mockResolvedValue([]);
  prismaMock.studentEnrollment.findUnique.mockResolvedValue(null);
  prismaMock.studentEnrollment.findMany.mockResolvedValue([]);
  prismaMock.studentEnrollment.upsert.mockResolvedValue({});
  prismaMock.courseOffering.findUnique.mockResolvedValue(null);
  prismaMock.courseOrientation.findFirst.mockResolvedValue(null);
  prismaMock.studentTuitionYear.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.schoolYear.findMany.mockResolvedValue([]);
  prismaMock.$queryRaw.mockResolvedValue([]);
  prismaMock.$executeRaw.mockResolvedValue(1);
  prismaMock.studentPendingSubject.findUnique.mockResolvedValue(null);
  prismaMock.studentPhoto.findUnique.mockResolvedValue(null);
  prismaMock.studentPhoto.deleteMany.mockResolvedValue({ count: 1 });
  getMappedIdMock.mockResolvedValue(null);
  getMappedIdsMock.mockResolvedValue(new Map());
  verificationsMock.mockResolvedValue(new Map());
});

describe("alta: la cuenta de Moodle ya no se crea sola", () => {
  it("crea el estudiante sin encolar ninguna tarea de Moodle", async () => {
    const res = await request(app())
      .post("/admin/students")
      .set("Authorization", `Bearer ${tok()}`)
      .send(VALID_CREATE);

    expect(res.status).toBe(201);
    // La regresión que sostiene toda la funcionalidad: crear no provisiona.
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("deja crear sin email ni usuario", async () => {
    prismaMock.student.create.mockResolvedValue(studentRow({ email: null, username: null }));
    prismaMock.student.findUniqueOrThrow.mockResolvedValue(studentRow({ email: null, username: null }));

    const res = await request(app())
      .post("/admin/students")
      .set("Authorization", `Bearer ${tok()}`)
      .send({ firstName: "Ana", lastName: "Díaz", documentId: "5.123.456-1" });

    expect(res.status).toBe(201);
    expect(prismaMock.student.create.mock.calls[0][0].data).toMatchObject({
      email: null,
      username: null,
    });
  });

  it("sin email no consulta conflictos de email", async () => {
    await request(app())
      .post("/admin/students")
      .set("Authorization", `Bearer ${tok()}`)
      .send({ firstName: "Ana", lastName: "Díaz", documentId: "5.123.456-1" });

    expect(prismaMock.student.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.user.findFirst).not.toHaveBeenCalled();
  });

  it("sigue validando el formato del email cuando viene", async () => {
    const res = await request(app())
      .post("/admin/students")
      .set("Authorization", `Bearer ${tok()}`)
      .send({ ...VALID_CREATE, email: "no-es-un-email" });

    expect(res.status).toBe(400);
    expect(res.body.detail).toMatch(/Email inválido/);
  });

  it("sigue rechazando un email ya usado", async () => {
    prismaMock.student.findFirst.mockResolvedValue({ id: "otro" });

    const res = await request(app())
      .post("/admin/students")
      .set("Authorization", `Bearer ${tok()}`)
      .send(VALID_CREATE);

    expect(res.status).toBe(409);
  });
});

describe("edición: sólo se propaga a quien ya tiene cuenta", () => {
  const RENAME = { firstName: "Ana María" };

  it("encola si el estudiante ya está vinculado a Moodle", async () => {
    getMappedIdMock.mockResolvedValue(90);
    prismaMock.student.update.mockResolvedValue(studentRow({ firstName: "Ana María" }));
    prismaMock.student.findUniqueOrThrow.mockResolvedValue(studentRow({ firstName: "Ana María" }));

    const res = await request(app())
      .put(`/admin/students/${STUDENT_ID}`)
      .set("Authorization", `Bearer ${tok()}`)
      .send(RENAME);

    expect(res.status).toBe(200);
    expect(enqueueMock).toHaveBeenCalledWith(STUDENT_ID);
  });

  it("NO encola si el estudiante nunca tuvo cuenta", async () => {
    prismaMock.studentPhoto.findUnique.mockResolvedValue(null);
  prismaMock.studentPhoto.deleteMany.mockResolvedValue({ count: 1 });
  getMappedIdMock.mockResolvedValue(null);
    prismaMock.student.update.mockResolvedValue(studentRow({ firstName: "Ana María" }));
    prismaMock.student.findUniqueOrThrow.mockResolvedValue(studentRow({ firstName: "Ana María" }));

    const res = await request(app())
      .put(`/admin/students/${STUDENT_ID}`)
      .set("Authorization", `Bearer ${tok()}`)
      .send(RENAME);

    expect(res.status).toBe(200);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("no encola si no cambió nada de la cuenta", async () => {
    getMappedIdMock.mockResolvedValue(90);

    await request(app())
      .put(`/admin/students/${STUDENT_ID}`)
      .set("Authorization", `Bearer ${tok()}`)
      .send({ contactPhone: "099111222" });

    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("409 al querer quitarle el email a un alumno con cuenta de Moodle", async () => {
    // Dejaría la cuenta de Moodle con la dirección vieja y sin forma de volver a alinearla.
    getMappedIdMock.mockResolvedValue(90);

    const res = await request(app())
      .put(`/admin/students/${STUDENT_ID}`)
      .set("Authorization", `Bearer ${tok()}`)
      .send({ email: "" });

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/cuenta de Moodle/);
    expect(prismaMock.student.update).not.toHaveBeenCalled();
  });

  it("deja quitar el email si el alumno no tiene cuenta", async () => {
    prismaMock.studentPhoto.findUnique.mockResolvedValue(null);
  prismaMock.studentPhoto.deleteMany.mockResolvedValue({ count: 1 });
  getMappedIdMock.mockResolvedValue(null);
    prismaMock.student.update.mockResolvedValue(studentRow({ email: null }));
    prismaMock.student.findUniqueOrThrow.mockResolvedValue(studentRow({ email: null }));

    const res = await request(app())
      .put(`/admin/students/${STUDENT_ID}`)
      .set("Authorization", `Bearer ${tok()}`)
      .send({ email: "" });

    expect(res.status).toBe(200);
    expect(res.body.email).toBeNull();
  });
});

describe("POST /:id/moodle-account", () => {
  it("crea la cuenta y devuelve el estado vinculado", async () => {
    provisionMock.mockResolvedValue({
      moodleId: 90,
      welcomeSentAt: new Date("2026-03-02T10:00:00Z"),
      alreadyLinked: false,
    });
    getMappedIdMock.mockResolvedValue(90);

    const res = await request(app())
      .post(`/admin/students/${STUDENT_ID}/moodle-account`)
      .set("Authorization", `Bearer ${tok()}`);

    expect(res.status).toBe(200);
    expect(provisionMock).toHaveBeenCalledWith(STUDENT_ID);
    expect(res.body.moodle.linked).toBe(true);
    expect(res.body.moodle.welcomeSentAt).toBe("2026-03-02T10:00:00.000Z");
  });

  it("400 si le faltan email o usuario", async () => {
    provisionMock.mockRejectedValue(new Error("MOODLE_STUDENT_ACCOUNT_FIELDS_REQUIRED"));

    const res = await request(app())
      .post(`/admin/students/${STUDENT_ID}/moodle-account`)
      .set("Authorization", `Bearer ${tok()}`);

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/email y el usuario/i);
  });

  it("503 si Moodle no está configurado", async () => {
    provisionMock.mockRejectedValue(new Error("MOODLE_NOT_CONFIGURED"));

    const res = await request(app())
      .post(`/admin/students/${STUDENT_ID}/moodle-account`)
      .set("Authorization", `Bearer ${tok()}`);

    expect(res.status).toBe(503);
  });

  it("404 si el estudiante no existe", async () => {
    provisionMock.mockRejectedValue(new Error("MOODLE_STUDENT_NOT_FOUND"));

    const res = await request(app())
      .post(`/admin/students/${STUDENT_ID}/moodle-account`)
      .set("Authorization", `Bearer ${tok()}`);

    expect(res.status).toBe(404);
  });

  it("409 con la cuenta que retiene el email si ya lo usa otra cuenta de Moodle", async () => {
    provisionMock.mockRejectedValue(
      Object.assign(new Error("MOODLE_STUDENT_EMAIL_TAKEN (baja-demo-1546)"), { holder: "baja-demo-1546" }),
    );

    const res = await request(app())
      .post(`/admin/students/${STUDENT_ID}/moodle-account`)
      .set("Authorization", `Bearer ${tok()}`);

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/Ese email ya lo usa otra cuenta de Moodle \(baja-demo-1546\)/);
  });

  it("409 si el usuario ya existe en Moodle", async () => {
    provisionMock.mockRejectedValue(new Error("MOODLE_STUDENT_USERNAME_TAKEN (?)"));

    const res = await request(app())
      .post(`/admin/students/${STUDENT_ID}/moodle-account`)
      .set("Authorization", `Bearer ${tok()}`);

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/^Ese usuario ya lo usa otra cuenta de Moodle\./);
  });

  it("502 que distingue la falla del correo de una de Moodle", async () => {
    provisionMock.mockRejectedValue(
      new Error('MOODLE_WELCOME_EMAIL_FAILED: Brevo API 400: {"code":"invalid_parameter","message":"sender is not valid"}'),
    );

    const res = await request(app())
      .post(`/admin/students/${STUDENT_ID}/moodle-account`)
      .set("Authorization", `Bearer ${tok()}`);

    expect(res.status).toBe(502);
    expect(res.body.message).toMatch(/no se pudo enviar el correo de acceso/);
  });

  it("un docente no puede provisionar cuentas", async () => {
    const res = await request(app())
      .post(`/admin/students/${STUDENT_ID}/moodle-account`)
      .set("Authorization", `Bearer ${tok("TEACHER", "t-1")}`);

    expect(res.status).toBe(403);
    expect(provisionMock).not.toHaveBeenCalled();
  });
});

describe("estado Moodle en la respuesta", () => {
  it("linked=false cuando no hay mapeo", async () => {
    prismaMock.studentPhoto.findUnique.mockResolvedValue(null);
  prismaMock.studentPhoto.deleteMany.mockResolvedValue({ count: 1 });
  getMappedIdMock.mockResolvedValue(null);

    const res = await request(app())
      .post("/admin/students")
      .set("Authorization", `Bearer ${tok()}`)
      .send(VALID_CREATE);

    expect(res.body.moodle.linked).toBe(false);
    expect(res.body.moodle.canProvision).toBe(true);
  });

  it("canProvision=false sin email ni usuario", async () => {
    prismaMock.student.create.mockResolvedValue(studentRow({ email: null, username: null }));
    prismaMock.student.findUniqueOrThrow.mockResolvedValue(studentRow({ email: null, username: null }));

    const res = await request(app())
      .post("/admin/students")
      .set("Authorization", `Bearer ${tok()}`)
      .send({ firstName: "Ana", lastName: "Díaz", documentId: "5.123.456-1" });

    expect(res.body.moodle.canProvision).toBe(false);
  });
});

describe("foto del alumno", () => {
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  const STORED = {
    studentId: STUDENT_ID,
    bytes: JPEG,
    mimeType: "image/jpeg",
    byteSize: JPEG.length,
    updatedAt: new Date("2026-03-05T09:00:00Z"),
  };

  it("404 si el alumno no tiene foto", async () => {
    const res = await request(app())
      .get(`/admin/students/${STUDENT_ID}/photo`)
      .set("Authorization", `Bearer ${tok()}`);

    expect(res.status).toBe(404);
  });

  it("devuelve los bytes con el tipo guardado y cabeceras seguras", async () => {
    prismaMock.studentPhoto.findUnique.mockResolvedValue(STORED);

    const res = await request(app())
      .get(`/admin/students/${STUDENT_ID}/photo`)
      .set("Authorization", `Bearer ${tok()}`);

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("image/jpeg");
    expect(Buffer.from(res.body)).toEqual(JPEG);
    // Nunca cacheable en compartido: es dato personal de un menor y hay Cloudflare adelante.
    expect(res.headers["cache-control"]).toContain("private");
    expect(res.headers["cache-control"]).not.toContain("public");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers.etag).toBeDefined();
  });

  it("responde 304 si el navegador ya tiene esa versión", async () => {
    prismaMock.studentPhoto.findUnique.mockResolvedValue(STORED);
    const first = await request(app())
      .get(`/admin/students/${STUDENT_ID}/photo`)
      .set("Authorization", `Bearer ${tok()}`);

    const res = await request(app())
      .get(`/admin/students/${STUDENT_ID}/photo`)
      .set("Authorization", `Bearer ${tok()}`)
      .set("If-None-Match", first.headers.etag);

    expect(res.status).toBe(304);
  });

  it("guarda un JPEG válido", async () => {
    prismaMock.studentPhoto.upsert.mockResolvedValue({ ...STORED });

    const res = await request(app())
      .put(`/admin/students/${STUDENT_ID}/photo`)
      .set("Authorization", `Bearer ${tok()}`)
      .set("Content-Type", "image/jpeg")
      .send(JPEG);

    expect(res.status).toBe(200);
    const data = prismaMock.studentPhoto.upsert.mock.calls[0][0].update;
    expect(data.mimeType).toBe("image/jpeg");
    expect(data.byteSize).toBe(JPEG.length);
    expect(Buffer.isBuffer(data.bytes)).toBe(true);
  });

  it("400 si el contenido no coincide con el tipo declarado", async () => {
    const res = await request(app())
      .put(`/admin/students/${STUDENT_ID}/photo`)
      .set("Authorization", `Bearer ${tok()}`)
      .set("Content-Type", "image/jpeg")
      .send(PNG);

    expect(res.status).toBe(400);
    expect(prismaMock.studentPhoto.upsert).not.toHaveBeenCalled();
  });

  it("415 ante un SVG, sin romperse", async () => {
    // Sin re-codificación posible, un SVG servido inline sería XSS almacenado.
    const res = await request(app())
      .put(`/admin/students/${STUDENT_ID}/photo`)
      .set("Authorization", `Bearer ${tok()}`)
      .set("Content-Type", "image/svg+xml")
      .send(Buffer.from("<svg><script>alert(1)</script></svg>"));

    expect(res.status).toBe(415);
    expect(prismaMock.studentPhoto.upsert).not.toHaveBeenCalled();
  });

  it("413 en JSON cuando la foto excede el límite del parser", async () => {
    const res = await request(app())
      .put(`/admin/students/${STUDENT_ID}/photo`)
      .set("Authorization", `Bearer ${tok()}`)
      .set("Content-Type", "image/jpeg")
      .send(Buffer.concat([JPEG, Buffer.alloc(1_600_000)]));

    expect(res.status).toBe(413);
    // En JSON, no el HTML por defecto de Express: `api()` no sabe parsear HTML.
    expect(res.body.message).toMatch(/1 MB/);
  });

  it("404 si el estudiante no existe", async () => {
    prismaMock.student.findUnique.mockResolvedValue(null);

    const res = await request(app())
      .put(`/admin/students/${STUDENT_ID}/photo`)
      .set("Authorization", `Bearer ${tok()}`)
      .set("Content-Type", "image/jpeg")
      .send(JPEG);

    expect(res.status).toBe(404);
    expect(prismaMock.studentPhoto.upsert).not.toHaveBeenCalled();
  });

  it("borrar es idempotente", async () => {
    const res = await request(app())
      .delete(`/admin/students/${STUDENT_ID}/photo`)
      .set("Authorization", `Bearer ${tok()}`);

    expect(res.status).toBe(204);
    expect(prismaMock.studentPhoto.deleteMany).toHaveBeenCalledWith({
      where: { studentId: STUDENT_ID },
    });
  });

  it("un docente no puede tocar la foto", async () => {
    const res = await request(app())
      .delete(`/admin/students/${STUDENT_ID}/photo`)
      .set("Authorization", `Bearer ${tok("TEACHER", "t-1")}`);

    expect(res.status).toBe(403);
  });

  it("el detalle expone los metadatos de la foto pero nunca los bytes", async () => {
    prismaMock.student.create.mockResolvedValue(studentRow({ photo: STORED }));
    prismaMock.student.findUniqueOrThrow.mockResolvedValue(studentRow({ photo: STORED }));

    const res = await request(app())
      .post("/admin/students")
      .set("Authorization", `Bearer ${tok()}`)
      .send(VALID_CREATE);

    expect(res.body.photo).toEqual({
      mimeType: "image/jpeg",
      byteSize: JPEG.length,
      updatedAt: "2026-03-05T09:00:00.000Z",
    });
    expect(JSON.stringify(res.body)).not.toContain("bytes");
  });
});

describe('trayectoria del estudiante', () => {
  const SY_ID = '77777777-7777-4777-8777-777777777777'
  const SUBJECT_ID = '88888888-8888-4888-8888-888888888888'

  it('guarda nacimiento y de dónde vino el pase', async () => {
    const res = await request(app())
      .post('/admin/students')
      .set('Authorization', `Bearer ${tok()}`)
      .send({ ...VALID_CREATE, birthDate: '2010-03-12', admittedFrom: 'Escuela 42' })

    expect(res.status).toBe(201)
    const data = prismaMock.student.create.mock.calls[0][0].data
    expect(data.birthDate).toBeInstanceOf(Date)
    expect(data.admittedFrom).toBe('Escuela 42')
  })

  it('guarda cómo cerró el año y si va a APE en la matrícula, no en el estudiante', async () => {
    // Son datos del año: el mismo alumno puede repetir un año y promover el siguiente.
    // Con matrícula previa alcanza: no hace falta volver a mandar el curso.
    prismaMock.studentEnrollment.findUnique.mockResolvedValue({
      id: 'en-1',
      courseOfferingId: 'off-1',
      schoolYearId: 'sy-1',
    })

    await request(app())
      .put(`/admin/students/${STUDENT_ID}`)
      .set('Authorization', `Bearer ${tok()}`)
      .send({ academicResult: 'PROMOTED_WITH_PENDING', apeReferred: true })

    const upsert = prismaMock.studentEnrollment.upsert.mock.calls[0]?.[0]
    expect(upsert.update).toMatchObject({ academicResult: 'PROMOTED_WITH_PENDING', apeReferred: true })
    expect(prismaMock.student.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ academicResult: expect.anything() }) }),
    )
  })

  it('rechaza un resultado de año que no existe', async () => {
    const res = await request(app())
      .put(`/admin/students/${STUDENT_ID}`)
      .set('Authorization', `Bearer ${tok()}`)
      .send({ academicResult: 'SE_FUE_DE_VIAJE' })

    expect(res.status).toBe(400)
  })
})

describe('la matrícula que se edita', () => {
  const COURSE_ID = '66666666-6666-4666-8666-666666666666'
  const ORIENTATION_ID = '99999999-9999-4999-8999-999999999999'
  const SY_2025 = '22222222-2222-4222-8222-222222222222'
  const enrollment = (over: object = {}) => ({
    id: 'en-1',
    schoolYearId: 'sy-1',
    courseOfferingId: 'off-1',
    orientationId: ORIENTATION_ID,
    enrollmentStatus: 'ACTIVE',
    courseOffering: { id: 'off-1', courseId: COURSE_ID, course: { id: COURSE_ID, name: '4.º EMS', code: '4' } },
    ...over,
  })
  const put = (body: object) =>
    request(app()).put(`/admin/students/${STUDENT_ID}`).set('Authorization', `Bearer ${tok('DIRECCION', 'dir-1')}`).send(body)
  const upserted = () => prismaMock.studentEnrollment.upsert.mock.calls[0]?.[0]

  beforeEach(() => {
    prismaMock.course.findUnique.mockResolvedValue({ id: COURSE_ID })
    prismaMock.courseOffering.findUnique.mockResolvedValue({ courseId: COURSE_ID })
    prismaMock.courseOrientation.findFirst.mockResolvedValue({ id: 'co-1' })
  })

  it('la ficha trae la orientación: sin ella, guardar un teléfono la borraba', async () => {
    prismaMock.student.findUnique.mockResolvedValue(studentRow({ enrollments: [enrollment()] }))
    const res = await request(app()).get(`/admin/students/${STUDENT_ID}`).set('Authorization', `Bearer ${tok('DIRECCION', 'dir-1')}`)
    expect(res.body.orientationId).toBe(ORIENTATION_ID)
    expect(res.body.schoolYearId).toBe('sy-1')
  })

  it('el alta guarda la orientación elegida, con su vínculo a los eventos', async () => {
    const res = await request(app())
      .post('/admin/students')
      .set('Authorization', `Bearer ${tok()}`)
      .send({ ...VALID_CREATE, courseId: COURSE_ID, orientationId: ORIENTATION_ID })

    expect(res.status).toBe(201)
    expect(prismaMock.studentEnrollment.create.mock.calls[0][0].data).toMatchObject({
      courseOfferingId: 'off-1',
      orientationId: ORIENTATION_ID,
      courseOrientationId: 'co-1',
    })
  })

  it('sin orientación, el alta queda en tronco común', async () => {
    await request(app())
      .post('/admin/students')
      .set('Authorization', `Bearer ${tok()}`)
      .send({ ...VALID_CREATE, courseId: COURSE_ID, orientationId: null })
    expect(prismaMock.studentEnrollment.create.mock.calls[0][0].data).toMatchObject({ orientationId: null, courseOrientationId: null })
    expect(prismaMock.courseOrientation.findFirst).not.toHaveBeenCalled()
  })

  it('cambia y saca la orientación de la matrícula', async () => {
    prismaMock.studentEnrollment.findUnique.mockResolvedValue(enrollment())
    await put({ orientationId: ORIENTATION_ID })
    expect(upserted().update).toMatchObject({ orientationId: ORIENTATION_ID, courseOrientationId: 'co-1' })

    prismaMock.studentEnrollment.upsert.mockClear()
    await put({ orientationId: null })
    expect(upserted().update).toMatchObject({ orientationId: null, courseOrientationId: null })
  })

  it('vacía el fallo y la baja cargados por error', async () => {
    prismaMock.studentEnrollment.findUnique.mockResolvedValue(enrollment())
    const res = await put({ academicResult: null, withdrawnAt: '', withdrawalAcademicYear: null })
    expect(res.status).toBe(200)
    expect(upserted().update).toMatchObject({ academicResult: null, withdrawnAt: null, withdrawalAcademicYear: null })
  })

  it('lo que no se manda no se toca', async () => {
    prismaMock.studentEnrollment.findUnique.mockResolvedValue(enrollment())
    await put({ apeReferred: true })
    expect(upserted().update).toEqual({ courseOfferingId: 'off-1', apeReferred: true })
  })

  it('sin decir el ciclo, a quien egresó no lo vuelve a matricular en el año en curso', async () => {
    prismaMock.studentEnrollment.findMany.mockResolvedValue([{ schoolYearId: SY_2025 }])
    await put({ address: 'Calle nueva 123', courseId: COURSE_ID })
    expect(upserted().where.studentId_schoolYearId).toEqual({ studentId: STUDENT_ID, schoolYearId: SY_2025 })
  })

  it('sin decir el ciclo, quien tiene matrícula este año se edita en éste, y quien no tiene ninguna se matricula en éste', async () => {
    for (const rows of [[{ schoolYearId: 'sy-1' }, { schoolYearId: SY_2025 }], []]) {
      prismaMock.studentEnrollment.upsert.mockClear()
      prismaMock.studentEnrollment.findMany.mockResolvedValue(rows)
      await put({ courseId: COURSE_ID })
      expect(upserted().where.studentId_schoolYearId.schoolYearId).toBe('sy-1')
    }
  })

  it('con el ciclo dicho, se edita ése', async () => {
    await put({ courseId: COURSE_ID, schoolYearId: SY_2025 })
    expect(upserted().where.studentId_schoolYearId.schoolYearId).toBe(SY_2025)
    expect(prismaMock.studentEnrollment.findMany).not.toHaveBeenCalled()
  })
})

describe('buscar en la lista', () => {
  const OTHER_ID = '33333333-3333-4333-8333-333333333333'

  it('nombre y apellido juntos, sin tildes o la cédula con puntos', async () => {
    for (const q of ['Ana Díaz', 'diaz', 'Díaz, Ana', '5.123.456-1']) {
      prismaMock.student.count.mockResolvedValue(1)
      prismaMock.student.findMany.mockReset()
      prismaMock.student.findMany
        .mockResolvedValueOnce([
          { id: STUDENT_ID, firstName: 'Ana', lastName: 'Díaz', documentId: '51234561' },
          { id: OTHER_ID, firstName: 'Beto', lastName: 'Gómez', documentId: '49999999' },
        ])
        .mockResolvedValue([])
      const res = await request(app())
        .get(`/admin/students?q=${encodeURIComponent(q)}`)
        .set('Authorization', `Bearer ${tok('DIRECCION', 'dir-1')}`)

      expect(res.status, q).toBe(200)
      expect(prismaMock.student.findMany.mock.calls[1][0].where.AND[0], q).toEqual({ id: { in: [STUDENT_ID] } })
    }
  })
})

describe('adecuaciones', () => {
  it('guarda el tipo, el resumen y el enlace', async () => {
    prismaMock.studentAccommodation.create.mockResolvedValue({ id: 'ad-1' })

    const res = await request(app())
      .post(`/admin/students/${STUDENT_ID}/accommodations`)
      .set('Authorization', `Bearer ${tok()}`)
      .send({
        kind: 'EVALUATION',
        summary: 'Más tiempo en las pruebas escritas.',
        externalUrl: 'https://drive.example/informe',
      })

    expect(res.status).toBe(201)
    expect(prismaMock.studentAccommodation.create.mock.calls[0][0].data).toMatchObject({
      studentId: STUDENT_ID,
      kind: 'EVALUATION',
      externalUrl: 'https://drive.example/informe',
    })
  })

  it('el enlace tiene que ser una URL, no texto suelto', async () => {
    // El informe vive afuera: si esto acepta cualquier cosa, termina siendo el lugar donde
    // alguien pega el diagnóstico.
    const res = await request(app())
      .post(`/admin/students/${STUDENT_ID}/accommodations`)
      .set('Authorization', `Bearer ${tok()}`)
      .send({ summary: 'Algo', externalUrl: 'el informe está en secretaría' })

    expect(res.status).toBe(400)
    expect(res.body.detail).toMatch(/URL/)
    expect(prismaMock.studentAccommodation.create).not.toHaveBeenCalled()
  })

  it('exige decir qué tener en cuenta', async () => {
    const res = await request(app())
      .post(`/admin/students/${STUDENT_ID}/accommodations`)
      .set('Authorization', `Bearer ${tok()}`)
      .send({ summary: '   ' })

    expect(res.status).toBe(400)
  })

  it('se puede guardar sin enlace: no todas tienen informe', async () => {
    prismaMock.studentAccommodation.create.mockResolvedValue({ id: 'ad-2' })

    const res = await request(app())
      .post(`/admin/students/${STUDENT_ID}/accommodations`)
      .set('Authorization', `Bearer ${tok()}`)
      .send({ summary: 'Se sienta adelante.' })

    expect(res.status).toBe(201)
    expect(prismaMock.studentAccommodation.create.mock.calls[0][0].data.externalUrl).toBeNull()
  })

  it('404 si el estudiante no existe', async () => {
    prismaMock.student.findUnique.mockResolvedValue(null)

    const res = await request(app())
      .post(`/admin/students/${STUDENT_ID}/accommodations`)
      .set('Authorization', `Bearer ${tok()}`)
      .send({ summary: 'Algo que tener en cuenta.' })

    expect(res.status).toBe(404)
  })

  it.each(['DIRECCION', 'ADSCRIPTO'])('%s carga adecuaciones aunque no gestione estudiantes', async (role) => {
    prismaMock.studentAccommodation.create.mockResolvedValue({ id: 'ad-3' })

    const res = await request(app())
      .post(`/admin/students/${STUDENT_ID}/accommodations`)
      .set('Authorization', `Bearer ${tok(role, `${role.toLowerCase()}-1`)}`)
      .send({ summary: 'Más tiempo en las pruebas escritas.' })

    expect(res.status).toBe(201)
    expect(prismaMock.studentAccommodation.create.mock.calls[0][0].data).toMatchObject({
      studentId: STUDENT_ID,
      createdByUserId: `${role.toLowerCase()}-1`,
    })
  })

  it.each(['DIRECCION', 'ADSCRIPTO'])('%s edita y quita adecuaciones', async (role) => {
    prismaMock.studentAccommodation.findFirst.mockResolvedValue({ id: 'ad-1' })
    prismaMock.studentAccommodation.update.mockResolvedValue({ id: 'ad-1' })
    prismaMock.studentAccommodation.deleteMany.mockResolvedValue({ count: 1 })

    const put = await request(app())
      .put(`/admin/students/${STUDENT_ID}/accommodations/ad-1`)
      .set('Authorization', `Bearer ${tok(role)}`)
      .send({ summary: 'Se sienta adelante.' })
    const del = await request(app())
      .delete(`/admin/students/${STUDENT_ID}/accommodations/ad-1`)
      .set('Authorization', `Bearer ${tok(role)}`)

    expect(put.status).toBe(200)
    expect(del.status).toBe(204)
    expect(prismaMock.studentAccommodation.deleteMany).toHaveBeenCalledWith({
      where: { id: 'ad-1', studentId: STUDENT_ID },
    })
  })

  it('el docente no llega a la ficha', async () => {
    const res = await request(app())
      .get(`/admin/students/${STUDENT_ID}`)
      .set('Authorization', `Bearer ${tok('TEACHER', 'teacher-1')}`)

    expect(res.status).toBe(403)
  })

  it('el docente no carga adecuaciones', async () => {
    const res = await request(app())
      .post(`/admin/students/${STUDENT_ID}/accommodations`)
      .set('Authorization', `Bearer ${tok('TEACHER', 'teacher-1')}`)
      .send({ summary: 'Algo.' })

    expect(res.status).toBe(403)
    expect(prismaMock.studentAccommodation.create).not.toHaveBeenCalled()
  })
})

describe('mensualidades: un permiso aparte de la matrícula', () => {
  const PAID_MONTH = {
    studentId: STUDENT_ID,
    id: 'tm-1',
    schoolYearId: 'sy-1',
    year: 2026,
    month: 3,
    paid: true,
    paidAt: new Date('2026-03-05T12:00:00Z'),
    amountCents: 250000,
    notes: null,
    createdAt: new Date('2026-03-05T12:00:00Z'),
    updatedAt: new Date('2026-03-05T12:00:00Z'),
  };
  const PAID_YEAR = { ...PAID_MONTH, id: 'ty-1', month: undefined };

  beforeEach(() => {
    prismaMock.student.findUnique.mockResolvedValue(studentRow({ tuitionYears: [PAID_YEAR] }));
    prismaMock.$queryRaw.mockResolvedValue([PAID_MONTH]);
  });

  it('Dirección abre la ficha, pero sin las cuotas', async () => {
    const res = await request(app())
      .get(`/admin/students/${STUDENT_ID}`)
      .set('Authorization', `Bearer ${tok('DIRECCION', 'dir-1')}`);

    expect(res.status).toBe(200);
    expect(res.body.firstName).toBe('Ana');
    expect(res.body.tuitionYears).toEqual([]);
    expect(res.body.tuitionMonths).toEqual([]);
  });

  it('Secretaría ve las cuotas en la ficha', async () => {
    const res = await request(app())
      .get(`/admin/students/${STUDENT_ID}`)
      .set('Authorization', `Bearer ${tok('SECRETARIA', 'sec-1')}`);

    expect(res.status).toBe(200);
    expect(res.body.tuitionMonths).toHaveLength(1);
    expect(res.body.tuitionYears).toHaveLength(1);
  });

  it('Dirección no puede mandar cuotas al guardar un estudiante', async () => {
    const res = await request(app())
      .put(`/admin/students/${STUDENT_ID}`)
      .set('Authorization', `Bearer ${tok('DIRECCION', 'dir-1')}`)
      .send({ firstName: 'Ana', tuitionMonths: [] });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('TUITION_FORBIDDEN');
    expect(prismaMock.student.update).not.toHaveBeenCalled();
  });

  it('a Dirección los filtros por cuota no le aplican', async () => {
    prismaMock.student.count.mockResolvedValue(0);
    prismaMock.student.findMany.mockResolvedValue([]);
    const res = await request(app())
      .get('/admin/students?tuitionYear=2026&tuitionMonth=3&tuitionPaid=false')
      .set('Authorization', `Bearer ${tok('DIRECCION', 'dir-1')}`);

    expect(res.status).toBe(200);
    // Sin el permiso no se consulta ninguna cuota: ni para filtrar ni para la vista previa.
    expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
  });
})

describe('materias bajas', () => {
  const SY_ID = '77777777-7777-4777-8777-777777777777'
  const SUBJECT_ID = '88888888-8888-4888-8888-888888888888'

  it('registrar el resultado de APE actualiza la misma fila, no crea otra', async () => {
    prismaMock.studentPendingSubject.upsert.mockResolvedValue({ id: 'p-1' })

    const res = await request(app())
      .put(`/admin/students/${STUDENT_ID}/pending-subjects`)
      .set('Authorization', `Bearer ${tok()}`)
      .send({ schoolYearId: SY_ID, subjectId: SUBJECT_ID, apeDecember: 'FAILED' })

    expect(res.status).toBe(200)
    const call = prismaMock.studentPendingSubject.upsert.mock.calls[0][0]
    expect(call.where.studentId_schoolYearId_subjectId).toEqual({
      studentId: STUDENT_ID,
      schoolYearId: SY_ID,
      subjectId: SUBJECT_ID,
    })
    expect(call.update.apeDecember).toBe('FAILED')
    expect(call.update.resolvedAt).toBeNull()
  })

  it('salvar en febrero la marca como resuelta, sin borrar la fila', async () => {
    prismaMock.studentPendingSubject.upsert.mockResolvedValue({ id: 'p-1' })

    await request(app())
      .put(`/admin/students/${STUDENT_ID}/pending-subjects`)
      .set('Authorization', `Bearer ${tok()}`)
      .send({ schoolYearId: SY_ID, subjectId: SUBJECT_ID, apeDecember: 'FAILED', apeFebruary: 'PASSED' })

    const call = prismaMock.studentPendingSubject.upsert.mock.calls[0][0]
    expect(call.update.resolvedAt).toBeInstanceOf(Date)
  })

  it('editar una salvada como previa no le borra la fecha', async () => {
    prismaMock.studentPendingSubject.findUnique.mockResolvedValue({
      resolvedAt: new Date('2026-07-24T15:00:00Z'),
      apeDecember: 'FAILED',
      apeFebruary: 'FAILED',
    })
    prismaMock.studentPendingSubject.upsert.mockResolvedValue({ id: 'p-1' })

    const res = await request(app())
      .put(`/admin/students/${STUDENT_ID}/pending-subjects`)
      .set('Authorization', `Bearer ${tok()}`)
      .send({ schoolYearId: SY_ID, subjectId: SUBJECT_ID, apeDecember: 'FAILED', apeFebruary: 'FAILED', notes: 'La salvó en julio.' })

    expect(res.status).toBe(200)
    const call = prismaMock.studentPendingSubject.upsert.mock.calls[0][0]
    expect(call.update).not.toHaveProperty('resolvedAt')
    expect(call.update.notes).toBe('La salvó en julio.')
  })

  it('passedAsPrevia la marca salvada después de las APE', async () => {
    prismaMock.studentPendingSubject.upsert.mockResolvedValue({ id: 'p-1' })

    await request(app())
      .put(`/admin/students/${STUDENT_ID}/pending-subjects`)
      .set('Authorization', `Bearer ${tok()}`)
      .send({ schoolYearId: SY_ID, subjectId: SUBJECT_ID, apeDecember: 'FAILED', apeFebruary: 'FAILED', passedAsPrevia: true })

    const call = prismaMock.studentPendingSubject.upsert.mock.calls[0][0]
    expect(call.create.resolvedAt).toBeInstanceOf(Date)
  })

  it('un ciclo o materia inexistente da 400, no 500', async () => {
    prismaMock.studentPendingSubject.upsert.mockRejectedValue({ code: 'P2003' })

    const res = await request(app())
      .put(`/admin/students/${STUDENT_ID}/pending-subjects`)
      .set('Authorization', `Bearer ${tok()}`)
      .send({ schoolYearId: SY_ID, subjectId: SUBJECT_ID })

    expect(res.status).toBe(400)
  })
})

describe('DELETE /admin/students/:id', () => {
  beforeEach(() => {
    for (const counter of [
      prismaMock.assessmentGrade.count,
      prismaMock.periodGrade.count,
      prismaMock.studentAttendanceEntry.count,
      prismaMock.studentTuitionMonth.count,
      prismaMock.studentAccommodation.count,
      prismaMock.studentAbsenceJustificationRange.count,
      prismaMock.teacherMeetingRecord.count,
      prismaMock.studentPendingSubject.count,
      prismaMock.studentConductRecord.count,
    ]) {
      counter.mockReset().mockResolvedValue(0)
    }
    prismaMock.student.delete.mockReset().mockResolvedValue({ id: STUDENT_ID })
  })

  it('borra a un estudiante cargado por error, sin historial', async () => {
    const res = await request(app())
      .delete(`/admin/students/${STUDENT_ID}`)
      .set('Authorization', `Bearer ${tok()}`)

    expect(res.status).toBe(200)
    expect(prismaMock.student.delete).toHaveBeenCalledWith({ where: { id: STUDENT_ID } })
    // Sólo las cuotas pagas cuentan como historial.
    expect(prismaMock.studentTuitionMonth.count).toHaveBeenCalledWith({ where: { studentId: STUDENT_ID, paid: true } })
  })

  it('no borra a un estudiante con notas: se llevaba su escolaridad en cascada', async () => {
    prismaMock.periodGrade.count.mockResolvedValue(4)
    prismaMock.studentAttendanceEntry.count.mockResolvedValue(120)

    const res = await request(app())
      .delete(`/admin/students/${STUDENT_ID}`)
      .set('Authorization', `Bearer ${tok()}`)

    expect(res.status).toBe(409)
    expect(res.body.code).toBe('STUDENT_HAS_HISTORY')
    expect(res.body.detail).toEqual({ assessmentGrades: 0, periodGrades: 4, attendanceEntries: 120, paidTuitionMonths: 0, followUpRecords: 0 })
    expect(prismaMock.student.delete).not.toHaveBeenCalled()
  })

  it('no borra a un estudiante con seguimiento de Dirección, aunque todavía no tenga notas ni listas', async () => {
    // Una adecuación y un justificativo: se iban en cascada con el alumno.
    prismaMock.studentAccommodation.count.mockResolvedValue(1)
    prismaMock.studentAbsenceJustificationRange.count.mockResolvedValue(1)

    const res = await request(app())
      .delete(`/admin/students/${STUDENT_ID}`)
      .set('Authorization', `Bearer ${tok()}`)

    expect(res.status).toBe(409)
    expect(res.body.code).toBe('STUDENT_HAS_HISTORY')
    // Sumado: no dice que es una adecuación (no la ve quien gestiona la matrícula sin seguimiento).
    expect(res.body.detail).toEqual({ assessmentGrades: 0, periodGrades: 0, attendanceEntries: 0, paidTuitionMonths: 0, followUpRecords: 2 })
    expect(JSON.stringify(res.body)).not.toMatch(/adecuaci/i)
    expect(prismaMock.student.delete).not.toHaveBeenCalled()
  })

  it('los juicios de reunión, las previas y la conducta también cuentan', async () => {
    for (const counter of [prismaMock.teacherMeetingRecord.count, prismaMock.studentPendingSubject.count, prismaMock.studentConductRecord.count]) {
      counter.mockResolvedValueOnce(1)
      const res = await request(app()).delete(`/admin/students/${STUDENT_ID}`).set('Authorization', `Bearer ${tok()}`)
      expect(res.status).toBe(409)
    }
    expect(prismaMock.student.delete).not.toHaveBeenCalled()
  })
})

describe('auditoría de la matrícula', () => {
  /** Lo que nunca puede quedar en la auditoría: nombre, cédula ni contacto del alumno. */
  function expectNoPersonalData(call: any) {
    const text = JSON.stringify(call?.metadata ?? {})
    for (const personal of ['Ana', 'Díaz', '51234561', '5.123.456-1', 'ana@test.com', 'ana.diaz', 'Más tiempo', 'drive.example']) {
      expect(text).not.toContain(personal)
    }
  }

  function auditCall(action: string) {
    return auditMock.mock.calls.map((c) => c[0]).find((c: any) => c.action === action)
  }

  it('registra el alta con ids, sin datos personales', async () => {
    const res = await request(app()).post('/admin/students').set('Authorization', `Bearer ${tok()}`).send(VALID_CREATE)

    expect(res.status).toBe(201)
    const call = auditCall('STUDENT_CREATED')
    expect(call).toMatchObject({ actorUserId: 'admin-1', entityType: 'Student', entityId: STUDENT_ID })
    expect(call.metadata).toEqual({ schoolYearId: 'sy-1', courseOfferingId: null })
    expectNoPersonalData(call)
  })

  it('registra la edición con los nombres de los campos, no con sus valores', async () => {
    const res = await request(app())
      .put(`/admin/students/${STUDENT_ID}`)
      .set('Authorization', `Bearer ${tok()}`)
      .send({ firstName: 'Ana María', email: 'otra@test.com' })

    expect(res.status).toBe(200)
    const call = auditCall('STUDENT_UPDATED')
    expect(call.metadata).toEqual({ fields: ['email', 'firstName'] })
    expect(JSON.stringify(call.metadata)).not.toContain('otra@test.com')
    expect(JSON.stringify(call.metadata)).not.toContain('Ana María')
  })

  it('registra la baja definitiva y no la que se rechaza por historial', async () => {
    for (const counter of [
      prismaMock.assessmentGrade.count,
      prismaMock.periodGrade.count,
      prismaMock.studentAttendanceEntry.count,
      prismaMock.studentTuitionMonth.count,
      prismaMock.studentAccommodation.count,
      prismaMock.studentAbsenceJustificationRange.count,
      prismaMock.teacherMeetingRecord.count,
      prismaMock.studentPendingSubject.count,
      prismaMock.studentConductRecord.count,
    ]) {
      counter.mockReset().mockResolvedValue(0)
    }
    prismaMock.student.delete.mockReset().mockResolvedValue({ id: STUDENT_ID })

    await request(app()).delete(`/admin/students/${STUDENT_ID}`).set('Authorization', `Bearer ${tok()}`)
    expect(auditCall('STUDENT_DELETED')).toMatchObject({ entityId: STUDENT_ID })

    auditMock.mockClear()
    prismaMock.periodGrade.count.mockResolvedValue(3)
    const res = await request(app()).delete(`/admin/students/${STUDENT_ID}`).set('Authorization', `Bearer ${tok()}`)
    expect(res.status).toBe(409)
    expect(auditMock).not.toHaveBeenCalled()
  })

  it('registra la foto borrada sólo si había una', async () => {
    prismaMock.studentPhoto.deleteMany.mockResolvedValue({ count: 0 })
    await request(app()).delete(`/admin/students/${STUDENT_ID}/photo`).set('Authorization', `Bearer ${tok()}`)
    expect(auditMock).not.toHaveBeenCalled()

    prismaMock.studentPhoto.deleteMany.mockResolvedValue({ count: 1 })
    await request(app()).delete(`/admin/students/${STUDENT_ID}/photo`).set('Authorization', `Bearer ${tok()}`)
    expect(auditCall('STUDENT_UPDATED')?.metadata).toEqual({ change: 'photo-removed' })
  })

  it('registra la adecuación con el tipo, nunca el resumen ni el enlace', async () => {
    prismaMock.studentAccommodation.create.mockResolvedValue({ id: 'ad-1' })

    const res = await request(app())
      .post(`/admin/students/${STUDENT_ID}/accommodations`)
      .set('Authorization', `Bearer ${tok()}`)
      .send({ kind: 'EVALUATION', summary: 'Más tiempo en las pruebas escritas.', externalUrl: 'https://drive.example/informe' })

    expect(res.status).toBe(201)
    const call = auditCall('STUDENT_ACCOMMODATION_CREATED')
    expect(call).toMatchObject({ entityType: 'StudentAccommodation', entityId: 'ad-1' })
    expect(call.metadata).toEqual({ studentId: STUDENT_ID, kind: 'EVALUATION' })
    expectNoPersonalData(call)
  })
})
