import { describe, expect, it } from 'vitest';
import {
  RETRO_CONTRIBUTION_MAX_LENGTH,
  SPRINT_CHECKLIST,
  aggregateWellbeing,
  applyClose,
  applyReopen,
  buildBurndown,
  buildNextDraft,
  buildScopeSnapshot,
  buildSprintCurationReport,
  buildSprintRetroStatus,
  buildWellbeingAggregate,
  buildWellbeingStatus,
  canEditWellbeingResponse,
  computeCapacity,
  computeSprintMetrics,
  createEmptyMetrics,
  groupRetroContributions,
  normalizeRetroContribution,
  planAutoClose,
  reconcileChecklist,
  reopenBlockedReason,
  resolveAutoCloseDueAt,
  resolveScopeOutcome,
  scopeSprintTargetUpdates,
  type SprintEntity,
  type SprintRetroContribution,
  type SprintStateEntity,
  type SprintTaskLike,
} from './sprint-types';
import { sweepSprintState } from './sprint-autoclose';

const DAY = 86_400_000;
const START = '2026-10-03';
const END = '2026-10-30';
const inRange = Date.parse('2026-10-20T10:00:00Z');

function sprint(overrides: Partial<SprintEntity> = {}): SprintEntity {
  return {
    id: 'sprint-1',
    name: 'Sprint test',
    goal: '',
    status: 'active',
    startDate: START,
    endDate: END,
    createdAt: '2026-10-03T00:00:00Z',
    updatedAt: '2026-10-03T00:00:00Z',
    scope: [],
    capacity: computeCapacity({ theoreticalPoints: 70, practicePct: 60, eftCount: 1, workingDays: 20 }),
    metrics: createEmptyMetrics(),
    ...overrides,
  };
}

function task(overrides: Partial<SprintTaskLike> & { id: string }): SprintTaskLike {
  return {
    title: overrides.id,
    triageStatus: 'Ready',
    difficulty: 1,
    impact: false,
    category: 'Development',
    children: [],
    priority: 5,
    ...overrides,
  };
}

describe('sprint capacity', () => {
  it('reproduces 70 x 60% = 42', () => {
    const capacity = computeCapacity({ theoreticalPoints: 70, practicePct: 60, eftCount: 1, workingDays: 20 });
    expect(capacity.costPerDayPct).toBeCloseTo(3);
    expect(capacity.targetPoints).toBeCloseTo(42);
  });

  it('subtracts impediment days at practice% / people / days', () => {
    const capacity = computeCapacity({
      theoreticalPoints: 70,
      practicePct: 60,
      eftCount: 1,
      workingDays: 20,
      impediments: [{ id: 'i1', label: 'Workshop', days: 2.5 }],
    });
    expect(capacity.impedimentDays).toBe(2.5);
    expect(capacity.costPerDayPct).toBeCloseTo(3);
    expect(capacity.correctedPct).toBeCloseTo(52.5);
    expect(capacity.targetPoints).toBeCloseTo(36.75);
    expect(Math.round(capacity.targetPoints)).toBe(37);
  });

  it('scales cost per day with two people', () => {
    const capacity = computeCapacity({ theoreticalPoints: 70, practicePct: 100, eftCount: 2, workingDays: 20 });
    expect(capacity.costPerDayPct).toBeCloseTo(2.5);
  });

  it('normalizes a legacy fractional practice value to percentage points', () => {
    const capacity = computeCapacity({ theoreticalPoints: 70, practicePct: 0.6, eftCount: 1, workingDays: 20 });
    expect(capacity.practicePct).toBe(60);
    expect(capacity.targetPoints).toBe(42);
  });

  it('keeps EFT counts above five instead of treating them as percentages', () => {
    const capacity = computeCapacity({ theoreticalPoints: 70, practicePct: 60, eftCount: 6, workingDays: 20 });
    expect(capacity.eftCount).toBe(6);
    expect(capacity.costPerDayPct).toBeCloseTo(0.5);
    expect(capacity.targetPoints).toBe(42);
  });
});

