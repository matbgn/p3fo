import type { FertilizationCard } from './persistence-types';

/**
 * A card is displayed anonymously when it was explicitly created anonymously
 * or when it is a legacy card with no stored author. Anonymous cards keep
 * their internal owner in `ownerId` (never in `authorId`) so older clients
 * still render them anonymously while the author keeps edit/delete rights.
 * Only display and filters use this predicate. This is UI-level anonymity:
 * shared board data and snapshot APIs still contain `ownerId` for the author.
 */
export function isCardAnonymous(card: Pick<FertilizationCard, 'authorId' | 'isAnonymous'>): boolean {
  return Boolean(card.isAnonymous) || !card.authorId;
}

/** Whether `userId` owns the card for edit/delete/drag rights. */
export function isCardOwner(
  card: Pick<FertilizationCard, 'authorId' | 'isAnonymous' | 'ownerId'>,
  userId: string,
): boolean {
  if (!userId) return false;
  if (!isCardAnonymous(card)) return card.authorId === userId;
  return card.ownerId === userId || card.authorId === userId;
}

export function cardBelongsToUser(
  card: Pick<FertilizationCard, 'authorId' | 'isAnonymous'>,
  userId: string,
): boolean {
  return !isCardAnonymous(card) && card.authorId === userId;
}

export type CardOwnerFields = Pick<FertilizationCard, 'authorId' | 'isAnonymous' | 'ownerId'>;

/**
 * Owner fields for a newly created card. Anonymous cards hide the author in
 * the UI while keeping `ownerId` so the author keeps edit/delete rights.
 */
export function newCardOwnerFields(anonymous: boolean, currentUserId: string): CardOwnerFields {
  return anonymous
    ? { authorId: null, isAnonymous: true, ownerId: currentUserId }
    : { authorId: currentUserId, isAnonymous: undefined, ownerId: undefined };
}

/** Owner fields after a moderator reassigns or clears a card's author. */
export function reassignedCardOwnerFields(authorId: string | null): CardOwnerFields {
  return { authorId, isAnonymous: authorId === null, ownerId: undefined };
}

/**
 * Repair owner fields written by still-open pre-deploy clients during a
 * rolling deploy. Those clients reassign `authorId` by spreading the card,
 * leaving `isAnonymous: true` and the previous `ownerId` behind. A non-empty
 * `authorId` together with an `ownerId` never occurs in the current field
 * model, so treat the reassigned `authorId` as authoritative. Legacy anonymous
 * cards (`isAnonymous: true` with an `authorId` but no `ownerId`) stay as-is.
 */
export function normalizeCardOwnerFields<
  T extends { authorId?: string | null; isAnonymous?: boolean; ownerId?: string | null },
>(card: T): T {
  if (card.authorId && card.ownerId != null) {
    return { ...card, isAnonymous: false, ownerId: undefined };
  }
  return card;
}

export const normalizeBoardCardOwnerFields = <
  T extends { authorId?: string | null; isAnonymous?: boolean; ownerId?: string | null },
>(
  cards: T[],
): T[] => cards.map(normalizeCardOwnerFields);
