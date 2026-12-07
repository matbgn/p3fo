import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useViewNavigation } from '@/hooks/useView';
import { useUserSettingsContext } from './UserSettingsContext';
import { buildTourSteps, PRODUCT_TOUR_VERSION, TOUR_STEPS } from '@/components/tour/tour-steps';
import type { Driver } from 'driver.js';
import type { ViewType } from './ViewContextDefinition';
import { isModuleEffectivelyDisabled } from '@/lib/persistence-types';

interface StartTourOptions {
  /**
   * View to activate before the tour starts. Defaults to the currently active
   * view so the automatic first-run tour never forces a navigation (which
   * would mount a heavy board mid-load).
   */
  view?: ViewType;
}

interface TourContextValue {
  startTour: (options?: StartTourOptions) => Promise<void>;
}

const TourContext = createContext<TourContextValue | undefined>(undefined);

type ElementWithCheckVisibility = Element & {
  checkVisibility?: (options?: { checkVisibilityCSS?: boolean }) => boolean;
};

/**
 * Visibility test that also rejects elements inside a keep-alive view slot.
 * Those slots use `content-visibility: hidden`, but their descendants still
 * report a non-zero bounding rect, so a plain rect check would happily pick a
 * card from a hidden view.
 *
 * Prefer the native `checkVisibility()`: one call covers display:none,
 * visibility:hidden and content-visibility:hidden (including on ancestors).
 * Walking the ancestor chain with getComputedStyle for every candidate is the
 * expensive part that janked the first paint, so only fall back when the
 * native API is unavailable.
 */
const isVisible = (element: Element): boolean => {
  const nativeCheck = (element as ElementWithCheckVisibility).checkVisibility;
  if (typeof nativeCheck === 'function') {
    if (!nativeCheck.call(element, { checkVisibilityCSS: true })) return false;
  } else {
    for (let current: Element | null = element; current; current = current.parentElement) {
      const style = window.getComputedStyle(current);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.getPropertyValue('content-visibility') === 'hidden'
      ) {
        return false;
      }
    }
  }

  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
};

const hasVisibleTarget = (selector: string): boolean =>
  Array.from(document.querySelectorAll(selector)).some(isVisible);

/**
 * Poll `predicate` until it is true or `timeoutMs` elapses. Evaluations are
 * throttled (default 100 ms) instead of running on every animation frame: the
 * task-card probe rescans the whole document and reads layout, so a per-frame
 * scan over many hidden keep-alive cards janks the first paint badly. The DOM
 * does not change meaningfully between frames for this use case.
 */
const waitFor = (predicate: () => boolean, timeoutMs: number, intervalMs = 100): Promise<boolean> =>
  new Promise((resolve) => {
    if (predicate()) {
      resolve(true);
      return;
    }
    const start = performance.now();
    const tick = () => {
      if (predicate()) {
        resolve(true);
        return;
      }
      if (performance.now() - start >= timeoutMs) {
        resolve(false);
        return;
      }
      setTimeout(tick, intervalMs);
    };
    setTimeout(tick, intervalMs);
  });

