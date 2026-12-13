import React from 'react';
import { useTranslation } from 'react-i18next';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import type { IndividualMetricsResult } from '@/lib/individual-metrics';
import type { IndividualMetricsState } from '@/hooks/useIndividualMetrics';

interface IndividualMetricsBoundaryProps {
  state: IndividualMetricsState;
  /** Forwarded to the loading spinner. */
  className?: string;
  children: (data: IndividualMetricsResult) => React.ReactNode;
}

/**
 * Single place that renders the loading spinner and the visible failure state
 * for a `useIndividualMetrics` result.
 *
 * Centralising it means every metrics surface (Forecast tab, HourlyBalance)
 * handles a failed load identically, and none of them can render zero balances
 * as if the person had no work. It also keeps the spinner and stale-chunk
 * message from drifting between surfaces.
 */
export const IndividualMetricsBoundary: React.FC<IndividualMetricsBoundaryProps> = ({
  state,
  className = 'h-full',
  children,
}) => {
  const { t } = useTranslation();

  if (state.status === 'loading') {
    return <LoadingSpinner className={className} />;
  }

  if (state.status === 'error') {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
        {t('errors.staleChunk')}
      </div>
    );
  }

  if (state.status === 'idle') {
    return null;
  }

  return <>{children(state.data)}</>;
};
