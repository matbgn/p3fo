import type { CardGroup } from './persistence-types';

/**
 * Pure helpers that implement board card grouping for both the Celebration
 * (Fertilization) and Dream boards. Kept free of React and persistence so the
 * behaviour can be unit tested in isolation.
 *
 * A group represents two or more cards rendered as a single column item. When a
 * group drops below two members it is dissolved and the remaining cards render
 * normally, mirroring the upstream quickretro grouping rules.
 */

export type ColumnItem<T extends { id: string }> =
  | { kind: 'card'; key: string; card: T }
  | { kind: 'group'; key: string; group: CardGroup; cards: T[] };

const pinValue = (pinnedAt?: number | null): number | null =>
  pinnedAt == null ? null : pinnedAt;

/**
 * Visibility rule for the "group here" action on a single card. It is hidden
 * when that card is the only selected item. Groups use their own check because
 * selecting a group marks every member as selected.
 */
export const shouldShowGroupHere = (
  isSelected: boolean,
  selectedCardCount: number
): boolean => selectedCardCount > 0 && !(isSelected && selectedCardCount === 1);

/** Build a comparator that orders cards and groups by their vote score. */
export const createVoteScoreComparator = <T extends { id: string; pinnedAt?: number | null }>(
  getCardScore: (card: T) => number,
  direction: 'asc' | 'desc'
) => (a: ColumnItem<T>, b: ColumnItem<T>): number => {
  const score = (item: ColumnItem<T>) =>
    item.kind === 'card'
      ? getCardScore(item.card)
      : item.cards.reduce((sum, card) => sum + getCardScore(card), 0) / item.cards.length;
  return direction === 'desc' ? score(b) - score(a) : score(a) - score(b);
};

export const uniqueIds = (ids: string[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
};

export const groupedCardIds = (groups: CardGroup[]): Set<string> => {
  const ids = new Set<string>();
  for (const group of groups) {
    for (const id of group.cardIds) ids.add(id);
  }
  return ids;
};

/**
 * Write the drag payload that identifies a group. Both board views use this so
 * a group drop is recognized consistently instead of via duplicated literals.
 */
export const writeGroupDragData = (dataTransfer: DataTransfer, groupId: string): void => {
  dataTransfer.setData('groupId', groupId);
  dataTransfer.setData('text/plain', groupId);
};

export const readGroupDragId = (dataTransfer: DataTransfer): string =>
  dataTransfer.getData('groupId');

/** MIME key for the JSON array of dragged card ids. */
export const CARD_IDS_DRAG_MIME = 'cardIds';

export const writeCardIdsDragData = (dataTransfer: DataTransfer, cardIds: string[]): void => {
  dataTransfer.setData(CARD_IDS_DRAG_MIME, JSON.stringify(cardIds));
};

export const readCardIdsDragData = (dataTransfer: DataTransfer): string[] => {
  const raw = dataTransfer.getData(CARD_IDS_DRAG_MIME);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every(id => typeof id === 'string') ? parsed : [];
  } catch {
    return [];
  }
};

/**
 * Write the drag payload that identifies a card. Both board views and the
 * drop-on-card merge path read the same keys, so a card drag cannot be
 * recognized in one view and silently ignored in the other.
 */
export const writeCardDragData = (dataTransfer: DataTransfer, cardId: string): void => {
  dataTransfer.setData('cardId', cardId);
  dataTransfer.setData('text/plain', cardId);
};

export const readCardDragId = (dataTransfer: DataTransfer): string =>
  dataTransfer.getData('cardId') || dataTransfer.getData('text/plain');

/** Index every group by its member card ids (used by effective-column resolution). */
export const buildGroupByCardId = (groups: CardGroup[]): Map<string, CardGroup> => {
  const byCardId = new Map<string, CardGroup>();
  for (const group of groups) {
    for (const id of group.cardIds) byCardId.set(id, group);
  }
  return byCardId;
};

export const resolveGroupCards = <T extends { id: string }>(
  group: CardGroup,
  cards: T[] | Map<string, T>
): T[] => {
  const byId = cards instanceof Map ? cards : new Map(cards.map(card => [card.id, card]));
  const resolved: T[] = [];
  for (const id of group.cardIds) {
    const card = byId.get(id);
    if (card) resolved.push(card);
  }
  return resolved;
};

/**
 * Resolved, per-column-independent view of a board's groups. Building this once
 * per board render lets every column reuse the same card index and group
 * resolution instead of re-indexing the whole board inside the column loop.
 */
export interface BoardGroupIndex<T extends { id: string }> {
  resolved: Map<string, T[]>;
  activeGroups: CardGroup[];
  grouped: Set<string>;
  groupByCardId: Map<string, CardGroup>;
}

