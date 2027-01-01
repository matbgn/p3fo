import * as React from "react";
import { toast } from "sonner";
import { eventBus } from "@/lib/events";
import { usePersistence } from "@/hooks/usePersistence";
import { yTasks, yUserSettings, transactResource, initializeCollaboration, isCollaborationEnabled, onCollaborationReady } from "@/lib/collaboration";
import { PERSISTENCE_CONFIG } from "@/lib/persistence-config";
import { taskToEntity, tasksToEntities, convertEntitiesToTasks, recomputeChildrenFromParentId } from "@/lib/task-conversions";
import { useReminderStore } from "./useReminders";
import { BrowserJsonPersistence } from "@/lib/persistence-browser";
import { getSelectedMode } from "@/lib/persistence-factory";
import { confirmDialog } from "@/lib/confirm-modal";
import { computeChildPriority } from "@/utils/priorityEncoding";
import { canUserToggleTaskTimer, isTaskTimerOwnedByUser } from "@/utils/task-timer-ownership";
import { clearLocalTaskTracking, getPresenceUserId, setLocalTaskTracking } from "@/lib/tracking-presence";
import type { TaskColor } from "@/lib/planner/types";
import { isTaskColor } from "@/lib/planner/colors";
import type { Recurrence } from "@/lib/recurrence/types";
import { compareCarryOverOrder, isCarriedOver } from "@/lib/planner/carry-over";
import { appendPosition, compareDayOrder, duplicateTaskPosition, maxPlannedPosition, positionBetween, positionForDrop } from "@/lib/planner/position";
import { normalizeDueTimestamp, resolveTaskDueFields } from "@/lib/planner/dates";
import { adjustSeriesForAnchorMove, completionPending, completionPendingPlannedDate, countsFromCompletion, doneTaskRecurrenceConversion, dueDateForOccurrence, filterWorkflowTasks, groupExceptionsBySeries, isOccurrenceDate, isSeriesExpandable, isSeriesTemplate, occurrenceId, parseStoredRecurrence, resolveSeriesAnchorDate, uniqueTasksById } from "@/lib/recurrence/engine";
import { buildUncheckedSubtaskCopy, collectCloneableDescendants, collectLiveDescendantsMany, isSeriesStopTransition, planDoneRecurrenceSubtaskSplit, resolveDoneRecurrenceAnchor } from "@/lib/recurrence/done-series";
import { getActiveScopeId, getScopeRevision, isScopeInActiveSubtree, normalizeActiveScopeId } from "@/lib/scope-state";
import { nearestScopeId } from "@/lib/scope-tree";
import { getCirclesSnapshot } from "./useCircles";
if (typeof crypto.randomUUID !== 'function') {
  crypto.randomUUID = function () {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      const r = Math.random() * 16 | 0;
      const v = c === 'x' ? r : (r & 0x3 | 0x8);
      return v.toString(16);
    }) as `${string}-${string}-${string}-${string}-${string}`;
  };
}

export type TriageStatus = "Backlog" | "Ready" | "WIP" | "Blocked" | "Done" | "Dropped" | "Archived";

/** Categories are workspace settings; any non-empty name is valid. */
export type Category = string;

export type Task = {
  id: string;
  title: string;
  parentId?: string | null;
  children?: string[];
  createdAt: number;
  triageStatus: TriageStatus;
  urgent?: boolean;
  impact?: boolean;
  majorIncident?: boolean;
  sprintTarget?: boolean;
  difficulty?: 0.5 | 1 | 2 | 3 | 5 | 8;
  timer?: { startTime: number; endTime: number }[];
  category?: Category;
  terminationDate?: number;
  dueDate?: number;
  dueTime?: string | null;
  completedAt?: number;
  comment?: string;
  durationInMinutes?: number;
  priority?: number;
  userId?: string;
  roleId?: string;
  scopeCircleId?: string | null;
  updatedAt?: number;
  linkedVoteIds?: string[];
  blockedSince?: number;
  plannedDate?: string | null;
  plannedTime?: string | null;
  plannedPosition?: string | null;
  color?: TaskColor;
  recurrence?: Recurrence | null;
  seriesId?: string | null;
  occurrenceDate?: string | null;
  deletedAt?: number;
  /** View-only next date of a series that repeats from completion. */
  projected?: boolean;
  /** The pending occurrence a projected row belongs to. */
  pendingId?: string;
};


let tasks: Task[] = [];
let isFiltered = false;

// Key for localStorage to track if default tasks have been initialized
export const DEFAULT_TASKS_INITIALIZED_KEY = 'p3fo_default_tasks_initialized';

const byId = (arr: Task[]) => Object.fromEntries(arr.map((t) => [t.id, t]));

// Compute the depth of a task by walking its parentId chain via the tasks array.
// Roots (no parentId) have depth 0. Direct children of a root have depth 1, etc.
const getDepth = (task: Task, taskList: Task[]): number => {
  let depth = 0;
  const map = byId(taskList);
  let cursor: string | null | undefined = task.parentId;
  while (cursor) {
    depth++;
    const parent: Task | undefined = map[cursor];
    if (!parent) break;
    cursor = parent.parentId;
  }
  return depth;
};

// Sync task to Yjs if collaboration is enabled
const syncTaskToYjs = (taskId: string, task: Task) => {
  if (isCollaborationEnabled()) {
    yTasks.set(taskId, task);
  }
};

const toEpochMillis = (value: unknown): number | undefined => {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
};

// Yjs is fed both by client Task objects and by server-broadcast persistence
// entities (ISO timestamps). Normalise every incoming task so consumers always
// receive the frontend shape and never crash on string timestamps.
const normalizeYjsTask = (raw: Task): Task => {
  const terminationDate = toEpochMillis(raw.terminationDate);
  const triageStatus = raw.triageStatus || 'Backlog';
  // Shared with convertEntitiesToTasks so the entity and live-Yjs load paths
  // cannot drift. A stored/hydrated null dueTime derives its time from the
  // timestamp (local midnight still yields null for genuine all-day rows).
  const { dueDate, dueTime } = resolveTaskDueFields({
    dueDate: raw.dueDate,
    terminationDate,
    triageStatus,
    dueTime: raw.dueTime,
  });

  const recurrence = parseStoredRecurrence(raw.recurrence);
  // Shared with convertEntitiesToTasks so a legacy series anchor is repaired
  // identically on both load paths and keeps expanding instead of being hidden
  // by read-side validation.
  const plannedDate = resolveSeriesAnchorDate(raw.plannedDate, raw.seriesId, recurrence);

  return {
    ...raw,
    createdAt: toEpochMillis(raw.createdAt) ?? Date.now(),
    updatedAt: toEpochMillis(raw.updatedAt) ?? Date.now(),
    terminationDate,
    // Mirror convertEntitiesToTasks: legacy rows stored the deadline for active
    // tasks and the completion time for Done tasks in terminationDate only.
    dueDate,
    dueTime,
    completedAt: toEpochMillis(raw.completedAt)
      ?? (triageStatus === 'Done' ? terminationDate : undefined),
    blockedSince: toEpochMillis(raw.blockedSince),
    deletedAt: toEpochMillis(raw.deletedAt),
    color: isTaskColor(raw.color) ? raw.color : 'none',
    plannedDate,
    recurrence,
    seriesId: raw.seriesId ?? null,
    occurrenceDate: raw.occurrenceDate ?? null,
    triageStatus,
    children: raw.children || [],
  };
};

const updateTaskInTasks = (taskId: string, updater: (task: Task) => Task) => {
  tasks = tasks.map(t => {
    if (t.id === taskId) {
      const updated = { ...updater(t), updatedAt: Date.now() };
      syncTaskToYjs(taskId, updated);
      return updated;
    }
    return t;
  });
};

/**
 * Authoritative read of whether a task still has an open timer entry.
 *
 * Reads the module-level store synchronously, so presence publishing sees a
 * just-started timer immediately instead of waiting for the debounced
 * `tasksChanged` re-render.
 */
export const getOpenTaskTimerSnapshot = (taskId: string): { startedAt: number } | null => {
  const task = tasks.find(t => t.id === taskId);
  if (!task || !task.timer || task.timer.length === 0) return null;
  const lastEntry = task.timer[task.timer.length - 1];
  return lastEntry && lastEntry.endTime === 0 ? { startedAt: lastEntry.startTime } : null;
};

// Initialize collaboration if not in browser-only mode
if (!PERSISTENCE_CONFIG.FORCE_BROWSER) {
  initializeCollaboration();
}

// Attach the observer unconditionally: it is a no-op until collaboration is
// enabled. Attaching at import (rather than only if already enabled) means a
// provider that connects after access loads still delivers live task updates.
yTasks.observe((event) => {
    if (!isCollaborationEnabled()) return;
    // Skip Y.js sync when viewing filtered tasks to prevent showing all tasks.
    // This preserves the existing filtered-view behavior.
    if (isFiltered) {
      return;
    }

    const changedKeys = event.keysChanged;
    if (tasks.length === 0 || changedKeys.size > Math.max(50, tasks.length * 0.5)) {
      const rawTasks = (Array.from(yTasks.values()) as Task[]).map(normalizeYjsTask);

      // Recompute children from parentId — the authoritative source of truth.
      // The `children` array stored in Yjs can become stale when tasks are
      // created or reparented via external paths (REST API, MCP, another client).
      tasks = recomputeChildrenFromParentId(rawTasks);
      eventBus.publish("tasksChanged");
      return;
    }

    let nextTasks = tasks;
    const byId = new Map(nextTasks.map(t => [t.id, t]));
    const dirtyParents = new Set<string>();
    let changed = false;

    for (const id of changedKeys) {
      const existing = byId.get(id);
      const raw = yTasks.get(id) as Task | undefined;

      if (!raw) {
        if (!existing) continue;
        byId.delete(id);
        nextTasks = nextTasks.filter(t => t.id !== id);
        if (existing.parentId) dirtyParents.add(existing.parentId);
        changed = true;
        continue;
      }

      const normalized: Task = {
        ...normalizeYjsTask(raw),
        children: existing?.children ?? [],
      };

      if (existing) {
        if (existing.parentId !== normalized.parentId) {
          if (existing.parentId) dirtyParents.add(existing.parentId);
          if (normalized.parentId) dirtyParents.add(normalized.parentId);
        }
        nextTasks = nextTasks.map(t => (t.id === id ? normalized : t));
        byId.set(id, normalized);
      } else {
        nextTasks = [...nextTasks, normalized];
        byId.set(id, normalized);
        if (normalized.parentId) dirtyParents.add(normalized.parentId);
        dirtyParents.add(id);
      }
      changed = true;
    }

    for (const parentId of dirtyParents) {
      const parent = byId.get(parentId);
      if (!parent) continue;
      const children = nextTasks.filter(t => t.parentId === parentId).map(t => t.id);
      const current = parent.children || [];
      if (current.length !== children.length || current.some((childId, i) => childId !== children[i])) {
        const updatedParent = { ...parent, children };
        nextTasks = nextTasks.map(t => (t.id === parentId ? updatedParent : t));
        byId.set(parentId, updatedParent);
        changed = true;
      }
    }

    if (changed) {
      tasks = nextTasks;
      eventBus.publish("tasksChanged");
    }
});



// Load tasks filtered by userId (for server-side filtering optimization)
const loadTasksByUser = async (userId?: string | null): Promise<Task[]> => {
  try {
    const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
    const adapter = await persistence;

    // Convert UNASSIGNED filter to undefined to get tasks without userId
    const filterUserId = userId === 'UNASSIGNED' ? undefined : (userId || undefined);

    const entities = await adapter.listTasks(filterUserId);
    const filteredTasks = convertEntitiesToTasks(entities);
    
    tasks = filteredTasks;
    isFiltered = true;
    
    eventBus.publish("tasksChanged");

    return filteredTasks;
  } catch (error) {
    console.error("Error loading tasks by user:", error);
    return [];
  }
};

