import type { MoodleGradePushStatus } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { sameMoodleGrade, toMoodleRaw } from "../../services/gradebook/moodle-scale.js";
import {
  fetchUserItemGrade,
  MOODLE_GRADE_UPDATE_ITEM_LOCKED,
  MOODLE_GRADE_UPDATE_OK,
  updateActivityGrade,
  type MoodleUserItemGrade,
} from "./gradebook.js";
import { getMappedId } from "./object-map.js";
import { resolveMoodleAcademicScope } from "./scope.js";

/**
 * Pase a Moodle de una nota importada que se corrigió en EduTrack (tarea `GRADE_PUSH` de la cola).
 *
 * Es la única escritura de notas hacia Moodle, y es angosta a propósito: sólo un **valor** (ni
 * "No rindió" ni un borrado), sólo de **actividades** (una columna manual del libro no tiene
 * servicio web) y sólo al **libro de calificaciones** (`updateActivityGrade` explica por qué no a la
 * tarea). Lo que pasa queda en la nota (`moodlePushStatus`, `moodlePushMessage`) para que la libreta
 * lo diga junto al valor. Reimportar sigue sin pisar la corrección (`isEditedInEduTrack`).
 */

export type GradePushPayload = { assessmentId: string; studentId: string };

/** Qué intento es: en el último, si Moodle sigue sin responder, la nota queda en `FAILED`. */
export type GradePushAttempt = { attempt: number; maxAttempts: number };

/** Lo que lee la persona junto a la nota. Nada técnico: ni servicios web ni códigos. */
export const PUSH_MESSAGES = {
  noCourse: "Esta asignatura no tiene curso en Moodle.",
  noAccount: "El alumno no tiene cuenta en Moodle.",
  noScale: "La escala de la evaluación no es numérica: no hay cómo convertir la nota.",
  itemGone: "La actividad ya no está en Moodle.",
  manualItem: "Es una columna cargada a mano en Moodle: desde EduTrack no se puede cambiar.",
  locked: "En Moodle esa nota está bloqueada.",
  overridden: "En Moodle cambiaron esa nota a mano en el libro de calificaciones: no se pisa.",
  retrying: "Moodle no respondió; se vuelve a intentar.",
  failed: "Moodle no respondió después de varios intentos. Volvé a guardar la nota para probar de nuevo.",
} as const;

const GRADE_SELECT = {
  id: true,
  valueHundredths: true,
  isAbsent: true,
  assessment: {
    select: {
      source: true,
      deletedAt: true,
      moodleGradeItemId: true,
      gradingScale: { select: { maxValueHundredths: true } },
      gradeBook: {
        select: {
          schoolYearId: true,
          courseOfferingId: true,
          subjectId: true,
          orientationId: true,
          courseOrientationId: true,
        },
      },
    },
  },
} as const;

type GradeRow = {
  id: string;
  valueHundredths: number | null;
  isAbsent: boolean;
  assessment: {
    source: string;
    deletedAt: Date | null;
    moodleGradeItemId: number | null;
    gradingScale: { maxValueHundredths: number | null } | null;
    gradeBook: {
      schoolYearId: string;
      courseOfferingId: string;
      subjectId: string;
      orientationId: string | null;
      courseOrientationId: string | null;
    };
  };
};

/** Lo que se pasa: un valor de una evaluación importada que sigue viva. */
function pushableValue(grade: GradeRow | null): number | null {
  if (!grade || grade.isAbsent || grade.valueHundredths == null) return null;
  const { assessment } = grade;
  if (assessment.source !== "MOODLE_IMPORT" || assessment.moodleGradeItemId == null || assessment.deletedAt) return null;
  return grade.valueHundredths;
}

type Outcome = { status: Extract<MoodleGradePushStatus, "SYNCED" | "SKIPPED">; message: string | null; wrote: boolean };

const skipped = (message: string): Outcome => ({ status: "SKIPPED", message, wrote: false });

