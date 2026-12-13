import type { MonthlyBalanceData } from "../lib/persistence-types.js";
import { zonedTimeToUtc } from "../lib/zoned-time.js";
import { getWorkingDays, getPreferredWorkingDays, getPreferredWorkingDaysInRange } from "./workingdays.js";
import Holidays from 'date-holidays';

/**
 * Settings surface the projection maths needs. Declared locally (instead of
 * importing ForecastSettings) so the module can also run on the server, where
 * the React settings context is not available. ForecastSettings is structurally
 * assignable to this.
 */
export interface ForecastSettings {
    userWorkloadPercentage: number;
    hoursToBeDoneByDay?: number;
    country?: string;
    region?: string;
    preferredWorkingDays?: Record<number, number> | Record<string, number>;
    /**
     * IANA time zone used to bucket task timers into calendar months. Omitted
     * keeps the ambient process-local behaviour (correct for the browser, where
     * the process zone is the user's). The server sets it so `new Date(...)`
     * month boundaries do not follow the (usually UTC) server container.
     */
    timeZone?: string;
}

/** Minimal task shape the projection maths reads (timer entries only). */
export type TimedTask = { timer?: { startTime: number; endTime: number }[] | null };

/**
 * Oldest / newest month key that may influence the historical series length.
 * Balance keys are client-writable through the settings API, so an implausible
 * key such as `"999999-12"` must never extend the month loop into a
 * million-iteration hang on the server. Three decades of history and two years
 * of planned future months comfortably cover real data.
 */
const MAX_HISTORY_YEARS_BACK = 30;
const MAX_FUTURE_YEARS_AHEAD = 2;

interface MonthRange {
    minYear: number;
    minMonth: number;
    maxYear: number;
    maxMonth: number;
}

/**
 * Earliest / latest *plausible* month present in `monthlyBalances`, seeded to
 * the current month. Implausible keys (malformed, out of range, month > 12) are
 * ignored so they cannot widen the iteration window that is derived from them.
 */
function getStoredMonthRange(
    monthlyBalances: Record<string, MonthlyBalanceData>,
    currentYear: number,
    currentMonth: number,
): MonthRange {
    let minYear = currentYear;
    let minMonth = currentMonth;
    let maxYear = currentYear;
    let maxMonth = currentMonth;

    Object.keys(monthlyBalances).forEach((key) => {
        const match = /^(\d{4})-(\d{2})$/.exec(key);
        if (!match) return;
        const year = Number(match[1]);
        const month = Number(match[2]);
        if (month < 1 || month > 12) return;
        if (year < currentYear - MAX_HISTORY_YEARS_BACK || year > currentYear + MAX_FUTURE_YEARS_AHEAD) return;
        if (year < minYear || (year === minYear && month < minMonth)) {
            minYear = year;
            minMonth = month;
        }
        if (year > maxYear || (year === maxYear && month > maxMonth)) {
            maxYear = year;
            maxMonth = month;
        }
    });

    return { minYear, minMonth, maxYear, maxMonth };
}

/** Calendar-month bounds (epoch ms) for `year`/`month` in `timeZone` or the process zone. */
function getMonthBounds(year: number, month: number, timeZone?: string): { start: number; end: number } {
    if (timeZone) {
        // Invalid/unreadable zones are handled inside `zonedTimeToUtc`, which
        // returns the naive UTC guess instead of throwing, so there is nothing
        // to catch here.
        const nextMonthYear = month === 12 ? year + 1 : year;
        const nextMonth = month === 12 ? 1 : month + 1;
        return {
            start: zonedTimeToUtc(year, month, 1, 0, 0, 0, timeZone),
            end: zonedTimeToUtc(nextMonthYear, nextMonth, 1, 0, 0, 0, timeZone) - 1,
        };
    }
    return {
        start: new Date(year, month - 1, 1).getTime(),
        end: new Date(year, month, 0, 23, 59, 59, 999).getTime(),
    };
}

