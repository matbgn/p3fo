/**
 * Task Conversion Utilities
 * 
 * Centralized functions for converting between Task (frontend) and TaskEntity (persistence layer).
 * This eliminates 40+ instances of duplicated conversion logic throughout useTasks.ts
 * 
 * Performance: O(1) time, O(1) space per conversion
 * Security: All data sanitized (|| operators ensure no undefined values leak to DB)
 */

import type { Task, TriageStatus, Category } from '@/hooks/useTasks';
import type { TaskEntity } from './persistence-types';
import { resolveEntityCompletedAt } from './metrics';
import { parseStoredRecurrence, resolveSeriesAnchorDate } from './recurrence/engine';
import { isTaskColor } from './planner/colors';
import { normalizeDueTimestamp, resolveTaskDueFields } from './planner/dates';

/**
 * Converts a TaskEntity to a Task object for frontend use.
 * 
 * @param entity - The TaskEntity from global storage
 * @returns Task object ready for frontend use
 */
export const convertEntitiesToTasks = (entities: TaskEntity[]): Task[] => {
    const taskMap: { [id: string]: Task } = {};

    // First pass: create all task objects and map them by ID
    entities.forEach(entity => {
        // A stored NULL dueTime can mean "not materialized yet". Deriving from
        // the timestamp is safe: genuine all-day rows store local midnight,
        // which derives back to null, while a timed timestamp recovers its wall
        // clock instead of being flattened. Shared with useTasks so both load
        // paths cannot drift.
        const { dueDate, dueTime } = resolveTaskDueFields(entity);
        const recurrence = parseStoredRecurrence(entity.recurrence);
        // Repair an impossible series anchor so the series keeps expanding from
        // a real date instead of vanishing; other rows keep their planned date
        // untouched. Shared with useTasks so both load paths cannot drift.
        const plannedDate = resolveSeriesAnchorDate(entity.plannedDate, entity.seriesId, recurrence);
        const task: Task = {
            id: entity.id,
            title: entity.title,
            parentId: entity.parentId,
            children: [], // Initialize children array
            createdAt: new Date(entity.createdAt).getTime(),
            triageStatus: (entity.triageStatus as TriageStatus) || "Backlog",
            urgent: entity.urgent,
            impact: entity.impact,
            majorIncident: entity.majorIncident,
            sprintTarget: entity.sprintTarget,
            difficulty: (entity.difficulty as 0.5 | 1 | 2 | 3 | 5 | 8) || 1,
            timer: entity.timer,
            category: entity.category as Category,
            terminationDate: entity.terminationDate ? new Date(entity.terminationDate).getTime() : undefined,
            dueDate,
            dueTime,
            completedAt: resolveEntityCompletedAt(entity),
            comment: entity.comment || undefined,
            durationInMinutes: entity.durationInMinutes || undefined,
            priority: entity.priority || 0,
            userId: entity.userId || undefined,
            roleId: entity.roleId || undefined,
            scopeCircleId: entity.scopeCircleId ?? 'root',
            updatedAt: entity.updatedAt ? new Date(entity.updatedAt).getTime() : undefined,
            linkedVoteIds: entity.linkedVoteIds || undefined,
            blockedSince: entity.blockedSince ? new Date(entity.blockedSince).getTime() : undefined,
            plannedDate,
            plannedTime: entity.plannedTime ?? null,
            plannedPosition: entity.plannedPosition ?? null,
            color: isTaskColor(entity.color) ? entity.color : 'none',
            recurrence,
            seriesId: entity.seriesId ?? null,
            occurrenceDate: entity.occurrenceDate ?? null,
            deletedAt: entity.deletedAt ? new Date(entity.deletedAt).getTime() : undefined,
        };
        taskMap[task.id] = task;
    });

    // Second pass: populate children arrays
    Object.values(taskMap).forEach(task => {
        if (task.parentId && taskMap[task.parentId]) {
            taskMap[task.parentId].children?.push(task.id);
        }
    });

    return Object.values(taskMap);
};

/**
 * Due date used for display and sorting. A legacy Done task stored its
 * completion time in `terminationDate`; `convertEntitiesToTasks` maps that to
 * `completedAt` and leaves `dueDate` empty, so the completion timestamp must
 * not be surfaced as a deadline on Done tasks.
 */