export const buildBoardGroupIndex = <T extends { id: string }>(
  allCards: T[],
  groups: CardGroup[]
): BoardGroupIndex<T> => {
  const byId = new Map(allCards.map(card => [card.id, card]));
  // Only groups with at least two resolvable cards are real groups. Stale ids
  // (deleted cards or partial imports) leave their card rendering normally.
  const resolved = new Map<string, T[]>();
  for (const group of groups) {
    const cards = resolveGroupCards(group, byId);
    if (cards.length >= 2) resolved.set(group.id, cards);
  }
  const activeGroups = groups.filter(group => resolved.has(group.id));
  const grouped = groupedCardIds(activeGroups);
  const groupByCardId = new Map<string, CardGroup>();
  for (const group of activeGroups) {
    for (const id of group.cardIds) groupByCardId.set(id, group);
  }
  return { resolved, activeGroups, grouped, groupByCardId };
};

/** Drop groups that no longer contain at least two cards. */
export const pruneGroups = (groups: CardGroup[]): CardGroup[] =>
  groups.filter(group => group.cardIds.length >= 2);

/**
 * Remove cards from every group. Groups left with fewer than two cards are
 * dissolved. When `exceptGroupId` is provided those cards are preserved in that
 * group (used when merging a selection into an existing group).
 */
export const removeCardsFromGroups = (
  groups: CardGroup[],
  cardIds: Iterable<string>,
  exceptGroupId?: string
): CardGroup[] => {
  const remove = new Set(cardIds);
  return pruneGroups(
    groups.map(group => {
      if (exceptGroupId && group.id === exceptGroupId) return group;
      if (!group.cardIds.some(id => remove.has(id))) return group;
      return { ...group, cardIds: group.cardIds.filter(id => !remove.has(id)) };
    })
  );
};

export interface CreateGroupInput {
  id: string;
  cardIds: string[];
  columnId: string;
  position: number;
}

/** Create a new group, pulling its members out of any existing group. */
export const createGroup = (groups: CardGroup[], input: CreateGroupInput): CardGroup[] => {
  const cardIds = uniqueIds(input.cardIds);
  const withoutMembers = removeCardsFromGroups(groups, cardIds);
  return pruneGroups([
    ...withoutMembers,
    {
      id: input.id,
      cardIds,
      columnId: input.columnId,
      position: Math.max(0, Math.trunc(input.position)),
      pinnedAt: null,
    },
  ]);
};

/** Merge cards into an existing group, dissolving any other groups they leave. */
export const mergeIntoGroup = (
  groups: CardGroup[],
  groupId: string,
  cardIds: string[]
): CardGroup[] => {
  const target = groups.find(group => group.id === groupId);
  if (!target) return groups;

  const withoutOthers = removeCardsFromGroups(groups, cardIds, groupId);
  const combined = uniqueIds([...target.cardIds, ...cardIds]);
  return pruneGroups(
    withoutOthers.map(group =>
      group.id === groupId ? { ...group, cardIds: combined } : group
    )
  );
};

export const ungroup = (groups: CardGroup[], groupId: string): CardGroup[] =>
  groups.filter(group => group.id !== groupId);

/** Remove a single card from a group, dissolving the group if it gets too small. */
export const popCardFromGroup = (
  groups: CardGroup[],
  groupId: string,
  cardId: string
): CardGroup[] => {
  return pruneGroups(
    groups.map(group =>
      group.id === groupId
        ? { ...group, cardIds: group.cardIds.filter(id => id !== cardId) }
        : group
    )
  );
};

/** Remove a deleted card from every group. */
export const removeCardFromGroups = (groups: CardGroup[], cardId: string): CardGroup[] =>
  removeCardsFromGroups(groups, [cardId]);

/**
 * Remove cards and strip their ids from every remaining card's `linkedCardIds`.
 * Shared by single-card deletion and group deletion so both clean links the same
 * way.
 */
export const removeCardsAndCleanLinks = <
  T extends { id: string; linkedCardIds?: string[] }
>(
  cards: T[],
  cardIds: Iterable<string>
): T[] => {
  const deleted = new Set(cardIds);
  if (deleted.size === 0) return cards;
  return cards
    .filter(card => !deleted.has(card.id))
    .map(card => {
      if (!card.linkedCardIds?.some(id => deleted.has(id))) return card;
      return { ...card, linkedCardIds: card.linkedCardIds.filter(id => !deleted.has(id)) };
    });
};

/**
 * Cards from `cards` that are not currently in `columnId`. Shared by drag/drop
 * and group actions so the arriving-card promotion rule cannot drift.
 */
export const cardsArrivingInColumn = <
  T extends { id: string },
  B
>(
  board: B,
  cards: T[],
  columnId: string,
  getColumnId: (card: T, board: B) => string
): T[] => cards.filter(card => getColumnId(card, board) !== columnId);

/**
 * Whether any of the given cards sits in a locked display column. Shared by
 * drag/drop and group actions so lock rules cannot drift between entry points.
 */
export const hasLockedCardInSelection = <
  T extends { id: string },
  B extends { cards: T[] }
