import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('./TimetableChart', () => ({ default: () => null }));
vi.mock('./TimetableRawTable', () => ({ default: () => null }));
vi.mock('@/components/ui/loading-spinner', () => ({ LoadingSpinner: () => null }));
vi.mock('@/context/SettingsContext', () => ({ useSettingsContext: vi.fn() }));
vi.mock('@/context/UsersContext', () => ({ useUsersContext: vi.fn() }));
vi.mock('@/hooks/useUserSettings', () => ({ useUserSettings: vi.fn() }));
vi.mock('@/hooks/useIndividualMetrics', () => ({ useIndividualMetrics: vi.fn() }));

import HourlyBalance from './HourlyBalance';
import { useSettingsContext } from '@/context/SettingsContext';
import { useUsersContext } from '@/context/UsersContext';
import { useUserSettings } from '@/hooks/useUserSettings';
import { useIndividualMetrics } from '@/hooks/useIndividualMetrics';
import type { DataPoint } from '@/utils/projectedHours';
import type { MonthlyBalanceData } from '@/lib/persistence-types';

const mockUseSettings = useSettingsContext as unknown as ReturnType<typeof vi.fn>;
const mockUseUsers = useUsersContext as unknown as ReturnType<typeof vi.fn>;
const mockUseUserSettings = useUserSettings as unknown as ReturnType<typeof vi.fn>;
const mockUseIndividualMetrics = useIndividualMetrics as unknown as ReturnType<typeof vi.fn>;

const pad = (value: number) => String(value).padStart(2, '0');
const MONTH_LABEL = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;

const now = new Date();
const previousMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
const olderMonth = new Date(now.getFullYear(), now.getMonth() - 2, 1);
const previousDescId = MONTH_LABEL(previousMonth);
const olderDescId = MONTH_LABEL(olderMonth);

const dataPoint = (descId: string): DataPoint => ({
  date: descId,
  descId,
  workload: 100,
  hourlyBalance: 5,
  hoursDone: 10,
  hoursDue: 8,
  projected: false,
  cumulativeBalance: 5,
  vacationsHourlyTaken: 0,
  vacationsHourlyBalance: 0,
});

const settings = {
  country: 'CH',
  region: 'BE',
  hoursToBeDoneByDay: 8,
  userWorkloadPercentage: 100,
  hourlyBalanceLimitUpper: 10,
  hourlyBalanceLimitLower: -10,
  preferredWorkingDays: { '1': 1, '2': 1, '3': 1, '4': 1, '5': 1 },
};

const storedOlderMonth: MonthlyBalanceData = { workload: 100, hourlyBalance: 1, hoursDone: 2 };

describe('HourlyBalance monthly-balance persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseSettings.mockReturnValue({ settings });
    mockUseIndividualMetrics.mockReturnValue({
      status: 'ready',
      data: { userId: 'self', historical: [dataPoint(previousDescId)], workload: 100 },
    });
  });

  it('keeps other stored months when auto-persisting the previous month for the signed-in user', async () => {
    const updateUser = vi.fn().mockResolvedValue(undefined);
    mockUseUsers.mockReturnValue({
      users: [{ userId: 'self', username: 'Me' }], // `GET /api/users` strips monthlyBalances
      updateUser,
    });
    mockUseUserSettings.mockReturnValue({
      userId: 'self',
      loading: false,
      // The caller's own settings are always loaded in full.
      userSettings: { monthlyBalances: { [olderDescId]: storedOlderMonth } },
    });

    render(<HourlyBalance userId="self" />);

    await waitFor(() => expect(updateUser).toHaveBeenCalled());
    const patch = updateUser.mock.calls[0][1] as { monthlyBalances: Record<string, MonthlyBalanceData> };
    expect(Object.keys(patch.monthlyBalances).sort()).toEqual([olderDescId, previousDescId].sort());
    expect(patch.monthlyBalances[olderDescId]).toEqual(storedOlderMonth);
  });

  it('does not write a partial map when another user’s balances are not readable', async () => {
    const updateUser = vi.fn().mockResolvedValue(undefined);
    mockUseUsers.mockReturnValue({
      users: [{ userId: 'other', username: 'Other' }],
      updateUser,
    });
    mockUseUserSettings.mockReturnValue({
      userId: 'self',
      loading: false,
      userSettings: { monthlyBalances: { [olderDescId]: storedOlderMonth } },
    });

    render(<HourlyBalance userId="other" />);

    await waitFor(() => expect(mockUseIndividualMetrics).toHaveBeenCalled());
    expect(updateUser).not.toHaveBeenCalled();
  });
});
