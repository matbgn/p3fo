import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { DrivingMetricCard } from './DrivingMetricCard';
import {
  metricToneForFailure,
  metricToneForValue,
  type MetricTone,
} from '@/lib/metric-tone';
import {
  drivingMetricValue,
  formatDrivingMetric,
  formatDrivingMetricDelta,
  resolveWho5,
  type DrivingMetricKey,
} from '@/lib/driving-metrics';
import type { SprintDrivingMetrics } from '@/lib/sprint-types';

/** Fallback team aggregate shown when the record itself has no WHO-5 capture. */
export interface DrivingMetricWho5Fallback {
  score: number | null;
  count: number;
}

interface DrivingMetricGridProps {
  metrics: SprintDrivingMetrics;
  previous: SprintDrivingMetrics | null;
  who5Fallback?: DrivingMetricWho5Fallback;
}

function deltaFor(
  metric: DrivingMetricKey,
  current: SprintDrivingMetrics,
  previous: SprintDrivingMetrics | null,
  t: (key: string, fallback: string, options?: Record<string, unknown>) => string,
): { text: string; tone: MetricTone; label: string } | undefined {
  if (!previous) return undefined;
  const comparable = metric === 'who5' || (current.source ?? 'close') === (previous.source ?? 'close');
  if (!comparable) return undefined;

  const currentValue = drivingMetricValue(metric, current);
  const previousValue = drivingMetricValue(metric, previous);
  if (currentValue === null || previousValue === null) return undefined;

  const delta = currentValue - previousValue;
  const better = metric === 'quality' ? delta <= 0 : delta >= 0;
  const tone: MetricTone = delta === 0 ? 'neutral' : better ? 'success' : 'danger';
  return {
    text: formatDrivingMetricDelta(metric, delta),
    tone,
    label: t('sprint.report.vsPrev', 'vs prev {{value}}', {
      value: formatDrivingMetric(metric, previous),
    }),
  };
}

const WHO5_KO_MAX = 50;
const WHO5_NOK_MAX = 70;

type Who5Status = 'ok' | 'nok' | 'ko';

const WHO5_STATUS_KEY: Record<Who5Status, string> = {
  ok: 'sprint.driving.who5Ok',
  nok: 'sprint.driving.who5Nok',
  ko: 'sprint.driving.who5Ko',
};

/**
 * Single evaluation of the WHO-5 cutoffs. The chip tone and the status label
 * both read from here so they can never disagree.
 */
function evaluateWho5(
  score: number | null,
): { tone: MetricTone; status: Who5Status } | null {
  if (score === null) return null;
  if (score <= WHO5_KO_MAX) return { tone: 'danger', status: 'ko' };
  if (score <= WHO5_NOK_MAX) return { tone: 'warning', status: 'nok' };
  return { tone: 'success', status: 'ok' };
}

/**
 * Shared five-card Driving Metrics grid. The same record renders identically in
 * the live report dialog and the read-only sprint history, so goal formatting
 * and the WHO-5 thresholds live in one place.
 */
