import type { TaskEntity } from '../../src/lib/persistence-types.js';
import { collectLiveDescendantsMany } from '../../src/lib/recurrence/done-series.js';

type DescendantReadClient = {
  getTasks: (
    userId?: string,
    pagination?: { limit?: number; offset?: number },
    excludeStatuses?: string[],
    triageStatuses?: string[],
    includeSubtasks?: boolean,
    options?: {
      parentIds?: string[];
      includeDeleted?: boolean;
      skipCount?: boolean;
    } & Record<string, unknown>,
  ) => Promise<{ data: TaskEntity[]; total: number }>;
};

/**
 * Load the live descendant rows of several tasks one parent level at a time.
 * Each level is a single batched query filtered by the parent ids in the
 * frontier, so a Done-task split or batch backfill does not issue one query
 * per tree node, and a task with no subtasks costs one query.
 */
export async function fetchTaskDescendantsByRoots(
  client: DescendantReadClient,
  rootIds: string[],
): Promise<Map<string, TaskEntity[]>> {
  const roots = Array.from(
    new Set(rootIds.filter((id) => typeof id === 'string' && id.length > 0)),
  );
  const fetched: TaskEntity[] = [];
  const expandedParents = new Set<string>();
  let frontier = roots;

  while (frontier.length > 0) {
    for (const id of frontier) expandedParents.add(id);
    const page = await client.getTasks(undefined, undefined, undefined, undefined, true, {
      parentIds: frontier,
      includeDeleted: false,
      skipCount: true,
    });
    const next: string[] = [];
    const nextSeen = new Set<string>();
    for (const child of page.data) {
      const parentId = child.parentId;
      if (!parentId) continue;
      fetched.push(child);
      if (!expandedParents.has(child.id) && !nextSeen.has(child.id)) {
        nextSeen.add(child.id);
        next.push(child.id);
      }
    }
    frontier = next;
  }

  return collectLiveDescendantsMany(fetched, roots);
}
