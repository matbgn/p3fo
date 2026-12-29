import { useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import type { CardGroup } from '@/lib/persistence-types';
import { confirmDialog } from '@/lib/confirm-modal';
import {
  cardsArrivingInColumn,
  createGroup,
  deleteGroupWithCards,
  hasLockedCardInSelection,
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
  /** Column locks freeze group/card mutations for cards in that column. */
  isColumnLocked?: (columnId: string) => boolean;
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
  /**
   * Drop cards onto an anchor card. Creates a group when the anchor is
   * ungrouped, or merges into the anchor's group when it already belongs to one.
   */
  groupCardsWithAnchor: (anchorCardId: string, draggedCardIds: string[]) => Promise<void>;
  /** Confirm, then ungroup. Shared so both boards use the same confirmation flow. */
  requestUngroup: (groupId: string) => Promise<void>;
  /** Confirm, then delete the group and its cards. */
  requestDeleteGroup: (groupId: string) => Promise<void>;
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
  isColumnLocked,
  relocateCards,
  promoteCards,
}: UseCardGroupActionsOptions<TCard, TBoard>): CardGroupActions {
  const { t } = useTranslation();
  const promoteNewlyArriving = useCallback(
    async (board: TBoard, cardIds: string[], columnId: string) => {
      if (!promoteCards) return;
      const ids = new Set(cardIds);
      const arriving = cardsArrivingInColumn(
        board,
        board.cards.filter(card => ids.has(card.id)),
        columnId,
        getColumnId
      );
      if (arriving.length > 0) await promoteCards(arriving, columnId);
    },
    [getColumnId, promoteCards]
  );

  const hasLockedColumnCard = useCallback(
    (board: TBoard, cardIds: Iterable<string>): boolean => {
      if (!isColumnLocked) return false;
      return hasLockedCardInSelection(board, cardIds, getColumnId, isColumnLocked);
    },
    [getColumnId, isColumnLocked]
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

  const mergeCardsIntoGroupById = useCallback(async (groupId: string, cardIds: string[]): Promise<boolean> => {
    if (!boardState || !isModerator) return false;
    const group = (boardState.groups || []).find(g => g.id === groupId);
    if (!group) return false;
    if (isColumnLocked?.(group.columnId)) return false;
    const existing = new Set(group.cardIds);
    const incoming = uniqueIds(cardIds).filter(
      id => !existing.has(id) && boardState.cards.some(c => c.id === id)
    );
    if (incoming.length === 0) return false;
    const memberIds = uniqueIds([...group.cardIds, ...incoming]);
    if (memberIds.length < 2) return false;
    if (hasLockedColumnCard(boardState, memberIds)) return false;
    const nextGroups = mergeIntoGroup(boardState.groups || [], groupId, incoming);
    if (incoming.some(id => selectedCardIds.includes(id))) {
      setSelectedCardIds(prev => prev.filter(id => !incoming.includes(id)));
    }
    await promoteNewlyArriving(boardState, memberIds, group.columnId);
    await saveBoard({
      ...boardState,
      cards: relocateCards ? relocateCards(boardState, memberIds, group.columnId) : boardState.cards,
      groups: nextGroups,
    });
    return true;
  }, [
    boardState,
    hasLockedColumnCard,
    isColumnLocked,
    isModerator,
    promoteNewlyArriving,
    relocateCards,
    saveBoard,
    selectedCardIds,
    setSelectedCardIds,
  ]);

  /**
   * Single anchor-based group creation path shared by "group selection here"
   * and drag-onto-card/group, so placement, promotion, relocation and selection
   * rules cannot drift between the two entry points.
   */
  const createGroupWithAnchor = useCallback(async (
    anchorCardId: string,
    incomingCardIds: string[],
    options: { mergeIntoExisting: boolean; clearSelection: 'all' | 'incoming' },
  ) => {
    if (!boardState || !isModerator) return;
    const anchor = boardState.cards.find(c => c.id === anchorCardId);
    if (!anchor) return;
    const memberIds = uniqueIds([anchorCardId, ...incomingCardIds]).filter(id =>
      boardState.cards.some(c => c.id === id)
    );
    if (memberIds.length < 2) return;

    if (options.mergeIntoExisting) {
      const existingGroup = (boardState.groups || []).find(g => g.cardIds.includes(anchorCardId));
      if (existingGroup) {
        await mergeCardsIntoGroupById(existingGroup.id, incomingCardIds);
        return;
      }
    }

    if (hasLockedColumnCard(boardState, memberIds)) return;
    const columnId = getColumnId(anchor, boardState);
    if (isColumnLocked?.(columnId)) return;
    const columnCards = boardState.cards.filter(c => getColumnId(c, boardState) === columnId);
    const anchorIndex = columnCards.findIndex(c => c.id === anchorCardId);
    const nextGroups = createGroup(boardState.groups || [], {
      id: crypto.randomUUID(),
      cardIds: memberIds,
      columnId,
      position: anchorIndex < 0 ? columnCards.length : anchorIndex,
    });
    if (options.clearSelection === 'all') {
      setSelectedCardIds([]);
    } else if (incomingCardIds.some(id => selectedCardIds.includes(id))) {
      setSelectedCardIds(prev => prev.filter(id => !incomingCardIds.includes(id)));
    }
    await promoteNewlyArriving(boardState, memberIds, columnId);
    await saveBoard({
      ...boardState,
      cards: relocateCards ? relocateCards(boardState, memberIds, columnId) : boardState.cards,
      groups: nextGroups,
    });
  }, [
    boardState,
    getColumnId,
    hasLockedColumnCard,
    isColumnLocked,
    isModerator,
    mergeCardsIntoGroupById,
    promoteNewlyArriving,
    relocateCards,
    saveBoard,
    selectedCardIds,
    setSelectedCardIds,
  ]);

  const groupHereFromCard = useCallback(async (anchorCardId: string) => {
    await createGroupWithAnchor(anchorCardId, selectedCardIds, {
      mergeIntoExisting: false,
      clearSelection: 'all',
    });
  }, [createGroupWithAnchor, selectedCardIds]);

  const groupCardsWithAnchor = useCallback(async (anchorCardId: string, draggedCardIds: string[]) => {
    await createGroupWithAnchor(anchorCardId, draggedCardIds, {
      mergeIntoExisting: true,
      clearSelection: 'incoming',
    });
  }, [createGroupWithAnchor]);

  const mergeSelectionIntoGroup = useCallback(async (groupId: string) => {
    const applied = await mergeCardsIntoGroupById(groupId, selectedCardIds);
    if (applied) setSelectedCardIds([]);
  }, [mergeCardsIntoGroupById, selectedCardIds, setSelectedCardIds]);

  const ungroupCards = useCallback(async (groupId: string) => {
    if (!boardState || !isModerator) return;
    const group = (boardState.groups || []).find(g => g.id === groupId);
    if (!group || isColumnLocked?.(group.columnId)) return;
    await saveBoard({ ...boardState, groups: ungroup(boardState.groups || [], groupId) });
  }, [boardState, isColumnLocked, isModerator, saveBoard]);

  const deleteGroupWithCardsById = useCallback(async (groupId: string) => {
    if (!boardState || !isModerator) return;
    const group = (boardState.groups || []).find(g => g.id === groupId);
    if (!group || isColumnLocked?.(group.columnId)) return;
    const result = deleteGroupWithCards(boardState.groups || [], boardState.cards, groupId);
    if (result.deletedCardIds.length === 0) return;
    setSelectedCardIds(prev => prev.filter(id => !result.deletedCardIds.includes(id)));
    await saveBoard({ ...boardState, cards: result.cards, groups: result.groups });
  }, [boardState, isColumnLocked, isModerator, saveBoard, setSelectedCardIds]);

  const requestUngroup = useCallback(async (groupId: string) => {
    const confirmed = await confirmDialog({
      title: t('board.confirmUngroupTitle'),
      description: t('board.confirmUngroupDescription'),
      confirmLabel: t('board.group.ungroup'),
      cancelLabel: t('common.cancel'),
    });
    if (!confirmed) return;
    await ungroupCards(groupId);
  }, [t, ungroupCards]);

  const requestDeleteGroup = useCallback(async (groupId: string) => {
    const confirmed = await confirmDialog({
      title: t('board.confirmDeleteGroupTitle'),
      description: t('board.confirmDeleteGroupDescription'),
      confirmLabel: t('board.group.deleteGroup'),
      cancelLabel: t('common.cancel'),
    });
    if (!confirmed) return;
    await deleteGroupWithCardsById(groupId);
  }, [deleteGroupWithCardsById, t]);

  const popCardFromGroupById = useCallback(async (groupId: string, cardId: string) => {
    if (!boardState || !isModerator) return;
    const group = (boardState.groups || []).find(g => g.id === groupId);
    if (!group || isColumnLocked?.(group.columnId)) return;
    await saveBoard({
      ...boardState,
      groups: popCardFromGroup(boardState.groups || [], groupId, cardId),
    });
  }, [boardState, isColumnLocked, isModerator, saveBoard]);

  const toggleGroupPinById = useCallback(async (groupId: string) => {
    if (!boardState || !isModerator) return;
    const group = (boardState.groups || []).find(g => g.id === groupId);
    if (!group || isColumnLocked?.(group.columnId)) return;
    await saveBoard({
      ...boardState,
      groups: toggleGroupPin(boardState.groups || [], groupId),
    });
  }, [boardState, isColumnLocked, isModerator, saveBoard]);

  const moveGroupToColumnById = useCallback(async (groupId: string, columnId: string) => {
    if (!boardState || !isModerator) return;
    const group = (boardState.groups || []).find(g => g.id === groupId);
    if (!group || group.columnId === columnId) return;
    if (isColumnLocked?.(group.columnId) || isColumnLocked?.(columnId)) return;
    await promoteNewlyArriving(boardState, group.cardIds, columnId);
    await saveBoard({
      ...boardState,
      cards: relocateCards ? relocateCards(boardState, group.cardIds, columnId) : boardState.cards,
      groups: moveGroupToColumnState(boardState.groups || [], groupId, columnId),
    });
  }, [boardState, isColumnLocked, isModerator, promoteNewlyArriving, relocateCards, saveBoard]);

  return {
    toggleCardSelection,
    toggleGroupSelection,
    groupHereFromCard,
    mergeSelectionIntoGroup,
    groupCardsWithAnchor,
    requestUngroup,
    requestDeleteGroup,
    popCardFromGroupById,
    toggleGroupPinById,
    moveGroupToColumnById,
  };
}