export async function loadTasks() {
  try {
    const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
    const adapter = await persistence;
    const entities = await adapter.listTasks();

    // Use shared conversion helper
    const loadedTasks = convertEntitiesToTasks(entities);
    
    // CRITICAL: Do NOT overwrite if a filtered view has already loaded tasks
    // This prevents the module-level loadTasks() from clobbering loadTasksByUser()
    if (isFiltered) {
      return;
    }
    
    tasks = loadedTasks;
    isFiltered = false;

    // Only sync to Yjs if collaboration is enabled
    if (isCollaborationEnabled()) {
      // Prioritize Server State: Sync DB tasks to Yjs
      reconcileTasksToYjs();
    }

    // Auto-seeding of default tasks ("Plan vacation") was removed in favor of
    // the ExampleDataModal onboarding prompt. The DEFAULT_TASKS_INITIALIZED_KEY
    // flag is still set by the modal (and the clear-all handlers) so legacy
    // code paths keep behaving consistently.
    if (tasks.length === 0) {
      const alreadyInitialized = localStorage.getItem(DEFAULT_TASKS_INITIALIZED_KEY);
      if (!alreadyInitialized) {
        localStorage.setItem(DEFAULT_TASKS_INITIALIZED_KEY, 'true');
      }
    }
    
    // Publish event to notify subscribers (only after initial module load completes)
    eventBus.publish("tasksChanged");
  } catch (error) {
    console.error("Error loading tasks from persistence:", error);
    // Fallback to localStorage for backward compatibility
    const raw = localStorage.getItem("dyad_task_board_v1");
    if (raw) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const parsed: Task[] = JSON.parse(raw).map((t: any) => {
          const { done, ...rest } = t;
          return {
            ...rest,
            triageStatus: (t.triageStatus as TriageStatus) || "Backlog",
            urgent: t.urgent || false,
            impact: t.impact || false,
            majorIncident: t.majorIncident || false,
            difficulty: t.difficulty || 1,
            category: t.category || undefined,
            comment: t.comment || undefined,
            durationInMinutes: t.durationInMinutes || undefined,
            priority: t.priority || 0,
          };
        });
        tasks = parsed;
        tasks = parsed;
      } catch (e) {
        console.error("Error parsing legacy tasks:", e);
      }
    }
    // No fallback seeding: the ExampleDataModal handles first-run onboarding.
  }
}

// Reconcile the in-memory REST-loaded task store into the connected task rooms.
// Shared by the initial `loadTasks()` and the collaboration-ready seed so the
// delete-absent/set-present rule has one implementation and cannot drift.
function reconcileTasksToYjs(prune = true): void {
  if (!isCollaborationEnabled()) return;
  transactResource('tasks', () => {
    if (prune) {
      // Remove tasks from Yjs that are not in the Server DB.
      const dbTaskIds = new Set(tasks.map(t => t.id));
      for (const key of Array.from(yTasks.keys())) {
        if (!dbTaskIds.has(key)) {
          yTasks.delete(key);
        }
      }
    }
    // Update/Add tasks from the Server DB to Yjs.
    tasks.forEach(task => yTasks.set(task.id, task));
  });
}

// Reconcile the REST-loaded task store into the connected task rooms once
// collaboration becomes enabled. `loadTasks()` below usually resolves before
// the access model makes the active scope known, when seeding is skipped.
function seedLoadedTasksToYjs(): void {
  if (!isCollaborationEnabled() || isFiltered || tasks.length === 0) return;
  reconcileTasksToYjs();
}

// Load tasks on module initialization
loadTasks();
onCollaborationReady(seedLoadedTasksToYjs);




/**
 * Optional taxonomy fields written with the task on creation, so a quick add
 * is one persistence write instead of a create followed by patch updates.
 */
type CreateTaskOverrides = {
  category?: Category;
  color?: TaskColor;
};

/** One task in a batch create; each may carry its own assignee from `@trigram`. */
export type CreateTaskBatchInput = CreateTaskOverrides & {
  title: string;
  userId?: string;
};

/** A parent resolved once for a whole batch create. */
type BuildTaskParentContext = {
  parentTask: Task | null;
  childDepth: number;
};

/**
 * Builds a new task in memory. `siblingOffset` lets a batch reserve priorities
 * for the tasks created before it without mutating the parent between builds.
 * `parentContext` lets a batch resolve the parent once instead of searching
 * the whole task list (and rebuilding its id map) for every item.
 */
function buildTask(
  title: string,
  parentId: string | null,
  userId?: string,
  overrides?: CreateTaskOverrides,
  siblingOffset = 0,
  parentContext?: BuildTaskParentContext,
): Task {
  // Look up parent for metadata inheritance
  const parentTask = parentContext
    ? parentContext.parentTask
    : parentId ? tasks.find(t => t.id === parentId) : null;

  // Compute dot-notation priority so new children sort last among siblings.
  // Roots get integer priorities; children get parentPriority + (childCount+1) * 10^(-2*depth).
  const childCount = (parentTask?.children?.length ?? 0) + siblingOffset;
  const parentPriority = parentTask?.priority ?? 0;
  const childDepth = parentContext
    ? parentContext.childDepth
    : parentTask ? getDepth(parentTask, tasks) + 1 : 0;
  const newPriority = parentTask
    ? computeChildPriority(parentPriority, childCount, childDepth)
    : 0;

  // A subtask starts in the parent's active column so it appears next to the
  // parent (Ready/WIP/Blocked) instead of far away in Backlog. Inactive parents
  // (Done/Dropped/Archived) still produce Backlog children.
  const inheritableParentStatus = parentTask && (
    parentTask.triageStatus === "Backlog" ||
    parentTask.triageStatus === "Ready" ||
    parentTask.triageStatus === "WIP" ||
    parentTask.triageStatus === "Blocked"
  ) ? parentTask.triageStatus : "Backlog";

  return {
    id: crypto.randomUUID(),
    title: title.trim(),
    createdAt: Date.now(),
    parentId,
    children: [],
    triageStatus: inheritableParentStatus,
    // Inherit work-context metadata from parent, with caller override for userId
    urgent: parentTask?.urgent ?? false,
    impact: parentTask?.impact ?? false,
    majorIncident: parentTask?.majorIncident ?? false,
    sprintTarget: parentTask?.sprintTarget ?? false,
    difficulty: parentTask?.difficulty ?? 1,
    timer: [],
    category: overrides?.category ?? parentTask?.category ?? undefined,
    terminationDate: undefined,
    dueDate: undefined,
    dueTime: undefined,
    completedAt: undefined,
    comment: undefined,
    durationInMinutes: undefined,
    priority: newPriority,
    userId: userId ?? parentTask?.userId ?? undefined,
    roleId: parentTask?.roleId ?? undefined,
    scopeCircleId: parentTask?.scopeCircleId ?? getActiveScopeId(),
    plannedDate: parentTask?.plannedDate ?? null,
    plannedTime: null,
    plannedPosition: null,
    color: overrides?.color ?? parentTask?.color ?? 'none',
    recurrence: null,
    seriesId: null,
    occurrenceDate: null,
    deletedAt: undefined,
  };
}

/**
 * Links new children to a parent and moves a running parent timer to the
 * first child. Shared by the single- and batch-create paths so the hierarchy
 * and timer-transfer invariants cannot drift apart.
 */
function linkChildrenToParent(
  parent: Task,
  childIds: string[],
): { parent: Task; transferredTimer: Task['timer'] | null } {
  const transferredTimer = parent.timer && parent.timer.length > 0 ? parent.timer : null;
  const linkedParent: Task = {
    ...parent,
    children: Array.from(new Set([...(parent.children || []), ...childIds])),
    ...(transferredTimer ? { timer: [] } : {}),
  };

  return { parent: linkedParent, transferredTimer };
}

/**
 * Merges patches into the given tasks by id, bumping `updatedAt` once per
 * batch. Shared by the single- and batch-update paths so the per-task
 * bookkeeping stays identical.
 */
function applyTaskPatches(
  currentTasks: Task[],
  patches: Array<{ id: string; patch: Partial<Task> }>,
): Map<string, Task> {
  const byId = new Map<string, Task>();
  // Index the list once: a per-patch `find` makes a batch of P patches
  // O(P × tasks), which the diff import turns into a main-thread stall.
  const currentById = new Map(currentTasks.map((task) => [task.id, task]));
  const now = Date.now();

  for (const { id, patch } of patches) {
    const task = byId.get(id) ?? currentById.get(id);
    if (!task) continue;
    byId.set(id, { ...task, ...patch, updatedAt: now });
  }

  return byId;
}

async function createTask(title: string, parentId: string | null, userId?: string, overrides?: CreateTaskOverrides) {
  const t = buildTask(title, parentId, userId, overrides);

  try {
    const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
    const adapter = await persistence;

    // Create task entity using centralized conversion function
    const entity = taskToEntity(t);

    await adapter.createTask(entity);

    // Update local state. A server/Yjs broadcast can arrive before this line,
    // so merge by id instead of blindly appending.
    tasks = tasks.some((existing) => existing.id === t.id)
      ? tasks.map((existing) => (existing.id === t.id ? { ...existing, ...t } : existing))
      : [...tasks, t];

    syncTaskToYjs(t.id, t);

    let timerTransferred = false;

    if (parentId) {
      const parent = tasks.find(currentTask => currentTask.id === parentId);

      if (parent) {
        const linked = linkChildrenToParent(parent, [t.id]);
        if (linked.transferredTimer) {
          t.timer = linked.transferredTimer;
          timerTransferred = true;
        }

        tasks = tasks.map(currentTask =>
          currentTask.id === parentId ? linked.parent : currentTask
        );

        // Replace the child task in the array with a fresh object reference
        // so React.memo detects the prop change and re-renders the timer pill.
        if (timerTransferred) {
          tasks = tasks.map(currentTask =>
            currentTask.id === t.id ? { ...t } : currentTask
          );
          syncTaskToYjs(t.id, t);
        }

        syncTaskToYjs(linked.parent.id, linked.parent);
      }

      // Persist timer transfer to DB (both child and parent)
      if (timerTransferred) {
        try {
          const childEntity = taskToEntity(t);
          await adapter.updateTask(t.id, childEntity);
          const parentEntity = taskToEntity(tasks.find(tsk => tsk.id === parentId)!);
          await adapter.updateTask(parentId, parentEntity);
        } catch (error) {
          console.error('Error persisting timer transfer:', error);
        }
      }

      // Check parent task completion since a new subtask was added
      checkParentTaskCompletion(parentId);
    }


    // Optimistic update
    eventBus.publish("tasksChanged");
    // Notify timer pill components that a timer moved (parent → child)
    if (timerTransferred) {
      eventBus.publish("timerToggled", t.id);
    }

  } catch (error) {
    console.error('Error creating task:', error);
    // Fallback to old method
    tasks = [...tasks, t];
    let timerTransferred = false;
    if (parentId) {
      const parent = tasks.find(currentTask => currentTask.id === parentId);

      if (parent) {
        const linked = linkChildrenToParent(parent, [t.id]);
        if (linked.transferredTimer) {
          t.timer = linked.transferredTimer;
          timerTransferred = true;
        }

        tasks = tasks.map(currentTask =>
          currentTask.id === parentId ? linked.parent : currentTask
        );

        // Replace the child task in the array with a fresh object reference
        // so React.memo detects the prop change and re-renders the timer pill.
        if (timerTransferred) {
          tasks = tasks.map(currentTask =>
            currentTask.id === t.id ? { ...t } : currentTask
          );
          syncTaskToYjs(t.id, t);
        }

        syncTaskToYjs(linked.parent.id, linked.parent);
      }

      // Persist timer transfer to DB even in fallback path
      if (timerTransferred) {
        try {
          const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
          const fallbackAdapter = await persistence;
          const childEntity = taskToEntity(t);
          await fallbackAdapter.updateTask(t.id, childEntity);
          const parentEntity = taskToEntity(tasks.find(tsk => tsk.id === parentId)!);
          await fallbackAdapter.updateTask(parentId, parentEntity);
        } catch (persistError) {
          console.error('Error persisting timer transfer in fallback:', persistError);
        }
      }

      checkParentTaskCompletion(parentId);
    }
    eventBus.publish("tasksChanged");
    if (timerTransferred) {
      eventBus.publish("timerToggled", t.id);
    }
  }

  return t.id;
};

/**
 * Creates several tasks with one persistence write. The browser adapter
 * rewrites the whole task list per write, so a per-item loop is O(N × list)
 * and concurrent per-item writes lose data; `createTasks` is the batch path.
 * Parent linkage and timer transfer are applied once for the whole batch.
 */
