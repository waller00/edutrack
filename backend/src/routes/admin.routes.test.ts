import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import express from "express";
import cookieParser from "cookie-parser";
import { Prisma } from "@prisma/client";
import { signAccessToken } from "../test-utils/bearer-token.js";
import { computeCICheckDigit } from "../identity/uruguay-ci.js";
import type { BuiltinProfileRole } from "../identity/profile-permissions-defaults.js";
import { DEFAULT_PROFILE_PERMISSIONS } from "../identity/profile-permissions-defaults.js";

const {
  prismaMock,
  requestPasswordResetMock,
  createKeycloakUserMock,
  syncKeycloakUserIdentityByEmailMock,
  deleteKeycloakUserByEmailMock,
  sendApprovalEmailMock,
  sendRejectionEmailMock,
} = vi.hoisted(() => ({
  sendApprovalEmailMock: vi.fn().mockResolvedValue(undefined),
  sendRejectionEmailMock: vi.fn().mockResolvedValue(undefined),
  requestPasswordResetMock: vi.fn().mockResolvedValue(true),
  createKeycloakUserMock: vi.fn().mockResolvedValue("kc-id-1"),
  syncKeycloakUserIdentityByEmailMock: vi.fn().mockResolvedValue(undefined),
  deleteKeycloakUserByEmailMock: vi.fn().mockResolvedValue(true),
  prismaMock: {
    user: {
      count: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    substitution: {
      deleteMany: vi.fn(),
      count: vi.fn().mockResolvedValue(0),
    },
    event: { count: vi.fn().mockResolvedValue(0) },
    attendance: { count: vi.fn().mockResolvedValue(0) },
    medicalLeave: { count: vi.fn().mockResolvedValue(0) },
    orgRole: {
      upsert: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    permission: {
      upsert: vi.fn(),
      updateMany: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    rolePermission: {
      count: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      create: vi.fn(),
    },
    auditLog: {
      findMany: vi.fn(),
      count: vi.fn(),
      create: vi.fn().mockResolvedValue({ id: "a1" }),
    },
    schoolYear: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
    systemSettings: {
      upsert: vi.fn(),
      findUnique: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

function permIdForCode(code: string) {
  return `perm-${code.replace(/\./g, "-")}`;
}

function orgRoleRowId(role: BuiltinProfileRole) {
  return `rid-${role}`;
}

function rowsFromDefaultProfileMatrix() {
  const rows: any[] = [];
  for (const role of ["ADMIN", "TEACHER", "STAFF"] as BuiltinProfileRole[]) {
    for (const p of DEFAULT_PROFILE_PERMISSIONS[role]) {
      rows.push({
        roleId: orgRoleRowId(role),
        permissionId: permIdForCode(p.id),
        enabled: p.enabled,
        scope: p.scope === "all" ? "ALL" : "OWN",
        label: p.label,
        permission: { code: p.id, module: p.module, action: p.action, isSystem: true },
        orgRole: { code: role },
      });
    }
  }
  return rows;
}

function permissionCatalogRows() {
  const byCode = new Map<string, { id: string; code: string; module: string; action: string; isSystem: boolean }>();
  for (const row of rowsFromDefaultProfileMatrix()) {
    byCode.set(row.permission.code, {
      id: row.permissionId,
      code: row.permission.code,
      module: row.permission.module,
      action: row.permission.action,
      isSystem: row.permission.isSystem,
      roleGrants: [{ label: row.label }],
    });
  }
  return [...byCode.values()];
}

vi.mock("../db/prisma.js", () => ({ prisma: prismaMock }));
const { cancelActiveWorkMock, deactivationImpactMock } = vi.hoisted(() => ({
  cancelActiveWorkMock: vi.fn(),
  deactivationImpactMock: vi.fn(),
}));
vi.mock("../services/user-deactivation.js", () => ({ cancelActiveWork: cancelActiveWorkMock, deactivationImpact: deactivationImpactMock }));
vi.mock("../auth/password-reset.js", () => ({
  requestPasswordReset: requestPasswordResetMock,
}));
vi.mock("../auth/keycloak.js", () => ({
  createKeycloakUser: createKeycloakUserMock,
  syncKeycloakUserIdentityByEmail: syncKeycloakUserIdentityByEmailMock,
  deleteKeycloakUserByEmail: deleteKeycloakUserByEmailMock,
  freeKeycloakUsernameIfOrphan: vi.fn().mockResolvedValue(false),
}));
vi.mock("../notifications/account-decision.js", () => ({
  sendApprovalEmail: sendApprovalEmailMock,
  sendRejectionEmail: sendRejectionEmailMock,
}));
vi.mock("@prisma/client", () => ({
  Prisma: {
    PrismaClientKnownRequestError: class PrismaClientKnownRequestError extends Error {
      code: string;
      clientVersion: string;
      meta?: Record<string, unknown>;

      constructor(message: string, options: { code: string; clientVersion: string; meta?: Record<string, unknown> }) {
        super(message);
        this.name = "PrismaClientKnownRequestError";
        this.code = options.code;
        this.clientVersion = options.clientVersion;
        this.meta = options.meta;
      }
    },
  },
  AuditAction: {
    USER_CREATED_BY_ADMIN: "USER_CREATED_BY_ADMIN",
    USER_UPDATED_BY_ADMIN: "USER_UPDATED_BY_ADMIN",
    USER_DELETED_BY_ADMIN: "USER_DELETED_BY_ADMIN",
    USER_REJECTED_BY_ADMIN: "USER_REJECTED_BY_ADMIN",
    USER_ACCOUNT_LOCK_TOGGLED: "USER_ACCOUNT_LOCK_TOGGLED",
    ADMIN_PASSWORD_RESET_ISSUED: "ADMIN_PASSWORD_RESET_ISSUED",
    SYSTEM_SETTINGS_UPDATED: "SYSTEM_SETTINGS_UPDATED",
  },
}));

import adminRoutes from "./admin.js";

function app() {
  const a = express();
  a.use(express.json());
  a.use(cookieParser());
  a.use("/admin", adminRoutes);
  return a;
}

const adminHdr = () => ({
  Authorization: `Bearer ${signAccessToken({ sub: "adm", email: "a@a.com", role: "ADMIN" })}`,
});

describe("admin routes (prisma mock)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.orgRole.upsert.mockResolvedValue({});
    prismaMock.orgRole.findFirst.mockImplementation((args: { where: { code: string } }) => {
      const code = args?.where?.code;
      return Promise.resolve({ id: orgRoleRowId(code as BuiltinProfileRole), code, active: true });
    });
    prismaMock.orgRole.findMany.mockResolvedValue([
      { code: "ADMIN", label: "Administrador" },
      { code: "STAFF", label: "Staff" },
      { code: "TEACHER", label: "Docente" },
    ]);
    prismaMock.orgRole.findUnique.mockImplementation((args: { where: { code: string } }) =>
      Promise.resolve({ id: orgRoleRowId(args.where.code as BuiltinProfileRole), code: args.where.code }),
    );
    prismaMock.rolePermission.count.mockResolvedValue(1);
    prismaMock.permission.findMany.mockResolvedValue(permissionCatalogRows());
    prismaMock.schoolYear.findFirst.mockResolvedValue(null);
    prismaMock.schoolYear.findUnique.mockResolvedValue(null);
    createKeycloakUserMock.mockResolvedValue("kc-id-1");
    syncKeycloakUserIdentityByEmailMock.mockResolvedValue(undefined);
    prismaMock.$transaction.mockImplementation(async (input: any) => {
      if (typeof input === "function") return input(prismaMock);
      return Promise.all(input);
    });
    prismaMock.user.findFirst.mockResolvedValue(null);
    prismaMock.user.findUnique.mockResolvedValue({
      id: "u1",
      orgRole: { code: "TEACHER" },
      firstName: "A",
      lastName: "B",
      name: "A B",
      roleId: orgRoleRowId("TEACHER"),
      username: "teacher1",
      nationalId: null,
      nationalIdDocumentExpiresAt: null,
      isApproved: true,
      approvedAt: new Date("2020-01-01T00:00:00.000Z"),
      isActive: true,
    });
    prismaMock.auditLog.findMany.mockResolvedValue([]);
    prismaMock.auditLog.count.mockResolvedValue(0);
    prismaMock.auditLog.create.mockResolvedValue({ id: "audit-1" });
  });

  it("GET /admin/users paginado", async () => {
    prismaMock.user.count.mockResolvedValue(2);
    prismaMock.user.findMany.mockResolvedValue([
      { id: "1", email: "a@a.com", orgRole: { code: "TEACHER" }, biometricMappings: [{ id: "bm-1" }] },
    ]);
    const res = await request(app()).get("/admin/users?page=1&pageSize=10").set(adminHdr());
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({ id: "1", role: "TEACHER", biometricLinked: true });
    expect(res.body.data[0]).not.toHaveProperty("biometricMappings");
    expect(prismaMock.user.findMany.mock.calls[0][0].select.biometricMappings).toEqual({
      where: { isActive: true },
      select: { id: true },
      take: 1,
    });
  });

  it("GET /admin/users con filtro q arma OR", async () => {
    prismaMock.user.count.mockResolvedValue(0);
    prismaMock.user.findMany.mockResolvedValue([]);
    await request(app()).get("/admin/users?q=juan").set(adminHdr());
    expect(prismaMock.user.findMany).toHaveBeenCalled();
    const arg = prismaMock.user.findMany.mock.calls[0][0];
    expect(arg.where.AND).toEqual(
      expect.arrayContaining([
        { NOT: { orgRole: { code: "ADMIN" } } },
        expect.objectContaining({ OR: expect.any(Array) }),
      ]),
    );
  });

  it("GET /admin/users capea pageSize y filtra por role", async () => {
    prismaMock.user.count.mockResolvedValue(0);
    prismaMock.user.findMany.mockResolvedValue([]);
    const res = await request(app()).get("/admin/users?pageSize=999&role=STAFF").set(adminHdr());
    expect(res.status).toBe(200);
    const arg = prismaMock.user.findMany.mock.calls[0][0];
    expect(arg.take).toBe(100);
    expect(arg.where.AND).toEqual(
      expect.arrayContaining([{ NOT: { orgRole: { code: "ADMIN" } } }, { orgRole: { code: "STAFF" } }]),
    );
  });

  it("GET /admin/users filtros aprobación activo verificado bloqueo y documento", async () => {
    prismaMock.user.count.mockResolvedValue(0);
    prismaMock.user.findMany.mockResolvedValue([]);
    const res = await request(app())
      .get(
        "/admin/users?approved=false&active=true&verified=true&locked=false&docExpiring=true",
      )
      .set(adminHdr());
    expect(res.status).toBe(200);
    const arg = prismaMock.user.findMany.mock.calls[0][0];
    expect(arg.where.AND).toEqual(
      expect.arrayContaining([
        { NOT: { orgRole: { code: "ADMIN" } } },
        { isApproved: false },
        { isActive: true },
        { emailVerifiedAt: { not: null } },
        { OR: [{ lockUntil: null }, { lockUntil: { lte: expect.any(Date) } }] },
        {
          nationalIdDocumentExpiresAt: { not: null, gte: expect.any(Date), lte: expect.any(Date) },
        },
      ]),
    );
  });

  it("POST /admin/users 400 body inválido", async () => {
    const res = await request(app()).post("/admin/users").set(adminHdr()).send({ email: "bad" });
    expect(res.status).toBe(400);
  });

  it("POST /admin/users con un correo inválido lo dice en castellano", async () => {
    // "ana@liceo" pasa la validación del navegador: el mensaje del servidor es lo que se ve.
    const res = await request(app()).post("/admin/users").set(adminHdr()).send({ email: "ana@liceo", role: "TEACHER" });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("El correo no es válido: tiene que tener la forma nombre@ejemplo.com.");
  });

  describe("GET/PUT/POST /admin/profiles (matriz en Prisma)", () => {
    beforeEach(() => {
      prismaMock.rolePermission.count.mockResolvedValue(50);
      prismaMock.rolePermission.findMany.mockResolvedValue(rowsFromDefaultProfileMatrix());
      prismaMock.permission.findUnique.mockImplementation((args: { where: { code?: string } }) => {
        const code = args?.where?.code;
        if (!code) return Promise.resolve(null);
        return Promise.resolve({
          id: permIdForCode(code),
          code,
          module: "m",
          action: "a",
          isSystem: true,
        });
      });
      prismaMock.rolePermission.findUnique.mockImplementation(
        (args: { where: { roleId_permissionId: { roleId: string; permissionId: string } } }) => {
          const { roleId, permissionId } = args.where.roleId_permissionId;
          const hit = rowsFromDefaultProfileMatrix().find((r) => r.roleId === roleId && r.permissionId === permissionId);
          return Promise.resolve(hit ? { roleId, permissionId } : null);
        },
      );
      prismaMock.rolePermission.update.mockResolvedValue({});
      prismaMock.rolePermission.create.mockResolvedValue({});
      prismaMock.permission.create.mockResolvedValue({
        id: "new-perm",
        code: "reportes.read",
        module: "Reportes",
        action: "read",
        isSystem: false,
      });
    });

    it("GET /admin/profiles devuelve perfiles por rol", async () => {
      const res = await request(app()).get("/admin/profiles").set(adminHdr());
      expect(res.status).toBe(200);
      expect(res.body.roles).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ role: "TEACHER", label: "Docente" }),
          expect.objectContaining({ role: "ADMIN", label: "Administrador" }),
        ]),
      );
      const teacher = res.body.roles.find((role: unknown) => (role as { role: string }).role === "TEACHER") as {
        permissions: unknown[];
      };
      const staff = res.body.roles.find((role: unknown) => (role as { role: string }).role === "STAFF") as {
        permissions: unknown[];
      };
      expect(teacher.permissions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "attendance.read", source: "system" }),
          expect.objectContaining({ id: "events.read", source: "system" }),
          expect.objectContaining({ id: "licenses.read", source: "system" }),
        ]),
      );
      expect(teacher.permissions).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "events.create" }),
          expect.objectContaining({ id: "events.update" }),
          expect.objectContaining({ id: "licenses.create" }),
        ]),
      );
      expect(staff.permissions).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "attendance.create" }),
          expect.objectContaining({ id: "licenses.create" }),
        ]),
      );
    });

    it("GET /admin/profiles no re-siembra la matriz: eso es del arranque", async () => {
      // Re-sembrar en cada carga era lento y revertía lo recién guardado (permisos y nombres).
      const res = await request(app()).get("/admin/profiles").set(adminHdr());
      expect(res.status).toBe(200);
      expect(prismaMock.permission.upsert).not.toHaveBeenCalled();
      expect(prismaMock.rolePermission.updateMany).not.toHaveBeenCalled();
      expect(prismaMock.orgRole.upsert).not.toHaveBeenCalled();
    });

    it("GET /admin/profiles dice qué permisos fija el sistema en cada perfil", async () => {
      const res = await request(app()).get("/admin/profiles").set(adminHdr());
      const admin = res.body.roles.find((role: { role: string }) => role.role === "ADMIN");
      expect(admin.locks["gradebook.grade"]).toEqual({
        enabled: true,
        scope: "all",
        reason: "Administración edita todo, también las libretas.",
      });
    });

    it("PUT /admin/profiles/:role/permissions/:id 409 si el permiso lo fija el sistema", async () => {
      const res = await request(app())
        .put("/admin/profiles/ADMIN/permissions/gradebook.grade")
        .set(adminHdr())
        .send({ enabled: false });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("PERMISSION_LOCKED");
      expect(prismaMock.rolePermission.update).not.toHaveBeenCalled();
    });

    it("PUT /admin/profiles/:role/permissions/:id actualiza la matriz sin tocar usuarios", async () => {
      const snapshot = structuredClone(rowsFromDefaultProfileMatrix());
      const teacherRead = snapshot.find((r) => r.orgRole.code === "TEACHER" && r.permission.code === "attendance.read");
      if (teacherRead) teacherRead.enabled = false;
      prismaMock.rolePermission.findMany.mockResolvedValue(snapshot);
      const res = await request(app())
        .put("/admin/profiles/TEACHER/permissions/attendance.read")
        .set(adminHdr())
        .send({ enabled: false, scope: "own" });
      expect(res.status).toBe(200);
      const teacher = res.body.roles.find((role: unknown) => (role as { role: string }).role === "TEACHER") as {
        permissions: { id: string; enabled: boolean }[];
      };
      const permission = teacher.permissions.find((p) => p.id === "attendance.read");
      expect(permission?.enabled).toBe(false);
      expect(prismaMock.user.update).not.toHaveBeenCalled();
    });

    it("POST /admin/profiles/:role/permissions crea permiso nuevo", async () => {
      const extra: any[] = [];
      prismaMock.permission.create.mockResolvedValue({
        id: "new-perm-id",
        code: "reportes.read",
        module: "Reportes",
        action: "read",
        isSystem: false,
      });
      prismaMock.rolePermission.create.mockImplementation(async ({ data }: { data: any }) => {
        const code = (Object.keys(DEFAULT_PROFILE_PERMISSIONS) as BuiltinProfileRole[]).find((rc) => orgRoleRowId(rc) === data.roleId) ?? "TEACHER";
        extra.push({
          roleId: data.roleId,
          permissionId: data.permissionId,
          enabled: data.enabled,
          scope: data.scope,
          label: data.label,
          orgRole: { code },
          permission: {
            code: "reportes.read",
            module: "Reportes",
            action: "read",
            isSystem: false,
          },
        });
        return {};
      });
      prismaMock.rolePermission.findMany.mockImplementation(async () => [...rowsFromDefaultProfileMatrix(), ...extra]);
      const res = await request(app())
        .post("/admin/profiles/TEACHER/permissions")
        .set(adminHdr())
        .send({ module: "Reportes", action: "read", label: "Ver mis reportes", scope: "own" });
      expect(res.status).toBe(201);
      const teacher = res.body.roles.find((role: unknown) => (role as { role: string }).role === "TEACHER") as {
        permissions: { id: string; label: string }[];
      };
      expect(teacher.permissions).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: "reportes.read", label: "Ver mis reportes" })]),
      );
    });
  });

  it("POST /admin/users 409 email existente", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: "x" });
    const res = await request(app())
      .post("/admin/users")
      .set(adminHdr())
      .send({ email: "e@e.com", role: "STAFF" });
    expect(res.status).toBe(409);
  });

  it("POST /admin/users 400 si role es ADMIN", async () => {
    const res = await request(app())
      .post("/admin/users")
      .set(adminHdr())
      .send({ email: "a@a.com", role: "ADMIN" });
    expect(res.status).toBe(400);
  });

  it("POST /admin/users 400 si username tiene caracteres inválidos", async () => {
    const res = await request(app())
      .post("/admin/users")
      .set(adminHdr())
      .send({ email: "new@e.com", role: "TEACHER", username: "mal usuario!" });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Usuario inválido/i);
  });

  it("POST /admin/users 201 crea", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "new-id" });
    const res = await request(app())
      .post("/admin/users")
      .set(adminHdr())
      .send({ email: "new@e.com", role: "TEACHER", username: "userabc" });
    expect(res.status).toBe(200);
    expect(res.body.id).toBe("new-id");
    expect(createKeycloakUserMock).toHaveBeenCalledWith(
      {
        email: "new@e.com",
        username: "userabc",
        role: "TEACHER",
        emailVerified: false,
      },
      // Sabe distinguir la cuenta de otro usuario (nunca se toma) de una huérfana.
      { isAppAccount: expect.any(Function) },
    );
  });

  it("POST /admin/users 409 + rollback si el correo ya es de la cuenta de acceso de otro usuario", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.findFirst.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "new-id" });
    prismaMock.user.delete.mockResolvedValue({ id: "new-id" });
    createKeycloakUserMock.mockRejectedValueOnce(
      Object.assign(new Error("KEYCLOAK_EMAIL_IN_USE"), { code: "KEYCLOAK_EMAIL_IN_USE" }),
    );
    const res = await request(app())
      .post("/admin/users")
      .set(adminHdr())
      .send({ email: "new@e.com", role: "TEACHER", username: "userabc" });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/correo ya tiene una cuenta de acceso/i);
    expect(prismaMock.user.delete).toHaveBeenCalledWith({ where: { id: "new-id" } });
  });

  it("POST /admin/users 409 si el username ya existe en la app", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.findFirst.mockResolvedValue({ id: "otro" });
    const res = await request(app())
      .post("/admin/users")
      .set(adminHdr())
      .send({ email: "new@e.com", role: "TEACHER", username: "userabc" });
    expect(res.status).toBe(409);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it("POST /admin/users 409 + rollback si el username está tomado en Keycloak", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.findFirst.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "new-id" });
    prismaMock.user.delete.mockResolvedValue({ id: "new-id" });
    createKeycloakUserMock.mockRejectedValueOnce(
      Object.assign(new Error("KEYCLOAK_USERNAME_TAKEN"), { code: "KEYCLOAK_USERNAME_TAKEN" }),
    );
    const res = await request(app())
      .post("/admin/users")
      .set(adminHdr())
      .send({ email: "new@e.com", role: "TEACHER", username: "userabc" });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/nombre de usuario/i);
    expect(prismaMock.user.delete).toHaveBeenCalledWith({ where: { id: "new-id" } });
  });

  it("POST /admin/users 502 + rollback si Keycloak falla por otro motivo", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.findFirst.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: "new-id" });
    prismaMock.user.delete.mockResolvedValue({ id: "new-id" });
    createKeycloakUserMock.mockRejectedValueOnce(new Error("Keycloak down"));
    const res = await request(app())
      .post("/admin/users")
      .set(adminHdr())
      .send({ email: "new@e.com", role: "TEACHER", username: "userabc" });
    expect(res.status).toBe(502);
    expect(prismaMock.user.delete).toHaveBeenCalledWith({ where: { id: "new-id" } });
  });

  it("PUT /admin/users/:id 404 si no existe", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const res = await request(app()).put("/admin/users/missing").set(adminHdr()).send({ firstName: "X" });
    expect(res.status).toBe(404);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("PUT /admin/users/:id 403 no dar de baja a administrador", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "adm",
      orgRole: { code: "ADMIN" },
      firstName: "A",
      lastName: "B",
    });
    const res = await request(app()).put("/admin/users/adm").set(adminHdr()).send({ isActive: false });
    expect(res.status).toBe(403);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("PUT /admin/users/:id 403 no promover a ADMIN", async () => {
    const res = await request(app()).put("/admin/users/u1").set(adminHdr()).send({ role: "ADMIN" });
    expect(res.status).toBe(403);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  describe("Secretaría gestiona cuentas, no perfiles", () => {
    const secretariaHdr = () => ({
      Authorization: `Bearer ${signAccessToken({ sub: "sec", email: "s@s.com", role: "SECRETARIA" })}`,
    });

    it("no se cambia su propio perfil", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ id: "sec", orgRole: { code: "SECRETARIA" }, firstName: "S", lastName: "C" });
      const res = await request(app()).put("/admin/users/sec").set(secretariaHdr()).send({ role: "DIRECCION" });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("OWN_ROLE_CHANGE");
      expect(prismaMock.user.update).not.toHaveBeenCalled();
    });

    it("le cambia el perfil a otra persona", async () => {
      prismaMock.user.update.mockResolvedValue({});
      const res = await request(app()).put("/admin/users/u1").set(secretariaHdr()).send({ role: "DIRECCION" });
      expect(res.status).toBe(200);
      expect(prismaMock.user.update).toHaveBeenCalled();
    });

    it("no edita la cuenta de Administración", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ id: "adm", orgRole: { code: "ADMIN" }, firstName: "A", lastName: "B" });
      const res = await request(app()).put("/admin/users/adm").set(secretariaHdr()).send({ username: "otro" });
      expect(res.status).toBe(403);
      expect(prismaMock.user.update).not.toHaveBeenCalled();
    });

    it("lee los perfiles para asignarlos, pero no los gestiona", async () => {
      prismaMock.orgRole.findMany.mockResolvedValueOnce([]);
      expect((await request(app()).get("/admin/org-roles").set(secretariaHdr())).status).toBe(200);
      expect((await request(app()).get("/admin/profiles").set(secretariaHdr())).status).toBe(403);
      expect((await request(app()).post("/admin/org-roles").set(secretariaHdr()).send({ code: "X1", label: "X" })).status).toBe(403);
    });

    it("la auditoría es sólo de Administración", async () => {
      for (const role of ["SECRETARIA", "DIRECCION", "ADSCRIPTO"]) {
        const hdr = { Authorization: `Bearer ${signAccessToken({ sub: "x", email: "x@x.com", role })}` };
        expect((await request(app()).get("/admin/audit-logs").set(hdr)).status, role).toBe(403);
      }
    });

    it("las mensualidades son de Secretaría, no de Dirección", async () => {
      const hdr = (role: string) => ({ Authorization: `Bearer ${signAccessToken({ sub: "x", email: "x@x.com", role })}` });
      expect((await request(app()).get("/admin/tuition").set(hdr("DIRECCION"))).status).toBe(403);
      expect((await request(app()).get("/admin/tuition").set(hdr("ADSCRIPTO"))).status).toBe(403);
      expect((await request(app()).get("/admin/system-settings").set(hdr("DIRECCION"))).status).toBe(403);
    });
  });

  it("PUT /admin/users/:id 400 cédula inválida", async () => {
    const res = await request(app())
      .put("/admin/users/u1")
      .set(adminHdr())
      .send({ nationalId: "abcdef" });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Cédula/i);
  });

  it("PUT /admin/users/:id ok actualiza nombre", async () => {
    prismaMock.user.update.mockResolvedValue({});
    const res = await request(app())
      .put("/admin/users/u1")
      .set(adminHdr())
      .send({ firstName: "Ana", lastName: "López" });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it("PUT /admin/users/:id 409 cédula ya usada por otro", async () => {
    const d = computeCICheckDigit("3045865");
    const nationalId = `3.045.865-${d}`;
    prismaMock.user.findFirst.mockResolvedValueOnce({ id: "other-user" });
    const res = await request(app())
      .put("/admin/users/u1")
      .set(adminHdr())
      .send({ nationalId });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/cédula ya está asignada/i);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("PUT /admin/users/:id 409 por violación única Prisma (P2002)", async () => {
    const d = computeCICheckDigit("3045865");
    const nationalId = `3.045.865-${d}`;
    prismaMock.user.findFirst.mockResolvedValue(null);
    const err = new Prisma.PrismaClientKnownRequestError("Unique", {
      code: "P2002",
      clientVersion: "0.0.0",
      meta: { target: ["nationalId"] },
    });
    prismaMock.user.update.mockRejectedValueOnce(err);
    const res = await request(app())
      .put("/admin/users/u1")
      .set(adminHdr())
      .send({ nationalId });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/cédula ya está asignada/i);
  });

  it("PUT /admin/users/:id normaliza cédula válida", async () => {
    const d = computeCICheckDigit("3045865");
    const nationalId = `3.045.865-${d}`;
    prismaMock.user.update.mockResolvedValue({});
    const res = await request(app())
      .put("/admin/users/u1")
      .set(adminHdr())
      .send({ nationalId });
    expect(res.status).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ nationalId: `3045865${d}` }),
      }),
    );
  });

  it("PUT /admin/users/:id no aprueba una cuenta con el correo sin verificar", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "u1",
      orgRole: { code: "TEACHER" },
      isApproved: false,
      emailVerifiedAt: null,
    });
    const res = await request(app()).put("/admin/users/u1").set(adminHdr()).send({ isApproved: true });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/no verificó su correo/i);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("PUT /admin/users/:id aprueba si en la misma edición marca el correo como verificado", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "u1",
      orgRole: { code: "TEACHER" },
      email: "t@e.com",
      isApproved: false,
      emailVerifiedAt: null,
    });
    prismaMock.user.update.mockResolvedValue({});
    const res = await request(app())
      .put("/admin/users/u1")
      .set(adminHdr())
      .send({ isApproved: true, emailVerified: true });
    expect(res.status).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ isApproved: true, emailVerifiedAt: expect.any(Date) }) }),
    );
  });

  it("PUT /admin/users/:id aprueba una cuenta con el correo verificado", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "u1",
      orgRole: { code: "TEACHER" },
      email: "t@e.com",
      firstName: "Ana",
      isApproved: false,
      emailVerifiedAt: new Date("2026-10-01T00:00:00.000Z"),
    });
    prismaMock.user.update.mockResolvedValue({});
    const res = await request(app()).put("/admin/users/u1").set(adminHdr()).send({ isApproved: true });
    expect(res.status).toBe(200);
    expect(sendApprovalEmailMock).toHaveBeenCalledWith({ email: "t@e.com", firstName: "Ana" });
  });

  it("PUT /admin/users/:id no manda el correo de aprobación si ya estaba aprobada", async () => {
    prismaMock.user.update.mockResolvedValue({});
    const res = await request(app()).put("/admin/users/u1").set(adminHdr()).send({ isApproved: true, firstName: "Otra" });
    expect(res.status).toBe(200);
    expect(sendApprovalEmailMock).not.toHaveBeenCalled();
  });

  it("PUT /admin/users/:id actualiza aprobación e inactividad", async () => {
    prismaMock.user.update.mockResolvedValue({});
    const res = await request(app())
      .put("/admin/users/u1")
      .set(adminHdr())
      .send({ isApproved: false, isActive: false });
    expect(res.status).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "u1" },
        data: expect.objectContaining({ isApproved: false, approvedAt: null, isActive: false }),
      }),
    );
  });

  describe("dar de baja: lo pasado queda, lo que viene se cancela", () => {
    const IMPACT = { seriesEnded: 3, eventsCancelled: 1, substitutions: 2, biometric: true };

    it("al dar de baja a alguien activo cancela lo que tenía por delante y lo devuelve", async () => {
      prismaMock.user.update.mockResolvedValue({});
      cancelActiveWorkMock.mockResolvedValue(IMPACT);
      prismaMock.user.findUnique.mockImplementation(async () => ({ id: "u1", email: "t@e.com", isActive: true, isApproved: true, orgRole: { code: "TEACHER" } }));
      const res = await request(app()).put("/admin/users/u1").set(adminHdr()).send({ isActive: false });
      expect(res.status).toBe(200);
      expect(res.body.deactivation).toEqual(IMPACT);
      expect(cancelActiveWorkMock).toHaveBeenCalledWith("u1", expect.objectContaining({ actorUserId: expect.any(String) }));
    });

    it("si ya estaba de baja, o si se da de alta, no cancela nada", async () => {
      prismaMock.user.update.mockResolvedValue({});
      prismaMock.user.findUnique.mockImplementation(async () => ({ id: "u1", email: "t@e.com", isActive: false, isApproved: true, orgRole: { code: "TEACHER" } }));
      await request(app()).put("/admin/users/u1").set(adminHdr()).send({ isActive: false });
      await request(app()).put("/admin/users/u1").set(adminHdr()).send({ isActive: true });
      expect(cancelActiveWorkMock).not.toHaveBeenCalled();
    });

    it("GET /admin/users/:id/deactivation-impact dice qué se cancelaría", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ id: "u1" });
      deactivationImpactMock.mockResolvedValue(IMPACT);
      const res = await request(app()).get("/admin/users/u1/deactivation-impact").set(adminHdr());
      expect(res.status).toBe(200);
      expect(res.body).toEqual(IMPACT);
      prismaMock.user.findUnique.mockResolvedValue(null);
      expect((await request(app()).get("/admin/users/nadie/deactivation-impact").set(adminHdr())).status).toBe(404);
    });
  });

  it("DELETE /admin/users/:id ya no existe: un usuario se da de baja, nunca se borra", async () => {
    // Borrar dejaba sin autor la auditoría, las notas, los visados y las marcas cargadas a mano.
    prismaMock.user.findUnique.mockResolvedValue({ id: "u1", email: "u1@a.com", isActive: false, orgRole: { code: "TEACHER" } });
    const res = await request(app()).delete("/admin/users/u1").set(adminHdr());
    expect(res.status).toBe(404);
    expect(prismaMock.user.delete).not.toHaveBeenCalled();
    expect(deleteKeycloakUserByEmailMock).not.toHaveBeenCalled();
  });

  describe("bajas: nadie se da de baja a sí mismo, y las cuentas de gestión las da de baja Administración", () => {
    const hdr = (role: string, sub: string) => ({ Authorization: `Bearer ${signAccessToken({ sub, email: `${sub}@e.com`, role })}` });
    const account = (id: string, role: string, extra: Record<string, unknown> = {}) => ({
      id,
      email: `${id}@e.com`,
      firstName: "N",
      lastName: "A",
      isActive: true,
      isApproved: true,
      orgRole: { code: role },
      ...extra,
    });

    beforeEach(() => {
      prismaMock.user.update.mockResolvedValue({});
      cancelActiveWorkMock.mockResolvedValue({ seriesEnded: 0, eventsCancelled: 0, substitutions: 0, biometric: false });
    });

    it("Secretaría no se da de baja ni se pasa a pendiente a sí misma", async () => {
      prismaMock.user.findUnique.mockImplementation(async () => account("sec", "SECRETARIA"));
      for (const body of [{ isActive: false }, { isApproved: false }]) {
        const res = await request(app()).put("/admin/users/sec").set(hdr("SECRETARIA", "sec")).send(body);
        expect(res.status).toBe(403);
        expect(res.body.code).toBe("OWN_ACCOUNT_STATUS");
      }
      expect(prismaMock.user.update).not.toHaveBeenCalled();
      expect(cancelActiveWorkMock).not.toHaveBeenCalled();
    });

    it("Secretaría sigue editando sus datos: la ficha reenvía el estado actual y eso no es darse de baja", async () => {
      prismaMock.user.findUnique.mockImplementation(async () => account("sec", "SECRETARIA"));
      const res = await request(app())
        .put("/admin/users/sec")
        .set(hdr("SECRETARIA", "sec"))
        .send({ firstName: "Ana", isActive: true, isApproved: true, role: "SECRETARIA" });
      expect(res.status).toBe(200);
      expect(prismaMock.user.update).toHaveBeenCalled();
    });

    it("Secretaría no da de baja, ni pasa a pendiente, ni le cambia el perfil a otra Secretaría, a Dirección o a Adscripción", async () => {
      for (const role of ["SECRETARIA", "DIRECCION", "ADSCRIPTO"]) {
        prismaMock.user.findUnique.mockImplementation(async () => account("otra", role));
        for (const body of [{ isActive: false }, { isApproved: false }, { role: "TEACHER" }]) {
          const res = await request(app()).put("/admin/users/otra").set(hdr("SECRETARIA", "sec")).send(body);
          expect(res.status, `${role} ${JSON.stringify(body)}`).toBe(403);
          expect(res.body.code).toBe("MANAGEMENT_ACCOUNT_ADMIN_ONLY");
        }
      }
      expect(prismaMock.user.update).not.toHaveBeenCalled();
      expect(cancelActiveWorkMock).not.toHaveBeenCalled();
    });

    it("Administración sí da de baja a una Secretaría", async () => {
      prismaMock.user.findUnique.mockImplementation(async () => account("otra", "SECRETARIA"));
      const res = await request(app()).put("/admin/users/otra").set(adminHdr()).send({ isActive: false });
      expect(res.status).toBe(200);
      expect(cancelActiveWorkMock).toHaveBeenCalledWith("otra", expect.anything());
    });

    it("Secretaría sigue dando de baja a docentes y personal", async () => {
      prismaMock.user.findUnique.mockImplementation(async () => account("doc", "TEACHER"));
      const res = await request(app()).put("/admin/users/doc").set(hdr("SECRETARIA", "sec")).send({ isActive: false });
      expect(res.status).toBe(200);
      expect(cancelActiveWorkMock).toHaveBeenCalledWith("doc", expect.anything());
    });

    it("Secretaría sigue revisando una solicitud pendiente de Dirección: le puede cambiar el perfil", async () => {
      prismaMock.user.findUnique.mockImplementation(async () => account("pend", "DIRECCION", { isApproved: false }));
      const res = await request(app()).put("/admin/users/pend").set(hdr("SECRETARIA", "sec")).send({ role: "TEACHER", isApproved: false });
      expect(res.status).toBe(200);
    });
  });

  describe("POST /admin/users/:id/reject", () => {
    const noActivity = {
      events: 0,
      assignedEvents: 0,
      attendances: 0,
      medicalLeaves: 0,
      gradeBooks: 0,
      substitutionsAsOriginal: 0,
      substitutionsAsSubstitute: 0,
      studentRollCallsTaken: 0,
    };
    const pending = (over: Record<string, unknown> = {}) => ({
      id: "u1",
      email: "u1@a.com",
      firstName: "Ana",
      isApproved: false,
      emailVerifiedAt: new Date("2026-10-01T00:00:00.000Z"),
      moodleUserId: null,
      orgRole: { code: "TEACHER" },
      _count: noActivity,
      ...over,
    });

    it("borra la cuenta y su acceso, y avisa con el motivo", async () => {
      prismaMock.user.findUnique.mockResolvedValue(pending());
      prismaMock.user.delete.mockResolvedValue({ id: "u1" });
      const res = await request(app())
        .post("/admin/users/u1/reject")
        .set(adminHdr())
        .send({ reason: "  No trabaja en el liceo  " });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true, notified: true });
      expect(prismaMock.user.delete).toHaveBeenCalledWith({ where: { id: "u1" } });
      expect(deleteKeycloakUserByEmailMock).toHaveBeenCalledWith("u1@a.com");
      expect(sendRejectionEmailMock).toHaveBeenCalledWith({
        email: "u1@a.com",
        firstName: "Ana",
        reason: "No trabaja en el liceo",
      });
      expect(prismaMock.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ action: "USER_REJECTED_BY_ADMIN", entityId: "u1" }),
        }),
      );
    });

    it("no avisa a un correo sin verificar, pero igual borra", async () => {
      prismaMock.user.findUnique.mockResolvedValue(pending({ emailVerifiedAt: null }));
      prismaMock.user.delete.mockResolvedValue({ id: "u1" });
      const res = await request(app()).post("/admin/users/u1/reject").set(adminHdr()).send({});
      expect(res.status).toBe(200);
      expect(res.body.notified).toBe(false);
      expect(prismaMock.user.delete).toHaveBeenCalled();
      expect(sendRejectionEmailMock).not.toHaveBeenCalled();
    });

    it("si el correo falla, la cuenta queda borrada igual y lo informa", async () => {
      prismaMock.user.findUnique.mockResolvedValue(pending());
      prismaMock.user.delete.mockResolvedValue({ id: "u1" });
      sendRejectionEmailMock.mockRejectedValueOnce(new Error("Brevo 500"));
      const res = await request(app()).post("/admin/users/u1/reject").set(adminHdr()).send({});
      expect(res.status).toBe(200);
      expect(res.body.notified).toBe(false);
    });

    it("404 si no existe", async () => {
      prismaMock.user.findUnique.mockResolvedValue(null);
      const res = await request(app()).post("/admin/users/x/reject").set(adminHdr()).send({});
      expect(res.status).toBe(404);
    });

    it("403 con el administrador", async () => {
      prismaMock.user.findUnique.mockResolvedValue(pending({ orgRole: { code: "ADMIN" } }));
      const res = await request(app()).post("/admin/users/u1/reject").set(adminHdr()).send({});
      expect(res.status).toBe(403);
      expect(prismaMock.user.delete).not.toHaveBeenCalled();
    });

    it("409 si la cuenta ya está aprobada", async () => {
      prismaMock.user.findUnique.mockResolvedValue(pending({ isApproved: true }));
      const res = await request(app()).post("/admin/users/u1/reject").set(adminHdr()).send({});
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/dala de baja/i);
      expect(prismaMock.user.delete).not.toHaveBeenCalled();
    });

    it.each([
      ["eventos asignados", { _count: { ...noActivity, assignedEvents: 2 } }],
      ["cuenta Moodle", { moodleUserId: 77 }],
    ])("409 si ya tiene actividad (%s)", async (_label, over) => {
      prismaMock.user.findUnique.mockResolvedValue(pending(over));
      const res = await request(app()).post("/admin/users/u1/reject").set(adminHdr()).send({});
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/actividad/i);
      expect(prismaMock.user.delete).not.toHaveBeenCalled();
      expect(sendRejectionEmailMock).not.toHaveBeenCalled();
    });

    it("400 si el motivo es demasiado largo", async () => {
      const res = await request(app())
        .post("/admin/users/u1/reject")
        .set(adminHdr())
        .send({ reason: "x".repeat(501) });
      expect(res.status).toBe(400);
    });
  });

  it("PUT /admin/users/:id/lock", async () => {
    prismaMock.user.update.mockResolvedValue({});
    const res = await request(app()).put("/admin/users/u1/lock?lock=true").set(adminHdr());
    expect(res.status).toBe(200);
    expect(prismaMock.user.findUnique).toHaveBeenCalled();
  });

  it("PUT /admin/users/:id/lock 403 no bloquear administrador", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ orgRole: { code: "ADMIN" } });
    const res = await request(app()).put("/admin/users/adm/lock?lock=true").set(adminHdr());
    expect(res.status).toBe(403);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("PUT /admin/users/:id/lock permite desbloquear", async () => {
    prismaMock.user.update.mockResolvedValue({});
    const res = await request(app()).put("/admin/users/u1/lock?lock=false").set(adminHdr());
    expect(res.status).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ lockUntil: null, failedLoginAttempts: 0 }),
      }),
    );
  });

  it("POST /admin/users/:id/password/reset manda el correo de EduTrack", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ orgRole: { code: "STAFF" }, email: "u@example.com" });
    const res = await request(app()).post("/admin/users/u1/password/reset").set(adminHdr());
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(requestPasswordResetMock).toHaveBeenCalledWith("u@example.com");
  });

  it("POST /admin/users/:id/password/reset avisa si el correo no salió", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ orgRole: { code: "STAFF" }, email: "u@example.com" });
    requestPasswordResetMock.mockResolvedValueOnce(false);
    const res = await request(app()).post("/admin/users/u1/password/reset").set(adminHdr());
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/No se envió/);
  });

  it("POST /admin/users/:id/password/reset 403 para administrador", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ orgRole: { code: "ADMIN" }, email: "admin@e.com" });
    const res = await request(app()).post("/admin/users/adm/password/reset").set(adminHdr());
    expect(res.status).toBe(403);
  });

  it("403 sin rol ADMIN", async () => {
    const tok = signAccessToken({ sub: "t", email: "t@t.com", role: "TEACHER" });
    const res = await request(app()).get("/admin/users").set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(403);
  });

  describe("GET /admin/audit-logs/users", () => {
    it("busca por nombre o correo, pagina y solo selecciona datos del selector", async () => {
      const users = [{ id: "u1", name: "Ana García", email: "ana@example.com" }];
      prismaMock.user.count.mockResolvedValue(45);
      prismaMock.user.findMany.mockResolvedValue(users);
      const res = await request(app())
        .get("/admin/audit-logs/users?page=2&pageSize=20&q=%20Ana%20")
        .set(adminHdr());
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ total: 45, page: 2, pageSize: 20, data: users });
      const where = { OR: [
        { name: { contains: "Ana", mode: "insensitive" } },
        { email: { contains: "Ana", mode: "insensitive" } },
        { username: { contains: "Ana", mode: "insensitive" } },
        { firstName: { contains: "Ana", mode: "insensitive" } },
        { lastName: { contains: "Ana", mode: "insensitive" } },
      ] };
      expect(prismaMock.user.count).toHaveBeenCalledWith({ where });
      expect(prismaMock.user.findMany).toHaveBeenCalledWith({
        where, skip: 20, take: 20,
        orderBy: [{ name: "asc" }, { id: "asc" }],
        select: { id: true, name: true, email: true },
      });
    });

    it("lista también administradores y usuarios inactivos para consultar su historial", async () => {
      prismaMock.user.count.mockResolvedValue(0);
      prismaMock.user.findMany.mockResolvedValue([]);
      const res = await request(app()).get("/admin/audit-logs/users").set(adminHdr());
      expect(res.status).toBe(200);
      expect(prismaMock.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: {}, skip: 0, take: 20,
      }));
    });

    it.each(["page=0", "pageSize=51", "q=" + "a".repeat(121)])("rechaza parámetros inválidos: %s", async (query) => {
      const res = await request(app()).get("/admin/audit-logs/users?" + query).set(adminHdr());
      expect(res.status).toBe(400);
      expect(prismaMock.user.findMany).not.toHaveBeenCalled();
    });

    it("requiere autenticación y lectura de auditoría con alcance global", async () => {
      expect((await request(app()).get("/admin/audit-logs/users")).status).toBe(401);
      const own = await request(app()).get("/admin/audit-logs/users").set({
        Authorization: `Bearer ${signAccessToken({ sub: "teacher", email: "t@example.com", role: "TEACHER" })}`,
      });
      expect(own.status).toBe(403);
      expect(prismaMock.user.findMany).not.toHaveBeenCalled();
    });
  });

  it("GET /admin/audit-logs devuelve datos y catálogo de acciones", async () => {
    prismaMock.auditLog.count.mockResolvedValue(1);
    prismaMock.auditLog.findMany.mockResolvedValue([
      {
        id: "log-1",
        occurredAt: new Date("2026-01-01T12:00:00.000Z"),
        action: "AUTH_LOGIN_SUCCESS",
        actorUserId: "u1",
        actorIp: "1.2.3.4",
        userAgent: "vitest",
        source: "API",
        entityType: null,
        entityId: null,
        metadata: null,
        actor: { id: "u1", name: "Test", email: "t@t.com" },
      },
    ]);
    const res = await request(app()).get("/admin/audit-logs?page=1&pageSize=10").set(adminHdr());
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(Array.isArray(res.body.actionCatalog)).toBe(true);
    expect(res.body.data[0].actionLabel).toMatch(/sesión/i);
  });

  it("POST /admin/query-assistant devuelve 404 tras retirar el módulo", async () => {
    const res = await request(app()).post("/admin/query-assistant").set(adminHdr()).send({ question: "horas" });
    expect(res.status).toBe(404);
  });

  describe("CRUD /admin/org-roles", () => {
    it("GET lista roles", async () => {
      prismaMock.orgRole.findMany.mockResolvedValueOnce([
        { id: "rid-ADMIN", code: "ADMIN", label: "Administrador", builtIn: true, active: true, sortOrder: 0 },
        { id: "rid-COORD", code: "COORD", label: "Coordinación", builtIn: false, active: true, sortOrder: 101 },
      ]);
      const res = await request(app()).get("/admin/org-roles").set(adminHdr());
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(2);
      expect(res.body[1].code).toBe("COORD");
      // Inspección se retiró: no se lista aunque todavía exista en la base.
      expect(prismaMock.orgRole.findMany.mock.calls[0][0].where).toEqual({ code: { notIn: ["INSPECCION"] } });
    });

    it("POST 400 body inválido", async () => {
      const res = await request(app()).post("/admin/org-roles").set(adminHdr()).send({ code: "X" });
      expect(res.status).toBe(400);
    });

    it("POST 400 código inválido", async () => {
      const res = await request(app())
        .post("/admin/org-roles")
        .set(adminHdr())
        .send({ code: "A-B", label: "Inválido" });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/inválido/i);
    });

    it("POST 201 crea rol custom", async () => {
      prismaMock.orgRole.create.mockResolvedValueOnce({
        id: "rid-COORD", code: "COORD", label: "Coordinación", builtIn: false, active: true, sortOrder: 100,
      });
      const res = await request(app())
        .post("/admin/org-roles")
        .set(adminHdr())
        .send({ code: "coord", label: "Coordinación" });
      expect(res.status).toBe(201);
      expect(res.body.code).toBe("COORD");
    });

    it("POST 409 si el código ya existe (P2002)", async () => {
      prismaMock.orgRole.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "x" }),
      );
      const res = await request(app())
        .post("/admin/org-roles")
        .set(adminHdr())
        .send({ code: "COORD", label: "Coordinación" });
      expect(res.status).toBe(409);
    });

    it("PATCH 404 rol inexistente", async () => {
      prismaMock.orgRole.findUnique.mockResolvedValueOnce(null);
      const res = await request(app()).patch("/admin/org-roles/COORD").set(adminHdr()).send({ label: "Nuevo" });
      expect(res.status).toBe(404);
    });

    it("PATCH 403 no desactivar rol del sistema", async () => {
      prismaMock.orgRole.findUnique.mockResolvedValueOnce({ id: "rid-ADMIN", code: "ADMIN", builtIn: true });
      const res = await request(app()).patch("/admin/org-roles/ADMIN").set(adminHdr()).send({ active: false });
      expect(res.status).toBe(403);
    });

    it("PATCH 403 no renombrar un perfil del sistema", async () => {
      // El arranque le vuelve a poner su nombre: renombrarlo duraba hasta el próximo deploy.
      prismaMock.orgRole.findUnique.mockResolvedValueOnce({ id: "rid-DIRECCION", code: "DIRECCION", label: "Dirección", builtIn: true });
      const res = await request(app()).patch("/admin/org-roles/DIRECCION").set(adminHdr()).send({ label: "Directora" });
      expect(res.status).toBe(403);
      expect(prismaMock.orgRole.update).not.toHaveBeenCalled();
    });

    it("PATCH 200 actualiza label", async () => {
      prismaMock.orgRole.findUnique.mockResolvedValueOnce({ id: "rid-COORD", code: "COORD", builtIn: false });
      prismaMock.orgRole.update.mockResolvedValueOnce({ id: "rid-COORD", code: "COORD", label: "Coordinación X" });
      const res = await request(app()).patch("/admin/org-roles/COORD").set(adminHdr()).send({ label: "Coordinación X" });
      expect(res.status).toBe(200);
      expect(res.body.label).toBe("Coordinación X");
    });

    it("DELETE 404 rol inexistente", async () => {
      prismaMock.orgRole.findUnique.mockResolvedValueOnce(null);
      const res = await request(app()).delete("/admin/org-roles/COORD").set(adminHdr());
      expect(res.status).toBe(404);
    });

    it("DELETE 403 rol del sistema", async () => {
      prismaMock.orgRole.findUnique.mockResolvedValueOnce({ id: "rid-ADMIN", code: "ADMIN", builtIn: true });
      const res = await request(app()).delete("/admin/org-roles/ADMIN").set(adminHdr());
      expect(res.status).toBe(403);
    });

    it("DELETE 409 si hay usuarios con el rol", async () => {
      prismaMock.orgRole.findUnique.mockResolvedValueOnce({ id: "rid-COORD", code: "COORD", builtIn: false });
      prismaMock.user.count.mockResolvedValueOnce(3);
      const res = await request(app()).delete("/admin/org-roles/COORD").set(adminHdr());
      expect(res.status).toBe(409);
    });

    it("DELETE 200 elimina rol custom sin usuarios", async () => {
      prismaMock.orgRole.findUnique.mockResolvedValueOnce({ id: "rid-COORD", code: "COORD", builtIn: false });
      prismaMock.user.count.mockResolvedValueOnce(0);
      prismaMock.orgRole.delete.mockResolvedValueOnce({ id: "rid-COORD" });
      const res = await request(app()).delete("/admin/org-roles/COORD").set(adminHdr());
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
    });
  });

  describe("POST /admin/profiles (alta de perfil)", () => {
    it("409 si el código es un rol built-in", async () => {
      const res = await request(app())
        .post("/admin/profiles")
        .set(adminHdr())
        .send({ code: "ADMIN", label: "Duplicado", permissions: [] });
      expect(res.status).toBe(409);
    });

    it("400 si el código es inválido", async () => {
      const res = await request(app())
        .post("/admin/profiles")
        .set(adminHdr())
        .send({ code: "A-B", label: "Inválido", permissions: [] });
      expect(res.status).toBe(400);
    });
  });

  describe("GET/PUT /admin/system-settings", () => {
    const settingsRow = {
      id: "default",
      livenessCheckEnabled: false,
      attendanceNoShowGraceMinutes: 15,
      attendanceLateToleranceMinutes: 5,
      attendanceEarlyExitToleranceMinutes: 5,
      attendanceClassBridgeGapMinutes: 60,
      attendanceMonitorEnabled: true,
      attendanceMonitorIntervalMs: 120000,
      biometricDuplicateWindowMinutes: 5,
      institutionTimezone: "America/Montevideo",
    };

    it("GET devuelve la configuración", async () => {
      prismaMock.systemSettings.upsert.mockResolvedValueOnce(settingsRow);
      const res = await request(app()).get("/admin/system-settings").set(adminHdr());
      expect(res.status).toBe(200);
      expect(res.body.attendanceLateToleranceMinutes).toBe(5);
      // Didit se quitó: la configuración ya no informa nada de prueba de vida.
      expect(res.body).not.toHaveProperty("diditConfigured");
      expect(res.body).not.toHaveProperty("livenessCheckEnabled");
      expect(res.body.institutionTimezone).toBe("America/Montevideo");
      expect(Array.isArray(res.body.institutionTimezoneOptions)).toBe(true);
    });

    it("PUT 400 con zona horaria inválida", async () => {
      const res = await request(app())
        .put("/admin/system-settings")
        .set(adminHdr())
        .send({ institutionTimezone: "No/Existe" });
      expect(res.status).toBe(400);
    });

    it("PUT 200 guarda la zona de Uruguay", async () => {
      prismaMock.systemSettings.upsert.mockResolvedValueOnce(settingsRow);
      prismaMock.systemSettings.findUnique.mockResolvedValueOnce(settingsRow);
      const res = await request(app())
        .put("/admin/system-settings")
        .set(adminHdr())
        .send({ institutionTimezone: "America/Montevideo" });
      expect(res.status).toBe(200);
      expect(res.body.institutionTimezone).toBe("America/Montevideo");
    });

    it("PUT 400 con una zona válida que la app no soporta: el frontend está fijo en Uruguay", async () => {
      const res = await request(app())
        .put("/admin/system-settings")
        .set(adminHdr())
        .send({ institutionTimezone: "America/Santiago" });
      expect(res.status).toBe(400);
      expect(prismaMock.systemSettings.upsert).not.toHaveBeenCalled();
    });

    it("PUT 400 con valores fuera de rango", async () => {
      const res = await request(app())
        .put("/admin/system-settings")
        .set(adminHdr())
        .send({ attendanceLateToleranceMinutes: 999 });
      expect(res.status).toBe(400);
    });

    it("PUT 200 actualiza parámetros", async () => {
      prismaMock.systemSettings.upsert.mockResolvedValueOnce({ ...settingsRow, attendanceLateToleranceMinutes: 10 });
      const res = await request(app())
        .put("/admin/system-settings")
        .set(adminHdr())
        .send({ attendanceLateToleranceMinutes: 10, attendanceMonitorEnabled: false });
      expect(res.status).toBe(200);
      expect(res.body.attendanceLateToleranceMinutes).toBe(10);
      expect(prismaMock.systemSettings.upsert).toHaveBeenCalled();
    });
  });

  describe("GET /admin/audit-logs filtros", () => {
    it("400 con tipo de acción inválido", async () => {
      const res = await request(app()).get("/admin/audit-logs?action=NOPE_INVALID").set(adminHdr());
      expect(res.status).toBe(400);
    });

    it("400 con fecha 'from' inválida", async () => {
      const res = await request(app()).get("/admin/audit-logs?from=no-fecha").set(adminHdr());
      expect(res.status).toBe(400);
    });

    it("filtra por rango de fechas y actor", async () => {
      prismaMock.auditLog.count.mockResolvedValueOnce(0);
      prismaMock.auditLog.findMany.mockResolvedValueOnce([]);
      const res = await request(app())
        .get("/admin/audit-logs?from=2026-01-01&to=2026-02-01&actorUserId=11111111-1111-4111-8111-111111111111")
        .set(adminHdr());
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    });

    it("400 con fecha 'hasta' inválida", async () => {
      const res = await request(app())
        .get("/admin/audit-logs?from=2026-01-01&to=no-fecha")
        .set(adminHdr());
      expect(res.status).toBe(400);
    });

    it("mapea actor y action en los registros", async () => {
      prismaMock.auditLog.count.mockResolvedValueOnce(1);
      prismaMock.auditLog.findMany.mockResolvedValueOnce([
        {
          id: "log-1",
          occurredAt: new Date("2026-01-01T10:00:00.000Z"),
          action: "USER_CREATED_BY_ADMIN",
          actorUserId: "adm",
          actor: { id: "adm", name: "Admin", email: "a@a.com" },
          actorIp: "1.2.3.4",
          userAgent: "ua",
          source: "web",
          entityType: "User",
          entityId: "u1",
          metadata: {},
        },
      ]);
      const res = await request(app()).get("/admin/audit-logs").set(adminHdr());
      expect(res.status).toBe(200);
      expect(res.body.data[0]).toMatchObject({ actorName: "Admin", actorEmail: "a@a.com" });
    });
  });

  describe("PUT /admin/users/:id ramas adicionales", () => {
    it("403 no cambiar el rol del administrador", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ id: "adm", orgRole: { code: "ADMIN" } });
      const res = await request(app())
        .put("/admin/users/adm")
        .set(adminHdr())
        .send({ role: "STAFF" });
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/rol del administrador/i);
    });

    it("403 no marcar como pendiente al administrador", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ id: "adm", orgRole: { code: "ADMIN" } });
      const res = await request(app())
        .put("/admin/users/adm")
        .set(adminHdr())
        .send({ isApproved: false });
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/pendiente/i);
    });

    it("400 si el rol indicado no existe o está inactivo", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ id: "u1", orgRole: { code: "TEACHER" } });
      prismaMock.orgRole.findFirst.mockResolvedValueOnce(null);
      const res = await request(app())
        .put("/admin/users/u1")
        .set(adminHdr())
        .send({ role: "COORD" });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/inactivo|no encontrado/i);
    });

    it("409 si el username ya está en uso por otro", async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: "u1",
        orgRole: { code: "TEACHER" },
        firstName: "A",
        lastName: "B",
      });
      prismaMock.user.findFirst.mockResolvedValueOnce({ id: "otro" });
      const res = await request(app())
        .put("/admin/users/u1")
        .set(adminHdr())
        .send({ username: "tomado" });
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/nombre de usuario/i);
    });

    it("devuelve ok sin auditar cuando no hay cambios semánticos", async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: "u1",
        orgRole: { code: "TEACHER" },
        roleId: orgRoleRowId("TEACHER"),
        email: "u1@a.com",
        username: "teacher1",
        firstName: "A",
        lastName: "B",
        name: "A B",
        nationalId: null,
        nationalIdDocumentExpiresAt: null,
        isApproved: true,
        approvedAt: new Date("2020-01-01T00:00:00.000Z"),
        isActive: true,
      });
      const res = await request(app())
        .put("/admin/users/u1")
        .set(adminHdr())
        .send({ isActive: true });
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(prismaMock.user.update).not.toHaveBeenCalled();
    });
  });

  describe("POST /admin/users ramas adicionales", () => {
    it("400 si el código de rol es inválido", async () => {
      const res = await request(app())
        .post("/admin/users")
        .set(adminHdr())
        .send({ email: "nuevo@a.com", role: "A!" });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Código de rol|Datos/i);
    });

    it("400 si el rol no existe", async () => {
      prismaMock.orgRole.findFirst.mockResolvedValueOnce(null);
      const res = await request(app())
        .post("/admin/users")
        .set(adminHdr())
        .send({ email: "nuevo@a.com", role: "COORD" });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Rol no encontrado/i);
    });

    it("502 si falla la creación en Keycloak", async () => {
      prismaMock.user.findUnique.mockResolvedValueOnce(null);
      prismaMock.user.create.mockResolvedValueOnce({ id: "u-new", email: "nuevo@a.com" });
      createKeycloakUserMock.mockRejectedValueOnce(new Error("kc down"));
      const res = await request(app())
        .post("/admin/users")
        .set(adminHdr())
        .send({ email: "nuevo@a.com", role: "STAFF" });
      expect(res.status).toBe(502);
    });
  });

  describe("GET /admin/users filtros opuestos", () => {
    it("aplica approved=true, active=false, verified=false, locked=true y busca por cédula", async () => {
      prismaMock.user.count.mockResolvedValue(0);
      prismaMock.user.findMany.mockResolvedValue([]);
      const res = await request(app())
        .get("/admin/users?approved=true&active=false&verified=false&locked=true&q=1234567")
        .set(adminHdr());
      expect(res.status).toBe(200);
      const and = prismaMock.user.findMany.mock.calls[0][0].where.AND;
      expect(and).toEqual(
        expect.arrayContaining([
          { isApproved: true },
          { isActive: false },
          { emailVerifiedAt: null },
          { lockUntil: { gt: expect.any(Date) } },
          expect.objectContaining({
            OR: expect.arrayContaining([
              { nationalId: { contains: "1234567", mode: "insensitive" } },
            ]),
          }),
        ]),
      );
    });
  });

  describe("org-roles PATCH ramas adicionales", () => {
    it("400 con body inválido", async () => {
      const res = await request(app())
        .patch("/admin/org-roles/COORD")
        .set(adminHdr())
        .send({ label: "x" });
      expect(res.status).toBe(400);
    });

    it("200 alterna el estado activo de un rol custom", async () => {
      prismaMock.orgRole.findUnique.mockResolvedValueOnce({ code: "COORD", builtIn: false });
      prismaMock.orgRole.update.mockResolvedValueOnce({ code: "COORD", active: true });
      const res = await request(app())
        .patch("/admin/org-roles/COORD")
        .set(adminHdr())
        .send({ active: true });
      expect(res.status).toBe(200);
    });
  });

  describe("PUT /admin/users/:id más ramas", () => {
    const fullUser = (extra: Record<string, unknown> = {}) => ({
      id: "u1",
      orgRole: { code: "TEACHER" },
      roleId: orgRoleRowId("TEACHER"),
      email: "u1@a.com",
      username: "teacher1",
      firstName: "Ana",
      lastName: "Bel",
      name: "Ana Bel",
      nationalId: null,
      nationalIdDocumentExpiresAt: null,
      isApproved: true,
      approvedAt: new Date("2020-01-01T00:00:00.000Z"),
      isActive: true,
      ...extra,
    });

    it("400 con body inválido", async () => {
      const res = await request(app())
        .put("/admin/users/u1")
        .set(adminHdr())
        .send({ username: "ab" });
      expect(res.status).toBe(400);
    });

    it("400 si el username tiene caracteres inválidos", async () => {
      const res = await request(app())
        .put("/admin/users/u1")
        .set(adminHdr())
        .send({ username: "no validos!" });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Usuario inválido/i);
    });

    it("400 si el código de rol tiene formato inválido", async () => {
      prismaMock.user.findUnique.mockResolvedValue(fullUser());
      const res = await request(app())
        .put("/admin/users/u1")
        .set(adminHdr())
        .send({ role: "A!" });
      expect(res.status).toBe(400);
    });

    it("actualiza solo el nombre (usa apellido actual)", async () => {
      prismaMock.user.findUnique.mockResolvedValue(fullUser());
      prismaMock.user.update.mockResolvedValue({ id: "u1" });
      const res = await request(app())
        .put("/admin/users/u1")
        .set(adminHdr())
        .send({ firstName: "Nueva" });
      expect(res.status).toBe(200);
      expect(syncKeycloakUserIdentityByEmailMock).toHaveBeenCalled();
    });

    it("actualiza solo el apellido (usa nombre actual)", async () => {
      prismaMock.user.findUnique.mockResolvedValue(fullUser());
      prismaMock.user.update.mockResolvedValue({ id: "u1" });
      const res = await request(app())
        .put("/admin/users/u1")
        .set(adminHdr())
        .send({ lastName: "Nuevo" });
      expect(res.status).toBe(200);
    });

    it("cambia el rol e invalida sesiones", async () => {
      prismaMock.user.findUnique.mockResolvedValue(fullUser());
      prismaMock.user.update.mockResolvedValue({ id: "u1" });
      const res = await request(app())
        .put("/admin/users/u1")
        .set(adminHdr())
        .send({ role: "STAFF" });
      expect(res.status).toBe(200);
      expect(prismaMock.user.update).toHaveBeenCalled();
    });

    it("aprueba a un usuario pendiente y dispara alta en Moodle", async () => {
      prismaMock.user.findUnique.mockResolvedValue(
        fullUser({ isApproved: false, approvedAt: null, emailVerifiedAt: new Date("2026-10-01T00:00:00.000Z") }),
      );
      prismaMock.user.update.mockResolvedValue({ id: "u1" });
      const res = await request(app())
        .put("/admin/users/u1")
        .set(adminHdr())
        .send({ isApproved: true });
      expect(res.status).toBe(200);
      expect(prismaMock.user.update).toHaveBeenCalled();
    });
  });

  describe("lock y password reset: usuario inexistente", () => {
    it("PUT lock 404 si el usuario no existe", async () => {
      prismaMock.user.findUnique.mockResolvedValue(null);
      const res = await request(app()).put("/admin/users/missing/lock?lock=true").set(adminHdr());
      expect(res.status).toBe(404);
    });

    it("POST password/reset 404 si el usuario no existe", async () => {
      prismaMock.user.findUnique.mockResolvedValue(null);
      const res = await request(app()).post("/admin/users/missing/password/reset").set(adminHdr());
      expect(res.status).toBe(404);
    });

    it("POST password/reset 503 si falla el envío", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ orgRole: { code: "TEACHER" }, email: "u1@a.com" });
      requestPasswordResetMock.mockRejectedValueOnce(new Error("brevo down"));
      const res = await request(app()).post("/admin/users/u1/password/reset").set(adminHdr());
      expect(res.status).toBe(503);
    });
  });

  describe("system-settings: fallbacks de campos opcionales", () => {
    const minimalRow = {
      id: "default",
      livenessCheckEnabled: false,
      attendanceNoShowGraceMinutes: 15,
      attendanceLateToleranceMinutes: 7,
      attendanceClassBridgeGapMinutes: 60,
      attendanceMonitorEnabled: true,
      attendanceMonitorIntervalMs: 120000,
    };

    it("GET usa el late tolerance como fallback del early exit", async () => {
      prismaMock.systemSettings.upsert.mockResolvedValueOnce(minimalRow);
      const res = await request(app()).get("/admin/system-settings").set(adminHdr());
      expect(res.status).toBe(200);
      expect(res.body.attendanceEarlyExitToleranceMinutes).toBe(7);
      expect(res.body.biometricDuplicateWindowMinutes).toBe(5);
    });

    it("PUT usa fallbacks cuando upsert no devuelve esos campos", async () => {
      prismaMock.systemSettings.upsert.mockResolvedValueOnce(minimalRow);
      const res = await request(app())
        .put("/admin/system-settings")
        .set(adminHdr())
        .send({ attendanceMonitorEnabled: true });
      expect(res.status).toBe(200);
      expect(res.body.attendanceEarlyExitToleranceMinutes).toBe(7);
      expect(res.body.biometricDuplicateWindowMinutes).toBe(5);
    });
  });

  describe("audit-logs: ramas restantes", () => {
    it("audit-logs devuelve actor nulo como null", async () => {
      prismaMock.auditLog.count.mockResolvedValueOnce(1);
      prismaMock.auditLog.findMany.mockResolvedValueOnce([
        {
          id: "l1",
          occurredAt: new Date("2026-01-01T00:00:00.000Z"),
          action: "USER_CREATED_BY_ADMIN",
          actorUserId: null,
          actor: null,
          actorIp: null,
          userAgent: null,
          source: null,
          entityType: "User",
          entityId: "u1",
          metadata: {},
        },
      ]);
      const res = await request(app()).get("/admin/audit-logs").set(adminHdr());
      expect(res.status).toBe(200);
      expect(res.body.data[0].actorName).toBeNull();
      expect(res.body.data[0].actorEmail).toBeNull();
    });
  });
});
