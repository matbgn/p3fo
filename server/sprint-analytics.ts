import type { DbClient, UserWorkloadRow } from './db/index.js';
import { resolveCloseDrivingInputs } from '../src/lib/driving-metrics.js';
import type { QliAggregate } from '../src/lib/qol-scoring.js';
import { buildWellbeingAggregate, type SprintWellbeingAggregate } from '../src/lib/sprint-types.js';

export interface CloseAnalytics {
  users: UserWorkloadRow[];
  qli: QliAggregate | null;
}

/**
 * The users and QLI aggregate fed into every sprint-close driving-metrics
 * capture. The manual close and the auto-close scheduler call this one helper so
 * a change to user filtering or QLI resolution cannot make the recorded numbers
 * depend on which path closed the sprint. The active-user + QLI rule itself is
 * shared with the browser close paths via `resolveCloseDrivingInputs`.
 */
export async function resolveCloseAnalytics(db: DbClient): Promise<CloseAnalytics> {
  return resolveCloseDrivingInputs(() => db.listUserWorkloads(), db);
}

/**
 * WHO-5 aggregate for one sprint in one scope, resolved through the shared rule.
 * Returns `null` only when nobody has answered, so a solo team's score is
 * captured. Sprint ids are only unique per scope, so the scope is part of the
 * lookup like the retro contributions.
 */
export async function resolveSprintWho5(
  db: DbClient,
  scopeCircleId: string,
  sprintId: string,
): Promise<SprintWellbeingAggregate | null> {
  return buildWellbeingAggregate(
    (await db.getSprintWellbeing(scopeCircleId, sprintId)).map((entry) => entry.answers),
  );
}
