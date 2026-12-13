import React from "react";
import { useTranslation } from "react-i18next";
import { MetricStatusCard } from "@/components/MetricStatusCard";
import { metricToneForValue } from "@/lib/metric-tone";
import { useQLI } from "@/hooks/useQLI";
import { useSettingsContext } from "@/context/SettingsContext";

const QualityOfLifeIndexMetric: React.FC = () => {
  const { t } = useTranslation();
  const { data, loading, error } = useQLI();
  const { settings } = useSettingsContext();

  // Get goal from combined settings
  const goal = settings.qliGoal;

  const qliTitle = t('metrics.card.qliTitle');

  if (loading) {
    return (
      <MetricStatusCard
        title={qliTitle}
        value={t('metrics.card.qliLoading')}
        description={t('metrics.card.qliCalculating')}
        tone="neutral"
      />
    );
  }

  if (error) {
    return (
      <MetricStatusCard
        title={qliTitle}
        value={<span className="text-destructive">{t('metrics.card.qliError')}</span>}
        description={error}
        tone="neutral"
      />
    );
  }

  if (!data) {
    return (
      <MetricStatusCard
        title={qliTitle}
        value={t('metrics.card.qliNoData')}
        description={t('metrics.card.qliNoDataDescription')}
        tone="neutral"
      />
    );
  }

  const tone = metricToneForValue(data.score, goal);

  return (
    <MetricStatusCard
      title={qliTitle}
      value={`${data.score}%`}
      description={t('metrics.card.qliDescription', { goal })}
      tone={tone}
      statusLabel={t(`metrics.card.status.${tone}`)}
    />
  );
};

export default QualityOfLifeIndexMetric;