// Helper to calculate total time from tasks for a specific month
function calculateHoursDoneFromTasks(tasks: TimedTask[], year: number, month: number, timeZone?: string): number {
    let totalMilliseconds = 0;
    // Start of month (first instant) and end of month (last instant) in the
    // user's calendar, so a task right after local midnight on the 1st is not
    // attributed to the previous month on a UTC server.
    const { start: startOfMonth, end: endOfMonth } = getMonthBounds(year, month, timeZone);

    tasks.forEach(task => {
        if (task.timer && Array.isArray(task.timer)) {
            task.timer.forEach(entry => {
                const start = entry.startTime;
                // If task is running (no endTime), use Date.now() but cap at endOfMonth
                // Actually, if we are calculating for a past month, a running task should count up to end of that month
                // If we are calculating for future, it shouldn't count.
                // But usually we calculate for past/current.

                let end = entry.endTime;
                if (!end || end === 0) {
                    end = Date.now();
                }

                // Check if task starts in the considered month
                if (start >= startOfMonth && start <= endOfMonth) {
                    // Count the entire duration of the task in the month it started
                    if (end > start) {
                        totalMilliseconds += (end - start);
                    }
                }
            });
        }
    });

    return totalMilliseconds / (1000 * 60 * 60);
}



export function getRemainingWorkingDays(year: number, month: number, country: string = 'CH', region: string = 'BE'): number {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;

    // Past month
    if (year < currentYear || (year === currentYear && month < currentMonth)) {
        return 0;
    }

    // Future month
    if (year > currentYear || (year === currentYear && month > currentMonth)) {
        return 1; // Return > 0 to indicate working days exist
    }

    // Current month
    const hd = new Holidays(country, region, { types: ['public'] });
    const lastDayOfMonth = new Date(year, month, 0).getDate();
    const today = now.getDate();

    let remaining = 0;
    // Check from today onwards
    for (let day = today; day <= lastDayOfMonth; day++) {
        const date = new Date(year, month - 1, day);
        if (date.getDay() !== 0 && date.getDay() !== 6 && !hd.isHoliday(date)) {
            remaining++;
        }
    }
    return remaining;
}

// Helper to calculate total time from tasks for a specific date range
function calculateHoursDoneInDateRange(tasks: TimedTask[], startDate: Date, endDate: Date): number {
    let totalMilliseconds = 0;
    const startRange = startDate.getTime();
    const endRange = endDate.getTime();

    tasks.forEach(task => {
        if (task.timer && Array.isArray(task.timer)) {
            task.timer.forEach(entry => {
                const start = entry.startTime;
                let end = entry.endTime;
                if (!end || end === 0) {
                    end = Date.now();
                }

                // Check overlap with range
                const effectiveStart = Math.max(start, startRange);
                const effectiveEnd = Math.min(end, endRange);

                if (effectiveEnd > effectiveStart) {
                    totalMilliseconds += (effectiveEnd - effectiveStart);
                }
            });
        }
    });

    return totalMilliseconds / (1000 * 60 * 60);
}

/**
 * Calculate the historical pace (hours per working day) over a given number of days.
 * This function now considers preferred working days to calculate a more accurate pace
 * for users who don't work all weekdays.
 * 
 * @param tasks - Array of tasks with timer entries
 * @param daysBack - Number of days to look back (default 50)
 * @param preferredDays - Map of preferred working days with capacity (0-1)
 * @param country - Country code for holidays
 * @param region - Region code for holidays
 * @returns Average hours per preferred working day
 */
function calculateHistoryPace(
    tasks: TimedTask[],
    daysBack: number = 50,
    preferredDays: Record<number, number> | undefined,
    country: string = 'CH',
    region: string = 'BE',
    // Callers computing for a specific user pass the reference instant so the
    // 50-day pace window follows the user's clock, not the server's timezone.
    referenceNow?: Date
): number {
    const now = referenceNow ?? new Date();
    const startDate = new Date(now);
    startDate.setDate(now.getDate() - daysBack);

    // Use preferred working days for pace calculation
    const { effectiveDays } = getPreferredWorkingDaysInRange(
        startDate,
        now,
        preferredDays,
        country,
        region
    );

    // Avoid division by zero - if no preferred days in range, fall back to standard working days
    if (effectiveDays === 0) {
        const hd = new Holidays(country, region, { types: ['public'] });
        let fallbackWorkingDays = 0;
        for (let d = new Date(startDate); d <= now; d.setDate(d.getDate() + 1)) {
            if (d.getDay() !== 0 && d.getDay() !== 6 && !hd.isHoliday(d)) {
                fallbackWorkingDays++;
            }
        }
        if (fallbackWorkingDays === 0) return 0;
        
        const hoursDone = calculateHoursDoneInDateRange(tasks, startDate, now);
        return hoursDone / fallbackWorkingDays;
    }

    // Calculate hours done in the range
    const hoursDone = calculateHoursDoneInDateRange(tasks, startDate, now);

    return hoursDone / effectiveDays;
}

