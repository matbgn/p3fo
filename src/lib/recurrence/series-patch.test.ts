import { describe, expect, it } from 'vitest';
import { buildSeriesPatch } from './series-patch';
import type { Task } from '@/hooks/useTasks';

function makeTask(overrides: Partial<Task>): Task {
  return {
    id: 'occurrence-1',
    title: 'Occurrence',
    createdAt: 0,
    triageStatus: 'Ready',
    ...overrides,
  };
}

describe('buildSeriesPatch', () => {
  it('includes only fields that changed since the baseline', () => {
    const baseline = makeTask({
      title: 'Write report',
      category: 'Work',
      color: 'none',
      plannedTime: '09:00',
    });
    const occurrence = makeTask({
      ...baseline,
      title: 'Write final report',
      category: 'Deep work',
      plannedTime: '10:00',
    });

    const patch = buildSeriesPatch(occurrence, baseline, {
      title: occurrence.title,
      comment: '',
    });

    expect(patch).toEqual({
      title: 'Write final report',
      category: 'Deep work',
      plannedTime: '10:00',
    });
  });

  it('never propagates occurrence-specific fields', () => {
    const baseline = makeTask({
      plannedDate: '2026-01-01',
      timer: [],
    });
    const occurrence = makeTask({
      ...baseline,
      plannedDate: '2026-01-08',
      triageStatus: 'Done',
      timer: [{ startTime: 1, endTime: 2 }],
    });

    const patch = buildSeriesPatch(occurrence, baseline, {
      title: baseline.title,
      comment: '',
    });

    expect(patch).toEqual({});
  });

  it('detects comment and array changes', () => {
    const baseline = makeTask({ comment: '', linkedVoteIds: ['a'] });
    const occurrence = makeTask({
      ...baseline,
      comment: 'Updated',
      linkedVoteIds: ['a', 'b'],
    });

    const patch = buildSeriesPatch(occurrence, baseline, {
      title: baseline.title,
      comment: occurrence.comment ?? '',
    });

    expect(patch).toEqual({ comment: 'Updated', linkedVoteIds: ['a', 'b'] });
  });

  it('treats equal arrays as unchanged regardless of identity', () => {
    const baseline = makeTask({ linkedVoteIds: ['a', 'b'] });
    const occurrence = makeTask({ ...baseline, linkedVoteIds: ['a', 'b'] });

    expect(buildSeriesPatch(occurrence, baseline, {
      title: baseline.title,
      comment: '',
    })).toEqual({});
  });
});
