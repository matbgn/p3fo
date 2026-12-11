import React from 'react';
import { useUsersContext } from '@/context/UsersContext';
import { useUserSettings } from '@/hooks/useUserSettings';
import type { MonthlyBalanceData } from '@/lib/persistence-types';

/**
 * Resolve the monthly-balance map for `userId`, or `null` when it cannot be
 * proven complete.
 *
 * `GET /api/users` strips `monthlyBalances` for everyone (including self); the
 * caller's own full settings come from `/api/user-settings/:self`. Both
 * `updateUser` and `db.updateUserSettings` replace the whole column on write
 * (a shallow patch merge), so seeding a write from a stripped `{}` map would
 * drop every other stored month. Callers must therefore refuse to write when
 * this returns `null` instead of falling back to an empty map.
 */
export function useMonthlyBalances(userId: string): Record<string, MonthlyBalanceData> | null {
  const { users } = useUsersContext();
  const { userSettings, userId: currentUserId, loading: settingsLoading } = useUserSettings();

  const selectedUser = users.find((user) => user.userId === userId);

  return React.useMemo<Record<string, MonthlyBalanceData> | null>(() => {
    const ownBalances =
      userId === currentUserId && !settingsLoading ? userSettings.monthlyBalances : undefined;
    return selectedUser?.monthlyBalances ?? ownBalances ?? null;
  }, [selectedUser, userId, currentUserId, settingsLoading, userSettings.monthlyBalances]);
}
