import type { AppSettingsEntity, UserSettingsEntity } from './persistence-types.js';
import {
  getHistoricalHourlyBalances,
  getPreviousMonthDescId,
  getProjectedHoursForActualMonth,
  type DataPoint,
  type ForecastSettings,
  type ProjectedHoursResult,
  type TimedTask,
} from '../utils/projectedHours.js';
import { getWorkingDays } from '../utils/workingdays.js';
import { getZonedWallClockParts } from './zoned-time.js';
import { normalizePreferredDays } from './preferred-days.js';

/**
 * Builds a `Date` whose local getters return the wall-clock calendar fields of
 * `instantMs` in `timeZone`.
 *
 * The projection/pacing code reads `getFullYear()/getMonth()/getDate()`, so
 * returning a Date that carries the user's zoned fields keeps "current month"
 * and "today" classification in the user's clock instead of the server process
 * timezone (containers usually run in UTC). Falls back to the instant's own
 * local fields when no valid time zone is configured.
 */
function toZonedReferenceDate(instantMs: number, timeZone?: string): Date {
  const instant = new Date(instantMs);
  if (Number.isNaN(instant.getTime()) || !timeZone) return instant;
  // Field extraction and the ICU `hour === 24` edge live in `zoned-time.ts` so
  // this and the offset maths cannot drift apart.
  const parts = getZonedWallClockParts(instantMs, timeZone);
  if (!parts) return instant;
  return new Date(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    instant.getMilliseconds(),
  );
}

export interface IndividualMetricsParams {
  /** Target user id, username, or the "unassigned" sentinel. */
  userId: string;
  year: number;
  month: number;
  /** Number of future months to include in the historical series (0–24). */
  monthsForward?: number;
  /**
   * Reference instant (epoch ms) for "now". The client passes `Date.now()` so
   * month classification and projection follow the user's clock rather than the
   * server's; omitted falls back to ambient `new Date()`.
   */
  now?: number;
}

export interface IndividualMetricsResult {
  userId: string;
  userName: string | null;
  year: number;
  month: number;
  workingDays: number;
  workload: number;
  previousBalance: number;
  projected: ProjectedHoursResult;
  historical: DataPoint[];
  /** `projected.hourlyBalanceProjection + previousBalance`, at full precision. */
  totalProjectedBalance: number;
  /** `totalProjectedBalance / workload`, or 0 when workload is 0. */
  workloadRatio: number;
}

export interface ComputeIndividualMetricsInput extends IndividualMetricsParams {
  tasks: TimedTask[];
  settings: AppSettingsEntity;
  user?: UserSettingsEntity | null;
}

/** Resolve the target user of a person-level metric by id or username. */
export function findMetricUser(
  users: readonly UserSettingsEntity[],
  userId: string,
): UserSettingsEntity | null {
  return users.find((entry) => entry.userId === userId || entry.username === userId) ?? null;
}

/**
 * Which `task.userId` values belong to the requested person.
 *
 * `unassigned` selects tasks without an owner. Otherwise the person's tasks may
 * be stored under their id or username, so both are accepted. Shared by the
 * server endpoint and the browser adapter so the two persistence modes select
 * the identical task set and cannot drift.
 */
export function resolveUserTaskRefs(
  userId: string,
  user: Pick<UserSettingsEntity, 'userId' | 'username'> | null,
): { unassigned: boolean; refs: Set<string> } {
  if (userId === 'unassigned') {
    return { unassigned: true, refs: new Set<string>() };
  }
  const refs = new Set<string>([userId]);
  if (user?.userId) refs.add(user.userId);
  if (user?.username) refs.add(user.username);
  return { unassigned: false, refs };
}

/**
 * Person-level forecast/hourly-balance values for one user.
 *
 * Shared by the server endpoint and the browser adapter so both persistence
 * modes compute identical numbers. The caller is responsible for passing only
 * tasks the requester is allowed to read (the server filters by its readable
 * scope ids; the browser already holds the local workspace).
 */
export function computeIndividualMetrics({
  userId,
  year,
  month,
  monthsForward = 0,
  now: nowMs,
  tasks,
  settings,
  user,
}: ComputeIndividualMetricsInput): IndividualMetricsResult {
  const normalizedPreferredDays = normalizePreferredDays(
    user?.preferredWorkingDays as number[] | Record<string, number> | undefined,
  );
  const preferredWorkingDays: Record<string, number> = {};
  Object.entries(normalizedPreferredDays).forEach(([day, capacity]) => {
    preferredWorkingDays[String(day)] = capacity;
  });

  const workload = user?.workload ?? settings.userWorkloadPercentage;
  const forecastSettings: ForecastSettings = {
    userWorkloadPercentage: workload,
    hoursToBeDoneByDay: settings.hoursToBeDoneByDay ?? 8,
    country: settings.country ?? 'CH',
    region: settings.region ?? 'BE',
    preferredWorkingDays,
    // Bucket task timers into the user's/workspace calendar month, not the
    // server process month. Without this a UTC server attributes work logged
    // right after local midnight on the 1st to the previous month.
    timeZone: user?.timezone ?? settings.timezone,
  };

  const monthlyBalances = user?.monthlyBalances ?? {};
  const descId = `${year}-${String(month).padStart(2, '0')}`;
  const vacationsTaken = monthlyBalances[descId]?.vacationsHourlyTaken || 0;

  // Compute the requested month once and hand it to the historical series when it
  // is the current month (spotlight and HourlyBalance always ask for the current
  // month) so the expensive holiday/task projection is not calculated twice.
  // The reference instant is resolved in the user's/workspace timezone so
  // "current month" and "today" follow the user's clock, never the server's.
  const referenceInstant = nowMs !== undefined ? new Date(nowMs) : new Date();
  const now = toZonedReferenceDate(referenceInstant.getTime(), user?.timezone ?? settings.timezone);
  const isCurrentMonth = year === now.getFullYear() && month === now.getMonth() + 1;
  const projected = getProjectedHoursForActualMonth(year, month, tasks, forecastSettings, vacationsTaken, now);

  const historical = getHistoricalHourlyBalances(
    tasks,
    forecastSettings,
    Math.min(Math.max(monthsForward, 0), 24),
    monthlyBalances,
    workload,
    isCurrentMonth ? projected : undefined,
    now,
  );

  const prevDescId = getPreviousMonthDescId(year, month);
  const previousBalance = historical.find((entry) => entry.descId === prevDescId)?.cumulativeBalance ?? 0;

  const workingDays = getWorkingDays(year, month, 1, undefined, forecastSettings.country, forecastSettings.region);
  // Derived once so every metrics surface (spotlight, forecast cell) computes
  // the same new-balance figure and workload ratio from the same inputs.
  const totalProjectedBalance = projected.hourlyBalanceProjection + previousBalance;
  const workloadRatio = workload ? totalProjectedBalance / workload : 0;

  return {
    userId,
    userName: user?.username ?? null,
    year,
    month,
    workingDays,
    workload,
    previousBalance,
    projected,
    historical,
    totalProjectedBalance,
    workloadRatio,
  };
}
