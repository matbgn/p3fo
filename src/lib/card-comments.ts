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
 * rights; only display uses this predicate. This is UI-level anonymity:
 * shared board data and snapshot APIs still contain `authorId`.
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

/** Strip author ids from anonymous comments in masked preview/export content. */
export const maskAnonymousComments = (comments: CardComment[] | undefined): CardComment[] | undefined => {
  if (!comments) return comments;
  return comments.map(comment =>
    isCommentAnonymous(comment) ? { ...comment, authorId: null, isAnonymous: true } : comment
  );
};

const commentAnonymousPreferenceCache = new Map<string, boolean>();
const commentAnonymousPreferenceListeners = new Map<string, Set<() => void>>();
const commentAnonymousStorageKey = (boardType: string): string =>
  `p3fo-comment-anonymous-${boardType}`;

/** Subscribe to preference updates so every mounted card stays in sync. */
export function subscribeCommentAnonymousPreference(
  boardType: string,
  listener: () => void,
): () => void {
  let listeners = commentAnonymousPreferenceListeners.get(boardType);
  if (!listeners) {
    listeners = new Set();
    commentAnonymousPreferenceListeners.set(boardType, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = commentAnonymousPreferenceListeners.get(boardType);
    current?.delete(listener);
    if (current && current.size === 0) {
      commentAnonymousPreferenceListeners.delete(boardType);
    }
  };
}

/**
 * Read the per-board "post comments anonymously" toggle once per page session
 * instead of hitting sessionStorage synchronously for every mounted card.
 */
export function readCommentAnonymousPreference(boardType: string): boolean {
  const cached = commentAnonymousPreferenceCache.get(boardType);
  if (cached !== undefined) return cached;
  let value = false;
  try {
    value = sessionStorage.getItem(commentAnonymousStorageKey(boardType)) === '1';
  } catch {
    // sessionStorage can be unavailable in private browsing.
  }
  commentAnonymousPreferenceCache.set(boardType, value);
  return value;
}

/** Persist the toggle only when the user changes it, and keep the cache in sync. */
export function writeCommentAnonymousPreference(boardType: string, value: boolean): void {
  commentAnonymousPreferenceCache.set(boardType, value);
  try {
    sessionStorage.setItem(commentAnonymousStorageKey(boardType), value ? '1' : '0');
  } catch {
    // sessionStorage can be unavailable in private browsing.
  }
  commentAnonymousPreferenceListeners.get(boardType)?.forEach(listener => listener());
}
