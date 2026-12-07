import type { DriveStep } from 'driver.js';

/**
 * Bump this when the tour content or targets change materially. Users whose
 * `productTourVersion` is lower than this value see the tour again once.
 */
export const PRODUCT_TOUR_VERSION = 2;

export type TourStepId =
  | 'welcome'
  | 'navigation'
  | 'umbrella'
  | 'quick-timer'
  | 'notifications'
  | 'next-task'
  | 'task-card'
  | 'settings';

export type TourStepAction = 'show-umbrella';

export interface TourStepDefinition {
  id: TourStepId;
  /** CSS selector for the element to highlight. Omit for a centered step. */
  target?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  /** Side effect to run while this step is active. */
  action?: TourStepAction;
}

/**
 * Ordered tour steps. Targets are stable `data-tour` attributes rather than
 * Tailwind classes or text, so restyling or translating the UI cannot break
 * the tour.
 */
export const TOUR_STEPS: TourStepDefinition[] = [
  { id: 'welcome', side: 'bottom' },
  { id: 'navigation', target: '[data-tour="view-switcher"]', side: 'bottom', align: 'start' },
  {
    id: 'umbrella',
    // A fixed, invisible anchor that mirrors the umbrella's on-screen
    // position. It exists even while the umbrella is closed, so the step can
    // be built before the overlay is opened by the step action.
    target: '[data-tour="umbrella-anchor"]',
    side: 'bottom',
    align: 'center',
    action: 'show-umbrella',
  },
  { id: 'quick-timer', target: '[data-tour="quick-timer"]', side: 'bottom' },
  { id: 'notifications', target: '[data-tour="notifications"]', side: 'bottom', align: 'end' },
  { id: 'next-task', target: '[data-tour="next-task"]', side: 'bottom', align: 'start' },
  { id: 'task-card', target: '[data-tour="task-card"]', side: 'right', align: 'start' },
  { id: 'settings', target: '[data-tour="settings-entry"]', side: 'bottom', align: 'end' },
];

export interface BuildTourStepsOptions {
  translate: (key: string) => string;
  isVisible?: (element: Element) => boolean;
  /** Called when a step with an `action` is highlighted. */
  onActionStart?: (action: TourStepAction) => void;
  /** Called when a step with an `action` is left or the tour is destroyed. */
  onActionEnd?: (action: TourStepAction) => void;
}

/**
 * Resolve the static registry into driver.js steps for the current DOM.
 * Steps whose target is hidden or absent (disabled module, focus mode, empty
 * board) are skipped instead of pointing at an invisible element.
 */
export function buildTourSteps({
  translate,
  isVisible,
  onActionStart,
  onActionEnd,
}: BuildTourStepsOptions): DriveStep[] {
  return TOUR_STEPS.flatMap<DriveStep>((definition) => {
    const popover = {
      title: translate(`tour.steps.${definition.id}.title`),
      description: translate(`tour.steps.${definition.id}.description`),
      side: definition.side,
      align: definition.align,
    };

    const action = definition.action;
    const actionHooks: Pick<DriveStep, 'onHighlightStarted' | 'onDeselected'> =
      action
        ? {
            onHighlightStarted: () => onActionStart?.(action),
            onDeselected: () => onActionEnd?.(action),
          }
        : {};

    if (!definition.target) {
      return [{ popover, ...actionHooks }];
    }

    if (typeof document === 'undefined') return [];
    const candidates = Array.from(document.querySelectorAll(definition.target));
    // Pick the first visible match: keep-alive view slots can hold hidden
    // copies of the same component before the active one in DOM order.
    const element = isVisible ? candidates.find(isVisible) : candidates[0];
    if (!element) return [];

    return [{ element, popover, ...actionHooks }];
  });
}