describe('sprint metrics', () => {
  const tasks = [
    task({ id: 'a', title: 'Done impact', triageStatus: 'Done', difficulty: 8, impact: true, terminationDate: inRange }),
    task({ id: 'b', title: 'Done dev', triageStatus: 'Done', difficulty: 5, impact: true, terminationDate: inRange }),
    task({ id: 'c', title: 'Done admin', triageStatus: 'Done', difficulty: 3, impact: true, category: 'Admin', terminationDate: inRange }),
    task({ id: 'd', title: 'Open', triageStatus: 'Ready', difficulty: 2, impact: true }),
    task({ id: 'e', title: 'Unplanned done', triageStatus: 'Done', difficulty: 1, impact: true, terminationDate: inRange }),
  ];

  it('splits scope completion from High Impact velocity', () => {
    const scope = buildScopeSnapshot(['a', 'b', 'd'], tasks);
    const entity = sprint({ scope });
    const metrics = computeSprintMetrics(entity, tasks, 42);
    expect(metrics.committedPoints).toBe(15);
    expect(metrics.scopeDonePoints).toBe(13);
    expect(metrics.openPoints).toBe(2);
    // Impact + Done + non-Admin in range: a(8) + b(5) + e(1) = 14; Admin c excluded.
    expect(metrics.achievedPoints).toBe(14);
    expect(metrics.unplannedDonePoints).toBe(4);
    expect(metrics.completionPct).toBeCloseTo(86.7, 1);
    expect(metrics.errorPct).toBeCloseTo(-66.7, 1);
  });

  it('uses the recursive subtree points', () => {
    const tasks = [
      task({ id: 'parent', title: 'Parent', difficulty: 1, children: ['child'] }),
      task({ id: 'child', title: 'Child', difficulty: 5, parentId: 'parent' }),
    ];
    const scope = buildScopeSnapshot(['parent'], tasks);
    expect(scope).toHaveLength(1);
    expect(scope[0].points).toBe(5);
  });

  it('does not count a Done task whose terminationDate is outside the range', () => {
    const tasks = [task({ id: 'late', triageStatus: 'Done', difficulty: 8, impact: true, terminationDate: Date.parse('2026-11-05T10:00:00Z') })];
    const entity = sprint({ scope: buildScopeSnapshot(['late'], tasks) });
    const metrics = computeSprintMetrics(entity, tasks, 0);
    expect(metrics.scopeDonePoints).toBe(0);
    expect(metrics.achievedPoints).toBe(0);
  });

  it('burns down only Done tasks inside the range', () => {
    const tasks = [
      task({ id: 'a', triageStatus: 'Done', difficulty: 8, impact: true, terminationDate: Date.parse('2026-10-10T10:00:00Z') }),
      task({ id: 'b', triageStatus: 'Done', difficulty: 5, impact: true, terminationDate: Date.parse('2026-11-10T10:00:00Z') }),
      task({ id: 'c', triageStatus: 'Ready', difficulty: 2, impact: true }),
      // Historical Done work must not burn the current sprint.
      task({ id: 'old', triageStatus: 'Done', difficulty: 10, impact: true, terminationDate: Date.parse('2026-09-20T10:00:00Z') }),
    ];
    const entity = sprint({ scope: buildScopeSnapshot(['a', 'b', 'c'], tasks) });
    const points = buildBurndown(entity, tasks);
    // The chart opens at the capacity target, not at the sprint-goal points.
    expect(points[0]).toEqual({ date: '2026-10-03', remaining: 42, ideal: 42 });
    const before = points.find((point) => point.date === '2026-10-09');
    const after = points.find((point) => point.date === '2026-10-11');
    expect(before?.remaining).toBe(42);
    expect(after?.remaining).toBe(34);
    expect(points[points.length - 1].remaining).toBe(34);
  });
});

