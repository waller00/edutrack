import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import express from "express";
import cookieParser from "cookie-parser";
import { signAccessToken } from "../test-utils/bearer-token.js";

const {
  prismaMock,
  sendMailMock,
  createKeycloakUserMock,
  syncKeycloakUserIdentityMock,
  syncRegisteredSsoUserMock,
  logoutKeycloakUserSessionsMock,
  getSsoRegistrationMock,
  consumeSsoRegistrationMock,
  ensureDefaultPermissionsMock,
  getOrgRoleIdMock,
  saveSessionMock,
  newSessionIdMock,
  getSessionMock,
  getRedisMock,
} = vi.hoisted(() => ({
  prismaMock: {
    user: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn().mockResolvedValue({}),
      findFirst: vi.fn(),
    },
    systemSettings: {
      upsert: vi.fn(),
    },
    rolePermission: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    $transaction: vi.fn(),
    emailVerification: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
  },
  sendMailMock: vi.fn().mockResolvedValue(undefined),
  createKeycloakUserMock: vi.fn().mockResolvedValue("kc-id-1"),
  syncKeycloakUserIdentityMock: vi.fn().mockResolvedValue(undefined),
  syncRegisteredSsoUserMock: vi.fn().mockResolvedValue(undefined),
  logoutKeycloakUserSessionsMock: vi.fn().mockResolvedValue(undefined),
  getSsoRegistrationMock: vi.fn().mockResolvedValue(null),
  consumeSsoRegistrationMock: vi.fn().mockResolvedValue(null),
  ensureDefaultPermissionsMock: vi.fn().mockResolvedValue(undefined),
  getOrgRoleIdMock: vi.fn().mockResolvedValue("mock-org-role-id"),
  saveSessionMock: vi.fn().mockResolvedValue(undefined),
  newSessionIdMock: vi.fn().mockReturnValue("perf-sid-1"),
  getSessionMock: vi.fn().mockResolvedValue(null),
  getRedisMock: vi.fn().mockReturnValue(null),
}));

vi.mock("../db/prisma.js", () => ({ prisma: prismaMock }));
vi.mock("../db/redis.js", () => ({ getRedis: getRedisMock, isRedisEnabled: () => false }));
vi.mock("../notifications/email.js", () => ({ sendMail: sendMailMock }));
vi.mock("../auth/keycloak.js", () => ({
  createKeycloakUser: createKeycloakUserMock,
  syncKeycloakUserIdentity: syncKeycloakUserIdentityMock,
  syncRegisteredSsoUser: syncRegisteredSsoUserMock,
  logoutKeycloakUserSessions: logoutKeycloakUserSessionsMock,
  freeKeycloakUsernameIfOrphan: vi.fn().mockResolvedValue(false),
}));
vi.mock("../auth/sso-registration.js", () => ({
  getSsoRegistration: getSsoRegistrationMock,
  consumeSsoRegistration: consumeSsoRegistrationMock,
}));
vi.mock("../auth/session-store.js", () => ({
  newSessionId: newSessionIdMock,
  saveSession: saveSessionMock,
  getSession: getSessionMock,
}));
vi.mock("../identity/org-role-service.js", () => ({
  normalizeOrgRoleCode: (raw: string) => raw.trim().toUpperCase(),
  getOrgRoleIdByCodeOrThrow: getOrgRoleIdMock,
}));
vi.mock("../identity/profile-permissions-repository.js", () => ({
  ensureDefaultProfilePermissionsIfNeeded: ensureDefaultPermissionsMock,
}));

import authRoutes from "./auth.js";

function app() {
  const a = express();
  a.use(express.json());
  a.use(cookieParser());
  a.use("/auth", authRoutes);
  return a;
}