/**
 * Expectation-normalized projection algorithm.
 *
 * Instead of subtracting vacation days from the calendar remaining window
 * (which zeroes out past mid-month for low-workload + vacation cases),
 * this computes how many actual work days the contract still requires:
 *
 *   expectedWorkDays = (hoursDue - vacationHours) / hoursPerDay
 *   daysWorkedEquivalent = hoursDone / effectivePace
 *   remainingWorkDays = max(0, expectedWorkDays - daysWorkedEquivalent)
 *   projected = hoursDone + effectivePace * remainingWorkDays
 *
 * Vacation hours are then added on top by the caller (they count as earned time).
 */
export function calculateProjection(params: {
    hoursDone: number;
    hoursDue: number;
    vacationHours: number;
    hoursPerDay: number;
    preferredDaysPassed: number;
    historyPace: number;
}): number {
    // Use the better of current-month pace and historical 50-day pace
    const effectivePace = params.preferredDaysPassed > 0
        ? Math.max(params.hoursDone / params.preferredDaysPassed, params.historyPace)
        : params.historyPace;

    // How many actual work days the employee is expected to put in
    // (total obligation minus vacation credit)
    const expectedWorkDays = Math.max(0, (params.hoursDue - params.vacationHours) / params.hoursPerDay);

    // Fallback: when no pace data exists, project at contractual rate
    if (effectivePace <= 0) {
        return params.hoursDone + expectedWorkDays * params.hoursPerDay;
    }

    // How many work-day-equivalents the employee has already delivered
    const daysWorkedEquivalent = params.hoursDone / effectivePace;
    // How many expected work days are still outstanding
    const remainingWorkDays = Math.max(0, expectedWorkDays - daysWorkedEquivalent);

    return params.hoursDone + (effectivePace * remainingWorkDays);
}

/**
 * Extended result type for projected hours with preferred days information
 */
export interface ProjectedHoursResult {
    totalTimeElapsedForAllMonth: number;
    hoursDue: number;
    totalTimeExpandedInHours: number;
    actualHourlyBalance: number;
    hourlyBalanceProjection: number;
    workload: number;
    preferredWorkingDays?: { totalDays: number; effectiveDays: number };
}

