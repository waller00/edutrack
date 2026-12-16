import { describe, it, expect, beforeEach, vi } from "vitest";

const { enabledMock, syncUserMock, syncStudentMock, pushGradeMock, prismaMock } = vi.hoisted(() => ({
  enabledMock: vi.fn(),
  syncUserMock: vi.fn(),
  syncStudentMock: vi.fn(),
  pushGradeMock: vi.fn(),
  prismaMock: {
    moodleSyncTask: {
      upsert: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock("./client.js", () => ({ isMoodleIntegrationEnabled: enabledMock }));
vi.mock("./users.js", () => ({ syncMoodleUserById: syncUserMock }));
vi.mock("./student-users.js", () => ({ syncMoodleStudentById: syncStudentMock }));
vi.mock("./grade-push.js", () => ({ pushGradeToMoodle: pushGradeMock }));
vi.mock("../../db/prisma.js", () => ({ prisma: prismaMock }));

import {
  enqueueGradePush,
  enqueueStudentUserUpsert,
  enqueueUserUpsert,
  processOutboxOnce,
  releaseStaleLocks,
} from "./outbox.js";

/** El cierre de una tarea: el `updateMany` que sigue al claim (la primera llamada es el claim). */
function finish() {
  return prismaMock.moodleSyncTask.updateMany.mock.calls[1][0];
}

function task(overrides: Record<string, unknown> = {}) {
  return {
    id: "task-1",
    type: "USER_UPSERT",
    dedupeKey: "user:u1",
    payload: { userId: "u1" },
    attempts: 0,
    maxAttempts: 5,
    runAfter: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

beforeEach(() => {
  enabledMock.mockReset().mockReturnValue(true);
  syncUserMock.mockReset().mockResolvedValue(1);
  syncStudentMock.mockReset().mockResolvedValue(undefined);
  pushGradeMock.mockReset().mockResolvedValue(undefined);
  prismaMock.moodleSyncTask.upsert.mockReset().mockResolvedValue({});
  prismaMock.moodleSyncTask.findMany.mockReset().mockResolvedValue([]);
  prismaMock.moodleSyncTask.updateMany.mockReset().mockResolvedValue({ count: 1 });
  prismaMock.moodleSyncTask.update.mockReset().mockResolvedValue({});
});

describe("enqueueUserUpsert", () => {
  it("no encola si la integración está deshabilitada", async () => {
    enabledMock.mockReturnValue(false);
    await enqueueUserUpsert("u1");
    expect(prismaMock.moodleSyncTask.upsert).not.toHaveBeenCalled();
  });

  it("hace upsert idempotente por dedupeKey y reabre la tarea", async () => {
    await enqueueUserUpsert("u1");
    const arg = prismaMock.moodleSyncTask.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({ dedupeKey: "user:u1" });
    expect(arg.create.type).toBe("USER_UPSERT");
    expect(arg.update.status).toBe("PENDING");
    expect(arg.update.attempts).toBe(0);
  });

  it("no propaga errores de base (encolar nunca debe romper el flujo de negocio)", async () => {
    prismaMock.moodleSyncTask.upsert.mockRejectedValue(new Error("db down"));
    await expect(enqueueUserUpsert("u1")).resolves.toBeUndefined();
  });
});

describe("enqueueStudentUserUpsert", () => {
  it("no encola si la integración está deshabilitada", async () => {
    enabledMock.mockReturnValue(false);
    await enqueueStudentUserUpsert("s1");
    expect(prismaMock.moodleSyncTask.upsert).not.toHaveBeenCalled();
  });

  it("hace upsert idempotente por dedupeKey student:<id> y reabre la tarea", async () => {
    await enqueueStudentUserUpsert("s1");
    const arg = prismaMock.moodleSyncTask.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({ dedupeKey: "student:s1" });
    expect(arg.create.type).toBe("STUDENT_USER_UPSERT");
    expect(arg.create.payload).toEqual({ studentId: "s1" });
    expect(arg.update.status).toBe("PENDING");
    expect(arg.update.attempts).toBe(0);
  });

  it("no propaga errores de base", async () => {
    prismaMock.moodleSyncTask.upsert.mockRejectedValue(new Error("db down"));
    await expect(enqueueStudentUserUpsert("s1")).resolves.toBeUndefined();
  });
});

describe("processOutboxOnce", () => {
  it("devuelve 0 si la integración está deshabilitada", async () => {
    enabledMock.mockReturnValue(false);
    expect(await processOutboxOnce()).toBe(0);
    expect(prismaMock.moodleSyncTask.findMany).not.toHaveBeenCalled();
  });

  it("reclama y ejecuta una tarea pendiente, marcándola DONE", async () => {
    prismaMock.moodleSyncTask.findMany.mockResolvedValue([task()]);
    const processed = await processOutboxOnce();
    expect(processed).toBe(1);
    expect(syncUserMock).toHaveBeenCalledWith("u1");
    const updateArg = finish();
    expect(updateArg.data.status).toBe("DONE");
    expect(updateArg.data.attempts).toBe(1);
    expect(updateArg.data.lockedAt).toBeNull();
  });

  it("salta la tarea si el claim atómico no la consigue (otra réplica la tomó)", async () => {
    prismaMock.moodleSyncTask.findMany.mockResolvedValue([task()]);
    prismaMock.moodleSyncTask.updateMany.mockResolvedValue({ count: 0 });
    const processed = await processOutboxOnce();
    expect(processed).toBe(0);
    expect(syncUserMock).not.toHaveBeenCalled();
    expect(prismaMock.moodleSyncTask.updateMany).toHaveBeenCalledTimes(1);
  });

  it("ante fallo no agotado, reprograma con backoff y vuelve a PENDING", async () => {
    prismaMock.moodleSyncTask.findMany.mockResolvedValue([task({ attempts: 0, maxAttempts: 5 })]);
    syncUserMock.mockRejectedValue(new Error("MOODLE_HTTP_503"));

    await processOutboxOnce();

    const data = finish().data;
    expect(data.status).toBe("PENDING");
    expect(data.attempts).toBe(1);
    expect(data.lastError).toContain("MOODLE_HTTP_503");
    expect(data.runAfter.getTime()).toBeGreaterThan(Date.now());
  });

  it("ante fallo que agota maxAttempts, marca FAILED", async () => {
    prismaMock.moodleSyncTask.findMany.mockResolvedValue([task({ attempts: 4, maxAttempts: 5 })]);
    syncUserMock.mockRejectedValue(new Error("MOODLE_TIMEOUT"));

    await processOutboxOnce();

    const data = finish().data;
    expect(data.status).toBe("FAILED");
    expect(data.attempts).toBe(5);
  });

  it("despacha STUDENT_USER_UPSERT a syncMoodleStudentById", async () => {
    prismaMock.moodleSyncTask.findMany.mockResolvedValue([
      task({ type: "STUDENT_USER_UPSERT", dedupeKey: "student:s1", payload: { studentId: "s1" } }),
    ]);
    const processed = await processOutboxOnce();
    expect(processed).toBe(1);
    expect(syncStudentMock).toHaveBeenCalledWith("s1");
    expect(syncUserMock).not.toHaveBeenCalled();
    expect(finish().data.status).toBe("DONE");
  });

  it("falla la tarea STUDENT_USER_UPSERT sin studentId en el payload", async () => {
    prismaMock.moodleSyncTask.findMany.mockResolvedValue([
      task({ type: "STUDENT_USER_UPSERT", payload: {}, maxAttempts: 1 }),
    ]);
    await processOutboxOnce();
    const data = finish().data;
    expect(data.status).toBe("FAILED");
    expect(data.lastError).toContain("MOODLE_TASK_NO_STUDENT_ID");
  });

  it("despacha GRADE_PUSH con el número de intento", async () => {
    prismaMock.moodleSyncTask.findMany.mockResolvedValue([
      task({
        type: "GRADE_PUSH",
        dedupeKey: "grade:a1:s1",
        payload: { assessmentId: "a1", studentId: "s1" },
        attempts: 2,
        maxAttempts: 8,
      }),
    ]);

    await processOutboxOnce();

    expect(pushGradeMock).toHaveBeenCalledWith({ assessmentId: "a1", studentId: "s1" }, { attempt: 3, maxAttempts: 8 });
    expect(finish().data.status).toBe("DONE");
  });

  it("cierra la tarea sólo si sigue con su claim: reabierta mientras corría, vuelve a correr", async () => {
    prismaMock.moodleSyncTask.findMany.mockResolvedValue([task()]);
    // Claim OK; el cierre no encuentra la tarea con ese claim porque otra corrección la reabrió.
    prismaMock.moodleSyncTask.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

    await processOutboxOnce();

    const claim = prismaMock.moodleSyncTask.updateMany.mock.calls[0][0];
    expect(finish().where).toEqual({ id: "task-1", lockedAt: claim.data.lockedAt });
    expect(prismaMock.moodleSyncTask.update).not.toHaveBeenCalled();
  });

  it("falla la tarea GRADE_PUSH sin evaluación o alumno", async () => {
    prismaMock.moodleSyncTask.findMany.mockResolvedValue([task({ type: "GRADE_PUSH", payload: { assessmentId: "a1" }, maxAttempts: 1 })]);
    await processOutboxOnce();
    expect(finish().data.status).toBe("FAILED");
    expect(finish().data.lastError).toContain("MOODLE_TASK_NO_GRADE");
    expect(pushGradeMock).not.toHaveBeenCalled();
  });

  it("falla la tarea si el tipo es desconocido", async () => {
    prismaMock.moodleSyncTask.findMany.mockResolvedValue([
      task({ type: "WHAT_IS_THIS", maxAttempts: 1 }),
    ]);
    await processOutboxOnce();
    const data = finish().data;
    expect(data.status).toBe("FAILED");
    expect(data.lastError).toContain("MOODLE_TASK_UNKNOWN_TYPE");
  });
});

describe("enqueueGradePush", () => {
  it("encola una tarea por nota y la reabre si ya existía", async () => {
    await enqueueGradePush("a1", "s1");
    const arg = prismaMock.moodleSyncTask.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({ dedupeKey: "grade:a1:s1" });
    expect(arg.create).toMatchObject({ type: "GRADE_PUSH", payload: { assessmentId: "a1", studentId: "s1" } });
    expect(arg.update).toMatchObject({ status: "PENDING", attempts: 0, lockedAt: null });
  });

  it("no encola nada si la integración está apagada", async () => {
    enabledMock.mockReturnValue(false);
    await enqueueGradePush("a1", "s1");
    expect(prismaMock.moodleSyncTask.upsert).not.toHaveBeenCalled();
  });

  it("si encolar falla no lanza: la nota ya quedó guardada", async () => {
    prismaMock.moodleSyncTask.upsert.mockRejectedValue(new Error("db caída"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(enqueueGradePush("a1", "s1")).resolves.toBeUndefined();
    error.mockRestore();
  });
});

describe("releaseStaleLocks", () => {
  it("libera los locks más viejos que el umbral", async () => {
    await releaseStaleLocks(60_000);
    const arg = prismaMock.moodleSyncTask.updateMany.mock.calls[0][0];
    expect(arg.where.status).toBe("PENDING");
    expect(arg.where.lockedAt.lt).toBeInstanceOf(Date);
    expect(arg.data.lockedAt).toBeNull();
  });
});
