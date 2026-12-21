import type { FertilizationCard } from './persistence-types';

/**
 * A card is displayed anonymously when it was explicitly created anonymously
 * or when it is a legacy card with no stored author. New anonymous cards keep
 * their internal `authorId` so authorship rights survive; only display and
 * filters use this predicate.
 */
export function isCardAnonymous(card: Pick<FertilizationCard, 'authorId' | 'isAnonymous'>): boolean {
  return Boolean(card.isAnonymous) || !card.authorId;
}

export function cardBelongsToUser(
  card: Pick<FertilizationCard, 'authorId' | 'isAnonymous'>,
  userId: string,
): boolean {
  return !isCardAnonymous(card) && card.authorId === userId;
}