async function createTasksBatch(
  inputs: CreateTaskBatchInput[],
  parentId: string | null,
  defaultUserId?: string,
): Promise<Array<{ id: string; title: string }>> {
  // Resolve the parent once for the whole batch: every item shares it, so a
  // per-item lookup and depth walk would be O(batch × task-list).
  const parentTask = parentId ? tasks.find(t => t.id === parentId) : null;
  const parentContext: BuildTaskParentContext = {
    parentTask,
    childDepth: parentTask ? getDepth(parentTask, tasks) + 1 : 0,
  };

  const created = inputs.map((input, index) =>
    buildTask(
      input.title,
      parentId,
      input.userId ?? defaultUserId,
      { category: input.category, color: input.color },
      index,
      parentContext,
    ),
  );

  if (created.length === 0) return [];

  let updatedParent: Task | null = null;
  let timerTransferred = false;

  if (parentTask) {
    const linked = linkChildrenToParent(parentTask, created.map(task => task.id));
    updatedParent = linked.parent;

    // The first new child inherits the parent's running timer, as the single
    // create path does; the rest of the batch is persisted together with it.
    if (linked.transferredTimer) {
      created[0] = { ...created[0], timer: linked.transferredTimer };
      timerTransferred = true;
    }
  }

  try {
    const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
    const adapter = await persistence;

    await adapter.createTasks(created.map(taskToEntity));

    if (updatedParent) {
      await adapter.bulkUpdateTasks([
        taskToEntity(updatedParent),
        ...(timerTransferred ? [taskToEntity(created[0])] : []),
      ]);
    }
  } catch (error) {
    console.error('Error creating tasks batch:', error);
  }

  // Merge by id so a Yjs/server broadcast that already delivered one of the
  // new tasks does not create a duplicate row.
  const known = new Set(tasks.map(task => task.id));
  tasks = [...tasks, ...created.filter(task => !known.has(task.id))];
  if (updatedParent) {
    tasks = tasks.map(task => (task.id === updatedParent!.id ? updatedParent! : task));
  }

  transactResource('tasks', () => {
    for (const task of created) {
      syncTaskToYjs(task.id, task);
    }
    if (updatedParent) syncTaskToYjs(updatedParent.id, updatedParent);
  });

  if (parentId) {
    checkParentTaskCompletion(parentId);
  }

  eventBus.publish('tasksChanged');
  if (timerTransferred) {
    eventBus.publish('timerToggled', created[0].id);
  }

  return created.map(task => ({ id: task.id, title: task.title }));
};

const reparent = async (taskId: string, newParentId: string | null) => {
  if (taskId === newParentId) return;
  const map = byId(tasks);
  const task = map[taskId];
  if (!task) return;

  let cursor: string | null | undefined = newParentId;
  while (cursor) {
    if (cursor === taskId) return;
    cursor = map[cursor]?.parentId;
  }

  const oldParentId = task.parentId ?? null;

  // Recompute priority for the reparented task within its new sibling group.
  // New children always sort last among their new siblings.
  let newPriority: number | undefined;
  if (newParentId) {
    const newParent = map[newParentId];
    if (newParent) {
      const newSiblingCount = (newParent.children || []).length;
      const newDepth = getDepth(newParent, tasks) + 1;
      newPriority = computeChildPriority(newParent.priority ?? 0, newSiblingCount, newDepth);
    }
  } else {
    // Moved to root level — keep existing root priority or 0.
    // Root reordering is handled by the storyboard drag-drop renumbering.
    newPriority = task.priority ?? 0;
  }

  // Update local tasks state
  tasks = tasks.map(t => {
    if (t.id === taskId) {
      const updated = { ...t, parentId: newParentId, priority: newPriority, updatedAt: Date.now() };
      syncTaskToYjs(taskId, updated);
      return updated;
    } else if (t.id === oldParentId) {
      const updated = { ...t, children: (t.children || []).filter(id => id !== taskId) };
      syncTaskToYjs(oldParentId, updated);
      return updated;
    } else if (t.id === newParentId) {
      const updated = { ...t, children: Array.from(new Set([...(t.children || []), taskId])) };
      syncTaskToYjs(newParentId, updated);
      return updated;
    }
    return t;
  });

  // Persist to backend
  try {
    const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
    const adapter = await persistence;

    // Update the reparented task
    const updatedTask = tasks.find(t => t.id === taskId);
    if (updatedTask) {
      const entity = { ...taskToEntity(updatedTask), parentId: newParentId };
      await adapter.updateTask(taskId, entity);
    }

    // Update old parent if exists
    if (oldParentId) {
      const oldParent = tasks.find(t => t.id === oldParentId);
      if (oldParent) {
        const entity = taskToEntity(oldParent);
        await adapter.updateTask(oldParentId, entity);
      }
    }

    // Update new parent if exists
    if (newParentId) {
      const newParent = tasks.find(t => t.id === newParentId);
      if (newParent) {
        const entity = taskToEntity(newParent);
        await adapter.updateTask(newParentId, entity);
      }
    }
  } catch (error) {
    console.error("Error reparenting task:", error);
    // Continue with local state update
  }


  eventBus.publish("tasksChanged");


  // Check parent task completion for both old and new parent since task relationships changed
  if (oldParentId) {
    checkParentTaskCompletion(oldParentId);
  }
  if (newParentId) {
    checkParentTaskCompletion(newParentId);
  }
};

// Flag to prevent cascading when updating due to child completion
let isUpdatingDueToChildCompletion = false;

// Helper function to find the minimum priority among backlog tasks
function getMinBacklogPriority(): number {
  const backlogTasks = tasks.filter(t => t.triageStatus === "Backlog");
  if (backlogTasks.length === 0) return 0;

  const priorities = backlogTasks
    .map(t => t.priority || 0)
    .filter(p => p !== undefined && p !== null);

  // Subtract 1 to place the blocked task in front of all backlog tasks
  return priorities.length > 0 ? Math.min(...priorities) - 1 : -1;
};

export type UpdateStatusResult = { success: boolean; reason?: string };

export type ToggleTimerResult =
  | { success: true; needsConfirm?: false }
  | { success: false; needsConfirm: true; reason: string }
  | { success: false; needsConfirm: false; reason: string };

async function updateStatus(taskId: string, status: TriageStatus): Promise<UpdateStatusResult> {
  const taskMap = byId(tasks);
  const task = taskMap[taskId];
  if (!task) return { success: false, reason: 'Task not found' };

  if (status === 'WIP' && task.triageStatus !== 'WIP') {
    try {
      const { getWipLimit } = await import('@/lib/wip-limit');
      const limit = getWipLimit();
      if (limit > 0) {
        const wipCount = tasks.filter(t =>
          t.triageStatus === 'WIP' &&
          t.id !== taskId &&
          (t.userId ?? undefined) === (task.userId ?? undefined)
        ).length;
        if (wipCount >= limit) {
          return { success: false, reason: `WIP limit reached (${limit} per user). Finish or move a task out of WIP first.` };
        }
      }
    } catch {
      // If wip-limit module not available, skip the check
    }
  }

  const tasksToUpdate = new Set<string>([taskId]);

  // Cascade terminal statuses to active children so a parent moved to
  // Done/Dropped/Archived stays in that column instead of being reverted by
  // checkParentTaskCompletion because its children are still active.
  if ((status === 'Done' || status === 'Dropped' || status === 'Archived') && !isUpdatingDueToChildCompletion) {
    const getAllChildren = (id: string) => {
      const currentTask = taskMap[id];
      if (currentTask?.children) {
        currentTask.children.forEach(childId => {
          // Only add child to update if it's not already in an inactive state
          // This preserves "Dropped"/"Archived" status of children when parent is marked as "Done"
          const childTask = taskMap[childId];
          if (childTask && !isTriageInactive(childTask.triageStatus)) {
            tasksToUpdate.add(childId);
            getAllChildren(childId);
          }
        });
      }
    };
    getAllChildren(taskId);
  }

  // Update local tasks state
  tasks = tasks.map(t => {
    if (tasksToUpdate.has(t.id)) {
      const now = Date.now();
      const dueDate = t.dueDate ?? (t.triageStatus !== 'Done' ? t.terminationDate : undefined);
      // Stopping a series by marking its template terminal clears the rule so
      // the stopped row cannot be mistaken for a legacy Done+recurrence row
      // and reopened by the server reconciliation sweep.
      const stopSeries = isSeriesStopTransition(t, status);
      const updatedTask = {
        ...t,
        triageStatus: status,
        ...(stopSeries ? { recurrence: null } : {}),
        completedAt: status === 'Done' ? now : undefined,
        dueDate,
        terminationDate: status === 'Done' ? now : dueDate,
        updatedAt: now
      };

      // Track when task entered Blocked status; clear when leaving
      if (status === "Blocked") {
        updatedTask.blockedSince = t.blockedSince ?? Date.now();
        const minBacklogPriority = getMinBacklogPriority();
        updatedTask.priority = minBacklogPriority;
      } else {
        updatedTask.blockedSince = undefined;
      }

      syncTaskToYjs(updatedTask.id, updatedTask);

      return updatedTask;
    }
    return t;
  });

  // Persist to backend
  try {
    const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
    const adapter = await persistence;

    // Update all affected tasks in the backend
    for (const id of tasksToUpdate) {
      const updatedTask = tasks.find(t => t.id === id);
      if (updatedTask) {
        const entity = taskToEntity(updatedTask);
        await adapter.updateTask(id, entity);
      }
    }
  } catch (error) {
    console.error("Error updating task status:", error);
    // Continue with local state update and event
  }


  eventBus.publish("tasksChanged");


  // Check parent task completion if this task has a parent
  // Only do this if we're updating a single task (not cascading from parent to children)
  if (task.parentId && tasksToUpdate.size === 1) {
    checkParentTaskCompletion(task.parentId);
  }

  // If this task has children, check if all children are done/dropped to potentially update this task status
  if (task.children && task.children.length > 0) {
    isUpdatingDueToChildCompletion = true;
    checkParentTaskCompletion(taskId);
    isUpdatingDueToChildCompletion = false;
  }

  return { success: true };
};

const toggleDone = (taskId: string) => {
  const task = tasks.find(t => t.id === taskId);
  if (task) {
    // Toggle between inactive (Done/Dropped/Archived) and active (Ready)
    let newStatus: TriageStatus;
    if (isTriageInactive(task.triageStatus)) {
      // If the task is currently Done, Dropped or Archived, revert to Ready
      newStatus = "Ready";
    } else {
      // If the task is in any other state, set it to Done
      newStatus = "Done";
    }
    updateStatus(taskId, newStatus);
  }
};

// Statuses that mean a task can no longer be activated/worked on
const INACTIVE_STATUSES: TriageStatus[] = ["Done", "Dropped", "Archived"];

const isTriageInactive = (status: TriageStatus | undefined): boolean =>
  !!status && INACTIVE_STATUSES.includes(status);

/**
 * Soft-delete a materialized series occurrence together with its descendants.
 * A tombstone is required so the recurrence engine suppresses the occurrence
 * date; hard-deleting the row would make the series regenerate the same card.
 */
async function softDeleteOccurrenceTree(occurrenceTaskId: string): Promise<void> {
  const now = Date.now();
  const descendants: Task[] = [];
  const queue = [occurrenceTaskId];
  while (queue.length > 0) {
    const parentId = queue.pop() as string;
    for (const task of tasks) {
      if (task.parentId === parentId) {
        descendants.push(task);
        queue.push(task.id);
      }
    }
  }

  const ids = new Set([occurrenceTaskId, ...descendants.map((task) => task.id)]);
  const updated = tasks
    .filter((task) => ids.has(task.id))
    .map((task) => ({
      ...task,
      deletedAt: task.deletedAt ?? now,
      updatedAt: now,
    }));

  const updatedById = new Map(updated.map((task) => [task.id, task]));
  tasks = tasks.map((task) => updatedById.get(task.id) ?? task);

  const reminderStore = useReminderStore.getState();
  for (const task of updated) {
    reminderStore.deleteRemindersByTaskId(task.id);
  }
  transactResource('tasks', () => {
    for (const task of updated) {
      syncTaskToYjs(task.id, task);
    }
  });

  try {
    const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
    const adapter = await persistence;
    await adapter.bulkUpdateTasks(updated.map((task) => taskToEntity(task)));
  } catch (error) {
    console.error('Error deleting recurring occurrence:', error);
  }

  eventBus.publish('tasksChanged');
}

