import { useCallback, useState } from 'react';
import type { CardGroup } from '@/lib/persistence-types';
import {
  cardsArrivingInColumn,
  hasLockedCardInSelection,
  readCardDragId,
  readCardIdsDragData,
  readGroupDragId,
  removeCardFromGroups,
  uniqueIds,
  writeCardDragData,
  writeCardIdsDragData,
  writeGroupDragData,
} from '@/lib/board-groups';
import { isCardOwner } from '@/lib/board-cards';
import {
  COLUMN_DRAG_MIME,
  isColumnDrag,
  moveColumn,
  readColumnDragId,
  type ColumnDropPosition,
} from '@/lib/column-order';

export interface BoardDragCard {
  id: string;
  authorId: string | null;
  isAnonymous?: boolean;
  ownerId?: string | null;
}

export interface BoardDragColumn {
  id: string;
}

export interface BoardDragBoard<TCard extends BoardDragCard, TColumn extends BoardDragColumn> {
  cards: TCard[];
  groups?: CardGroup[];
  columns: TColumn[];
  columnOrder?: string[];
}

export interface UseBoardDragAndDropOptions<
  TCard extends BoardDragCard,
  TColumn extends BoardDragColumn,
  TBoard extends BoardDragBoard<TCard, TColumn>
> {
  boardState: TBoard | null;
  isModerator: boolean;
  currentUserId: string;
  selectedCardIds: string[];
  selectedCardIdSet: Set<string>;
  isColumnLocked: (columnId: string) => boolean;
  /** Resolves the display column a card belongs to (Dream timeline differs from native column). */
  getColumnId: (card: TCard, board: TBoard) => string;
  /** Applies a card move into a display column (native columnId or Dream timeFrame). */
  relocateCards: (board: TBoard, cardIds: string[], columnId: string) => TCard[];
  promoteCards?: (cards: TCard[], columnId: string) => Promise<void> | void;
  saveBoard: (state: TBoard) => Promise<void> | void;
  moveGroupToColumnById: (groupId: string, columnId: string) => Promise<void>;
  groupCardsWithAnchor: (anchorCardId: string, draggedCardIds: string[]) => Promise<void>;
  /** Fertilization ignores drops into the card's current column; Dream still detaches from groups. */
  skipSameColumnDrop?: boolean;
  /** Columns can be disabled from reordering (e.g. Dream timeline view). */
  canReorderColumns?: boolean;
}

/**
 * Shared card/group/column drag-and-drop state and handlers for both board
 * views. Board-specific lock resolution, column mapping and relocation are
 * injected so drag rules cannot drift between Fertilization and Dream.
 */
export function useBoardDragAndDrop<
  TCard extends BoardDragCard,
  TColumn extends BoardDragColumn,
  TBoard extends BoardDragBoard<TCard, TColumn>