describe('auto-close', () => {
  it('resolves the end of the first day after the sprint', () => {
    expect(new Date(resolveAutoCloseDueAt('2026-10-30', 24, 'Europe/Zurich')).toISOString()).toBe(
      '2026-10-31T22:59:59.000Z',
    );
    expect(new Date(resolveAutoCloseDueAt('2026-10-30', 0, 'Europe/Zurich')).toISOString()).toBe(
      '2026-10-30T22:59:59.000Z',
    );
  });

  it('handles the DST change day', () => {
    expect(new Date(resolveAutoCloseDueAt('2026-10-24', 24, 'Europe/Zurich')).toISOString()).toBe(
      '2026-10-25T22:59:59.000Z',
    );
  });

  it('carries in current Storyboard order up to the target', () => {
    const tasks = [
      task({ id: 'low', title: 'Low', triageStatus: 'Ready', difficulty: 2, priority: 30 }),
      task({ id: 'high', title: 'High', triageStatus: 'Ready', difficulty: 3, priority: 10 }),
      task({ id: 'mid', title: 'Mid', triageStatus: 'Blocked', difficulty: 4, priority: 20 }),
    ];
    const entity = sprint({
      scope: buildScopeSnapshot(['low', 'high', 'mid'], tasks),
      autoClose: {
        enabled: true,
        graceHours: 24,
        dueAt: 0,
        policy: 'storyboard',
        createNextDraft: true,
        notify: true,
        armedBy: 'test',
        armedAt: '',
        status: 'armed',
      },
    });
    const plan = planAutoClose(entity, tasks, { policy: 'storyboard' });
    // Goals are a small set: the Storyboard policy carries every open goal in order.
    expect(plan.carriedTaskIds).toEqual(['high', 'mid', 'low']);
    expect(plan.outcomes.low).toBe('carried');
    expect(plan.carriedPoints).toBe(9);
  });

  it('excludes terminal tasks from the open plan regardless of the window', () => {
    const tasks = [
      task({ id: 'done-in-range', triageStatus: 'Done', difficulty: 2, terminationDate: inRange }),
      task({
        id: 'done-late',
        triageStatus: 'Done',
        difficulty: 3,
        terminationDate: Date.parse('2026-11-05T10:00:00Z'),
      }),
      task({ id: 'dropped', triageStatus: 'Dropped', difficulty: 4 }),
      task({ id: 'archived', triageStatus: 'Archived', difficulty: 5 }),
      task({ id: 'ready', triageStatus: 'Ready', difficulty: 6 }),
    ];
    const entity = sprint({
      scope: buildScopeSnapshot(['done-in-range', 'done-late', 'dropped', 'archived', 'ready'], tasks),
    });
    const plan = planAutoClose(entity, tasks, { policy: 'carry-all' });
    expect(plan.carriedTaskIds).toEqual(['ready']);
    expect(plan.carriedPoints).toBe(6);
    expect(plan.outcomes['done-late']).toBeUndefined();
    expect(plan.outcomes.dropped).toBeUndefined();
    expect(plan.outcomes.archived).toBeUndefined();
  });

  it('honors prepared per-item outcomes under the preselected policy', () => {
    const tasks = [
      task({ id: 'prep-backlog', triageStatus: 'Ready', difficulty: 2 }),
      task({ id: 'prep-dropped', triageStatus: 'Ready', difficulty: 3 }),
      task({ id: 'carry-me', triageStatus: 'Ready', difficulty: 4 }),
    ];
    const scope = buildScopeSnapshot(['prep-backlog', 'prep-dropped', 'carry-me'], tasks).map((item) => {
      if (item.taskId === 'prep-backlog') return { ...item, outcome: 'backlog' as const };
      if (item.taskId === 'prep-dropped') return { ...item, outcome: 'dropped' as const };
      return item;
    });
    const entity = sprint({ scope });
    const plan = planAutoClose(entity, tasks, { policy: 'preselected' });
    expect(plan.outcomes['prep-backlog']).toBe('backlog');
    expect(plan.outcomes['prep-dropped']).toBe('dropped');
    expect(plan.outcomes['carry-me']).toBe('carried');
    expect(plan.carriedTaskIds).toEqual(['carry-me']);
    expect(plan.backlogPoints).toBe(2);
    expect(plan.carriedPoints).toBe(4);
  });

  it('aggregates WHO-5 anonymously', () => {
    const aggregate = aggregateWellbeing([
      [5, 5, 5, 5, 5],
      [0, 0, 0, 0, 0],
    ]);
    expect(aggregate.count).toBe(2);
    expect(aggregate.meanRaw).toBe(12.5);
    expect(aggregate.score).toBe(50);
  });

  it('aggregates a single respondent so a solo team gets a WHO-5 score', () => {
    const aggregate = buildWellbeingAggregate([[5, 4, 3, 2, 1]]);
    expect(aggregate).not.toBeNull();
    expect(aggregate?.count).toBe(1);
    expect(aggregate?.meanRaw).toBe(15);
    expect(aggregate?.score).toBe(60);
  });

  it('returns null when nobody answered', () => {
    expect(buildWellbeingAggregate([])).toBeNull();
    expect(buildWellbeingAggregate([[]])).toBeNull();
  });

  it('allows creating a first WHO-5 response on a closed sprint but not editing one', () => {
    expect(canEditWellbeingResponse('active', false)).toBe(true);
    expect(canEditWellbeingResponse('active', true)).toBe(true);
    expect(canEditWellbeingResponse('closed', false)).toBe(true);
    expect(canEditWellbeingResponse('closed', true)).toBe(false);
  });

  it('exposes own WHO-5 answers only while the response is editable', () => {
    const own = [5, 4, 3, 2, 1];
    const open = buildWellbeingStatus({
      status: 'active',
      hasResponse: true,
      ownAnswers: own,
      allAnswers: [own, [0, 0, 0, 0, 0]],
    });
    expect(open).toMatchObject({ answered: true, answers: own, editable: true });
    expect(open.aggregate?.count).toBe(2);

    const closed = buildWellbeingStatus({
      status: 'closed',
      hasResponse: true,
      ownAnswers: own,
      allAnswers: [own],
    });
    expect(closed.answered).toBe(true);
    expect(closed.answers).toBeUndefined();
    expect(closed.editable).toBe(false);
    expect(closed.aggregate?.count).toBe(1);

    const closedFirstSubmission = buildWellbeingStatus({
      status: 'closed',
      hasResponse: false,
      allAnswers: [],
    });
    expect(closedFirstSubmission.editable).toBe(true);

    const otherViewer = buildWellbeingStatus({
      status: 'active',
      hasResponse: true,
      allAnswers: [own],
    });
    expect(otherViewer.answered).toBe(true);
    expect(otherViewer.answers).toBeUndefined();
  });

  it('closes with outcomes and computes velocity against the frozen target', () => {
    const tasks = [
      task({ id: 'a', triageStatus: 'Done', difficulty: 8, impact: true, terminationDate: inRange }),
      task({ id: 'b', triageStatus: 'Ready', difficulty: 3 }),
    ];
    const entity = sprint({ scope: buildScopeSnapshot(['a', 'b'], tasks) });
    const closed = applyClose(entity, tasks, { b: 'carried' }, 42, 'auto');
    expect(closed.status).toBe('closed');
    expect(closed.closedBy).toBe('auto');
    expect(closed.scope.find((item) => item.taskId === 'a')?.outcome).toBe('done');
    expect(closed.scope.find((item) => item.taskId === 'b')?.outcome).toBe('carried');
    expect(closed.metrics.scopeDonePoints).toBe(8);
    expect(closed.metrics.carriedPoints).toBe(3);
    expect(closed.metrics.achievedPoints).toBe(8);
  });

  it('closes terminal tasks as done or dropped instead of carrying them', () => {
    const tasks = [
      task({
        id: 'late-done',
        triageStatus: 'Done',
        difficulty: 3,
        terminationDate: Date.parse('2026-11-05T10:00:00Z'),
      }),
      task({ id: 'dropped', triageStatus: 'Dropped', difficulty: 4 }),
      task({ id: 'archived', triageStatus: 'Archived', difficulty: 5 }),
      task({ id: 'open', triageStatus: 'Ready', difficulty: 2 }),
    ];
    const entity = sprint({
      scope: buildScopeSnapshot(['late-done', 'dropped', 'archived', 'open'], tasks),
    });
    const closed = applyClose(
      entity,
      tasks,
      { 'late-done': 'carried', dropped: 'carried', archived: 'carried', open: 'backlog' },
      42,
      'auto',
    );
    expect(closed.scope.find((item) => item.taskId === 'late-done')?.outcome).toBe('done');
    expect(closed.scope.find((item) => item.taskId === 'dropped')?.outcome).toBe('dropped');
    expect(closed.scope.find((item) => item.taskId === 'archived')?.outcome).toBe('dropped');
    expect(closed.scope.find((item) => item.taskId === 'open')?.outcome).toBe('backlog');
  });

  it('never seeds the next draft with terminal tasks passed as carried', () => {
    const tasks = [
      task({ id: 'open', triageStatus: 'Ready', difficulty: 2 }),
      task({
        id: 'late-done',
        triageStatus: 'Done',
        difficulty: 3,
        terminationDate: Date.parse('2026-11-05T10:00:00Z'),
      }),
      task({ id: 'dropped', triageStatus: 'Dropped', difficulty: 4 }),
    ];
    const closed = sprint({
      status: 'closed',
      scope: buildScopeSnapshot(['open', 'late-done', 'dropped'], tasks),
    });
    const draft = buildNextDraft(closed, ['open', 'late-done', 'dropped'], tasks, closed.capacity);
    expect(draft).not.toBeNull();
    expect(draft?.scope.map((item) => item.taskId)).toEqual(['open']);

    const terminalOnly = buildNextDraft(closed, ['late-done', 'dropped'], tasks, closed.capacity);
    expect(terminalOnly).toBeNull();
  });
});


