import {
  calculateFailureRate,
  calculateHighImpactAchievement,
  calculateTimeSpentOnNewCapabilities,
  createHighImpactMap,
  createTaskMap,
  type MetricTask,
  type UserWorkload,
} from './metrics.js';
import { filterActiveUsers } from './user-archive.js';
import { resolveQliAggregate, type QliAggregate, type QliAggregateSource, type QolAnswers } from './qol-scoring.js';
import type { SprintDrivingMetrics } from './sprint-types.js';

export interface DrivingMetricsGoals {
  speed: number;
  quality: number;
  effectiveness: number;
  impact: number;
}

export interface BuildSprintDrivingMetricsInput {
  tasks: MetricTask[];
  weeks: number;
  userWorkloads: UserWorkload[];
  goals: DrivingMetricsGoals;
  effectiveness: number | null;
  who5: number | null;
  who5Count: number;
  capturedAt?: string;
}

/** Minimal settings shape shared by the client and server settings entities. */
export interface SprintDrivingSettings {
  weeksComputation?: number | null;
  highImpactTaskGoal?: number | null;
  failureRateGoal?: number | null;
  qliGoal?: number | null;
  newCapabilitiesGoal?: number | null;
}

export interface DrivingMetricsUser {
  userId: string;
  workload?: number | null;
}

export interface CaptureSprintDrivingMetricsInput {
  tasks: MetricTask[];
  users: DrivingMetricsUser[];
  settings: SprintDrivingSettings | null | undefined;
  effectiveness: number | null;
  who5: number | null;
  who5Count: number;
  capturedAt?: string;
}

/**
 * Capture the four DX Core 4 dimensions plus the team WHO-5 average. This is
 * the automatic equivalent of one row in a Driving Metrics record.
 */
export function buildSprintDrivingMetrics(
  input: BuildSprintDrivingMetricsInput,
): SprintDrivingMetrics {
  const taskMap = createTaskMap(input.tasks);
  const highImpactMap = createHighImpactMap(input.tasks, taskMap);
  const achievement = calculateHighImpactAchievement(
    input.tasks,
    input.weeks,
    input.userWorkloads,
    taskMap,
    highImpactMap,
  );
  const quality = calculateFailureRate(input.tasks, input.weeks);
  const impact = calculateTimeSpentOnNewCapabilities(
    input.tasks,
    input.weeks,
    taskMap,
    highImpactMap,
  ).percentage;

  return {
    capturedAt: input.capturedAt ?? new Date().toISOString(),
    speed: achievement.speed,
    speedGoal: input.goals.speed,
    completedHighImpactTasks: achievement.count,
    quality,
    qualityGoal: input.goals.quality,
    effectiveness: input.effectiveness,
    effectivenessGoal: input.goals.effectiveness,
    impact,
    impactGoal: input.goals.impact,
    who5: input.who5,
    who5Count: input.who5Count,
    source: 'close',
  };
}

/**
 * Map the shared settings shape onto the four goal targets. Both the automatic
 * close capture and the manually entered report build their goal fields from
 * this one function so a changed setting (or default) cannot make the two
 * disagree.
 */
export function buildDrivingMetricsGoals(
  settings: SprintDrivingSettings | null | undefined,
): DrivingMetricsGoals {
  return {
    speed: settings?.highImpactTaskGoal ?? 0,
    quality: settings?.failureRateGoal ?? 0,
    effectiveness: settings?.qliGoal ?? 0,
    impact: settings?.newCapabilitiesGoal ?? 0,
  };
}

/**
 * Single assembly point for every sprint-close path (manual HTTP close,
 * scheduler, browser close/catch-up and the live ceremony overlay). Keeping the
 * settings → goals mapping and the workload projection here means the recorded
 * numbers cannot drift between writers, including the weeks fallback.
 */
