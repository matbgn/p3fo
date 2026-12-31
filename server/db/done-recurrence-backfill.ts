/**
 * Helpers for splitting a Done recurring task into its series template, Done
 * occurrence and checklist subtask changes.
 *
 * There is intentionally no legacy Done+recurrence backfill/reconciliation
 * sweep here: no recurrence card was marked Done after 1.3.0, and every fleet
 * instance was verified to have zero legacy Done+recurrence rows.
 */
import type { DbClient } from './index.js';
import type { TaskEntity } from '../../src/lib/persistence-types.js';
import { normalizeRootScopeId } from '../../src/lib/scope-tree.js';
import {
  planDoneRecurrenceSubtaskSplit,
  type DoneRecurrenceSubtaskPlan,
} from '../../src/lib/recurrence/done-series.js';
import { fetchTaskDescendantsByRoots } from './task-descendants.js';

type SubtaskRollbackClient = Pick<
  DbClient,
  'deleteTask' | 'bulkUpdateTaskParents' | 'bulkDeleteTasks'
>;
type SubtaskSplitClient = SubtaskRollbackClient & Pick<DbClient, 'importTasks' | 'updateTask'>;
type SubtaskPrepareClient = SubtaskRollbackClient & Pick<DbClient, 'getTasks' | 'getTasksByIds'>;

/**
 * Move the plan's reparented originals under the Done occurrence without
 * re-upserting their full rows: a user may edit a subtask concurrently, and a
 * full-row upsert from a stale snapshot would revert those edits. The batched
 * parent patch updates only the structural fields in one statement/transaction
 * instead of 2N serial round-trips.
 */
export async function bulkReparentDoneRecurrenceSubtasks(
  client: Pick<DbClient, 'bulkUpdateTaskParents'>,
  reparented: readonly TaskEntity[],
): Promise<string[]> {
  if (reparented.length === 0) return [];
  const { missingIds } = await client.bulkUpdateTaskParents(
    reparented.map((row) => ({
      id: row.id,
      parentId: row.parentId ?? null,
      updatedAt: row.updatedAt ?? null,
    })),
  );
  return missingIds;
}

export async function reparentDoneRecurrenceSubtasks(
  client: Pick<DbClient, 'bulkUpdateTaskParents'>,
  reparented: readonly TaskEntity[],
): Promise<void> {
  const missingIds = await bulkReparentDoneRecurrenceSubtasks(client, reparented);
  if (missingIds.length > 0) {
    throw new Error(`subtask row ${missingIds[0]} disappeared during reparent`);
  }
}

/**
 * Merge descendant rows collected for one or more roots, keep only those in
 * the split scope, and build the shared subtask plan. Every server split path
 * uses this so scope filtering and planning cannot drift between them.
 */
export function planDoneRecurrenceSubtasks(options: {
  seriesId: string;
  exceptionId: string;
  descendantGroups: ReadonlyArray<readonly TaskEntity[] | undefined>;
  scopeCircleId?: string | null;
  rootScopeId?: string;
  now: string | number;
}): { descendantRows: TaskEntity[]; subtaskPlan: DoneRecurrenceSubtaskPlan<TaskEntity> } {
  const rootScopeId = options.rootScopeId ?? 'root';
  const splitScope = normalizeRootScopeId(options.scopeCircleId, rootScopeId);
  return planDoneRecurrenceSubtaskSplit({
    seriesId: options.seriesId,
    exceptionId: options.exceptionId,
    descendantGroups: options.descendantGroups,
    splitScope,
    normalizeScope: (scopeCircleId) => normalizeRootScopeId(scopeCircleId, rootScopeId),
    now: options.now,
  });
}

/** Load the deterministic copy ids that already exist across one or more plans. */
export async function loadExistingSubtaskCopyIds(
  client: Pick<DbClient, 'getTasksByIds'>,
  plans: ReadonlyArray<Pick<DoneRecurrenceSubtaskPlan<TaskEntity>, 'copies'>>,
): Promise<Set<string>> {
  const copyIds = Array.from(
    new Set(plans.flatMap((plan) => plan.copies.map((copy) => copy.id))),
  );
  if (copyIds.length === 0) return new Set();
  return new Set((await client.getTasksByIds(copyIds)).map((row) => row.id));
}

type SubtaskExceptionWrite =
  | { mode: 'none' }
  | { mode: 'insert'; row: TaskEntity }
  | { mode: 'update'; patch: Partial<TaskEntity> };

/** Exception write accepted by the request-side split writer: never updates. */
type RequestSubtaskExceptionWrite = Exclude<SubtaskExceptionWrite, { mode: 'update' }>;

/** Rows to upsert for one split: new copies plus an inserted occurrence. */
function collectDoneRecurrenceSubtaskImportRows(options: {
  subtaskPlan: Pick<DoneRecurrenceSubtaskPlan<TaskEntity>, 'copies'>;
  existingCopyIds: ReadonlySet<string>;
  exception?: SubtaskExceptionWrite;
}): TaskEntity[] {
  const copyRows = options.subtaskPlan.copies.filter(
    (copy) => !options.existingCopyIds.has(copy.id),
  );
  const exception = options.exception ?? { mode: 'none' };
  return exception.mode === 'insert' ? [exception.row, ...copyRows] : copyRows;
}

