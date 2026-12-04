import React from "react";
import { useTranslation } from "react-i18next";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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

  const getCardClass = () => {
    if (frequency >= highImpactTaskGoal) {
      return "bg-green-100 border-l-4 border-green-500";
    }
    const difference = ((frequency - highImpactTaskGoal) / highImpactTaskGoal) * 100;
    if (difference >= -30) {
      return "bg-orange-100 border-l-4 border-orange-500";
    }
    return "bg-red-100 border-l-4 border-red-500";
  };

  return (
    <Card className={`h-42 ${getCardClass()}`}>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium">{t('metrics.card.highImpactTitle')}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">
          {formattedFrequency}
        </div>
        <CardDescription className="text-xs mt-1">
          {t('metrics.card.highImpactDescription', { goal: highImpactTaskGoal.toFixed(2), weeks: weeksComputation })}
        </CardDescription>
      </CardContent>
    </Card>
  );
};

export default HighImpactTaskMetric;