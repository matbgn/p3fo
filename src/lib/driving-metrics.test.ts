import { describe, expect, it } from 'vitest';
import { buildSprintDrivingMetrics, formatDrivingMetric, formatDrivingMetricDelta, formatWho5, resolveWho5 } from './driving-metrics';
import type { MetricTask } from './metrics';

const DAY = 86_400_000;

function metricTask(overrides: Partial<MetricTask> & { id: string }): MetricTask {
  return {
    triageStatus: 'Done',
    createdAt: Date.now() - 10 * DAY,
    completedAt: Date.now() - 2 * DAY,
    impact: false,
    majorIncident: false,
    userId: 'u1',
    timer: [],
    ...overrides,
  };
}

describe('buildSprintDrivingMetrics', () => {
  it('captures speed, CFR, effectiveness, impact and WHO-5', () => {
    const now = Date.now();
    const tasks: MetricTask[] = [
      metricTask({
        id: 'impact',
        impact: true,
        timer: [{ startTime: now - 2 * DAY, endTime: now - 2 * DAY + 3_600_000 }],
      }),
      metricTask({
        id: 'ktlo',
        timer: [{ startTime: now - 2 * DAY, endTime: now - 2 * DAY + 3_600_000 }],
      }),
      metricTask({ id: 'incident', triageStatus: 'WIP', majorIncident: true, completedAt: undefined }),
    ];

    const driving = buildSprintDrivingMetrics({
      tasks,
      weeks: 4,
      userWorkloads: [{ userId: 'u1', workload: 100 }],
      goals: { speed: 3.63, quality: 5, effectiveness: 60, impact: 57.98 },
      effectiveness: 70,
      who5: 52,
      who5Count: 4,
      capturedAt: '2026-11-27T00:00:00.000Z',
    });

    expect(driving.speed).toBeCloseTo(0.25);
    expect(driving.completedHighImpactTasks).toBe(1);
    expect(driving.quality).toBeCloseTo(50);
    expect(driving.impact).toBeCloseTo(50);
    expect(driving.effectiveness).toBe(70);
    expect(driving.who5).toBe(52);
    expect(driving.who5Count).toBe(4);
    expect(driving.speedGoal).toBe(3.63);
    expect(driving.qualityGoal).toBe(5);
    expect(driving.impactGoal).toBe(57.98);
    expect(driving.capturedAt).toBe('2026-11-27T00:00:00.000Z');
  });
});

describe('driving metric formatting', () => {
  const metrics = {
    speed: 1.25,
    quality: 12.5,
    effectiveness: 70,
    impact: 50,
    who5: 66.7,
  };

  it('keeps WHO-5 delta precision aligned with the stored one-decimal value', () => {
    expect(formatDrivingMetric('who5', metrics)).toBe('66.7/100');
    expect(formatDrivingMetricDelta('who5', 2.5)).toBe('+2.5');
    expect(formatDrivingMetricDelta('who5', -2.5)).toBe('−2.5');
  });

  it('formats effectiveness deltas as whole percentage points', () => {
    expect(formatDrivingMetric('effectiveness', metrics)).toBe('70%');
    expect(formatDrivingMetricDelta('effectiveness', 3)).toBe('+3 pp');
  });
});

describe('resolveWho5', () => {
  it('prefers the recorded value and count over the live fallback', () => {
    expect(resolveWho5({ who5: 55, who5Count: 4 }, { score: 70, count: 6 })).toEqual({
      score: 55,
      count: 4,
    });
  });

  it('falls back to the live aggregate when the record has no WHO-5', () => {
    expect(resolveWho5({ who5: null }, { score: 70, count: 6 })).toEqual({
      score: 70,
      count: 6,
    });
  });

  it('returns an empty value when neither source has a score', () => {
    expect(resolveWho5(undefined, null)).toEqual({ score: null, count: 0 });
  });

  it('takes the count from the fallback when a legacy record captured zero', () => {
    // A legacy close-time record may store `who5: null, who5Count: 0`. Once a
    // live aggregate exists the score comes from it, so the count must too
    // instead of staying at the recorded zero.
    expect(resolveWho5({ who5: null, who5Count: 0 }, { score: 70, count: 6 })).toEqual({
      score: 70,
      count: 6,
    });
  });

  it('ignores a non-numeric WHO-5 instead of throwing', () => {
    expect(
      resolveWho5({ who5: '66.7' as never, who5Count: 4 }, { score: 70, count: 6 }),
    ).toEqual({ score: 70, count: 6 });
    expect(formatWho5('66.7' as never)).toBe('—');
  });
});
