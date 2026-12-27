import type { DbClient } from './db/index.js';
import type { TaskEntity } from '../src/lib/persistence-types.js';
import type { SprintStateEntity, SprintTaskLike } from '../src/lib/sprint-types.js';
import {
  attachDrivingMetricsToNewlyClosed,
  buildSprintTasks,
} from '../src/lib/sprint-types.js';
import { MAX_AUTO_CLOSE_STALENESS_MS, sweepSprintState } from '../src/lib/sprint-autoclose.js';
import { resolveRootScopeId, scopeBearingIds } from '../src/lib/scope-tree.js';
import { captureSprintDrivingMetrics, who5CaptureFields } from '../src/lib/driving-metrics.js';
import { toMetricTasks } from '../src/lib/metrics.js';
import { resolveCloseAnalytics, resolveSprintWho5, type CloseAnalytics } from './sprint-analytics.js';
import { withSprintStateLock } from './sprint-state-lock.js';

export function toSprintTasks(entities: TaskEntity[]): SprintTaskLike[] {
  return buildSprintTasks(entities);
}

let started = false;
let running = false;

/**
 * Server-side authoritative auto-close. Runs once at startup and every minute.
 * The browser catch-up uses the same pure sweep when no server is available.
 */
export function startSprintScheduler(
  db: DbClient,
  onTasksUpdated?: (task: TaskEntity) => void,
): void {
  if (started) return;
  started = true;

  const run = async () => {
    if (running) return;
    running = true;
    try {
      // Read + compute phase runs OUTSIDE the per-scope sprint-state lock. The
      // heavyweight analytics queries (users, QoL responses, WHO-5) and the
      // close computation must never extend the serialized section, otherwise
      // the scope's other sprint-state writers block behind them. Only the
      // compare-and-update and task-flag writes below take the scope's lock.
      const circles = await db.getCircles();
      // Deterministic root shared with REST, the WS gate and the client so the
      // scheduler never writes auto-close state to a different scope than the
      // one the rest of the system treats as root. `scopeBearingIds` is the
      // same helper REST authorization uses, so the two scope sets cannot
      // drift.
      const rootScopeId = resolveRootScopeId(circles);
      const scopes = scopeBearingIds(circles, rootScopeId);

      // One query for every scope instead of one per circle on every tick.
      const sprintStates = await db.getAllSprintStates();
      if (sprintStates.length === 0) return;
      const stateByScope = new Map(
        sprintStates.map((entry) => [entry.scopeCircleId ?? 'root', entry]),
      );

      const settings = await db.getAppSettings().catch(() => null);
      const timeZone = settings?.timezone ?? 'Europe/Zurich';

      // Shared analytics reads for every scope that closes in this tick.
      // Read lazily so a tick with nothing to close does no extra queries.
      // Memoize the in-flight promise (not the resolved value): when a single
      // sweep closes several sprints in one scope, the capture callback runs
      // concurrently, and assigning after `await` would start a duplicate
      // user/QoL read per closing sprint.
      let captureContext: Promise<CloseAnalytics> | null = null;
      const getCaptureContext = () => {
        captureContext ??= resolveCloseAnalytics(db);
        return captureContext;
      };

      interface ScopeWork {
        scopeId: string;
        stateUpdatedAt: string | null;
        nextState: SprintStateEntity;
        taskFlagUpdates: Record<string, boolean>;
        notifications: string[];
        entities: TaskEntity[];
      }
      const work: ScopeWork[] = [];

      for (const scopeId of scopes) {
        const state = stateByScope.get(scopeId);
        if (!state || state.sprints.length === 0) continue;

        const nowMs = Date.now();
        let hasDueSprint = false;
        let hasStaleDueSprint = false;
        for (const sprint of state.sprints) {
          if (
            sprint.status !== 'active' ||
            sprint.autoClose?.enabled !== true ||
            sprint.autoClose.status !== 'armed'
          ) {
            continue;
          }
          const dueAt = sprint.autoClose.dueAt;
          if (!Number.isFinite(dueAt)) {
            hasStaleDueSprint = true;
            continue;
          }
          if (dueAt > nowMs) continue;
          if (nowMs - dueAt > MAX_AUTO_CLOSE_STALENESS_MS) {
            hasStaleDueSprint = true;
          } else {
            hasDueSprint = true;
          }
        }
        const hasStaleArmedClose = state.sprints.some(
          (sprint) => sprint.status === 'closed' && sprint.autoClose?.status === 'armed',
        );
        if (!hasDueSprint && !hasStaleDueSprint && !hasStaleArmedClose) continue;

        const entities = hasDueSprint
          ? (await db.getTasks(undefined, undefined, undefined, undefined, undefined, { scopeIds: [scopeId] })).data
          : [];
        const result = sweepSprintState(state, buildSprintTasks(entities), nowMs, timeZone);
        if (!result.changed) continue;

        let nextState = result.state;
        // Gate on the sweep's own close result, not on having task rows: an
        // armed sprint whose scope has no tasks still closes, and it must get the
        // same captured driving-metrics record as the manual and browser paths.
        if (result.closedSprintIds.length > 0) {
          // Analytics capture must never block the close itself: a slow or
          // failing QoL/wellbeing read is logged and the sprint still closes
          // with whatever metrics were already computed. The shared helper only
          // calls back for sprints that actually transitioned to closed.
          try {
            // Resolve the task projection lazily: it is only needed when a
            // sprint actually closed in this sweep.
            let metricTasks: ReturnType<typeof toMetricTasks> | null = null;
            nextState = await attachDrivingMetricsToNewlyClosed(
              result.state,
              result.closedSprintIds,
              async (sprint) => {
                const { users, qli } = await getCaptureContext();
                metricTasks ??= toMetricTasks(entities);
                const who5 = await resolveSprintWho5(db, scopeId, sprint.id);
                return captureSprintDrivingMetrics({
                  tasks: metricTasks,
                  users,
                  settings,
                  effectiveness: qli?.score ?? null,
                  ...who5CaptureFields(who5),
                  capturedAt: sprint.updatedAt,
                });
              },
            );
          } catch (error) {
            console.error(`[sprint] driving-metrics capture failed for ${scopeId}:`, error);
          }
        }

        work.push({
          scopeId,
          stateUpdatedAt: state.updatedAt ?? null,
          nextState,
          taskFlagUpdates: result.taskFlagUpdates,
          notifications: result.notifications,
          entities,
        });
      }

      if (work.length === 0) return;

      // Write phase: each scope's lock only covers the compare-and-update and
      // its dependent task-flag writes, never the reads above.
      for (const item of work) {
        await withSprintStateLock(item.scopeId, async () => {
          const applied = await db.compareAndUpdateSprintState(
            item.nextState,
            item.stateUpdatedAt,
            item.scopeId,
          );
          if (!applied) {
            console.warn(`[sprint] auto-close skipped for ${item.scopeId}: state changed by another writer`);
            return;
          }

          const updates = Object.entries(item.taskFlagUpdates).map(([id, sprintTarget]) => ({
            id,
            sprintTarget,
          }));
          const entityById = new Map(item.entities.map((entity) => [entity.id, entity]));
          const changed = updates.filter(
            // `item.entities` is scoped to this sprint's scope; skip any id a
            // client smuggled into the persisted scope so auto-close cannot
            // write another scope's task flags.
            (update) =>
              entityById.has(update.id) &&
              Boolean(entityById.get(update.id)?.sprintTarget) !== update.sprintTarget,
          );
          if (changed.length > 0) {
            await db.bulkUpdateSprintTargets(changed);
            if (onTasksUpdated) {
              for (const update of changed) {
                const entity = entityById.get(update.id);
                if (entity) onTasksUpdated({ ...entity, sprintTarget: update.sprintTarget });
              }
            }
          }

          item.notifications.forEach((message) => console.log(`[sprint] ${message}`));
        });
      }
    } catch (error) {
      console.error('[sprint] auto-close sweep failed:', error);
    } finally {
      running = false;
    }
  };

  void run();
  const timer = setInterval(run, 60_000);
  timer.unref();
}
