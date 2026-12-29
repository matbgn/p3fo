import { describe, expect, it } from 'vitest';
import type { DreamBoardEntity, DreamSnapshotContent } from './persistence-types';
import { diffBoardContent, isDiffEmpty } from './board-snapshot-diff';

const baseBoard = (overrides: Partial<DreamBoardEntity> = {}): DreamBoardEntity => ({
  moderatorId: null,
  isSessionActive: false,
  columns: [{ id: 'dreams', title: 'Dreams', color: '#fff', isLocked: false }],
  cards: [
    {
      id: 'a',
      columnId: 'dreams',
      content: 'Alpha',
      authorId: 'u1',
      votes: {},
      offlineVotes: {},
      isRevealed: false,
      timeFrame: '3mo',
    },
    {
      id: 'b',
      columnId: 'dreams',
      content: 'Beta',
      authorId: 'u1',
      votes: {},
      offlineVotes: {},
      isRevealed: false,
      timeFrame: '3mo',
    },
  ],
  groups: [],
  timer: null,
  hiddenEdition: false,
  votingMode: 'THUMBS_UP',
  votingPhase: 'IDLE',
  isTimelineExpanded: false,
  timeSortDirection: 'nearest',
  ...overrides,
});

const baseContent = (overrides: Partial<DreamSnapshotContent> = {}): DreamSnapshotContent => ({
  columns: [{ id: 'dreams', title: 'Dreams', color: '#fff', isLocked: false }],
  cards: [
    {
      id: 'a',
      columnId: 'dreams',
      content: 'Alpha',
      authorId: 'u1',
      votes: {},
      offlineVotes: {},
      isRevealed: false,
      timeFrame: '3mo',
    },
  ],
  groups: [],
  hiddenEdition: false,
  votingMode: 'THUMBS_UP',
  votingPhase: 'IDLE',
  isTimelineExpanded: false,
  timeSortDirection: 'nearest',
  ...overrides,
});

describe('board snapshot diff', () => {
  it('reports no differences for identical content', () => {
    const board = baseBoard({ cards: [baseContent().cards[0]] });
    expect(isDiffEmpty(diffBoardContent('dream', board, baseContent()))).toBe(true);
  });

  it('classifies added, removed and unchanged cards', () => {
    const diff = diffBoardContent('dream', baseBoard(), baseContent());
    expect(diff.cards.added.map(delta => delta.id)).toEqual([]);
    expect(diff.cards.removed.map(delta => delta.id)).toEqual(['b']);
    expect(diff.cards.changed).toHaveLength(0);
    expect(diff.counts).toMatchObject({ current: 2, snapshot: 1, removed: 1 });
  });

  it('reports moves and field changes', () => {
    const snapshot = baseContent({
      cards: [
        { ...baseContent().cards[0], columnId: 'priorities' },
      ],
    });
    const moved = diffBoardContent('dream', baseBoard(), snapshot);
    expect(moved.cards.moved).toEqual([
      { id: 'a', label: 'Alpha', fromColumnId: 'dreams', toColumnId: 'priorities' },
    ]);

    const changedSnapshot = baseContent({
      cards: [{ ...baseContent().cards[0], votes: { u2: 1 } }],
    });
    const changed = diffBoardContent('dream', baseBoard(), changedSnapshot);
    expect(changed.cards.changed[0].changedFields).toContain('votes');
  });

  it('reports group and group-membership changes', () => {
    const current = baseBoard({
      groups: [{ id: 'g1', cardIds: ['a'], columnId: 'dreams', position: 0 }],
    });
    const snapshot = baseContent({
      groups: [{ id: 'g1', cardIds: ['a', 'b'], columnId: 'dreams', position: 1 }],
    });
    const diff = diffBoardContent('dream', current, snapshot);
    expect(diff.groups.changed[0]).toMatchObject({ id: 'g1', changedFields: expect.arrayContaining(['cardIds']) });
    expect(diff.groups.changed[0].changedFields).toContain('position');
  });

  it('reports settings and column changes in deterministic order', () => {
    const snapshot = baseContent({
      hiddenEdition: true,
      votingMode: 'POINTS',
      columns: [
        { id: 'dreams', title: 'Renamed', color: '#fff', isLocked: false },
        { id: 'extra', title: 'Extra', color: '#000', isLocked: false },
      ],
    });
    const diff = diffBoardContent('dream', baseBoard(), snapshot);
    expect(diff.settings.map(delta => delta.field)).toEqual(['hiddenEdition', 'votingMode']);
    expect(diff.columns.added.map(delta => delta.id)).toEqual(['extra']);
    expect(diff.columns.changed[0].changedFields).toContain('title');
  });

  it('reports column reorder-only differences', () => {
    const columns = [
      { id: 'a', title: 'A', color: '#fff', isLocked: false },
      { id: 'b', title: 'B', color: '#fff', isLocked: false },
    ];
    const current = baseBoard({ columns, cards: [], columnOrder: ['a', 'b'] });
    const snapshot = baseContent({ columns, cards: [], columnOrder: ['b', 'a'] });
    const diff = diffBoardContent('dream', current, snapshot);
    expect(isDiffEmpty(diff)).toBe(false);
    expect(diff.settings).toContainEqual({
      field: 'columnOrder',
      from: ['a', 'b'],
      to: ['b', 'a'],
    });
  });

  it('treats explicit columnOrder and array order with the same order as equal', () => {
    const columns = [
      { id: 'a', title: 'A', color: '#fff', isLocked: false },
      { id: 'b', title: 'B', color: '#fff', isLocked: false },
    ];
    const current = baseBoard({ columns, cards: [] });
    const snapshot = baseContent({ columns, cards: [], columnOrder: ['a', 'b'] });
    expect(isDiffEmpty(diffBoardContent('dream', current, snapshot))).toBe(true);
  });


  it('reports anonymous-card ownership changes even when the preview masks owner ids', () => {
    const current = baseBoard({
      cards: [
        {
          ...baseContent().cards[0],
          authorId: null,
          isAnonymous: true,
          ownerId: 'u1',
        },
      ],
    });
    const snapshot = baseContent({
      cards: [
        {
          ...baseContent().cards[0],
          authorId: null,
          isAnonymous: true,
          ownerId: 'u2',
        },
      ],
    });
    const rawDiff = diffBoardContent('dream', current, snapshot);
    expect(rawDiff.cards.changed[0]?.changedFields).toContain('ownerId');

    const maskedCurrent = {
      ...current,
      cards: current.cards.map(card => ({ ...card, ownerId: null })),
    };
    const maskedSnapshot = {
      ...snapshot,
      cards: snapshot.cards.map(card => ({ ...card, ownerId: null })),
    };
    const maskedDiff = diffBoardContent('dream', maskedCurrent, maskedSnapshot, {
      currentOwnerIds: new Map([['a', 'u1']]),
      snapshotOwnerIds: new Map([['a', 'u2']]),
    });
    expect(maskedDiff.cards.changed[0]?.changedFields).toContain('ownerId');
  });

  it('uses the hidden placeholder for masked labels', () => {
    const snapshot = baseContent({
      cards: [{ ...baseContent().cards[0], content: '' }],
    });
    const diff = diffBoardContent('dream', baseBoard(), snapshot, { hiddenPlaceholder: '[hidden]' });
    expect(diff.cards.changed[0].label).toBe('[hidden]');
  });
});
