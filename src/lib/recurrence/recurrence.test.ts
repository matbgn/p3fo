import { describe, expect, it } from 'vitest';
import {
  adjustSeriesForAnchorMove,
  completionPending,
  completionNextAfterPending,
  countsFromCompletion,
  doneTaskRecurrenceConversion,
  dueDateForOccurrence,
  expandSeriesForRange,
  filterWorkflowTasks,
  firstRuleDate,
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
import {
  collectCloneableDescendants,
  collectLiveDescendants,
  doneRecurrenceSubtaskPlan,
  isOwnedOccurrence,
  isSeriesStopTransition,
  planDoneRecurrenceSubtaskSplit,
  resolveDoneRecurrenceAnchor,
  resolveDoneRecurrenceCompletion,
  subtaskCopyId,
} from './done-series';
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
  });

  it('stops expanding a Done series template without exposing it as a task', () => {
    const doneSeries = makeSeries({ triageStatus: 'Done' });

    expect(isSeriesTemplate(doneSeries)).toBe(true);
    expect(filterWorkflowTasks([doneSeries])).toEqual([]);
    expect(expandSeriesForRange(doneSeries, [], '2026-03-01', '2026-03-31')).toEqual([]);
    expect(nextOccurrenceDate(doneSeries, '2026-03-01')).toBeNull();
  });

  it('stops expanding a Dropped or Archived series template', () => {
    for (const triageStatus of ['Dropped', 'Archived'] as const) {
      const terminalSeries = makeSeries({ triageStatus });

      expect(expandSeriesForRange(terminalSeries, [], '2026-03-01', '2026-03-31')).toEqual([]);
      expect(isOccurrenceDate(terminalSeries, '2026-03-02')).toBe(false);
      expect(nextOccurrenceDate(terminalSeries, '2026-03-01')).toBeNull();
    }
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

describe('repeat after completion', () => {
  const EVERY_21 = { type: 'afterCompletion' as const, every: 21 };

  function localNoon(key: string): number {
    const [year, month, day] = key.split('-').map(Number);
    return new Date(year, month - 1, day, 12, 0, 0, 0).getTime();
  }

  function completionSeries(overrides: Partial<Task> = {}): Task {
    return makeSeries({
      id: 'haircut',
      title: 'Haircut',
      plannedDate: '2026-12-19',
      recurrence: EVERY_21,
      ...overrides,
    });
  }

  function cut(
    occurrenceDate: string,
    doneOn: string | null,
    overrides: Partial<Task> = {},
  ): Task {
    return makeException(occurrenceDate, {
      id: occurrenceId('haircut', occurrenceDate),
      plannedDate: occurrenceDate,
      seriesId: 'haircut',
      occurrenceDate,
      triageStatus: doneOn ? 'Done' : 'Ready',
      completedAt: doneOn ? localNoon(doneOn) : undefined,
      ...overrides,
    });
  }

  function pendingDate(series: Task, exceptions: Task[]): string | null {
    const pending = completionPending(series, exceptions);
    return pending ? pending.task.plannedDate ?? pending.occurrenceDate : null;
  }

  it('normalizes and parses a completion rule only', () => {
    const rule = normalizeRecurrence(EVERY_21, '2026-12-19');
    expect(rule).toEqual(EVERY_21);
    expect(countsFromCompletion(rule)).toBe(true);
    expect(parseStoredRecurrence('{"type":"afterCompletion","every":21}')).toEqual(EVERY_21);
    // Older readers reject this unknown type, and the retired `from` encoding
    // must never be silently reinterpreted as a scheduled daily series.
    expect(
      parseStoredRecurrence('{"type":"daily","every":21,"from":"completion"}'),
    ).toBeNull();
    expect(() =>
      normalizeRecurrence(
        { type: 'daily', every: 21, from: 'completion' } as unknown as ReturnType<
          typeof normalizeRecurrence
        >,
        '2026-12-19',
      ),
    ).toThrow(/from/);
    expect(ruleSummary(EVERY_21)).toBe('Every 21 days after completion');
    expect(ruleSummary({ type: 'afterCompletion', every: 1 })).toBe(
      'Every day after completion',
    );
  });

  it('first pending is the series anchor', () => {
    const series = completionSeries();
    expect(completionPending(series, [])).toMatchObject({
      kind: 'occurrence',
      occurrenceDate: '2026-12-19',
    });
    expect(pendingDate(series, [])).toBe('2026-12-19');
  });

  it('counts from the day a task was completed, late or early', () => {
    const series = completionSeries();
    expect(pendingDate(series, [cut('2026-12-19', '2026-12-28')])).toBe('2027-01-18');
    expect(pendingDate(series, [cut('2026-12-19', '2026-12-15')])).toBe('2027-01-05');
  });

  it('can produce the next date before the series anchor when done early', () => {
    const series = completionSeries({
      plannedDate: '2027-01-01',
      recurrence: { type: 'afterCompletion', every: 2 },
    });
    expect(pendingDate(series, [cut('2027-01-01', '2026-12-28')])).toBe('2026-12-30');
    const items = expandSeriesForRange(series, [cut('2027-01-01', '2026-12-28')], '2026-12-28', '2026-12-30');
    expect(items.map((item) => item.plannedDate)).toEqual(['2026-12-30']);
  });

  it('skips a date already used by an exception', () => {
    const series = completionSeries({ plannedDate: '2027-01-18' });
    expect(pendingDate(series, [cut('2027-01-18', '2026-12-28')])).toBe('2027-01-19');
  });

  it('stops after the first occurrence when until equals the anchor', () => {
    const series = completionSeries({
      plannedDate: '2027-01-01',
      recurrence: { type: 'afterCompletion', every: 2, until: '2027-01-01' },
    });
    expect(pendingDate(series, [])).toBe('2027-01-01');
    expect(pendingDate(series, [cut('2027-01-01', '2026-12-28')])).toBeNull();
  });

  it('returns to the pending date on un-complete', () => {
    const series = completionSeries();
    const done = cut('2026-12-19', '2026-12-28');
    expect(pendingDate(series, [done])).toBe('2027-01-18');
    expect(pendingDate(series, [{ ...done, triageStatus: 'Ready', completedAt: undefined }])).toBe(
      '2026-12-19',
    );
  });

  it('advances past a skipped occurrence from its own date', () => {
    const series = completionSeries();
    const skipped = cut('2026-12-19', null, { triageStatus: 'Dropped', deletedAt: 1 });
    expect(pendingDate(series, [skipped])).toBe('2027-01-09');
  });

  it('keeps a deleted done occurrence counting from the day it was done', () => {
    const series = completionSeries();
    const deletedDone = cut('2026-12-19', '2026-12-28', { deletedAt: 1 });
    expect(pendingDate(series, [deletedDone])).toBe('2027-01-18');
  });

  it('returns a moved pending exception at its own date', () => {
    const series = completionSeries();
    const moved = cut('2026-12-19', null, { plannedDate: '2026-12-30' });
    const pending = completionPending(series, [moved]);
    expect(pending?.kind).toBe('exception');
    expect(pending?.task.plannedDate).toBe('2026-12-30');
  });

  it('picks the earliest occurrence date among several undone exceptions', () => {
    const series = completionSeries();
    const second = cut('2027-01-18', null, { plannedDate: '2027-01-20' });
    const first = cut('2026-12-19', null);
    expect(completionPending(series, [second, first])?.task.id).toBe(first.id);
  });

  it('ends before the next date when until is earlier', () => {
    const series = completionSeries({
      recurrence: { type: 'afterCompletion', every: 21, until: '2027-01-17' },
    });
    expect(pendingDate(series, [cut('2026-12-19', '2026-12-28')])).toBeNull();
  });

  it('uses the newest duplicate exception row', () => {
    const series = completionSeries();
    const older = cut('2026-12-19', null, { updatedAt: 1 });
    const newer = cut('2026-12-19', '2026-12-28', { updatedAt: 2 });
    expect(pendingDate(series, [older, newer])).toBe('2027-01-18');
    expect(pendingDate(series, [newer, older])).toBe('2027-01-18');
  });

  it('accepts only the pending date for materialisation', () => {
    const series = completionSeries();
    const done = cut('2026-12-19', '2026-12-28');
    expect(isOccurrenceDate(series, '2026-12-19', [done])).toBe(false);
    expect(isOccurrenceDate(series, '2027-01-18', [done])).toBe(true);
    expect(isOccurrenceDate(series, '2027-02-08', [done])).toBe(false);
  });

  it('shows the pending occurrence in its range and projects later dates when asked', () => {
    const series = completionSeries();
    const pendingOnly = expandSeriesForRange(series, [], '2026-12-01', '2027-02-28');
    expect(pendingOnly.map((item) => item.plannedDate)).toEqual(['2026-12-19']);
    expect(pendingOnly[0].projected).toBeUndefined();

    const projected = expandSeriesForRange(series, [], '2026-12-28', '2027-02-28', {
      projectFrom: '2026-12-28',
    });
    expect(projected.map((item) => item.plannedDate)).toEqual([
      '2027-01-09',
      '2027-01-30',
      '2027-02-20',
    ]);
    expect(projected.every((item) => item.projected === true)).toBe(true);
    expect(projected[0].pendingId).toBe(occurrenceId('haircut', '2026-12-19'));
  });

  it('shows an overdue pending occurrence on today when a today key is given', () => {
    const series = completionSeries();
    const items = expandSeriesForRange(series, [], '2026-12-28', '2027-01-03', {
      today: '2026-12-28',
    });
    expect(items).toHaveLength(1);
    expect(items[0].plannedDate).toBe('2026-12-28');
    expect(items[0].occurrenceDate).toBe('2026-12-19');
  });

  it('shows an overdue pending exception on today when a today key is given', () => {
    const series = completionSeries();
    const pendingException = cut('2026-12-19', null);
    const items = expandSeriesForRange(
      series,
      [pendingException],
      '2026-12-28',
      '2027-01-03',
      { today: '2026-12-28' },
    );
    expect(items.map((item) => item.plannedDate)).toEqual(['2026-12-28']);
    expect(items[0].id).toBe(pendingException.id);
    expect(items[0].occurrenceDate).toBe('2026-12-19');
  });

  it('leaves a pending exception moved to Unscheduled out of day columns', () => {
    const series = completionSeries();
    const unscheduled = cut('2026-12-19', null, { plannedDate: null });
    const items = expandSeriesForRange(
      series,
      [unscheduled],
      '2026-12-28',
      '2027-01-03',
      { today: '2026-12-28' },
    );
    expect(items.find((item) => item.id === unscheduled.id)).toBeUndefined();
  });

  it('does not let an unscheduled pending exception stale date hide projections', () => {
    const series = completionSeries({
      plannedDate: '2027-01-18',
      recurrence: { type: 'afterCompletion', every: 7 },
    });
    const today = '2026-12-28';
    const unscheduled = cut('2027-01-18', null, { plannedDate: null });
    const items = expandSeriesForRange(
      series,
      [unscheduled],
      today,
      '2027-01-31',
      { today, projectFrom: today },
    );
    expect(completionNextAfterPending(series, [unscheduled], today)).toBe('2027-01-04');
    expect(items.map((item) => item.plannedDate)).toEqual([
      '2027-01-04',
      '2027-01-11',
      '2027-01-25',
    ]);
    expect(items.every((item) => item.projected === true)).toBe(true);
  });

  it('anchors overdue projections on today and never duplicates the pending day', () => {
    const series = completionSeries();
    const items = expandSeriesForRange(series, [], '2026-12-28', '2027-02-28', {
      today: '2026-12-28',
      projectFrom: '2026-12-28',
    });
    expect(items.map((item) => item.plannedDate)).toEqual([
      '2026-12-28',
      '2027-01-18',
      '2027-02-08',
    ]);
    expect(items[0].projected).toBeUndefined();
    expect(items.slice(1).every((item) => item.projected === true)).toBe(true);
    expect(items[1].plannedDate).toBe(completionNextAfterPending(series, [], '2026-12-28'));

    const daily = completionSeries({
      recurrence: { type: 'afterCompletion', every: 1 },
    });
    const dailyItems = expandSeriesForRange(daily, [], '2026-12-28', '2026-12-31', {
      today: '2026-12-28',
      projectFrom: '2026-12-28',
    });
    expect(dailyItems.map((item) => item.plannedDate)).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
    ]);
  });

  it('resolves the next occurrence from exception history', () => {
    const series = completionSeries();
    const done = cut('2026-12-19', '2026-12-28');
    expect(nextOccurrenceDate(series, '2026-12-28', [done])).toBe('2027-01-18');
    expect(nextOccurrenceDate(series, '2026-12-28', [])).toBe('2026-12-19');
  });

  it('previews the next date after completing the pending one today', () => {
    const series = completionSeries();
    expect(completionNextAfterPending(series, [], '2026-12-28')).toBe('2027-01-18');
  });

  it('previews the next date for a draft series without an id', () => {
    const draft = completionSeries({ id: '', plannedDate: '2026-12-28' });
    expect(completionNextAfterPending(draft, [], '2026-12-28')).toBe('2027-01-18');
  });

  it('falls back to terminationDate for a legacy Done occurrence', () => {
    const series = completionSeries();
    const legacy = cut('2026-12-19', null, {
      triageStatus: 'Done',
      completedAt: undefined,
      terminationDate: localNoon('2026-12-28'),
    });
    expect(pendingDate(series, [legacy])).toBe('2027-01-18');
  });

  it('projects a future pending completion repeat from its planned date like the preview', () => {
    const series = completionSeries({ plannedDate: '2027-01-05' });
    const today = '2026-12-28';
    const items = expandSeriesForRange(series, [], today, '2027-01-31', {
      today,
      projectFrom: today,
    });
    expect(items.map((item) => item.plannedDate)).toEqual(['2027-01-05', '2027-01-26']);
    expect(items[1].plannedDate).toBe(completionNextAfterPending(series, [], today));
  });

  it('never projects dates at or before a future pending occurrence', () => {
    const series = completionSeries({
      plannedDate: '2027-01-05',
      recurrence: { type: 'afterCompletion', every: 2 },
    });
    const today = '2026-12-28';
    const items = expandSeriesForRange(series, [], today, '2027-01-10', {
      today,
      projectFrom: today,
    });
    expect(items.map((item) => item.plannedDate)).toEqual([
      '2027-01-05',
      '2027-01-07',
      '2027-01-09',
    ]);
  });

  it('does not duplicate the pending card when a future pending repeat is projected', () => {
    const series = completionSeries({
      plannedDate: '2027-01-04',
      recurrence: { type: 'afterCompletion', every: 7 },
    });
    const today = '2026-12-28';
    const items = expandSeriesForRange(series, [], today, '2027-01-17', {
      today,
      projectFrom: today,
    });
    expect(items.map((item) => item.plannedDate)).toEqual([
      '2027-01-04',
      '2027-01-11',
    ]);
    expect(items[1].plannedDate).toBe(completionNextAfterPending(series, [], today));
  });

  it('projects the preview date for a future pending occurrence', () => {
    const series = completionSeries({ plannedDate: '2027-01-18' });
    const today = '2026-12-28';
    const items = expandSeriesForRange(series, [], today, '2027-02-28', {
      today,
      projectFrom: today,
    });
    expect(items.map((item) => item.plannedDate)).toEqual([
      '2027-01-18',
      '2027-02-08',
    ]);
    expect(items[1].plannedDate).toBe(completionNextAfterPending(series, [], today));
  });
});

