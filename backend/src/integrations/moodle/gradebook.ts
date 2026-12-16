import { moodleRest } from "./client.js";

/**
 * Libro de calificaciones de Moodle (`gradereport_user_get_grade_items`).
 *
 * A diferencia de `grades.ts`, que sólo ve tareas (`mod_assign`), esto devuelve **todos** los
 * ítems de calificación del curso —cuestionarios, foros, talleres, ítems manuales— con las notas
 * de todos los alumnos, en **una sola llamada**. El puente viejo hacía N llamadas, una por tarea,
 * y aun así no veía nada que no fuera una tarea.
 *
 * También tiene la única escritura de notas hacia Moodle (`updateActivityGrade`): la corrección
 * hecha en EduTrack de una nota importada. Ver `grade-push.ts`.
 *
 * Requiere habilitar `gradereport_user_get_grade_items` y `core_grades_update_grades` en el
 * external service del token (`scripts/moodle-config-webservices.php`).
 */

export type MoodleGradeItem = {
  /** Id del ítem de calificación en Moodle; identifica la evaluación al reimportar. */
  id: number;
  name: string;
  /** `mod` (actividad), `manual` (columna a mano), `category` o `course` (totales). */
  itemType: string;
  itemModule: string | null;
  /** Módulo del curso de la actividad: lo pide `core_grades_update_grades`. Nulo en los manuales. */
  cmid?: number | null;
  /** Para las actividades con más de una nota; casi siempre 0. */
  itemNumber?: number;
  gradeMin: number;
  gradeMax: number;
  hidden: boolean;
  /** Bloqueado en el libro de Moodle: no acepta notas. */
  locked?: boolean;
};

export type MoodleUserGrade = {
  moodleUserId: number;
  /** `idnumber` del usuario en Moodle; para estudiantes de EduTrack es `et-student-<uuid>`. */
  idnumber: string | null;
  itemId: number;
  /** Nota cruda en la escala del ítem; `null` si no está calificado. */
  raw: number | null;
};

export type CourseGradeReport = {
  items: MoodleGradeItem[];
  grades: MoodleUserGrade[];
};

/**
 * Número de un campo, o `null` si no hay dato.
 *
 * El chequeo explícito de `null`/`undefined`/`""` no es defensivo de más: `Number(null)` es `0` y
 * es finito, así que sin esto un alumno **sin calificar** importaría un cero — que en una libreta
 * es una nota real y de las peores.
 */
