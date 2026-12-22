import { describe, expect, it } from 'vitest';
import {
  addCommentToCard,
  canMutateComment,
  cleanCommentContent,
  createCardComment,
  deleteCardComment,
  isCommentAnonymous,
  maskAnonymousComments,
  readCommentAnonymousPreference,
  subscribeCommentAnonymousPreference,
  updateCardComment,
  writeCommentAnonymousPreference,
} from './card-comments';

const baseCard = { id: 'card-1', comments: [] as ReturnType<typeof createCardComment>[] };

describe('card comments', () => {
  it('rejects zero-width or whitespace-only content when cleaning', () => {
    expect(cleanCommentContent('  \u200b  ')).toBe('');
  });

  it('creates an anonymous comment while keeping internal authorship', () => {
    const comment = createCardComment(
      { content: '  candid note  ', authorId: 'user-1', anonymous: true, id: 'c1', createdAt: 10 },
      () => 'fallback',
    );
    expect(comment).toMatchObject({
      id: 'c1',
      content: 'candid note',
      authorId: 'user-1',
      isAnonymous: true,
      createdAt: 10,
    });
    expect(isCommentAnonymous(comment)).toBe(true);
  });

  it('adds, updates and deletes comments immutably', () => {
    const comment = createCardComment({ content: 'first', authorId: 'user-1', id: 'c1', createdAt: 1 });
    const added = addCommentToCard(baseCard, comment);
    expect(added.comments).toHaveLength(1);
    expect(baseCard.comments).toHaveLength(0);

    const updated = updateCardComment(added, 'c1', 'edited', 42);
    expect(updated.comments?.[0]).toMatchObject({ content: 'edited', updatedAt: 42 });

    const deleted = deleteCardComment(updated, 'c1');
    expect(deleted.comments).toEqual([]);
  });

  it('ignores empty edits', () => {
    const comment = createCardComment({ content: 'first', authorId: 'user-1', id: 'c1' });
    const added = addCommentToCard(baseCard, comment);
    expect(updateCardComment(added, 'c1', '   ').comments?.[0].content).toBe('first');
  });

  it('allows the author, an anonymous author, or a moderator to mutate', () => {
    expect(canMutateComment({ authorId: 'user-1' }, 'user-1', false)).toBe(true);
    expect(canMutateComment({ authorId: 'user-1' }, 'user-2', false)).toBe(false);
    expect(canMutateComment({ authorId: 'user-1' }, 'user-2', true)).toBe(true);
    expect(canMutateComment({ authorId: 'user-1' }, null, true)).toBe(false);
  });

  it('notifies mounted comment composers when the anonymous preference changes', () => {
    const boardType = 'test-subscription-board';
    const calls: boolean[] = [];
    const unsubscribe = subscribeCommentAnonymousPreference(boardType, () => {
      calls.push(readCommentAnonymousPreference(boardType));
    });
    writeCommentAnonymousPreference(boardType, true);
    writeCommentAnonymousPreference(boardType, false);
    unsubscribe();
    writeCommentAnonymousPreference(boardType, true);
    expect(calls).toEqual([true, false]);
    expect(readCommentAnonymousPreference(boardType)).toBe(true);
  });

  it('masks anonymous comment authors without touching named comments', () => {
    const comments = [
      { id: 'a', content: 'anon', authorId: 'user-1', isAnonymous: true, createdAt: 1 },
      { id: 'b', content: 'named', authorId: 'user-2', createdAt: 2 },
      { id: 'c', content: 'legacy', authorId: null, createdAt: 3 },
    ];
    const masked = maskAnonymousComments(comments)!;
    expect(masked[0]).toMatchObject({ authorId: null, isAnonymous: true });
    expect(masked[1].authorId).toBe('user-2');
    expect(masked[2]).toMatchObject({ authorId: null, isAnonymous: true });
  });
});
