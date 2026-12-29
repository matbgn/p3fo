import { describe, expect, it } from 'vitest';
import type { DreamBoardEntity, DreamSnapshotContent, FertilizationCard } from './persistence-types';
import {
  countSnapshotCards,
  defaultSnapshotTitle,
  extractBoardSnapshotContent,
  isCardHiddenFromViewer,
  isSnapshotModerator,
  maskSnapshotContentForViewer,
  mergeSnapshotContentIntoBoard,
  migrateBoardSnapshotContent,
  snapshotByteSize,
  snapshotHiddenMode,
  SnapshotSchemaVersionError,
} from './board-snapshots';
import { CURRENT_SCHEMA_VERSION } from './schema-version';

const card = (overrides: Partial<FertilizationCard> = {}): FertilizationCard => ({
  id: 'c1',
  columnId: 'facts',
  content: 'Secret',
  authorId: 'u1',
  votes: { u1: 1 },
  offlineVotes: {},
  isRevealed: false,
  ...overrides,
});

const dreamBoard = (overrides: Partial<DreamBoardEntity> = {}): DreamBoardEntity => ({
  moderatorId: 'mod',
  isSessionActive: true,
  columns: [{ id: 'dreams', title: 'Dreams', color: '#fff', isLocked: false }],
  cards: [{ ...card(), timeFrame: '3mo' }],
  groups: [{ id: 'g1', cardIds: ['c1'], columnId: 'dreams', position: 0 }],
  timer: { isRunning: false, startTime: 1, duration: 5 },
  hiddenEdition: true,
  votingMode: 'THUMBS_UP',
  votingPhase: 'IDLE',
  isTimelineExpanded: true,
  timeSortDirection: 'farthest',
  areCursorsVisible: false,
  showAllLinks: true,
  ...overrides,
});

const content = (overrides: Partial<DreamSnapshotContent> = {}): DreamSnapshotContent => ({
  columns: [{ id: 'dreams', title: 'Dreams', color: '#fff', isLocked: false }],
  cards: [{ ...card(), timeFrame: '3mo' }],
  groups: [],
  hiddenEdition: true,
  votingMode: 'THUMBS_UP',
  votingPhase: 'IDLE',
  isTimelineExpanded: false,
  timeSortDirection: 'nearest',
  ...overrides,
});