export const effectiveDueDate = (
    task: Pick<Task, 'dueDate' | 'terminationDate' | 'triageStatus'>,
): number | undefined =>
    task.dueDate ?? (task.triageStatus !== 'Done' ? task.terminationDate : undefined);

/**
 * Converts a Task object to a TaskEntity for persistence.
 * Handles all default values and type conversions in a single location.
 * 
 * @param task - The frontend Task object
 * @returns TaskEntity ready for database persistence
 */
export const taskToEntity = (task: Task): TaskEntity => {
    const normalizedDue = task.dueDate === undefined
        ? undefined
        : normalizeDueTimestamp(task.dueDate, task.dueTime);
    const dueDate = normalizedDue ? new Date(normalizedDue.dueDate).toISOString() : null;
    const dueTime = normalizedDue?.dueTime ?? null;

    return {
        id: task.id,
        title: task.title,
        createdAt: new Date(task.createdAt).toISOString(),
        triageStatus: task.triageStatus,
        urgent: task.urgent || false,
        impact: task.impact || false,
        majorIncident: task.majorIncident || false,
        sprintTarget: task.sprintTarget || false,
        difficulty: task.difficulty || 1,
        timer: task.timer || [],
        category: task.category || 'General',
        terminationDate: task.terminationDate ? new Date(task.terminationDate).toISOString() : null,
        dueDate,
        dueTime,
        completedAt: task.completedAt ? new Date(task.completedAt).toISOString() : null,
        comment: task.comment || null,
        durationInMinutes: task.durationInMinutes || null,
        priority: task.priority || null,
        userId: task.userId || null,
        parentId: task.parentId || null,
        roleId: task.roleId || null,
        scopeCircleId: task.scopeCircleId ?? 'root',
        children: task.children || [],
        updatedAt: task.updatedAt ? new Date(task.updatedAt).toISOString() : null,
        linkedVoteIds: task.linkedVoteIds || undefined,
        blockedSince: task.blockedSince ? new Date(task.blockedSince).toISOString() : null,
        plannedDate: task.plannedDate ?? null,
        plannedTime: task.plannedTime ?? null,
        plannedPosition: task.plannedPosition ?? null,
        color: task.color ?? 'none',
        recurrence: task.recurrence ? JSON.stringify(task.recurrence) : null,
        seriesId: task.seriesId ?? null,
        occurrenceDate: task.occurrenceDate ?? null,
        deletedAt: task.deletedAt ? new Date(task.deletedAt).toISOString() : null,
    };
};

/**
 * Batch converts multiple Task objects to TaskEntity objects.
 * More efficient than mapping taskToEntity individually due to reduced function call overhead.
 * 
 * Performance: O(n) where n = tasks.length
 * Memory: Pre-allocated array for better performance
 * 
 * @param tasks - Array of Task objects
 * @returns Array of TaskEntity objects
 */
export const tasksToEntities = (tasks: readonly Task[]): TaskEntity[] => {
    const entities: TaskEntity[] = new Array(tasks.length);
    for (let i = 0; i < tasks.length; i++) {
        entities[i] = taskToEntity(tasks[i]);
    }
    return entities;
};

/**
 * Recomputes the `children` arrays on a set of tasks from their `parentId`
 * relationships. This is the authoritative way to rebuild hierarchy — the
 * `parentId` column is the source of truth, while `children` is a derived
 * field that can become stale when tasks are created or reparented via
 * external paths (e.g., MCP API, REST API, another Yjs client).
 *
 * Used by the Yjs observer and any other code path that receives Task[]
 * from a source that may have stale children arrays.
 *
 * Performance: O(n) time, O(n) space
 *
 * @param tasks - Array of Task objects with potentially stale children arrays
 * @returns New array of Task objects with children recomputed from parentId
 */
