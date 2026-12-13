/**
 * Environment-agnostic policy for reminders that reference a task which no
 * longer exists.
 *
 * The server backends enforce reminder→task integrity with a foreign key; the
 * browser store has no foreign keys. The *decision* of which links to drop, and
 * the count reported to the operator, must still be identical everywhere, so the
 * pure decision lives here and is shared by the server import/create paths and
 * the browser import path. Keeping it in `src/lib` makes it safe to bundle into
 * the client, unlike the server-only orchestration that reacts to FK errors.
 */

export interface ReminderTaskLinkCandidate {
  taskId?: string | null;
}

/** Distinct, non-empty task ids referenced by the given reminders. */
export function collectCandidateTaskIds(reminders: ReminderTaskLinkCandidate[]): string[] {
  return [...new Set(
    reminders
      .map((reminder) => reminder.taskId)
      .filter((id): id is string => Boolean(id)),
  )];
}

export interface ReminderTaskLinkPartition {
  /** Effective task id per reminder, in input order, or null when the task was missing. */
  effectiveTaskIds: (string | null)[];
  /** Distinct task ids that were dropped because the referenced task does not exist. */
  droppedTaskIds: string[];
  /** Number of reminders whose link was actually dropped (one task may back several reminders). */
  droppedReminderTaskLinkCount: number;
}

/**
 * Decide, per reminder, whether to keep its task link. A link is dropped when
 * its task id is not in `existingTaskIds`; the dropped ids are reported once per
 * distinct id, while `droppedReminderTaskLinkCount` counts the affected rows.
 */
export function partitionReminderTaskLinks(
  reminders: ReminderTaskLinkCandidate[],
  existingTaskIds: ReadonlySet<string>,
): ReminderTaskLinkPartition {
  const dropped = new Set<string>();
  let droppedReminderTaskLinkCount = 0;
  const effectiveTaskIds = reminders.map((reminder) => {
    // Normalize falsy values (e.g. "") to null so this matches
    // `collectCandidateTaskIds`, which only looks up truthy ids. Otherwise an
    // empty-string taskId would skip the existence check here but still be
    // written to the foreign-key-constrained column, failing the whole import.
    const taskId = reminder.taskId || null;
    if (taskId && !existingTaskIds.has(taskId)) {
      dropped.add(taskId);
      droppedReminderTaskLinkCount += 1;
      return null;
    }
    return taskId;
  });
  return { effectiveTaskIds, droppedTaskIds: [...dropped], droppedReminderTaskLinkCount };
}

export interface ReminderTaskLinkSanitizeResult<T extends ReminderTaskLinkCandidate> {
  /** Reminders in input order, with a dangling link removed (set to `undefined`). */
  reminders: T[];
  /** Number of reminders whose link was actually dropped. */
  droppedReminderTaskLinkCount: number;
}

/**
 * Return the reminders with every dangling task link removed. Shared by the
 * persistence import and the in-memory store restore so both hold the same
 * reminders: if only persistence dropped a link, the store's auto-persist could
 * write the dangling id back after the import.
 */
export function sanitizeReminderTaskLinks<T extends ReminderTaskLinkCandidate>(
  reminders: T[],
  existingTaskIds: ReadonlySet<string>,
): ReminderTaskLinkSanitizeResult<T> {
  const { effectiveTaskIds, droppedReminderTaskLinkCount } = partitionReminderTaskLinks(
    reminders,
    existingTaskIds,
  );
  const sanitized = reminders.map((reminder, index) => (
    effectiveTaskIds[index] === (reminder.taskId || null)
      ? reminder
      : ({ ...reminder, taskId: effectiveTaskIds[index] ?? undefined } as T)
  ));
  return { reminders: sanitized, droppedReminderTaskLinkCount };
}
