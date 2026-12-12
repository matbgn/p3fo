import { describe, it, expect } from 'vitest';
import i18next from 'i18next';
import { getVotingStrings, type Locale } from './voting-i18n';

const LOCALES: Locale[] = ['en', 'fr', 'de'];

describe('voting i18n', () => {
  it('follows a language change without a page reload', () => {
    // The resolved locale is cached (it is read per rendered cell), so the
    // cache must be dropped when i18next switches language.
    const previous = i18next.language;
    try {
      i18next.language = 'en';
      i18next.emit('languageChanged', 'en');
      expect(getVotingStrings()).toBe(getVotingStrings('en'));

      i18next.language = 'fr';
      i18next.emit('languageChanged', 'fr');
      expect(getVotingStrings()).toBe(getVotingStrings('fr'));
    } finally {
      i18next.language = previous;
      i18next.emit('languageChanged', previous);
    }
  });

  it.each(LOCALES)('exposes the attendance mode in %s', (locale) => {
    const strings = getVotingStrings(locale);
    expect(strings.modes.ATTENDANCE).toBeTruthy();
    expect(strings.modeDescriptions.ATTENDANCE).toBeTruthy();
    expect(strings.attendanceOptions.going).toBeTruthy();
    expect(strings.attendanceOptions.maybe).toBeTruthy();
    expect(strings.attendanceOptions.notGoing).toBeTruthy();
    expect(strings.attendance.attendees).toBeTruthy();
    expect(strings.messages.attendancePrompt).toBeTruthy();
  });

  it.each(LOCALES)('exposes the poker planning mode in %s', (locale) => {
    const strings = getVotingStrings(locale);
    expect(strings.modes.POKER_PLANNING).toBeTruthy();
    expect(strings.modeDescriptions.POKER_PLANNING).toBeTruthy();
    expect(strings.poker.animals.mouse).toBeTruthy();
    expect(strings.poker.animals.elephant).toBeTruthy();
  });

  it.each(LOCALES)('exposes the points-budget variations in %s', (locale) => {
    const strings = getVotingStrings(locale);
    expect(strings.modes.POINTS).toBeTruthy();
    expect(strings.modeDescriptions.POINTS).toBeTruthy();
    for (const preset of ['flexible', 'monopoly', 'custom'] as const) {
      expect(strings.budget.presets[preset]).toBeTruthy();
    }
    expect(strings.budget.total).toBeTruthy();
    expect(strings.budget.submitAllocation).toBeTruthy();
    expect(strings.labels.sortByTotal).toBeTruthy();
  });

  it('localizes animal card names', () => {
    expect(getVotingStrings('fr').poker.animals.mouse).toBe('Souris');
    expect(getVotingStrings('de').poker.animals.elephant).toBe('Elefant');
  });

  it.each(LOCALES)('exposes the scheduling mode and editor in %s', (locale) => {
    const strings = getVotingStrings(locale);
    expect(strings.modes.SCHEDULING).toBeTruthy();
    expect(strings.modeDescriptions.SCHEDULING).toBeTruthy();
    for (const key of [
      'timezone',
      'dateRange',
      'dailyStart',
      'dailyEnd',
      'duration',
      'minutes',
      'slotCount',
      'noSlots',
      'available',
      'ifNeeded',
      'unavailable',
      'unavailableNoAnswer',
      'coverage',
      'everyoneAvailable',
      'everyoneCanAttendIfNeeded',
      'selectAllAvailable',
      'clearAll',
      'bestTimes',
      'heatmap',
      'participants',
      'addToCalendar',
      'winningTime',
      'helpText',
    ] as const) {
      expect(strings.scheduling[key]).toBeTruthy();
    }
    for (const key of [
      'sectionTitle',
      'timezone',
      'timezoneHelp',
      'dates',
      'datesHelp',
      'dateRange',
      'startDate',
      'endDate',
      'weekdays',
      'weekdaysHelp',
      'dailyStart',
      'dailyEnd',
      'granularity',
      'granularityHelp',
      'duration',
      'durationHelp',
      'allowIfNeeded',
      'maxSlots',
      'maxSlotsHelp',
      'generateSlots',
      'slotCount',
      'preview',
      'noSlots',
      'removeSlot',
      'addDate',
      'removeDate',
      'minutesUnit',
      'fifteenMinutes',
      'thirtyMinutes',
      'sixtyMinutes',
    ] as const) {
      expect(strings.schedulingEditor[key]).toBeTruthy();
    }
  });

  it('uses a complete new-vote label without a doubled adjective', () => {
    expect(getVotingStrings('en').pages.newConsultation).toBe('New Consultation');
    expect(getVotingStrings('en').pages.newDecision).toBe('New Decision');
    expect(getVotingStrings('fr').pages.newConsultation).toBe('Nouvelle consultation');
    expect(getVotingStrings('fr').pages.newDecision).toBe('Nouvelle décision');
    expect(getVotingStrings('de').pages.newConsultation).toBe('Neue Konsultation');
    expect(getVotingStrings('de').pages.newDecision).toBe('Neuer Entscheid');
    for (const locale of LOCALES) {
      const { pages } = getVotingStrings(locale);
      expect(pages.newConsultation).not.toMatch(/^(Nouveau|Neu|New)\s+(Nouvelle|Neue|Neuer|New)\b/i);
      expect(pages.newDecision).not.toMatch(/^(Nouveau|Neu|New)\s+(Nouvelle|Neue|Neuer|New)\b/i);
    }
  });
});