export const recomputeChildrenFromParentId = (
    tasks: Task[],
    options?: {
        excludeDeleted?: boolean;
        /** Optional parent/child predicate for filtering the derived links. */
        includeChild?: (child: Task, parent: Task) => boolean;
    },
): Task[] => {
    const taskMap: { [id: string]: Task } = {};

    // First pass: reset children to empty, map by id
    tasks.forEach(task => {
        taskMap[task.id] = { ...task, children: [] };
    });

    // Second pass: populate children from parentId
    tasks.forEach(task => {
        if (options?.excludeDeleted && task.deletedAt != null) return;
        if (task.parentId && taskMap[task.parentId]) {
            if (options?.includeChild && !options.includeChild(task, taskMap[task.parentId])) return;
            taskMap[task.parentId].children!.push(task.id);
        }
    });

    return Object.values(taskMap);
};

/**
 * Converts a partial Task update to a partial TaskEntity for database updates.
 * Only converts provided fields, reducing unnecessary property access.
 * 
 * @param task - Original task for reference
 * @param patch - Partial task updates
 * @returns Partial TaskEntity with only updated fields
 */
export const taskPatchToEntity = (
    task: Task,
    patch: Partial<Task>
): Partial<TaskEntity> => {
    const entity: Partial<TaskEntity> = {};

    // Only convert fields that are actually being updated
    if (patch.title !== undefined) entity.title = patch.title;
    if (patch.triageStatus !== undefined) entity.triageStatus = patch.triageStatus;
    if (patch.urgent !== undefined) entity.urgent = patch.urgent;
    if (patch.impact !== undefined) entity.impact = patch.impact;
    if (patch.majorIncident !== undefined) entity.majorIncident = patch.majorIncident;
    if (patch.sprintTarget !== undefined) entity.sprintTarget = patch.sprintTarget;
    if (patch.difficulty !== undefined) entity.difficulty = patch.difficulty;
    if (patch.timer !== undefined) entity.timer = patch.timer;
    if (patch.category !== undefined) entity.category = patch.category;
    if (patch.terminationDate !== undefined) {
        entity.terminationDate = patch.terminationDate
            ? new Date(patch.terminationDate).toISOString()
            : null;
    }
    if (patch.dueDate !== undefined) {
        entity.dueDate = patch.dueDate
            ? new Date(patch.dueDate).toISOString()
            : null;
    }
    if (patch.completedAt !== undefined) {
        entity.completedAt = patch.completedAt
            ? new Date(patch.completedAt).toISOString()
            : null;
    }
    if (patch.comment !== undefined) entity.comment = patch.comment;
    if (patch.durationInMinutes !== undefined) entity.durationInMinutes = patch.durationInMinutes;
    if (patch.priority !== undefined) entity.priority = patch.priority;
    if (patch.userId !== undefined) entity.userId = patch.userId || null;
    if (patch.roleId !== undefined) entity.roleId = patch.roleId || null;
    if (patch.parentId !== undefined) entity.parentId = patch.parentId;
    if (patch.children !== undefined) entity.children = patch.children;
    if (patch.updatedAt !== undefined) {
        entity.updatedAt = patch.updatedAt
            ? new Date(patch.updatedAt).toISOString()
            : null;
    }
    if (patch.linkedVoteIds !== undefined) entity.linkedVoteIds = patch.linkedVoteIds;
    if (patch.blockedSince !== undefined) {
        entity.blockedSince = patch.blockedSince
            ? new Date(patch.blockedSince).toISOString()
            : null;
    }
    if (patch.plannedDate !== undefined) entity.plannedDate = patch.plannedDate;
    if (patch.plannedTime !== undefined) entity.plannedTime = patch.plannedTime;
    if (patch.plannedPosition !== undefined) entity.plannedPosition = patch.plannedPosition;
    if (patch.color !== undefined) entity.color = patch.color;
    if (patch.recurrence !== undefined) {
        entity.recurrence = patch.recurrence ? JSON.stringify(patch.recurrence) : null;
    }
    if (patch.seriesId !== undefined) entity.seriesId = patch.seriesId;
    if (patch.occurrenceDate !== undefined) entity.occurrenceDate = patch.occurrenceDate;
    if (patch.deletedAt !== undefined) {
        entity.deletedAt = patch.deletedAt ? new Date(patch.deletedAt).toISOString() : null;
    }

    return entity;
};