describe('a done task that is given a rule', () => {
  const AFTER_21 = { type: 'afterCompletion' as const, every: 21 };

  function localNoon(key: string): number {
    const [year, month, day] = key.split('-').map(Number);
    return new Date(year, month - 1, day, 12, 0, 0, 0).getTime();
  }

  function donePlain(overrides: Partial<Task> = {}): Task {
    const completedAt = localNoon('2026-12-28');
    return makeSeries({
      id: 'haircut',
      title: 'Haircut',
      plannedDate: '2026-12-19',
      recurrence: null,
      seriesId: null,
      occurrenceDate: null,
      triageStatus: 'Done',
      completedAt,
      terminationDate: completedAt,
      ...overrides,
    });
  }

  it('keeps the task done in an exception and counts completion from the done day', () => {
    const timer = [{ startTime: 1, endTime: 2 }];
    const task = donePlain({ timer });
    const conversion = doneTaskRecurrenceConversion(task, AFTER_21, '2026-12-19');
    expect(conversion).not.toBeNull();
    expect(conversion!.seriesPatch).toMatchObject({
      recurrence: AFTER_21,
      plannedDate: '2026-12-19',
      seriesId: null,
      occurrenceDate: null,
      triageStatus: 'Ready',
      completedAt: undefined,
      terminationDate: undefined,
      timer: [],
    });
    expect(conversion!.exception).toMatchObject({
      id: 'haircut:2026-12-19',
      seriesId: 'haircut',
      occurrenceDate: '2026-12-19',
      plannedDate: '2026-12-19',
      recurrence: null,
      triageStatus: 'Done',
      completedAt: task.completedAt,
      createdAt: task.createdAt,
      timer,
    });
    const series = { ...task, ...conversion!.seriesPatch } as Task;
    expect(completionPending(series, [conversion!.exception])?.occurrenceDate).toBe(
      '2027-01-18',
    );
  });

  it('counts from the occurrence date when the done task has no completion timestamp', () => {
    const task = donePlain({ completedAt: undefined, terminationDate: undefined });
    const conversion = doneTaskRecurrenceConversion(task, AFTER_21, '2026-12-19')!;
    expect(conversion.exception.completedAt).toBeUndefined();
    const series = { ...task, ...conversion.seriesPatch } as Task;
    expect(completionPending(series, [conversion.exception])?.occurrenceDate).toBe('2027-01-09');
  });

  it('stays done with a fixed-date rule and keeps the calendar cadence', () => {
    const task = donePlain();
    const conversion = doneTaskRecurrenceConversion(
      task,
      { type: 'daily', every: 7, until: '2027-01-02' },
      '2026-12-19',
    )!;
    const series = { ...task, ...conversion.seriesPatch } as Task;
    const items = expandSeriesForRange(series, [conversion.exception], '2026-12-19', '2027-01-02');
    expect(items.map((item) => item.plannedDate).sort()).toEqual([
      '2026-12-19',
      '2026-12-26',
      '2027-01-02',
    ]);
  });

  it('keeps its day when the fixed rule skips its anchor date', () => {
    const task = donePlain();
    const conversion = doneTaskRecurrenceConversion(
      task,
      { type: 'monthly', day: 5 },
      '2026-12-19',
    )!;
    const series = { ...task, ...conversion.seriesPatch } as Task;
    const items = expandSeriesForRange(series, [conversion.exception], '2026-12-19', '2027-02-28');
    expect(items.map((item) => item.plannedDate).sort()).toEqual([
      '2026-12-19',
      '2027-01-05',
      '2027-02-05',
    ]);
  });

  it('resolves the anchor from the planned date, completion day, then today', () => {
    const today = new Date(2026, 11, 29, 12, 0, 0, 0);
    expect(
      resolveDoneRecurrenceAnchor(
        { plannedDate: '2026-12-19', completedAt: '2026-12-28T12:00:00Z' },
        today,
      ),
    ).toBe('2026-12-19');
    expect(
      resolveDoneRecurrenceAnchor(
        { plannedDate: '2026-02-30', completedAt: '2026-12-28T12:00:00Z' },
        today,
      ),
    ).toBe('2026-12-28');
    expect(
      resolveDoneRecurrenceAnchor({ terminationDate: '2026-12-27T12:00:00Z' }, today),
    ).toBe('2026-12-27');
    expect(resolveDoneRecurrenceAnchor({}, today)).toBe('2026-12-29');
  });

  it('treats blank or invalid completion timestamps as absent', () => {
    expect(
      resolveDoneRecurrenceCompletion('', '2026-12-28T12:00:00Z'),
    ).toEqual({
      completedAt: '2026-12-28T12:00:00Z',
      terminationDate: '2026-12-28T12:00:00Z',
    });
    expect(resolveDoneRecurrenceCompletion('not-a-date', null)).toEqual({
      completedAt: null,
      terminationDate: null,
    });
  });

  it('returns null for active tasks and occurrences', () => {
    expect(
      doneTaskRecurrenceConversion(
        donePlain({ triageStatus: 'Ready', completedAt: undefined }),
        AFTER_21,
        '2026-12-19',
      ),
    ).toBeNull();
    expect(
      doneTaskRecurrenceConversion(donePlain({ seriesId: 'other' }), AFTER_21, '2026-12-19'),
    ).toBeNull();
  });

  it('leaves an already-recurring done template (stopped series) untouched', () => {
    expect(
      doneTaskRecurrenceConversion(
        donePlain({ recurrence: { type: 'daily', every: 1 } }),
        AFTER_21,
        '2026-12-19',
      ),
    ).toBeNull();
  });
});

