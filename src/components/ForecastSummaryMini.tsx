import React from 'react';
import { useTranslation } from 'react-i18next';
import { useForecastSummary } from '@/hooks/useForecastSummary';
import { useSettingsContext } from '@/context/SettingsContext';

/**
 * Spotlight mini card for the current-month forecast headline values. The
 * projected and due hours are set on a diagonal (projected upper-left, due
 * lower-right) with a hairline slash between them, so the pair reads as one
 * fraction while spreading vertically like the neighbouring sparklines. The
 * projected hourly balance is reduced to its coloured pill in the corner.
 */
interface ForecastSummaryMiniProps {
  width?: number;
  height?: number;
}

export const ForecastSummaryMini: React.FC<ForecastSummaryMiniProps> = ({
  width = 132,
  height = 64,
}) => {
  const { t } = useTranslation();
  const { settings } = useSettingsContext();
  const summary = useForecastSummary();

  if (summary.status === 'idle' || summary.status === 'loading') return null;

  // A failed load must never masquerade as `0h / +0%`. Fail visibly instead of
  // rendering fabricated zeros (matches the Forecast tab and HourlyBalance).
  if (summary.status === 'error') {
    return (
      <div className="flex flex-col items-start gap-0.5">
        <span className="text-[10px] text-muted-foreground">{t('metrics.tab.forecast', 'Forecast')}</span>
        <div
          className="flex items-center justify-center rounded-md border border-dashed px-2 text-center text-xs leading-tight text-muted-foreground"
          style={{ width, height }}
          role="status"
        >
          {t('errors.staleChunk')}
        </div>
      </div>
    );
  }

  const upper = settings.hourlyBalanceLimitUpper;
  const lower = settings.hourlyBalanceLimitLower;
  const ratio = summary.data.workloadRatio;
  const hoursProjected = summary.data.projected.totalTimeExpandedInHours;
  const hoursDue = summary.data.projected.hoursDue;
  const totalProjectedBalance = Math.round(summary.data.totalProjectedBalance * 10) / 10;
  const badgeClass =
    ratio > upper || ratio < lower
      ? 'bg-red-100 text-red-700'
      : ratio > upper * 0.6 || ratio < lower * 0.6
        ? 'bg-amber-100 text-amber-700'
        : 'bg-green-100 text-green-700';
  const percent = `${ratio > 0 ? '+' : ''}${Math.round(ratio * 100)}%`;
  const balanceLabel = t('metrics.forecast.newBalance');
  const accessibleLabel = `${t('metrics.forecast.hoursProjected')} ${hoursProjected}, ${t('metrics.forecast.hoursDue')} ${hoursDue}, ${balanceLabel} ${percent}`;

  return (
    <div className="flex flex-col items-start gap-0.5">
      <span className="text-[10px] text-muted-foreground">{t('metrics.tab.forecast', 'Forecast')}</span>
      <div className="relative" style={{ width, height }} role="img" aria-label={accessibleLabel} title={accessibleLabel}>
        <svg viewBox={`0 0 ${width} ${height}`} className="absolute inset-0 h-full w-full" aria-hidden="true">
          <line
            x1={width * 0.36}
            y1={height * 0.75}
            x2={width * 0.58}
            y2={height * 0.31}
            stroke="hsl(var(--muted-foreground))"
            strokeOpacity={0.35}
            strokeWidth={2}
            strokeLinecap="round"
          />
        </svg>
        <span className="absolute left-3 top-1.5 text-base font-bold leading-none tracking-tight tabular-nums">
          {hoursProjected}
          <span className="ml-0.5 align-top text-[10px] font-normal text-muted-foreground">h</span>
        </span>
        <span className="absolute bottom-1.5 right-3 text-base font-bold leading-none tracking-tight tabular-nums">
          {hoursDue}
          <span className="ml-0.5 align-top text-[10px] font-normal text-muted-foreground">h</span>
        </span>
        <span
          className={`absolute right-0 top-1.5 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${badgeClass}`}
          title={`${balanceLabel}: ${totalProjectedBalance} h (${percent})`}
          aria-label={`${balanceLabel}: ${percent}`}
        >
          {percent}
        </span>
      </div>
    </div>
  );
};