>(
  board: B,
  cardIds: Iterable<string>,
  getColumnId: (card: T, board: B) => string,
  isColumnLocked: (columnId: string) => boolean
): boolean => {
  const ids = new Set(cardIds);
  return board.cards.some(
    card => ids.has(card.id) && isColumnLocked(getColumnId(card, board))
  );
};

/**
 * Delete a group together with all of its member cards and clean up references
 * from the remaining board data. Used by the explicit "delete group" action so
 * cards, links and groups cannot be left dangling halfway through a delete.
 */
export const deleteGroupWithCards = <
  T extends { id: string; linkedCardIds?: string[] }
>(
  groups: CardGroup[],
  cards: T[],
  groupId: string
): { groups: CardGroup[]; cards: T[]; deletedCardIds: string[] } => {
  const group = groups.find(entry => entry.id === groupId);
  if (!group) return { groups, cards, deletedCardIds: [] };
  const deleted = new Set(group.cardIds);
  const deletedCardIds = cards.filter(card => deleted.has(card.id)).map(card => card.id);
  return {
    groups: groups.filter(entry => entry.id !== groupId),
    cards: removeCardsAndCleanLinks(cards, deletedCardIds),
    deletedCardIds,
  };
};

export const moveGroupToColumn = (
  groups: CardGroup[],
  groupId: string,
  columnId: string
): CardGroup[] =>
  groups.map(group => (group.id === groupId ? { ...group, columnId } : group));

export const toggleGroupPin = (groups: CardGroup[], groupId: string): CardGroup[] =>
  groups.map(group =>
    group.id === groupId
      ? { ...group, pinnedAt: group.pinnedAt == null ? Date.now() : null }
      : group
  );

/**
 * Order a column's cards and groups for rendering.
 *
 * @param allCards       Every card on the board, used to resolve group members
 *                       even when they live in a different display column
 *                       (e.g. Dream time-frame columns).
 * @param cardsForColumn The already-sorted cards that belong to this column.
 * @param groups         Every group on the board.
 * @param columnId       The display column being rendered.
 * @param sortComparator Optional active-sort comparator applied to cards and
 *                       groups together before pin ordering.
 * @param precomputedIndex Optional precomputed board index. Callers that render
 *                       every column in one pass should build it once with
 *                       {@link buildBoardGroupIndex} and reuse it, so the board
 *                       is not re-indexed per column.
 *
 * Ungrouped cards keep their incoming order; each group is inserted at its
 * stored position. Pinned items (cards and groups independently) surface to the
 * top, most recently pinned first.
 */
export const buildColumnItems = <T extends { id: string; pinnedAt?: number | null }>(
  allCards: T[],
  cardsForColumn: T[],
  groups: CardGroup[],
  columnId: string,
  sortComparator?: (a: ColumnItem<T>, b: ColumnItem<T>) => number,
  precomputedIndex?: BoardGroupIndex<T>
): ColumnItem<T>[] => {
  const { resolved, activeGroups, grouped, groupByCardId } =
    precomputedIndex ?? buildBoardGroupIndex(allCards, groups);

  // Emit a group once at the position of its first card in the column order.
  // This keeps multiple groups correctly interleaved with ungrouped cards
  // without relying on absolute, easily-stale insertion positions.
  const items: ColumnItem<T>[] = [];
  const emittedGroups = new Set<string>();
  for (const card of cardsForColumn) {
    if (!grouped.has(card.id)) {
      items.push({ kind: 'card', key: `card-${card.id}`, card });
      continue;
    }
    const group = groupByCardId.get(card.id);
    if (!group || group.columnId !== columnId || emittedGroups.has(group.id)) continue;
    emittedGroups.add(group.id);
    items.push({
      kind: 'group',
      key: `group-${group.id}`,
      group,
      cards: resolved.get(group.id) ?? [],
    });
  }

  // Groups whose members are not part of this column's card list (e.g. a group
  // moved to a Dream time-frame column) still render here at their stored
  // position, clamped to the rendered list.
  const pendingGroups = activeGroups
    .filter(group => group.columnId === columnId && !emittedGroups.has(group.id))
    .slice()
    .sort((a, b) => a.position - b.position);
  for (const group of pendingGroups) {
    const index = Math.min(Math.max(0, group.position), items.length);
    items.splice(index, 0, {
      kind: 'group',
      key: `group-${group.id}`,
      group,
      cards: resolved.get(group.id) ?? [],
    });
  }

  if (sortComparator) {
    items.sort(sortComparator);
  }

  // Stable pin sort: pinned items first, most recently pinned first.
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const aPinned = pinValue(
        a.item.kind === 'group' ? a.item.group.pinnedAt : a.item.card.pinnedAt
      );
      const bPinned = pinValue(
        b.item.kind === 'group' ? b.item.group.pinnedAt : b.item.card.pinnedAt
      );
      if (aPinned != null && bPinned == null) return -1;
      if (aPinned == null && bPinned != null) return 1;
      if (aPinned != null && bPinned != null && aPinned !== bPinned) {
        return bPinned - aPinned;
      }
      return a.index - b.index;
    })
    .map(entry => entry.item);
};
