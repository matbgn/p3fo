import { describe, expect, it } from 'vitest';
import {
  adjustSeriesForAnchorMove,
  dueDateForOccurrence,
  expandSeriesForRange,
  filterWorkflowTasks,
  firstRuleDate,
  isOccurrence,
  isOccurrenceDate,
  isSeriesTemplate,
  matchesRule,
  nextOccurrenceDate,
  normalizeRecurrence,
  occurrenceId,
  parseOccurrenceId,
  parseStoredRecurrence,
  repairDateKey,
  ruleSummary,
} from './engine';
import type { Task } from '@/hooks/useTasks';

function makeSeries(overrides: Partial<Task> = {}): Task {
  return {
    id: 'series-1',
    title: 'Weekly review',
    createdAt: 0,
    triageStatus: 'Ready',
    timer: [],
    difficulty: 1,
    plannedDate: '2026-03-02',
    plannedTime: null,
    recurrence: { type: 'weekly', weekdays: [1] },
    ...overrides,
  };
}

function makeException(date: string, overrides: Partial<Task> = {}): Task {
  return {
    id: occurrenceId('series-1', date),
    title: 'Weekly review',
    createdAt: 0,
    triageStatus: 'Ready',
    timer: [],
    difficulty: 1,
    plannedDate: date,
    plannedTime: null,
    recurrence: null,
    seriesId: 'series-1',
    occurrenceDate: date,
    ...overrides,
  };
}

