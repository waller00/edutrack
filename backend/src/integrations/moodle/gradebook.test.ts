import { beforeEach, describe, expect, it, vi } from "vitest";

const { moodleRestMock } = vi.hoisted(() => ({ moodleRestMock: vi.fn() }));
vi.mock("./client.js", () => ({ moodleRest: moodleRestMock }));

import { fetchCourseGradeReport, fetchUserItemGrade, isImportableItem, updateActivityGrade } from "./gradebook.js";

function item(over: Record<string, unknown> = {}) {
  return {
    id: 10,
    itemname: "Parcial 1",
    itemtype: "mod",
    itemmodule: "assign",
    grademin: 0,
    grademax: 100,
    graderaw: 80,
    ...over,
  };
}

beforeEach(() => moodleRestMock.mockReset());

describe("isImportableItem", () => {
  const base = { id: 1, name: "x", itemType: "mod", itemModule: "assign", gradeMin: 0, gradeMax: 100, hidden: false };

  it("acepta actividades e ítems manuales", () => {
    expect(isImportableItem(base)).toBe(true);
    expect(isImportableItem({ ...base, itemType: "manual", itemModule: null })).toBe(true);
  });

  it("descarta los totales de curso y categoría", () => {
    // Son agregados que Moodle calcula: traerlos duplicaría lo que la libreta ya promedia.
    expect(isImportableItem({ ...base, itemType: "course" })).toBe(false);
    expect(isImportableItem({ ...base, itemType: "category" })).toBe(false);
  });

  it("descarta ocultos y sin puntaje", () => {
    expect(isImportableItem({ ...base, hidden: true })).toBe(false);
    expect(isImportableItem({ ...base, gradeMax: 0 })).toBe(false);
  });
});

describe("fetchCourseGradeReport", () => {
  it("pide el reporte de todos los usuarios en una sola llamada", async () => {
    moodleRestMock.mockResolvedValue({ usergrades: [] });
    await fetchCourseGradeReport(5);
    expect(moodleRestMock).toHaveBeenCalledWith("gradereport_user_get_grade_items", {
      courseid: "5",
      userid: "0",
    });
  });

  it("deduplica los ítems y conserva una nota por alumno", async () => {
    moodleRestMock.mockResolvedValue({
      usergrades: [
        { userid: 101, useridnumber: "et-student-a", gradeitems: [item(), item({ id: 11, itemname: "Foro" })] },
        { userid: 102, useridnumber: "et-student-b", gradeitems: [item({ graderaw: 55 })] },
      ],
    });

    const report = await fetchCourseGradeReport(5);

    expect(report.items.map((i) => i.id).sort()).toEqual([10, 11]);
    expect(report.grades).toHaveLength(3);
    expect(report.grades.find((g) => g.moodleUserId === 102)?.raw).toBe(55);
  });

  it("conserva el idnumber del alumno para poder mapearlo", async () => {
    moodleRestMock.mockResolvedValue({
      usergrades: [{ userid: 101, useridnumber: "et-student-abc", gradeitems: [item()] }],
    });
    expect((await fetchCourseGradeReport(5)).grades[0].idnumber).toBe("et-student-abc");
  });

  it("una nota sin calificar viaja como null, no como cero", async () => {
    moodleRestMock.mockResolvedValue({
      usergrades: [{ userid: 101, useridnumber: null, gradeitems: [item({ graderaw: null })] }],
    });
    expect((await fetchCourseGradeReport(5)).grades[0].raw).toBeNull();
  });

  it("omite el total del curso aunque venga en la respuesta", async () => {
    moodleRestMock.mockResolvedValue({
      usergrades: [
        { userid: 101, useridnumber: null, gradeitems: [item(), item({ id: 99, itemtype: "course", itemname: "Total" })] },
      ],
    });
    const report = await fetchCourseGradeReport(5);
    expect(report.items.map((i) => i.id)).toEqual([10]);
  });

  it("devuelve vacío si la respuesta no trae usergrades", async () => {
    moodleRestMock.mockResolvedValue({ warnings: [] });
    expect(await fetchCourseGradeReport(5)).toEqual({ items: [], grades: [] });
  });
});

describe("fetchUserItemGrade", () => {
  const response = (rows: unknown[], userid = 501) => ({ usergrades: [{ userid, useridnumber: "et-student-s1", gradeitems: rows }] });

  it("pide el libro de ese alumno y devuelve el ítem con lo que hace falta para escribirlo", async () => {
    moodleRestMock.mockResolvedValue(
      response([item({ id: 9 }), item({ cmid: 77, itemnumber: 0, graderaw: 60, gradeislocked: false, gradeisoverridden: true })]),
    );

    const found = await fetchUserItemGrade(2356, 501, 10);

    expect(moodleRestMock).toHaveBeenCalledWith("gradereport_user_get_grade_items", { courseid: "2356", userid: "501" });
    expect(found).toMatchObject({
      item: { id: 10, itemType: "mod", itemModule: "assign", cmid: 77, itemNumber: 0, gradeMax: 100, locked: false },
      raw: 60,
      locked: false,
      overridden: true,
    });
  });

  it("encuentra el ítem aunque esté oculto: para escribir no importa si se ve", async () => {
    moodleRestMock.mockResolvedValue(response([item({ gradeishidden: true })]));
    expect(await fetchUserItemGrade(2356, 501, 10)).not.toBeNull();
  });

  it("null si el ítem ya no está o la respuesta es de otro alumno", async () => {
    moodleRestMock.mockResolvedValue(response([item({ id: 9 })]));
    expect(await fetchUserItemGrade(2356, 501, 10)).toBeNull();
    moodleRestMock.mockResolvedValue(response([item()], 999));
    expect(await fetchUserItemGrade(2356, 501, 10)).toBeNull();
  });

  it("una columna manual viaja sin cmid", async () => {
    moodleRestMock.mockResolvedValue(response([item({ itemtype: "manual", itemmodule: null })]));
    expect((await fetchUserItemGrade(2356, 501, 10))?.item.cmid).toBeNull();
  });
});

describe("updateActivityGrade", () => {
  const params = { moodleCourseId: 2356, itemModule: "assign", cmid: 77, itemNumber: 0, moodleUserId: 501, grade: 58.33333 };

  it("escribe en el libro con el módulo del curso, sin tocar el ítem", async () => {
    moodleRestMock.mockResolvedValue(0);

    expect(await updateActivityGrade(params)).toBe(0);
    expect(moodleRestMock).toHaveBeenCalledWith("core_grades_update_grades", {
      source: "edutrack",
      courseid: "2356",
      component: "mod_assign",
      activityid: "77",
      itemnumber: "0",
      "grades[0][studentid]": "501",
      "grades[0][grade]": "58.33333",
    });
  });

  it("devuelve el código de Moodle, y -1 si la respuesta no es un número", async () => {
    moodleRestMock.mockResolvedValue(4);
    expect(await updateActivityGrade(params)).toBe(4);
    moodleRestMock.mockResolvedValue("0");
    expect(await updateActivityGrade(params)).toBe(0);
    // `Number(null)` sería 0: no puede leerse como un OK.
    moodleRestMock.mockResolvedValue(null);
    expect(await updateActivityGrade(params)).toBe(-1);
  });
});