describe('board snapshot helpers', () => {
  it('extracts only content fields', () => {
    const extracted = extractBoardSnapshotContent('dream', dreamBoard());
    expect(extracted).not.toHaveProperty('timer');
    expect(extracted).not.toHaveProperty('moderatorId');
    expect(extracted).not.toHaveProperty('isSessionActive');
    expect(extracted).not.toHaveProperty('areCursorsVisible');
    expect(extracted.groups).toHaveLength(1);
  });

  it('normalizes absent groups to an empty array', () => {
    const extracted = extractBoardSnapshotContent('dream', dreamBoard({ groups: undefined }));
    expect(extracted.groups).toEqual([]);
  });

  it('merges content while preserving identity and resetting the timer', () => {
    const merged = mergeSnapshotContentIntoBoard('dream', dreamBoard(), content());
    expect(merged.moderatorId).toBe('mod');
    expect(merged.isSessionActive).toBe(true);
    expect(merged.areCursorsVisible).toBe(false);
    expect(merged.timer).toBeNull();
    expect(merged.isTimelineExpanded).toBe(false);
    expect(merged.timeSortDirection).toBe('nearest');
  });

  it('produces an editable localized default title', () => {
    const title = defaultSnapshotTitle(
      'before-restart',
      new Date('2026-12-07T16:40:00Z'),
      'en-GB',
      'Before restart',
    );
    expect(title).toMatch(/^Before restart · /);
    expect(title).toContain('2026');
    expect(defaultSnapshotTitle('manual', new Date(), 'en', 'Manual')).toContain('Manual');
  });

  it('counts cards/groups and measures bytes', () => {
    expect(countSnapshotCards(content())).toEqual({ cardCount: 1, groupCount: 0 });
    expect(snapshotByteSize(content())).toBeGreaterThan(0);
  });

  it('detects hidden cards for others only', () => {
    expect(isCardHiddenFromViewer(true, card(), 'u2')).toBe(true);
    expect(isCardHiddenFromViewer(true, card(), 'u1')).toBe(false);
    expect(isCardHiddenFromViewer(true, card({ isRevealed: true }), 'u2')).toBe(false);
    expect(isCardHiddenFromViewer(true, card({ authorId: null }), 'u1')).toBe(true);
    expect(isCardHiddenFromViewer(false, card(), 'u2')).toBe(false);
  });

  it('keeps masking when either board is hidden', () => {
    expect(snapshotHiddenMode({ hiddenEdition: false }, { hiddenEdition: true })).toBe(true);
    expect(snapshotHiddenMode({ hiddenEdition: true }, { hiddenEdition: false })).toBe(true);
    expect(snapshotHiddenMode({ hiddenEdition: false }, { hiddenEdition: false })).toBe(false);
  });

  it('masks hidden content for non-moderators but not the assigned moderator', () => {
    const visibleBoard = { hiddenEdition: false, moderatorId: 'mod' };
    const masked = maskSnapshotContentForViewer(content(), visibleBoard, 'u2');
    expect(masked.cards[0]).toMatchObject({
      id: 'c1',
      columnId: 'facts',
      content: '',
      votes: {},
      linkedCardIds: [],
    });
    const own = maskSnapshotContentForViewer(content(), visibleBoard, 'u1');
    expect(own.cards[0].content).toBe('Secret');
    const moderator = maskSnapshotContentForViewer(content(), visibleBoard, 'mod');
    expect(moderator.cards[0].content).toBe('Secret');
  });

  describe('history masking exemption', () => {
    it('grants no exemption when the board has no assigned moderator', () => {
      const masked = maskSnapshotContentForViewer(
        content(),
        { hiddenEdition: false, moderatorId: null },
        'u2',
      );
      expect(masked.cards[0].content).toBe('');
    });

    it('masks hidden history for a user who is not the assigned moderator', () => {
      const masked = maskSnapshotContentForViewer(
        content(),
        { hiddenEdition: false, moderatorId: 'mod' },
        'u2',
      );
      expect(masked.cards[0].content).toBe('');
    });

    it('unmasks hidden history for the assigned moderator', () => {
      const unmasked = maskSnapshotContentForViewer(
        content(),
        { hiddenEdition: false, moderatorId: 'mod' },
        'mod',
      );
      expect(unmasked.cards[0].content).toBe('Secret');
    });
  });

  it('strips internal ownership from anonymous cards in masked snapshots', () => {
    const anonymous = content({
      hiddenEdition: false,
      cards: [{ ...card({ isAnonymous: true, ownerId: 'u1' }), timeFrame: '3mo' }],
    });
    const moderator = maskSnapshotContentForViewer(
      anonymous,
      { hiddenEdition: false, moderatorId: 'mod' },
      'mod',
    );
    expect(moderator.cards[0]).toMatchObject({
      authorId: null,
      ownerId: null,
      isAnonymous: true,
    });
    const viewer = maskSnapshotContentForViewer(
      anonymous,
      { hiddenEdition: false, moderatorId: 'mod' },
      'u2',
    );
    expect(viewer.cards[0]).toMatchObject({
      authorId: null,
      ownerId: null,
      isAnonymous: true,
    });
  });

  it('derives the masking exemption from the board moderator assignment', () => {
    expect(isSnapshotModerator({ moderatorId: null }, 'u1')).toBe(false);
    expect(isSnapshotModerator({ moderatorId: null }, null)).toBe(false);
    expect(isSnapshotModerator({ moderatorId: 'mod' }, 'u1')).toBe(false);
    expect(isSnapshotModerator({ moderatorId: 'mod' }, null)).toBe(false);
    expect(isSnapshotModerator({ moderatorId: 'mod' }, 'mod')).toBe(true);
  });

  it('rejects newer schemas and migrates legacy offline votes', () => {
    expect(() =>
      migrateBoardSnapshotContent('dream', content(), CURRENT_SCHEMA_VERSION + 1),
    ).toThrow(SnapshotSchemaVersionError);

    const legacy = content({
      cards: [{ ...card(), timeFrame: '3mo', offlineVotes: 2 as unknown as Record<string, number> }],
    });
    const migrated = migrateBoardSnapshotContent('dream', legacy, 1);
    expect(migrated.cards[0].offlineVotes).toEqual({ offline_1: 2 });
  });
});