>({
  boardState,
  isModerator,
  currentUserId,
  selectedCardIds,
  selectedCardIdSet,
  isColumnLocked,
  getColumnId,
  relocateCards,
  promoteCards,
  saveBoard,
  moveGroupToColumnById,
  groupCardsWithAnchor,
  skipSameColumnDrop = true,
  canReorderColumns = true,
}: UseBoardDragAndDropOptions<TCard, TColumn, TBoard>) {
  const [columnDragId, setColumnDragId] = useState<string | null>(null);
  const [columnDropTarget, setColumnDropTarget] = useState<{
    id: string;
    position: ColumnDropPosition;
  } | null>(null);

  const draggedCardIdsFor = useCallback(
    (e: React.DragEvent, cardId: string): string[] => {
      const parsed = readCardIdsDragData(e.dataTransfer);
      if (parsed.length > 0) return uniqueIds(parsed);
      const selected = selectedCardIdSet.has(cardId) ? selectedCardIds : [cardId];
      return uniqueIds([cardId, ...selected]);
    },
    [selectedCardIdSet, selectedCardIds]
  );

  const draggedIdsFromTransfer = useCallback(
    (e: React.DragEvent): string[] => {
      if (isColumnDrag(e.dataTransfer)) return [];
      const groupId = readGroupDragId(e.dataTransfer);
      if (groupId) {
        const group = (boardState?.groups || []).find(g => g.id === groupId);
        if (!group) return [];
        const includeSelection = group.cardIds.some(id => selectedCardIdSet.has(id));
        return includeSelection ? uniqueIds([...group.cardIds, ...selectedCardIds]) : group.cardIds;
      }
      const cardId = readCardDragId(e.dataTransfer);
      return cardId ? draggedCardIdsFor(e, cardId) : [];
    },
    [boardState, draggedCardIdsFor, selectedCardIdSet, selectedCardIds]
  );

  /** Any card being moved/merged must come from an unlocked display column. */
  const hasLockedSourceCard = useCallback(
    (board: TBoard, cardIds: Iterable<string>): boolean =>
      hasLockedCardInSelection(board, cardIds, getColumnId, isColumnLocked),
    [getColumnId, isColumnLocked]
  );

  const handleDragStart = useCallback(
    (e: React.DragEvent, cardId: string) => {
      writeCardDragData(e.dataTransfer, cardId);
      writeCardIdsDragData(e.dataTransfer, draggedCardIdsFor(e, cardId));
    },
    [draggedCardIdsFor]
  );

  const handleGroupDragStart = useCallback((e: React.DragEvent, groupId: string) => {
    writeGroupDragData(e.dataTransfer, groupId);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);

  const handleDropOnCard = useCallback(
    async (e: React.DragEvent, targetCardId: string) => {
      if (!boardState) return;
      if (!isModerator) return;
      if (isColumnDrag(e.dataTransfer) || readColumnDragId(e.dataTransfer)) return;
      const targetCard = boardState.cards.find(c => c.id === targetCardId);
      if (!targetCard) return;
      if (isColumnLocked(getColumnId(targetCard, boardState))) return;
      // Never fall back to the drop target as the dragged id: a non-card drag
      // must not silently group the selected cards with the hovered card.
      const draggedIds = draggedIdsFromTransfer(e);
      if (!draggedIds.some(id => id !== targetCardId)) return;
      if (hasLockedSourceCard(boardState, draggedIds)) return;
      await groupCardsWithAnchor(targetCardId, draggedIds);
    },
    [
      boardState,
      draggedIdsFromTransfer,
      getColumnId,
      groupCardsWithAnchor,
      hasLockedSourceCard,
      isColumnLocked,
      isModerator,
    ]
  );

  const handleDropOnGroup = useCallback(
    async (e: React.DragEvent, groupId: string) => {
      if (!boardState) return;
      if (!isModerator) return;
      if (isColumnDrag(e.dataTransfer) || readColumnDragId(e.dataTransfer)) return;
      const group = (boardState.groups || []).find(g => g.id === groupId);
      if (!group) return;
      if (isColumnLocked(group.columnId)) return;
      const draggedIds = draggedIdsFromTransfer(e);
      if (hasLockedSourceCard(boardState, draggedIds)) return;
      if (draggedIds.some(id => !group.cardIds.includes(id))) {
        await groupCardsWithAnchor(group.cardIds[0], draggedIds);
      }
    },
    [
      boardState,
      draggedIdsFromTransfer,
      groupCardsWithAnchor,
      hasLockedSourceCard,
      isColumnLocked,
      isModerator,
    ]
  );

  const handleDrop = useCallback(
    async (e: React.DragEvent, targetColumnId: string) => {
      e.preventDefault();
      if (!boardState) return;

      const groupId = readGroupDragId(e.dataTransfer);
      if (groupId) {
        const group = (boardState.groups || []).find(g => g.id === groupId);
        if (!group) return;
        if (isColumnLocked(group.columnId) || isColumnLocked(targetColumnId)) return;
        await moveGroupToColumnById(groupId, targetColumnId);
        return;
      }

      const cardId = readCardDragId(e.dataTransfer);
      if (!cardId) return;
      const cardsById = new Map(boardState.cards.map(c => [c.id, c]));
      const card = cardsById.get(cardId);
      if (!card) return;
      if (!isModerator && !isCardOwner(card, currentUserId)) return;
      if (isColumnLocked(targetColumnId)) return;

      const candidateIds = isModerator ? draggedCardIdsFor(e, cardId) : [cardId];
      const idsToMove = uniqueIds(candidateIds).filter(id => cardsById.has(id));
      if (idsToMove.length === 0) return;
      const moveIdSet = new Set(idsToMove);
      const movingCards = boardState.cards.filter(c => moveIdSet.has(c.id));
      if (movingCards.length === 0) return;
      if (hasLockedSourceCard(boardState, idsToMove)) return;
      if (
        skipSameColumnDrop &&
        movingCards.every(c => getColumnId(c, boardState) === targetColumnId)
      ) {
        return;
      }

      const arriving = cardsArrivingInColumn(boardState, movingCards, targetColumnId, getColumnId);
      if (arriving.length > 0 && promoteCards) {
        await promoteCards(arriving, targetColumnId);
      }
      const nextGroups = idsToMove.reduce(
        (groups, id) => removeCardFromGroups(groups, id),
        boardState.groups || []
      );
      await saveBoard({
        ...boardState,
        cards: relocateCards(boardState, idsToMove, targetColumnId),
        groups: nextGroups,
      } as TBoard);
    },
    [
      boardState,
      currentUserId,
      draggedCardIdsFor,
      getColumnId,
      hasLockedSourceCard,
      isColumnLocked,
      isModerator,
      moveGroupToColumnById,
      promoteCards,
      relocateCards,
      saveBoard,
      skipSameColumnDrop,
    ]
  );

  const handleColumnDragStart = useCallback((e: React.DragEvent, columnId: string) => {
    if (!canReorderColumns) return;
    e.dataTransfer.setData(COLUMN_DRAG_MIME, columnId);
    e.dataTransfer.effectAllowed = 'move';
    setColumnDragId(columnId);
  }, [canReorderColumns]);

  const handleColumnDragOver = useCallback(
    (e: React.DragEvent, targetColumnId: string) => {
      if (!canReorderColumns || !columnDragId || columnDragId === targetColumnId) return;
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      const position: ColumnDropPosition =
        e.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
      setColumnDropTarget(prev =>
        prev?.id === targetColumnId && prev.position === position
          ? prev
          : { id: targetColumnId, position }
      );
    },
    [canReorderColumns, columnDragId]
  );

  /** Leaving a column only clears the indicator; the dragged column id must
   * survive until drop/dragend so target columns can resolve drop position. */
  const clearColumnDropTarget = useCallback(() => {
    setColumnDropTarget(null);
  }, []);

  const resetColumnDrag = useCallback(() => {
    setColumnDragId(null);
    setColumnDropTarget(null);
  }, []);

  const handleColumnDrop = useCallback(
    async (e: React.DragEvent, targetColumnId: string) => {
      e.preventDefault();
      e.stopPropagation();
      if (!canReorderColumns || !boardState || !isModerator) {
        resetColumnDrag();
        return;
      }
      const draggedId = readColumnDragId(e.dataTransfer) || columnDragId;
      const position =
        columnDropTarget?.id === targetColumnId ? columnDropTarget.position : 'before';
      resetColumnDrag();
      if (!draggedId || draggedId === targetColumnId) return;
      const reordered = moveColumn(boardState.columns, draggedId, targetColumnId, position);
      if (reordered === boardState.columns) return;
      await saveBoard({
        ...boardState,
        columns: reordered,
        columnOrder: reordered.map(col => col.id),
      } as TBoard);
    },
    [boardState, canReorderColumns, columnDragId, columnDropTarget, isModerator, resetColumnDrag, saveBoard]
  );

  return {
    columnDropTarget,
    handleDragStart,
    handleGroupDragStart,
    handleDragOver,
    handleDropOnCard,
    handleDropOnGroup,
    handleDrop,
    handleColumnDragStart,
    handleColumnDragOver,
    clearColumnDropTarget,
    resetColumnDrag,
    handleColumnDrop,
  };
}