export function getProjectedHoursForActualMonth(
    year: number,
    month: number,
    tasks: TimedTask[],
    settings: ForecastSettings,
    vacationsTaken: number = 0,
    // Reference instant for "now"; when omitted the ambient local time is used.
    referenceNow?: Date
): ProjectedHoursResult {
    const hoursToBeDoneByDayByContract = settings.hoursToBeDoneByDay ?? 8;
    const workloadInDecimal = settings.userWorkloadPercentage / 100;
    
    // Hours due is based on ALL working days (Mon-Fri) and workload percentage
    // Preferred days affect pace only, not hours due
    const workingDays = getWorkingDays(year, month, 1, undefined, settings.country, settings.region);
    const hoursDue = workingDays * hoursToBeDoneByDayByContract * workloadInDecimal;
    
    // Get preferred working days from settings (for pace calculation)
    const preferredDays = settings.preferredWorkingDays;
    
    // Hours done is calculated from all tasks regardless of preferred days
    // Working outside preferred days is a "bonus"
    const hoursDone = calculateHoursDoneFromTasks(tasks, year, month, settings.timeZone);

    // Linear Projection Logic with Gliding Average
    const now = referenceNow ?? new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    const currentDay = now.getDate();

    let projectedTotal = hoursDone;

    const vacationHours = Math.abs(vacationsTaken);

    // Only project if we are in the current month or a future month
    // For past months, projected is just what was done (handled by initial assignment)
    if (year > currentYear || (year === currentYear && month > currentMonth)) {
        // Future month: default to theoretical target
        projectedTotal = hoursDue;
    } else if (year === currentYear && month === currentMonth) {
        // Current month
        // Calculate preferred working days passed so far (from day 1 to today)
        const preferredDaysSoFar = getPreferredWorkingDays(
            year,
            month,
            1,
            currentDay,
            preferredDays,
            settings.country,
            settings.region
        );
        
        // Calculate total preferred working days for the month (for pace calculation)
        const preferredDaysInMonth = getPreferredWorkingDays(
            year,
            month,
            1,
            undefined,
            preferredDays,
            settings.country,
            settings.region
        );

        // Calculate History Pace using preferred days (last 50 days)
        const historyPace = calculateHistoryPace(
            tasks,
            50,
            preferredDays,
            settings.country,
            settings.region,
            now
        );

        projectedTotal = calculateProjection({
            hoursDone,
            hoursDue,
            vacationHours,
            hoursPerDay: hoursToBeDoneByDayByContract,
            preferredDaysPassed: preferredDaysSoFar.effectiveDays,
            historyPace
        });

    } else {
        // Past month
        projectedTotal = hoursDone;
    }

    // Add vacation hours as hours worked
    projectedTotal += vacationHours;

    const totalTimeExpandedInHours = projectedTotal;

    // Balance is always done - due
    // For the "Delta hours projected with due" we want the projected balance
    const balance = totalTimeExpandedInHours - hoursDue;
    
    // Get preferred working days for the month for result
    const preferredDaysInMonth = getPreferredWorkingDays(
        year,
        month,
        1,
        undefined,
        preferredDays,
        settings.country,
        settings.region
    );

    return {
        totalTimeElapsedForAllMonth: Math.round(hoursDone * 10) / 10,
        hoursDue: Math.round(hoursDue * 10) / 10,
        totalTimeExpandedInHours: Math.round(totalTimeExpandedInHours * 10) / 10,
        actualHourlyBalance: Math.round(balance * 10) / 10,
        hourlyBalanceProjection: Math.round(balance * 10) / 10,
        workload: settings.userWorkloadPercentage,
        preferredWorkingDays: preferredDaysInMonth
    };
}

export interface DataPoint {
    date: string; // Keep date as it's used in data.push
    descId: string;
    workload: number;
    hourlyBalance: number;
    hoursDone: number;
    hoursDue: number; // Keep hours_due as it's used in data.push
    projected: boolean;
    cumulativeBalance: number; // Keep cumulative_balance as it's used in data.push
    vacationsDue?: number; // Added from snippet
    vacationsHourlyBalance?: number; // Added from snippet
    vacationsHourlyTaken?: number; // Added from snippet
    isManual?: boolean; // Added from instruction
    modifiedBy?: string; // Added from instruction
}

// Alias for backward compatibility if needed, though I'll export DataPoint directly
export type HourlyBalanceDataPoint = DataPoint;

/**
 * Resolve the workload to use for a stored month.
 *
 * A past month is normally a snapshot of the workload the user had at that time.
 * However, the previous month may have been auto-persisted at rollover before the
 * workload fallback was fixed: it was stored with `workload: 0` while still
 * containing tracked hours. Such an entry is not manual and would keep an incorrect
 * 0% workload forever, so fall back to the user's configured workload only for that
 * rollover month.
 */
function resolveStoredWorkload(
    stored: MonthlyBalanceData,
    defaultWorkload: number,
    isCurrentMonth: boolean,
    isFuture: boolean,
    isRolloverMonth: boolean
): number {
    if (isCurrentMonth) {
        return defaultWorkload;
    }

    const isAutoGeneratedZeroWorkload =
        isRolloverMonth &&
        !isFuture &&
        stored.isManual !== true &&
        stored.workload === 0 &&
        (stored.hoursDone ?? 0) !== 0 &&
        defaultWorkload > 0;

    return isAutoGeneratedZeroWorkload ? defaultWorkload : stored.workload;
}

/**
 * Identifier of the month immediately before the current one. That is the month
 * whose snapshot is created lazily when the month rolls over.
 */
export function getPreviousMonthDescId(year: number, month: number): string {
    const previous = new Date(year, month - 2, 1);
    return `${previous.getFullYear()}-${String(previous.getMonth() + 1).padStart(2, '0')}`;
}

