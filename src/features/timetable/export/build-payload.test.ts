import { describe, expect, it } from 'vitest';
import { buildTimetablePdfPayload } from './build-payload';
import type { TimetablePdfLabels } from './types';

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 2, 12, 0, 0);

const labels: TimetablePdfLabels = {
  title: 'Timetable Report',
  generatedAt: 'Generated',
  period: 'Time period',
  view: 'Timetable View',
  filters: 'Filters',
  summaryByCategory: 'Time Summary by Category',
  category: 'Category',
  totalTime: 'Total Time',
  total: 'Total',
  detailedTimetable: 'Detailed Timetable',
  task: 'Task',
  user: 'User',
  startTime: 'Start Time',
  endTime: 'End Time',
  duration: 'Duration',
  grandTotal: 'Grand Total',
  unknownTask: 'Unknown Task',
  uncategorized: 'Uncategorized',
  unassigned: 'Unassigned',
  running: 'Running',
  noEntries: 'No timer data matches the selected filters.',
  pageOf: 'Page {page} of {total}',
  entryCount: '{count} entries',
  urgent: 'Urgent',
  highImpact: 'High Impact',
  incidentOnDelivery: 'Incident on Delivery',
  sprintTarget: 'Sprint Target',
};

const tasks = {
  project: { id: 'project', title: 'Consulting MdS-NE', parentId: null, category: 'Consulting', userId: 'user-1' },
  child: { id: 'child', title: 'Consulting Salaires', parentId: 'project', category: 'Consulting', userId: 'user-1' },
  other: { id: 'other', title: 'Internal', parentId: null, category: 'Admin', userId: null },
};

const entries = [
  { taskId: 'child', taskTitle: 'Consulting Salaires', taskCategory: 'Consulting', taskParentId: 'project', index: 0, startTime: NOW - 5 * HOUR, endTime: NOW - 3 * HOUR },
  { taskId: 'project', taskTitle: 'Consulting MdS-NE', taskCategory: 'Consulting', taskParentId: undefined, index: 0, startTime: NOW - 4 * HOUR, endTime: NOW - 2 * HOUR },
  { taskId: 'other', taskTitle: 'Internal', taskCategory: 'Admin', taskParentId: undefined, index: 0, startTime: NOW - 1 * HOUR, endTime: 0 },
];

const baseOptions = {
  title: labels.title,
  generatedAt: NOW,
  timezone: 'Europe/Zurich',
  view: 'categorical' as const,
  viewLabel: 'Categorical',
  rangeLabel: 'Year to Date',
  filters: [{ label: 'Projects', value: 'Consulting MdS-NE' }],
  entries,
  taskMap: tasks,
  userNames: { 'user-1': 'Matthieu Borgognon' },
  labels,
  filenameBase: 'p3fo-timetable-consulting-mds-ne-year-to-date',
};

describe('buildTimetablePdfPayload', () => {
  it('groups the filtered entries and sums each category', () => {
    const payload = buildTimetablePdfPayload(baseOptions);

    expect(payload.rows.map((row) => row.type)).toEqual([
      'group-header',
      'entry',
      'entry',
      'group-header',
      'entry',
    ]);
    expect(payload.totalTime).toBe(5 * HOUR);
    expect(payload.categoryTotals).toEqual([
      { category: 'Consulting', totalTime: 4 * HOUR },
      { category: 'Admin', totalTime: 1 * HOUR },
    ]);
    expect(payload.chronologicalEntries.map((entry) => entry.taskId)).toEqual(['other', 'project', 'child']);
  });

  it('resolves user labels and falls back to unassigned tasks', () => {
    const payload = buildTimetablePdfPayload(baseOptions);

    expect(payload.chronologicalEntries.find((entry) => entry.taskId === 'project')?.userLabel).toBe('Matthieu Borgognon');
    expect(payload.chronologicalEntries.find((entry) => entry.taskId === 'other')?.userLabel).toBe('Unassigned');
  });

  it('counts a running entry up to the report generation time', () => {
    const payload = buildTimetablePdfPayload(baseOptions);
    const running = payload.chronologicalEntries.find((entry) => entry.taskId === 'other');

    expect(running?.endTime).toBe(0);
    expect(payload.totalTime).toBe(5 * HOUR);
  });

  it('keeps the selected view and filter summary in the payload', () => {
    const payload = buildTimetablePdfPayload({ ...baseOptions, view: 'chronological', viewLabel: 'Chronological' });

    expect(payload.view).toBe('chronological');
    expect(payload.viewLabel).toBe('Chronological');
    expect(payload.filters).toEqual([{ label: 'Projects', value: 'Consulting MdS-NE' }]);
    expect(payload.filenameBase).toBe('p3fo-timetable-consulting-mds-ne-year-to-date');
  });
});
