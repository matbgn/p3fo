import React, { useState, useEffect, useRef } from "react";
import { useTranslation } from 'react-i18next';
import { useTasks, Category, TriageStatus } from "@/hooks/useTasks";
import { useAllTasks } from "@/hooks/useAllTasks";
import { useWorkspaceTaxonomy } from "@/hooks/useWorkspaceTaxonomy";
import { Button } from "@/components/ui/button";
import { Download, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { AddTimeEntryDialog } from "./AddTimeEntryDialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";
import { Temporal } from '@js-temporal/polyfill';
import { useNavigate } from "react-router-dom";
import { TaskTag } from "./TaskTag";
import { ChronologicalView } from "./ChronologicalView";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { EditableTimeEntry } from "./EditableTimeEntry";
import { formatDuration } from "@/lib/format-utils";
import { formatTimeWithTemporal } from "@/lib/format-utils";
import { useSettingsContext } from "@/context/SettingsContext";
import { useUserSettings } from "@/hooks/useUserSettings";
import { UserFilterSelector } from "@/components/UserFilterSelector";
import { detectTimeOverlaps, getEntryKey } from "@/utils/timeOverlap";
import { buildCategoricalRows } from "@/utils/timetableGrouping";
import { LoadingSpinner } from "@/components/ui/loading-spinner";

import { loadFiltersFromSessionStorage, saveFiltersToSessionStorage } from "@/lib/filter-storage";
import { getDefaultFilters } from "@/lib/filter-merge";
import { Filters } from "@/components/FilterControls";
import { DateRangePicker } from "@/components/DateRangePicker";
import { DateRange } from "react-day-picker";
import { MultiSelect } from "@/components/ui/multi-select";
import { FocusModeProvider } from "@/components/FocusModeProvider";
import { FocusModeOverlay } from "@/components/FocusModeOverlay";
import { FocusModeBar } from "@/components/planView/FocusModeBar";
import { useFocusMode } from "@/hooks/useFocusMode";
import { useUsersContext } from "@/context/UsersContext";
import { buildTimetablePdfPayload } from "@/features/timetable/export/build-payload";
import type { TimetablePdfFilter, TimetablePdfLabels } from "@/features/timetable/export/types";

type TimetableView = "categorical" | "chronological";
type TimeChunk = "all" | "am" | "pm";

const TimetableInner: React.FC<{
  onJumpToTask?: (taskId: string) => void;
}> = ({ onJumpToTask }) => {
  const { t } = useTranslation();
  const { options: categoryOptions } = useWorkspaceTaxonomy();
  const navigate = useNavigate();
  const { tasks: allTasks, loading: tasksLoading } = useAllTasks();
  const { updateTimeEntry, deleteTimeEntry, updateCategory, updateUser, toggleTimer, addTimeEntry } = useTasks();
  // We use allTasks for the list, but we need to ensure we don't conflict with useTasks
  const tasks = allTasks;
  const { settings } = useSettingsContext();
  const { userSettings, userId: currentUserId } = useUserSettings();
  const { users } = useUsersContext();
  const { isFocusMode } = useFocusMode();
  const weekStartsOn = settings.weekStartDay as 0 | 1;
  const weeksComputation = settings.weeksComputation || 4;
  const [view, setView] = useState<TimetableView>("chronological");
  const [timeChunk, setTimeChunk] = useState<TimeChunk>("all");
  const [isExportingPdf, setIsExportingPdf] = useState(false);

  const PREDEFINED_RANGES = React.useMemo(() => [
    { label: t('timetable.today'), value: "today" },
    { label: t('timetable.yesterday'), value: "yesterday" },
    { label: t('timetable.thisWeek'), value: "thisWeek" },
    { label: t('timetable.lastWeek'), value: "lastWeek" },
    { label: t('timetable.thisMonth'), value: "thisMonth" },
    { label: t('timetable.lastMonth'), value: "lastMonth" },
    { label: t('timetable.yearToDate'), value: "ytd" },
    { label: t('timetable.sinceXWeeks', { n: weeksComputation }), value: "sinceXWeeks" },
  ], [weeksComputation, t]);

  // Create a map of task IDs to task objects for easy lookup
  const taskMap = React.useMemo(() => {
    return tasks.reduce((acc, task) => {
      acc[task.id] = task;
      return acc;
    }, {} as Record<string, typeof tasks[0]>);
  }, [tasks]);

  // Top-level tasks (projects) available for filtering
  const projectOptions = React.useMemo(() => {
    return tasks
      .filter((task) => !task.parentId)
      .map((task) => ({ value: task.id, label: task.title }));
  }, [tasks]);

  const pdfUserNames = React.useMemo(() => {
    const names: Record<string, string> = {};
    for (const user of users) {
      names[user.userId] = user.username;
    }
    if (currentUserId) {
      names[currentUserId] = userSettings.username;
    }
    return names;
  }, [users, currentUserId, userSettings.username]);

  const [selectedCategories, setSelectedCategories] = useState<Category[]>([]);
  const [dateRange, setDateRange] = useState<{ start?: Date; end?: Date }>({}); // Date range is not part of Filters type, managed separately
  const [predefinedRange, setPredefinedRange] = useState<string | null>("today"); // Predefined range is not part of Filters type, managed separately
  const [showUrgent, setShowUrgent] = useState(false);
  const [showImpact, setShowImpact] = useState(false);
  const [showMajorIncident, setShowMajorIncident] = useState(false);
  const [showSprintTarget, setShowSprintTarget] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [selectedStatuses, setSelectedStatuses] = useState<TriageStatus[]>([]);
  const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>([]);
  const [initializing, setInitializing] = useState(true);

  // Load filters from storage on mount
  useEffect(() => {
    const load = async () => {
      const filters = await loadFiltersFromSessionStorage();
      if (filters) {
        if (filters.selectedUserId) setSelectedUserId(filters.selectedUserId);
        if (filters.showUrgent) setShowUrgent(filters.showUrgent);
        if (filters.showImpact) setShowImpact(filters.showImpact);
        if (filters.showMajorIncident) setShowMajorIncident(filters.showMajorIncident);
        if (filters.showSprintTarget) setShowSprintTarget(filters.showSprintTarget);
        if (filters.category) setSelectedCategories(filters.category);
        if (filters.status) setSelectedStatuses(filters.status);
        if (filters.projectIds) setSelectedProjectIds(filters.projectIds);
      }
      setInitializing(false);
    };
    load();
  }, []);

  // Persist filters when they change
  useEffect(() => {
    const save = async () => {
      const currentFilters = await getDefaultFilters();

      await saveFiltersToSessionStorage({
        ...currentFilters,
        selectedUserId: selectedUserId,
        showUrgent,
        showImpact,
        showMajorIncident,
        showSprintTarget,
        category: selectedCategories,
        status: selectedStatuses,
        projectIds: selectedProjectIds
      });
    };
    save();
  }, [selectedUserId, showUrgent, showImpact, showMajorIncident, showSprintTarget, selectedCategories, selectedStatuses, selectedProjectIds]);

  // Helper to calculate date range for a given preset
  const calculateDateRange = React.useCallback((rangeValue: string) => {
    const timezoneNow = Temporal.Now.zonedDateTimeISO(settings.timezone || 'Europe/Zurich');
    const todayPlainDate = Temporal.PlainDate.from({
      year: timezoneNow.year,
      month: timezoneNow.month,
      day: timezoneNow.day
    });
    const todayZoned = todayPlainDate.toZonedDateTime(settings.timezone || 'Europe/Zurich');

    switch (rangeValue) {
      case "today": {
        const endOfDay = todayZoned.add({ days: 1 }).subtract({ nanoseconds: 1 });
        return {
          start: new Date(todayZoned.epochMilliseconds),
          end: new Date(endOfDay.epochMilliseconds)
        };
      }
      case "yesterday": {
        const yesterdayZoned = todayPlainDate.subtract({ days: 1 }).toZonedDateTime(settings.timezone || 'Europe/Zurich');
        const endOfYesterday = yesterdayZoned.add({ days: 1 }).subtract({ nanoseconds: 1 });
        return {
          start: new Date(yesterdayZoned.epochMilliseconds),
          end: new Date(endOfYesterday.epochMilliseconds)
        };
      }
      case "thisWeek": {
        const daysToSubtract = todayZoned.dayOfWeek === (weekStartsOn === 0 ? 7 : 1) ? 0 : (todayZoned.dayOfWeek - (weekStartsOn === 0 ? 0 : 1) + 7) % 7;

        let daysToSub = 0;
        if (weekStartsOn === 1) { // Monday
          daysToSub = todayZoned.dayOfWeek === 7 ? 6 : todayZoned.dayOfWeek - 1;
        } else { // Sunday
          daysToSub = todayZoned.dayOfWeek === 7 ? 0 : todayZoned.dayOfWeek;
        }

        const startOfWeek = todayZoned.subtract({ days: daysToSub }).with({
          hour: 0, minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0
        });
        const endOfWeek = startOfWeek.add({ days: 6 }).with({
          hour: 23, minute: 59, second: 59, millisecond: 999
        });
        return {
          start: new Date(startOfWeek.epochMilliseconds),
          end: new Date(endOfWeek.epochMilliseconds)
        };
      }
      case "lastWeek": {
        let daysToSub = 0;
        if (weekStartsOn === 1) { // Monday
          daysToSub = todayZoned.dayOfWeek === 7 ? 6 : todayZoned.dayOfWeek - 1;
        } else { // Sunday
          daysToSub = todayZoned.dayOfWeek === 7 ? 0 : todayZoned.dayOfWeek;
        }
        // Go to start of this week, then subtract 7 days
        const startOfLastWeek = todayZoned.subtract({ days: daysToSub + 7 }).with({
          hour: 0, minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0
        });
        const endOfLastWeek = startOfLastWeek.add({ days: 6 }).with({
          hour: 23, minute: 59, second: 59, millisecond: 999
        });
        return {
          start: new Date(startOfLastWeek.epochMilliseconds),
          end: new Date(endOfLastWeek.epochMilliseconds)
        };
      }
      case "thisMonth": {
        const startOfMonth = todayZoned.with({
          day: 1, hour: 0, minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0
        });
        const endOfMonth = startOfMonth.add({ months: 1 }).subtract({ days: 1 }).with({
          hour: 23, minute: 59, second: 59, millisecond: 999
        });
        return {
          start: new Date(startOfMonth.epochMilliseconds),
          end: new Date(endOfMonth.epochMilliseconds)
        };
      }
      case "lastMonth": {
        const startOfThisMonth = todayZoned.with({ day: 1, hour: 0, minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 });
        const startOfLastMonth = startOfThisMonth.subtract({ months: 1 });
        const endOfLastMonth = startOfThisMonth.subtract({ days: 1 }).with({ hour: 23, minute: 59, second: 59, millisecond: 999 });
        return {
          start: new Date(startOfLastMonth.epochMilliseconds),
          end: new Date(endOfLastMonth.epochMilliseconds)
        };
      }
      case "ytd": {
        const startOfYear = todayZoned.with({
          month: 1, day: 1, hour: 0, minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0
        });
        const endOfToday = todayZoned.add({ days: 1 }).subtract({ nanoseconds: 1 });
        return {
          start: new Date(startOfYear.epochMilliseconds),
          end: new Date(endOfToday.epochMilliseconds)
        };
      }
      case "sinceXWeeks": {
        const start = todayZoned.subtract({ weeks: weeksComputation }).with({
          hour: 0, minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0
        });
        const endOfToday = todayZoned.add({ days: 1 }).subtract({ nanoseconds: 1 });
        return {
          start: new Date(start.epochMilliseconds),
          end: new Date(endOfToday.epochMilliseconds)
        };
      }
      default:
        return { start: undefined, end: undefined };
    }
  }, [weekStartsOn, weeksComputation, settings.timezone]);

  // Initialize date range for "today" default
  useEffect(() => {
    // Only set if dateRange is empty (initial load) and predefinedRange is today
    if (!dateRange.start && !dateRange.end && predefinedRange === "today") {
      const range = calculateDateRange("today");
      setDateRange(range);
    }
  }, [dateRange.start, dateRange.end, predefinedRange, calculateDateRange]); // Run when dateRange or predefinedRange changes

  const handleUserChange = async (newUserId: string | null) => {
    setSelectedUserId(newUserId);
    // Persistence handled by useEffect
  };

  // Handle date range change from DateRangePicker
  const handleDateRangeChange = (range: DateRange | undefined) => {
    setDateRange({
      start: range?.from,
      end: range?.to
    });
    // Clear predefined range to rely on date comparison for isSingleDayRange
    setPredefinedRange(null);
  };

  const handlePredefinedRangeClick = (value: string) => {
    setPredefinedRange(value);
    const range = calculateDateRange(value);
    setDateRange(range);
  };

  // Helper to determine if the current range is a single day
  const isSingleDayRange = React.useCallback(() => {
    // If a predefined range is selected, check if it's 'today' or 'yesterday'
    if (predefinedRange === 'today' || predefinedRange === 'yesterday') {
      return true;
    }
    // If a custom range is selected, check if start and end dates are the same day
    if (dateRange.start && dateRange.end) {
      const start = new Date(dateRange.start);
      const end = new Date(dateRange.end);
      // Normalize dates to midnight for comparison
      start.setHours(0, 0, 0, 0);
      end.setHours(0, 0, 0, 0);
      return start.getTime() === end.getTime();
    }
    return false;
  }, [dateRange, predefinedRange]);

  // Effect to reset timeChunk if the date range is no longer a single day
  React.useEffect(() => {
    if (!isSingleDayRange() && timeChunk !== "all") {
      setTimeChunk("all");
    }
  }, [isSingleDayRange, timeChunk]);

  // Manual time entry creation: pick a task, then create a 1-second entry
  const [isAddEntryOpen, setIsAddEntryOpen] = useState(false);
  const [manualEntryStart, setManualEntryStart] = useState(() => Date.now());

  const computeManualEntryStart = React.useCallback(() => {
    const timezone = settings.timezone || 'Europe/Zurich';
    const now = Date.now();
    if (!dateRange.start) return now;

    const rangeStart = dateRange.start.getTime();
    const rangeEnd = dateRange.end ? dateRange.end.getTime() : Number.POSITIVE_INFINITY;
    const isSingleDay = isSingleDayRange();
    const [splitHour] = settings.splitTime.split(':').map(Number);
    const nowZdt = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timezone);
    const nowInChunk =
      !isSingleDay ||
      timeChunk === 'all' ||
      (timeChunk === 'am' ? nowZdt.hour < splitHour : nowZdt.hour >= splitHour);

    if (now >= rangeStart && now <= rangeEnd && nowInChunk) return now;

    // The visible range is in the past (or future): create the entry on its
    // first day so it shows up in the current view and can be edited there.
    const startDate = Temporal.Instant.fromEpochMilliseconds(rangeStart)
      .toZonedDateTimeISO(timezone)
      .toPlainDate();
    const hour = isSingleDay && timeChunk === 'am' ? 9 : isSingleDay && timeChunk === 'pm' ? 14 : 12;
    return startDate.toPlainDateTime({ hour, minute: 0, second: 0 }).toZonedDateTime(timezone).epochMilliseconds;
  }, [dateRange, isSingleDayRange, settings.splitTime, settings.timezone, timeChunk]);

  const handleCreateManualEntry = (taskId: string) => {
    addTimeEntry(taskId, { startTime: manualEntryStart, endTime: manualEntryStart + 1000 });
  };

  // Filter tasks by category, urgency, impact, and major incident
  const filteredTasks = tasks.filter((task) => {
    // Category filter: if categories are selected, show tasks that either have no category
    // OR have a category that is included in the selected categories.
    if (selectedCategories.length > 0) {
      if (task.category) {
        if (!selectedCategories.includes(task.category)) return false;
      } else {
        // If task has no category, it should be shown if "Uncategorized" is selected
        // or if there are other categories selected (implying "show all" when no specific category is assigned)
        if (!selectedCategories.includes("Uncategorized" as Category) && selectedCategories.length > 0) {
          return false;
        }
      }
    }

    // Status filter
    if (selectedStatuses.length > 0) {
      if (!selectedStatuses.includes(task.triageStatus)) {
        return false;
      }
    }

    // Urgent filter
    if (showUrgent) {
      let currentTaskForUrgent = task;
      let foundUrgentAncestor = false;
      while (currentTaskForUrgent) {
        if (currentTaskForUrgent.urgent) {
          foundUrgentAncestor = true;
          break;
        }
        if (currentTaskForUrgent.parentId) {
          currentTaskForUrgent = taskMap[currentTaskForUrgent.parentId];
        } else {
          break;
        }
      }
      if (!foundUrgentAncestor) {
        return false;
      }
    }

    // Impact filter
    if (showImpact) {
      let currentTaskForImpact = task;
      let foundImpactAncestor = false;
      while (currentTaskForImpact) {
        if (currentTaskForImpact.impact) {
          foundImpactAncestor = true;
          break;
        }
        if (currentTaskForImpact.parentId) {
          currentTaskForImpact = taskMap[currentTaskForImpact.parentId];
        } else {
          break;
        }
      }
      if (!foundImpactAncestor) {
        return false;
      }
    }

    // Incident on Delivery filter
    if (showMajorIncident) {
      let currentTaskForMajorIncident = task;
      let foundMajorIncidentAncestor = false;
      while (currentTaskForMajorIncident) {
        if (currentTaskForMajorIncident.majorIncident) {
          foundMajorIncidentAncestor = true;
          break;
        }
        if (currentTaskForMajorIncident.parentId) {
          currentTaskForMajorIncident = taskMap[currentTaskForMajorIncident.parentId];
        } else {
          break;
        }
      }
      if (!foundMajorIncidentAncestor) {
        return false;
      }
    }

    // Sprint Target filter
    if (showSprintTarget) {
      let currentTaskForSprintTarget = task;
      let foundSprintTargetAncestor = false;
      while (currentTaskForSprintTarget) {
        if (currentTaskForSprintTarget.sprintTarget) {
          foundSprintTargetAncestor = true;
          break;
        }
        if (currentTaskForSprintTarget.parentId) {
          currentTaskForSprintTarget = taskMap[currentTaskForSprintTarget.parentId];
        } else {
          break;
        }
      }
      if (!foundSprintTargetAncestor) {
        return false;
      }
    }

    // User filter
    if (selectedUserId) {
      if (selectedUserId === 'UNASSIGNED') {
        if (task.userId && task.userId !== 'unassigned') return false;
      } else {
        if (task.userId !== selectedUserId) return false;
      }
    }

    // Project filter: keep tasks whose top-level ancestor is one of the selected projects
    if (selectedProjectIds.length > 0) {
      let currentTaskForProject: typeof task | undefined = task;
      let topLevelId = task.id;
      while (currentTaskForProject && currentTaskForProject.parentId) {
        topLevelId = currentTaskForProject.parentId;
        currentTaskForProject = taskMap[currentTaskForProject.parentId];
      }
      if (!selectedProjectIds.includes(topLevelId)) return false;
    }

    return true;
  });

  // Get all timer entries with task information
  const timerEntries = filteredTasks
    .filter((task) => task.timer && task.timer.length > 0)
    .flatMap((task) =>
      task.timer?.map((timerEntry, index) => ({
        ...timerEntry,
        taskId: task.id,
        taskTitle: task.title,
        taskCategory: task.category,
        taskParentId: task.parentId,
        index,
      })) || []
    )
    .filter((entry) => {
      // Date range filter
      const range = dateRange;
      if (range.start || range.end) {
        const entryStartTimezone = Temporal.Instant.fromEpochMilliseconds(entry.startTime).toZonedDateTimeISO(settings.timezone || 'Europe/Zurich');
        const rangeStartTimezone = range.start ? Temporal.Instant.fromEpochMilliseconds(range.start.getTime()).toZonedDateTimeISO(settings.timezone || 'Europe/Zurich') : null;
        const rangeEndTimezone = range.end ? Temporal.Instant.fromEpochMilliseconds(range.end.getTime()).toZonedDateTimeISO(settings.timezone || 'Europe/Zurich') : null;

        // Only check if the START time of the task falls within the range
        if (rangeStartTimezone && entryStartTimezone.epochNanoseconds < rangeStartTimezone.epochNanoseconds) return false;
        if (rangeEndTimezone && entryStartTimezone.epochNanoseconds > rangeEndTimezone.epochNanoseconds) return false;
      }

      // Time chunk filter
      if (isSingleDayRange() && timeChunk !== "all") {
        const [splitHour, splitMinute] = settings.splitTime.split(':').map(Number);
        const entryStart = Temporal.Instant.fromEpochMilliseconds(entry.startTime).toZonedDateTimeISO(settings.timezone || 'Europe/Zurich');

        if (timeChunk === "am") {
          if (entryStart.hour >= splitHour) return false;
        } else if (timeChunk === "pm") {
          if (entryStart.hour < splitHour) return false;
        }
      }

      return true;
    });

  // Tasks that can receive a manual entry. Search all non-archived tasks
  // rather than the filtered timetable list so filters never hide a task from
  // the picker. Most recently edited tasks come first, since they are the most
  // likely to be edited again.
  const addableTasks = React.useMemo(
    () => tasks
      .filter((task) => task.triageStatus !== 'Archived')
      .sort((a, b) => {
        const updatedDiff = (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
        if (updatedDiff !== 0) return updatedDiff;
        return a.title.localeCompare(b.title);
      }),
    [tasks]
  );

  // Calculate total time spent
  const totalTime = timerEntries.reduce((acc, entry) => acc + (entry.endTime > 0 ? entry.endTime - entry.startTime : Date.now() - entry.startTime), 0);

  // Group entries by category for summary
  const entriesByCategory = timerEntries.reduce((acc, entry) => {
    const category = entry.taskCategory || "Uncategorized";
    if (!acc[category]) {
      acc[category] = [];
    }
    acc[category].push(entry);
    return acc;
  }, {} as Record<string, typeof timerEntries>);

  const categoryTotals = Object.entries(entriesByCategory).map(([category, entries]) => ({
    category,
    totalTime: entries.reduce((acc, entry) => acc + (entry.endTime > 0 ? entry.endTime - entry.startTime : Date.now() - entry.startTime), 0),
  }));

  // Group entries by top-level parent task for detailed view
  const entriesByTopParentTask = timerEntries.reduce((acc, entry) => {
    // Find the top-level parent task
    let topLevelParentId = entry.taskId;
    let currentTask = taskMap[entry.taskId];

    // Traverse up the hierarchy to find the top-level parent
    while (currentTask && currentTask.parentId) {
      topLevelParentId = currentTask.parentId;
      currentTask = taskMap[currentTask.parentId];
    }

    if (!acc[topLevelParentId]) {
      acc[topLevelParentId] = [];
    }
    acc[topLevelParentId].push(entry);
    return acc;
  }, {} as Record<string, typeof timerEntries>);

  // Detect time overlaps for same user
  const overlapInfo = React.useMemo(() => {
    const result = detectTimeOverlaps(timerEntries.map(entry => ({
      taskId: entry.taskId,
      index: entry.index,
      startTime: entry.startTime,
      endTime: entry.endTime,
      userId: taskMap[entry.taskId]?.userId,
      taskTitle: entry.taskTitle,
    })));
    return result;
  }, [timerEntries, taskMap]);

  // Build overlap info map for quick lookup
  const entryOverlapMap = React.useMemo(() => {
    const map = new Map<string, { hasOverlap: boolean; overlappingEntries: Array<{ taskId: string; taskTitle: string }>; overlapGroupId?: string }>();
    
    for (const group of overlapInfo.overlappingGroups) {
      const groupId = group.entries.map(e => `${e.taskId}-${e.index}`).sort().join('--');
      for (const entry of group.entries) {
        const key = getEntryKey(entry.taskId, entry.index);
        const otherEntries = group.entries
          .filter(e => e.taskId !== entry.taskId || e.index !== entry.index)
          .map(e => ({ taskId: e.taskId, taskTitle: e.taskTitle }));
        map.set(key, {
          hasOverlap: true,
          overlappingEntries: otherEntries,
          overlapGroupId: groupId,
        });
      }
    }
    return map;
  }, [overlapInfo]);

  // Flat rows for virtualized categorical view
  const flatRows = React.useMemo(
    () => buildCategoricalRows(entriesByTopParentTask, taskMap),
    [entriesByTopParentTask, taskMap]
  );

  const tableContainerRef = useRef<HTMLDivElement>(null);

  // SVG line drawing for overlap connections
  const tableRef = useRef<HTMLDivElement | null>(null);
  const [overlapLines, setOverlapLines] = React.useState<Array<{ x1: number; y1: number; x2: number; y2: number; groupId: string }>>([]);

  // Derive a stable key that changes when overlap groups actually change
  // This ensures recalculation when filter changes result in different overlapping entries
  const overlapGroupsKey = React.useMemo(() => {
    return overlapInfo.overlappingGroups
      .map(g => g.entries.map(e => `${e.taskId}-${e.index}`).sort().join('--'))
      .sort()
      .join('||');
  }, [overlapInfo]);

  // Create a key based on the actual visible entries (not just count)
  // This ensures we recalculate when entries change due to filtering
  const visibleEntriesKey = React.useMemo(() => {
    return timerEntries.map(e => `${e.taskId}-${e.index}`).join(',');
  }, [timerEntries]);

  // Recompute lines when overlap groups or visible entries change
  // Using useLayoutEffect to ensure we read DOM after React commits but before paint
  React.useLayoutEffect(() => {
    const container = tableRef.current;
    if (!container) return;

    const calculateLines = () => {
      // If no overlaps, clear lines
      if (overlapGroupsKey === '') {
        setOverlapLines([]);
        return;
      }

      // Get all overlap groups
      const groupElements = new Map<string, HTMLElement[]>();

      container.querySelectorAll('[data-overlap-group]').forEach((el) => {
        const groupId = (el as HTMLElement).getAttribute('data-overlap-group');
        if (groupId) {
          if (!groupElements.has(groupId)) {
            groupElements.set(groupId, []);
          }
          groupElements.get(groupId)!.push(el as HTMLElement);
        }
      });

      const containerRect = container.getBoundingClientRect();
      const lines: Array<{ x1: number; y1: number; x2: number; y2: number; groupId: string }> = [];

      groupElements.forEach((elements, groupId) => {
        const sortedElements = [...elements].sort((a, b) => {
          const rectA = a.getBoundingClientRect();
          const rectB = b.getBoundingClientRect();
          return rectA.top - rectB.top;
        });

        for (let i = 0; i < sortedElements.length - 1; i++) {
          const el1 = sortedElements[i];
          const el2 = sortedElements[i + 1];

          const rect1 = el1.getBoundingClientRect();
          const rect2 = el2.getBoundingClientRect();

          const y1 = rect1.top + rect1.height / 2 - containerRect.top;
          const y2 = rect2.top + rect2.height / 2 - containerRect.top;

          lines.push({
            x1: -20,
            y1,
            x2: -20,
            y2,
            groupId,
          });
        }
      });

      setOverlapLines(lines);
    };

    // Calculate immediately
    calculateLines();

    // Also watch for size changes
    const resizeObserver = new ResizeObserver(() => {
      calculateLines();
    });
    resizeObserver.observe(container);

    // Occasional delay to catch late-renders (like fonts or dynamic layout shifts)
    const timeoutId = setTimeout(calculateLines, 100);

    return () => {
      resizeObserver.disconnect();
      clearTimeout(timeoutId);
    };
  }, [overlapGroupsKey, visibleEntriesKey, view, settings.timezone]);


  const handleExportPdf = async () => {
    if (isExportingPdf) return;
    if (timerEntries.length === 0) {
      toast.info(t('timetable.exportPdfEmpty'));
      return;
    }

    setIsExportingPdf(true);
    try {
      const timezone = settings.timezone || 'Europe/Zurich';
      const generatedAt = Date.now();

      const formatDay = (date?: Date) => {
        if (!date) return '';
        try {
          return Temporal.Instant.fromEpochMilliseconds(date.getTime())
            .toZonedDateTimeISO(timezone)
            .toPlainDate()
            .toString();
        } catch {
          return date.toISOString().slice(0, 10);
        }
      };

      const customRangeLabel = dateRange.start || dateRange.end
        ? `${formatDay(dateRange.start) || '...'} - ${formatDay(dateRange.end) || '...'}`
        : t('timetable.allTime');
      const selectedRangeLabel = predefinedRange
        ? PREDEFINED_RANGES.find((range) => range.value === predefinedRange)?.label || customRangeLabel
        : customRangeLabel;
      const selectedStatusLabels = selectedStatuses.map((status) => t(`status.${status.toLowerCase()}`));
      const selectedCategoryLabels = selectedCategories.map((category) => (
        category === 'Uncategorized' ? t('timetable.uncategorized') : category
      ));
      const selectedProjectLabels = selectedProjectIds.map((id) => (
        projectOptions.find((option) => option.value === id)?.label || id
      ));
      const userLabel = selectedUserId
        ? selectedUserId === 'UNASSIGNED'
          ? t('common.unassigned')
          : pdfUserNames[selectedUserId] || selectedUserId
        : t('timetable.allUsers');
      const selectedFlags = [
        showUrgent && t('timetable.urgent'),
        showImpact && t('timetable.highImpact'),
        showMajorIncident && t('timetable.incidentOnDelivery'),
        showSprintTarget && t('timetable.sprintTarget'),
      ].filter(Boolean) as string[];

      const filters: TimetablePdfFilter[] = [
        { label: t('timetable.timePeriod'), value: selectedRangeLabel },
        { label: t('timetable.user'), value: userLabel },
        { label: t('timetable.status'), value: selectedStatusLabels.length ? selectedStatusLabels.join(', ') : t('timetable.allStatuses') },
        { label: t('timetable.categories'), value: selectedCategoryLabels.length ? selectedCategoryLabels.join(', ') : t('timetable.allCategories') },
        { label: t('timetable.projects'), value: selectedProjectLabels.length ? selectedProjectLabels.join(', ') : t('timetable.allProjects') },
        { label: t('timetable.criticity'), value: selectedFlags.length ? selectedFlags.join(', ') : t('timetable.noneSelected') },
        { label: t('timetable.timetableViewAria'), value: view === 'categorical' ? t('timetable.categorical') : t('timetable.chronological') },
      ];
      if (isSingleDayRange() && timeChunk !== 'all') {
        filters.push({
          label: t('timetable.timeChunk'),
          value: timeChunk === 'am' ? t('timetable.am') : t('timetable.pm'),
        });
      }

      const filenameBase = [
        'p3fo-timetable',
        ...selectedProjectLabels,
        selectedRangeLabel,
        ...selectedStatusLabels,
      ].filter(Boolean).join('-');

      const labels: TimetablePdfLabels = {
        title: t('timetable.pdfTitle'),
        generatedAt: t('timetable.pdfGeneratedAt'),
        period: t('timetable.timePeriod'),
        view: t('timetable.timetableViewAria'),
        filters: t('timetable.pdfFilters'),
        summaryByCategory: t('timetable.timeSummaryByCategory'),
        category: t('timetable.category'),
        totalTime: t('timetable.totalTime'),
        total: t('timetable.total'),
        detailedTimetable: t('timetable.detailedTimetable'),
        task: t('timetable.task'),
        user: t('timetable.user'),
        startTime: t('timetable.startTime'),
        endTime: t('timetable.endTime'),
        duration: t('timetable.duration'),
        grandTotal: t('timetable.grandTotal'),
        unknownTask: t('timetable.unknownTask'),
        uncategorized: t('timetable.uncategorized'),
        unassigned: t('common.unassigned'),
        running: t('timetable.running'),
        noEntries: t('timetable.noTimerData'),
        pageOf: t('timetable.pdfPageOf'),
        entryCount: t('timetable.pdfEntryCount'),
        urgent: t('timetable.urgent'),
        highImpact: t('timetable.highImpact'),
        incidentOnDelivery: t('timetable.incidentOnDelivery'),
        sprintTarget: t('timetable.sprintTarget'),
      };

      const payload = buildTimetablePdfPayload({
        title: labels.title,
        generatedAt,
        timezone,
        view,
        viewLabel: view === 'categorical' ? t('timetable.categorical') : t('timetable.chronological'),
        rangeLabel: selectedRangeLabel,
        filters,
        entries: timerEntries,
        taskMap,
        userNames: pdfUserNames,
        labels,
        filenameBase,
      });

      const { downloadTimetablePdf } = await import('@/features/timetable/export/download');
      const filename = await downloadTimetablePdf(payload);
      toast.success(t('timetable.exportPdfSuccess', { filename }));
    } catch (error) {
      console.error('Failed to export timetable PDF', error);
      toast.error(t('timetable.exportPdfError'));
    } finally {
      setIsExportingPdf(false);
    }
  };

  if (initializing || tasksLoading) {
    return <LoadingSpinner label={t('timetable.loading')} className="h-full" />;
  }

  const headerActions = (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setManualEntryStart(computeManualEntryStart());
          setIsAddEntryOpen(true);
        }}
      >
        <Plus className="h-4 w-4 mr-1" />
        {t('timetable.addTimeEntry')}
      </Button>
      <ToggleGroup type="single" value={view} onValueChange={(value) => setView(value as TimetableView)} aria-label={t('timetable.timetableViewAria')}>
        <ToggleGroupItem value="categorical" aria-label={t('timetable.categoricalAria')}>
          {t('timetable.categorical')}
        </ToggleGroupItem>
        <ToggleGroupItem value="chronological" aria-label={t('timetable.chronologicalAria')}>
          {t('timetable.chronological')}
        </ToggleGroupItem>
      </ToggleGroup>
      <Button
        variant="outline"
        size="sm"
        onClick={handleExportPdf}
        disabled={isExportingPdf || timerEntries.length === 0}
      >
        {isExportingPdf ? (
          <Loader2 className="h-4 w-4 mr-1 animate-spin" />
        ) : (
          <Download className="h-4 w-4 mr-1" />
        )}
        {isExportingPdf ? t('timetable.exportingPdf') : t('timetable.exportPdf')}
      </Button>
    </div>
  );

  return (
    <div className={isFocusMode ? "h-full flex flex-col" : undefined}>
      {isFocusMode && (
        <FocusModeBar title={t('timetable.title')} rightContent={headerActions} />
      )}
      <div className={isFocusMode ? "min-h-0 flex-1 overflow-y-auto space-y-4 p-4" : "space-y-4"}>
      {!isFocusMode && (
        <div className="flex flex-wrap justify-between items-center gap-2">
          <h1 className="text-2xl font-bold">{t('timetable.title')}</h1>
          {headerActions}
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap gap-4 items-end">
        <div className="flex flex-col space-y-2">
          <label className="text-sm font-medium">{t('timetable.timePeriod')}</label>
          <DateRangePicker
            date={{ from: dateRange.start, to: dateRange.end }}
            setDate={(range) => handleDateRangeChange(range)}
            weekStartsOn={weekStartsOn}
          />
        </div>

        <UserFilterSelector
          selectedUserId={selectedUserId}
          onUserChange={handleUserChange}
        />

        {isSingleDayRange() && (
          <div className="flex flex-col space-y-2">
            <label className="text-sm font-medium">{t('timetable.timeChunk')}</label>
            <ToggleGroup type="single" value={timeChunk} onValueChange={(value) => setTimeChunk(value as TimeChunk)} aria-label={t('timetable.timeChunk')}>
              <ToggleGroupItem value="all" aria-label={t('timetable.allDay')}>
                {t('timetable.allDay')}
              </ToggleGroupItem>
              <ToggleGroupItem value="am" aria-label={t('timetable.amAria', { time: settings.splitTime })}>
                {t('timetable.am')}
              </ToggleGroupItem>
              <ToggleGroupItem value="pm" aria-label={t('timetable.pmAria', { time: settings.splitTime })}>
                {t('timetable.pm')}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
        )}

        <div className="flex flex-col space-y-2">
          <label className="text-sm font-medium">{t('timetable.predefinedRanges')}</label>
          <div className="flex flex-wrap gap-2">
            {PREDEFINED_RANGES.map((range) => (
              <Button
                key={range.value}
                variant={predefinedRange === range.value ? "default" : "outline"}
                size="sm"
                onClick={() => handlePredefinedRangeClick(range.value)}
              >
                {range.label}
              </Button>
            ))}
          </div>
        </div>

        <div className="flex flex-col space-y-2">
          <label className="text-sm font-medium">{t('timetable.status')}</label>
          <MultiSelect
            options={[
              { value: "Backlog", label: t('status.backlog') },
              { value: "Ready", label: t('status.ready') },
              { value: "WIP", label: t('status.wip') },
              { value: "Blocked", label: t('status.blocked') },
              { value: "Done", label: t('status.done') },
              { value: "Dropped", label: t('status.dropped') }
            ]}
            selected={selectedStatuses}
            onChange={(selected) => setSelectedStatuses(selected as TriageStatus[])}
            placeholder={t('timetable.statusPlaceholder')}
            className="w-40"
          />
        </div>

        <div className="flex flex-col space-y-2">
          <label className="text-sm font-medium">{t('timetable.categories')}</label>
          <MultiSelect
            options={[
              { value: "Uncategorized", label: t('timetable.uncategorized') },
              ...categoryOptions.map(c => ({ value: c, label: c }))
            ]}
            selected={selectedCategories}
            onChange={(selected) => setSelectedCategories(selected as Category[])}
            placeholder={t('timetable.categoryPlaceholder')}
            className="w-48"
          />
        </div>

        <div className="flex flex-col space-y-2">
          <label className="text-sm font-medium">{t('timetable.projects')}</label>
          <MultiSelect
            options={projectOptions}
            selected={selectedProjectIds}
            onChange={(selected) => setSelectedProjectIds(selected)}
            placeholder={t('timetable.projectPlaceholder')}
            className="w-48"
          />
        </div>

        <div className="flex flex-col space-y-2">
          <label className="text-sm font-medium">{t('timetable.criticity')}</label>
          <div className="flex flex-wrap gap-2">
            <Checkbox
              id="show-urgent"
              checked={showUrgent}
              onCheckedChange={(checked) => setShowUrgent(!!checked)}
            />
            <label htmlFor="show-urgent" className="text-sm font-medium">{t('timetable.urgent')}</label>

            <Checkbox
              id="show-impact"
              checked={showImpact}
              onCheckedChange={(checked) => setShowImpact(!!checked)}
            />
            <label htmlFor="show-impact" className="text-sm font-medium">{t('timetable.highImpact')}</label>

            <Checkbox
              id="show-major-incident"
              checked={showMajorIncident}
              onCheckedChange={(checked) => setShowMajorIncident(!!checked)}
            />
            <label htmlFor="show-major-incident" className="text-sm font-medium">{t('timetable.incidentOnDelivery')}</label>

            <Checkbox
              id="show-sprint-target"
              checked={showSprintTarget}
              onCheckedChange={(checked) => setShowSprintTarget(!!checked)}
            />
            <label htmlFor="show-sprint-target" className="text-sm font-medium">{t('timetable.sprintTarget')}</label>
          </div>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setDateRange({});
            setPredefinedRange(null);
            setSelectedCategories([]);
            setSelectedStatuses([]);
            setSelectedProjectIds([]);
            setShowUrgent(false);
            setShowImpact(false);
            setShowMajorIncident(false);
            setShowSprintTarget(false);
            handleUserChange(null);
            setTimeChunk("all");
            // No need to clear from session storage for Timetable
          }}
        >
          {t('filters.clearAll')}
        </Button>
      </div>

      {/* Summary by category */}
      <div className="mt-4">
        <h2 className="text-lg font-semibold mb-2">{t('timetable.timeSummaryByCategory')}</h2>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('timetable.category')}</TableHead>
              <TableHead>{t('timetable.totalTime')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {categoryTotals.map(({ category, totalTime }) => (
              <TableRow key={category}>
                <TableCell>{category}</TableCell>
                <TableCell>{formatDuration(totalTime)}</TableCell>
              </TableRow>
            ))}
            <TableRow>
              <TableCell className="font-bold">{t('timetable.total')}</TableCell>
              <TableCell className="font-bold">{formatDuration(totalTime)}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>

      {/* Detailed timetable */}
      <div className="mt-6" ref={tableRef}>
        <h2 className="text-lg font-semibold mb-2">{t('timetable.detailedTimetable')}</h2>
        {view === 'categorical' && (
          <div className="relative">
            {/* SVG overlay for overlap lines */}
            <svg className="pointer-events-none absolute top-0 left-0 w-full h-full" style={{ overflow: "visible" }}>
              {overlapLines.map((line, i) => {
                const midY = (line.y1 + line.y2) / 2;
                const curveOffset = -40;
                const pathD = `M ${line.x1} ${line.y1} Q ${line.x1 + curveOffset} ${midY} ${line.x2} ${line.y2}`;
                return (
                  <path
                    key={`${line.groupId}-${i}`}
                    d={pathD}
                    stroke="#ef4444"
                    strokeWidth="2"
                    strokeDasharray="4 2"
                    fill="none"
                  />
                );
              })}
            </svg>
            {timerEntries.length === 0 ? (
              <p>{t('timetable.noTimerData')}</p>
            ) : (
              <div className="overflow-x-auto" ref={tableContainerRef} style={{ maxHeight: '60vh', overflowY: 'auto' }}>
                <Table style={{ tableLayout: 'fixed', minWidth: '980px' }}>
                  <colgroup>
                    <col style={{ width: '25%' }} />
                    <col style={{ width: '150px' }} />
                    <col style={{ width: '60px' }} />
                    <col style={{ width: '210px' }} />
                    <col style={{ width: '210px' }} />
                    <col style={{ width: '200px' }} />
                  </colgroup>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('timetable.task')}</TableHead>
                      <TableHead>{t('timetable.category')}</TableHead>
                      <TableHead>{t('timetable.user')}</TableHead>
                      <TableHead>{t('timetable.startTime')}</TableHead>
                      <TableHead>{t('timetable.endTime')}</TableHead>
                      <TableHead>{t('timetable.duration')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {flatRows.map((row, idx) => {
                      if (row.type === 'group-header') {
                        return (
                          <TableRow key={`gh-${row.topParentId}`} className="bg-muted">
                            <TableCell colSpan={5} className="overflow-hidden">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="font-bold truncate shrink-0" title={row.topParentTask?.title || t('timetable.unknownTask')}>{row.topParentTask?.title || t('timetable.unknownTask')} ({t('timetable.grandTotal')})</span>
                                <TaskTag
                                  impact={row.topParentTask?.impact}
                                  urgent={row.topParentTask?.urgent}
                                  majorIncident={row.topParentTask?.majorIncident}
                                  sprintTarget={row.topParentTask?.sprintTarget}
                                />
                              </div>
                            </TableCell>
                            <TableCell className="font-bold whitespace-nowrap" title={formatDuration(row.groupTotal)}>{formatDuration(row.groupTotal)}</TableCell>
                          </TableRow>
                        );
                      }
                      if (row.type === 'subtask-header') {
                        const isSubparent = row.kind === 'subparent';
                        const headerShade = isSubparent
                          ? row.depth <= 2
                            ? 'bg-secondary/25'
                            : 'bg-secondary/10'
                          : 'bg-secondary/50';
                        const headerTextShade = isSubparent
                          ? 'font-normal text-muted-foreground'
                          : 'font-medium';
                        return (
                          <TableRow key={`sh-${row.kind}-${row.parentId}-${row.depth}`} className={headerShade}>
                            <TableCell colSpan={5} className="overflow-hidden">
                              <div
                                className="flex items-center gap-2 min-w-0"
                                style={{ paddingLeft: `${Math.min(row.depth * 16, 48)}px` }}
                              >
                                <span className="text-muted-foreground shrink-0">↳ </span>
                                <span className={cn("truncate", headerTextShade)} title={row.parentTask?.title || ''}>{row.parentTask?.title}</span>
                                <TaskTag
                                  impact={row.parentTask?.impact}
                                  urgent={row.parentTask?.urgent}
                                  majorIncident={row.parentTask?.majorIncident}
                                  sprintTarget={row.parentTask?.sprintTarget}
                                />
                              </div>
                            </TableCell>
                            <TableCell className="font-medium whitespace-nowrap" title={formatDuration(row.subtotal)}>{formatDuration(row.subtotal)}</TableCell>
                          </TableRow>
                        );
                      }
                      const overlap = entryOverlapMap.get(row.entryKey);
                      return (
                        <EditableTimeEntry
                          key={`entry-${row.entry.taskId}-${row.entry.index}`}
                          entry={row.entry}
                          taskMap={taskMap}
                          onUpdateTimeEntry={updateTimeEntry}
                          onUpdateTaskCategory={updateCategory}
                          onUpdateUser={updateUser}
                          onDelete={deleteTimeEntry}
                          onJumpToTask={onJumpToTask}
                          onToggleTimer={(taskId) => toggleTimer(taskId, currentUserId)}
                          overlapInfo={overlap}
                        />
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        )}
        {view === 'chronological' && (
          <ChronologicalView
            timerEntries={timerEntries}
            taskMap={taskMap}
            onUpdateTimeEntry={updateTimeEntry}
            onUpdateTaskCategory={updateCategory}
            onUpdateUser={updateUser}
            onDelete={deleteTimeEntry}
          onJumpToTask={onJumpToTask}
          onToggleTimer={(taskId) => toggleTimer(taskId, currentUserId)}
        />
      )}
    </div>

      <AddTimeEntryDialog
        open={isAddEntryOpen}
        onOpenChange={setIsAddEntryOpen}
        tasks={addableTasks}
        entryTimeLabel={t('timetable.addTimeEntryAt', { time: formatTimeWithTemporal(manualEntryStart, settings.timezone || 'Europe/Zurich') })}
        onCreate={handleCreateManualEntry}
      />
      </div>
    </div>
  );
};

export const Timetable: React.FC<{
  onJumpToTask?: (taskId: string) => void;
}> = ({ onJumpToTask }) => {
  return (
    <FocusModeProvider viewId="timetable">
      <FocusModeOverlay>
        <TimetableInner onJumpToTask={onJumpToTask} />
      </FocusModeOverlay>
    </FocusModeProvider>
  );
};