describe('recurrence rules', () => {
  it('matches weekly rules on ISO weekdays', () => {
    const rule = { type: 'weekly' as const, weekdays: [1, 3] };
    expect(matchesRule(rule, '2026-03-02', '2026-03-02')).toBe(true);
    expect(matchesRule(rule, '2026-03-02', '2026-03-03')).toBe(false);
    expect(matchesRule(rule, '2026-03-02', '2026-03-04')).toBe(true);
  });

  it('matches daily every N from the anchor', () => {
    const rule = { type: 'daily' as const, every: 2 };
    expect(matchesRule(rule, '2026-03-02', '2026-03-02')).toBe(true);
    expect(matchesRule(rule, '2026-03-02', '2026-03-03')).toBe(false);
    expect(matchesRule(rule, '2026-03-02', '2026-03-04')).toBe(true);
    expect(matchesRule(rule, '2026-03-02', '2026-03-01')).toBe(false);
  });

  it('clamps monthly rules to the last day of short months', () => {
    const rule = { type: 'monthly' as const, day: 31 };
    expect(matchesRule(rule, '2026-01-31', '2026-02-28')).toBe(true);
    expect(matchesRule(rule, '2026-01-31', '2026-03-31')).toBe(true);
  });

  it('normalizes weekdays and rejects invalid rules', () => {
    expect(normalizeRecurrence({ type: 'weekly', weekdays: [3, 1, 3] }, '2026-03-02')).toEqual({
      type: 'weekly',
      weekdays: [1, 3],
    });
    expect(() => normalizeRecurrence({ type: 'daily', every: 0 }, '2026-03-02')).toThrow();
    expect(() => normalizeRecurrence({ type: 'monthly', day: 32 }, '2026-03-02')).toThrow();
  });

  it('finds the first matching date', () => {
    expect(firstRuleDate({ type: 'weekly', weekdays: [3] }, '2026-03-02')).toBe('2026-03-04');
    expect(firstRuleDate({ type: 'daily', every: 1, until: '2026-03-01' }, '2026-03-02')).toBeNull();
  });

  it('finds the next occurrence without re-basing daily rules to the search start', () => {
    const series = {
      plannedDate: '2026-03-02',
      triageStatus: 'Ready' as const,
      recurrence: { type: 'daily' as const, every: 3 },
    };

    // Mar 2 + 3 days = Mar 5, + 3 days = Mar 8; Mar 6 is not an occurrence.
    expect(nextOccurrenceDate(series, '2026-03-06')).toBe('2026-03-08');
    expect(nextOccurrenceDate(series, '2026-03-02')).toBe('2026-03-02');
  });

  it('preserves the due time for generated occurrences', () => {
    const due = new Date(2026, 2, 2, 17, 0).getTime();
    const series = makeSeries({ dueDate: due, recurrence: { type: 'weekly', weekdays: [1] } });

    expect(dueDateForOccurrence(series, '2026-03-09')).toBe(new Date(2026, 2, 9, 17, 0).getTime());
  });

  it('rejects malformed stored recurrence values', () => {
    expect(parseStoredRecurrence('not json')).toBeNull();
    expect(parseStoredRecurrence('{"type":"weekly"}')).toBeNull();
    // A shape-invalid `until` stays a plain, visible task (pre-existing behaviour)
    // instead of becoming a recurring series with an unusable bound.
    expect(parseStoredRecurrence('{"type":"daily","every":1,"until":"2026-2-3"}')).toBeNull();
    expect(parseStoredRecurrence('{"type":"daily","every":1,"until":"2026-02-30T00:00:00Z"}')).toBeNull();
    expect(parseStoredRecurrence('{"type":"weekly","weekdays":[3,1,3]}')).toEqual({
      type: 'weekly',
      weekdays: [1, 3],
    });
  });

  it('repairs a shape-valid but impossible until instead of dropping the rule', () => {
    // Legacy rows could store an impossible end day; the series must survive.
    expect(parseStoredRecurrence('{"type":"daily","every":1,"until":"2026-02-30"}')).toEqual({
      type: 'daily',
      every: 1,
      until: '2026-02-28',
    });
    expect(parseStoredRecurrence('{"type":"daily","every":1,"until":"2026-04-31"}')).toEqual({
      type: 'daily',
      every: 1,
      until: '2026-04-30',
    });
  });

  it('preserves an until it cannot repair instead of dropping the end date', () => {
    // An out-of-range month cannot be clamped. Dropping `until` would silently
    // turn a bounded series into an unbounded one on the next unrelated save.
    expect(parseStoredRecurrence('{"type":"daily","every":1,"until":"2026-13-01"}')).toEqual({
      type: 'daily',
      every: 1,
      until: '2026-13-01',
    });
    expect(parseStoredRecurrence('{"type":"weekly","weekdays":[1],"until":"2026-13-01"}')).toEqual({
      type: 'weekly',
      weekdays: [1],
      until: '2026-13-01',
    });
  });

  it('clamps impossible date keys and leaves real keys untouched', () => {
    expect(repairDateKey('2026-03-15')).toBe('2026-03-15');
    expect(repairDateKey('2026-02-30')).toBe('2026-02-28');
    expect(repairDateKey('2024-02-30')).toBe('2024-02-29');
    expect(repairDateKey('2026-04-31')).toBe('2026-04-30');
    expect(repairDateKey('not-a-date')).toBeNull();
    expect(repairDateKey('2026-13-01')).toBeNull();
  });
});

