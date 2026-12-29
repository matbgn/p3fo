/**
 * Pure rules for the Done-task -> recurring-series split.
 *
 * A recurrence written onto a plain Done task must not leave a Done row that
 * looks like a series template (hidden and non-expanding). Instead the row
 * becomes the series template (active) and an occurrence on its anchor date
 * keeps the completed state. These helpers are shared by the client engine,
 * the HTTP server and the database backfill so the split cannot drift between
 * write paths.
 */

import { resolveCompletedAtMs, toTimeMs } from '../metrics.js';
import { toDateKey } from '../planner/dates.js';
import { isTerminalTask } from '../sprint-types.js';

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * True for a well-formed key that also names a real calendar day. DATE_KEY
 * alone accepts impossible dates such as `2026-02-30`, which Date would
 * silently roll over into the next month.
 */
export function isRealDateKey(key: unknown): key is string {
  if (typeof key !== 'string' || !DATE_KEY.test(key)) return false;
  const [year, month, day] = key.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

export function occurrenceId(seriesId: string, date: string): string {
  return `${seriesId}:${date}`;
}

/** True when a stored/request recurrence value actually carries a rule. */
export function hasRecurrenceRule(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed !== '' && trimmed !== 'null';
  }
  return typeof value === 'object';
}

/**
 * True for the shape that must be split into a series template plus a Done
 * occurrence: a live Done row carrying a recurrence rule that is not itself an
 * occurrence. Shared by every server write path, the import handler and the
 * reconciliation sweep so the eligibility rule cannot drift between them.
 */
export function isDoneRecurrenceSplitCandidate(task: {
  triageStatus?: unknown;
  seriesId?: unknown;
  deletedAt?: unknown;
  recurrence?: unknown;
}): boolean {
  return (
    task.triageStatus === 'Done' &&
    !task.seriesId &&
    !task.deletedAt &&
    hasRecurrenceRule(task.recurrence)
  );
}

/** Statuses that stop a task from expanding/participating in workflow. */
function isTerminalStatus(status: unknown): boolean {
  return isTerminalTask({ triageStatus: status as string });
}

/**
 * True when a live series template is being moved to a terminal status, i.e.
 * the user is stopping the series by marking its template Done/Dropped/Archived
 * (the engine treats terminal templates as stopped). A Dropped/Archived row
 * carrying a rule that is then marked Done counts too: a rule can be written
 * onto a terminal task, and moving it to Done would otherwise land in the
 * legacy Done+rule shape and be reopened by the reconciliation sweep.
 *
 * Rewriting a row that is already Done with a rule is left alone: that is the
 * legacy shape the backfill repairs (and a genuine old stopped template with
 * occurrence history).
 *
 * Stopping clears the recurrence rule so the persisted row stays a plain
 * terminal task. That keeps future stops out of the legacy reconciliation
 * sweep, which only repairs rows written before the split existed.
 */
export function isSeriesStopTransition(
  task: { recurrence?: unknown; seriesId?: unknown; triageStatus?: unknown },
  nextStatus: unknown,
): boolean {
  return (
    hasRecurrenceRule(task.recurrence) &&
    !task.seriesId &&
    isTerminalStatus(nextStatus) &&
    (!isTerminalStatus(task.triageStatus) ||
      (nextStatus === 'Done' && task.triageStatus !== 'Done'))
  );
}

/**
 * True when `occurrence` is the exception row owned by `seriesId` on
 * `date`. Shared by the PATCH repair path and the reconciliation sweep so
 * neither can accept an occurrence the other treats as a conflict.
 */
export function isOwnedOccurrence(
  occurrence: { seriesId?: unknown; occurrenceDate?: unknown },
  seriesId: string,
  occurrenceDate: string,
): boolean {
  return occurrence.seriesId === seriesId && occurrence.occurrenceDate === occurrenceDate;
}

/**
 * True when `occurrence` is the Done exception a split of `candidate` wrote,
 * rather than a real occurrence materialized from a stopped series template.
 * The split copies the original Done row's `createdAt` (the completion happened
 * when that row was created) on the deterministic `<series>:<anchor>` id, while
 * a materialized occurrence is stamped with the time it was created. Used by
 * the reconciliation sweep to detect an interrupted split and finish it instead
 * of misclassifying the candidate as a stopped template forever.
 */
export function isSplitExceptionFor(
  candidate: { id: string; createdAt?: unknown },
  occurrence: {
    id?: unknown;
    seriesId?: unknown;
    occurrenceDate?: unknown;
    triageStatus?: unknown;
    recurrence?: unknown;
    createdAt?: unknown;
  },
  anchorDate: string,
): boolean {
  return (
    occurrence.id === occurrenceId(candidate.id, anchorDate) &&
    isOwnedOccurrence(occurrence, candidate.id, anchorDate) &&
    occurrence.triageStatus === 'Done' &&
    !hasRecurrenceRule(occurrence.recurrence) &&
    toTimeMs(occurrence.createdAt) !== null &&
    toTimeMs(occurrence.createdAt) === toTimeMs(candidate.createdAt)
  );
}

/**
 * Calendar date key of a stored completion timestamp, or null when absent or
 * unparseable. Uses UTC so the derived anchor does not depend on the host's
 * local timezone (the server may run in a different zone than the device).
 */
