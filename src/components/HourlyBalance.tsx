import React, { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import TimetableChart from "./TimetableChart";
import TimetableRawTable from "./TimetableRawTable";
import type { DataPoint } from "@/utils/projectedHours";
import { getWorkingDays } from "@/utils/workingdays";
import { useSettingsContext } from "@/context/SettingsContext";
import { useUsersContext } from "@/context/UsersContext";
import { useUserSettings } from "@/hooks/useUserSettings";
import { useMonthlyBalances } from "@/hooks/useMonthlyBalances";
import { useIndividualMetrics } from "@/hooks/useIndividualMetrics";
import { IndividualMetricsBoundary } from "@/components/IndividualMetricsBoundary";
import { Button } from "@/components/ui/button";
import { MonthlyBalanceData } from "@/lib/persistence-types";

interface HourlyBalanceProps {
    userId: string;
    /**
     * Whether the metrics view is the active top-level view. The view is kept
     * alive when hidden, so it must not keep refetching the server projection
     * while the user is elsewhere in the app.
     */
    active?: boolean;
}

const HourlyBalance: React.FC<HourlyBalanceProps> = ({ userId, active = true }) => {
    const { t } = useTranslation();
    const { settings } = useSettingsContext();
    const { users, updateUser } = useUsersContext();
    const { userSettings, userId: currentUserId } = useUserSettings();
    const [monthsBack, setMonthsBack] = useState(6);

    const selectedUser = users.find((u) => u.userId === userId);
    // `null` when we cannot prove we hold the full map (see useMonthlyBalances);
    // the mutating handlers below refuse instead of wiping other stored months.
    const monthlyBalances = useMonthlyBalances(userId);

    // Person-level data: the adapter aggregates this user's tasks across every
    // scope the caller can read, instead of the active view's subtree.
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    const metrics = useIndividualMetrics({
        userId,
        year: currentYear,
        month: currentMonth,
        monthsForward: 6,
        enabled: active,
    });
    const data = metrics.status === 'ready' ? metrics.data : null;
    const dataPoints = React.useMemo(() => data?.historical ?? [], [data]);

    // Use selected user's workload if available, otherwise fallback to settings.
    const userWorkload = data?.workload ?? selectedUser?.workload ?? settings.userWorkloadPercentage;

    // Filter data: separate projected from actual, and exclude future months (they belong in Vacations view only)
    const currentDescId = `${currentYear}-${String(currentMonth).padStart(2, '0')}`;
    const historyDataUpToCurrentMonth = dataPoints.filter(d => !d.projected && d.descId <= currentDescId);
    const projectedData = dataPoints.filter(d => d.projected);
    const chartHistoryData = historyDataUpToCurrentMonth.slice(-monthsBack);
    const chartData = chartHistoryData;

    const tableData = historyDataUpToCurrentMonth.slice(-monthsBack);
    const hasMoreHistory = historyDataUpToCurrentMonth.length > monthsBack;

    const displayUserName =
        userId === "unassigned"
            ? t("common.unassigned")
            : selectedUser
                ? selectedUser.username
                : userSettings.username || t("metrics.forecast.selectUser");

    // Auto-persist previous month if missing (Lazy Persistence)
    useEffect(() => {
        // `monthlyBalances` is `null` when we cannot prove we hold the full map;
        // skipping the write prevents replacing the column with a partial one.
        if (!userId || userId === "unassigned" || !selectedUser || !monthlyBalances) return;
        // Only persist from metrics that belong to this user. When the selected
        // user changes, the hook's previous result is still in state for one
        // render; writing then would store the previous user's hours in this
        // user's balance.
        if (!data || data.userId !== userId) return;

        const prevDate = new Date(currentYear, currentMonth - 2, 1);
        const prevYear = prevDate.getFullYear();
        const prevMonth = prevDate.getMonth() + 1;
        const prevDescId = `${prevYear}-${String(prevMonth).padStart(2, '0')}`;

        const previousBalance = monthlyBalances[prevDescId];

        // Repair entries that were auto-persisted at rollover with a 0% workload
        // while still containing tracked hours (the workload was lost on month switch).
        const needsRepair =
            previousBalance !== undefined &&
            previousBalance.isManual !== true &&
            previousBalance.workload === 0 &&
            (previousBalance.hoursDone ?? 0) !== 0 &&
            userWorkload > 0;

        // Create the previous month snapshot, or repair one that lost its workload
        // during a month rollover.
        if (!previousBalance || needsRepair) {
            const projected = dataPoints.find(d => d.descId === prevDescId);

            if (projected) {
                const newBalance: MonthlyBalanceData = {
                    workload: projected.workload,
                    hourlyBalance: projected.hourlyBalance,
                    hoursDone: projected.hoursDone,
                    vacationsHourlyTaken: previousBalance?.vacationsHourlyTaken ?? projected.vacationsHourlyTaken,
                    vacationsHourlyBalance: previousBalance?.vacationsHourlyBalance ?? projected.vacationsHourlyBalance,
                    isManual: previousBalance?.isManual ?? false
                };

                const updatedMonthlyBalances = {
                    ...monthlyBalances,
                    [prevDescId]: newBalance,
                };

                // Save it
                updateUser(userId, { monthlyBalances: updatedMonthlyBalances });
            }
        }
    }, [userId, selectedUser, monthlyBalances, data, dataPoints, userWorkload, updateUser, currentYear, currentMonth]);

    const handleUpdate = async (descId: string, field: keyof DataPoint, value: number) => {
        if (!userId || userId === "unassigned" || !monthlyBalances) {
            return;
        }

        const currentBalance = monthlyBalances[descId] || {
            workload: userWorkload,
            hourlyBalance: 0,
            hoursDone: 0,
        };

        const updatedBalance: MonthlyBalanceData = {
            ...currentBalance,
            [field]: value,
            isManual: true,
            modifiedBy: currentUserId // Track who modified it (current logged in user)
        };

        // Recalculate hourlyBalance if workload or hours_done changed
        if (field === 'workload' || field === 'hoursDone') {
            const [year, month] = descId.split('-').map(Number);
            // Hours due is based on ALL working days (Mon-Fri), NOT preferred days
            const workingDays = getWorkingDays(year, month, 1, undefined, settings.country, settings.region);
            const workload = field === 'workload' ? value : updatedBalance.workload;
            const hoursDone = field === 'hoursDone' ? value : updatedBalance.hoursDone;
            const hoursDue = workingDays * (settings.hoursToBeDoneByDay ?? 8) * (workload / 100);
            updatedBalance.hourlyBalance = hoursDone - hoursDue;
        }

        // Ensure all fields are present if creating new entry
        if (!monthlyBalances[descId]) {
            // Logic handled by default values above and recalculation
            if (updatedBalance.workload === undefined) updatedBalance.workload = 0;
            if (updatedBalance.hoursDone === undefined) updatedBalance.hoursDone = 0;
            if (updatedBalance.hourlyBalance === undefined) updatedBalance.hourlyBalance = 0;
        }

        const updatedMonthlyBalances = {
            ...monthlyBalances,
            [descId]: updatedBalance,
        };

        await updateUser(userId, { monthlyBalances: updatedMonthlyBalances });
    };

    const handleDelete = async (descId: string) => {
        if (!userId || userId === "unassigned" || !monthlyBalances) return;

        const updatedMonthlyBalances = { ...monthlyBalances };
        delete updatedMonthlyBalances[descId];

        await updateUser(userId, { monthlyBalances: updatedMonthlyBalances });
    };

    const handleAddPastRecord = async () => {
        if (!userId || userId === "unassigned" || !monthlyBalances) return;

        // Find the oldest month in historyData
        const oldestEntry = historyDataUpToCurrentMonth[0];
        let targetYear, targetMonth;

        if (oldestEntry) {
            const [y, m] = oldestEntry.descId.split('-').map(Number);
            // Go back one month
            const date = new Date(y, m - 1 - 1, 1); // Month is 0-indexed in Date, but m is 1-indexed. So m-1 is current month index. m-2 is previous.
            targetYear = date.getFullYear();
            targetMonth = date.getMonth() + 1;
        } else {
            // Should not happen as we always have current month, but fallback to now - 1 month
            const previousDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
            targetYear = previousDate.getFullYear();
            targetMonth = previousDate.getMonth() + 1;
        }

        const descId = `${targetYear}-${String(targetMonth).padStart(2, '0')}`;

        // Create entry with 0 workload as requested
        const newBalance: MonthlyBalanceData = {
            workload: 0,
            hourlyBalance: 0,
            hoursDone: 0
        };

        const updatedMonthlyBalances = {
            ...monthlyBalances,
            [descId]: newBalance,
        };

        await updateUser(userId, { monthlyBalances: updatedMonthlyBalances });
    };

    return (
        <IndividualMetricsBoundary state={metrics}>
            {() => (
                <div className="flex flex-col gap-4 h-full">
                    <div className="flex flex-col lg:flex-row gap-6 h-full items-start">
                        <div className="w-full lg:w-1/3 lg:min-w-[300px] flex flex-col order-2 lg:order-1">
                            {/* Table: newest month at top, oldest at bottom */}
                            <div className="flex-1 overflow-auto">
                                <TimetableRawTable
                                    data={[...tableData].reverse()}
                                    onUpdate={handleUpdate}
                                    onDelete={handleDelete}
                                    isRowDeletable={(index) => index === tableData.length - 1 && !hasMoreHistory}
                                />
                            </div>
                            <div className="mt-4 flex flex-col gap-2 justify-center items-center">
                                {!hasMoreHistory && (
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={handleAddPastRecord}
                                    >
                                        {t("metrics.hourlyBalance.addPastRecord")}
                                    </Button>
                                )}
                                {hasMoreHistory && (
                                    <Button variant="outline" size="sm" onClick={() => setMonthsBack(prev => prev + 6)}>
                                        {t("metrics.hourlyBalance.loadPrevious")}
                                    </Button>
                                )}
                            </div>
                        </div>
                        <div className="w-full lg:flex-1 h-[400px] lg:h-[600px] flex flex-col order-1 lg:order-2">
                            {/* Chart: oldest month on left, newest on right */}
                            <TimetableChart
                                data={chartData}
                                limitUpper={settings.hourlyBalanceLimitUpper}
                                limitLower={settings.hourlyBalanceLimitLower}
                            />
                        </div>
                    </div>
                </div>
            )}
        </IndividualMetricsBoundary>
    );
};

export default HourlyBalance;