export function captureSprintDrivingMetrics(
  input: CaptureSprintDrivingMetricsInput,
): SprintDrivingMetrics {
  return buildSprintDrivingMetrics({
    tasks: input.tasks,
    weeks: input.settings?.weeksComputation ?? 4,
    userWorkloads: input.users.map((user) => ({
      userId: user.userId,
      workload: user.workload ?? 0,
    })),
    goals: buildDrivingMetricsGoals(input.settings),
    effectiveness: input.effectiveness,
    who5: input.who5,
    who5Count: input.who5Count,
    capturedAt: input.capturedAt,
  });
}

/** Persistence surface the client close paths read the analytics inputs from. */
export interface CloseAnalyticsUser extends DrivingMetricsUser {
  archived?: boolean | null;
}

export interface CloseAnalyticsSource {
  getAppSettings(): Promise<SprintDrivingSettings | null>;
  listUsers(): Promise<CloseAnalyticsUser[]>;
  getQolSurveyAggregate?(): Promise<QliAggregate | null>;
  getAllQolSurveyResponses?(): Promise<Record<string, QolAnswers>>;
}

export interface CloseAnalyticsInputs {
  appSettings: SprintDrivingSettings | null;
  users: DrivingMetricsUser[];
  qli: QliAggregate | null;
}

/**
 * The single active-user + QLI selection rule for every sprint-close path.
 * Callers pass their runtime-specific user loader (the client adapter's
 * `listUsers`, the server's narrow `listUserWorkloads`) so the filtering and
 * QLI resolution live in one place and cannot make the recorded numbers depend
 * on which runtime closed the sprint.
 */
export async function resolveCloseDrivingInputs<U extends CloseAnalyticsUser>(
  listUsers: () => Promise<U[]>,
  qliSource: QliAggregateSource,
): Promise<{ users: U[]; qli: QliAggregate | null }> {
  const [users, qli] = await Promise.all([listUsers(), resolveQliAggregate(qliSource)]);
  return { users: filterActiveUsers(users), qli };
}

/**
 * Client counterpart of the server's `resolveCloseAnalytics`. The browser close
 * and the client-side auto-close sweep both gather the same settings, active
 * users and QLI aggregate; sharing this helper keeps the two close paths from
 * recording different numbers as the filtering or QLI rule changes.
 */
export async function resolveClientCloseAnalytics(
  source: CloseAnalyticsSource,
): Promise<CloseAnalyticsInputs> {
  const [appSettings, { users, qli }] = await Promise.all([
    source.getAppSettings(),
    resolveCloseDrivingInputs(() => source.listUsers(), source),
  ]);
  return { appSettings, users, qli };
}

export type DrivingMetricKey = 'speed' | 'quality' | 'effectiveness' | 'impact' | 'who5';

interface DrivingMetricFormat {
  /** Fraction digits for the absolute value; `null` keeps the stored precision. */
  digits: number | null;
  /** Suffix for the absolute value. */
  unit: string;
  /** Suffix for the change between two records (percent vs percentage points). */
  deltaUnit: string;
}

/**
 * Single per-metric display descriptor. Both the value and its delta read from
 * here, so precision and units cannot diverge between the two labels.
 */
export const DRIVING_METRIC_FORMATS: Record<DrivingMetricKey, DrivingMetricFormat> = {
  speed: { digits: 1, unit: '', deltaUnit: '' },
  quality: { digits: 2, unit: '%', deltaUnit: ' pp' },
  effectiveness: { digits: null, unit: '%', deltaUnit: ' pp' },
  impact: { digits: 1, unit: '%', deltaUnit: ' pp' },
  // WHO-5 is stored to one decimal (`aggregateWellbeing`); pin the same
  // precision for the value and its delta so a change like 66.7 → 69.2 renders
  // as "+2.5", not "+3".
  who5: { digits: 1, unit: '/100', deltaUnit: '' },
};

export function drivingMetricValue(
  metric: DrivingMetricKey,
  metrics: Pick<
    SprintDrivingMetrics,
    'speed' | 'quality' | 'effectiveness' | 'impact' | 'who5'
  >,
  who5Override?: number | null,
): number | null {
  switch (metric) {
    case 'speed':
      return metrics.speed;
    case 'quality':
      return metrics.quality;
    case 'effectiveness':
      return metrics.effectiveness;
    case 'impact':
      return metrics.impact;
    case 'who5':
      return who5Override ?? metrics.who5;
  }
}