export const DrivingMetricGrid = memo(function DrivingMetricGrid({
  metrics,
  previous,
  who5Fallback,
}: DrivingMetricGridProps) {
  const { t } = useTranslation();
  const speedTone = metricToneForValue(metrics.speed, metrics.speedGoal);
  const qualityTone = metricToneForFailure(metrics.quality, metrics.qualityGoal);
  const effectivenessTone =
    metrics.effectiveness === null
      ? 'neutral'
      : metricToneForValue(metrics.effectiveness, metrics.effectivenessGoal);
  const impactTone = metricToneForValue(metrics.impact, metrics.impactGoal);
  const { score: who5, count: who5Count } = resolveWho5(metrics, who5Fallback);
  const who5Evaluation = evaluateWho5(who5);
  const isAppRecord = (metrics.source ?? 'close') !== 'driving-metrics';
  const speedDelta = deltaFor('speed', metrics, previous, t);
  const qualityDelta = deltaFor('quality', metrics, previous, t);
  const effectivenessDelta = deltaFor('effectiveness', metrics, previous, t);
  const impactDelta = deltaFor('impact', metrics, previous, t);
  const who5Delta = deltaFor('who5', metrics, previous, t);
  const previousValue = (
    metric: DrivingMetricKey,
    delta: ReturnType<typeof deltaFor>,
  ) =>
    previous && !delta
      ? t('sprint.report.previousValue', 'Previous {{value}}', {
          value: formatDrivingMetric(metric, previous),
        })
      : undefined;

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
      <DrivingMetricCard
        label={
          isAppRecord
            ? t('sprint.driving.speed', 'Speed (high impact / EFT / week)')
            : t('sprint.driving.speedPrs', 'Speed (Total PRs)')
        }
        value={formatDrivingMetric('speed', metrics)}
        goal={t('sprint.driving.speedGoal', 'Goal ≥ {{goal}}', {
          goal: metrics.speedGoal.toFixed(2),
        })}
        hint={
          isAppRecord && metrics.completedHighImpactTasks !== undefined
            ? t('sprint.driving.speedHint', '{{count}} completed high-impact tasks', {
                count: metrics.completedHighImpactTasks,
              })
            : undefined
        }
        tone={speedTone}
        status={t(`metrics.card.status.${speedTone}`)}
        delta={speedDelta}
        previous={previousValue('speed', speedDelta)}
      />
      <DrivingMetricCard
        label={t('sprint.driving.quality', 'Quality (CFR)')}
        value={formatDrivingMetric('quality', metrics)}
        goal={t('sprint.driving.qualityGoal', 'Goal ≤ {{goal}}%', {
          goal: metrics.qualityGoal.toFixed(2),
        })}
        tone={qualityTone}
        status={t(`metrics.card.status.${qualityTone}`)}
        delta={qualityDelta}
        previous={previousValue('quality', qualityDelta)}
      />
      <DrivingMetricCard
        label={t('sprint.driving.effectiveness', 'Effectiveness (DXI)')}
        value={formatDrivingMetric('effectiveness', metrics)}
        goal={t('sprint.driving.effectivenessGoal', 'Goal ≥ {{goal}}%', {
          goal: metrics.effectivenessGoal,
        })}
        hint={
          isAppRecord
            ? t('sprint.driving.effectivenessHint', 'Team Quality of Life Index')
            : undefined
        }
        tone={effectivenessTone}
        status={
          metrics.effectiveness === null
            ? undefined
            : t(`metrics.card.status.${effectivenessTone}`)
        }
        delta={effectivenessDelta}
        previous={previousValue('effectiveness', effectivenessDelta)}
      />
      <DrivingMetricCard
        label={t('sprint.driving.impact', 'Impact')}
        value={formatDrivingMetric('impact', metrics)}
        goal={t('sprint.driving.impactGoal', 'Goal ≥ {{goal}}%', {
          goal: metrics.impactGoal.toFixed(2),
        })}
        hint={t('sprint.driving.impactHint', 'Time on new capabilities')}
        tone={impactTone}
        status={t(`metrics.card.status.${impactTone}`)}
        delta={impactDelta}
        previous={previousValue('impact', impactDelta)}
      />
      <DrivingMetricCard
        label={t('sprint.driving.who5', 'Team WHO-5 avg')}
        value={formatDrivingMetric('who5', metrics, who5)}
        goal={t('sprint.driving.who5Goal', 'OK > {{ok}} · NOK ≤ {{nok}} · KO! ≤ {{ko}}', {
          ok: WHO5_NOK_MAX,
          nok: WHO5_NOK_MAX,
          ko: WHO5_KO_MAX,
        })}
        hint={
          who5Count > 0
            ? t('sprint.driving.who5Hint', '{{count}} team responses', {
                count: who5Count,
              })
            : undefined
        }
        tone={who5Evaluation?.tone ?? 'neutral'}
        status={who5Evaluation ? t(WHO5_STATUS_KEY[who5Evaluation.status]) : undefined}
        delta={who5Delta}
        previous={previousValue('who5', who5Delta)}
      />
    </div>
  );
});

/** Metric order, labels and formatter for the compact one-line summary. */
const COMPACT_DRIVING_METRICS: {
  key: DrivingMetricKey;
  labelKey: string;
  fallback: string;
}[] = [
  { key: 'speed', labelKey: 'sprint.driving.speedShort', fallback: 'Speed' },
  { key: 'quality', labelKey: 'sprint.driving.qualityShort', fallback: 'CFR' },
  {
    key: 'effectiveness',
    labelKey: 'sprint.driving.effectivenessShort',
    fallback: 'DXI',
  },
  { key: 'impact', labelKey: 'sprint.driving.impactShort', fallback: 'Impact' },
  { key: 'who5', labelKey: 'sprint.driving.who5Short', fallback: 'WHO-5' },
];

/**
 * The five compact metric chips shared by the sprint-history list and the
 * driving-metrics report list. Keeping the metric order, label keys and
 * formatter here stops the two lists from drifting apart.
 */
export const CompactDrivingMetricSummary = memo(function CompactDrivingMetricSummary({
  metrics,
  who5Override,
}: {
  metrics: SprintDrivingMetrics;
  who5Override?: number | null;
}) {
  const { t } = useTranslation();
  return (
    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
      {COMPACT_DRIVING_METRICS.map(({ key, labelKey, fallback }) => (
        <span key={key}>
          {t(labelKey, fallback)}{' '}
          <span className="font-semibold text-foreground">
            {formatDrivingMetric(key, metrics, key === 'who5' ? who5Override : undefined)}
          </span>
        </span>
      ))}
    </div>
  );
});