describe('stopping a series template', () => {
  const template = {
    recurrence: { type: 'daily' as const, every: 1 },
    seriesId: null,
    triageStatus: 'Ready',
  };

  it('clears the rule when a live template moves to a terminal status', () => {
    expect(isSeriesStopTransition(template, 'Done')).toBe(true);
    expect(isSeriesStopTransition(template, 'Dropped')).toBe(true);
    expect(isSeriesStopTransition(template, 'Archived')).toBe(true);
  });

  it('clears a rule left on a terminal task that is then marked Done', () => {
    expect(isSeriesStopTransition({ ...template, triageStatus: 'Dropped' }, 'Done')).toBe(true);
    expect(isSeriesStopTransition({ ...template, triageStatus: 'Archived' }, 'Done')).toBe(true);
  });

  it('does not treat resume, non-templates or already-stopped rows as a stop', () => {
    expect(isSeriesStopTransition({ ...template, triageStatus: 'Done' }, 'Ready')).toBe(false);
    expect(isSeriesStopTransition({ ...template, triageStatus: 'Done' }, 'Dropped')).toBe(false);
    expect(isSeriesStopTransition({ ...template, recurrence: null }, 'Done')).toBe(false);
    expect(isSeriesStopTransition({ ...template, seriesId: 's' }, 'Done')).toBe(false);
    expect(isSeriesStopTransition(template, 'Ready')).toBe(false);
    expect(isSeriesStopTransition(template, 'WIP')).toBe(false);
  });

  it('only accepts an occurrence owned by the same series and date', () => {
    const occurrence = { seriesId: 's', occurrenceDate: '2026-03-02' };
    expect(isOwnedOccurrence(occurrence, 's', '2026-03-02')).toBe(true);
    expect(isOwnedOccurrence(occurrence, 'other', '2026-03-02')).toBe(false);
    expect(isOwnedOccurrence(occurrence, 's', '2026-03-09')).toBe(false);
  });
});