// Function to check if all subtasks of a parent are done/dropped/archived and update parent status accordingly
function checkParentTaskCompletion(parentId: string) {
  const parentTask = tasks.find(t => t.id === parentId);
  if (!parentTask || !parentTask.children || parentTask.children.length === 0) {
    return; // No children to check
  }

  // Check if all children are in an inactive state (Done, Dropped or Archived)
  const allChildrenInactive = parentTask.children.every(childId => {
    const childTask = tasks.find(t => t.id === childId);
    return childTask && isTriageInactive(childTask.triageStatus);
  });

  if (allChildrenInactive) {
    // Determine the appropriate status for the parent based on children's status
    // All "Dropped" → "Dropped", all "Archived" → "Archived", otherwise "Done"
    const allChildrenDropped = parentTask.children.every(childId => {
      const childTask = tasks.find(t => t.id === childId);
      return childTask && childTask.triageStatus === "Dropped";
    });
    const allChildrenArchived = parentTask.children.every(childId => {
      const childTask = tasks.find(t => t.id === childId);
      return childTask && childTask.triageStatus === "Archived";
    });

    // A parent explicitly sitting in Dropped/Archived keeps that status when
    // its children are all inactive; otherwise derive from the children.
    const desiredStatus: TriageStatus =
      parentTask.triageStatus === "Dropped"
        ? "Dropped"
        : parentTask.triageStatus === "Archived"
          ? "Archived"
          : allChildrenDropped
            ? "Dropped"
            : allChildrenArchived
              ? "Archived"
              : "Done";

    // If all children are inactive and parent is not already in the desired status, update it
    if (parentTask.triageStatus !== desiredStatus) {
      // Use the internal update function to avoid cascading
      isUpdatingDueToChildCompletion = true;
      updateStatus(parentId, desiredStatus);
      isUpdatingDueToChildCompletion = false;
    }
  }
  // If not all children are inactive and parent is inactive, revert parent to Ready
  else if (isTriageInactive(parentTask.triageStatus)) {
    // Use the internal update function to avoid cascading
    isUpdatingDueToChildCompletion = true;
    updateStatus(parentId, "Ready");
    isUpdatingDueToChildCompletion = false;
  }
};

const toggleUrgent = async (taskId: string) => {
  const task = tasks.find(t => t.id === taskId);
  if (!task) return;

  const newValue = !task.urgent;
  updateTaskInTasks(taskId, (t) => ({ ...t, urgent: newValue }));

  // Persist to backend
  try {
    const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
    const adapter = await persistence;
    const entity = { ...taskToEntity(task), urgent: newValue };
    await adapter.updateTask(taskId, entity);
  } catch (error) {
    console.error("Error toggling urgent:", error);
  }


  eventBus.publish("tasksChanged");

};

const toggleImpact = async (taskId: string) => {
  const task = tasks.find(t => t.id === taskId);
  if (!task) return;

  const newValue = !task.impact;
  updateTaskInTasks(taskId, (t) => ({ ...t, impact: newValue }));

  // Persist to backend
  try {
    const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
    const adapter = await persistence;
    const entity = { ...taskToEntity(task), impact: newValue };
    await adapter.updateTask(taskId, entity);
  } catch (error) {
    console.error("Error toggling impact:", error);
  }


  eventBus.publish("tasksChanged");

};

const toggleMajorIncident = async (taskId: string) => {
  const task = tasks.find(t => t.id === taskId);
  if (!task) return;

  const newValue = !task.majorIncident;
  updateTaskInTasks(taskId, (t) => ({ ...t, majorIncident: newValue }));

  // Persist to backend
  try {
    const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
    const adapter = await persistence;
    const entity = { ...taskToEntity(task), majorIncident: newValue };
    await adapter.updateTask(taskId, entity);
  } catch (error) {
    console.error("Error toggling major incident:", error);
  }


  eventBus.publish("tasksChanged");

};

const toggleSprintTarget = async (taskId: string) => {
  const task = tasks.find(t => t.id === taskId);
  if (!task) return;

  const newValue = !task.sprintTarget;
  updateTaskInTasks(taskId, (t) => ({ ...t, sprintTarget: newValue }));

  // Persist to backend
  try {
    const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
    const adapter = await persistence;
    const entity = { ...taskToEntity(task), sprintTarget: newValue };
    await adapter.updateTask(taskId, entity);
  } catch (error) {
    console.error("Error toggling sprint target:", error);
  }


  eventBus.publish("tasksChanged");

};

const updateDifficulty = async (taskId: string, difficulty: 0.5 | 1 | 2 | 3 | 5 | 8) => {
  const task = tasks.find(t => t.id === taskId);
  if (!task) return;

  updateTaskInTasks(taskId, (t) => ({ ...t, difficulty: difficulty }));

  // Persist to backend
  try {
    const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
    const adapter = await persistence;
    const entity = { ...taskToEntity(task), difficulty };
    await adapter.updateTask(taskId, entity);
  } catch (error) {
    console.error("Error updating difficulty:", error);
  }


  eventBus.publish("tasksChanged");

};

const updateCategory = async (taskId: string, category: Category | undefined) => {
  const task = tasks.find(t => t.id === taskId);
  if (!task) return;

  updateTaskInTasks(taskId, (t) => ({ ...t, category: category }));

  // Persist to backend
  try {
    const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
    const adapter = await persistence;
    const entity = { ...taskToEntity(task), category: category || 'General' };
    await adapter.updateTask(taskId, entity);
  } catch (error) {
    console.error("Error updating category:", error);
  }


  eventBus.publish("tasksChanged");

};

async function updateUser(taskId: string, userId: string | undefined) {
  const task = tasks.find(t => t.id === taskId);
  if (!task) {
    console.error('Task not found:', taskId);
    return;
  }

  const normalizedUserId = userId === '' ? undefined : userId;

  // Update local state and sync to Yjs atomically
  const updatedTask = { ...task, userId: normalizedUserId, updatedAt: Date.now() };

  tasks = tasks.map(t => t.id === taskId ? updatedTask : t);

  // Sync to Yjs using atomic transaction for better consistency
  if (isCollaborationEnabled()) {
    transactResource('tasks', () => {
      yTasks.set(taskId, updatedTask);
    });
  }

  // Persist to backend
  try {
    const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
    const adapter = await persistence;

    const entity = { ...taskToEntity(task), userId: normalizedUserId || null };

    await adapter.updateTask(taskId, entity);
  } catch (error) {
    console.error('Error updating user in backend:', error);
    // Revert local state on error
    tasks = tasks.map(t => t.id === taskId ? task : t);

    // Revert Yjs on error
    if (isCollaborationEnabled()) {
      transactResource('tasks', () => {
        yTasks.set(taskId, task);
      });
    }

    throw error;
  }

  eventBus.publish("tasksChanged");
};
const updateTerminationDate = async (
  taskId: string,
  terminationDate: number | undefined,
  // Explicit wall-clock time for the new deadline. `null` means all-day;
  // omitted derives the time from the timestamp (legacy callers). Without this,
  // an explicit 00:00 deadline is indistinguishable from all-day and collapses.
  dueTime?: string | null,
) => {
  const task = tasks.find(t => t.id === taskId);
  if (!task) return;

  const normalizedDue = terminationDate !== undefined
    ? normalizeDueTimestamp(terminationDate, dueTime)
    : undefined;
  updateTaskInTasks(taskId, (t) => ({
    ...t,
    dueDate: normalizedDue?.dueDate,
    dueTime: normalizedDue?.dueTime,
    terminationDate: t.triageStatus === 'Done' ? t.terminationDate : normalizedDue?.dueDate,
  }));

  // Persist to backend
  try {
    const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
    const adapter = await persistence;
    const updatedTask = tasks.find(t => t.id === taskId) ?? task;
    await adapter.updateTask(taskId, taskToEntity(updatedTask));
  } catch (error) {
    console.error("Error updating termination date:", error);
  }


  eventBus.publish("tasksChanged");

};

export function getAllTasksSnapshot(): Task[] {
  return tasks;
}

// The filtered views are derived from the shared store and are needed by every
// hook consumer (several per rendered card). Cache them per store snapshot so a
// mutation pays for the full-store pass once instead of once per consumer.
let visibleTasksCache: { source: Task[]; revision: number; workflow: Task[]; all: Task[] } | null = null;

function getVisibleTasks(includeRecurring: boolean): Task[] {
  const revision = getScopeRevision();
  if (!visibleTasksCache || visibleTasksCache.source !== tasks || visibleTasksCache.revision !== revision) {
    const scoped = tasks.filter((task) => isScopeInActiveSubtree(task.scopeCircleId));
    visibleTasksCache = {
      source: tasks,
      revision,
      workflow: filterWorkflowTasks(scoped),
      all: uniqueTasksById(scoped),
    };
  }

  return includeRecurring ? visibleTasksCache.all : visibleTasksCache.workflow;
}

export function areTasksFiltered(): boolean {
  return isFiltered;
}

export function useHasTasks(): boolean {
  const [hasTasks, setHasTasks] = React.useState(() => {
    return isCollaborationEnabled() ? yTasks.size > 0 : getAllTasksSnapshot().length > 0;
  });

  React.useEffect(() => {
    const update = () => {
      const next = isCollaborationEnabled() ? yTasks.size > 0 : getAllTasksSnapshot().length > 0;
      setHasTasks(prev => (prev === next ? prev : next));
    };
    update();
    eventBus.subscribe("tasksChanged", update);
    return () => {
      eventBus.unsubscribe("tasksChanged", update);
    };
  }, []);

  return hasTasks;
}

