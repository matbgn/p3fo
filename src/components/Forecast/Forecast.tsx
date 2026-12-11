import React, { useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useUsersContext } from "@/context/UsersContext";
import { useUserSettings } from "@/hooks/useUserSettings";
import { useIndividualMetrics } from "@/hooks/useIndividualMetrics";
import { IndividualMetricsBoundary } from "@/components/IndividualMetricsBoundary";
import TimetableRecordsCell from "./TimetableRecordsCell";

interface ForecastProps {
    userId: string;
    /**
     * Whether the metrics view is the active top-level view. The view is kept
     * alive when hidden, so the once-a-minute timer must not keep polling the
     * server projection while the user is elsewhere in the app.
     */
    active?: boolean;
}

const Forecast: React.FC<ForecastProps> = ({ userId, active = true }) => {
    const { t } = useTranslation();
    const { users } = useUsersContext();
    const { userSettings } = useUserSettings();

    const [selectedDate, setSelectedDate] = useState(new Date());
    const [refreshToken, setRefreshToken] = useState(0);
    const year = selectedDate.getFullYear();
    const month = selectedDate.getMonth() + 1; // 1-indexed for display

    // Running timers advance the projection without a task mutation, so keep the
    // previously minute-granular refresh — but only while this view is active
    // and the tab is visible, so a hidden keep-alive view stops polling.
    const wasActive = useRef(active);
    useEffect(() => {
        if (!active) {
            wasActive.current = false;
            return;
        }
        // Returning to the view after being hidden: refresh now rather than
        // waiting up to a minute for the next tick. Skip on first mount so the
        // initial load is not fired twice.
        if (!wasActive.current) {
            setRefreshToken((token) => token + 1);
        }
        wasActive.current = true;
        const timer = setInterval(() => {
            if (typeof document !== "undefined" && document.hidden) return;
            setRefreshToken((token) => token + 1);
        }, 60000);
        return () => clearInterval(timer);
    }, [active]);

    const metrics = useIndividualMetrics({
        userId,
        year,
        month,
        monthsForward: 0,
        refreshToken,
        enabled: active,
    });

    const selectedUser = users.find((u) => u.userId === userId);

    const handleYearChange = (value: string) => {
        const newDate = new Date(selectedDate);
        newDate.setFullYear(parseInt(value));
        setSelectedDate(newDate);
    };

    const handleMonthChange = (value: string) => {
        const newDate = new Date(selectedDate);
        newDate.setMonth(parseInt(value) - 1);
        setSelectedDate(newDate);
    };

    const years = Array.from({ length: 5 }, (_, i) => new Date().getFullYear() - 2 + i);
    const months = Array.from({ length: 12 }, (_, i) => i + 1);

    return (
        <IndividualMetricsBoundary state={metrics}>
            {(data) => {
                const displayUserName = userId === "unassigned"
                    ? t("common.unassigned")
                    : (data.userName ?? selectedUser?.username ?? userSettings.username ?? t("metrics.forecast.selectUser"));

                return (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mt-6">
                        <Card className="h-28">
                            <CardHeader className="pb-2 flex flex-row items-center justify-between space-y-0">
                                <CardTitle className="text-sm font-medium">{t("metrics.forecast.user")}</CardTitle>
                            </CardHeader>
                            <CardContent>
                                <div className="text-2xl font-bold truncate" title={displayUserName}>
                                    {displayUserName}
                                </div>
                            </CardContent>
                        </Card>

                        <Card className="h-28">
                            <CardHeader className="pb-2">
                                <CardTitle className="text-sm font-medium">{t("metrics.forecast.year")}</CardTitle>
                            </CardHeader>
                            <CardContent>
                                <Select value={year.toString()} onValueChange={handleYearChange}>
                                    <SelectTrigger>
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {years.map(y => (
                                            <SelectItem key={y} value={y.toString()}>{y}</SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </CardContent>
                        </Card>

                        <Card className="h-28">
                            <CardHeader className="pb-2">
                                <CardTitle className="text-sm font-medium">{t("metrics.forecast.month")}</CardTitle>
                            </CardHeader>
                            <CardContent>
                                <Select value={month.toString()} onValueChange={handleMonthChange}>
                                    <SelectTrigger>
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {months.map(m => (
                                            <SelectItem key={m} value={m.toString()}>
                                                {new Date(0, m - 1).toLocaleString('default', { month: 'long' })}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </CardContent>
                        </Card>

                        <Card className="h-28">
                            <CardHeader className="pb-2">
                                <CardTitle className="text-sm font-medium">{t("metrics.forecast.workingDays")}</CardTitle>
                            </CardHeader>
                            <CardContent>
                                <div className="text-2xl font-bold">{data.workingDays}</div>
                            </CardContent>
                        </Card>

                        <TimetableRecordsCell
                            projected={data.projected}
                            totalProjectedBalance={data.totalProjectedBalance}
                            ratio={data.workloadRatio}
                            previousBalance={data.previousBalance}
                        />
                    </div>
                );
            }}
        </IndividualMetricsBoundary>
    );
};

export default Forecast;
