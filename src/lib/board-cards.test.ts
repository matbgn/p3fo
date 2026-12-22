import { describe, expect, it } from 'vitest';
import {
  cardBelongsToUser,
  isCardAnonymous,
  isCardOwner,
  newCardOwnerFields,
  normalizeCardOwnerFields,
  reassignedCardOwnerFields,
} from './board-cards';

describe('board card identity', () => {
  it('keeps legacy authorless cards anonymous', () => {
    expect(isCardAnonymous({ authorId: null })).toBe(true);
  });

  it('hides the author display while preserving ownership', () => {
    const card = { authorId: null, isAnonymous: true, ownerId: 'user-1' };
    expect(isCardAnonymous(card)).toBe(true);
    expect(cardBelongsToUser(card, 'user-1')).toBe(false);
    expect(isCardOwner(card, 'user-1')).toBe(true);
    expect(isCardOwner(card, 'user-2')).toBe(false);
  });

  it('keeps legacy anonymous authorId cards owned without exposing them', () => {
    const card = { authorId: 'user-1', isAnonymous: true };
    expect(isCardAnonymous(card)).toBe(true);
    expect(isCardOwner(card, 'user-1')).toBe(true);
  });

  it('recognises named cards owned by a user', () => {
    const card = { authorId: 'user-1', isAnonymous: false };
    expect(isCardAnonymous(card)).toBe(false);
    expect(cardBelongsToUser(card, 'user-1')).toBe(true);
    expect(cardBelongsToUser(card, 'user-2')).toBe(false);
    expect(isCardOwner(card, 'user-1')).toBe(true);
    expect(isCardOwner(card, 'user-2')).toBe(false);
  });
});

describe('card owner field transitions', () => {
  it('creates named and anonymous owner fields consistently', () => {
    expect(newCardOwnerFields(false, 'user-1')).toEqual({
      authorId: 'user-1',
      isAnonymous: undefined,
      ownerId: undefined,
    });
    expect(newCardOwnerFields(true, 'user-1')).toEqual({
      authorId: null,
      isAnonymous: true,
      ownerId: 'user-1',
    });
  });

  it('repairs stale anonymous fields written by pre-deploy clients on reassignment', () => {
    expect(
      normalizeCardOwnerFields({
        authorId: 'user-2',
        isAnonymous: true,
        ownerId: 'user-1',
      }),
    ).toEqual({ authorId: 'user-2', isAnonymous: false, ownerId: undefined });
    // Legacy anonymous cards with an authorId but no ownerId stay anonymous.
    expect(
      normalizeCardOwnerFields({ authorId: 'user-1', isAnonymous: true }),
    ).toEqual({ authorId: 'user-1', isAnonymous: true });
    // New anonymous cards (no displayed author) keep their internal owner.
    expect(
      normalizeCardOwnerFields({ authorId: null, isAnonymous: true, ownerId: 'user-1' }),
    ).toEqual({ authorId: null, isAnonymous: true, ownerId: 'user-1' });
  });

  it('clears ownership when a moderator reassigns or anonymizes the author', () => {
    expect(reassignedCardOwnerFields(null)).toEqual({
      authorId: null,
      isAnonymous: true,
      ownerId: undefined,
    });
    expect(reassignedCardOwnerFields('user-2')).toEqual({
      authorId: 'user-2',
      isAnonymous: false,
      ownerId: undefined,
    });
  });
});
