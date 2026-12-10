import { useMemo } from 'react';
import { useAllTasks } from '@/hooks/useAllTasks';
import { useSettingsContext } from '@/context/SettingsContext';
import { useUserSettings } from '@/hooks/useUserSettings';
import { useUsersContext } from '@/context/UsersContext';
import { getHistoricalHourlyBalances, getProjectedHoursForActualMonth } from '@/utils/projectedHours';
import { normalizePreferredDays } from '@/utils/scheduler-utils';

export interface ForecastSummary {
  hoursProjected: number;
  hoursDue: number;
  /** Projected balance for the current month, including the previous month. */
  totalProjectedBalance: number;
  /** Projected balance as a fraction of the workload (drives the pill colour). */
  ratio: number;
  loading: boolean;
}

/**
 * Current-month forecast headline values for the signed-in user, mirroring the
 * Forecast tab: projected vs. due hours plus the projected hourly balance. Kept
 * in one hook so the spotlight card cannot drift from the metrics view.
 */
export function useForecastSummary(): ForecastSummary {
  const { tasks, loading } = useAllTasks();
  const { settings } = useSettingsContext();
  const { userId } = useUserSettings();
  const { users } = useUsersContext();

  return useMemo(() => {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth() + 1;

    const selectedUser = users.find((user) => user.userId === userId);
    const filteredTasks = selectedUser
      ? tasks.filter((task) => task.userId === userId || task.userId === selectedUser.username)
      : tasks;

    const normalized = selectedUser?.preferredWorkingDays
      ? normalizePreferredDays(selectedUser.preferredWorkingDays as number[] | Record<string, number>)
      : settings.preferredWorkingDays;
    const preferredWorkingDays: Record<string, number> = {};
    Object.entries(normalized).forEach(([key, value]) => {
      preferredWorkingDays[String(key)] = value;
    });

    const forecastSettings = {
      ...settings,
      userWorkloadPercentage: selectedUser?.workload ?? settings.userWorkloadPercentage,
      preferredWorkingDays,
    };

    const descId = `${year}-${String(month).padStart(2, '0')}`;
    const vacationsTaken = selectedUser?.monthlyBalances?.[descId]?.vacationsHourlyTaken || 0;

    const monthlyBalances = selectedUser?.monthlyBalances || {};
    const historicalData = getHistoricalHourlyBalances(
      filteredTasks,
      forecastSettings,
      0,
      monthlyBalances,
      forecastSettings.userWorkloadPercentage,
    );

    let prevYear = year;
    let prevMonth = month - 1;
    if (prevMonth === 0) {
      prevMonth = 12;
      prevYear -= 1;
    }
    const prevDescId = `${prevYear}-${String(prevMonth).padStart(2, '0')}`;
    const prevMonthData = historicalData.find((entry) => entry.descId === prevDescId);
    const previousBalance = prevMonthData ? prevMonthData.cumulativeBalance : 0;

    const projected = getProjectedHoursForActualMonth(year, month, filteredTasks, forecastSettings, vacationsTaken);
    const totalProjectedBalance = projected.hourlyBalanceProjection + previousBalance;
    const workloadPercentage = forecastSettings.userWorkloadPercentage;

    return {
      hoursProjected: projected.totalTimeExpandedInHours,
      hoursDue: projected.hoursDue,
      totalProjectedBalance: Math.round(totalProjectedBalance * 10) / 10,
      ratio: workloadPercentage ? totalProjectedBalance / workloadPercentage : 0,
      loading,
    };
  }, [tasks, settings, userId, users, loading]);
}
