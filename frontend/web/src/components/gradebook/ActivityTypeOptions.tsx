import {
  ACTIVITY_CATEGORY_ORDER,
  ACTIVITY_CATEGORY_TITLE,
  activityCategory,
} from '@/lib/gradebook/activity-category'

export type ActivityTypeOption = { id: string; code: string; name: string; category?: string | null }

/**
 * Las opciones de un `<select>` de tipo de actividad, agrupadas por la columna de la planilla en la
 * que caen (Orales, Otras actividades, Evaluaciones escritas, Prueba semestral). La usan la carga de
 * notas y la importación desde Moodle: el tipo define la columna.
 */
export default function ActivityTypeOptions({ activityTypes }: { activityTypes: readonly ActivityTypeOption[] }) {
  return (
    <>
      {ACTIVITY_CATEGORY_ORDER.map((category) => {
        const types = activityTypes.filter((t) => activityCategory(t) === category)
        if (types.length === 0) return null
        return (
          <optgroup key={category} label={ACTIVITY_CATEGORY_TITLE[category]}>
            {types.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </optgroup>
        )
      })}
    </>
  )
}
