import React from "react";
import { useTranslation } from "react-i18next";
import { MetricStatusCard } from "@/components/MetricStatusCard";
import { metricToneForFailure } from "@/lib/metric-tone";
import { useTaskMetrics } from "@/hooks/useTaskMetrics";
import { useSettingsContext } from "@/context/SettingsContext";
import { calculateFailureRate } from "@/lib/metrics";

const FailureRateMetric: React.FC = () => {
  const { t } = useTranslation();
  const { tasks } = useTaskMetrics();
  const { settings } = useSettingsContext();

  const weeksComputation = settings.weeksComputation;
  const failureRateGoal = settings.failureRateGoal;

  const failureRate = calculateFailureRate(tasks, weeksComputation);

  const formattedFailureRate = failureRate.toFixed(2);
  const tone = metricToneForFailure(failureRate, failureRateGoal);

  return (
    <MetricStatusCard
      title={t('metrics.card.failureRateTitle')}
      value={`${formattedFailureRate}%`}
      description={t('metrics.card.failureRateDescription', {
        goal: failureRateGoal.toFixed(2),
        weeks: weeksComputation,
      })}
      tone={tone}
      statusLabel={t(`metrics.card.status.${tone}`)}
    />
  );
};

export default FailureRateMetric;