describe('auto-close sweep', () => {
  it('closes a due sprint, creates the next draft and returns task flags', () => {
    const tasks = [
      task({ id: 'a', triageStatus: 'Done', difficulty: 8, impact: true, terminationDate: inRange }),
      task({ id: 'b', triageStatus: 'Ready', difficulty: 3 }),
      task({ id: 'c', triageStatus: 'Blocked', difficulty: 2 }),
    ];
    const entity = sprint({
      scope: buildScopeSnapshot(['a', 'b', 'c'], tasks),
      autoClose: {
        enabled: true,
        graceHours: 24,
        dueAt: Date.parse('2026-10-31T22:59:59Z'),
        policy: 'carry-all',
        createNextDraft: true,
        notify: true,
        armedBy: 'test',
        armedAt: '2026-10-03T00:00:00Z',
        status: 'armed',
      },
    });
    const result = sweepSprintState(
      { activeSprintId: entity.id, draftSprintId: null, sprints: [entity] },
      tasks,
      Date.parse('2026-11-01T00:00:00Z'),
    );
    expect(result.changed).toBe(true);
    expect(result.closedSprintIds).toEqual([entity.id]);
    expect(result.state.sprints).toHaveLength(2);
    expect(result.state.sprints[0].status).toBe('closed');
    expect(result.state.sprints[1].status).toBe('draft');
    expect(result.state.sprints[1].scope.map((item) => item.taskId).sort()).toEqual(['b', 'c']);
    expect(result.state.activeSprintId).toBeNull();
    expect(result.state.draftSprintId).toBe(result.state.sprints[1].id);
    expect(result.taskFlagUpdates.a).toBe(false);
    expect(result.taskFlagUpdates.b).toBe(true);
    expect(result.taskFlagUpdates.c).toBe(true);
    expect(result.notifications[0]).toContain('auto-closed');
  });

  it('is a no-op when the deadline has not passed', () => {
    const entity = sprint({
      autoClose: {
        enabled: true,
        graceHours: 24,
        dueAt: Date.parse('2026-12-01T00:00:00Z'),
        policy: 'preselected',
        createNextDraft: true,
        notify: true,
        armedBy: 'test',
        armedAt: '',
        status: 'armed',
      },
    });
    const result = sweepSprintState(
      { activeSprintId: entity.id, draftSprintId: null, sprints: [entity] },
      [],
      Date.parse('2026-11-01T00:00:00Z'),
    );
    expect(result.changed).toBe(false);
  });

  it('skips an armed sprint whose persisted dueAt is not a finite number', () => {
    const entity = sprint({
      autoClose: {
        enabled: true,
        graceHours: 24,
        dueAt: Number.NaN,
        policy: 'carry-all',
        createNextDraft: true,
        notify: true,
        armedBy: 'test',
        armedAt: '',
        status: 'armed',
      },
    });
    const result = sweepSprintState(
      { activeSprintId: entity.id, draftSprintId: null, sprints: [entity] },
      [],
      Date.parse('2026-11-10T00:00:00Z'),
    );
    expect(result.changed).toBe(true);
    expect(result.closedSprintIds).toEqual([]);
    expect(result.state.sprints[0].status).toBe('active');
    expect(result.state.sprints[0].autoClose?.status).toBe('skipped');
  });

  it('skips an armed sprint that is far past its deadline instead of closing it', () => {
    const entity = sprint({
      autoClose: {
        enabled: true,
        graceHours: 24,
        dueAt: Date.parse('2026-10-31T00:00:00Z'),
        policy: 'carry-all',
        createNextDraft: true,
        notify: true,
        armedBy: 'test',
        armedAt: '',
        status: 'armed',
      },
    });
    const result = sweepSprintState(
      { activeSprintId: entity.id, draftSprintId: null, sprints: [entity] },
      [],
      Date.parse('2026-11-10T00:00:00Z'),
    );
    expect(result.changed).toBe(true);
    expect(result.closedSprintIds).toEqual([]);
    expect(result.state.sprints[0].status).toBe('active');
    expect(result.state.sprints[0].autoClose?.status).toBe('skipped');
  });
});