function num(row: unknown, key: string): number | null {
  if (!row || typeof row !== "object" || !(key in row)) return null;
  const raw = (row as Record<string, unknown>)[key];
  if (raw == null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function str(row: unknown, key: string): string | null {
  if (row && typeof row === "object" && key in row) {
    const value = (row as Record<string, unknown>)[key];
    return value == null ? null : String(value);
  }
  return null;
}

/**
 * Ítems que pueden convertirse en una evaluación de la libreta.
 *
 * Se descartan los totales (`course` y `category`): no son actividades sino agregados que Moodle
 * calcula, y traerlos como evaluación duplicaría lo que la libreta ya promedia por su cuenta.
 * También se descartan los ítems ocultos y los que no puntúan (`gradeMax <= 0`).
 */
export function isImportableItem(item: MoodleGradeItem): boolean {
  if (item.itemType === "course" || item.itemType === "category") return false;
  if (item.hidden) return false;
  return item.gradeMax > 0;
}

function parseItem(row: unknown): MoodleGradeItem | null {
  const id = num(row, "id");
  if (id == null) return null;
  const gradeMin = num(row, "grademin") ?? 0;
  const gradeMax = num(row, "grademax") ?? 0;
  return {
    id,
    name: str(row, "itemname") ?? `Ítem ${id}`,
    itemType: str(row, "itemtype") ?? "",
    itemModule: str(row, "itemmodule"),
    cmid: num(row, "cmid"),
    itemNumber: num(row, "itemnumber") ?? 0,
    gradeMin,
    gradeMax,
    // Moodle expone la visibilidad con dos banderas distintas según cómo se ocultó.
    hidden: flag(row, "gradeishidden") || flag(row, "gradehiddenbydate"),
    locked: flag(row, "locked"),
  };
}

function flag(row: unknown, key: string): boolean {
  return Boolean(row && typeof row === "object" && (row as Record<string, unknown>)[key]);
}

/** Lee el libro de calificaciones completo de un curso. */
export async function fetchCourseGradeReport(moodleCourseId: number): Promise<CourseGradeReport> {
  const data = await moodleRest("gradereport_user_get_grade_items", {
    courseid: String(moodleCourseId),
    // `userid=0` pide el reporte de todos los matriculados en una sola llamada.
    userid: "0",
  });

  const userGrades =
    data && typeof data === "object" && "usergrades" in data
      ? (data as { usergrades?: unknown }).usergrades
      : null;
  if (!Array.isArray(userGrades)) return { items: [], grades: [] };

  const itemsById = new Map<number, MoodleGradeItem>();
  const grades: MoodleUserGrade[] = [];

  for (const userRow of userGrades) {
    const moodleUserId = num(userRow, "userid");
    if (moodleUserId == null) continue;
    const idnumber = str(userRow, "useridnumber");
    const gradeItems = (userRow as any)?.gradeitems;
    if (!Array.isArray(gradeItems)) continue;

    for (const itemRow of gradeItems) {
      const item = parseItem(itemRow);
      if (!item || !isImportableItem(item)) continue;
      if (!itemsById.has(item.id)) itemsById.set(item.id, item);
      grades.push({ moodleUserId, idnumber, itemId: item.id, raw: num(itemRow, "graderaw") });
    }
  }

  return { items: [...itemsById.values()], grades };
}

/** La nota de un alumno en un ítem, con lo que hace falta para escribirla de vuelta. */
export type MoodleUserItemGrade = {
  item: MoodleGradeItem;
  /** Nota cruda en la escala del ítem; `null` si no está calificado. */
  raw: number | null;
  /** La nota está bloqueada en el libro de Moodle. */
  locked: boolean;
  /** Alguien la cambió a mano en el libro de Moodle: lo que se escriba desde afuera no se ve. */
  overridden: boolean;
};

function usergradesOf(data: unknown): unknown[] {
  const rows =
    data && typeof data === "object" && "usergrades" in data
      ? (data as { usergrades?: unknown }).usergrades
      : null;
  return Array.isArray(rows) ? rows : [];
}

/**
 * El ítem `itemId` del libro de un alumno (`gradereport_user_get_grade_items` con su `userid`).
 *
 * A diferencia del reporte del curso, no descarta ítems ocultos ni totales: para escribir una nota
 * importa que el ítem exista, no que se pueda importar. `null` si el ítem ya no está.
 */
export async function fetchUserItemGrade(
  moodleCourseId: number,
  moodleUserId: number,
  itemId: number,
): Promise<MoodleUserItemGrade | null> {
  const data = await moodleRest("gradereport_user_get_grade_items", {
    courseid: String(moodleCourseId),
    userid: String(moodleUserId),
  });

  for (const userRow of usergradesOf(data)) {
    if (num(userRow, "userid") !== moodleUserId) continue;
    const gradeItems = (userRow as any)?.gradeitems;
    if (!Array.isArray(gradeItems)) continue;
    for (const itemRow of gradeItems) {
      const item = parseItem(itemRow);
      if (item?.id !== itemId) continue;
      return {
        item,
        raw: num(itemRow, "graderaw"),
        locked: flag(itemRow, "gradeislocked"),
        overridden: flag(itemRow, "gradeisoverridden"),
      };
    }
  }
  return null;
}

/** Respuestas de `core_grades_update_grades` (las constantes `GRADE_UPDATE_*` de Moodle). */
export const MOODLE_GRADE_UPDATE_OK = 0;
export const MOODLE_GRADE_UPDATE_ITEM_LOCKED = 4;

/**
 * Escribe la nota de un alumno en el libro de calificaciones de Moodle (`core_grades_update_grades`).
 *
 * Va al **libro**, no a la actividad: `mod_assign_save_grade` sin la devolución exacta que escribió
 * el profesor se la borra (y sus archivos), y ningún servicio web devuelve ese texto tal cual está
 * guardado. El libro no toca la devolución ni le avisa al alumno; si después el profesor vuelve a
 * calificar en la tarea, gana lo que ponga ahí. Sólo sirve para actividades: pide el módulo del
 * curso (`cmid`), que una columna manual no tiene.
 *
 * Devuelve el código de Moodle: `MOODLE_GRADE_UPDATE_OK`, `MOODLE_GRADE_UPDATE_ITEM_LOCKED` u otro.
 */
export async function updateActivityGrade(params: {
  moodleCourseId: number;
  itemModule: string;
  cmid: number;
  itemNumber: number;
  moodleUserId: number;
  grade: number;
}): Promise<number> {
  const data: unknown = await moodleRest("core_grades_update_grades", {
    source: "edutrack",
    courseid: String(params.moodleCourseId),
    component: `mod_${params.itemModule}`,
    activityid: String(params.cmid),
    itemnumber: String(params.itemNumber),
    "grades[0][studentid]": String(params.moodleUserId),
    "grades[0][grade]": String(params.grade),
  });
  // Moodle contesta un entero suelto. Cualquier otra cosa no es un OK (`Number(null)` sería 0).
  if (typeof data === "number") return data;
  if (typeof data === "string" && /^\d+$/.test(data.trim())) return Number(data.trim());
  return -1;
}
