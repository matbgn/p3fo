import { describe, expect, it } from 'vitest';
import { cardBelongsToUser, isCardAnonymous } from './board-cards';

describe('board card identity', () => {
  it('keeps legacy authorless cards anonymous', () => {
    expect(isCardAnonymous({ authorId: null })).toBe(true);
  });

  it('hides the author display while preserving ownership', () => {
    const card = { authorId: 'user-1', isAnonymous: true };
    expect(isCardAnonymous(card)).toBe(true);
    expect(cardBelongsToUser(card, 'user-1')).toBe(false);
  });

  it('recognises named cards owned by a user', () => {
    const card = { authorId: 'user-1', isAnonymous: false };
    expect(isCardAnonymous(card)).toBe(false);
    expect(cardBelongsToUser(card, 'user-1')).toBe(true);
    expect(cardBelongsToUser(card, 'user-2')).toBe(false);
  });
});
