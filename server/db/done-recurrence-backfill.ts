import type { DbClient, SeriesOccurrenceRow } from './index.js';
import type { TaskEntity } from '../../src/lib/persistence-types.js';
import { normalizeRootScopeId } from '../../src/lib/scope-tree.js';
import {
  doneRecurrenceSplit,
  isDoneRecurrenceSplitCandidate,
  isOwnedOccurrence,
  isSplitExceptionFor,
  occurrenceId,
  resolveDoneRecurrenceAnchor,
} from '../../src/lib/recurrence/done-series.js';

type BackfillClient = Pick<
  DbClient,
  | 'getTasks'
  | 'getTasksByIds'
  | 'getSeriesOccurrences'
  | 'importTasks'
  | 'updateTask'
  | 'deleteTask'
  | 'markDoneRecurrenceReconciled'
>;

/**
 * Rows per batch. Each batch is a keyset-paginated read and an event-loop
 * yield in between, so a large history cannot turn into an unbounded
 * background scan.
 */
export const DONE_RECURRENCE_BACKFILL_BATCH_SIZE = 200;

export type DoneRecurrenceConflict = {
  taskId: string;
  exceptionId: string;
};

export type DoneRecurrenceBackfillFailure = {
  taskId: string;
  exceptionId: string;
  message: string;
};

export type DoneRecurrenceBackfillResult = {
  converted: number;
  /**
   * Legacy rows left unconverted because their deterministic occurrence id is
   * already owned by a different series or scope. Reported to the caller and
   * marked reconciled so the sweep stops reselecting them; resolving the
   * ownership conflict is manual.
   */
  conflicts: DoneRecurrenceConflict[];
  /** Rows whose write failed; left unmarked so a later sweep retries them. */
  failures: DoneRecurrenceBackfillFailure[];
};

export type DoneRecurrenceBackfillOptions = {
  /** Workspace root id, used to normalize the legacy `'root'` scope sentinel. */
  rootScopeId?: string;
};

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Reconcile Done tasks written with a recurrence by earlier versions: split
 * each into the active series template plus a Done occurrence on its anchor
 * date so it stops being a hidden, non-expanding template.
 *
 * Stopping a series now clears its rule (see `isSeriesStopTransition`), so a
 * Done+recurrence row written by current code can no longer exist; only rows
 * from before the split (or written by a pre-split replica during a rolling
 * deploy) reach this sweep. A historical stopped template that already has
 * occurrence rows is still preserved here, since its occurrence history proves
 * it was a template rather than a legacy Done write. The one exception is an
 * interrupted split that left only its deterministic Done exception behind:
 * that exception is recognized by its split shape (see
 * `isSplitExceptionFor`), so the repair completes instead of being skipped as
 * a stopped template forever.
 *
 * Preserved templates and ownership conflicts are stamped as reconciled so the
 * periodic query stops selecting them; only rows still needing work (and
 * transient failures) stay in the scan set. Reads are batched per page (fresh
 * rows and existing occurrences) while writes stay per row. Each fresh row is
 * re-checked before writing so a concurrent edit made by a live replica during
 * a rolling deploy is not overwritten by a stale batch snapshot.
 */