describe('a done task\'s subtasks when it is given a rule', () => {
  function subtask(overrides: Partial<Task> & { id: string; parentId: string | null }): Task {
    return makeSeries({
      title: overrides.id,
      triageStatus: 'Backlog',
      recurrence: null,
      seriesId: null,
      occurrenceDate: null,
      ...overrides,
    });
  }

  const doneAt = new Date(2026, 11, 28, 12, 0, 0, 0).getTime();
  const children: Task[] = [
    subtask({ id: 'a', parentId: 'haircut', title: 'Brush', triageStatus: 'Done', completedAt: doneAt }),
    subtask({ id: 'b', parentId: 'haircut', title: 'Rinse', triageStatus: 'Backlog' }),
    subtask({ id: 'a1', parentId: 'a', title: 'Brush teeth', triageStatus: 'Done', completedAt: doneAt }),
    subtask({ id: 'd', parentId: 'haircut', title: 'Deleted', deletedAt: 1 }),
    subtask({ id: 'd1', parentId: 'd', title: 'Deleted child' }),
  ];

  it('collects only live descendants of the task', () => {
    const descendants = collectLiveDescendants(children, 'haircut');
    expect(descendants.map((item) => item.id)).toEqual(['a', 'b', 'a1']);
  });

  it('excludes nested recurrence/series roots and their subtrees from occurrence clones', () => {
    const nested: Task[] = [
      ...children,
      subtask({
        id: 'active',
        parentId: 'haircut',
        title: 'Active nested series',
        triageStatus: 'Ready',
        recurrence: { freq: 'daily' } as unknown as Task['recurrence'],
      }),
      subtask({ id: 'active1', parentId: 'active', title: 'Nested checklist' }),
      subtask({
        id: 'occ',
        parentId: 'haircut',
        title: 'Nested occurrence',
        seriesId: 'other-series',
        occurrenceDate: '2026-12-18',
      }),
      subtask({ id: 'occ1', parentId: 'occ', title: 'Occurrence child' }),
    ];
    expect(collectCloneableDescendants(nested, 'haircut').map((item) => item.id)).toEqual([
      'a',
      'b',
      'a1',
    ]);
  });

  it('plans split subtasks through the shared scope/group composition', () => {
    const scoped = [
      subtask({ id: 'a', parentId: 'haircut', scopeCircleId: 'root' }),
      subtask({ id: 'b', parentId: 'haircut', scopeCircleId: 'other' }),
    ];
    const { descendantRows, subtaskPlan } = planDoneRecurrenceSubtaskSplit({
      seriesId: 'haircut',
      exceptionId: 'haircut:2026-12-19',
      descendantGroups: [scoped],
      splitScope: 'root',
      normalizeScope: (scope) => scope ?? 'root',
      now: 1234,
    });
    expect(descendantRows.map((item) => item.id)).toEqual(['a']);
    expect(subtaskPlan.copies.map((item) => item.id)).toEqual([
      subtaskCopyId('haircut', 'a'),
    ]);
  });

  it('moves the checked checklist to the Done occurrence and leaves unchecked copies on the template', () => {
    const now = 1234;
    const descendants = collectLiveDescendants(children, 'haircut');
    const plan = doneRecurrenceSubtaskPlan('haircut', 'haircut:2026-12-19', descendants, now);

    expect(plan.exceptionChildren).toEqual(['a', 'b']);
    expect(plan.seriesChildren).toEqual([
      subtaskCopyId('haircut', 'a'),
      subtaskCopyId('haircut', 'b'),
    ]);

    expect(plan.reparented).toMatchObject([
      { id: 'a', parentId: 'haircut:2026-12-19', triageStatus: 'Done', completedAt: doneAt, updatedAt: now },
      { id: 'b', parentId: 'haircut:2026-12-19', triageStatus: 'Backlog', updatedAt: now },
    ]);

    const copiesById = new Map(plan.copies.map((item) => [item.id, item]));
    expect(copiesById.get(subtaskCopyId('haircut', 'a'))).toMatchObject({
      id: subtaskCopyId('haircut', 'a'),
      parentId: 'haircut',
      triageStatus: 'Backlog',
      completedAt: undefined,
      children: [subtaskCopyId('haircut', 'a1')],
      seriesId: null,
      recurrence: null,
      timer: [],
      createdAt: now,
      updatedAt: now,
    });
    expect(copiesById.get(subtaskCopyId('haircut', 'b'))).toMatchObject({
      parentId: 'haircut',
      triageStatus: 'Backlog',
      completedAt: undefined,
      children: [],
    });
    expect(copiesById.get(subtaskCopyId('haircut', 'a1'))).toMatchObject({
      parentId: subtaskCopyId('haircut', 'a'),
      triageStatus: 'Backlog',
      completedAt: undefined,
      children: [],
    });
  });

  it('is deterministic across client and server splits', () => {
    expect(subtaskCopyId('series', 'child')).toBe(
      subtaskCopyId('series', 'child'),
    );
    const first = doneRecurrenceSubtaskPlan('series', 'series:2026-12-19', children, '2026-12-28T00:00:00.000Z');
    const second = doneRecurrenceSubtaskPlan('series', 'series:2026-12-19', children, '2026-12-28T00:00:00.000Z');
    expect(first).toEqual(second);
  });

  it('is a no-op when the done task has no subtasks', () => {
    expect(doneRecurrenceSubtaskPlan('haircut', 'haircut:2026-12-19', [], 1)).toEqual({
      reparented: [],
      copies: [],
      seriesChildren: [],
      exceptionChildren: [],
    });
  });

  it('re-plans an interrupted split from the original checklist without duplicating copies', () => {
    const now = 1234;
    const exceptionId = 'haircut:2026-12-19';
    const initial = doneRecurrenceSubtaskPlan(
      'haircut',
      exceptionId,
      collectLiveDescendants(children, 'haircut'),
      now,
    );
    // Simulate a crash after the occurrence, reparented originals and copies
    // were written but before the series template was updated.
    const partialRows: Task[] = [
      ...initial.reparented,
      ...children.filter((item) => item.id === 'a1').map((item) => ({ ...item })),
      ...initial.copies,
    ];
    const retried = doneRecurrenceSubtaskPlan(
      'haircut',
      exceptionId,
      partialRows,
      now,
    );

    expect(retried.exceptionChildren).toEqual(initial.exceptionChildren);
    expect(retried.seriesChildren).toEqual(initial.seriesChildren);
    expect(retried.reparented.map((item) => item.id)).toEqual(
      initial.reparented.map((item) => item.id),
    );
    expect(retried.copies.map((item) => item.id).sort()).toEqual(
      initial.copies.map((item) => item.id).sort(),
    );
    expect(
      retried.copies.every((item) => item.id.endsWith('--subtask--haircut')),
    ).toBe(true);
  });

  it('does not consume a nested split candidate subtree in an ancestor plan', () => {
    const nested: Task[] = [
      subtask({ id: 'a', parentId: 'haircut', title: 'Brush', triageStatus: 'Done' }),
      subtask({
        id: 'c',
        parentId: 'haircut',
        title: 'Recurring child',
        triageStatus: 'Done',
        recurrence: { freq: 'daily' } as unknown as Task['recurrence'],
      }),
      subtask({ id: 'c1', parentId: 'c', title: 'Child of recurring child' }),
    ];
    const plan = doneRecurrenceSubtaskPlan(
      'haircut',
      'haircut:2026-12-19',
      nested,
      1234,
    );

    expect(plan.exceptionChildren).toEqual(['a']);
    expect(plan.seriesChildren).toEqual([subtaskCopyId('haircut', 'a'), 'c']);
    expect(plan.reparented.map((item) => item.id)).toEqual(['a']);
    expect(plan.copies.map((item) => item.id)).toEqual([
      subtaskCopyId('haircut', 'a'),
    ]);
  });

  it('does not reparent or clone a nested active series template or occurrence', () => {
    const nested: Task[] = [
      subtask({ id: 'a', parentId: 'haircut', title: 'Brush' }),
      subtask({
        id: 'active',
        parentId: 'haircut',
        title: 'Active nested series',
        triageStatus: 'Ready',
        recurrence: { freq: 'daily' } as unknown as Task['recurrence'],
      }),
      subtask({ id: 'active1', parentId: 'active', title: 'Nested checklist' }),
      subtask({
        id: 'occ',
        parentId: 'haircut',
        title: 'Nested occurrence',
        triageStatus: 'Done',
        recurrence: null,
        seriesId: 'other-series',
        occurrenceDate: '2026-12-18',
      }),
      subtask({ id: 'occ1', parentId: 'occ', title: 'Occurrence child' }),
    ];
    const plan = doneRecurrenceSubtaskPlan(
      'haircut',
      'haircut:2026-12-19',
      nested,
      1234,
    );

    expect(plan.reparented.map((item) => item.id)).toEqual(['a']);
    expect(plan.copies.map((item) => item.id)).toEqual([
      subtaskCopyId('haircut', 'a'),
    ]);
    expect(plan.seriesChildren).toEqual([
      subtaskCopyId('haircut', 'a'),
      'active',
      'occ',
    ]);
    expect(plan.exceptionChildren).toEqual(['a']);
  });
});