async function updateDoneRecurrenceSubtaskException(
  client: Pick<DbClient, 'updateTask'>,
  exceptionId: string,
  patch: Partial<TaskEntity>,
): Promise<void> {
  const updatedException = await client.updateTask(exceptionId, patch);
  if (!updatedException) {
    throw new Error(`occurrence row ${exceptionId} disappeared during update`);
  }
}

/**
 * Apply the exception/copy/reparent writes for one split. Copies are always
 * written before originals are reparented so a crash cannot leave originals
 * moved under the occurrence with no template copies.
 */
export async function writeDoneRecurrenceSubtaskChanges(
  client: SubtaskSplitClient,
  options: {
    subtaskPlan: Pick<DoneRecurrenceSubtaskPlan<TaskEntity>, 'copies' | 'reparented'>;
    existingCopyIds: ReadonlySet<string>;
    exception?: RequestSubtaskExceptionWrite;
  },
): Promise<void> {
  const importRows = collectDoneRecurrenceSubtaskImportRows(options);
  if (importRows.length > 0) await client.importTasks(importRows);
  await reparentDoneRecurrenceSubtasks(client, options.subtaskPlan.reparented);
}

/**
 * Prepare a Done-recurrence subtask split in one place: batched descendant
 * load, scope filtering, planning, existing-copy lookup and rollback closure.
 * Shared by the HTTP POST/PATCH split paths.
 */
export async function prepareDoneRecurrenceSubtaskSplit(
  client: SubtaskPrepareClient,
  options: {
    seriesId: string;
    exceptionId: string;
    descendantRootIds: string[];
    scopeCircleId?: string | null;
    rootScopeId?: string;
    now: string | number;
    deleteException: boolean;
  },
): Promise<{
  subtaskPlan: DoneRecurrenceSubtaskPlan<TaskEntity>;
  existingCopyIds: Set<string>;
  rollbackSubtasks: () => Promise<boolean>;
}> {
  const descendantsByRoot = await fetchTaskDescendantsByRoots(
    client,
    options.descendantRootIds,
  );
  const { descendantRows, subtaskPlan } = planDoneRecurrenceSubtasks({
    seriesId: options.seriesId,
    exceptionId: options.exceptionId,
    descendantGroups: options.descendantRootIds.map(
      (rootId) => descendantsByRoot.get(rootId) ?? [],
    ),
    scopeCircleId: options.scopeCircleId,
    rootScopeId: options.rootScopeId,
    now: options.now,
  });
  const existingCopyIds = await loadExistingSubtaskCopyIds(client, [subtaskPlan]);
  const rollbackSubtasks = createDoneRecurrenceSubtaskRollback(client, {
    exceptionId: options.exceptionId,
    deleteException: options.deleteException,
    subtaskPlan,
    existingCopyIds,
    descendantRows,
  });
  return { subtaskPlan, existingCopyIds, rollbackSubtasks };
}

/**
 * Best-effort rollback for a partially written Done-recurrence subtask split:
 * remove rows this attempt created and restore the reparented originals.
 * Shared by the HTTP update and create routes so their rollback guards cannot
 * drift.
 */