describe('sprint snapshot', () => {
  it('captures burndown and automatic curation at close', () => {
    const now = Date.parse('2026-10-31T00:00:00Z');
    const tasks = [
      task({
        id: 'parent',
        triageStatus: 'Done',
        difficulty: 5,
        impact: true,
        completedAt: Date.parse('2026-10-20T10:00:00Z'),
        updatedAt: Date.parse('2026-10-20T10:00:00Z'),
      }),
      task({ id: 'child', triageStatus: 'Ready', difficulty: 2, parentId: 'parent' }),
      task({ id: 'blocked', triageStatus: 'Blocked', difficulty: 3 }),
      task({ id: 'stale', triageStatus: 'Ready', difficulty: 1, updatedAt: now - 40 * DAY }),
      task({ id: 'backlog', triageStatus: 'Backlog', difficulty: 2 }),
      task({ id: 'big', triageStatus: 'Ready', difficulty: 13 }),
      task({ id: 'outside', triageStatus: 'Ready', difficulty: 2, sprintTarget: true }),
      task({ id: 'noprio', triageStatus: 'Ready', difficulty: 2, priority: 0 }),
      task({ id: 'nopoints', triageStatus: 'Ready', difficulty: 0 }),
    ];
    const entity = sprint({ scope: buildScopeSnapshot(['parent', 'child'], tasks) });
    const closed = applyClose(
      entity,
      tasks,
      { child: 'carried' },
      42,
      'manual',
      new Date(now).toISOString(),
    );

    expect(closed.snapshot).toBeDefined();
    expect(closed.snapshot?.burndown.length).toBeGreaterThan(0);
    const checks = closed.snapshot?.curation.checks ?? [];
    const count = (id: string) => checks.find((check) => check.id === id)?.count;
    expect(count('doneOpenSubtasks')).toBe(1);
    expect(count('blocked')).toBe(1);
    expect(count('stale')).toBe(1);
    expect(count('backlog')).toBe(1);
    expect(count('overEightPoints')).toBe(1);
    expect(count('outsideSprintTargets')).toBe(1);
    expect(count('missingPriority')).toBe(1);
    expect(count('missingPoints')).toBe(1);
    expect(closed.snapshot?.curation.doneInSprint).toBe(1);
    expect(closed.snapshot?.curation.donePointsInSprint).toBe(5);
  });

  it('keeps the live report independent from snapshot storage', () => {
    const tasks = [task({ id: 'a', triageStatus: 'Ready', difficulty: 3 })];
    const entity = sprint({ scope: buildScopeSnapshot(['a'], tasks) });
    const report = buildSprintCurationReport(entity, tasks);
    expect(report.checks).toHaveLength(8);
    expect(report.doneInWindow).toBe(0);
  });

  it('sizes parents by rolled-up points and does not flag them as missing points', () => {
    const tasks = [
      // Parent with no own estimate: its points derive from the children.
      task({ id: 'epic' }),
      task({ id: 'leaf-a', difficulty: 5, parentId: 'epic' }),
      task({ id: 'leaf-b', difficulty: 5, parentId: 'epic' }),
    ];
    const report = buildSprintCurationReport(sprint(), tasks);
    const checks = new Map(report.checks.map((check) => [check.id, check]));

    expect(checks.get('overEightPoints')?.samples.map((sample) => sample.id)).toEqual(['epic']);
    expect(checks.get('missingPoints')?.count).toBe(0);
  });

  it('counts only Done tasks as completed in the window', () => {
    const tasks = [
      task({
        id: 'done',
        triageStatus: 'Done',
        completedAt: inRange,
        terminationDate: inRange,
      }),
      // An open card mirrors its due date into terminationDate; it was not
      // completed and must not inflate doneInWindow.
      task({ id: 'open-due', triageStatus: 'Ready', terminationDate: inRange }),
    ];
    const entity = sprint({ scope: buildScopeSnapshot(['done', 'open-due'], tasks) });
    const report = buildSprintCurationReport(entity, tasks);
    expect(report.doneInWindow).toBe(1);
  });
});

