import type { CardComment, FertilizationCard } from './persistence-types';

export interface NewCardCommentInput {
  content: string;
  authorId: string;
  anonymous?: boolean;
  id?: string;
  createdAt?: number;
}

/** Remove zero-width-only input so empty comments (including invisible chars) are rejected. */
export const cleanCommentContent = (content: string): string =>
  content.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();

export const createCardComment = (
  input: NewCardCommentInput,
  makeId: () => string = () => crypto.randomUUID(),
): CardComment => ({
  id: input.id ?? makeId(),
  content: cleanCommentContent(input.content),
  authorId: input.authorId,
  isAnonymous: input.anonymous || undefined,
  createdAt: input.createdAt ?? Date.now(),
});

/**
 * Comments are anonymous when explicitly marked or when they are legacy rows
 * with no stored author. Ownership (`authorId`) is retained for edit/delete
 * rights; only display uses this predicate.
 */
export const isCommentAnonymous = (comment: Pick<CardComment, 'authorId' | 'isAnonymous'>): boolean =>
  Boolean(comment.isAnonymous) || !comment.authorId;

export const canMutateComment = (
  comment: Pick<CardComment, 'authorId'>,
  userId: string | null,
  isModerator: boolean,
): boolean => Boolean(userId) && (isModerator || comment.authorId === userId);

export const addCommentToCard = <T extends Pick<FertilizationCard, 'comments'>>(
  card: T,
  comment: CardComment,
): T => ({ ...card, comments: [...(card.comments ?? []), comment] });

export const updateCardComment = <T extends Pick<FertilizationCard, 'comments'>>(
  card: T,
  commentId: string,
  content: string,
  updatedAt: number = Date.now(),
): T => {
  const cleaned = cleanCommentContent(content);
  if (!cleaned) return card;
  return {
    ...card,
    comments: (card.comments ?? []).map(comment =>
      comment.id === commentId ? { ...comment, content: cleaned, updatedAt } : comment
    ),
  };
};

export const deleteCardComment = <T extends Pick<FertilizationCard, 'comments'>>(
  card: T,
  commentId: string,
): T => ({
  ...card,
  comments: (card.comments ?? []).filter(comment => comment.id !== commentId),
});

/** Strip author ids from anonymous comments so a shared snapshot cannot reveal them. */
export const maskAnonymousComments = (comments: CardComment[] | undefined): CardComment[] | undefined => {
  if (!comments) return comments;
  return comments.map(comment =>
    isCommentAnonymous(comment) ? { ...comment, authorId: null, isAnonymous: true } : comment
  );
};
