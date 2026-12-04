import type { Task } from '../hooks/useTasks';
import { isActiveLinkedTask } from './filter-merge';
import type { FlatCircleNode } from './role-path';

export interface RoleTaskGroup {
  id: string;
  name: string;
  path: string;
  color?: string;
  tasks: Task[];
}

export interface RoleTaskGroupOptions {
  /** Only keep tasks linked to this role id. */
  roleId?: string | null;
  /** Case-insensitive task title search. */
  search?: string;
  /** Include tasks in terminal workflow states (Done/Dropped/Archived). */
  includeCompleted?: boolean;
  /** Label for the synthetic group holding links to deleted/unknown roles. */
  unknownRoleLabel?: string;
}

const UNKNOWN_GROUP_ID = '__unknown__';

// Mirrors the board ordering so a role's task list reads top-to-bottom by
// workflow priority rather than insertion order.
const STATUS_ORDER: Record<string, number> = {
  WIP: 0,
  Ready: 1,
  Backlog: 2,
  Blocked: 3,
  Done: 4,
  Dropped: 5,
  Archived: 6,
};

const byStatusThenTitle = (a: Task, b: Task): number =>
  (STATUS_ORDER[a.triageStatus] ?? 99) - (STATUS_ORDER[b.triageStatus] ?? 99) ||
  a.title.localeCompare(b.title);

/**
 * Group role-linked tasks into one bucket per role, in hierarchy order.
 *
 * Only tasks carrying a `roleId` are considered. Tasks linked to a role that
 * is not present in `roles` (for example after the role was deleted) are
 * collected into a single synthetic group so they are never silently lost.
 */
export function groupTasksByRole(
  tasks: readonly Task[],
  roles: readonly FlatCircleNode[],
  options: RoleTaskGroupOptions = {},
): RoleTaskGroup[] {
  const {
    roleId = null,
    search = '',
    includeCompleted = false,
    unknownRoleLabel = 'Unknown role',
  } = options;
  const query = search.trim().toLowerCase();
  const buckets = new Map<string, Task[]>();

  for (const task of tasks) {
    if (!task.roleId) continue;
    if (roleId && task.roleId !== roleId) continue;
    if (!isActiveLinkedTask(task, { includeCompleted })) continue;
    if (query && !task.title.toLowerCase().includes(query)) continue;

    const bucket = buckets.get(task.roleId);
    if (bucket) {
      bucket.push(task);
    } else {
      buckets.set(task.roleId, [task]);
    }
  }

  const groups: RoleTaskGroup[] = [];
  for (const role of roles) {
    const roleTasks = buckets.get(role.id);
    if (!roleTasks?.length) continue;
    buckets.delete(role.id);
    groups.push({
      id: role.id,
      name: role.name,
      path: role.path,
      color: role.color,
      tasks: [...roleTasks].sort(byStatusThenTitle),
    });
  }

  const orphanTasks = [...buckets.values()].flat();
  if (orphanTasks.length > 0) {
    groups.push({
      id: UNKNOWN_GROUP_ID,
      name: unknownRoleLabel,
      path: '',
      tasks: orphanTasks.sort(byStatusThenTitle),
    });
  }

  return groups;
}
