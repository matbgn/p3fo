import { buildCategoricalRows } from '@/utils/timetableGrouping';
import type {
  TimetablePdfEntry,
  TimetablePdfLabels,
  TimetablePdfPayload,
  TimetablePdfTask,
  TimetablePdfView,
} from './types';

export interface TimetablePdfEntryInput {
  taskId: string;
  taskTitle: string;
  taskCategory?: string;
  taskParentId?: string;
  index: number;
  startTime: number;
  endTime: number;
}

export interface TimetablePdfTaskInput {
  id: string;
  title: string;
  parentId?: string | null;
  category?: string;
  userId?: string;
  urgent?: boolean;
  impact?: boolean;
  majorIncident?: boolean;
  sprintTarget?: boolean;
}

export interface BuildTimetablePdfPayloadOptions {
  title: string;
  generatedAt: number;
  timezone: string;
  view: TimetablePdfView;
  viewLabel: string;
  rangeLabel: string;
  filters: TimetablePdfPayload['filters'];
  entries: TimetablePdfEntryInput[];
  taskMap: Record<string, TimetablePdfTaskInput>;
  userNames: Record<string, string>;
  labels: TimetablePdfLabels;
  filenameBase: string;
}

const entryDuration = (entry: TimetablePdfEntry, now: number): number =>
  entry.endTime > 0 ? entry.endTime - entry.startTime : now - entry.startTime;

const toPdfTask = (task: TimetablePdfTaskInput): TimetablePdfTask => ({
  id: task.id,
  title: task.title,
  parentId: task.parentId,
  category: task.category,
  userId: task.userId,
  urgent: task.urgent,
  impact: task.impact,
  majorIncident: task.majorIncident,
  sprintTarget: task.sprintTarget,
});

export const buildTimetablePdfPayload = (
  options: BuildTimetablePdfPayloadOptions,
): TimetablePdfPayload => {
  const taskMap: Record<string, TimetablePdfTask> = {};
  for (const task of Object.values(options.taskMap)) {
    taskMap[task.id] = toPdfTask(task);
  }

  const entries: TimetablePdfEntry[] = options.entries.map((entry) => {
    const task = taskMap[entry.taskId];
    const userLabel = task?.userId
      ? options.userNames[task.userId] || task.userId
      : options.labels.unassigned;

    return {
      taskId: entry.taskId,
      index: entry.index,
      startTime: entry.startTime,
      endTime: entry.endTime,
      taskTitle: entry.taskTitle,
      taskCategory: entry.taskCategory ?? task?.category,
      taskParentId: entry.taskParentId ?? task?.parentId ?? undefined,
      userLabel,
      urgent: task?.urgent,
      impact: task?.impact,
      majorIncident: task?.majorIncident,
      sprintTarget: task?.sprintTarget,
    };
  });

  const entriesByTopParentTask = entries.reduce((acc, entry) => {
    let topLevelParentId = entry.taskId;
    let currentTask = taskMap[entry.taskId];
    const visited = new Set<string>();

    while (currentTask && currentTask.parentId && !visited.has(currentTask.id)) {
      visited.add(currentTask.id);
      topLevelParentId = currentTask.parentId;
      currentTask = taskMap[currentTask.parentId];
    }

    if (!acc[topLevelParentId]) {
      acc[topLevelParentId] = [];
    }
    acc[topLevelParentId].push(entry);
    return acc;
  }, {} as Record<string, TimetablePdfEntry[]>);

  const rows = buildCategoricalRows(entriesByTopParentTask, taskMap);
  const chronologicalEntries = [...entries].sort((a, b) => b.startTime - a.startTime);

  const totalsByCategory = new Map<string, number>();
  let totalTime = 0;
  for (const entry of entries) {
    const category = entry.taskCategory || options.labels.uncategorized;
    const duration = entryDuration(entry, options.generatedAt);
    totalsByCategory.set(category, (totalsByCategory.get(category) || 0) + duration);
    totalTime += duration;
  }

  const categoryTotals = Array.from(totalsByCategory.entries())
    .map(([category, categoryTotal]) => ({ category, totalTime: categoryTotal }));

  return {
    title: options.title,
    generatedAt: options.generatedAt,
    timezone: options.timezone,
    view: options.view,
    viewLabel: options.viewLabel,
    rangeLabel: options.rangeLabel,
    filters: options.filters,
    categoryTotals,
    totalTime,
    rows,
    chronologicalEntries,
    taskMap,
    labels: options.labels,
    filenameBase: options.filenameBase,
  };
};
