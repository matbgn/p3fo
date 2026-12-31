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

type SplitShapeCandidateInput = {
  triageStatus?: unknown;
  seriesId?: unknown;
  deletedAt?: unknown;
  recurrence?: unknown;
};

/**
 * True for the shape that must be split into a series template plus a Done
 * occurrence: a live Done row carrying a recurrence rule that is not itself an
 * occurrence. Shared by every server write path, the import handler and the
 * reconciliation sweep so the eligibility rule cannot drift between them.
 */
export function isDoneRecurrenceSplitCandidate(task: SplitShapeCandidateInput): boolean {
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

function hasSplitExceptionShape(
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
    toTimeMs(candidate.createdAt) !== null
  );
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
  if (!hasSplitExceptionShape(candidate, occurrence, anchorDate)) return false;
  return toTimeMs(occurrence.createdAt) === toTimeMs(candidate.createdAt);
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

/** A P3Fo subtask row taking part in the Done-task split. */
export type DoneRecurrenceSubtaskLike = {
  id: string;
  parentId?: string | null;
  triageStatus?: string;
  children?: string[];
  deletedAt?: unknown;
  completedAt?: unknown;
  terminationDate?: unknown;
  dueDate?: unknown;
  dueTime?: unknown;
  plannedDate?: string | null;
  plannedTime?: string | null;
  plannedPosition?: string | null;
  recurrence?: unknown;
  seriesId?: unknown;
  occurrenceDate?: unknown;
  timer?: unknown;
  blockedSince?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
};

/**
 * Deterministic id of the unchecked checklist copy the series template keeps
 * for future occurrences. Deterministic so the client, HTTP server and
 * reconciliation sweep produce the same row for the same split instead of
 * duplicating it. Avoids `:` so it can never be mistaken for an occurrence id.
 */
const SUBTASK_COPY_MARKER = '--subtask--';

export function subtaskCopyId(seriesId: string, subtaskId: string): string {
  return `${subtaskId}${SUBTASK_COPY_MARKER}${seriesId}`;
}

/**
 * True for a subtask that owns its own recurrence tree (a nested series
 * template or occurrence). Every split and clone path keeps these intact
 * instead of reparenting, stripping, or copying them into an ancestor plan.
 */
export function isIndependentRecurrenceRoot(task: {
  recurrence?: unknown;
  seriesId?: unknown;
}): boolean {
  return hasRecurrenceRule(task.recurrence) || Boolean(task.seriesId);
}

/** Live descendants of `rootId`, in breadth-first order, by `parentId`. */
export function collectLiveDescendants<
  T extends { id: string; parentId?: string | null; deletedAt?: unknown },
>(all: T[], rootId: string): T[] {
  return collectLiveDescendantsMany(all, [rootId]).get(rootId) ?? [];
}

/**
 * Live descendants of `rootId` that a materialized occurrence clones: breadth-
 * first order excluding nested recurrence/series roots and their subtrees, the
 * same independent-root rule `doneRecurrenceSubtaskPlan` preserves.
 */
export function collectCloneableDescendants<
  T extends {
    id: string;
    parentId?: string | null;
    deletedAt?: unknown;
    recurrence?: unknown;
    seriesId?: unknown;
  },
>(all: T[], rootId: string): T[] {
  const skipped = new Set<string>();
  const result: T[] = [];
  for (const item of collectLiveDescendants(all, rootId)) {
    if (isIndependentRecurrenceRoot(item) || skipped.has(item.parentId ?? '')) {
      skipped.add(item.id);
      continue;
    }
    result.push(item);
  }
  return result;
}

/**
 * Build the live descendants map for several roots from one parent index so a
 * batch import does not rebuild the index once per split candidate.
 */
export function collectLiveDescendantsMany<
  T extends { id: string; parentId?: string | null; deletedAt?: unknown },
>(all: T[], rootIds: Iterable<string>): Map<string, T[]> {
  const byParent = new Map<string, T[]>();
  for (const item of all) {
    if (!item.parentId || item.deletedAt != null) continue;
    const list = byParent.get(item.parentId);
    if (list) list.push(item);
    else byParent.set(item.parentId, [item]);
  }

  const result = new Map<string, T[]>();
  for (const rootId of new Set(rootIds)) {
    const descendants: T[] = [];
    const seen = new Set<string>([rootId]);
    const queue = [rootId];
    for (let head = 0; head < queue.length; head++) {
      const parentId = queue[head];
      for (const child of byParent.get(parentId) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        descendants.push(child);
        queue.push(child.id);
      }
    }
    result.set(rootId, descendants);
  }
  return result;
}

/**
 * Merge descendant groups collected for one or more roots (later groups win,
 * so payload rows override stored rows on import) and keep only rows in the
 * split scope. Shared by the server split planner and the client local split
 * so scope filtering and group precedence cannot drift between them.
 */
export function mergeSplitDescendants<
  T extends { id: string; scopeCircleId?: string | null },
>(
  descendantGroups: ReadonlyArray<readonly T[] | undefined>,
  options: {
    splitScope: string;
    normalizeScope: (scopeCircleId: string | null | undefined) => string;
  },
): T[] {
  const merged = new Map<string, T>();
  for (const group of descendantGroups) {
    for (const row of group ?? []) merged.set(row.id, row);
  }
  return Array.from(merged.values()).filter(
    (row) => options.normalizeScope(row.scopeCircleId) === options.splitScope,
  );
}

/** True when `id` is a deterministic unchecked copy generated for `seriesId`. */
export function isSubtaskCopyId(seriesId: string, id: string): boolean {
  return id.endsWith(`${SUBTASK_COPY_MARKER}${seriesId}`);
}

/**
 * Shape of an unchecked checklist copy: the Done card keeps the original
 * subtask rows, while the series template (and every materialized occurrence
 * cloned from it) gets copies reset to an unstarted Backlog state. Shared by
 * the Done-task split and the client occurrence clone so the reset fields
 * cannot drift between them.
 */
export function buildUncheckedSubtaskCopy<T extends DoneRecurrenceSubtaskLike>(
  item: T,
  options: {
    id: string;
    parentId: string | null;
    children: string[];
    now: string | number;
  },
): T {
  return {
    ...item,
    id: options.id,
    parentId: options.parentId,
    children: options.children,
    triageStatus: item.triageStatus === 'Done' ? 'Backlog' : item.triageStatus,
    completedAt: undefined,
    terminationDate: undefined,
    dueDate: undefined,
    dueTime: undefined,
    plannedDate: null,
    plannedTime: null,
    plannedPosition: null,
    recurrence: null,
    seriesId: null,
    occurrenceDate: null,
    deletedAt: undefined,
    timer: [],
    blockedSince: undefined,
    createdAt: options.now,
    updatedAt: options.now,
  } as unknown as T;
}

export type DoneRecurrenceSubtaskPlan<T extends DoneRecurrenceSubtaskLike> = {
  /** Existing direct children that move under the Done occurrence. */
  reparented: T[];
  /** New unchecked copies left under the series template for later occurrences. */
  copies: T[];
  seriesChildren: string[];
  exceptionChildren: string[];
};

/**
 * Split a Done task's subtask subtree between the Done occurrence and the
 * series template, mirroring Plain Week v0.4.17: the done card keeps the
 * checklist exactly as it was (checked ones stay checked) and the template
 * gets unchecked copies (Done -> Backlog, no completion/time tracking) that
 * future materialized occurrences clone.
 *
 * P3Fo stores subtasks as separate rows linked by `parentId`, so the plan
 * reparents direct children under the exception and creates a recursively
 * mapped unchecked copy subtree under the template.
 */
export function doneRecurrenceSubtaskPlan<T extends DoneRecurrenceSubtaskLike>(
  seriesId: string,
  exceptionId: string,
  descendants: T[],
  now: string | number,
): DoneRecurrenceSubtaskPlan<T> {
  // Generated copies are deterministic and may already exist after an
  // interrupted split. Ignore them (and any nested copies of copies) so a
  // retry re-plans the original checklist instead of moving or copying them.
  const live = descendants.filter(
    (item) =>
      item.id !== seriesId &&
      item.id !== exceptionId &&
      item.deletedAt == null &&
      !isSubtaskCopyId(seriesId, item.id),
  );
  // Any descendant that is itself a series root or a series occurrence owns
  // its own recurrence tree, so keep it (and its subtree) out of this
  // ancestor's plan: a nested Done+recurrence candidate is its own upcoming
  // split, and an already-active template/occurrence must not be reparented,
  // stripped of its rule, or cloned by the ancestor. Derived here from the
  // descendant set so every split path (HTTP, sweep, client, import) agrees on
  // the independent roots instead of each computing its own set.
  const independentRootIds = new Set<string>();
  for (const item of live) {
    if (isIndependentRecurrenceRoot(item)) {
      independentRootIds.add(item.id);
    }
  }
  const childrenOf = new Map<string, T[]>();
  for (const item of live) {
    if (!item.parentId) continue;
    const list = childrenOf.get(item.parentId);
    if (list) list.push(item);
    else childrenOf.set(item.parentId, [item]);
  }

  const rootParent = (parentId: string | null | undefined) =>
    parentId === seriesId || parentId === exceptionId;

  // Walk only the subtree rooted at the template or its existing occurrence
  // so unrelated rows in a shared payload cannot be touched, a deleted
  // subtask hides its branch, and nested independent split candidates keep
  // their own subtree instead of being consumed by this plan.
  const ordered: T[] = [];
  const orderedIds = new Set<string>();
  const visit = (parentId: string) => {
    for (const child of childrenOf.get(parentId) ?? []) {
      if (orderedIds.has(child.id)) continue;
      if (independentRootIds.has(child.id)) continue;
      orderedIds.add(child.id);
      ordered.push(child);
      visit(child.id);
    }
  };
  visit(seriesId);
  visit(exceptionId);

  const direct = ordered.filter((item) => rootParent(item.parentId));
  const reparented = direct.map((item) => ({
    ...item,
    parentId: exceptionId,
    children: (childrenOf.get(item.id) ?? [])
      .filter(
        (child) => orderedIds.has(child.id) || independentRootIds.has(child.id),
      )
      .map((child) => child.id),
    updatedAt: now,
  }) as unknown as T);

  const copyId = (id: string) => subtaskCopyId(seriesId, id);
  const copies = ordered.map((item) => {
    const childCopies = (childrenOf.get(item.id) ?? [])
      .filter((child) => orderedIds.has(child.id))
      .map((child) => copyId(child.id));
    const parentId = rootParent(item.parentId) ? seriesId : copyId(item.parentId as string);
    return buildUncheckedSubtaskCopy(item, {
      id: copyId(item.id),
      parentId,
      children: childCopies,
      now,
    });
  });

  const independentChildrenOf = (parentId: string) =>
    (childrenOf.get(parentId) ?? [])
      .filter((child) => independentRootIds.has(child.id))
      .map((child) => child.id);

  const seriesChildren = [
    ...direct.map((item) => copyId(item.id)),
    ...independentChildrenOf(seriesId),
  ];
  const seriesChildSet = new Set(seriesChildren);
  // A retried split may already have its unchecked copies under the template;
  // they were filtered out of `live` so they are not re-planned, but they are
  // still direct children of the series and must stay in its children array.
  for (const item of descendants) {
    if (
      item.deletedAt == null &&
      item.parentId === seriesId &&
      item.id !== seriesId &&
      item.id !== exceptionId &&
      isSubtaskCopyId(seriesId, item.id) &&
      !seriesChildSet.has(item.id)
    ) {
      seriesChildSet.add(item.id);
      seriesChildren.push(item.id);
    }
  }

  return {
    reparented,
    copies,
    seriesChildren,
    exceptionChildren: [
      ...direct.map((item) => item.id),
      ...independentChildrenOf(exceptionId),
    ],
  };
}

/**
 * Merge descendant groups collected for one or more roots, keep only rows in
 * the split scope, and build the shared subtask plan. Every split path (HTTP,
 * sweep, import and the client local split) uses this with its own scope
 * normalizer so scope filtering, group precedence and planning cannot drift.
 */
export function planDoneRecurrenceSubtaskSplit<
  T extends DoneRecurrenceSubtaskLike & { scopeCircleId?: string | null },
>(options: {
  seriesId: string;
  exceptionId: string;
  descendantGroups: ReadonlyArray<readonly T[] | undefined>;
  splitScope: string;
  normalizeScope: (scopeCircleId: string | null | undefined) => string;
  now: string | number;
}): { descendantRows: T[]; subtaskPlan: DoneRecurrenceSubtaskPlan<T> } {
  const merged = mergeSplitDescendants(options.descendantGroups, {
    splitScope: options.splitScope,
    normalizeScope: options.normalizeScope,
  });
  return {
    descendantRows: merged,
    subtaskPlan: doneRecurrenceSubtaskPlan(
      options.seriesId,
      options.exceptionId,
      merged,
      options.now,
    ),
  };
}