describe('recurrence expansion', () => {
  it('generates virtual occurrences and skips the anchor duplicate', () => {
    const series = makeSeries();
    const items = expandSeriesForRange(series, [], '2026-03-02', '2026-03-15');
    expect(items.map((item) => item.plannedDate)).toEqual([
      '2026-03-02',
      '2026-03-09',
    ]);
    expect(items[0].id).toBe(occurrenceId('series-1', '2026-03-02'));
  });

  it('uses an exception instead of the generated occurrence', () => {
    const exception = makeException('2026-03-09', { plannedDate: '2026-03-10', title: 'Moved review' });
    const items = expandSeriesForRange(makeSeries(), [exception], '2026-03-09', '2026-03-09');
    expect(items).toEqual([]);
  });

  it('keeps the regular occurrence when an exception is moved onto the same date', () => {
    const series = makeSeries({ plannedDate: '2026-03-02', recurrence: { type: 'daily', every: 1 } });
    const exception = makeException('2026-03-05', { plannedDate: '2026-03-06', title: 'Moved review' });

    const items = expandSeriesForRange(series, [exception], '2026-03-06', '2026-03-06');

    expect(items.map((item) => item.plannedDate)).toEqual(['2026-03-06', '2026-03-06']);
    expect(items.some((item) => item.id === occurrenceId('series-1', '2026-03-06'))).toBe(true);
    expect(items.some((item) => item.id === occurrenceId('series-1', '2026-03-05'))).toBe(true);
  });

  it('hides a deleted occurrence', () => {
    const tombstone = makeException('2026-03-09', { deletedAt: 1 });
    const items = expandSeriesForRange(makeSeries(), [tombstone], '2026-03-09', '2026-03-09');
    expect(items).toEqual([]);
  });

  it('does not expand a series before its anchor', () => {
    const items = expandSeriesForRange(makeSeries(), [], '2026-02-01', '2026-03-01');
    expect(items).toEqual([]);
  });

  it('returns no occurrences for malformed date keys instead of looping forever', () => {
    expect(expandSeriesForRange(makeSeries(), [], 'NaN-NaN-NaN', '2026-03-15')).toEqual([]);
    expect(expandSeriesForRange(makeSeries(), [], '2026-03-02', 'NaN-NaN-NaN')).toEqual([]);
  });

  it('keeps expanding when a legacy stored until cannot be repaired', () => {
    // parseStoredRecurrence preserves an unrepairable `until` so a later save
    // does not drop it, but that value must not make the whole series vanish.
    const recurrence = parseStoredRecurrence('{"type":"daily","every":1,"until":"2026-13-01"}');
    const series = makeSeries({ plannedDate: '2026-03-02', recurrence });

    const items = expandSeriesForRange(series, [], '2026-03-02', '2026-03-04');
    expect(items.map((item) => item.plannedDate)).toEqual([
      '2026-03-02',
      '2026-03-03',
      '2026-03-04',
    ]);
    expect(isOccurrenceDate(series, '2026-03-09')).toBe(true);
  });
});

describe('series anchor moves', () => {
  it('clears the rule when the anchor is cleared', () => {
    const dueDate = new Date(2026, 2, 2, 17, 0, 0, 0).getTime();

    const adjusted = adjustSeriesForAnchorMove(
      makeSeries({ dueDate }),
      { type: 'weekly', weekdays: [1] },
      null,
    );

    expect(adjusted.recurrence).toBeNull();
    expect(adjusted.dueDate).toBe(dueDate);
  });

  it('shifts the end date and deadline by the anchor delta', () => {
    const dueDate = new Date(2026, 2, 2, 17, 0, 0, 0).getTime();

    const adjusted = adjustSeriesForAnchorMove(
      makeSeries({ plannedDate: '2026-03-02', dueDate }),
      { type: 'weekly', weekdays: [1], until: '2026-03-30' },
      '2026-03-16',
    );

    expect(adjusted.recurrence).toEqual({ type: 'weekly', weekdays: [1], until: '2026-04-13' });
    expect(adjusted.dueDate).toBe(new Date(2026, 2, 16, 17, 0, 0, 0).getTime());
  });

  it('extends a stored end date that would fall before the new anchor', () => {
    const adjusted = adjustSeriesForAnchorMove(
      makeSeries({ plannedDate: null }),
      { type: 'daily', every: 1, until: '2026-03-05' },
      '2026-03-10',
    );

    expect(adjusted.recurrence).toEqual({ type: 'daily', every: 1, until: '2026-03-10' });
  });
});