export function getHistoricalHourlyBalances(
    tasks: TimedTask[],
    settings: ForecastSettings,
    monthsForward: number = 6,
    monthlyBalances: Record<string, MonthlyBalanceData> = {},
    userWorkload?: number,
    // Callers that already computed the current month's projection can pass it
    // in so it is not recomputed here. Must use the same settings/tasks/month.
    currentMonthProjection?: ProjectedHoursResult,
    // Reference instant for "now"; when omitted the ambient local time is used.
    referenceNow?: Date
): DataPoint[] {
    const now = referenceNow ?? new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    const previousMonthDescId = getPreviousMonthDescId(currentYear, currentMonth);
    const defaultWorkload = userWorkload ?? settings.userWorkloadPercentage;

    const effectiveSettings = {
        ...settings,
        userWorkloadPercentage: defaultWorkload
    };

    // 1. Determine the start date for history
    // Find the earliest plausible month in monthlyBalances. Keys are client
    // writable, so this range is derived only from sane entries (see
    // getStoredMonthRange) to keep the loop below bounded.
    const { minYear, minMonth, maxYear: maxFutureYear, maxMonth: maxFutureMonth } = getStoredMonthRange(
        monthlyBalances,
        currentYear,
        currentMonth,
    );

    const data: DataPoint[] = [];
    let cumulativeBalance = 0;

    const endYear = Math.max(currentYear, maxFutureYear);
    const endMonth = (currentYear > maxFutureYear) ? currentMonth : 
                     (maxFutureYear > currentYear) ? maxFutureMonth : Math.max(currentMonth, maxFutureMonth);
    const totalMonths = (endYear - minYear) * 12 + (endMonth - minMonth);

    for (let i = 0; i <= totalMonths; i++) {
        const date = new Date(minYear, minMonth - 1 + i, 1);
        const year = date.getFullYear();
        const month = date.getMonth() + 1;
        const descId = `${year}-${String(month).padStart(2, '0')}`;
        const isCurrentMonth = year === currentYear && month === currentMonth;
        const isFuture = year > currentYear || (year === currentYear && month > currentMonth);
        const isRolloverMonth = descId === previousMonthDescId;

        let workload = 0;
        let hoursDone = 0;
        let currentBalance = 0;

        if (monthlyBalances[descId]) {
            workload = resolveStoredWorkload(monthlyBalances[descId], defaultWorkload, isCurrentMonth, isFuture, isRolloverMonth);

            if (isCurrentMonth) {
                const vacationsTaken = monthlyBalances[descId]?.vacationsHourlyTaken || 0;
                const projected = currentMonthProjection ?? getProjectedHoursForActualMonth(year, month, tasks, effectiveSettings, vacationsTaken, now);
                hoursDone = projected.totalTimeExpandedInHours;
            } else if (isFuture) {
                hoursDone = monthlyBalances[descId].hoursDone || 0;
            } else if (monthlyBalances[descId].hoursDone !== undefined && monthlyBalances[descId].hoursDone !== 0) {
                hoursDone = monthlyBalances[descId].hoursDone;
            } else {
                hoursDone = calculateHoursDoneFromTasks(tasks, year, month, effectiveSettings.timeZone);
            }

            const workingDaysForMonth = getWorkingDays(year, month, 1, undefined, effectiveSettings.country, effectiveSettings.region);
            const hoursDue = workingDaysForMonth * (effectiveSettings.hoursToBeDoneByDay ?? 8) * (workload / 100);
            currentBalance = hoursDone - hoursDue;
        } else {
            // No record in DB
            if (isCurrentMonth) {
                workload = defaultWorkload;
                const projected = currentMonthProjection ?? getProjectedHoursForActualMonth(year, month, tasks, effectiveSettings, 0, now);
                hoursDone = projected.totalTimeExpandedInHours;
            } else if (isFuture) {
                workload = defaultWorkload;
                hoursDone = 0;
            } else if (isRolloverMonth) {
                // The previous month is snapshotted lazily on the first view after
                // rollover. It has no stored record yet, so use the user's configured
                // workload instead of losing it to a 0% fallback.
                workload = defaultWorkload;
                hoursDone = calculateHoursDoneFromTasks(tasks, year, month, effectiveSettings.timeZone);
            } else {
                workload = 0;
                hoursDone = calculateHoursDoneFromTasks(tasks, year, month, effectiveSettings.timeZone);
            }

            const workingDaysForMonth = getWorkingDays(year, month, 1, undefined, effectiveSettings.country, effectiveSettings.region);
            const hoursDue = workingDaysForMonth * (effectiveSettings.hoursToBeDoneByDay ?? 8) * (workload / 100);
            currentBalance = hoursDone - hoursDue;
        }

        cumulativeBalance += currentBalance;

        const displayWorkingDays = getWorkingDays(year, month, 1, undefined, effectiveSettings.country, effectiveSettings.region);
        const displayHoursDue = displayWorkingDays * (effectiveSettings.hoursToBeDoneByDay ?? 8) * (workload / 100);

        data.push({
            date: `${date.toLocaleDateString("default", { month: "short" })} ${year % 100}`,
            descId: descId,
            workload: workload,
            hourlyBalance: Number(currentBalance.toFixed(1)),
            hoursDone: Number(hoursDone.toFixed(1)),
            hoursDue: Number(displayHoursDue.toFixed(1)),
            projected: false,
            cumulativeBalance: Number(cumulativeBalance.toFixed(1)),
            isManual: monthlyBalances[descId]?.isManual,
            modifiedBy: monthlyBalances[descId]?.modifiedBy
        });
    }

    // 2. Calculate Projection from after the last stored month
    const lastBalance = cumulativeBalance;
    let projectedBalance = lastBalance;
    const lastWorkload = data.length > 0 ? data[data.length - 1].workload : defaultWorkload;

    const projStartYear = endYear;
    const projStartMonth = endMonth;
    for (let i = 1; i <= monthsForward; i++) {
        const date = new Date(projStartYear, projStartMonth - 1 + i, 1);
        const year = date.getFullYear();
        const month = date.getMonth() + 1;
        const descId = `${year}-${String(month).padStart(2, '0')}`;

        const projectedWorkingDays = getWorkingDays(year, month, 1, undefined, effectiveSettings.country, effectiveSettings.region);
        const hoursDue = projectedWorkingDays * (effectiveSettings.hoursToBeDoneByDay ?? 8) * (lastWorkload / 100);

        projectedBalance += 0; // Assume neutral balance for projection

        data.push({
            date: `${date.toLocaleDateString("default", { month: "short" })} ${year % 100}`,
            descId: descId,
            workload: lastWorkload,
            hourlyBalance: 0,
            hoursDone: Number(hoursDue.toFixed(1)),
            hoursDue: Number(hoursDue.toFixed(1)),
            projected: true,
            cumulativeBalance: Number(projectedBalance.toFixed(1))
        });
    }

    return data;
}

