import type { Task } from '@/hooks/useTasks';

/**
 * Fields that belong to the recurrence template rather than to a single
 * occurrence. Title and comment are handled separately because the editor saves
 * them on close instead of on every keystroke.
 */
export const SERIES_INHERITED_FIELDS = [
  'category',
  'color',
  'difficulty',
  'userId',
  'plannedTime',
  'durationInMinutes',
  'roleId',
  'urgent',
  'impact',
  'majorIncident',
  'sprintTarget',
  'linkedVoteIds',
] as const;

export function sameSeriesValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
  }
  return a === b;
}

/**
 * Build the patch that should be written to a series template from the edits
 * made to one of its occurrences.
 *
 * Only fields that changed since `baseline` (the occurrence snapshot captured
 * when the editor opened) are included, so pre-existing overrides are not
 * silently propagated. Occurrence-specific fields (date, status, timer,
 * deadline, hierarchy, ordering) are never part of the patch. That exclusion is
 * intentional even though some of them (`dueTime`, `priority`) are copied when
 * an occurrence is created: they describe one occurrence's schedule/order, not
 * the template's editable attributes.
 */
export function buildSeriesPatch(
  occurrence: Task,
  baseline: Task,
  local: { title: string; comment: string },
): Partial<Task> {
  const patch: Partial<Task> = {};

  if (local.title !== baseline.title) patch.title = local.title;
  if (local.comment !== (baseline.comment || '')) patch.comment = local.comment;

  for (const key of SERIES_INHERITED_FIELDS) {
    const next = (occurrence as unknown as Record<string, unknown>)[key];
    const before = (baseline as unknown as Record<string, unknown>)[key];
    if (!sameSeriesValue(next, before)) {
      (patch as unknown as Record<string, unknown>)[key] = next;
    }
  }

  return patch;
}