describe('scope outcome to sprintTarget flag', () => {
  it('shares the legacy outcome resolver so labels and flags cannot disagree', () => {
    const legacyCarried = {
      taskId: 'a',
      title: 'A',
      points: 3,
      userId: null,
      statusAtCommit: 'Ready',
    };
    const legacyDone = {
      taskId: 'b',
      title: 'B',
      points: 2,
      userId: null,
      statusAtCommit: 'Done',
    };
    expect(resolveScopeOutcome(legacyCarried)).toBe('carried');
    expect(resolveScopeOutcome(legacyDone)).toBe('done');
    expect(scopeSprintTargetUpdates([legacyCarried, legacyDone])).toEqual([
      { id: 'a', sprintTarget: true },
      { id: 'b', sprintTarget: false },
    ]);
  });
});

describe('sprint checklist migration', () => {
  it('maps an explicitly renamed legacy key to the current item', () => {
    const currentIds = SPRINT_CHECKLIST.map((item) => item.id);
    const checklist: Record<string, boolean> = Object.fromEntries(
      currentIds
        .filter((id) => id !== 'curation.externalIssues')
        .map((id) => [id, true]),
    );
    checklist['curation.zammad'] = true;

    const migrated = reconcileChecklist(checklist);

    expect(migrated['curation.externalIssues']).toBe(true);
    expect(migrated['curation.zammad']).toBeUndefined();
    for (const id of currentIds) {
      expect(migrated[id]).toBe(true);
    }
  });

  it('does not remap a removed id onto a surviving item', () => {
    // Under the old positional reconciliation a single checked removed id was
    // moved onto the one missing current curation item. That silently transferred
    // a checked state to an unrelated check.
    const currentIds = SPRINT_CHECKLIST.map((item) => item.id);
    const checklist: Record<string, boolean> = Object.fromEntries(
      currentIds
        .filter((id) => id !== 'curation.externalIssues')
        .map((id) => [id, true]),
    );
    checklist['curation.stale'] = true;

    const migrated = reconcileChecklist(checklist);

    expect(migrated['curation.externalIssues']).toBeUndefined();
  });
});

