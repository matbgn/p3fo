import { describe, expect, it } from 'vitest';
import type { CardGroup } from './persistence-types';
import {
  buildColumnItems,
  cardsArrivingInColumn,
  createGroup,
  deleteGroupWithCards,
  groupedCardIds,
  hasLockedCardInSelection,
  mergeIntoGroup,
  moveGroupToColumn,
  popCardFromGroup,
  readCardDragId,
  readCardIdsDragData,
  readGroupDragId,
  removeCardFromGroups,
  removeCardsAndCleanLinks,
  toggleGroupPin,
  ungroup,
  writeCardDragData,
  writeCardIdsDragData,
  writeGroupDragData,
} from './board-groups';

const group = (overrides: Partial<CardGroup> = {}): CardGroup => ({
  id: 'g1',
  cardIds: ['a', 'b'],
  columnId: 'col',
  position: 0,
  pinnedAt: null,
  ...overrides,
});

describe('board groups', () => {
  it('reports grouped card ids', () => {
    expect(groupedCardIds([group()])).toEqual(new Set(['a', 'b']));
  });

  it('returns only cards arriving from another display column', () => {
    const board = {
      cards: [
        { id: 'a', columnId: 'from' },
        { id: 'b', columnId: 'to' },
      ],
    };
    const getColumnId = (
      card: { id: string; columnId: string },
      _board: typeof board,
    ) => card.columnId;
    expect(
      cardsArrivingInColumn(board, board.cards, 'to', getColumnId).map(card => card.id),
    ).toEqual(['a']);
  });

  it('dissolves other groups when cards are regrouped', () => {
    const groups = [group({ id: 'g1', cardIds: ['a', 'b'] })];
    const next = createGroup(groups, {
      id: 'g2',
      cardIds: ['b', 'c'],
      columnId: 'col',
      position: 1,
    });
    // g1 drops to one member and dissolves; g2 takes b and c.
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ id: 'g2', cardIds: ['b', 'c'] });
  });

  it('merges a selection into an existing group', () => {
    const groups = [
      group({ id: 'g1', cardIds: ['a', 'b'] }),
      group({ id: 'g2', cardIds: ['c', 'd'] }),
    ];
    const next = mergeIntoGroup(groups, 'g1', ['c']);
    // g2 drops to a single card, so it dissolves.
    expect(next).toHaveLength(1);
    expect(next[0].id).toBe('g1');
    expect(next[0].cardIds).toEqual(['a', 'b', 'c']);
  });

  it('ungroups without touching cards', () => {
    expect(ungroup([group()], 'g1')).toEqual([]);
  });

  it('cleans links when deleting single cards through the shared helper', () => {
    const cards = [
      { id: 'a', linkedCardIds: ['b'] },
      { id: 'b', linkedCardIds: ['a'] },
    ];
    expect(removeCardsAndCleanLinks(cards, ['a'])).toEqual([{ id: 'b', linkedCardIds: [] }]);
  });

  it('detects selected cards in locked columns', () => {
    const board = {
      cards: [
        { id: 'a', columnId: 'open' },
        { id: 'b', columnId: 'locked' },
      ],
    };
    const getColumnId = (card: { columnId: string }) => card.columnId;
    const isColumnLocked = (columnId: string) => columnId === 'locked';
    expect(
      hasLockedCardInSelection<{ id: string; columnId: string }, typeof board>(
        board,
        ['a'],
        getColumnId,
        isColumnLocked,
      ),
    ).toBe(false);
    expect(
      hasLockedCardInSelection<{ id: string; columnId: string }, typeof board>(
        board,
        ['a', 'b'],
        getColumnId,
        isColumnLocked,
      ),
    ).toBe(true);
  });

  it('deletes a group with its cards and cleans card links', () => {
    const cards = [
      { id: 'a', linkedCardIds: ['b', 'd'] },
      { id: 'b', linkedCardIds: ['a'] },
      { id: 'c', linkedCardIds: ['b', 'd'] },
      { id: 'd', linkedCardIds: [] },
    ];
    const result = deleteGroupWithCards([group()], cards, 'g1');
    expect(result.deletedCardIds).toEqual(['a', 'b']);
    expect(result.groups).toEqual([]);
    expect(result.cards.map(card => card.id)).toEqual(['c', 'd']);
    expect(result.cards[0].linkedCardIds).toEqual(['d']);
  });

  it('pops a card and dissolves a group that falls below two', () => {
    expect(popCardFromGroup([group()], 'g1', 'a')).toEqual([]);
  });

  it('keeps a group when popping leaves two or more', () => {
    const groups = [group({ id: 'g1', cardIds: ['a', 'b', 'c'] })];
    expect(popCardFromGroup(groups, 'g1', 'a')[0].cardIds).toEqual(['b', 'c']);
  });

  it('removes deleted cards from groups', () => {
    const groups = [group({ id: 'g1', cardIds: ['a', 'b', 'c'] })];
    expect(removeCardFromGroups(groups, 'a')[0].cardIds).toEqual(['b', 'c']);
    expect(removeCardFromGroups([group()], 'a')).toEqual([]);
  });

  it('moves and pins groups', () => {
    const moved = moveGroupToColumn([group()], 'g1', 'other');
    expect(moved[0].columnId).toBe('other');
    const pinned = toggleGroupPin([group()], 'g1');
    expect(pinned[0].pinnedAt).not.toBeNull();
    expect(toggleGroupPin(pinned, 'g1')[0].pinnedAt).toBeNull();
  });

  it('orders ungrouped cards and inserts groups at their position', () => {
    const cards = [
      { id: 'a', columnId: 'col', pinnedAt: null },
      { id: 'b', columnId: 'col', pinnedAt: null },
      { id: 'c', columnId: 'col', pinnedAt: null },
      { id: 'd', columnId: 'col', pinnedAt: null },
    ];
    const groups = [group({ cardIds: ['b', 'c'], position: 1 })];
    const items = buildColumnItems(cards, cards, groups, 'col');
    expect(items.map(i => i.kind)).toEqual(['card', 'group', 'card']);
    expect(items[1].kind === 'group' && items[1].cards.map(c => c.id)).toEqual(['b', 'c']);
  });

  it('surfaces pinned groups above unpinned cards', () => {
    const cards = [
      { id: 'a', columnId: 'col', pinnedAt: null },
      { id: 'b', columnId: 'col', pinnedAt: null },
      { id: 'c', columnId: 'col', pinnedAt: null },
    ];
    const groups = [group({ cardIds: ['b', 'c'], position: 2, pinnedAt: 10 })];
    const items = buildColumnItems(cards, cards, groups, 'col');
    expect(items[0].kind).toBe('group');
  });

  it('interleaves multiple groups with ungrouped cards in card order', () => {
    const cards = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(id => ({
      id,
      columnId: 'col',
      pinnedAt: null,
    }));
    const groups = [
      group({ id: 'g1', cardIds: ['b', 'c'], position: 1 }),
      group({ id: 'g2', cardIds: ['e', 'f'], position: 4 }),
    ];
    const items = buildColumnItems(cards, cards, groups, 'col');
    expect(items.map(item => (item.kind === 'group' ? item.group.id : item.card.id))).toEqual([
      'a',
      'g1',
      'd',
      'g2',
      'g',
    ]);
  });

  it('renders cards normally when a stale group has fewer than two resolvable cards', () => {
    const cards = [
      { id: 'a', columnId: 'col', pinnedAt: null },
      { id: 'b', columnId: 'col', pinnedAt: null },
    ];
    const stale = [group({ cardIds: ['a', 'missing'], position: 0 })];
    const items = buildColumnItems(cards, cards, stale, 'col');
    expect(items.every(item => item.kind === 'card')).toBe(true);
    expect(items.map(item => item.kind === 'card' && item.card.id)).toEqual(['a', 'b']);
  });

  it('applies the provided sort comparator to cards and groups together', () => {
    const cards = [
      { id: 'a', columnId: 'col', pinnedAt: null },
      { id: 'b', columnId: 'col', pinnedAt: null },
      { id: 'c', columnId: 'col', pinnedAt: null },
    ];
    const groups = [group({ cardIds: ['b', 'c'], position: 2 })];
    const score = (item: ReturnType<typeof group> | (typeof cards)[number]) => {
      if ('cardIds' in item) return item.cardIds.length;
      return 1;
    };
    const items = buildColumnItems(cards, cards, groups, 'col', (a, b) => {
      const value = (item: typeof a) =>
        item.kind === 'group' ? score(item.group) : score(item.card);
      return value(b) - value(a);
    });
    expect(items[0].kind).toBe('group');
  });

  it('writes and reads consistent group and multi-card drag payloads', () => {
    const store: Record<string, string> = {};
    const transfer = {
      setData: (key: string, value: string) => {
        store[key] = value;
      },
      getData: (key: string) => store[key] || '',
    } as unknown as DataTransfer;
    writeGroupDragData(transfer, 'group-1');
    expect(readGroupDragId(transfer)).toBe('group-1');
    writeCardIdsDragData(transfer, ['a', 'b']);
    expect(readCardIdsDragData(transfer)).toEqual(['a', 'b']);
  });

  it('writes and reads a consistent card drag payload', () => {
    const store: Record<string, string> = {};
    const transfer = {
      setData: (key: string, value: string) => {
        store[key] = value;
      },
      getData: (key: string) => store[key] || '',
    } as unknown as DataTransfer;
    writeCardDragData(transfer, 'card-1');
    expect(store).toEqual({ cardId: 'card-1', 'text/plain': 'card-1' });
    expect(readCardDragId(transfer)).toBe('card-1');
  });

  it('resolves group members from all cards, not just the displayed column', () => {
    const cards = [
      { id: 'a', columnId: 'native', pinnedAt: null },
      { id: 'b', columnId: 'native', pinnedAt: null },
    ];
    const groups = [group({ cardIds: ['a', 'b'], columnId: 'timeframe' })];
    const items = buildColumnItems(cards, [], groups, 'timeframe');
    expect(items).toHaveLength(1);
    expect(items[0].kind === 'group' && items[0].cards).toHaveLength(2);
  });
});