export async function backfillDoneRecurrenceSplits(
  client: BackfillClient,
  options: DoneRecurrenceBackfillOptions = {},
): Promise<DoneRecurrenceBackfillResult> {
  const rootScopeId = options.rootScopeId ?? 'root';
  let converted = 0;
  const conflicts: DoneRecurrenceConflict[] = [];
  const failures: DoneRecurrenceBackfillFailure[] = [];
  let cursor = '';

  for (;;) {
    const { data } = await client.getTasks(
      undefined,
      { limit: DONE_RECURRENCE_BACKFILL_BATCH_SIZE },
      undefined,
      undefined,
      undefined,
      {
        includeDeleted: false,
        skipCount: true,
        legacyDoneRecurrence: true,
        afterId: cursor,
      },
    );
    if (data.length === 0) break;
    cursor = data[data.length - 1].id;

    const candidates = data.filter(isDoneRecurrenceSplitCandidate);

    if (candidates.length > 0) {
      // Re-read the page's rows in one query so concurrent edits on another
      // replica are not clobbered by the earlier batch snapshot.
      const freshRows = await client.getTasksByIds(candidates.map((task) => task.id));
      const freshById = new Map(freshRows.map((task) => [task.id, task]));
      const freshCandidates = candidates
        .map((task) => freshById.get(task.id))
        .filter((current): current is TaskEntity =>
          Boolean(current) && isDoneRecurrenceSplitCandidate(current),
        );

      const occurrencesBySeries = new Map<string, SeriesOccurrenceRow[]>();
      if (freshCandidates.length > 0) {
        const occurrences = await client.getSeriesOccurrences(
          freshCandidates.map((task) => task.id),
        );
        for (const occurrence of occurrences) {
          const list = occurrencesBySeries.get(occurrence.seriesId);
          if (list) list.push(occurrence);
          else occurrencesBySeries.set(occurrence.seriesId, [occurrence]);
        }
      }

      const pending: Array<{
        current: TaskEntity;
        anchorDate: string;
        exceptionId: string;
      }> = [];
      const reconciledIds: string[] = [];

      for (const current of freshCandidates) {
        const occurrences = occurrencesBySeries.get(current.id) ?? [];
        const anchorDate = resolveDoneRecurrenceAnchor(current);
        if (
          occurrences.length === 0 ||
          (occurrences.length === 1 &&
            isSplitExceptionFor(current, occurrences[0], anchorDate))
        ) {
          pending.push({
            current,
            anchorDate,
            exceptionId: occurrenceId(current.id, anchorDate),
          });
        } else {
          // A historical stopped template; leave its template + occurrence
          // history intact and stop re-reading it on every sweep.
          reconciledIds.push(current.id);
        }
      }

      if (pending.length > 0) {
        const existingExceptions = await client.getTasksByIds(
          Array.from(new Set(pending.map((item) => item.exceptionId))),
        );
        const existingById = new Map(existingExceptions.map((task) => [task.id, task]));
        const now = new Date().toISOString();

        for (const { current, anchorDate, exceptionId } of pending) {
          const existing = existingById.get(exceptionId);
          if (existing) {
            const sameScope =
              normalizeRootScopeId(existing.scopeCircleId, rootScopeId) ===
              normalizeRootScopeId(current.scopeCircleId, rootScopeId);
            if (!isOwnedOccurrence(existing, current.id, anchorDate) || !sameScope) {
              console.error(
                `Done-recurrence backfill skipped ${current.id}: ${exceptionId} already belongs to another series or scope`,
              );
              conflicts.push({ taskId: current.id, exceptionId });
              reconciledIds.push(current.id);
              continue;
            }
          }

          const split = doneRecurrenceSplit(current, {
            recurrence: current.recurrence,
            anchorDate,
            now,
          });
          const exceptionPatch = {
            ...split.exceptionPatch,
            scopeCircleId: current.scopeCircleId,
            updatedAt: now,
          } as Partial<TaskEntity>;
          const exceptionRow = {
            ...current,
            ...exceptionPatch,
          } as TaskEntity;
          const seriesPatch = {
            ...split.seriesPatch,
            dueTime: current.dueTime ?? null,
            updatedAt: now,
          } as Partial<TaskEntity>;

          // Write the Done occurrence first so a series write failure cannot
          // lose the completion record; clean up a newly inserted occurrence
          // if the series write fails so the row can be retried safely. A
          // single failing row is reported and skipped so it cannot block the
          // rest of the historical sweep.
          let createdException = false;
          try {
            if (existing) {
              const updatedException = await client.updateTask(exceptionId, exceptionPatch);
              if (!updatedException) {
                throw new Error(`occurrence row ${exceptionId} disappeared during update`);
              }
            } else {
              await client.importTasks([exceptionRow]);
              createdException = true;
            }
            const updatedSeries = await client.updateTask(current.id, seriesPatch);
            if (!updatedSeries) {
              if (createdException) {
                await client.deleteTask(exceptionId).catch(() => undefined);
              }
              continue;
            }
            converted += 1;
          } catch (error) {
            if (createdException) {
              await client.deleteTask(exceptionId).catch(() => undefined);
            }
            const message = error instanceof Error ? error.message : String(error);
            console.error(
              `Done-recurrence backfill failed for ${current.id}: ${message}`,
            );
            failures.push({ taskId: current.id, exceptionId, message });
          }
        }
      }

      if (reconciledIds.length > 0) {
        try {
          await client.markDoneRecurrenceReconciled(reconciledIds);
        } catch (error: unknown) {
          console.error('Failed to mark reconciled Done-recurrence rows:', error);
        }
      }
    }

    if (data.length < DONE_RECURRENCE_BACKFILL_BATCH_SIZE) break;
    await yieldToEventLoop();
  }

  return { converted, conflicts, failures };
}
