import type { DriveStep } from 'driver.js';

/**
 * Bump this when the tour content or targets change materially. Users whose
 * `productTourVersion` is lower than this value see the tour again once.
 */
export const PRODUCT_TOUR_VERSION = 1;

export type TourStepId =
  | 'welcome'
  | 'navigation'
  | 'quick-timer'
  | 'notifications'
  | 'next-task'
  | 'task-card'
  | 'settings';

export interface TourStepDefinition {
  id: TourStepId;
  /** CSS selector for the element to highlight. Omit for a centered step. */
  target?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
}

/**
 * Ordered tour steps. Targets are stable `data-tour` attributes rather than
 * Tailwind classes or text, so restyling or translating the UI cannot break
 * the tour.
 */
export const TOUR_STEPS: TourStepDefinition[] = [
  { id: 'welcome', side: 'bottom' },
  { id: 'navigation', target: '[data-tour="view-switcher"]', side: 'bottom', align: 'start' },
  { id: 'quick-timer', target: '[data-tour="quick-timer"]', side: 'bottom' },
  { id: 'notifications', target: '[data-tour="notifications"]', side: 'bottom', align: 'end' },
  { id: 'next-task', target: '[data-tour="next-task"]', side: 'bottom', align: 'start' },
  { id: 'task-card', target: '[data-tour="task-card"]', side: 'right', align: 'start' },
  { id: 'settings', target: '[data-tour="settings-entry"]', side: 'bottom', align: 'end' },
];

export interface BuildTourStepsOptions {
  translate: (key: string) => string;
  isVisible?: (element: Element) => boolean;
}

/**
 * Resolve the static registry into driver.js steps for the current DOM.
 * Steps whose target is hidden or absent (disabled module, focus mode, empty
 * board) are skipped instead of pointing at an invisible element.
 */
export function buildTourSteps({ translate, isVisible }: BuildTourStepsOptions): DriveStep[] {
  return TOUR_STEPS.flatMap<DriveStep>((definition) => {
    const popover = {
      title: translate(`tour.steps.${definition.id}.title`),
      description: translate(`tour.steps.${definition.id}.description`),
      side: definition.side,
      align: definition.align,
    };

    if (!definition.target) {
      return [{ popover }];
    }

    if (typeof document === 'undefined') return [];
    const candidates = Array.from(document.querySelectorAll(definition.target));
    // Pick the first visible match: keep-alive view slots can hold hidden
    // copies of the same component before the active one in DOM order.
    const element = isVisible ? candidates.find(isVisible) : candidates[0];
    if (!element) return [];

    return [{ element, popover }];
  });
}
