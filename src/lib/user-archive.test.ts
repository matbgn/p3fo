import { describe, expect, it } from 'vitest';
import { filterActiveUsers, isUserArchived } from './user-archive';

describe('user archive helpers', () => {
  it('treats only an explicit archived flag as archived', () => {
    expect(isUserArchived({ archived: true })).toBe(true);
    expect(isUserArchived({ archived: false })).toBe(false);
    expect(isUserArchived({})).toBe(false);
  });

  it('keeps active users and excludes archived ones', () => {
    const users = [
      { userId: 'active', archived: false },
      { userId: 'legacy' },
      { userId: 'archived', archived: true },
    ];

    expect(filterActiveUsers(users).map((user) => user.userId)).toEqual(['active', 'legacy']);
  });
});
