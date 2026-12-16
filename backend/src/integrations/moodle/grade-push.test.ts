import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, mappedIdMock, scopeMock, fetchItemMock, updateMock } = vi.hoisted(() => ({
  prismaMock: {
    assessmentGrade: { findUnique: vi.fn(), updateMany: vi.fn() },
  },
  mappedIdMock: vi.fn(),
  scopeMock: vi.fn(),
  fetchItemMock: vi.fn(),
  updateMock: vi.fn(),
}));

vi.mock("../../db/prisma.js", () => ({ prisma: prismaMock }));
vi.mock("./object-map.js", () => ({ getMappedId: mappedIdMock }));
vi.mock("./scope.js", () => ({ resolveMoodleAcademicScope: scopeMock }));
vi.mock("./gradebook.js", async () => ({
  ...(await vi.importActual<object>("./gradebook.js")),
  fetchUserItemGrade: fetchItemMock,
  updateActivityGrade: updateMock,
}));

import { PUSH_MESSAGES, pushGradeToMoodle } from "./grade-push.js";

const PAYLOAD = { assessmentId: "a1", studentId: "s1" };
const FIRST_TRY = { attempt: 1, maxAttempts: 8 };

/** Una nota de 9 (sobre 12) en una evaluación importada del ítem 2254. */
function grade(overrides: Record<string, unknown> = {}, assessment: Record<string, unknown> = {}) {
  return {
    id: "g1",
    valueHundredths: 900,
    isAbsent: false,
    assessment: {
      source: "MOODLE_IMPORT",
      deletedAt: null,
      moodleGradeItemId: 2254,
      gradingScale: { maxValueHundredths: 1200 },
      gradeBook: {
        schoolYearId: "sy",
        courseOfferingId: "co",
        subjectId: "sub",
        orientationId: null,
        courseOrientationId: null,
      },
      ...assessment,
    },
    ...overrides,
  };
}

/** La tarea en Moodle, sobre 100, con la nota que tiene hoy el alumno. */
function moodleItem(overrides: Record<string, unknown> = {}, item: Record<string, unknown> = {}) {
  return {
    item: {
      id: 2254,
      name: "Algoritmos",
      itemType: "mod",
      itemModule: "assign",
      cmid: 77,
      itemNumber: 0,
      gradeMin: 0,
      gradeMax: 100,
      hidden: false,
      locked: false,
      ...item,
    },
    raw: 60,
    locked: false,
    overridden: false,
    ...overrides,
  };
}

/** El estado que quedó en la nota. */
function settled() {
  return prismaMock.assessmentGrade.updateMany.mock.calls.at(-1)?.[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.assessmentGrade.findUnique.mockResolvedValue(grade());
  prismaMock.assessmentGrade.updateMany.mockResolvedValue({ count: 1 });
  scopeMock.mockReturnValue({ idnumber: "et-subject-x" });
  mappedIdMock.mockImplementation(async (type: string) => (type === "SUBJECT_COURSE" ? 2356 : 501));
  fetchItemMock.mockResolvedValue(moodleItem());
  updateMock.mockResolvedValue(0);
});