export function dateKeyFromTimestamp(value: unknown): string | null {
  const ms = toTimeMs(value);
  if (ms === null) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * The anchor date a Done task's rule should use: an explicit valid planned
 * date, otherwise the day it was completed (or its legacy termination mirror),
 * otherwise today. An explicit null/unscheduled date does not fall back to the
 * old planned date. Shared by the client, all server write paths, import and
 * the backfill so every path splits a Done task on the same day.
 */
export function resolveDoneRecurrenceAnchor(
  source: {
    plannedDate?: unknown;
    completedAt?: unknown;
    terminationDate?: unknown;
  },
  now: Date = new Date(),
): string {
  if (isRealDateKey(source.plannedDate)) return source.plannedDate;
  return (
    dateKeyFromTimestamp(source.completedAt) ??
    dateKeyFromTimestamp(source.terminationDate) ??
    toDateKey(now)
  );
}

/**
 * Completion timestamps for the Done occurrence: a legacy row may carry the
 * completion only in `terminationDate`, and a Done row without either counts
 * from its occurrence date. Shared by every split path.
 */
export function resolveDoneRecurrenceCompletion(
  completedAt: string | number | null | undefined,
  terminationDate: string | number | null | undefined,
): { completedAt: string | number | null; terminationDate: string | number | null } {
  // Delegate the fallback order to resolveCompletedAtMs so every completion
  // reader agrees; keep the chosen raw value so its representation is preserved.
  const resolvedMs = resolveCompletedAtMs({ completedAt, terminationDate, triageStatus: 'Done' });
  const usableTerminationDate = toTimeMs(terminationDate) !== null ? terminationDate : null;
  const resolvedCompletedAt =
    resolvedMs === undefined
      ? null
      : toTimeMs(completedAt) === resolvedMs
        ? completedAt
        : terminationDate;
  const resolvedTerminationDate = usableTerminationDate ?? resolvedCompletedAt;
  return { completedAt: resolvedCompletedAt, terminationDate: resolvedTerminationDate };
}

export type DoneRecurrenceSource = {
  id: string;
  plannedDate?: string | null;
  plannedPosition?: string | null;
  dueDate?: string | number | null;
  dueTime?: string | null;
  terminationDate?: string | number | null;
  completedAt?: string | number | null;
  createdAt?: string | number | null;
  timer?: unknown;
};

/** Overrides that turn a plain Done row into the active series template. */
export function doneRecurrenceSeriesFields<S extends DoneRecurrenceSource>(
  source: S,
  anchorDate: string,
) {
  return {
    plannedDate: anchorDate,
    seriesId: null,
    occurrenceDate: null,
    triageStatus: 'Ready' as const,
    completedAt: undefined,
    // Active rows mirror their deadline in terminationDate instead of the
    // completion timestamp the Done row stored there.
    terminationDate: source.dueDate,
    blockedSince: undefined,
    timer: [] as [],
  };
}

/** Overrides for the Done occurrence row that keeps the completed state. */
export function doneRecurrenceExceptionFields<S extends DoneRecurrenceSource>(
  source: S,
  anchorDate: string,
  now: string | number,
) {
  const completedAt = source.completedAt ?? undefined;
  return {
    id: occurrenceId(source.id, anchorDate),
    plannedDate: anchorDate,
    plannedPosition: source.plannedPosition ?? null,
    recurrence: null,
    seriesId: source.id,
    occurrenceDate: anchorDate,
    triageStatus: 'Done' as const,
    completedAt,
    terminationDate: source.terminationDate ?? completedAt,
    parentId: null,
    children: [] as [],
    timer: (Array.isArray(source.timer) ? source.timer : []) as unknown[],
    blockedSince: null,
    // The occurrence happened when the original Done row was created; keep
    // its timestamp instead of re-stamping a historical row as brand new.
    createdAt: source.createdAt ?? now,
    updatedAt: now,
    deletedAt: undefined,
  };
}

export type DoneRecurrenceSplit = {
  seriesPatch: ReturnType<typeof doneRecurrenceSeriesFields> & { recurrence?: unknown };
  exceptionPatch: ReturnType<typeof doneRecurrenceExceptionFields>;
};

/**
 * The one pure Done-task conversion: resolves the anchor and completion
 * timestamps and returns the overrides for the series template and its Done
 * occurrence. Persistence and broadcasting stay local to each caller.
 */
export function doneRecurrenceSplit<S extends DoneRecurrenceSource>(
  source: S,
  options: { recurrence?: unknown; anchorDate?: string; now?: string | number } = {},
): DoneRecurrenceSplit {
  const anchorDate = isRealDateKey(options.anchorDate)
    ? options.anchorDate
    : resolveDoneRecurrenceAnchor(source);
  const completion = resolveDoneRecurrenceCompletion(
    source.completedAt,
    source.terminationDate,
  );
  const exceptionSource = { ...source, ...completion };
  const now = options.now ?? new Date().toISOString();
  return {
    seriesPatch: {
      ...(options.recurrence !== undefined ? { recurrence: options.recurrence } : {}),
      ...doneRecurrenceSeriesFields(source, anchorDate),
    },
    exceptionPatch: doneRecurrenceExceptionFields(exceptionSource, anchorDate, now),
  };
}