export async function rollbackDoneRecurrenceSubtasks(
  client: SubtaskRollbackClient,
  options: {
    exceptionId: string;
    deleteException: boolean;
    copies: TaskEntity[];
    existingCopyIds: ReadonlySet<string>;
    reparented: TaskEntity[];
    originalDescendantsById: ReadonlyMap<string, TaskEntity>;
  },
): Promise<boolean> {
  // Restore the reparented originals *before* deleting the occurrence:
  // deleteTask cascades through descendants, so deleting first would remove
  // their deeper subtasks and the restore below only brings back direct rows.
  let restoredOriginals = true;
  if (options.reparented.length > 0) {
    try {
      // A row deleted concurrently has nothing to restore: bulkUpdateTaskParents
      // reports it as missing and deleting the occurrence next cannot cascade
      // into it. One batched parent patch replaces 2N serial round-trips.
      await client.bulkUpdateTaskParents(
        options.reparented.map((row) => {
          const original = options.originalDescendantsById.get(row.id) ?? row;
          return {
            id: original.id,
            parentId: original.parentId ?? null,
            updatedAt: original.updatedAt ?? null,
          };
        }),
      );
    } catch (error) {
      restoredOriginals = false;
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        `Done-recurrence rollback failed to restore subtasks for ${options.exceptionId}: ${message}`,
      );
    }
  }
  // Only delete the occurrence once every reparented original is back under
  // the series template. If the restore failed, the originals (and their
  // deeper subtrees) still hang off the occurrence and deleting it would
  // cascade-delete them permanently; leave the row in its repairable state.
  let exceptionRemoved = true;
  if (options.deleteException && restoredOriginals) {
    try {
      await client.deleteTask(options.exceptionId);
    } catch {
      exceptionRemoved = false;
    }
  }
  const copyById = new Map(options.copies.map((copy) => [copy.id, copy]));
  const childrenByCopyId = new Map<string, string[]>();
  for (const copy of options.copies) {
    const parentId = copy.parentId;
    if (!parentId || !copyById.has(parentId)) continue;
    const siblings = childrenByCopyId.get(parentId);
    if (siblings) siblings.push(copy.id);
    else childrenByCopyId.set(parentId, [copy.id]);
  }
  // A pre-existing copy in a subtree forbids cascading from its ancestor.
  const hasExistingCopyInSubtree = new Set<string>();
  for (const copy of options.copies) {
    if (!options.existingCopyIds.has(copy.id)) continue;
    let ancestor = copyById.get(copy.parentId ?? '');
    while (ancestor && !hasExistingCopyInSubtree.has(ancestor.id)) {
      hasExistingCopyInSubtree.add(ancestor.id);
      ancestor = copyById.get(ancestor.parentId ?? '');
    }
  }
  let copiesRemoved = true;
  const coveredByCascade = new Set<string>();
  // New copy subtrees with no pre-existing copy inside: one batched cascading
  // delete removes all of them (and all their descendants are copies too).
  const pureCopyRootIds = options.copies
    .filter(
      (copy) =>
        !options.existingCopyIds.has(copy.id) &&
        !copyById.has(copy.parentId ?? '') &&
        !hasExistingCopyInSubtree.has(copy.id),
    )
    .map((copy) => copy.id);
  if (pureCopyRootIds.length > 0) {
    try {
      await client.bulkDeleteTasks(pureCopyRootIds);
      for (const rootId of pureCopyRootIds) {
        const subtree = [rootId];
        for (let index = 0; index < subtree.length; index++) {
          if (coveredByCascade.has(subtree[index])) continue;
          coveredByCascade.add(subtree[index]);
          for (const childId of childrenByCopyId.get(subtree[index]) ?? []) {
            subtree.push(childId);
          }
        }
      }
    } catch {
      copiesRemoved = false;
    }
  }
  // Remaining copies (mixed with pre-existing ones, or whose cascading delete
  // failed) are removed deepest-first. deleteTask cascades through every
  // descendant, so an ancestor of a pre-existing copy must be skipped too:
  // deleting it after its surviving child would still remove that child.
  for (const copy of [...options.copies].reverse()) {
    if (options.existingCopyIds.has(copy.id)) continue;
    if (coveredByCascade.has(copy.id)) continue;
    if (hasExistingCopyInSubtree.has(copy.id)) {
      // Cleanup is incomplete: report it so callers keep the recoverable state
      // instead of treating the rollback as a clean removal.
      copiesRemoved = false;
      continue;
    }
    try {
      await client.deleteTask(copy.id);
    } catch {
      copiesRemoved = false;
    }
  }
  return restoredOriginals && exceptionRemoved && copiesRemoved;
}

/**
 * Build the rollback closure for one Done-recurrence split. Shared by the HTTP
 * update and create routes so both derive the original descendant map and
 * rollback arguments identically.
 */
export function createDoneRecurrenceSubtaskRollback(
  client: SubtaskRollbackClient,
  options: {
    exceptionId: string;
    deleteException: boolean;
    subtaskPlan: Pick<DoneRecurrenceSubtaskPlan<TaskEntity>, 'copies' | 'reparented'>;
    existingCopyIds: ReadonlySet<string>;
    descendantRows: TaskEntity[];
  },
): () => Promise<boolean> {
  const originalDescendantsById = new Map(
    options.descendantRows.map((row) => [row.id, row]),
  );
  return () =>
    rollbackDoneRecurrenceSubtasks(client, {
      exceptionId: options.exceptionId,
      deleteException: options.deleteException,
      copies: options.subtaskPlan.copies,
      existingCopyIds: options.existingCopyIds,
      reparented: options.subtaskPlan.reparented,
      originalDescendantsById,
    });
}

/**
 * Shared cleanup for a failed split attempt: roll the subtask split back and,
 * only when cleanup succeeded, restore the pre-split row or remove the series
 * template the attempt created. If cleanup failed the caller leaves the
 * pending row (or the created template) recoverable instead of dropping the
 * recurrence rule or orphaning rows.
 */
export async function rollbackDoneRecurrenceSplitAttempt(
  client: Pick<DbClient, 'updateTask' | 'deleteTask'>,
  options: {
    rollbackSubtasks: () => Promise<boolean>;
    restoreTask?: { id: string; row: TaskEntity };
    deleteTemplateId?: string;
  },
): Promise<void> {
  const rolledBack = await options.rollbackSubtasks();
  if (!rolledBack) return;
  if (options.restoreTask) {
    await client
      .updateTask(options.restoreTask.id, {
        ...options.restoreTask.row,
      } as Partial<TaskEntity>)
      .catch(() => undefined);
  }
  if (options.deleteTemplateId) {
    await client.deleteTask(options.deleteTemplateId).catch(() => undefined);
  }
}
