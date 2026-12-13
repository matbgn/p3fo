import { useEffect, useRef, useState } from 'react';
import { getPersistenceAdapter } from '@/lib/persistence-factory';
import { eventBus } from '@/lib/events';
import type { IndividualMetricsResult } from '@/lib/individual-metrics';

interface UseIndividualMetricsOptions {
  userId: string;
  year: number;
  month: number;
  monthsForward?: number;
  /** Bump to force a refetch (e.g. the Forecast tab's once-a-minute timer refresh). */
  refreshToken?: number;
  /**
   * Whether the calling surface is visible. The metrics views are kept mounted
   * while hidden (`content-visibility: hidden`), so a hidden surface must not
   * keep refetching the projection on every task/settings change. When `false`
   * the hook neither issues a request nor subscribes to the change events; it
   * resumes on the next `true` render.
   */
  enabled?: boolean;
}

/**
 * Discriminated load state. Consumers must narrow on `status` before reading
 * `data`, so none of them can silently render fabricated zero balances when a
 * request fails (e.g. a version-skewed rolling deploy where an old pod lacks the
 * metrics route). A failed refetch while previous data is present keeps that
 * data under `ready` instead of blanking the view.
 */
export type IndividualMetricsState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; data: IndividualMetricsResult };

/**
 * Deduplicate concurrent identical requests across hook instances: the
 * always-mounted Spotlight summary and the Forecast tab ask for the same
 * `{ user, current month }` and would otherwise both hit the expensive
 * full-history projection. Only in-flight requests are shared; a completed
 * request is evicted so the next event/timer always refetches fresh data.
 */
const inflight = new Map<string, Promise<IndividualMetricsResult>>();

/**
 * Person-level forecast/hourly balance for one user.
 *
 * The adapter computes this on the server (HTTP) or locally (browser), so the
 * metrics surfaces do not need to download and aggregate the whole readable
 * task list on the client. Refetches are debounced because `tasksChanged` also
 * fires while timers tick.
 */
export function useIndividualMetrics({
  userId,
  year,
  month,
  monthsForward = 0,
  refreshToken = 0,
  enabled = true,
}: UseIndividualMetricsOptions): IndividualMetricsState {
  const [state, setState] = useState<IndividualMetricsState>({ status: 'loading' });
  const lastKeyRef = useRef<string>('');

  useEffect(() => {
    if (!userId) {
      setState({ status: 'idle' });
      return;
    }

    // Hidden keep-alive surfaces keep their last result but stop issuing
    // requests and stop listening for change events until they are visible
    // again. Returning without registering a cleanup is safe: React runs the
    // previous effect's cleanup before this body when `enabled` flips.
    if (!enabled) {
      return;
    }

    let cancelled = false;
    let refetchTimer: ReturnType<typeof setTimeout> | null = null;
    const key = `${userId}|${year}|${month}|${monthsForward}`;
    const initial = lastKeyRef.current !== key;
    lastKeyRef.current = key;

    const load = async (isInitial: boolean) => {
      if (isInitial) {
        // Drop the previous user/month so the surface shows a spinner instead
        // of stale numbers for the newly selected identity.
        setState({ status: 'loading' });
      }
      try {
        const adapter = await getPersistenceAdapter();
        let request = inflight.get(key);
        if (!request) {
          request = adapter.getIndividualMetrics({ userId, year, month, monthsForward, now: Date.now() });
          inflight.set(key, request);
          request.then(
            () => inflight.delete(key),
            () => inflight.delete(key),
          );
        }
        const result = await request;
        if (!cancelled) {
          setState({ status: 'ready', data: result });
        }
      } catch (loadError) {
        if (!cancelled) {
          console.error('Error loading individual metrics:', loadError);
          setState((previous) =>
            previous.status === 'ready'
              ? { status: 'ready', data: previous.data }
              : { status: 'error' },
          );
        }
      }
    };

    void load(initial);

    const onChange = () => {
      if (refetchTimer) clearTimeout(refetchTimer);
      refetchTimer = setTimeout(() => { void load(false); }, 400);
    };
    eventBus.subscribe('tasksChanged', onChange);
    eventBus.subscribe('userSettingsChanged', onChange);
    eventBus.subscribe('appSettingsChanged', onChange);

    return () => {
      cancelled = true;
      if (refetchTimer) clearTimeout(refetchTimer);
      eventBus.unsubscribe('tasksChanged', onChange);
      eventBus.unsubscribe('userSettingsChanged', onChange);
      eventBus.unsubscribe('appSettingsChanged', onChange);
    };
  }, [userId, year, month, monthsForward, refreshToken, enabled]);

  return state;
}
