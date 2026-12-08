import { useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { CardGroup } from '@/lib/persistence-types';
import {
  createGroup,
  mergeIntoGroup,
  moveGroupToColumn as moveGroupToColumnState,
  popCardFromGroup,
  toggleGroupPin,
  ungroup,
  uniqueIds,
} from '@/lib/board-groups';

export interface GroupableBoardCard {
  id: string;
  columnId: string;
}

export interface CardGroupBoard<TCard extends GroupableBoardCard> {
  cards: TCard[];
  groups?: CardGroup[];
}

export interface UseCardGroupActionsOptions<
  TCard extends GroupableBoardCard,
  TBoard extends CardGroupBoard<TCard>
> {
  boardState: TBoard | null;
  isModerator: boolean;
  saveBoard: (state: TBoard) => Promise<void> | void;
  selectedCardIds: string[];
  setSelectedCardIds: Dispatch<SetStateAction<string[]>>;
  /**
   * Resolves the display column a card belongs to. Dream time-frame columns
   * differ from a card's native column, so each board supplies its own mapping.
   */
  getColumnId: (card: TCard, board: TBoard) => string;
  /**
   * Moves the given cards into `columnId` so a group always lives inside one
   * display column. Each board chooses how: Fertilization rewrites `columnId`,
   * Dream rewrites `timeFrame` and keeps the native `columnId`. Omitting it
   * leaves member placement untouched.
   */
  relocateCards?: (board: TBoard, cardIds: string[], columnId: string) => TCard[];
  /**
   * Called for cards that a group operation moves into `columnId` but that were
   * not already there. Fertilization promotes cards arriving in Priorities to
   * tasks here, so grouping/merging enforces the same rule as a drag. Boards
   * that do not promote (Dream) omit it.
   */
  promoteCards?: (cards: TCard[], columnId: string) => Promise<void> | void;
}

export interface CardGroupActions {
  toggleCardSelection: (cardId: string) => void;
  toggleGroupSelection: (cardIds: string[]) => void;
  groupHereFromCard: (anchorCardId: string) => Promise<void>;
  mergeSelectionIntoGroup: (groupId: string) => Promise<void>;
  ungroupCards: (groupId: string) => Promise<void>;
  popCardFromGroupById: (groupId: string, cardId: string) => Promise<void>;
  toggleGroupPinById: (groupId: string) => Promise<void>;
  /** Move a group and its members into another column, promoting as needed. */
  moveGroupToColumnById: (groupId: string, columnId: string) => Promise<void>;
}

/**
 * Shared selection + group lifecycle for the Celebration and Dream boards.
 * `relocateCards` moves each member into the group's display column so a group
 * is always co-located with its cards; column-scoped vote budgets and resets
 * therefore stay correct.
 */
export function useCardGroupActions<
  TCard extends GroupableBoardCard,
  TBoard extends CardGroupBoard<TCard>
>({
  boardState,
  isModerator,
  saveBoard,
  selectedCardIds,
  setSelectedCardIds,
  getColumnId,
  relocateCards,
  promoteCards,
}: UseCardGroupActionsOptions<TCard, TBoard>): CardGroupActions {
  const promoteNewlyArriving = useCallback(
    async (board: TBoard, cardIds: string[], columnId: string) => {
      if (!promoteCards) return;
      const ids = new Set(cardIds);
      const arriving = board.cards.filter(
        card => ids.has(card.id) && getColumnId(card, board) !== columnId
      );
      if (arriving.length > 0) await promoteCards(arriving, columnId);
    },
    [getColumnId, promoteCards]
  );

  const toggleCardSelection = useCallback((cardId: string) => {
    setSelectedCardIds(prev =>
      prev.includes(cardId) ? prev.filter(id => id !== cardId) : [...prev, cardId]
    );
  }, [setSelectedCardIds]);

  const toggleGroupSelection = useCallback((cardIds: string[]) => {
    setSelectedCardIds(prev => {
      const allSelected = cardIds.every(id => prev.includes(id));
      return allSelected
        ? prev.filter(id => !cardIds.includes(id))
        : uniqueIds([...prev, ...cardIds]);
    });
  }, [setSelectedCardIds]);

  const groupHereFromCard = useCallback(async (anchorCardId: string) => {
    if (!boardState || !isModerator) return;
    const anchor = boardState.cards.find(c => c.id === anchorCardId);
    if (!anchor) return;
    const columnId = getColumnId(anchor, boardState);
    const memberIds = uniqueIds([anchorCardId, ...selectedCardIds]).filter(id =>
      boardState.cards.some(c => c.id === id)
    );
    if (memberIds.length < 2) return;
    const columnCards = boardState.cards.filter(c => getColumnId(c, boardState) === columnId);
    const anchorIndex = columnCards.findIndex(c => c.id === anchorCardId);
    const nextGroups = createGroup(boardState.groups || [], {
      id: crypto.randomUUID(),
      cardIds: memberIds,
      columnId,
      position: anchorIndex < 0 ? columnCards.length : anchorIndex,
    });
    setSelectedCardIds([]);
    await promoteNewlyArriving(boardState, memberIds, columnId);
    await saveBoard({
      ...boardState,
      cards: relocateCards ? relocateCards(boardState, memberIds, columnId) : boardState.cards,
      groups: nextGroups,
    });
  }, [boardState, getColumnId, isModerator, promoteNewlyArriving, relocateCards, saveBoard, selectedCardIds, setSelectedCardIds]);

  const mergeSelectionIntoGroup = useCallback(async (groupId: string) => {
    if (!boardState || !isModerator) return;
    const group = (boardState.groups || []).find(g => g.id === groupId);
    if (!group) return;
    const memberIds = uniqueIds([...group.cardIds, ...selectedCardIds]).filter(id =>
      boardState.cards.some(c => c.id === id)
    );
    if (memberIds.length < 2) return;
    const nextGroups = mergeIntoGroup(boardState.groups || [], groupId, selectedCardIds);
    setSelectedCardIds([]);
    await promoteNewlyArriving(boardState, memberIds, group.columnId);
    await saveBoard({
      ...boardState,
      cards: relocateCards ? relocateCards(boardState, memberIds, group.columnId) : boardState.cards,
      groups: nextGroups,
    });
  }, [boardState, isModerator, promoteNewlyArriving, relocateCards, saveBoard, selectedCardIds, setSelectedCardIds]);

  const ungroupCards = useCallback(async (groupId: string) => {
    if (!boardState || !isModerator) return;
    await saveBoard({ ...boardState, groups: ungroup(boardState.groups || [], groupId) });
  }, [boardState, isModerator, saveBoard]);

  const popCardFromGroupById = useCallback(async (groupId: string, cardId: string) => {
    if (!boardState || !isModerator) return;
    await saveBoard({
      ...boardState,
      groups: popCardFromGroup(boardState.groups || [], groupId, cardId),
    });
  }, [boardState, isModerator, saveBoard]);

  const toggleGroupPinById = useCallback(async (groupId: string) => {
    if (!boardState || !isModerator) return;
    await saveBoard({
      ...boardState,
      groups: toggleGroupPin(boardState.groups || [], groupId),
    });
  }, [boardState, isModerator, saveBoard]);

  const moveGroupToColumnById = useCallback(async (groupId: string, columnId: string) => {
    if (!boardState || !isModerator) return;
    const group = (boardState.groups || []).find(g => g.id === groupId);
    if (!group || group.columnId === columnId) return;
    await promoteNewlyArriving(boardState, group.cardIds, columnId);
    await saveBoard({
      ...boardState,
      cards: relocateCards ? relocateCards(boardState, group.cardIds, columnId) : boardState.cards,
      groups: moveGroupToColumnState(boardState.groups || [], groupId, columnId),
    });
  }, [boardState, isModerator, promoteNewlyArriving, relocateCards, saveBoard]);

  return {
    toggleCardSelection,
    toggleGroupSelection,
    groupHereFromCard,
    mergeSelectionIntoGroup,
    ungroupCards,
    popCardFromGroupById,
    toggleGroupPinById,
    moveGroupToColumnById,
  };
}
