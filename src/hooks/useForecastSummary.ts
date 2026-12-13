import { useUserSettings } from '@/hooks/useUserSettings';
import { useIndividualMetrics } from '@/hooks/useIndividualMetrics';
import type { IndividualMetricsState } from '@/hooks/useIndividualMetrics';

/**
 * Current-month forecast headline values for the signed-in user.
 *
 * Person-level: the server (or the browser adapter) aggregates the user's tasks
 * across every scope the caller can read, so navigating the circle mini-map no
 * longer changes these numbers. Shares the computation with the Forecast tab.
 *
 * Returns the hook's discriminated load state directly, so a consumer cannot
 * read headline numbers unless the load succeeded. There is no zeroed fallback:
 * a failed request must be shown (or hidden), never rendered as `0h / +0%`.
 */
export function useForecastSummary(): IndividualMetricsState {
  const { userId } = useUserSettings();
  const now = new Date();
  return useIndividualMetrics({
    userId,
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    monthsForward: 0,
  });
}