export function useTasks(options?: { subscribe?: boolean; includeRecurring?: boolean }) {
  const shouldSubscribe = options?.subscribe ?? true;
  const includeRecurring = options?.includeRecurring ?? false;
  // `tasks` is the shared store array and is replaced on every mutation, so the
  // memo invalidates exactly when task state changes. The expensive filtering is
  // cached per store snapshot in `getVisibleTasks` because this hook runs once
  // per rendered card. `scopeRevision` is a dependency too: the active subtree
  // can change (scope navigation, circle edit) without a task mutation, and the
  // `tasksChanged` re-render alone would otherwise return the memoized list
  // filtered against the previous subtree.
  const scopeRevision = getScopeRevision();
  const visibleTasks = React.useMemo(
    () => getVisibleTasks(includeRecurring),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `tasks` is a module-level store whose array is replaced on every mutation; the reference change is exactly what should invalidate this memo.
    [includeRecurring, tasks, scopeRevision],
  );
  const [_, setForceRender] = React.useState({});

  React.useEffect(() => {
    if (!shouldSubscribe) return;
    const onTasksChanged = () => {
      setForceRender({});
    };
    eventBus.subscribe("tasksChanged", onTasksChanged);
    return () => {
      eventBus.unsubscribe("tasksChanged", onTasksChanged);
    };
  }, [shouldSubscribe]);

  const updateTitle = React.useCallback(async (id: string, title: string) => {
    let parentIdToReturn: string | null = null;
    const task = tasks.find(t => t.id === id);
    if (!task) return parentIdToReturn;

    // Update local state
    tasks = tasks.map((currentTask) => {
      if (currentTask.id === id) {
        parentIdToReturn = currentTask.parentId || null; // Capture parentId before update
        const updated = { ...currentTask, title, updatedAt: Date.now() };
        syncTaskToYjs(id, updated);
        return updated;
      }
      return currentTask;
    });

    // If the task has a parent, ensure the parent's children array is up-to-date
    if (parentIdToReturn) {
      tasks = tasks.map((currentTask) => {
        if (currentTask.id === parentIdToReturn) {
          // Ensure the child is in the parent's children array
          if (!currentTask.children?.includes(id)) {
            const updatedParent = {
              ...currentTask,
              children: [...(currentTask.children || []), id],
            };
            syncTaskToYjs(currentTask.id, updatedParent);
            return updatedParent;
          }
        }
        return currentTask;
      });
    }

    // Persist to backend
    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;
      const updatedTask = tasks.find(t => t.id === id);
      if (updatedTask) {
        const entity = { ...taskToEntity(updatedTask), title };
        await adapter.updateTask(id, entity);
      }
    } catch (error) {
      console.error("Error updating task title:", error);
    }


    eventBus.publish("tasksChanged");
    return parentIdToReturn; // Return the parentId
  }, []);

  const updateTaskTimer = React.useCallback(async (taskId: string, startTime: number, endTime: number) => {
    const task = tasks.find(t => t.id === taskId);
    if (!task) return;

    // Update local state
    updateTaskInTasks(taskId, (t) => ({
      ...t,
      timer: [...(t.timer || []), { startTime, endTime }]
    }));

    // Persist to backend
    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;
      const updatedTask = tasks.find(t => t.id === taskId);
      if (updatedTask) {
        const entity = taskToEntity(updatedTask);
        await adapter.updateTask(taskId, entity);
      }
    } catch (error) {
      console.error("Error updating task timer:", error);
    }


    eventBus.publish("tasksChanged");
  }, []);

  const deleteTask = React.useCallback(async (taskId: string) => {
    const map = byId(tasks);
    const taskToDelete = map[taskId];
    if (!taskToDelete) return;

    // Deleting a materialized series occurrence must leave a tombstone, even
    // from views that use the generic delete action; otherwise the recurrence
    // engine regenerates the same card on its next expansion.
    if (taskToDelete.seriesId && taskToDelete.occurrenceDate) {
      await softDeleteOccurrenceTree(taskId);
      return;
    }

    const childrenIds = new Set<string>();
    const getChildren = (id: string) => {
      childrenIds.add(id);
      const t = map[id];
      if (t?.children) {
        t.children.forEach(getChildren);
      }
    };
    getChildren(taskId);

    // Store the parent ID before deleting the task
    const parentId = taskToDelete.parentId;

    // Update local state
    tasks = tasks.filter((t) => !childrenIds.has(t.id));

    // Clean up reminders for all deleted tasks (including children)
    const reminderStore = useReminderStore.getState();
    for (const id of childrenIds) {
      reminderStore.deleteRemindersByTaskId(id);
    }

    if (taskToDelete.parentId) {
      tasks = tasks.map(t => {
        if (t.id === taskToDelete.parentId) {
          const updatedParent = { ...t, children: (t.children || []).filter(id => id !== taskId) };
          syncTaskToYjs(updatedParent.id, updatedParent);
          return updatedParent;
        }
        return t;
      });
    }

    // Sync deletions to Yjs for cross-client propagation
    if (isCollaborationEnabled()) {
      transactResource('tasks', () => {
        for (const id of childrenIds) {
          yTasks.delete(id);
        }
      });
    }

    // Persist to backend
    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;

      // Delete all tasks in the hierarchy
      for (const id of childrenIds) {
        await adapter.deleteTask(id);
      }
    } catch (error) {
      console.error("Error deleting task:", error);
      // Continue with local state update
    }

    eventBus.publish("tasksChanged");

    // Check parent task completion if the deleted task had a parent
    if (parentId) {
      checkParentTaskCompletion(parentId);
    }
  }, []);

  const duplicateTaskStructure = React.useCallback(async (taskId: string): Promise<string | null> => {
    const map = byId(tasks);
    const originalTask = map[taskId];
    if (!originalTask) return null;

    // Create a mapping of old IDs to new IDs
    const idMap = new Map<string, string>();

    // Pre-calculate minimum priority once (O(n)) instead of recalculating for each duplicate (was O(n) per duplicate)
    const minExistingPriority = Math.min(...tasks.map(t => t.priority || 0));
    const newBasePriority = minExistingPriority - 1;

    // Recursive function to duplicate a task and its children
    const duplicateTask = (task: Task, newParentId: string | null): Task => {
      // Generate new ID for this task
      const newId = crypto.randomUUID ? crypto.randomUUID() : `task - ${Date.now()} -${Math.random()} `;
      idMap.set(task.id, newId);

      // Create the duplicated task
      const duplicatedTask: Task = {
        ...task,
        id: newId,
        parentId: newParentId,
        children: [],
        title: `${task.title} (Copy)`,
        createdAt: Date.now(),
        priority: newBasePriority, // Use pre-calculated value (O(1) lookup)
        // Do not copy the planner position: two cards sharing a fractional key
        // make "drop before" ambiguous. An unpositioned copy sorts after the
        // positioned cards until the planner assigns a fresh key on duplicate.
        plannedPosition: null,
        // A duplicated occurrence is a standalone card. Keeping the source
        // series link would make later deletes target the original occurrence.
        seriesId: null,
        occurrenceDate: null,
        // A duplicated series must not keep the rule: both templates would
        // expand over the same dates and render every occurrence twice.
        recurrence: null,
      };

      // Duplicate children if they exist
      if (task.children && task.children.length > 0) {
        const duplicatedChildren: string[] = [];
        task.children.forEach(childId => {
          const childTask = map[childId];
          if (childTask) {
            const duplicatedChild = duplicateTask(childTask, newId);
            duplicatedChildren.push(duplicatedChild.id);
            tasks = [...tasks, duplicatedChild];
          }
        });
        duplicatedTask.children = duplicatedChildren;
      }

      return duplicatedTask;
    };

    // Start duplication process
    const duplicatedTask = duplicateTask(originalTask, originalTask.parentId);
    tasks = [...tasks, duplicatedTask];

    // Update parent's children array if the duplicated task has a parent
    if (originalTask.parentId) {
      tasks = tasks.map(t => {
        if (t.id === originalTask.parentId) {
          return {
            ...t,
            children: [...(t.children || []), duplicatedTask.id]
          };
        }
        return t;
      });
    }

    // Persist all duplicated tasks to backend
    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;

      // Get all tasks that were created (original + all children)
      const allNewTasks = tasks.filter(t => idMap.has(t.id) || t.id === duplicatedTask.id);

      // Convert to entities and create them
      for (const task of allNewTasks) {
        const entity = taskToEntity(task);
        await adapter.createTask(entity);
      }
    } catch (error) {
      console.error("Error duplicating task structure:", error);
      // Continue with local state update
    }


    eventBus.publish("tasksChanged");

    // Check parent task completion since new tasks were added
    if (originalTask.parentId) {
      checkParentTaskCompletion(originalTask.parentId);
    }

    return duplicatedTask.id;
  }, []);

  const clearAllTasks = React.useCallback(async () => {
    tasks = [];

    // Clear Yjs state
    transactResource('tasks', () => {
      yTasks.clear();
    });

    // Persist to backend
    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;
      await adapter.clearAllTasks();
    } catch (error) {
      console.error("Error clearing all tasks:", error);
      // Continue with local state update
    }


    eventBus.publish("tasksChanged");
  }, []);

  const clearAllUsers = React.useCallback(async () => {
    // Clear Yjs state
    if (isCollaborationEnabled()) {
      transactResource('userSettings', () => {
        yUserSettings.clear();
      });
    }

    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;
      if (adapter.clearAllUsers) {
        await adapter.clearAllUsers();
      }
    } catch (error) {
      console.error("Error clearing all users:", error);
    }
  }, []);

  const importTasks = React.useCallback(async (importedTasks: Task[]) => {
    tasks = importedTasks;
    // allTasks alias maintained via return for backward compat

    // Persist to backend
    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;

      // Convert Task[] to TaskEntity[]
      const entities = tasksToEntities(importedTasks);

      await adapter.importTasks(entities);

      // Sync to Yjs for cross-client synchronization
      if (isCollaborationEnabled()) {
        transactResource('tasks', () => {
          yTasks.clear();
          importedTasks.forEach(task => {
            yTasks.set(task.id, task);
          });
        });
      }
    } catch (error) {
      console.error("Error importing tasks:", error);
      // Continue with local state update
    }


    eventBus.publish("tasksChanged");
  }, []);

  const calculateTotalTime = (taskId: string, taskArray: Task[]) => {
    const taskMap = byId(taskArray);
    const task = taskMap[taskId];

    if (!task) return 0;

    let totalTime = (task.timer || []).reduce((acc, entry) => {
      if (entry.endTime) {
        return acc + (entry.endTime - entry.startTime);
      }
      return acc;
    }, 0);

    if (task.children && task.children.length > 0) {
      totalTime = task.children.reduce((acc, childId) => acc + calculateTotalTime(childId, taskArray), 0);
    }

    return totalTime;
  };

  const calculateTotalDifficulty = (taskId: string, taskArray: Task[]) => {
    const taskMap = byId(taskArray);
    const task = taskMap[taskId];

    if (!task) return 0;

    if (task.children && task.children.length > 0) {
      return task.children.reduce((acc, childId) => acc + calculateTotalDifficulty(childId, taskArray), 0);
    }

    return task.difficulty || 0;
  };

  const toggleTimer = React.useCallback(async (taskId: string, currentUserId?: string, options?: { force?: boolean }): Promise<ToggleTimerResult> => {
    const task = tasks.find(t => t.id === taskId);
    if (!task) return { success: false, needsConfirm: false, reason: 'Task not found' };

    const isStarting = !task.timer?.some(e => e.endTime === 0);
    // Bookkeeping ownership (WIP limits, stop-other-timers) is narrower than
    // permission: an unassigned task is open to everyone but is not any named
    // user's own work. See task-timer-ownership.
    const isTaskBelongingToCurrentUser = isTaskTimerOwnedByUser(task, currentUserId);

    // The open timer entry is shared workspace state, but a task assigned to
    // another user must only be started/stopped by its owner. Without this a
    // bystander sees the running entry and can stop someone else's work.
    if (!canUserToggleTaskTimer(task, currentUserId)) {
      const reason = 'This task is assigned to another user. Only its owner can start or stop its timer.';
      toast.error(reason);
      return { success: false, needsConfirm: false, reason };
    }

    // WIP limit check when starting a timer on a non-WIP task
    if (isStarting && task.triageStatus !== 'WIP') {
      try {
        const { getWipLimit } = await import('@/lib/wip-limit');
        const limit = getWipLimit();
        if (limit > 0 && isTaskBelongingToCurrentUser) {
          const wipCount = tasks.filter(t =>
            t.triageStatus === 'WIP' &&
            t.id !== taskId &&
            (t.userId ?? undefined) === (task.userId ?? undefined)
          ).length;
          if (wipCount >= limit) {
            const reason = `WIP limit reached (${limit} per user). Finish or move a task out of WIP first.`;
            toast.error(reason);
            return { success: false, needsConfirm: false, reason };
          }
        }
      } catch {
        // If wip-limit module not available, skip the check
      }
    }

    // Task-switching friction: when starting a timer and another task is already WIP
    // with a running timer for the same user, require confirmation.
    if (isStarting && isTaskBelongingToCurrentUser && !options?.force) {
      const otherRunningWip = tasks.find(t =>
        t.id !== taskId &&
        t.triageStatus === 'WIP' &&
        t.timer?.some(e => e.endTime === 0) &&
        isTaskTimerOwnedByUser(t, currentUserId)
      );
      if (otherRunningWip) {
        const confirmed = await confirmDialog({
          title: 'Switch to a new task?',
          description: `You're currently working on "${otherRunningWip.title}". Switching will stop its timer and start the new one.`,
          confirmLabel: 'Switch task',
          cancelLabel: 'Keep current task',
        });
        if (!confirmed) {
          return { success: false, needsConfirm: false, reason: 'Task switch cancelled' };
        }
      }
    }

    // Collect tasks that need to be persisted (other running timers that need to be stopped)
    const tasksToPersist: Task[] = [];

    // CRITICAL: Only stop other running timers if the current user is starting/stopping their OWN task.
    // - If I'm starting a timer on MY task → stop MY other running timer
    // - If I'm starting a timer on someone else's task → do NOT stop MY running timer
    // - If I'm stopping someone else's task → do NOT stop MY running timer
    // 
    // The task belongs to the current user if:
    // - task.userId matches currentUserId, OR
    // - task has no userId AND currentUserId is 'UNASSIGNED' (special case for unassigned tasks filter)

    // First, stop any other running timers ONLY for the current user
    // This prevents stopping timers for other users' tasks
    if (isTaskBelongingToCurrentUser) {
      tasks = tasks.map(t => {
        // Only consider tasks with running timers (excluding the task being toggled)
        if (t.id !== taskId && t.timer && t.timer.length > 0) {
          const lastEntry = t.timer[t.timer.length - 1];
          if (lastEntry && lastEntry.endTime === 0) {
            // Only stop timers on tasks that ALSO belong to the current user
            if (isTaskTimerOwnedByUser(t, currentUserId)) {
              const updatedTask = {
                ...t,
                timer: t.timer.map((entry, index) =>
                  index === t.timer!.length - 1 ? { ...entry, endTime: Date.now() } : entry
                )
              };
              tasksToPersist.push(updatedTask);
              syncTaskToYjs(t.id, updatedTask);
              // A task switch stops this device's previous timer; drop its presence.
              clearLocalTaskTracking(t.id);
              return updatedTask;
            }
          }
        }
        return t;
      });
    }

    // Persist stopped timers to backend
    if (tasksToPersist.length > 0) {
      try {
        const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
        const adapter = await persistence;
        for (const stoppedTask of tasksToPersist) {
          const entity = taskToEntity(stoppedTask);
          await adapter.updateTask(stoppedTask.id, entity);
        }
      } catch (error) {
        console.error("Error stopping other timers:", error);
      }
    }

    // Now toggle the requested timer
    const startedAt = Date.now();
    updateTaskInTasks(taskId, (task) => {
      const timer = [...(task.timer || [])];
      const lastEntry = timer[timer.length - 1];
      if (lastEntry && lastEntry.endTime === 0) { // If currently running, stop it
        timer[timer.length - 1] = { ...lastEntry, endTime: Date.now() };
      } else { // If not running, start a new one
        timer.push({ startTime: startedAt, endTime: 0 });
        // Automatically set status to WIP when timer starts
        return { ...task, timer: timer, triageStatus: "WIP" };
      }
      return { ...task, timer: timer };
    });

    // Attribute the open entry to this device so other clients render it as
    // remote (and this device does not ring its own play button).
    if (isStarting) {
      setLocalTaskTracking({
        taskId,
        // Attribution is the device's user, not the task owner: the indicator
        // answers "am I tracking this on another device?". Some call sites
        // (e.g. the time-sheet play button) omit the user id.
        userId: currentUserId || getPresenceUserId() || 'anonymous',
        sinceTs: startedAt,
      });
    } else {
      clearLocalTaskTracking(taskId);
    }

    // Persist to backend
    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;
      const updatedTask = tasks.find(t => t.id === taskId);
      if (updatedTask) {
        const entity = taskToEntity(updatedTask);
        await adapter.updateTask(taskId, entity);
      }
    } catch (error) {
      console.error("Error toggling timer:", error);
    }


    eventBus.publish("tasksChanged");
    eventBus.publish("timerToggled", taskId);

    // Show toast notification
    const updatedTask = tasks.find(t => t.id === taskId);
    const isRunning = updatedTask?.timer?.some(t => t.endTime === 0);
    if (updatedTask) {
      toast.success(isRunning ? `Timer started today for "${updatedTask.title}"` : `Timer stopped for "${updatedTask.title}"`);
    }
    return { success: true };
  }, []);

  const updateTimeEntry = React.useCallback(async (taskId: string, entryIndex: number, newEntry: { startTime: number; endTime: number }) => {
    const task = tasks.find(t => t.id === taskId);
    if (!task) return;

    // Update local state
    updateTaskInTasks(taskId, (t) => ({
      ...t,
      timer: (t.timer || []).map((entry, i) => i === entryIndex ? newEntry : entry)
    }));

    // Persist to backend
    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;
      const updatedTask = tasks.find(t => t.id === taskId);
      if (updatedTask) {
        const entity = taskToEntity(updatedTask);
        await adapter.updateTask(taskId, entity);
      }
    } catch (error) {
      console.error("Error updating time entry:", error);
    }


    eventBus.publish("tasksChanged");
  }, []);

  const addTimeEntry = React.useCallback(async (taskId: string, newEntry?: { startTime: number; endTime: number }) => {
    const task = tasks.find(t => t.id === taskId);
    if (!task) return;

    const startTime = newEntry?.startTime ?? Date.now();
    const entry = {
      startTime,
      endTime: newEntry?.endTime ?? startTime + 1000,
    };

    // Update local state
    updateTaskInTasks(taskId, (t) => ({
      ...t,
      timer: [...(t.timer || []), entry]
    }));

    // Persist to backend
    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;
      const updatedTask = tasks.find(t => t.id === taskId);
      if (updatedTask) {
        const entity = taskToEntity(updatedTask);
        await adapter.updateTask(taskId, entity);
      }
    } catch (error) {
      console.error("Error adding time entry:", error);
    }


    eventBus.publish("tasksChanged");
  }, []);

  const deleteTimeEntry = React.useCallback(async (taskId: string, entryIndex: number) => {
    const task = tasks.find(t => t.id === taskId);
    if (!task) return;

    // Update local state
    updateTaskInTasks(taskId, (t) => ({
      ...t,
      timer: (t.timer || []).filter((_, i) => i !== entryIndex)
    }));

    // Persist to backend
    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;
      const updatedTask = tasks.find(t => t.id === taskId);
      if (updatedTask) {
        const entity = taskToEntity(updatedTask);
        await adapter.updateTask(taskId, entity);
      }
    } catch (error) {
      console.error("Error deleting time entry:", error);
    }


    eventBus.publish("tasksChanged");
  }, []);

  const updatePlannerFields = React.useCallback(async (
    taskId: string,
    patch: Partial<Pick<Task, 'plannedDate' | 'plannedTime' | 'plannedPosition' | 'color' | 'durationInMinutes'>> & {
      dueDate?: number | null;
      // Explicit wall clock for the new due date. `null` means all-day;
      // omitted derives the time from the supplied timestamp (legacy callers).
      // Without this a supplied 00:00 deadline collapses to all-day.
      dueTime?: string | null;
    },
  ): Promise<Task | null> => {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return null;

    const { dueDate: dueDatePatch, dueTime: dueTimePatch, ...rest } = patch;
    const updated: Task = {
      ...task,
      ...rest,
      updatedAt: Date.now(),
    };

    if (dueDatePatch !== undefined) {
      const normalizedDue = dueDatePatch != null ? normalizeDueTimestamp(dueDatePatch, dueTimePatch) : undefined;
      updated.dueDate = normalizedDue?.dueDate;
      updated.dueTime = normalizedDue?.dueTime;
      // Several existing views (Todolist, next-action, MCP sorting) still read
      // terminationDate for active tasks; keep the legacy mirror in sync.
      if (updated.triageStatus !== 'Done') {
        updated.terminationDate = normalizedDue?.dueDate;
      }
    }

    // A series template's anchor is its planned date. Keep the rule's end date
    // and the deadline offset relative to the anchor when the planner moves it,
    // and never persist a rule without an anchor (it would never expand and the
    // workflow filter would hide the template).
    if (task.recurrence && !task.seriesId && patch.plannedDate !== undefined) {
      const adjusted = adjustSeriesForAnchorMove(task, task.recurrence, patch.plannedDate);
      updated.recurrence = adjusted.recurrence;
      if (dueDatePatch === undefined && adjusted.dueDate != null) {
        // Preserve the template's explicit due time when its anchor moves so an
        // explicit 00:00 deadline is not re-derived as all-day.
        const normalizedDue = normalizeDueTimestamp(
          adjusted.dueDate,
          dueTimePatch !== undefined ? dueTimePatch : task.dueTime,
        );
        updated.dueDate = normalizedDue.dueDate;
        updated.dueTime = normalizedDue.dueTime;
        if (updated.triageStatus !== 'Done') {
          updated.terminationDate = normalizedDue.dueDate;
        }
      }
    }

    tasks = tasks.map((t) => (t.id === taskId ? updated : t));
    syncTaskToYjs(taskId, updated);

    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;
      await adapter.updateTask(taskId, taskToEntity(updated));
    } catch (error) {
      console.error('Error updating planner fields:', error);
    }

    eventBus.publish('tasksChanged');
    return updated;
  }, []);

  const createPlannedTask = React.useCallback(async (input: {
    title: string;
    plannedDate: string;
    plannedTime?: string | null;
    color?: TaskColor;
    category?: Category;
    dueDate?: number | null;
    dueTime?: string | null;
    durationInMinutes?: number | null;
    userId?: string;
    parentId?: string | null;
  }): Promise<string | null> => {
    const title = input.title.trim();
    if (!title) return null;

    // Category goes into the create so the task is not written once for the
    // create and again for a category patch.
    const id = await createTask(title, input.parentId ?? null, input.userId, {
      category: input.category,
    });
    if (!id) return null;

    const dayTasks = tasks
      .filter((t) => t.id !== id && !t.parentId && t.plannedDate === input.plannedDate)
      .sort(compareDayOrder);
    const plannedPosition = appendPosition(dayTasks);

    await updatePlannerFields(id, {
      plannedDate: input.plannedDate,
      plannedTime: input.plannedTime ?? null,
      plannedPosition,
      color: input.color ?? 'none',
      dueDate: input.dueDate ?? undefined,
      dueTime: input.dueTime,
      durationInMinutes: input.durationInMinutes ?? undefined,
    });

    return id;
  }, [updatePlannerFields]);

  const updatePlannedDate = React.useCallback(async (taskId: string, plannedDate: string | null) => {
    if (plannedDate === null) {
      return updatePlannerFields(taskId, {
        plannedDate: null,
        plannedTime: null,
        plannedPosition: null,
      });
    }

    const dayTasks = tasks
      .filter((t) => t.id !== taskId && !t.parentId && t.plannedDate === plannedDate)
      .sort(compareDayOrder);
    const plannedPosition = appendPosition(dayTasks);
    const task = tasks.find((t) => t.id === taskId);

    return updatePlannerFields(taskId, {
      plannedDate,
      plannedTime: task?.plannedTime ?? null,
      plannedPosition,
    });
  }, [updatePlannerFields]);

  const updatePlannedTime = React.useCallback((taskId: string, plannedTime: string | null) => {
    return updatePlannerFields(taskId, { plannedTime });
  }, [updatePlannerFields]);

  const updateColor = React.useCallback((taskId: string, color: TaskColor) => {
    return updatePlannerFields(taskId, { color });
  }, [updatePlannerFields]);

  const clearPlannedDate = React.useCallback((taskId: string) => {
    return updatePlannerFields(taskId, {
      plannedDate: null,
      plannedTime: null,
      plannedPosition: null,
    });
  }, [updatePlannerFields]);

  const movePlannedTask = React.useCallback(async (
    taskId: string,
    input: {
      plannedDate: string;
      beforeId?: string | null;
      displayOrder?: Pick<Task, 'id' | 'plannedTime' | 'plannedPosition'>[];
    },
  ) => {
    const dragged = tasks.find((t) => t.id === taskId);
    const fallback = tasks
      .filter((t) => t.id !== taskId && !t.parentId && t.plannedDate === input.plannedDate)
      .sort(compareDayOrder);
    const displayedOrder = (input.displayOrder ?? fallback).filter((t) => t.id !== taskId);
    const plannedPosition = positionForDrop(
      displayedOrder,
      input.beforeId,
      dragged?.plannedTime ?? null,
    );

    return updatePlannerFields(taskId, {
      plannedDate: input.plannedDate,
      plannedPosition,
    });
  }, [updatePlannerFields]);

  const duplicatePlannedTask = React.useCallback(async (taskId: string): Promise<string | null> => {
    const original = tasks.find((t) => t.id === taskId);
    if (!original) return null;

    const newId = await duplicateTaskStructure(taskId);
    if (!newId) return null;

    const dayTasks = tasks
      .filter((t) => t.id !== newId && !t.parentId && t.plannedDate === original.plannedDate)
      .sort(compareDayOrder);
    const { sourcePosition, copyPosition } = duplicateTaskPosition(original, dayTasks);

    if (!original.plannedPosition) {
      await updatePlannerFields(taskId, { plannedPosition: sourcePosition });
    }

    await updatePlannerFields(newId, {
      plannedDate: original.plannedDate ?? null,
      plannedTime: original.plannedTime ?? null,
      plannedPosition: copyPosition,
      color: original.color ?? 'none',
    });

    return newId;
  }, [duplicateTaskStructure, updatePlannerFields]);

  const bulkCarryOverPlannedTasks = React.useCallback(async (today: string): Promise<{ count: number; snapshots: Task[] }> => {
    // A completion-based series has one pending item that is not a fixed-date
    // occurrence. When that pending row is a materialised exception and has
    // fallen behind, it moves to today too (even past the normal lookback),
    // while scheduled series keep staying where they are.
    const completionSeries = tasks.filter(
      (task) =>
        isSeriesTemplate(task) &&
        isSeriesExpandable(task) &&
        countsFromCompletion(task.recurrence),
    );
    const exceptionsBySeries = groupExceptionsBySeries(tasks);
    const overduePendingExceptionIds = new Set<string>();
    for (const series of completionSeries) {
      const pending = completionPending(series, exceptionsBySeries.get(series.id) ?? []);
      if (
        pending?.kind === 'exception' &&
        pending.task.plannedDate != null &&
        !pending.task.parentId &&
        completionPendingPlannedDate(pending, today) > pending.task.plannedDate
      ) {
        overduePendingExceptionIds.add(pending.task.id);
      }
    }

    const candidates = tasks
      .filter((task) => isCarriedOver(task, today) || overduePendingExceptionIds.has(task.id))
      .sort(compareCarryOverOrder);

    if (candidates.length === 0) {
      return { count: 0, snapshots: [] };
    }

    const todays = tasks
      .filter((task) => !task.parentId && task.plannedDate === today)
      .sort(compareDayOrder);

    let after = maxPlannedPosition(todays);
    const snapshots = candidates.map((task) => ({ ...task }));
    const updates = candidates.map((task) => {
      const plannedPosition = positionBetween(after, null);
      after = plannedPosition;

      return {
        ...task,
        plannedDate: today,
        plannedPosition,
        updatedAt: Date.now(),
      };
    });

    const byId = new Map(updates.map((task) => [task.id, task]));
    tasks = tasks.map((task) => byId.get(task.id) ?? task);

    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;
      transactResource('tasks', () => {
        for (const task of updates) {
          syncTaskToYjs(task.id, task);
        }
      });
      // One bulk write: per-task updateTask calls rewrite the whole task list
      // in the browser adapter and issue one request per card over HTTP.
      await adapter.bulkUpdateTasks(updates.map((task) => taskToEntity(task)));
    } catch (error) {
      console.error('Error carrying over planner tasks:', error);
    }

    eventBus.publish('tasksChanged');
    return { count: updates.length, snapshots };
  }, []);

  const restoreTaskSnapshots = React.useCallback(async (snapshots: Task[]) => {
    if (snapshots.length === 0) return;

    const byId = new Map(tasks.map((task) => [task.id, task]));
    const toCreate: Task[] = [];

    transactResource('tasks', () => {
      for (const snapshot of snapshots) {
        const restored: Task = { ...snapshot, updatedAt: Date.now() };
        if (byId.has(snapshot.id)) {
          byId.set(snapshot.id, restored);
        } else {
          byId.set(snapshot.id, restored);
          toCreate.push(restored);
        }
        syncTaskToYjs(restored.id, restored);
      }
    });

    tasks = Array.from(byId.values());

    // Deleting a task removes it from its parent's `children` list and may have
    // auto-completed the parent. Undoing the delete must restore both, otherwise
    // the restored child stays detached from the hierarchy and the parent keeps
    // a status derived from the temporary childless state.
    const parentIds = new Set(
      snapshots
        .map((snapshot) => snapshot.parentId)
        .filter((parentId): parentId is string => Boolean(parentId) && Boolean(byId.has(parentId as string))),
    );
    if (parentIds.size > 0) {
      tasks = recomputeChildrenFromParentId(tasks);
      for (const parentId of parentIds) {
        checkParentTaskCompletion(parentId);
      }
    }

    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;
      const createIds = new Set(toCreate.map((task) => task.id));
      const toUpdate = snapshots
        .filter((snapshot) => !createIds.has(snapshot.id))
        .map((snapshot) => byId.get(snapshot.id))
        .filter((task): task is Task => Boolean(task));

      if (toUpdate.length > 0) {
        await adapter.bulkUpdateTasks(toUpdate.map((task) => taskToEntity(task)));
      }
      if (toCreate.length > 0) {
        await adapter.createTasks(toCreate.map((task) => taskToEntity(task)));
      }
    } catch (error) {
      console.error('Error restoring task snapshots:', error);
    }

    eventBus.publish('tasksChanged');
  }, []);

  const updateTaskFields = React.useCallback(async (
    taskId: string,
    patch: Partial<Task>,
    options?: { throwOnError?: boolean },
  ): Promise<Task | null> => {
    // A role-linked task belongs to the circle that encloses its role. The
    // editor only writes `roleId`, so derive the scope here; otherwise the card
    // stays in its old scope and disappears when navigating to the role's
    // circle (and the server rejects the mismatched update).
    let effectivePatch = patch;
    if (Object.prototype.hasOwnProperty.call(patch, 'roleId')) {
      // Read the latest circles imperatively: `useTasks` is mounted per rendered
      // task card, so subscribing it to `circlesChanged` just for this callback
      // would re-render every card on a circle edit.
      const roleScope = patch.roleId ? nearestScopeId(getCirclesSnapshot(), patch.roleId) : null;
      if (roleScope) effectivePatch = { ...patch, scopeCircleId: roleScope };
    }

    const previousTask = tasks.find((t) => t.id === taskId);
    const updated = applyTaskPatches(tasks, [{ id: taskId, patch: effectivePatch }]).get(taskId);
    if (!updated) return null;

    tasks = tasks.map((t) => (t.id === taskId ? updated : t));
    syncTaskToYjs(taskId, updated);

    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;
      await adapter.updateTask(taskId, taskToEntity(updated));
    } catch (error) {
      console.error('Error updating task fields:', error);
      if (options?.throwOnError) {
        if (previousTask) {
          tasks = tasks.map((t) => (t.id === taskId ? previousTask : t));
          syncTaskToYjs(taskId, previousTask);
        }
        eventBus.publish('tasksChanged');
        throw error;
      }
    }

    eventBus.publish('tasksChanged');
    return updated;
  }, []);

  /**
   * Applies several task patches with one persistence write, for imports that
   * would otherwise rewrite the whole task list once per line.
   */
  const updateTasksBatch = React.useCallback(async (
    patches: Array<{ id: string; patch: Partial<Task> }>,
  ): Promise<void> => {
    if (patches.length === 0) return;

    const byId = applyTaskPatches(tasks, patches);
    if (byId.size === 0) return;

    tasks = tasks.map((task) => byId.get(task.id) ?? task);

    transactResource('tasks', () => {
      for (const task of byId.values()) {
        syncTaskToYjs(task.id, task);
      }
    });

    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;
      await adapter.bulkUpdateTasks(Array.from(byId.values()).map(taskToEntity));
    } catch (error) {
      console.error('Error updating tasks batch:', error);
    }

    eventBus.publish('tasksChanged');
  }, []);

  // Single-write schedulers used by calendar drag/drop so one drop does not
  // issue a write (and a tasksChanged publish) per changed field.
  const schedulePlannedTask = React.useCallback(async (
    taskId: string,
    input: { plannedDate: string; plannedTime: string | null; durationInMinutes?: number },
  ): Promise<Task | null> => {
    const dayTasks = tasks
      .filter((t) => t.id !== taskId && !t.parentId && t.plannedDate === input.plannedDate)
      .sort(compareDayOrder);
    const plannedPosition = appendPosition(dayTasks);

    return updatePlannerFields(taskId, {
      plannedDate: input.plannedDate,
      plannedTime: input.plannedTime,
      plannedPosition,
      ...(input.durationInMinutes !== undefined ? { durationInMinutes: input.durationInMinutes } : {}),
    });
  }, [updatePlannerFields]);

  const scheduleDueTask = React.useCallback(async (
    taskId: string,
    dueDate: number,
    durationInMinutes?: number,
  ): Promise<Task | null> => {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return null;

    const normalizedDue = normalizeDueTimestamp(dueDate);
    return updateTaskFields(taskId, {
      dueDate: normalizedDue.dueDate,
      dueTime: normalizedDue.dueTime,
      // Done tasks keep terminationDate as their completion timestamp; active
      // tasks keep mirroring the deadline into the legacy field.
      terminationDate: task.triageStatus === 'Done' ? task.terminationDate : normalizedDue.dueDate,
      ...(durationInMinutes !== undefined ? { durationInMinutes } : {}),
    });
  }, [updateTaskFields]);

  const createTaskRecord = React.useCallback(async (task: Task): Promise<string> => {
    try {
      const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
      const adapter = await persistence;
      await adapter.createTask(taskToEntity(task));
    } catch (error) {
      console.error('Error creating task record:', error);
    }

    tasks = [...tasks.filter((existing) => existing.id !== task.id), task];
    syncTaskToYjs(task.id, task);
    eventBus.publish('tasksChanged');
    return task.id;
  }, []);

  const setRecurrence = React.useCallback(async (taskId: string, recurrence: Recurrence | null) => {
    const task = tasks.find((candidate) => candidate.id === taskId);
    if (recurrence !== null && task) {
      const anchorDate = resolveDoneRecurrenceAnchor({
        plannedDate: task.plannedDate,
        completedAt: task.completedAt,
        terminationDate: task.terminationDate,
      });
      const conversion = doneTaskRecurrenceConversion(task, recurrence, anchorDate);
      if (conversion) {
        const previousIds = new Set(tasks.map((candidate) => candidate.id));
        const now = Date.now();
        // The done card keeps its existing checklist; the series template gets
        // unchecked copies for future occurrences (Plain Week v0.4.17). Mirror
        // the server split: load descendants from an existing occurrence row
        // too, and only touch rows in the task's scope.
        const exceptionId = conversion.exception.id;
        const descendantRoots = [taskId, exceptionId];
        const descendantsByRoot = collectLiveDescendantsMany(tasks, descendantRoots);
        const splitScope = normalizeActiveScopeId(task.scopeCircleId);
        const { subtaskPlan } = planDoneRecurrenceSubtaskSplit({
          seriesId: taskId,
          exceptionId,
          descendantGroups: descendantRoots.map((rootId) => descendantsByRoot.get(rootId)),
          splitScope,
          normalizeScope: normalizeActiveScopeId,
          now,
        });

        let persisted: Task | null;
        try {
          // Send the rule only: the server runs the same split and persists the
          // rule on the Done row before creating the occurrence, so a failure
          // or crash cannot leave an orphan occurrence the sweep cannot see.
          persisted = await updateTaskFields(taskId, { recurrence }, { throwOnError: true });
        } catch (error) {
          console.error('Error converting done task to recurring series:', error);
          toast.error('Could not save the repeat change. Please try again.');
          return null;
        }
        if (!persisted) return null;
        // Apply the matching local split after the server write succeeded.
        const seriesTask = {
          ...persisted,
          ...conversion.seriesPatch,
        } as Task;
        const exceptionTask = { ...conversion.exception };
        const reparentedById = new Map(subtaskPlan.reparented.map((row) => [row.id, row]));
        const nextTasks: Task[] = [];
        for (const candidate of tasks) {
          if (candidate.id === taskId) {
            nextTasks.push(seriesTask);
            continue;
          }
          if (candidate.id === exceptionTask.id) {
            nextTasks.push(exceptionTask);
            continue;
          }
          const reparented = reparentedById.get(candidate.id);
          // A subtask may have been edited over Yjs while the server split
          // request was in flight. Patch only the structural fields onto the
          // latest row instead of replacing it with the pre-await plan
          // snapshot, which would revert the concurrent edit for every client.
          nextTasks.push(
            reparented
              ? {
                  ...candidate,
                  parentId: reparented.parentId,
                  updatedAt: reparented.updatedAt ?? candidate.updatedAt,
                }
              : candidate,
          );
        }
        if (!nextTasks.some((candidate) => candidate.id === exceptionTask.id)) {
          nextTasks.push(exceptionTask);
        }
        const nextIndexById = new Map<string, number>();
        nextTasks.forEach((candidate, index) => {
          if (!nextIndexById.has(candidate.id)) nextIndexById.set(candidate.id, index);
        });
        for (const copy of subtaskPlan.copies) {
          if (nextIndexById.has(copy.id)) {
            // Existing copies are never rewritten by the server split; keep
            // the latest row so a concurrent edit is not reverted.
            continue;
          }
          if (previousIds.has(copy.id)) {
            // Existed before the request and was deleted concurrently: do not
            // resurrect it from the pre-await plan.
            continue;
          }
          nextIndexById.set(copy.id, nextTasks.length);
          nextTasks.push(copy);
        }
        // Deleted subtask tombstones stay in the local store but must not be
        // re-added to the synced children arrays.
        const recomputedTasks = recomputeChildrenFromParentId(nextTasks, {
          excludeDeleted: true,
        });
        const presentIds = new Set(recomputedTasks.map((row) => row.id));
        // Use the shared split plan's child links for the split rows instead of
        // re-deriving scope filtering here; drop links whose concurrently
        // deleted row is no longer present.
        const plannedSeriesChildren = subtaskPlan.seriesChildren.filter((id) =>
          presentIds.has(id),
        );
        const plannedExceptionChildren = subtaskPlan.exceptionChildren.filter(
          (id) => presentIds.has(id),
        );
        tasks = recomputedTasks.map((row) => {
          if (row.id === taskId) {
            return { ...row, children: plannedSeriesChildren };
          }
          if (row.id === exceptionTask.id) {
            return { ...row, children: plannedExceptionChildren };
          }
          return row;
        });

        const tasksById = new Map(tasks.map((candidate) => [candidate.id, candidate]));
        const finalSeries = tasksById.get(taskId) ?? seriesTask;
        const finalException = tasksById.get(exceptionTask.id) ?? exceptionTask;
        const finalReparented = subtaskPlan.reparented
          .map((row) => tasksById.get(row.id))
          .filter((row): row is Task => row !== undefined);
        // Drop copies that existed before the request and were deleted while it
        // was in flight instead of falling back to the stale pre-await plan row.
        const finalCopies = subtaskPlan.copies
          .map((row) => tasksById.get(row.id))
          .filter((row): row is Task => row !== undefined);
        transactResource('tasks', () => {
          for (const row of [
            finalSeries,
            finalException,
            ...finalReparented,
            ...finalCopies,
          ]) {
            syncTaskToYjs(row.id, row);
          }
        });

        // Browser JSON mode has no server split to persist the occurrence or
        // the subtask rows; HTTP mode already persisted them in the server's
        // matching split.
        if (getSelectedMode() === 'browser-json') {
          try {
            const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
            const adapter = await persistence;
            const newRows = [finalException, ...finalCopies].filter(
              (row) => !previousIds.has(row.id),
            );
            const updatedRows = [
              finalSeries,
              ...finalReparented,
              ...[finalException, ...finalCopies].filter((row) => previousIds.has(row.id)),
            ];
            if (newRows.length > 0) {
              await adapter.createTasks(newRows.map((row) => taskToEntity(row)));
            }
            if (updatedRows.length > 0) {
              await adapter.bulkUpdateTasks(updatedRows.map((row) => taskToEntity(row)));
            }
          } catch (error) {
            console.error('Error persisting recurring subtasks:', error);
          }
        }

        eventBus.publish('tasksChanged');
        return finalSeries;
      }
    }
    return updateTaskFields(taskId, {
      recurrence,
      seriesId: null,
      occurrenceDate: null,
    });
  }, [updateTaskFields]);

  const stopRecurrence = React.useCallback(async (taskId: string) => {
    return updateTaskFields(taskId, { recurrence: null });
  }, [updateTaskFields]);

  const materializeRecurringOccurrence = React.useCallback(async (
    seriesId: string,
    date: string,
    overrides: Partial<Task> = {},
    sourceTasks?: Task[],
  ): Promise<string | null> => {
    // Callers that already resolved the series from a wider list (e.g. the
    // full workspace behind a user-filtered module store) pass it here so the
    // read and write use the same source of truth.
    const source = sourceTasks ?? tasks;
    const series = source.find((t) => t.id === seriesId);
    if (!series?.recurrence || !series.plannedDate) return null;

    const id = occurrenceId(seriesId, date);
    const existing = source.find((t) => t.id === id);

    if (existing) {
      if (Object.keys(overrides).length > 0) {
        await updateTaskFields(id, overrides);
      }
      return id;
    }

    // Occurrence ids can arrive from shared or stale links, so only materialise
    // dates the series actually occurs on; otherwise a crafted date would
    // persist a phantom occurrence for every workspace member. Completion-based
    // series accept only their pending date, derived from the exception history.
    // Only completion-based rules read exceptions; scheduled rules skip the
    // full-store grouping entirely.
    const seriesExceptions = countsFromCompletion(series.recurrence)
      ? groupExceptionsBySeries(source).get(seriesId) ?? []
      : [];
    if (!isOccurrenceDate(series, date, seriesExceptions)) return null;

    const now = Date.now();
    const occurrenceDueDate = dueDateForOccurrence(series, date);
    const occurrence: Task = {
      ...series,
      id,
      plannedDate: date,
      plannedPosition: null,
      recurrence: null,
      seriesId,
      occurrenceDate: date,
      triageStatus: 'Ready',
      completedAt: undefined,
      terminationDate: occurrenceDueDate,
      dueDate: occurrenceDueDate,
      parentId: null,
      children: [],
      timer: [],
      blockedSince: undefined,
      createdAt: now,
      updatedAt: now,
      deletedAt: undefined,
      ...overrides,
    };

    await createTaskRecord(occurrence);

    // Clone the series' live subtasks in one breadth-first pass and a single
    // persistence batch. Reuse the shared live-descendant walk so deleted
    // subtasks are not resurrected and the traversal cannot drift from the
    // split path. Cloning each descendant with its own full-store write was
    // O(n·k) and published a tasksChanged event per child.
    const clones: Task[] = [];
    const cloneIdBySourceId = new Map<string, string>([[seriesId, id]]);
    for (const child of collectCloneableDescendants(source, seriesId)) {
      const cloneId = crypto.randomUUID();
      cloneIdBySourceId.set(child.id, cloneId);
      clones.push(
        buildUncheckedSubtaskCopy(child, {
          id: cloneId,
          parentId: cloneIdBySourceId.get(child.parentId as string) ?? id,
          children: [],
          now,
        }),
      );
    }

    if (clones.length > 0) {
      try {
        const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
        const adapter = await persistence;
        await adapter.createTasks(clones.map((clone) => taskToEntity(clone)));
      } catch (error) {
        console.error('Error creating occurrence subtasks:', error);
      }

      tasks = recomputeChildrenFromParentId([...tasks, ...clones]);
      transactResource('tasks', () => {
        for (const clone of clones) syncTaskToYjs(clone.id, clone);
      });
      eventBus.publish('tasksChanged');
    }

    return id;
  }, [createTaskRecord, updateTaskFields]);

  const deleteRecurringOccurrence = React.useCallback(async (seriesId: string, date: string) => {
    const id = occurrenceId(seriesId, date);
    const existing = tasks.find((t) => t.id === id);

    if (existing) {
      await softDeleteOccurrenceTree(id);
      return existing;
    }

    const series = tasks.find((t) => t.id === seriesId);
    if (!series) return null;

    const now = Date.now();
    const tombstone: Task = {
      ...series,
      id,
      plannedDate: date,
      plannedPosition: null,
      recurrence: null,
      seriesId,
      occurrenceDate: date,
      deletedAt: now,
      triageStatus: 'Dropped',
      completedAt: undefined,
      terminationDate: undefined,
      parentId: null,
      children: [],
      createdAt: now,
      updatedAt: now,
    };

    await createTaskRecord(tombstone);
    return tombstone;
  }, [createTaskRecord]);

  return {
    allTasks: visibleTasks,
    tasks: visibleTasks,
    createTask,
    createTasksBatch,
    createPlannedTask,
    updatePlannedDate,
    updatePlannedTime,
    schedulePlannedTask,
    scheduleDueTask,
    updateColor,
    clearPlannedDate,
    movePlannedTask,
    duplicatePlannedTask,
    bulkCarryOverPlannedTasks,
    restoreTaskSnapshots,
    updateTaskFields,
    updateTasksBatch,
    createTaskRecord,
    setRecurrence,
    stopRecurrence,
    materializeRecurringOccurrence,
    deleteRecurringOccurrence,
    reparent,
    toggleDone,
    updateStatus,
    updateCategory,
    updateUser,
    toggleUrgent,
    toggleImpact,
    toggleMajorIncident,
    toggleSprintTarget,
    updateDifficulty,
    updateTitle,
    deleteTask,
    duplicateTaskStructure,
    updateTaskTimer,
    clearAllTasks,
    clearAllUsers,
    importTasks,
    isFiltered,
    calculateTotalTime: (taskId: string) => calculateTotalTime(taskId, tasks),
    calculateTotalDifficulty: (taskId: string) => calculateTotalDifficulty(taskId, tasks),
    toggleTimer,
    updateTimeEntry,
    addTimeEntry,
    deleteTimeEntry,
    updateTerminationDate,
    updateComment: React.useCallback(async (taskId: string, comment: string) => {
      const task = tasks.find(t => t.id === taskId);
      if (!task) return;

      // Update local state
      // Update handled by updateTaskInTasks below
      updateTaskInTasks(taskId, (t) => ({ ...t, comment: comment }));

      // Persist to backend
      try {
        const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
        const adapter = await persistence;
        const updatedTask = tasks.find(t => t.id === taskId);
        if (updatedTask) {
          const entity = { ...taskToEntity(updatedTask), comment };
          await adapter.updateTask(taskId, entity);
        }
      } catch (error) {
        console.error("Error updating comment:", error);
      }


      eventBus.publish("tasksChanged");
    }, []),
    updateDurationInMinutes: React.useCallback(async (taskId: string, durationInMinutes: number | undefined) => {
      const task = tasks.find(t => t.id === taskId);
      if (!task) return;

      // Update local state
      // Update handled by updateTaskInTasks below
      updateTaskInTasks(taskId, (t) => ({ ...t, durationInMinutes: durationInMinutes }));

      // Persist to backend
      try {
        const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
        const adapter = await persistence;
        const updatedTask = tasks.find(t => t.id === taskId);
        if (updatedTask) {
          const entity = { ...taskToEntity(updatedTask), durationInMinutes: durationInMinutes };
          await adapter.updateTask(taskId, entity);
        }
      } catch (error) {
        console.error("Error updating duration:", error);
      }


      eventBus.publish("tasksChanged");
    }, []),
    updatePriority: React.useCallback(async (taskId: string, priority: number | undefined) => {
      const task = tasks.find(t => t.id === taskId);
      if (!task) return;

      // Update local state
      // Update handled by updateTaskInTasks below
      updateTaskInTasks(taskId, (t) => ({ ...t, priority: priority }));

      // Persist to backend
      try {
        const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
        const adapter = await persistence;
        const updatedTask = tasks.find(t => t.id === taskId);
        if (updatedTask) {
          const entity = { ...taskToEntity(updatedTask), priority };
          await adapter.updateTask(taskId, entity);
        }
      } catch (error) {
        console.error("Error updating priority:", error);
      }


      eventBus.publish("tasksChanged");
    }, []),
    updateLinkedVoteIds: React.useCallback(async (taskId: string, linkedVoteIds: string[]) => {
      const task = tasks.find(t => t.id === taskId);
      if (!task) return;

      updateTaskInTasks(taskId, (t) => ({ ...t, linkedVoteIds }));

      try {
        const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
        const adapter = await persistence;
        const updatedTask = tasks.find(t => t.id === taskId);
        if (updatedTask) {
          const entity = { ...taskToEntity(updatedTask), linkedVoteIds };
          await adapter.updateTask(taskId, entity);
        }
      } catch (error) {
        console.error("Error updating linkedVoteIds:", error);
      }

      eventBus.publish("tasksChanged");
    }, []),
    updatePrioritiesBulk: React.useCallback(async (updatedTasks: { id: string; priority: number | undefined }[]) => {
      // Update local state and sync to Yjs for collaboration
      tasks = tasks.map(task => {
        const updatedTask = updatedTasks.find(t => t.id === task.id);
        if (updatedTask) {
          const updated = { ...task, priority: updatedTask.priority };
          syncTaskToYjs(task.id, updated);
          return updated;
        }
        return task;
      });

      // Persist to backend in single transaction
      try {
        const persistence = await import('@/lib/persistence-factory').then(m => m.getPersistenceAdapter());
        const adapter = await persistence;
        await adapter.bulkUpdateTaskPriorities(updatedTasks);
      } catch (error) {
        console.error("Error bulk updating priorities:", error);
      }

      eventBus.publish("tasksChanged");
    }, []),
    // Load tasks filtered by userId for server-side filtering optimization
    loadTasksByUser: React.useCallback(async (userId?: string | null) => {
      // Delegate to module-level function which handles state updates and event publishing
      return await loadTasksByUser(userId);
    }, []),
    // Reload all tasks (no filter)
    reloadTasks: React.useCallback(async () => {
      // Reset the filtered flag so loadTasks() doesn't bail out early
      isFiltered = false;
      // Delegate to module-level function which handles state updates and event publishing
      await loadTasks();
    }, []),
  };
}