describe('sprint reopen', () => {
  const tasks = [
    task({ id: 'a', triageStatus: 'Done', difficulty: 5, terminationDate: inRange }),
    task({ id: 'b', triageStatus: 'Ready', difficulty: 3 }),
  ];

  function closedSprint(overrides: Partial<SprintEntity> = {}): SprintEntity {
    const scope = buildScopeSnapshot(['a', 'b'], tasks);
    return applyClose(
      sprint({ scope, ...overrides }),
      tasks,
      { b: 'carried' },
      0,
      'manual',
      '2026-11-01T00:00:00Z',
    );
  }

  function state(sprints: SprintEntity[], activeSprintId: string | null = null): SprintStateEntity {
    return {
      scopeCircleId: 'root',
      sprints,
      activeSprintId,
      draftSprintId: null,
      updatedAt: '2026-11-01T00:00:00Z',
    };
  }

  it('clears close artifacts and derived outcomes so the next close recaptures', () => {
    const closed = closedSprint({
      drivingMetrics: {
        capturedAt: '2026-11-01T00:00:00Z',
        speed: 1,
        speedGoal: 3,
        quality: 0,
        qualityGoal: 5,
        effectiveness: 70,
        effectivenessGoal: 60,
        impact: 10,
        impactGoal: 20,
        who5: null,
        who5Count: 0,
        source: 'close',
      },
      autoClose: {
        enabled: true,
        graceHours: 24,
        dueAt: 0,
        policy: 'preselected',
        createNextDraft: true,
        notify: true,
        armedBy: 'user-1',
        armedAt: '2026-10-03T00:00:00Z',
        status: 'skipped',
      },
    });

    const reopened = applyReopen(closed, tasks, 0, '2026-11-02T00:00:00Z');

    expect(reopened.status).toBe('active');
    expect(reopened.closedAt).toBeUndefined();
    expect(reopened.closedBy).toBeUndefined();
    expect(reopened.drivingMetrics).toBeUndefined();
    expect(reopened.snapshot).toBeUndefined();
    expect(
      reopened.scope.every((item) => item.outcome === undefined && item.pointsAtClose === undefined),
    ).toBe(true);
    expect(reopened.autoClose?.status).toBe('skipped');
    expect(reopened.metrics).toBeDefined();
  });

  it('allows reopening the latest closed sprint, including past a newer draft', () => {
    const closed = closedSprint();
    const draft = sprint({ id: 'draft-1', status: 'draft', startDate: '2026-11-01', endDate: '2026-11-28' });
    expect(reopenBlockedReason(state([closed, draft]), closed)).toBeNull();
  });

  it('refuses to reopen a sprint a later sprint has replaced', () => {
    const closed = closedSprint();
    const later = sprint({ id: 'later-1', status: 'closed', startDate: '2026-12-01', endDate: '2026-12-28' });
    expect(reopenBlockedReason(state([closed, later]), closed)).toMatch(/later sprint/i);
  });

  it('refuses non-closed sprints and reopening while another sprint is active', () => {
    const closed = closedSprint();
    expect(reopenBlockedReason(state([closed], 'another'), closed)).toMatch(/active/i);
    const draft = sprint({ id: 'draft-2', status: 'draft' });
    expect(reopenBlockedReason(state([draft]), draft)).toMatch(/closed/i);
  });
});

