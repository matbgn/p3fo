import type { CategoricalRow } from '@/utils/timetableGrouping';

export type TimetablePdfView = 'categorical' | 'chronological';

export interface TimetablePdfTask {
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

export interface TimetablePdfEntry {
  taskId: string;
  index: number;
  startTime: number;
  endTime: number;
  taskTitle: string;
  taskCategory?: string;
  taskParentId?: string;
  userLabel?: string;
  urgent?: boolean;
  impact?: boolean;
  majorIncident?: boolean;
  sprintTarget?: boolean;
}

export type TimetablePdfRow = CategoricalRow<TimetablePdfEntry, TimetablePdfTask>;

export interface TimetablePdfFilter {
  label: string;
  value: string;
}

export interface TimetablePdfLabels {
  title: string;
  generatedAt: string;
  period: string;
  view: string;
  filters: string;
  summaryByCategory: string;
  category: string;
  totalTime: string;
  total: string;
  detailedTimetable: string;
  task: string;
  user: string;
  startTime: string;
  endTime: string;
  duration: string;
  grandTotal: string;
  unknownTask: string;
  uncategorized: string;
  unassigned: string;
  running: string;
  noEntries: string;
  pageOf: string;
  entryCount: string;
  urgent: string;
  highImpact: string;
  incidentOnDelivery: string;
  sprintTarget: string;
}

export interface TimetablePdfPayload {
  title: string;
  generatedAt: number;
  timezone: string;
  view: TimetablePdfView;
  viewLabel: string;
  rangeLabel: string;
  filters: TimetablePdfFilter[];
  categoryTotals: Array<{ category: string; totalTime: number }>;
  totalTime: number;
  rows: TimetablePdfRow[];
  chronologicalEntries: TimetablePdfEntry[];
  taskMap: Record<string, TimetablePdfTask>;
  labels: TimetablePdfLabels;
  filenameBase: string;
}
