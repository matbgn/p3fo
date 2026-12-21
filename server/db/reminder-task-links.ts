/**
 * Shared policy for reminders that reference a task which no longer exists.
 *
 * Both the single-row create path and the bulk import path must keep the
 * reminder but store it without a dangling task link. They use different
 * mechanisms on purpose:
 * - `createReminder` reacts to the foreign-key violation of its one insert.
 * - `importReminders` pre-checks every distinct task id in a single query so a
 *   restore carrying thousands of reminders does not cost an extra round-trip
 *   per row.
 *
 * The pure decision (which links are dropped) lives in `src/lib` so the browser
 * adapter can share it too; the server-only orchestration and the logged
 * outcome stay here so the two backends and the two call paths cannot drift
 * apart.
 */
import {
  collectCandidateTaskIds,
  partitionReminderTaskLinks,
} from '../../src/lib/reminder-task-links.js';
import type {
  ReminderTaskLinkCandidate,
  ReminderTaskLinkPartition,
} from '../../src/lib/reminder-task-links.js';

/**
 * Shared import-path orchestration for reminders: look up every distinct task id
 * once (via the backend-specific `loadExistingTaskIds`), partition the links,
 * and log the outcome once. Both backends call this so the count semantics and
 * the log stay identical.
 */
export async function resolveReminderTaskLinks(
  reminders: ReminderTaskLinkCandidate[],
  loadExistingTaskIds: (candidateTaskIds: string[]) => Promise<ReadonlySet<string>> | ReadonlySet<string>,
  backendLabel: string,
): Promise<ReminderTaskLinkPartition> {
  const candidateTaskIds = collectCandidateTaskIds(reminders);
  const existingTaskIds = candidateTaskIds.length > 0
    ? await loadExistingTaskIds(candidateTaskIds)
    : new Set<string>();
  const partition = partitionReminderTaskLinks(reminders, existingTaskIds);
  if (partition.droppedTaskIds.length > 0) {
    // Count only: the dropped ids are caller-supplied and must not be written
    // raw into logs (log injection / amplification).
    console.warn(
      `${backendLabel}: importReminders dropped ${partition.droppedReminderTaskLinkCount} reminder task link(s) ` +
      `across ${partition.droppedTaskIds.length} missing task id(s)`,
    );
  }
  return partition;
}

/**
 * Run a single reminder insert, keeping the reminder without a task link if the
 * insert fails because the referenced task does not exist. Retrying on the
 * foreign-key error (instead of pre-checking) keeps the one-row insert atomic
 * and avoids a check-then-insert race.
 */
export async function withReminderTaskLinkFallback<T>(
  reminder: ReminderTaskLinkCandidate,
  insert: () => T | Promise<T>,
  isForeignKeyViolation: (error: unknown) => boolean,
  backendLabel: string,
): Promise<T> {
  try {
    return await insert();
  } catch (error) {
    if (!isForeignKeyViolation(error)) throw error;
    // Do not log the raw id: it is caller-supplied and may be unbounded or
    // contain control characters (log injection / amplification).
    console.warn(`${backendLabel}: reminder references a missing task; storing it without a task link`);
    reminder.taskId = undefined;
    return await insert();
  }
}

/** node:sqlite reports a foreign-key failure as SQLITE_CONSTRAINT_FOREIGNKEY (787) on `errcode`. */
export function isSqliteForeignKeyViolation(error: unknown): boolean {
  return (error as { errcode?: number } | null)?.errcode === 787;
}

/** Postgres reports a foreign-key failure as SQLSTATE 23503. */
export function isPostgresForeignKeyViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === '23503';
}