describe('sprint retro contributions', () => {
  it('normalizes and bounds each field', () => {
    const normalized = normalizeRetroContribution({
      gladSadMad: '  glad  ',
      deviations: 42,
      improvements: 'x'.repeat(RETRO_CONTRIBUTION_MAX_LENGTH + 10),
    });
    expect(normalized.gladSadMad).toBe('glad');
    expect(normalized.deviations).toBe('');
    expect(normalized.improvements).toHaveLength(RETRO_CONTRIBUTION_MAX_LENGTH);
    expect(normalized.appreciated).toBe('');
    expect(normalized.todos).toBe('');
  });

  it('groups non-empty entries by prompt sorted by trigram', () => {
    const contributions: SprintRetroContribution[] = [
      {
        sprintId: 's',
        userId: 'u2',
        trigram: 'ZZZ',
        username: 'Zoe',
        gladSadMad: 'second',
        deviations: '',
        improvements: '',
        appreciated: '',
        todos: '',
        updatedAt: 't',
      },
      {
        sprintId: 's',
        userId: 'u1',
        trigram: 'AAA',
        username: 'Ann',
        gladSadMad: 'first',
        deviations: 'deviation',
        improvements: '',
        appreciated: '',
        todos: 'todo',
        updatedAt: 't',
      },
    ];
    const grouped = groupRetroContributions(contributions);

    const glad = grouped.find((group) => group.key === 'gladSadMad');
    expect(glad?.entries.map((entry) => entry.trigram)).toEqual(['AAA', 'ZZZ']);
    expect(glad?.entries.map((entry) => entry.text)).toEqual(['first', 'second']);

    const deviations = grouped.find((group) => group.key === 'deviations');
    expect(deviations?.entries).toHaveLength(1);
    expect(deviations?.entries[0]).toMatchObject({ userId: 'u1', text: 'deviation' });

    expect(grouped.find((group) => group.key === 'improvements')?.entries).toHaveLength(0);
  });

  it('reveals only the caller’s draft until the sprint is closed', () => {
    const records = [
      { userId: 'u1', fields: { gladSadMad: 'mine' }, updatedAt: 't1' },
      { userId: 'u2', fields: { gladSadMad: 'theirs' }, updatedAt: 't2' },
    ];
    const authors = new Map([
      ['u1', { trigram: 'AAA', username: 'Ann' }],
      ['u2', { trigram: 'BBB', username: 'Bob' }],
    ]);

    const active = buildSprintRetroStatus({
      sprintId: 's',
      status: 'active',
      viewerId: 'u1',
      records,
      authors,
    });
    expect(active.mine).toMatchObject({ userId: 'u1', trigram: 'AAA', gladSadMad: 'mine' });
    expect(active.contributions).toEqual([]);

    const closed = buildSprintRetroStatus({
      sprintId: 's',
      status: 'closed',
      viewerId: 'u1',
      records,
      authors,
    });
    expect(closed.contributions.map((entry) => entry.userId)).toEqual(['u1', 'u2']);
    expect(closed.contributions[1]).toMatchObject({ trigram: 'BBB', gladSadMad: 'theirs' });
  });
});