/**
 * Single formatter for the five driving-metric values. The card grid and the
 * compact sprint-history summary render the same record, so precision and units
 * live here instead of drifting between the two surfaces.
 *
 * `who5Override` lets a caller pass an externally resolved WHO-5 (e.g. a late
 * survey aggregate) without re-implementing the `null → —` / `x/100` format.
 */
export function formatDrivingMetric(
  metric: DrivingMetricKey,
  metrics: Pick<
    SprintDrivingMetrics,
    'speed' | 'quality' | 'effectiveness' | 'impact' | 'who5'
  >,
  who5Override?: number | null,
): string {
  const value = drivingMetricValue(metric, metrics, who5Override);
  // Guard against a malformed persisted value (e.g. a forged string WHO-5):
  // the formatter must degrade to `—`, never throw on a non-numeric input.
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const format = DRIVING_METRIC_FORMATS[metric];
  const rendered =
    format.digits === null ? String(value) : value.toFixed(format.digits);
  return `${rendered}${format.unit}`;
}

/** A recorded driving-metrics WHO-5 value and its response count. */
export interface Who5RecordSource {
  who5?: number | null;
  who5Count?: number | null;
}

/** A live/retro team wellbeing aggregate used when no record exists. */
export interface Who5FallbackSource {
  score?: number | null;
  count?: number | null;
}

/**
 * The one close-time WHO-5 capture rule: record the aggregate score and its
 * response count together, or `null`/`0` when no aggregate exists (nobody
 * answered). Every close path (manual HTTP, scheduler, browser close, client
 * sweep and the live ceremony overlay) derives both fields through this helper
 * so the recorded `who5`/`who5Count` pair cannot drift and stay consistent with
 * {@link resolveWho5}.
 */
export function who5CaptureFields(
  aggregate: Who5FallbackSource | null | undefined,
): { who5: number | null; who5Count: number } {
  return {
    who5: aggregate?.score ?? null,
    who5Count: aggregate?.count ?? 0,
  };
}

/**
 * The one recorded-versus-live WHO-5 precedence rule. The recorded close-time
 * value wins; otherwise the caller's retro/live aggregate is used. The metric
 * grid, the snapshot view and the history list all read through this helper so a
 * change to the precedence cannot make them disagree.
 */
export function resolveWho5(
  record: Who5RecordSource | null | undefined,
  fallback?: Who5FallbackSource | null,
): { score: number | null; count: number } {
  // Resolve the score and its count from the same source. A legacy close-time
  // record may store `who5: null, who5Count: 0`, so reading the count
  // independently would render a live fallback score next to "0 responses". A
  // malformed (non-numeric) value counts as absent.
  const recorded = finiteNumber(record?.who5);
  if (recorded !== null) {
    return { score: recorded, count: finiteCount(record?.who5Count) };
  }
  const fallbackScore = finiteNumber(fallback?.score);
  return {
    score: fallbackScore,
    count: fallbackScore === null ? 0 : finiteCount(fallback?.count),
  };
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function finiteCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

/**
 * Format a bare WHO-5 aggregate score (when no `SprintDrivingMetrics` record is
 * available) with the shared one-decimal + `/100` rule. The retro well-being
 * block and the sprint history fall back to this helper so a value that is also
 * rendered by {@link formatDrivingMetric} cannot drift in precision.
 */
export function formatWho5(score: number | null | undefined): string {
  const value = finiteNumber(score);
  if (value === null) return '—';
  const format = DRIVING_METRIC_FORMATS.who5;
  return `${value.toFixed(format.digits ?? 1)}${format.unit}`;
}

/**
 * Format the change between two records with the same per-metric precision and
 * delta units as {@link formatDrivingMetric}, so a value and its delta can never
 * disagree on precision.
 */
export function formatDrivingMetricDelta(metric: DrivingMetricKey, delta: number): string {
  const format = DRIVING_METRIC_FORMATS[metric];
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '';
  return `${sign}${Math.abs(delta).toFixed(format.digits ?? 0)}${format.deltaUnit}`;
}