describe("pushGradeToMoodle", () => {
  it("escribe en el libro de Moodle la nota convertida y la deja en SYNCED", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await pushGradeToMoodle(PAYLOAD, FIRST_TRY);

    expect(fetchItemMock).toHaveBeenCalledWith(2356, 501, 2254);
    // 9 sobre 12 son 75 sobre 100.
    expect(updateMock).toHaveBeenCalledWith({
      moodleCourseId: 2356,
      itemModule: "assign",
      cmid: 77,
      itemNumber: 0,
      moodleUserId: 501,
      grade: 75,
    });
    expect(settled()).toMatchObject({
      where: { id: "g1", valueHundredths: 900, isAbsent: false },
      data: { moodlePushStatus: "SYNCED", moodlePushMessage: null },
    });
    expect(settled().data.moodlePushedAt).toBeInstanceOf(Date);
    // El log no lleva datos del alumno.
    expect(log.mock.calls[0][0]).not.toContain("s1");
    log.mockRestore();
  });

  it("si Moodle ya tiene ese valor no escribe", async () => {
    fetchItemMock.mockResolvedValue(moodleItem({ raw: 75 }));

    await pushGradeToMoodle(PAYLOAD, FIRST_TRY);

    expect(updateMock).not.toHaveBeenCalled();
    expect(settled().data.moodlePushStatus).toBe("SYNCED");
  });

  it.each([
    ["sin curso en Moodle", () => mappedIdMock.mockResolvedValue(null), PUSH_MESSAGES.noCourse],
    [
      "el alumno sin cuenta",
      () => mappedIdMock.mockImplementation(async (type: string) => (type === "SUBJECT_COURSE" ? 2356 : null)),
      PUSH_MESSAGES.noAccount,
    ],
    ["la actividad ya no está", () => fetchItemMock.mockResolvedValue(null), PUSH_MESSAGES.itemGone],
    [
      "una columna manual",
      () => fetchItemMock.mockResolvedValue(moodleItem({}, { itemType: "manual", itemModule: null, cmid: null })),
      PUSH_MESSAGES.manualItem,
    ],
    ["el ítem bloqueado", () => fetchItemMock.mockResolvedValue(moodleItem({}, { locked: true })), PUSH_MESSAGES.locked],
    ["la nota bloqueada", () => fetchItemMock.mockResolvedValue(moodleItem({ locked: true })), PUSH_MESSAGES.locked],
    ["cambiada a mano en el libro", () => fetchItemMock.mockResolvedValue(moodleItem({ overridden: true })), PUSH_MESSAGES.overridden],
    [
      "una escala sin rango numérico",
      () => prismaMock.assessmentGrade.findUnique.mockResolvedValue(grade({}, { gradingScale: { maxValueHundredths: null } })),
      PUSH_MESSAGES.noScale,
    ],
  ])("%s: no escribe y queda SKIPPED con el motivo", async (_label, arrange, message) => {
    arrange();

    await pushGradeToMoodle(PAYLOAD, FIRST_TRY);

    expect(updateMock).not.toHaveBeenCalled();
    expect(settled().data).toMatchObject({ moodlePushStatus: "SKIPPED", moodlePushMessage: message });
  });

  it("si Moodle responde que el ítem está bloqueado queda SKIPPED", async () => {
    updateMock.mockResolvedValue(4);

    await pushGradeToMoodle(PAYLOAD, FIRST_TRY);

    expect(settled().data).toMatchObject({ moodlePushStatus: "SKIPPED", moodlePushMessage: PUSH_MESSAGES.locked });
  });

  it("si Moodle no responde queda PENDING y lanza, para que la cola reintente", async () => {
    updateMock.mockRejectedValue(new Error("MOODLE_TIMEOUT"));

    await expect(pushGradeToMoodle(PAYLOAD, FIRST_TRY)).rejects.toThrow("MOODLE_TIMEOUT");

    expect(settled().data).toMatchObject({ moodlePushStatus: "PENDING", moodlePushMessage: PUSH_MESSAGES.retrying });
  });

  it("una respuesta rara de Moodle también es un error que se reintenta", async () => {
    updateMock.mockResolvedValue(1);

    await expect(pushGradeToMoodle(PAYLOAD, FIRST_TRY)).rejects.toThrow("MOODLE_GRADE_UPDATE_FAILED");
  });

  it("en el último intento queda FAILED", async () => {
    updateMock.mockRejectedValue(new Error("MOODLE_HTTP_503"));

    await expect(pushGradeToMoodle(PAYLOAD, { attempt: 8, maxAttempts: 8 })).rejects.toThrow();

    expect(settled().data).toMatchObject({ moodlePushStatus: "FAILED", moodlePushMessage: PUSH_MESSAGES.failed });
  });

  it.each([
    ["borrada", null],
    ["en No rindió", grade({ isAbsent: true, valueHundredths: null })],
    ["sin valor", grade({ valueHundredths: null })],
    ["de una evaluación que no vino de Moodle", grade({}, { source: "MANUAL", moodleGradeItemId: null })],
    ["de una evaluación borrada", grade({}, { deletedAt: new Date() })],
  ])("una nota %s no se pasa ni cambia de estado", async (_label, row) => {
    prismaMock.assessmentGrade.findUnique.mockResolvedValue(row);

    await pushGradeToMoodle(PAYLOAD, FIRST_TRY);

    expect(fetchItemMock).not.toHaveBeenCalled();
    expect(prismaMock.assessmentGrade.updateMany).not.toHaveBeenCalled();
  });
});