describe("auth routes (cuenta + registro, Keycloak)", () => {
  const authHeader = (role = "STAFF", sub = "user-1") => ({
    Authorization: `Bearer ${signAccessToken({ sub, email: `${sub}@example.com`, role: role as "STAFF" })}`,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    sendMailMock.mockResolvedValue(undefined);
    createKeycloakUserMock.mockResolvedValue("kc-id-1");
    syncKeycloakUserIdentityMock.mockResolvedValue(undefined);
    syncRegisteredSsoUserMock.mockResolvedValue(undefined);
    logoutKeycloakUserSessionsMock.mockResolvedValue(undefined);
    getSsoRegistrationMock.mockResolvedValue(null);
    consumeSsoRegistrationMock.mockResolvedValue(null);
    ensureDefaultPermissionsMock.mockResolvedValue(undefined);
    getOrgRoleIdMock.mockResolvedValue("mock-org-role-id");
    saveSessionMock.mockResolvedValue(undefined);
    newSessionIdMock.mockReturnValue("perf-sid-1");
    getSessionMock.mockResolvedValue(null);
    getRedisMock.mockReturnValue(null);
    prismaMock.emailVerification.findFirst.mockResolvedValue(null);
    prismaMock.emailVerification.create.mockResolvedValue({});
    prismaMock.$transaction.mockImplementation(async (arg: unknown) => {
      if (typeof arg === "function") {
        return (arg as (tx: { user: typeof prismaMock.user }) => Promise<unknown>)({ user: prismaMock.user });
      }
      return Promise.all(arg as Promise<unknown>[]);
    });
    process.env.FRONTEND_URL = "http://frontend.local";
    process.env.NODE_ENV = "test";
    delete process.env.EDUTRACK_PERFORMANCE_AUTH_ENABLED;
    delete process.env.EDUTRACK_PERFORMANCE_AUTH_SECRET;
    delete process.env.EDUTRACK_PERFORMANCE_SESSION_TTL_MINUTES;
  });

  // Evita filtrar FRONTEND_URL a otros archivos de test (vitest corre en un único
  // fork, sin paralelismo de archivos: el env global es compartido).
  const previousFrontendUrl = process.env.FRONTEND_URL;
  afterEach(() => {
    if (previousFrontendUrl === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = previousFrontendUrl;
    delete process.env.EDUTRACK_PERFORMANCE_AUTH_ENABLED;
    delete process.env.EDUTRACK_PERFORMANCE_AUTH_SECRET;
    delete process.env.EDUTRACK_PERFORMANCE_SESSION_TTL_MINUTES;
  });

  it("GET /auth/check-username nombre corto", async () => {
    const res = await request(app()).get("/auth/check-username").query({ u: "ab" });
    expect(res.status).toBe(200);
    expect(res.body.valid).toBe(false);
  });

  it("POST /auth/performance/session queda apagado por defecto", async () => {
    const res = await request(app())
      .post("/auth/performance/session")
      .set("x-edutrack-performance-secret", "secret")
      .send({ identifier: "perf@example.com" });

    expect(res.status).toBe(404);
    expect(saveSessionMock).not.toHaveBeenCalled();
  });

  it("POST /auth/performance/session rechaza secret invalido", async () => {
    process.env.EDUTRACK_PERFORMANCE_AUTH_ENABLED = "true";
    process.env.EDUTRACK_PERFORMANCE_AUTH_SECRET = "expected-secret";

    const res = await request(app())
      .post("/auth/performance/session")
      .set("x-edutrack-performance-secret", "wrong-secret")
      .send({ identifier: "perf@example.com" });

    expect(res.status).toBe(403);
    expect(saveSessionMock).not.toHaveBeenCalled();
  });

  it("POST /auth/performance/session crea sesion para usuario habilitado", async () => {
    process.env.EDUTRACK_PERFORMANCE_AUTH_ENABLED = "true";
    process.env.EDUTRACK_PERFORMANCE_AUTH_SECRET = "expected-secret";
    process.env.EDUTRACK_PERFORMANCE_SESSION_TTL_MINUTES = "15";
    prismaMock.user.findFirst.mockResolvedValue({
      id: "user-perf-1",
      email: "perf@example.com",
      googleId: "kc-perf-1",
      isActive: true,
      isApproved: true,
      lockUntil: null,
      orgRole: { code: "STAFF", active: true },
    });

    const res = await request(app())
      .post("/auth/performance/session")
      .set("x-edutrack-performance-secret", "expected-secret")
      .send({ identifier: "perf@example.com" });

    expect(res.status).toBe(200);
    expect(res.body.sid).toBe("perf-sid-1");
    expect(saveSessionMock).toHaveBeenCalledWith(expect.objectContaining({
      sid: "perf-sid-1",
      userId: "user-perf-1",
      kcId: "kc-perf-1",
      email: "perf@example.com",
      role: "STAFF",
      accessToken: "performance-baseline",
    }));
  });

  it("POST /auth/register crea usuario en Postgres y Keycloak", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({
      id: "u-new",
      email: "nuevo@example.com",
      username: "nuevo.user",
    });
    const res = await request(app())
      .post("/auth/register")
      .send({
        email: "nuevo@example.com",
        password: "Segura123!",
        firstName: "Nuevo",
        lastName: "Usuario",
        phone: "099123456",
      });
    expect(res.status).toBe(200);
    expect(createKeycloakUserMock).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "nuevo@example.com",
        username: "nuevo.user",
      }),
      // Sabe distinguir la cuenta de otro usuario (nunca se toma) de una huérfana.
      { isAppAccount: expect.any(Function) },
    );
    expect(res.body.email).toBe("nuevo@example.com");
  });

  it("POST /auth/register no toma la cuenta de acceso de otro usuario con ese correo: 409 y rollback", async () => {
    // Antes Keycloak reutilizaba esa cuenta y le ponía la contraseña de quien se registraba.
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "u-ajeno", email: "ajeno@example.com", username: "ajeno.user" });
    prismaMock.user.delete.mockResolvedValue({ id: "u-ajeno" });
    createKeycloakUserMock.mockRejectedValueOnce(
      Object.assign(new Error("KEYCLOAK_EMAIL_IN_USE"), { code: "KEYCLOAK_EMAIL_IN_USE" }),
    );

    const res = await request(app())
      .post("/auth/register")
      .send({ email: "ajeno@example.com", password: "Segura123!", firstName: "Otro", lastName: "Usuario" });

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/correo ya tiene una cuenta de acceso/i);
    expect(prismaMock.user.delete).toHaveBeenCalledWith({ where: { id: "u-ajeno" } });
  });

  it("GET /auth/register/sso devuelve prefills de Google", async () => {
    getSsoRegistrationMock.mockResolvedValueOnce({
      kcId: "kc-google-1",
      email: "google@example.com",
      firstName: "Google",
      lastName: "User",
      emailVerified: true,
    });

    const res = await request(app()).get("/auth/register/sso").query({ token: "token-google" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({
      email: "google@example.com",
      firstName: "Google",
      lastName: "User",
      emailLocked: true,
      provider: "google",
    }));
  });

  it("POST /auth/register con token Google no exige contraseña ni crea usuario Keycloak nuevo", async () => {
    getSsoRegistrationMock.mockResolvedValue({
      kcId: "kc-google-1",
      email: "google@example.com",
      firstName: "Google",
      lastName: "User",
      emailVerified: true,
    });
    consumeSsoRegistrationMock.mockResolvedValue({
      kcId: "kc-google-1",
      email: "google@example.com",
    });
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({
      id: "u-google",
      email: "google@example.com",
      username: "google.user",
    });

    const res = await request(app())
      .post("/auth/register")
      .send({
        email: "google@example.com",
        ssoRegistrationToken: "token-google-registration-1",
        firstName: "Google",
        lastName: "User",
        birthdate: "1990-01-01T00:00:00.000Z",
        role: "TEACHER",
      });

    expect(res.status).toBe(200);
    expect(createKeycloakUserMock).not.toHaveBeenCalled();
    expect(syncRegisteredSsoUserMock).toHaveBeenCalledWith(expect.objectContaining({
      kcId: "kc-google-1",
      email: "google@example.com",
      username: "google.user",
      role: "TEACHER",
      emailVerified: true,
    }));
    expect(prismaMock.emailVerification.create).not.toHaveBeenCalled();
    expect(consumeSsoRegistrationMock).toHaveBeenCalledWith("token-google-registration-1");
    // Sin esto el próximo login entraba solo y repetía la pantalla de "espera aprobación".
    expect(logoutKeycloakUserSessionsMock).toHaveBeenCalledWith("kc-google-1");
  });

  it("POST /auth/register con Google completa el alta aunque no pueda cerrar la sesión de Keycloak", async () => {
    getSsoRegistrationMock.mockResolvedValue({
      kcId: "kc-google-2",
      email: "google2@example.com",
      firstName: "Google",
      lastName: "Dos",
      emailVerified: true,
    });
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "u-google-2", email: "google2@example.com", username: "google.dos" });
    logoutKeycloakUserSessionsMock.mockRejectedValueOnce(new Error("kc logout 500"));
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const res = await request(app())
      .post("/auth/register")
      .send({
        email: "google2@example.com",
        ssoRegistrationToken: "token-google-registration-2",
        firstName: "Google",
        lastName: "Dos",
        birthdate: "1990-01-01T00:00:00.000Z",
        role: "TEACHER",
      });

    expect(res.status).toBe(200);
    expect(prismaMock.user.delete).not.toHaveBeenCalled();
  });

  it("POST /auth/verify token válido", async () => {
    prismaMock.emailVerification.findUnique.mockResolvedValue({
      token: "12345678901234567890123456789012",
      userId: "u1",
      usedAt: null,
      expiresAt: new Date("2099-01-01T00:00:00.000Z"),
    });
    const res = await request(app())
      .post("/auth/verify")
      .send({ token: "12345678901234567890123456789012" });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it("GET /auth/me devuelve perfil sin campos legacy", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "u@example.com",
      name: "Usuario",
      emailVerifiedAt: new Date(),
      username: "u.test",
      nationalId: "12345678",
      nationalIdDocumentExpiresAt: null,
      firstName: "U",
      lastName: "Test",
      phone: null,
      birthdate: new Date("1990-01-01"),
      isApproved: true,
      approvedAt: new Date(),
      isActive: true,
      orgRole: { code: "STAFF", label: "Personal" },
    });
    const res = await request(app()).get("/auth/me").set(authHeader());
    expect(res.status).toBe(200);
    expect(res.body.role).toBe("STAFF");
    expect(res.body.roleLabel).toBe("Personal");
    expect(res.body.passwordHash).toBeUndefined();
    expect(res.body.twoFactorEnabled).toBeUndefined();
    expect(res.body.hasPassword).toBeUndefined();
  });

  it("GET /auth/me marca needsProfileCompletion cuando faltan datos", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "u@example.com",
      name: "Usuario",
      emailVerifiedAt: null,
      username: null,
      nationalId: null,
      nationalIdDocumentExpiresAt: null,
      firstName: null,
      lastName: null,
      phone: null,
      birthdate: null,
      isApproved: false,
      approvedAt: null,
      isActive: true,
      orgRole: { code: "STAFF" },
    });
    const res = await request(app()).get("/auth/me").set(authHeader());
    expect(res.status).toBe(200);
    expect(res.body.needsProfileCompletion).toBe(true);
    // El menú lo arma el frontend a partir de `permissions`; ya no se devuelve navLinks.
    expect(res.body.navLinks).toBeUndefined();
    expect(Array.isArray(res.body.permissions)).toBe(true);
  });

  it("GET /auth/check-username disponible cuando no existe", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const res = await request(app()).get("/auth/check-username").query({ u: "nuevo.user" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ available: true, valid: true });
  });

  it("POST /auth/register valida body inválido", async () => {
    const res = await request(app())
      .post("/auth/register")
      .send({ email: "no-es-email", password: "x" });
    expect(res.status).toBe(400);
  });

  it("POST /auth/register rechaza email ya registrado", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: "u-existente" });
    const res = await request(app())
      .post("/auth/register")
      .send({
        email: "repetido@example.com",
        password: "Segura123!",
        firstName: "Repe",
        lastName: "Tido",
      });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/Correo/i);
  });

  it("POST /auth/register rechaza celular inválido", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const res = await request(app())
      .post("/auth/register")
      .send({
        email: "tel@example.com",
        password: "Segura123!",
        firstName: "Tel",
        lastName: "Malo",
        phone: "1234567",
      });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Celular/i);
  });

  it("POST /auth/register devuelve 503 si falla Keycloak (un 502 lo taparía Cloudflare)", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({
      id: "u-kc-fail",
      email: "kcfail@example.com",
      username: "kc.fail",
    });
    createKeycloakUserMock.mockRejectedValueOnce(new Error("kc down"));
    const res = await request(app())
      .post("/auth/register")
      .send({
        email: "kcfail@example.com",
        password: "Segura123!",
        firstName: "Kc",
        lastName: "Fail",
      });
    expect(res.status).toBe(503);
  });

  it("POST /auth/register no deja pedir el perfil de Administrador", async () => {
    const res = await request(app())
      .post("/auth/register")
      .send({ email: "intruso@example.com", password: "Segura123!", firstName: "In", lastName: "Truso", role: "ADMIN" });

    expect(res.status).toBe(400);
    // Sin enumerar los perfiles válidos (el mensaje de zod los listaba).
    expect(res.body.message).toBe("Elegí un perfil válido.");
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it("POST /auth/register corta por IP con 429 al pasarse del límite", async () => {
    let count = 0;
    getRedisMock.mockReturnValue({ incr: async () => ++count, expire: async () => 1, ttl: async () => 1800 });
    const send = () =>
      request(app())
        .post("/auth/register")
        .send({ email: "x@example.com", password: "Segura123!", firstName: "X", lastName: "Y", role: "ADMIN" });
    for (let i = 0; i < 20; i++) expect((await send()).status).toBe(400);
    const limited = await send();
    expect(limited.status).toBe(429);
    expect(limited.headers["retry-after"]).toBe("1800");
  });

  it("GET /auth/check-username corta por IP: no sirve para recorrer usuarios", async () => {
    let count = 0;
    getRedisMock.mockReturnValue({ incr: async () => ++count, expire: async () => 1, ttl: async () => 600 });
    const check = () => request(app()).get("/auth/check-username").query({ u: "ab" });
    for (let i = 0; i < 60; i++) expect((await check()).status).toBe(200);
    expect((await check()).status).toBe(429);
  });

  it("GET /auth/check-username no mira correos: con ?email= responde como un usuario vacío", async () => {
    const res = await request(app()).get("/auth/check-username").query({ email: "admin@edutrack-uy.com" });
    expect(res.body).toEqual({ available: false, valid: false });
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it("POST /auth/register acepta Dirección y Adscripto (quedan pendientes de aprobación)", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "u-dir", email: "dir@example.com", username: "dir.ector" });
    for (const role of ["DIRECCION", "ADSCRIPTO"]) {
      const res = await request(app())
        .post("/auth/register")
        .send({ email: "dir@example.com", password: "Segura123!", firstName: "Dir", lastName: "Ector", role });
      expect(res.status, role).toBe(200);
    }
    expect(getOrgRoleIdMock).toHaveBeenCalledWith("DIRECCION");
    expect(getOrgRoleIdMock).toHaveBeenCalledWith("ADSCRIPTO");
  });

  it("POST /auth/register devuelve 409 si Prisma detecta duplicado durante el alta", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const duplicate = new Error("Unique constraint failed") as Error & { code?: string };
    duplicate.code = "P2002";
    prismaMock.user.create.mockRejectedValueOnce(duplicate);

    const res = await request(app())
      .post("/auth/register")
      .send({
        email: "race@example.com",
        password: "Segura123!",
        firstName: "Race",
        lastName: "Condition",
      });

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/registrado/i);
    expect(createKeycloakUserMock).not.toHaveBeenCalled();
  });

  it("POST /auth/verify rechaza token vencido", async () => {
    prismaMock.emailVerification.findUnique.mockResolvedValue({
      token: "12345678901234567890123456789012",
      userId: "u1",
      usedAt: null,
      expiresAt: new Date("2000-01-01T00:00:00.000Z"),
    });
    const res = await request(app())
      .post("/auth/verify")
      .send({ token: "12345678901234567890123456789012" });
    expect(res.status).toBe(400);
  });

  it("POST /auth/verify/resend genera nuevo token", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "u@example.com",
      emailVerifiedAt: null,
    });
    prismaMock.emailVerification.create.mockResolvedValue({});
    const res = await request(app()).post("/auth/verify/resend").set(authHeader());
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(prismaMock.emailVerification.create).toHaveBeenCalled();
  });

  it("PUT /auth/profile actualiza nombre", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "user-1@example.com",
      nationalId: "12345678",
      firstName: "Viejo",
      lastName: "Nombre",
      isApproved: false,
    });
    prismaMock.user.update.mockResolvedValue({ id: "user-1" });
    const res = await request(app())
      .put("/auth/profile")
      .set(authHeader())
      .send({ firstName: "Nuevo", lastName: "Apellido" });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(prismaMock.user.update).toHaveBeenCalled();
  });

  it("PUT /auth/profile actualiza correo desde datos personales", async () => {
    prismaMock.user.findUnique
      .mockResolvedValueOnce({
        id: "user-1",
        email: "viejo@example.com",
        nationalId: "12345678",
        firstName: "Viejo",
        lastName: "Nombre",
        isApproved: false,
      })
      .mockResolvedValueOnce(null);
    prismaMock.user.update.mockResolvedValue({ id: "user-1" });
    const res = await request(app())
      .put("/auth/profile")
      .set(authHeader())
      .send({ email: "Nuevo@Example.com" });
    expect(res.status).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { email: "nuevo@example.com", emailVerifiedAt: null },
    });
  });

  it("PUT /auth/profile permite a un ADMIN cambiar el rol", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      nationalId: "12345678",
      firstName: "Admin",
      lastName: "User",
      isApproved: true,
    });
    prismaMock.user.update.mockResolvedValue({ id: "user-1" });
    const res = await request(app())
      .put("/auth/profile")
      .set(authHeader("ADMIN", "admin-1"))
      .send({ role: "TEACHER" });
    expect(res.status).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalled();
  });

  it("POST /auth/register rechaza cédula ya registrada", async () => {
    prismaMock.user.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "u-con-ci" });
    const res = await request(app())
      .post("/auth/register")
      .send({
        email: "ci@example.com",
        password: "Segura123!",
        firstName: "Con",
        lastName: "Cedula",
        nationalId: "11111111",
      });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/Cédula|Documento/i);
  });

  it("GET /auth/me tolera fallo al inicializar permisos", async () => {
    ensureDefaultPermissionsMock.mockRejectedValueOnce(new Error("db down"));
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "u@example.com",
      name: "Usuario",
      emailVerifiedAt: new Date(),
      username: "u.test",
      nationalId: "12345678",
      nationalIdDocumentExpiresAt: null,
      firstName: "U",
      lastName: "Test",
      phone: null,
      birthdate: new Date("1990-01-01"),
      isApproved: true,
      approvedAt: new Date(),
      isActive: true,
      orgRole: { code: "STAFF" },
    });
    const res = await request(app()).get("/auth/me").set(authHeader());
    expect(res.status).toBe(200);
    expect(res.body.role).toBe("STAFF");
  });

  it("PUT /auth/profile devuelve 409 si el username está en uso", async () => {
    prismaMock.user.findUnique
      .mockResolvedValueOnce({
        id: "user-1",
        nationalId: "12345678",
        firstName: "Viejo",
        lastName: "Nombre",
        isApproved: false,
      })
      .mockResolvedValueOnce({ id: "otro-user", username: "tomado" });
    const res = await request(app())
      .put("/auth/profile")
      .set(authHeader())
      .send({ username: "tomado" });
    expect(res.status).toBe(409);
  });

  // --- Registro: manejo de errores inesperados ---
  function registerBody(extra: Record<string, unknown> = {}) {
    return {
      email: "err@example.com",
      password: "Segura123!",
      firstName: "Err",
      lastName: "Handler",
      ...extra,
    };
  }

  it("POST /auth/register mapea P2003 a 400 (rol inválido)", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const e = new Error("fk") as Error & { code?: string };
    e.code = "P2003";
    prismaMock.user.create.mockRejectedValueOnce(e);
    const res = await request(app()).post("/auth/register").send(registerBody());
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Rol/i);
  });

  it("POST /auth/register mapea ROLE_NOT_FOUND a 400", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockRejectedValueOnce(new Error("ROLE_NOT_FOUND: STAFF"));
    const res = await request(app()).post("/auth/register").send(registerBody());
    expect(res.status).toBe(400);
  });

  it("POST /auth/register mapea P2025 a 400 (sesión no disponible)", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const e = new Error("missing") as Error & { code?: string };
    e.code = "P2025";
    prismaMock.user.create.mockRejectedValueOnce(e);
    const res = await request(app()).post("/auth/register").send(registerBody());
    expect(res.status).toBe(400);
  });

  it("POST /auth/register devuelve 500 ante error inesperado", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockRejectedValueOnce(new Error("boom"));
    const res = await request(app()).post("/auth/register").send(registerBody());
    expect(res.status).toBe(500);
  });

  // --- Registro SSO: token vencido y email que no coincide ---
  it("POST /auth/register con ssoToken vencido devuelve 400", async () => {
    getSsoRegistrationMock.mockResolvedValue(null);
    const res = await request(app())
      .post("/auth/register")
      .send(registerBody({ ssoRegistrationToken: "x".repeat(30), password: undefined }));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Google/i);
  });

  it("POST /auth/register exige contraseña cuando no hay SSO", async () => {
    const res = await request(app())
      .post("/auth/register")
      .send(registerBody({ password: undefined }));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/contraseña/i);
  });

  it("POST /auth/register con Google acepta la contraseña vacía que manda el formulario", async () => {
    // El alta con Google no muestra el campo de contraseña y el formulario envía "". Pedirla ahí
    // deja al usuario trabado: el mensaje habla de un campo que no está en pantalla.
    getSsoRegistrationMock.mockResolvedValue({
      kcId: "kc-1",
      email: "nuevo@example.com",
      emailVerified: true,
    });
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "u-sso", email: "nuevo@example.com", username: "nuevo" });

    const res = await request(app())
      .post("/auth/register")
      .send(registerBody({ email: "nuevo@example.com", password: "", ssoRegistrationToken: "x".repeat(30) }));

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ email: "nuevo@example.com" });
    expect(prismaMock.user.create).toHaveBeenCalled();
  });

  it("POST /auth/register sin SSO sigue rechazando la contraseña vacía", async () => {
    const res = await request(app())
      .post("/auth/register")
      .send(registerBody({ password: "" }));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/contraseña/i);
  });

  it("POST /auth/register rechaza email que no coincide con Google", async () => {
    getSsoRegistrationMock.mockResolvedValue({
      kcId: "kc-1",
      email: "otro@example.com",
      emailVerified: true,
    });
    const res = await request(app())
      .post("/auth/register")
      .send(registerBody({ ssoRegistrationToken: "x".repeat(30), password: undefined }));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/no coincide/i);
  });

  // --- Registro sin prueba de vida: el control es la aprobación manual ---
  it("POST /auth/register crea la cuenta sin prueba de vida y la deja pendiente de aprobación", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "u-new", email: "err@example.com", username: "err.handler" });

    // Un cliente viejo que todavía mande `livenessToken` no rompe: el campo se ignora.
    const res = await request(app())
      .post("/auth/register")
      .send(registerBody({ livenessToken: "11111111-1111-4111-8111-111111111111" }));

    expect(res.status).toBe(200);
    const data = prismaMock.user.create.mock.calls[0][0].data;
    expect(data.isApproved).toBe(false);
    expect(data).not.toHaveProperty("livenessVerifiedAt");
    // Primero verificar el correo: el registro manda el enlace y la pantalla ofrece reenviarlo.
    expect(res.body.emailVerificationRequired).toBe(true);
    await vi.waitFor(() => expect(sendMailMock).toHaveBeenCalled());
    expect(prismaMock.emailVerification.findFirst).not.toHaveBeenCalled();
  });

  // --- Perfil: cédula y rol ---
  const validCi = "12345672";

  it("PUT /auth/profile rechaza cédula con formato inválido", async () => {
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: "user-1",
      email: "u@example.com",
      nationalId: null,
      firstName: "U",
      lastName: "T",
    });
    const res = await request(app())
      .put("/auth/profile")
      .set(authHeader())
      .send({ nationalId: "123456" });
    expect(res.status).not.toBe(200);
  });

  it("PUT /auth/profile devuelve conflicto si la cédula ya existe", async () => {
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ id: "user-1", email: "u@example.com", nationalId: null })
      .mockResolvedValueOnce({ id: "otro", nationalId: validCi });
    const res = await request(app())
      .put("/auth/profile")
      .set(authHeader())
      .send({ nationalId: validCi });
    expect(res.status).not.toBe(200);
  });

  it("PUT /auth/profile prohíbe a no-admin cambiar una cédula ya establecida", async () => {
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ id: "user-1", email: "u@example.com", nationalId: "87654321" })
      .mockResolvedValueOnce(null);
    const res = await request(app())
      .put("/auth/profile")
      .set(authHeader())
      .send({ nationalId: validCi });
    expect(res.status).not.toBe(200);
  });

  it("PUT /auth/profile devuelve 400 si el rol no se puede resolver", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "admin-1",
      nationalId: "12345678",
      firstName: "Admin",
      lastName: "User",
      isApproved: true,
    });
    getOrgRoleIdMock.mockRejectedValueOnce(new Error("ROLE_NOT_FOUND"));
    const res = await request(app())
      .put("/auth/profile")
      .set(authHeader("ADMIN", "admin-1"))
      .send({ role: "TEACHER" });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Rol/i);
  });

  // --- Perfil: sincronización de correo con Keycloak (requiere bffSession) ---
  function appWithSession(session: Record<string, unknown>) {
    const a = express();
    a.use(express.json());
    a.use(cookieParser());
    a.use((req, _res, next) => {
      (req as any).bffSession = session;
      next();
    });
    a.use("/auth", authRoutes);
    return a;
  }

  it("PUT /auth/profile sincroniza correo en Keycloak y actualiza la sesión", async () => {
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ id: "user-1", email: "viejo@example.com", nationalId: "12345678" })
      .mockResolvedValueOnce(null);
    prismaMock.user.update.mockResolvedValue({ id: "user-1" });
    const session: Record<string, unknown> = { kcId: "kc-1", email: "viejo@example.com" };
    const res = await request(appWithSession(session))
      .put("/auth/profile")
      .set(authHeader())
      .send({ email: "nuevo@example.com" });
    expect(res.status).toBe(200);
    expect(syncKeycloakUserIdentityMock).toHaveBeenCalledWith(
      expect.objectContaining({ kcId: "kc-1", email: "nuevo@example.com" }),
    );
    expect(saveSessionMock).toHaveBeenCalled();
  });

  it("PUT /auth/profile no guarda nada si el correo no se pudo cambiar en Keycloak", async () => {
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ id: "user-1", email: "viejo@example.com", nationalId: "12345678" })
      .mockResolvedValueOnce(null);
    syncKeycloakUserIdentityMock.mockRejectedValueOnce(new Error("kc down"));
    const res = await request(appWithSession({ kcId: "kc-1" }))
      .put("/auth/profile")
      .set(authHeader())
      .send({ email: "nuevo@example.com" });
    // Nunca 502: Cloudflare cambia la página y el mensaje no llega.
    expect(res.status).toBe(503);
    expect(res.body.message).toMatch(/Probá de nuevo/);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  // Guardado sólo en EduTrack, el próximo login lo pisaba con el nombre viejo de Keycloak.
  const leopo = { id: "user-1", email: "l@example.com", nationalId: "12345678", firstName: "Leopo", lastName: "Guimenez " };

  it("PUT /auth/profile cambia el nombre también en Keycloak, sin tocar correo ni usuario", async () => {
    prismaMock.user.findUnique.mockResolvedValue(leopo);
    prismaMock.user.update.mockResolvedValue({ id: "user-1" });
    const res = await request(appWithSession({ kcId: "kc-1" }))
      .put("/auth/profile")
      .set(authHeader())
      .send({ email: "l@example.com", firstName: " Leopoldo ", lastName: "Giménez" });
    expect(res.status).toBe(200);
    expect(syncKeycloakUserIdentityMock).toHaveBeenCalledTimes(1);
    expect(syncKeycloakUserIdentityMock.mock.calls[0][0]).toStrictEqual({
      kcId: "kc-1",
      firstName: "Leopoldo",
      lastName: "Giménez",
      requireAccount: true,
    });
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { firstName: "Leopoldo", lastName: "Giménez", name: "Leopoldo Giménez" },
    });
  });

  it("PUT /auth/profile no dice que guardó el nombre si Keycloak no lo tomó", async () => {
    prismaMock.user.findUnique.mockResolvedValue(leopo);
    syncKeycloakUserIdentityMock.mockRejectedValueOnce(new Error("kc down"));
    const res = await request(appWithSession({ kcId: "kc-1" }))
      .put("/auth/profile")
      .set(authHeader())
      .send({ firstName: "Leopoldo", lastName: "Giménez" });
    expect(res.status).toBe(503);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it.each([
    ['Keycloak update user error 400: {"field":"firstName","errorMessage":"error-person-name-invalid-character"}', 400, /signo/],
    ['Keycloak update user error 409: {"errorMessage":"User exists with same email"}', 409, /Correo/],
  ])("PUT /auth/profile explica el rechazo de Keycloak: %s", async (detail, status, message) => {
    prismaMock.user.findUnique.mockResolvedValue(leopo);
    syncKeycloakUserIdentityMock.mockRejectedValueOnce(new Error(detail));
    const res = await request(appWithSession({ kcId: "kc-1" }))
      .put("/auth/profile")
      .set(authHeader())
      .send({ firstName: "Leo<poldo" });
    expect(res.status).toBe(status);
    expect(res.body.message).toMatch(message);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("PUT /auth/profile guarda el celular aunque Keycloak falle, si nombre y correo son los mismos", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ ...leopo, lastName: "Guimenez" });
    prismaMock.user.update.mockResolvedValue({ id: "user-1" });
    syncKeycloakUserIdentityMock.mockRejectedValueOnce(new Error("kc down"));
    const res = await request(appWithSession({ kcId: "kc-1" }))
      .put("/auth/profile")
      .set(authHeader())
      .send({ email: "l@example.com", firstName: "Leopo", lastName: "Guimenez", phone: "+59899123456" });
    expect(res.status).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ phone: "+59899123456" }) }),
    );
  });

  // --- verify/resend: casos sin envío ---
  it("POST /auth/verify/resend responde ok aunque el usuario no exista", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const res = await request(app()).post("/auth/verify/resend").set(authHeader());
    expect(res.status).toBe(200);
    expect(prismaMock.emailVerification.create).not.toHaveBeenCalled();
  });

  it("POST /auth/verify/resend no reenvía si el correo ya está verificado", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "u@example.com",
      emailVerifiedAt: new Date(),
    });
    const res = await request(app()).post("/auth/verify/resend").set(authHeader());
    expect(res.status).toBe(200);
    expect(prismaMock.emailVerification.create).not.toHaveBeenCalled();
  });

  // --- verify/request: reenvío sin estar aprobado (la cuenta recién registrada) ---
  const pendingUser = {
    id: "u-pend",
    email: "nuevo@example.com",
    emailVerifiedAt: null,
    isApproved: false,
    isActive: true,
  };

  it("POST /auth/verify/request reenvía por email a una cuenta sin verificar", async () => {
    prismaMock.user.findFirst.mockResolvedValue(pendingUser);
    const res = await request(app()).post("/auth/verify/request").send({ email: "Nuevo@Example.com " });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, cooldownSeconds: 60 });
    expect(prismaMock.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: { equals: "Nuevo@Example.com", mode: "insensitive" } } }),
    );
    expect(prismaMock.emailVerification.create).toHaveBeenCalled();
    const mail = sendMailMock.mock.calls[0][0];
    expect(mail.to).toBe("nuevo@example.com");
    expect(mail.subject).toBe("Verificá tu correo en EduTrack");
    expect(mail.html).toMatch(/administración revisa tu cuenta/);
  });

  it("POST /auth/verify/request usa la sesión de una cuenta todavía sin aprobar", async () => {
    getSessionMock.mockResolvedValue({ userId: "u-pend" });
    prismaMock.user.findUnique.mockResolvedValue(pendingUser);
    const res = await request(app()).post("/auth/verify/request").set("Cookie", "sid=s-1").send({});

    expect(res.status).toBe(200);
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "u-pend" } }));
    expect(sendMailMock).toHaveBeenCalledTimes(1);
  });

  it("POST /auth/verify/request responde igual si el correo no existe (no revela cuentas)", async () => {
    prismaMock.user.findFirst.mockResolvedValue(null);
    const res = await request(app()).post("/auth/verify/request").send({ email: "nadie@example.com" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, cooldownSeconds: 60 });
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("POST /auth/verify/request no reenvía a una cuenta ya verificada ni a una dada de baja", async () => {
    prismaMock.user.findFirst.mockResolvedValueOnce({ ...pendingUser, emailVerifiedAt: new Date() });
    await request(app()).post("/auth/verify/request").send({ email: "nuevo@example.com" });
    prismaMock.user.findFirst.mockResolvedValueOnce({ ...pendingUser, isActive: false });
    await request(app()).post("/auth/verify/request").send({ email: "nuevo@example.com" });
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("POST /auth/verify/request respeta la espera entre envíos", async () => {
    prismaMock.user.findFirst.mockResolvedValue(pendingUser);
    prismaMock.emailVerification.findFirst.mockResolvedValue({ createdAt: new Date(Date.now() - 10_000) });
    const res = await request(app()).post("/auth/verify/request").send({ email: "nuevo@example.com" });
    expect(res.status).toBe(200);
    expect(prismaMock.emailVerification.create).not.toHaveBeenCalled();
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("POST /auth/verify/request con email inválido responde ok sin buscar", async () => {
    const res = await request(app()).post("/auth/verify/request").send({ email: "no-es-mail" });
    expect(res.status).toBe(200);
    expect(prismaMock.user.findFirst).not.toHaveBeenCalled();
  });

  it("POST /auth/verify avisa que falta la aprobación", async () => {
    prismaMock.emailVerification.findUnique.mockResolvedValue({
      token: "12345678901234567890123456789012",
      userId: "u1",
      usedAt: null,
      expiresAt: new Date("2099-01-01T00:00:00.000Z"),
    });
    prismaMock.user.update.mockResolvedValue({ isApproved: false });
    const res = await request(app()).post("/auth/verify").send({ token: "12345678901234567890123456789012" });
    expect(res.body).toEqual({ ok: true, pendingApproval: true });
  });

  it("GET /auth/register/sso devuelve 404 si el token no existe", async () => {
    getSsoRegistrationMock.mockResolvedValue(null);
    const res = await request(app()).get("/auth/register/sso").query({ token: "no-existe" });
    expect(res.status).toBe(404);
  });

  // --- /me: permisos por rol ---
  function meRow(extra: Record<string, unknown> = {}) {
    return {
      id: "user-1",
      email: "u@example.com",
      name: "Usuario",
      emailVerifiedAt: new Date(),
      username: "u.test",
      nationalId: "12345678",
      nationalIdDocumentExpiresAt: null,
      firstName: "U",
      lastName: "Test",
      phone: null,
      birthdate: new Date("1990-01-01"),
      isApproved: true,
      approvedAt: new Date(),
      isActive: true,
      orgRole: { code: "STAFF" },
      ...extra,
    };
  }

  it("GET /auth/me mapea permisos con scope ALL y own", async () => {
    prismaMock.user.findUnique.mockResolvedValue(meRow());
    prismaMock.rolePermission.findMany.mockResolvedValueOnce([
      { permission: { code: "events.read" }, scope: "ALL" },
      { permission: { code: "events.write" }, scope: "OWN" },
    ]);
    const res = await request(app()).get("/auth/me").set(authHeader());
    expect(res.status).toBe(200);
    expect(res.body.permissions).toEqual([
      { id: "events.read", scope: "all" },
      { id: "events.write", scope: "own" },
    ]);
    expect(res.body.permissionIds).toEqual(["events.read", "events.write"]);
  });

  it("GET /auth/me tolera fallo al consultar permisos", async () => {
    prismaMock.user.findUnique.mockResolvedValue(meRow());
    prismaMock.rolePermission.findMany.mockRejectedValueOnce(new Error("db down"));
    const res = await request(app()).get("/auth/me").set(authHeader());
    expect(res.status).toBe(200);
    expect(res.body.permissions).toEqual([]);
  });

  it("GET /auth/me devuelve 401 si el usuario no existe", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const res = await request(app()).get("/auth/me").set(authHeader());
    expect(res.status).toBe(401);
  });

  // --- Registro: rol inválido, placeholder SSO, username con 2do apellido ---
  it("POST /auth/register devuelve 400 si el rol no se resuelve", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    getOrgRoleIdMock.mockRejectedValueOnce(new Error("ROLE_NOT_FOUND"));
    const res = await request(app()).post("/auth/register").send(registerBody());
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Rol/i);
  });

  it("POST /auth/register completa cuenta placeholder de Google", async () => {
    getSsoRegistrationMock.mockResolvedValue({
      kcId: "kc-ph",
      email: "ph@example.com",
      emailVerified: true,
    });
    prismaMock.user.findUnique.mockResolvedValue({
      id: "u-ph",
      email: "ph@example.com",
      username: "ph.user",
      isActive: true,
      isApproved: false,
    });
    prismaMock.user.update.mockResolvedValue({ id: "u-ph", email: "ph@example.com", username: "ph.user" });
    const res = await request(app())
      .post("/auth/register")
      .send(registerBody({ email: "ph@example.com", password: undefined, ssoRegistrationToken: "x".repeat(30) }));
    expect(res.status).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalled();
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it("POST /auth/register genera username con inicial del segundo apellido", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "u-2", email: "dl@example.com", username: "dario.de" });
    const res = await request(app())
      .post("/auth/register")
      .send(registerBody({ email: "dl@example.com", firstName: "Dario", lastName: "De Leon" }));
    expect(res.status).toBe(200);
  });

  // --- Perfil: cédula válida seteada por admin, body inválido ---
  it("PUT /auth/profile permite a un ADMIN setear la cédula", async () => {
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ id: "admin-1", email: "a@example.com", nationalId: null, isApproved: true })
      .mockResolvedValueOnce(null);
    prismaMock.user.update.mockResolvedValue({ id: "admin-1" });
    const res = await request(app())
      .put("/auth/profile")
      .set(authHeader("ADMIN", "admin-1"))
      .send({ nationalId: validCi });
    expect(res.status).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ nationalId: validCi }) }),
    );
  });

  it("PUT /auth/profile rechaza username con caracteres inválidos", async () => {
    const res = await request(app())
      .put("/auth/profile")
      .set(authHeader())
      .send({ username: "no validos!" });
    expect(res.status).toBe(400);
  });

  it("POST /auth/verify rechaza body inválido", async () => {
    const res = await request(app()).post("/auth/verify").send({ token: "corto" });
    expect(res.status).toBe(400);
  });
});
