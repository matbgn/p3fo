import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildTourSteps, TOUR_STEPS, PRODUCT_TOUR_VERSION } from './tour-steps';

const translate = (key: string) => key;
const LOCALES = ['en', 'fr', 'de'] as const;

interface LocaleFile {
  tour: {
    progress: string;
    replay: string;
    steps: Record<string, { title: string; description: string }>;
  };
}

const loadLocale = (locale: string): LocaleFile =>
  JSON.parse(
    readFileSync(resolve(process.cwd(), `public/locales/${locale}/translation.json`), 'utf8'),
  ) as LocaleFile;

describe('product tour step registry', () => {
  it('has copy for every step in every supported locale', () => {
    for (const locale of LOCALES) {
      const translation = loadLocale(locale);
      for (const step of TOUR_STEPS) {
        expect(translation.tour.steps[step.id].title, `${locale}:${step.id}.title`).toBeTruthy();
        expect(
          translation.tour.steps[step.id].description,
          `${locale}:${step.id}.description`,
        ).toBeTruthy();
      }
      expect(translation.tour.progress).toContain('{{current}}');
      expect(translation.tour.progress).toContain('{{total}}');
      expect(translation.tour.replay).toBeTruthy();
    }
  });

  it('always includes the centered welcome step', () => {
    document.body.innerHTML = '';
    const steps = buildTourSteps({ translate });
    expect(steps).toHaveLength(1);
    expect(steps[0].element).toBeUndefined();
    expect(steps[0].popover?.title).toBe('tour.steps.welcome.title');
  });

  it('includes present targets and skips missing ones', () => {
    document.body.innerHTML =
      '<div data-tour="view-switcher"></div><div data-tour="quick-timer"></div>';

    const steps = buildTourSteps({ translate });
    const targets = steps.map((step) =>
      step.element instanceof HTMLElement ? step.element.dataset.tour : undefined,
    );

    expect(targets).toContain('view-switcher');
    expect(targets).toContain('quick-timer');
    expect(targets).not.toContain('notifications');
    expect(steps[0].element).toBeUndefined();
  });

  it('prefers the first visible match when duplicates exist', () => {
    document.body.innerHTML = `
      <div data-tour="task-card" data-hidden="true"></div>
      <div data-tour="task-card" data-hidden="false"></div>
    `;
    const isVisible = (element: Element) =>
      (element as HTMLElement).dataset.hidden === 'false';

    const steps = buildTourSteps({ translate, isVisible });
    const cardStep = steps.find(
      (step) =>
        step.element instanceof HTMLElement && step.element.dataset.tour === 'task-card',
    );

    expect(cardStep).toBeDefined();
    expect((cardStep?.element as HTMLElement).dataset.hidden).toBe('false');
  });

  it('skips targets reported as hidden', () => {
    document.body.innerHTML = '<div data-tour="view-switcher"></div>';
    const steps = buildTourSteps({ translate, isVisible: () => false });
    expect(steps).toHaveLength(1);
    expect(steps[0].element).toBeUndefined();
  });

  it('exposes a positive tour version', () => {
    expect(PRODUCT_TOUR_VERSION).toBeGreaterThan(0);
  });
});
