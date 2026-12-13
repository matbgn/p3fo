import { describe, expect, it } from 'vitest';
import { computeIndividualMetrics } from './individual-metrics';
import type { AppSettingsEntity, TaskEntity, UserSettingsEntity } from './persistence-types';

const settings: AppSettingsEntity = {
  splitTime: 17 * 10,
  userWorkloadPercentage: 100,
  weeksComputation: 4,
  highImpactTaskGoal: 10,
  failureRateGoal: 5,
  qliGoal: 80,
  newCapabilitiesGoal: 20,
  hoursToBeDoneByDay: 8,
  country: 'CH',
  region: 'BE',
};

const user: UserSettingsEntity = {
  userId: 'user-1',
  username: 'MBO',
  logo: '',
  hasCompletedOnboarding: true,
  workload: 100,
  preferredWorkingDays: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 },
  monthlyBalances: {},
};

const makeTask = (id: string, startTime: number, durationMs: number, scopeCircleId: string): TaskEntity => ({
  id,
  title: id,
  createdAt: new Date(startTime).toISOString(),
  triageStatus: 'Done',
  urgent: false,
  impact: false,
  majorIncident: false,
  sprintTarget: false,
  difficulty: 1,
  timer: [{ startTime, endTime: startTime + durationMs }],
  category: 'General',
  terminationDate: null,
  comment: null,
  durationInMinutes: null,
  priority: null,
  userId: 'user-1',
  parentId: null,
  scopeCircleId,
});

describe('computeIndividualMetrics', () => {
  it('aggregates that person across every passed scope', () => {
    // Past month so the projection is simply the tracked hours.
    const start = new Date(2024, 0, 2, 9).getTime();
    const tasks = [
      makeTask('finance-task', start, 60 * 60 * 1000, 'circle-4fin'),
      makeTask('other-task', start, 2 * 60 * 60 * 1000, 'circle-engineering'),
    ];

    const result = computeIndividualMetrics({
      userId: 'user-1',
      year: 2024,
      month: 1,
      tasks,
      settings,
      user,
    });

    expect(result.userName).toBe('MBO');
    expect(result.workload).toBe(100);
    expect(result.projected.totalTimeElapsedForAllMonth).toBe(3);
    expect(result.projected.totalTimeExpandedInHours).toBe(3);
  });

  it('falls back to app settings for unassigned', () => {
    const result = computeIndividualMetrics({
      userId: 'unassigned',
      year: 2024,
      month: 1,
      tasks: [makeTask('unassigned-task', new Date(2024, 0, 3, 9).getTime(), 60 * 60 * 1000, 'circle-4fin')],
      settings,
      user: null,
    });

    expect(result.userName).toBeNull();
    expect(result.workload).toBe(100);
    expect(result.projected.totalTimeElapsedForAllMonth).toBe(1);
  });
});
