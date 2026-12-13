import React from "react";
import { useTranslation } from "react-i18next";
import { MetricStatusCard } from "@/components/MetricStatusCard";
import { metricToneForValue } from "@/lib/metric-tone";
import { useTaskMetrics } from "@/hooks/useTaskMetrics";
import { useSettingsContext } from "@/context/SettingsContext";
import { calculateTimeSpentOnNewCapabilities } from "@/lib/metrics";

const NewCapabilitiesMetric: React.FC = () => {
  const { t } = useTranslation();
  const { tasks, taskMap, highImpactMap } = useTaskMetrics();
  const { settings } = useSettingsContext();

  const weeksComputation = settings.weeksComputation;
  const goal = settings.newCapabilitiesGoal;

  const { percentage } = calculateTimeSpentOnNewCapabilities(tasks, weeksComputation, taskMap, highImpactMap);

  const formattedPercentage = percentage.toFixed(1);
  const tone = metricToneForValue(percentage, goal);

  return (
    <MetricStatusCard
      title={t('metrics.card.newCapabilitiesTitle')}
      value={`${formattedPercentage}%`}
      description={t('metrics.card.newCapabilitiesDescription', {
        goal: goal.toFixed(2),
        weeks: weeksComputation,
      })}
      tone={tone}
      statusLabel={t(`metrics.card.status.${tone}`)}
    />
  );
};

export default NewCapabilitiesMetric;