export function getMonthProjectionVacations(
    year: number,
    month: number,
    workloadInDecimal: number,
    hoursToBeDoneByDay: number = 8,
    country: string = 'CH',
    region: string = 'BE'
): number {
    const hoursToBeDoneByDayByContract = hoursToBeDoneByDay;
    const vacationsWeekNbrByContract = 5;
    const vacationsRate =
        Math.round(
            (vacationsWeekNbrByContract / (52 - vacationsWeekNbrByContract)) * 10000
        ) / 10000;
    const monthProjectedVacations =
        getWorkingDays(year, month, 1, undefined, country, region) *
        hoursToBeDoneByDayByContract *
        workloadInDecimal *
        vacationsRate;

    return Math.round(monthProjectedVacations * 10) / 10;
}

export type VacationsDataPoint = {
    date: string;
    descId: string;
    workload: number;
    vacationsHourlyBalance: number;
    vacationsHourlyTaken: number;
    vacationsDue: number;
    projected: boolean;
    cumulativeBalance: number;
};

export function getVacationsBalances(
    settings: ForecastSettings,
    monthsBack: number = 18, // Ignored now, dynamic based on data
    monthsForward: number = 6,
    monthlyBalances: Record<string, MonthlyBalanceData> = {},
    userWorkload?: number
): VacationsDataPoint[] {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    const previousMonthDescId = getPreviousMonthDescId(currentYear, currentMonth);
    const defaultWorkload = userWorkload ?? settings.userWorkloadPercentage;

    const effectiveSettings = {
        ...settings,
        userWorkloadPercentage: defaultWorkload
    };

    // 1. Determine the start date for history
    // Only plausible keys influence the range so a client-written key such as
    // "999999-12" cannot turn this into an unbounded loop.
    const { minYear, minMonth, maxYear: maxFutureYear, maxMonth: maxFutureMonth } = getStoredMonthRange(
        monthlyBalances,
        currentYear,
        currentMonth,
    );

    const data: VacationsDataPoint[] = [];
    let cumulativeBalance = 0;

    const endYear = Math.max(currentYear, maxFutureYear);
    const endMonth = (currentYear > maxFutureYear) ? currentMonth : 
                     (maxFutureYear > currentYear) ? maxFutureMonth : Math.max(currentMonth, maxFutureMonth);
    const totalMonths = (endYear - minYear) * 12 + (endMonth - minMonth);

    for (let i = 0; i <= totalMonths; i++) {
        const date = new Date(minYear, minMonth - 1 + i, 1);
        const year = date.getFullYear();
        const month = date.getMonth() + 1;
        const descId = `${year}-${String(month).padStart(2, '0')}`;
        const isCurrentMonth = year === currentYear && month === currentMonth;
        const isFuture = year > currentYear || (year === currentYear && month > currentMonth);
        const isRolloverMonth = descId === previousMonthDescId;

        let workload = 0;
        let vacationsTaken = 0;

        if (monthlyBalances[descId]) {
            workload = resolveStoredWorkload(monthlyBalances[descId], defaultWorkload, isCurrentMonth, isFuture, isRolloverMonth);
            vacationsTaken = monthlyBalances[descId].vacationsHourlyTaken || 0;
        } else {
            workload = (isCurrentMonth || isFuture || isRolloverMonth) ? defaultWorkload : 0;
        }

        const vacationsDue = getMonthProjectionVacations(year, month, workload / 100, effectiveSettings.hoursToBeDoneByDay ?? 8, effectiveSettings.country, effectiveSettings.region);

        let currentBalance = 0;
        if (monthlyBalances[descId] && monthlyBalances[descId].vacationsHourlyBalance !== undefined && monthlyBalances[descId].vacationsHourlyBalance !== null) {
            // Use stored balance only if it was manually set (non-zero or explicitly stored)
            // A stored value of 0 for a future month that was auto-created breaks the cumulative chain
            const storedBalance = monthlyBalances[descId].vacationsHourlyBalance!;
            if (storedBalance !== 0 || !isFuture) {
                currentBalance = storedBalance;
                cumulativeBalance = currentBalance;
            } else {
                // Future month with 0 balance was auto-created, use cumulative calculation
                cumulativeBalance += vacationsDue + vacationsTaken;
                currentBalance = cumulativeBalance;
            }
        } else {
            cumulativeBalance += vacationsDue + vacationsTaken;
            currentBalance = cumulativeBalance;
        }

        data.push({
            date: `${date.toLocaleDateString("default", { month: "short" })} ${year % 100}`,
            descId: descId,
            workload: workload,
            vacationsHourlyBalance: Number(currentBalance.toFixed(1)),
            vacationsHourlyTaken: vacationsTaken,
            vacationsDue: vacationsDue,
            projected: false,
            cumulativeBalance: Number(currentBalance.toFixed(1))
        });
    }

    // 2. Calculate Projection from after the last stored month
    const lastBalance = cumulativeBalance;
    let projectedBalance = lastBalance;
    const lastWorkload = data.length > 0 ? data[data.length - 1].workload : effectiveSettings.userWorkloadPercentage;

    // Start projection from the month after the last stored data point (or after current month)
    const projStartYear = endYear;
    const projStartMonth = endMonth;
    for (let i = 1; i <= monthsForward; i++) {
        const date = new Date(projStartYear, projStartMonth - 1 + i, 1);
        const year = date.getFullYear();
        const month = date.getMonth() + 1;
        const descId = `${year}-${String(month).padStart(2, '0')}`;

        const vacationsDue = getMonthProjectionVacations(year, month, lastWorkload / 100, effectiveSettings.hoursToBeDoneByDay ?? 8, effectiveSettings.country, effectiveSettings.region);
        projectedBalance += vacationsDue;

        data.push({
            date: `${date.toLocaleDateString("default", { month: "short" })} ${year % 100}`,
            descId: descId,
            workload: lastWorkload,
            vacationsHourlyBalance: Number(projectedBalance.toFixed(1)),
            vacationsHourlyTaken: 0,
            vacationsDue: vacationsDue,
            projected: true,
            cumulativeBalance: Number(projectedBalance.toFixed(1))
        });
    }

    return data;
}

export default {
    getProjectedHoursForActualMonth,
    getHistoricalHourlyBalances,
    getMonthProjectionVacations,
    getVacationsBalances
};
