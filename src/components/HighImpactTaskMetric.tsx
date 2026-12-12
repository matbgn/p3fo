import React from "react";
import { useTranslation } from "react-i18next";
import { MetricStatusCard } from "@/components/MetricStatusCard";
import { metricToneForValue } from "@/lib/metric-tone";
import { useTaskMetrics } from "@/hooks/useTaskMetrics";
import { useSettingsContext } from "@/context/SettingsContext";
import { useUsersContext } from "@/context/UsersContext";
import { calculateHighImpactTaskFrequencyPerEFT, UserWorkload } from "@/lib/metrics";

const HighImpactTaskMetric: React.FC = () => {
  const { t } = useTranslation();
  const { tasks, taskMap, highImpactMap } = useTaskMetrics();
  const { settings } = useSettingsContext();
  const { activeUsers } = useUsersContext();

  const weeksComputation = settings.weeksComputation;
  const highImpactTaskGoal = settings.highImpactTaskGoal;

  const userWorkloads: UserWorkload[] = activeUsers.map(u => ({
    userId: u.userId,
    workload: u.workload ?? 0,
  }));

  const frequency = calculateHighImpactTaskFrequencyPerEFT(tasks, weeksComputation, userWorkloads, taskMap, highImpactMap);

  const formattedFrequency = frequency.toFixed(1);
  const tone = metricToneForValue(frequency, highImpactTaskGoal);

  return (
    <MetricStatusCard
      title={t('metrics.card.highImpactTitle')}
      value={formattedFrequency}
      description={t('metrics.card.highImpactDescription', {
        goal: highImpactTaskGoal.toFixed(2),
        weeks: weeksComputation,
      })}
      tone={tone}
      statusLabel={t(`metrics.card.status.${tone}`)}
    />
  );
};

export default HighImpactTaskMetric;
