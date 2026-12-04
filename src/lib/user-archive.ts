import type { UserSettingsEntity } from './persistence-types';

export const isUserArchived = (user: Pick<UserSettingsEntity, 'archived'>): boolean =>
  user.archived === true;

/**
 * Users available for new assignments and active planning. Archived users are
 * intentionally excluded from this list, but remain in `UsersContext.users`
 * so historical assignments can still resolve their names and avatars.
 */
export const filterActiveUsers = <T extends Pick<UserSettingsEntity, 'archived'>>(
  users: T[],
): T[] => users.filter((user) => !isUserArchived(user));