export const TourProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { t } = useTranslation();
  const { view, setView, disabledModules } = useViewNavigation();
  const { completeProductTour } = useUserSettingsContext();

  const driverRef = useRef<Driver | null>(null);
  const startGuardRef = useRef(false);
  const unmountingRef = useRef(false);

  // Keep latest values available to callbacks created before the next render.
  const translateRef = useRef(t);
  translateRef.current = t;
  const completeRef = useRef(completeProductTour);
  completeRef.current = completeProductTour;
  // Track the current view in a ref so startTour can stay referentially stable
  // across navigation. A `view` dependency would rebuild startTour (and the
  // context value) on every view switch, re-rendering every useTour consumer.
  const viewRef = useRef(view);
  viewRef.current = view;
  const disabledModulesRef = useRef(disabledModules);
  disabledModulesRef.current = disabledModules;

  const destroyDriver = useCallback(() => {
    if (!driverRef.current) return;
    try {
      driverRef.current.destroy();
    } catch {
      // The instance may already be gone after a route change.
    }
    driverRef.current = null;
  }, []);

  useEffect(() => {
    unmountingRef.current = false;
    return () => {
      unmountingRef.current = true;
      if (driverRef.current) {
        try {
          driverRef.current.destroy();
        } catch {
          // ignore
        }
        driverRef.current = null;
      }
    };
  }, []);

  const startTour = useCallback(async (options?: StartTourOptions) => {
    if (startGuardRef.current) return;
    startGuardRef.current = true;
    try {
      destroyDriver();

      // Honour an explicitly requested view only when it is actually
      // available. Requesting a disabled module (e.g. replay targeting the
      // focus board after the user disabled Focus) would be redirected by
      // ViewContext's auto-navigate effect, stalling this wait until timeout
      // and then running the tour on an unintended fallback view.
      const requestedView = options?.view;
      const targetView =
        requestedView && !isModuleEffectivelyDisabled(disabledModulesRef.current, requestedView)
          ? requestedView
          : viewRef.current;

      if (viewRef.current !== targetView) {
        setView(targetView);
        await waitFor(() => document.body.dataset.activeView === targetView, 3000);
        // Give the lazy view a frame to paint before probing for targets.
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }

      // The first task row mounts asynchronously; do not block the tour
      // forever when the board is empty. The selector comes from the step
      // registry so a target rename cannot silently strand this probe.
      const taskCardSelector = TOUR_STEPS.find((step) => step.id === 'task-card')?.target;
      if (taskCardSelector) {
        await waitFor(() => hasVisibleTarget(taskCardSelector), 1500);
      }

      // Lazy-load driver.js and its stylesheet so returning users never pay
      // for the tour on first paint.
      const [{ driver }] = await Promise.all([
        import('driver.js'),
        import('driver.js/dist/driver.css'),
      ]);

      const steps = buildTourSteps({
        translate: (key) => translateRef.current(key),
        isVisible,
        onActionStart: (action) => {
          if (action === 'show-umbrella') {
            window.dispatchEvent(new CustomEvent('p3fo:tour-umbrella', { detail: { open: true } }));
          }
        },
        onActionEnd: (action) => {
          if (action === 'show-umbrella') {
            window.dispatchEvent(new CustomEvent('p3fo:tour-umbrella', { detail: { open: false } }));
          }
        },
      });

      const instance = driver({
        animate: true,
        smoothScroll: true,
        allowClose: true,
        overlayClickBehavior: 'nextStep',
        waitForElement: 3000,
        skipMissingElement: true,
        showProgress: true,
        progressText: translateRef.current('tour.progress', {
          current: '{{current}}',
          total: '{{total}}',
        }),
        nextBtnText: translateRef.current('tour.next'),
        prevBtnText: translateRef.current('tour.prev'),
        doneBtnText: translateRef.current('tour.done'),
        closeBtnLabel: translateRef.current('tour.close'),
        popoverClass: 'p3fo-tour-popover',
        steps,
        onDestroyed: () => {
          driverRef.current = null;
          // Persist completion for both "done" and "skip"/overlay close.
          if (!unmountingRef.current) {
            completeRef.current(PRODUCT_TOUR_VERSION);
          }
        },
      });

      driverRef.current = instance;
      instance.drive();
    } catch (error) {
      console.error('Failed to start the product tour:', error);
    } finally {
      startGuardRef.current = false;
    }
  }, [destroyDriver, setView]);

  // Memoize the context value so consumers only re-render when startTour
  // actually changes, not on every navigation.
  const contextValue = useMemo(() => ({ startTour }), [startTour]);

  return (
    <TourContext.Provider value={contextValue}>
      {children}
    </TourContext.Provider>
  );
};

// eslint-disable-next-line react-refresh/only-export-components
export const useTour = (): TourContextValue => {
  const context = useContext(TourContext);
  if (context === undefined) {
    throw new Error('useTour must be used within a TourProvider');
  }
  return context;
};
