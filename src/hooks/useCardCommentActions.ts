import { useCallback } from 'react';
import type { FertilizationCard } from '@/lib/persistence-types';
import {
  addCommentToCard,
  canMutateComment,
  createCardComment,
  deleteCardComment,
  updateCardComment,
} from '@/lib/card-comments';

export type CommentBoardCard = Pick<FertilizationCard, 'id' | 'comments'>;

export interface CommentBoard<TCard extends CommentBoardCard> {
  cards: TCard[];
}

export interface UseCardCommentActionsOptions<
  TCard extends CommentBoardCard,
  TBoard extends CommentBoard<TCard>
> {
  boardState: TBoard | null;
  saveBoard: (state: TBoard) => Promise<void> | void;
  currentUserId: string;
  isModerator: boolean;
  isCardLocked: (card: TCard) => boolean;
}

/**
 * Shared card comment mutations for both board views. Permission checks and
 * validation live in `lib/card-comments`; each board only supplies its lock
 * resolver (Fertilization uses columnId, Dream resolves display columns).
 */
export function useCardCommentActions<
  TCard extends CommentBoardCard,
  TBoard extends CommentBoard<TCard>
>({
  boardState,
  saveBoard,
  currentUserId,
  isModerator,
  isCardLocked,
}: UseCardCommentActionsOptions<TCard, TBoard>) {
  const addCardComment = useCallback(
    async (cardId: string, content: string, anonymous: boolean) => {
      if (!boardState) return;
      const card = boardState.cards.find(c => c.id === cardId);
      if (!card || isCardLocked(card)) return;
      const comment = createCardComment({ content, authorId: currentUserId, anonymous });
      if (!comment.content) return;
      await saveBoard({
        ...boardState,
        cards: boardState.cards.map(c =>
          c.id === cardId ? addCommentToCard(c, comment) : c
        ),
      } as TBoard);
    },
    [boardState, currentUserId, isCardLocked, saveBoard]
  );

  const editCardComment = useCallback(
    async (cardId: string, commentId: string, content: string) => {
      if (!boardState) return;
      const card = boardState.cards.find(c => c.id === cardId);
      if (!card || isCardLocked(card)) return;
      const comment = card.comments?.find(c => c.id === commentId);
      if (!comment || !canMutateComment(comment, currentUserId, isModerator)) return;
      await saveBoard({
        ...boardState,
        cards: boardState.cards.map(c =>
          c.id === cardId ? updateCardComment(c, commentId, content) : c
        ),
      } as TBoard);
    },
    [boardState, currentUserId, isCardLocked, isModerator, saveBoard]
  );

  const removeCardComment = useCallback(
    async (cardId: string, commentId: string) => {
      if (!boardState) return;
      const card = boardState.cards.find(c => c.id === cardId);
      if (!card || isCardLocked(card)) return;
      const comment = card.comments?.find(c => c.id === commentId);
      if (!comment || !canMutateComment(comment, currentUserId, isModerator)) return;
      await saveBoard({
        ...boardState,
        cards: boardState.cards.map(c =>
          c.id === cardId ? deleteCardComment(c, commentId) : c
        ),
      } as TBoard);
    },
    [boardState, currentUserId, isCardLocked, isModerator, saveBoard]
  );

  return { addCardComment, editCardComment, removeCardComment };
}