/** Por qué Moodle no va a aceptar la nota (o no se va a ver), o `null` si se puede escribir. */
function blockReason(current: MoodleUserItemGrade | null): string | null {
  if (!current) return PUSH_MESSAGES.itemGone;
  const { item } = current;
  if (item.itemType !== "mod" || !item.itemModule || item.cmid == null) return PUSH_MESSAGES.manualItem;
  if (item.locked || current.locked) return PUSH_MESSAGES.locked;
  if (current.overridden) return PUSH_MESSAGES.overridden;
  return null;
}

/** Busca dónde va la nota en Moodle y la escribe si hace falta. Lanza si Moodle no respondió. */
async function pushValue(grade: GradeRow, value: number, studentId: string): Promise<Outcome> {
  const { assessment } = grade;
  const scaleMax = assessment.gradingScale?.maxValueHundredths;
  if (scaleMax == null || scaleMax <= 0) return skipped(PUSH_MESSAGES.noScale);

  const scope = resolveMoodleAcademicScope(assessment.gradeBook);
  const moodleCourseId = scope ? await getMappedId("SUBJECT_COURSE", scope.idnumber) : null;
  if (moodleCourseId == null) return skipped(PUSH_MESSAGES.noCourse);
  const moodleUserId = await getMappedId("STUDENT", studentId);
  if (moodleUserId == null) return skipped(PUSH_MESSAGES.noAccount);

  const current = await fetchUserItemGrade(moodleCourseId, moodleUserId, assessment.moodleGradeItemId!);
  const blocked = blockReason(current);
  if (blocked || !current) return skipped(blocked ?? PUSH_MESSAGES.itemGone);

  const { item } = current;
  const raw = toMoodleRaw(value, { maxHundredths: scaleMax }, item);
  if (current.raw != null && sameMoodleGrade(current.raw, raw)) return { status: "SYNCED", message: null, wrote: false };

  const code = await updateActivityGrade({
    moodleCourseId,
    itemModule: item.itemModule!,
    cmid: item.cmid!,
    itemNumber: item.itemNumber ?? 0,
    moodleUserId,
    grade: raw,
  });
  if (code === MOODLE_GRADE_UPDATE_OK) return { status: "SYNCED", message: null, wrote: true };
  if (code === MOODLE_GRADE_UPDATE_ITEM_LOCKED) return skipped(PUSH_MESSAGES.locked);
  throw new Error(`MOODLE_GRADE_UPDATE_FAILED: Moodle respondió ${code}`);
}

/**
 * Deja el resultado en la nota, sólo si sigue valiendo lo que se pasó: si alguien la volvió a
 * corregir mientras tanto, ya hay otra tarea en la cola y este resultado es viejo.
 */
async function settle(gradeId: string, value: number, status: MoodleGradePushStatus, message: string | null): Promise<void> {
  await prisma.assessmentGrade.updateMany({
    where: { id: gradeId, valueHundredths: value, isAbsent: false },
    data: {
      moodlePushStatus: status,
      moodlePushMessage: message,
      ...(status === "SYNCED" ? { moodlePushedAt: new Date() } : {}),
    },
  });
}

/** Manejador de la tarea `GRADE_PUSH`. Lanza cuando Moodle no respondió, para que la cola reintente. */
export async function pushGradeToMoodle(payload: GradePushPayload, attempt: GradePushAttempt): Promise<void> {
  const grade: GradeRow | null = await prisma.assessmentGrade.findUnique({
    where: { assessmentId_studentId: { assessmentId: payload.assessmentId, studentId: payload.studentId } },
    select: GRADE_SELECT,
  });
  // Borrada, "No rindió" o una evaluación que ya no es de Moodle: no hay nada que pasar.
  const value = pushableValue(grade);
  if (value == null || !grade) return;

  try {
    const outcome = await pushValue(grade, value, payload.studentId);
    await settle(grade.id, value, outcome.status, outcome.message);
    if (outcome.wrote) {
      // Una línea para Wazuh, sin datos personales.
      console.log(
        `[moodle] nota corregida pasada a Moodle evaluacion=${payload.assessmentId} item=${grade.assessment.moodleGradeItemId}`,
      );
    }
  } catch (error) {
    const last = attempt.attempt >= attempt.maxAttempts;
    await settle(grade.id, value, last ? "FAILED" : "PENDING", last ? PUSH_MESSAGES.failed : PUSH_MESSAGES.retrying);
    throw error;
  }
}