describe('recurrence classification', () => {
  it('distinguishes series templates from exceptions', () => {
    expect(isSeriesTemplate(makeSeries())).toBe(true);
    expect(isSeriesTemplate(makeException('2026-03-02'))).toBe(false);
    expect(isOccurrence(makeException('2026-03-02'))).toBe(true);
    expect(isOccurrence(makeSeries())).toBe(false);
  });

  it('stops expanding a Done series template without exposing it as a task', () => {
    const doneSeries = makeSeries({ triageStatus: 'Done' });

    expect(isSeriesTemplate(doneSeries)).toBe(true);
    expect(filterWorkflowTasks([doneSeries])).toEqual([]);
    expect(expandSeriesForRange(doneSeries, [], '2026-03-01', '2026-03-31')).toEqual([]);
    expect(nextOccurrenceDate(doneSeries, '2026-03-01')).toBeNull();
  });

  it('hides templates and their descendants from workflow views', () => {
    const series = makeSeries({ id: 'series-1' });
    const child = { ...makeSeries(), id: 'child-1', parentId: 'series-1', recurrence: null } as Task;
    const visible = { ...makeSeries(), id: 'plain-1', recurrence: null } as Task;

    expect(filterWorkflowTasks([series, child, visible]).map((task) => task.id)).toEqual(['plain-1']);
  });

  it('hides descendants of deleted tasks from workflow views', () => {
    const deleted = makeException('2026-03-02', { deletedAt: 1 });
    const child = { ...makeSeries(), id: 'child-deleted', parentId: deleted.id, recurrence: null } as Task;
    const visible = { ...makeSeries(), id: 'plain-visible', recurrence: null } as Task;

    expect(filterWorkflowTasks([deleted, child, visible]).map((task) => task.id)).toEqual(['plain-visible']);
  });

  it('summarizes rules', () => {
    expect(ruleSummary({ type: 'daily', every: 1 })).toBe('Every day');
    expect(ruleSummary({ type: 'weekly', weekdays: [1, 3] })).toBe('Every Mon, Wed');
    expect(ruleSummary(null)).toBe('Does not repeat');
  });
});

describe('occurrence id parsing and validation', () => {
  it('splits a series id from its date suffix', () => {
    expect(parseOccurrenceId('series-1:2026-03-02')).toEqual({
      seriesId: 'series-1',
      date: '2026-03-02',
    });
    expect(parseOccurrenceId('series-1')).toBeNull();
    expect(parseOccurrenceId('series-1:not-a-date')).toBeNull();
    expect(parseOccurrenceId(':2026-03-02')).toBeNull();
    // Shape-valid but impossible calendar dates must not be treated as real.
    expect(parseOccurrenceId('series-1:2026-02-30')).toBeNull();
    expect(parseOccurrenceId('series-1:2026-04-31')).toBeNull();
  });

  it('accepts only dates the series actually occurs on', () => {
    const series = makeSeries();

    expect(isOccurrenceDate(series, '2026-03-02')).toBe(true);
    expect(isOccurrenceDate(series, '2026-03-09')).toBe(true);
    // Before the anchor, even though the weekday matches.
    expect(isOccurrenceDate(series, '2026-02-23')).toBe(false);
    // On/after the anchor but not on the rule.
    expect(isOccurrenceDate(series, '2026-03-03')).toBe(false);
    expect(isOccurrenceDate(series, 'not-a-date')).toBe(false);
  });

  it('rejects dates past the rule end date', () => {
    const series = makeSeries({
      recurrence: { type: 'weekly', weekdays: [1], until: '2026-03-16' },
    });

    expect(isOccurrenceDate(series, '2026-03-16')).toBe(true);
    expect(isOccurrenceDate(series, '2026-03-23')).toBe(false);
  });

  it('rejects shape-valid but impossible calendar dates', () => {
    const monthly = makeSeries({
      plannedDate: '2026-03-31',
      recurrence: { type: 'monthly', day: 31 },
    });
    // `Date.UTC(2026, 3, 31)` rolls over to 2026-05-01, which used to match a
    // day-31 rule and persist a phantom occurrence.
    expect(isOccurrenceDate(monthly, '2026-04-31')).toBe(false);
    expect(isOccurrenceDate(monthly, '2026-05-31')).toBe(true);

    const daily = makeSeries({
      plannedDate: '2026-04-01',
      recurrence: { type: 'daily', every: 1 },
    });
    expect(isOccurrenceDate(daily, '2026-02-30')).toBe(false);
    expect(isOccurrenceDate(daily, '2026-04-10')).toBe(true);
  });

  it('rejects dates for a finished or deleted series', () => {
    const done = makeSeries({ triageStatus: 'Done' });
    expect(isOccurrenceDate(done, '2026-03-09')).toBe(false);

    const deleted = makeSeries({ deletedAt: 1 });
    expect(isOccurrenceDate(deleted, '2026-03-09')).toBe(false);
  });
});
