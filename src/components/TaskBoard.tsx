import React, { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { telemetryProfilerCallback } from "@/telemetry";
import { Input } from "@/components/ui/input";
import { Plus, CornerDownRight, FolderTree, Printer, Filter, ChevronDown, ChevronRight, PlusCircle, MinusCircle } from "lucide-react";
import { FilterControls, Filters } from "./FilterControls";
import { useTasks, Task, TriageStatus } from "@/hooks/useTasks";
import { useAllTasks } from "@/hooks/useAllTasks";
import { useUserSettings } from "@/hooks/useUserSettings";
import { aStarTextSearch } from "@/lib/a-star-search";
import { loadFiltersFromSessionStorage } from "@/lib/filter-storage";
import { mergeViewFilters, matchesRoleFilters, subtaskMatchesRoleFilters, hasActiveTaskFilters } from "@/lib/filter-merge";
import { getCircleRoleIds } from "@/lib/role-path";
import { useCircles } from "@/hooks/useCircles";
import { sortTasks } from "@/utils/taskSorting";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { TaskCard } from "./TaskCard";
import { LazyCard } from "./LazyCard";
import { TodolistView } from "./TodolistView";
import { SubfocusView } from "./SubfocusView";

import { byId } from "@/lib/utils";
import { hasActivableContent } from "@/utils/taskActivable";
import { useViewDisplay, useViewNavigation } from "@/hooks/useView";
import { COMPACTNESS_ULTRA, COMPACTNESS_FULL } from "@/context/ViewContextDefinition";
import { HOVER_ENTER_DELAY_MS } from "@/lib/hover-constants";
import { FocusModeProvider } from "./FocusModeProvider";
import { FocusModeOverlay } from "./FocusModeOverlay";
import { FocusModeBar } from "./planView/FocusModeBar";
import { useFocusMode } from "@/hooks/useFocusMode";

type FocusBoardView = "subfocus" | "flow" | "todolist";

const FOCUS_BOARD_VIEW_KEY = "focus-board-view";

const loadViewPreference = (): FocusBoardView => {
  try {
    const stored = sessionStorage.getItem(FOCUS_BOARD_VIEW_KEY);
    if (stored === "todolist" || stored === "flow" || stored === "subfocus") return stored;
  } catch {
    // sessionStorage not available
  }
  return "todolist";
};

const saveViewPreference = (view: FocusBoardView) => {
  try {
    sessionStorage.setItem(FOCUS_BOARD_VIEW_KEY, view);
  } catch {
    // sessionStorage not available
  }
};

type Column = {
  parentId: string | null;
  items: Task[];
  activeId?: string;
};

const EMPTY_TASKS: Task[] = [];

const TaskBoardInner: React.FC<{ focusedTaskId?: string | null; onFocusOnTask?: (taskId: string) => void }> = ({ focusedTaskId, onFocusOnTask }) => {
  const { t } = useTranslation();
  const { isFocusMode } = useFocusMode();
  const { view, pendingSubView, clearPendingSubView } = useViewNavigation();
  const { circles } = useCircles();
  const [focusView, setFocusView] = React.useState<FocusBoardView>(loadViewPreference);
  // Track the previous view to detect cross-view jumps (instant scroll) vs
  // in-board clicks (smooth scroll).
  const prevViewRef = React.useRef<string>(view);

  // Apply a requested Focus sub-view (e.g. jump actions force "flow").
  React.useEffect(() => {
    if (pendingSubView === "subfocus" || pendingSubView === "flow" || pendingSubView === "todolist") {
      setFocusView(pendingSubView);
      saveViewPreference(pendingSubView);
      clearPendingSubView();
    }
  }, [pendingSubView, clearPendingSubView]);

  const handleFocusViewChange = React.useCallback((view: string) => {
    if (view === "subfocus" || view === "flow" || view === "todolist") {
      setFocusView(view);
      saveViewPreference(view);
    }
  }, []);

  const { createTask, reparent, updateStatus, toggleUrgent, toggleImpact, toggleMajorIncident, toggleSprintTarget, updateDifficulty, updateTitle, updateUser, deleteTask, duplicateTaskStructure, toggleDone, updateTaskTimer, toggleTimer, updateTimeEntry, updateCategory, updateComment, updateTerminationDate, updateDurationInMinutes, updatePrioritiesBulk } = useTasks();
  const { tasks } = useAllTasks();
  const { userId: currentUserId } = useUserSettings();
  const map = React.useMemo(() => byId(tasks), [tasks]);
  const mapRef = React.useRef(map);
  mapRef.current = map;

  // Focus restoration
  const [focusTargetId, setFocusTargetId] = React.useState<string | null>(null);

  const handleToggleTimer = React.useCallback(async (id: string) => {
    await toggleTimer(id, currentUserId);
    setFocusTargetId(id);

    // If starting the timer (currently not running), highlight and activate the task
    const task = mapRef.current[id];
    const isRunning = task?.timer?.some(t => t.endTime === 0);

    if (task && !isRunning) {
      setHighlightedTaskId(id);

      const newPath: string[] = [];
      let current: Task | undefined = task;
      while (current) {
        newPath.unshift(current.id);
        current = current.parentId ? mapRef.current[current.parentId] : undefined;
      }
      setPath(newPath);
      setForcedFocusPath(newPath);
    }
  }, [toggleTimer, currentUserId]);

  React.useEffect(() => {
    if (focusTargetId && cardRefs.current[focusTargetId]) {
      cardRefs.current[focusTargetId]?.focus();
      setFocusTargetId(null);
    }
  }, [tasks, focusTargetId]);

  const [path, setPath] = React.useState<string[]>([]);
  const pathRef = React.useRef(path);
  pathRef.current = path;

  const [highlightedTaskId, setHighlightedTaskId] = React.useState<string | null>(null);
  const [forcedFocusPath, setForcedFocusPath] = React.useState<string[] | null>(null);
  const [editTaskId, setEditTaskId] = React.useState<string | null>(null);

  const scrollTodolistRowRef = React.useRef<Map<string, HTMLElement>>(new Map());
  const lastHandledFocusIdRef = React.useRef<string | null>(null);
  // Tracks whether the latest focus jump came from a different view (cross-view)
  // vs. an in-board click. Cross-view jumps use instant scroll; same-view uses smooth.
  const crossViewJumpRef = React.useRef(false);

  const revealTaskInView = React.useCallback((taskId: string, behavior: ScrollBehavior = "smooth") => {
    const task = mapRef.current[taskId];
    if (!task) return;

    const ancestorIds: string[] = [];
    let current: Task | undefined = task;
    while (current) {
      ancestorIds.unshift(current.id);
      current = current.parentId ? mapRef.current[current.parentId] : undefined;
    }

    // Prepare both sub-view navigation states. A cross-view jump or sub-view
    // switch may still be applying when this runs, so relying on the current
    // focusView would leave the newly rendered view without a path/expansion.
    setForcedFocusPath(ancestorIds);
    setExpandedParents(prev => {
      const next = new Set(prev);
      for (let i = 0; i < ancestorIds.length - 1; i++) {
        next.add(ancestorIds[i]);
      }
      return next;
    });
    setPath(ancestorIds);

    // Poll for the element instead of a fixed timeout. The row/card may not
    // be registered yet if parents need to expand, a lazy row has to mount,
    // or the sub-view just switched.
    let attempts = 0;
    const MAX_ATTEMPTS = 60; // ~1s at 60fps
    const tryScroll = () => {
      const el = scrollTodolistRowRef.current.get(taskId) ?? cardRefs.current[taskId];
      if (el) {
        el.scrollIntoView({ behavior, block: "center" });
        return;
      }
      if (attempts++ < MAX_ATTEMPTS) {
        requestAnimationFrame(tryScroll);
      }
    };
    requestAnimationFrame(tryScroll);
  }, []);

  const handleFocusOnTaskInternal = React.useCallback((taskId: string) => {
    setHighlightedTaskId(taskId);
    revealTaskInView(taskId, crossViewJumpRef.current ? "auto" : "smooth");
    if (onFocusOnTask) onFocusOnTask(taskId);
  }, [onFocusOnTask, revealTaskInView]);

  const defaultTaskBoardFilters: Filters = {
    showUrgent: false,
    showImpact: false,
    showMajorIncident: false,
    showSprintTarget: false,
    status: ["Backlog", "Ready", "WIP", "Blocked"], // All non-Done, non-Dropped statuses by default
    searchText: "",
    difficulty: [],
    category: []
  };

  // Separate stored filters (user preferences) from display filters (view-specific)
  // storedFilters: Original user preferences from localStorage (never modified by view)
  // displayFilters: Derived with view-specific exclusions for rendering
  const [storedFilters, setStoredFilters] = React.useState<Filters>(defaultTaskBoardFilters);
  const [loadingFilters, setLoadingFilters] = React.useState(true);
  const { cardCompactness } = useViewDisplay();
  const [isFiltersCollapsed, setIsFiltersCollapsed] = React.useState(false);

  const [expandedParents, setExpandedParents] = React.useState<Set<string>>(new Set());

  const allParentIds = React.useMemo(() => {
    return tasks
      .filter(t => t.children && t.children.length > 0)
      .map(t => t.id);
  }, [tasks]);

  const expandAllParents = () => setExpandedParents(new Set(allParentIds));
  const collapseAllParents = () => setExpandedParents(new Set());

  const displayFilters = React.useMemo(() => {
    // Hide inactive statuses by default without turning an empty "all
    // statuses" filter into an accidental archived leak. An explicit status
    // selection (including Archived) is preserved so users can still inspect
    // them on purpose.
    return mergeViewFilters(storedFilters, {
      defaultActiveStatuses: true
    });
  }, [storedFilters]);

  const circleRoleIds = React.useMemo(
    () => getCircleRoleIds(displayFilters.circleId, circles),
    [circles, displayFilters.circleId],
  );

  // A forced jump must never become a silent no-op: keep the jumped-to task
  // and its ancestor chain visible even if the active filters would hide
  // them. Every other card still obeys the filters. The exemption ends when
  // the filters change or the user leaves the Focus view, not when a click
  // toggles the yellow highlight (otherwise the card would vanish mid-click).
  const forcedFocusIds = React.useMemo(
    () => new Set(forcedFocusPath ?? []),
    [forcedFocusPath],
  );

  const handleFiltersChange = React.useCallback<React.Dispatch<React.SetStateAction<Filters>>>(
    (value) => {
      setStoredFilters(value);
      setForcedFocusPath(null);
    },
    [],
  );

  React.useEffect(() => {
    if (view !== "focus") {
      setForcedFocusPath(null);
    }
  }, [view]);

  // Auto-collapse filters when switching to Ultra Compact mode
  // Auto-expand filters when switching to Full mode
  React.useEffect(() => {
    if (cardCompactness === COMPACTNESS_ULTRA) {
      setIsFiltersCollapsed(true);
    } else if (cardCompactness === COMPACTNESS_FULL) {
      setIsFiltersCollapsed(false);
    }
  }, [cardCompactness]);

  React.useEffect(() => {
    if (focusedTaskId && focusedTaskId !== lastHandledFocusIdRef.current && map[focusedTaskId]) {
      // Cross-view jump: the view switched to "focus" from something else
      // (or the board just mounted). Use instant scroll. Same-view clicks
      // (user clicked a task within the board) use smooth scroll.
      crossViewJumpRef.current = prevViewRef.current !== "focus";
      lastHandledFocusIdRef.current = focusedTaskId;
      handleFocusOnTaskInternal(focusedTaskId);
    }
    if (!focusedTaskId) {
      lastHandledFocusIdRef.current = null;
    }
  }, [focusedTaskId, map, handleFocusOnTaskInternal]);

  // Keep Flow and Todolist in sync. When the Focus sub-view changes, reveal
  // and scroll to the task that is currently highlighted in the other view.
  // Flow card activation only sets the active path (and clears the yellow
  // highlight), so when entering Todolist promote that active task to the
  // shared highlight; otherwise the row would have nothing to show.
  const prevFocusViewRef = React.useRef(focusView);
  React.useEffect(() => {
    if (prevFocusViewRef.current === focusView) return;
    prevFocusViewRef.current = focusView;

    const targetId = highlightedTaskId
      ?? (focusView === "todolist" && path.length > 0 ? path[path.length - 1] : null);
    if (!targetId) return;

    if (!highlightedTaskId) {
      setHighlightedTaskId(targetId);
    }
    revealTaskInView(targetId);
  }, [focusView, highlightedTaskId, path, revealTaskInView]);

  // Keep prevViewRef in sync after each render
  React.useEffect(() => {
    prevViewRef.current = view;
  }, [view]);

  // Load filters on mount
  useEffect(() => {
    const loadFilters = async () => {
      try {
        const loaded = await loadFiltersFromSessionStorage();
        if (loaded) {
          setStoredFilters(loaded);
        }
      } catch (error) {
        console.error("Error loading filters:", error);
      } finally {
        setLoadingFilters(false);
      }
    };

    loadFilters();
  }, []);

  // Effect to update session storage when filters change
  useEffect(() => {
    // The FilterControls component now handles saving filters to session storage
    // No need to save here directly, as setStoredFilters is passed to FilterControls
  }, [storedFilters]);

  const cardRefs = React.useRef<Record<string, HTMLDivElement | null>>({});

  React.useEffect(() => {
    if (focusedTaskId && map[focusedTaskId]) {
      const task = map[focusedTaskId];
      if (task) {
        const newPath: string[] = [];
        let current: Task | undefined = task;
        while (current) {
          newPath.unshift(current.id);
          current = current.parentId ? map[current.parentId] : undefined;
        }
        setPath(newPath);

        setTimeout(() => {
          cardRefs.current[focusedTaskId]?.scrollIntoView({
            behavior: "smooth",
            block: "center",
          });
        }, 100); // Timeout to allow columns to render
      }
    }
  }, [focusedTaskId, map]);


  // When tasks change (from Triage view or here), prune path to valid chain
  React.useEffect(() => {
    if (path.length === 0) return;
    const newPath: string[] = [];
    let parentId: string | null = null;

    // Root level: any top task is ok
    const rootIds = tasks.filter((t) => !t.parentId).map((t) => t.id);
    if (rootIds.includes(path[0])) {
      newPath.push(path[0]);
      parentId = path[0];
    } else {
      setPath([]);
      return;
    }

    for (let i = 1; i < path.length; i++) {
      const prev = map[parentId!];
      const children = (prev?.children || []).filter((id) => !!map[id]);
      if (children.includes(path[i])) {
        newPath.push(path[i]);
        parentId = path[i];
      } else {
        break;
      }
    }

    if (newPath.length !== path.length) {
      setPath(newPath);
    }
  }, [tasks, map, path]);

  // We're applying filters at the card level now, so we don't need this filteredTasks computation

  const columns: Column[] = React.useMemo(() => {
    const cols: Column[] = [];

    // Global search for subtasks
    if (displayFilters.searchText?.trim()) {
      const searchLower = displayFilters.searchText.toLowerCase();
      const allSearchableTasks = tasks.filter(t => !t.parentId).map(t => ({ id: t.id, title: t.title }));
      const searchResults = aStarTextSearch(displayFilters.searchText, allSearchableTasks);
      const matchingTaskIds = new Set(searchResults.filter(r => r.score >= 0.001).map(r => r.taskId));

      const searchResultTasks = tasks.filter(task => matchingTaskIds.has(task.id))
        .filter(task => hasActivableContent(task, byId(tasks)));

      cols.push({
        parentId: "search-results", // Unique ID for search results column
        items: searchResultTasks.sort(sortTasks.taskboard),
        activeId: null, // No active task in search results column
      });
    }

    const rootItems = tasks.filter((t) => !t.parentId).sort(sortTasks.taskboard);

    // Apply Focus Mode: If a root task is selected (path[0]), only show that task
    // Parents whose entire subtree is Done/Dropped/Archived are hidden: there
    // is nothing left to activate or show, so a ghost card would be noise.
    const filteredRootItems = path[0]
      ? rootItems.filter(t => t.id === path[0])
      : rootItems.filter(t => forcedFocusIds.has(t.id) || hasActivableContent(t, byId(tasks)));

    cols.push({ parentId: null, items: filteredRootItems, activeId: path[0] });

    path.forEach((taskId, idx) => {
      const t = map[taskId];
      if (!t) return;
      // Show children that still have activable content (self or any
      // descendant Backlog/Ready/WIP/Blocked). Fully-completed subtrees are
      // hidden instead of rendering ghost cards. The forced focus chain is
      // kept so a jump to a filtered-out task can still render it.
      let children = ((t.children || [])
        .map((id) => map[id])
        .filter(Boolean) as Task[])
        .filter(c => forcedFocusIds.has(c.id) || hasActivableContent(c, byId(tasks)))
        .sort(sortTasks.taskboard);

      // Apply Focus Mode: If a child is selected in this column (path[idx + 1]), only show that child
      if (path[idx + 1]) {
        children = children.filter(c => c.id === path[idx + 1]);
      }

      cols.push({
        parentId: t.id,
        items: children,
        activeId: path[idx + 1],
      });
    });
    return cols;
  }, [tasks, map, path, displayFilters, forcedFocusIds]);

  const handleActivate = React.useCallback((colIndex: number, id: string) => {
    const currentPath = pathRef.current;
    // Implement Toggle Off:
    // If clicking the currently active task in this column, deselect it (and all consecutive paths)
    if (currentPath[colIndex] === id) {
      setPath(currentPath.slice(0, colIndex));
      setHighlightedTaskId(null);
      return;
    }

    const newPath = currentPath.slice(0, colIndex);
    newPath[colIndex] = id;
    setPath(newPath);
    setHighlightedTaskId(null); // Clear highlighted task on normal activation
  }, []);

  const handleCardActivate = React.useCallback((id: string, columnIndex?: number, isSearchResult?: boolean) => {
    if (isSearchResult) {
      setStoredFilters(prev => ({ ...prev, searchText: "" }));
      setForcedFocusPath(null);
      const task = mapRef.current[id];
      if (task) {
        const newPath: string[] = [];
        let current: Task | undefined = task;
        while (current) {
          newPath.unshift(current.id);
          current = current.parentId ? mapRef.current[current.parentId] : undefined;
        }
        setPath(newPath);
        setHighlightedTaskId(id);
      }
      return;
    }
    if (columnIndex !== undefined) {
      handleActivate(columnIndex, id);
    }
  }, [handleActivate]);

  const handleCardUpdateTitle = React.useCallback(async (id: string, title: string) => {
    const parentId = await updateTitle(id, title);
    if (!parentId) return;
    const parentTask = mapRef.current[parentId];
    if (!parentTask) return;
    const newPath: string[] = [];
    let current: Task | undefined = parentTask;
    while (current) {
      newPath.unshift(current.id);
      current = current.parentId ? mapRef.current[current.parentId] : undefined;
    }
    setPath(newPath);
  }, [updateTitle]);

  const handleCardToggleOpen = React.useCallback((taskId: string) => {
    const task = mapRef.current[taskId];
    if (!task || !task.children || task.children.length === 0) return;
    const firstChildId = task.children[0];
    const newPath: string[] = [];
    let current: Task | undefined = task;
    while (current) {
      newPath.unshift(current.id);
      current = current.parentId ? mapRef.current[current.parentId] : undefined;
    }
    newPath.push(firstChildId);
    setPath(newPath);
    setHighlightedTaskId(firstChildId);
    setTimeout(() => {
      cardRefs.current[firstChildId]?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }, 100);
  }, []);

  const handleRowClick = React.useCallback((taskId: string) => {
    setHighlightedTaskId(prev => (prev === taskId ? null : taskId));
  }, []);

  const handleToggleExpand = React.useCallback((taskId: string) => {
    setExpandedParents(prev => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  }, []);

  const handleEditModalOpenChange = React.useCallback((taskId: string, open: boolean) => {
    setEditTaskId(prev => (open ? taskId : prev === taskId ? null : prev));
  }, []);

  const handleAdd = async (colIndex: number, title: string) => {
    const parentId = colIndex === 0 ? null : columns[colIndex].parentId!;
    const assignedUserId = storedFilters.selectedUserId && storedFilters.selectedUserId !== 'UNASSIGNED' ? storedFilters.selectedUserId : undefined;
    const newId = await createTask(title, parentId, assignedUserId);
    handleActivate(colIndex, newId);
  };

  // Sync kanban status with done when changed via dropdown
  const handleChangeStatus = React.useCallback(
    (taskId: string, status: TriageStatus) => {
      updateStatus(taskId, status);
    },
    [updateStatus],
  );

  const handleUpdateUser = React.useCallback(
    (id: string, userId: string | undefined) => {
      updateUser(id, userId === 'current-user' ? currentUserId : userId);
    },
    [updateUser, currentUserId],
  );

  const handleToggleDone = React.useCallback(
    (task: Task) => {
      toggleDone(task.id);
    },
    [toggleDone],
  );

  // Thread drawing
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const [lines, setLines] = React.useState<Array<{ x1: number; y1: number; x2: number; y2: number }>>([]);

  const recomputeLines = React.useCallback(() => {
    const container = containerRef.current;
    if (!container) return;

    const activeEls = Array.from(container.querySelectorAll("[data-active-card='true']")) as HTMLElement[];

    const pairs: Array<[HTMLElement, HTMLElement]> = [];
    for (let i = 0; i < activeEls.length - 1; i++) {
      pairs.push([activeEls[i], activeEls[i + 1]]);
    }

    const rectContainer = container.getBoundingClientRect();
    const nextLines = pairs.map(([a, b]) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const x1 = ra.right - rectContainer.left + container.scrollLeft;
      const y1 = ra.top + ra.height / 2 - rectContainer.top + container.scrollTop;
      const x2 = rb.left - rectContainer.left + container.scrollLeft;
      const y2 = rb.top + rb.height / 2 - rectContainer.top + container.scrollTop;
      return { x1, y1, x2, y2 };
    });

    setLines(nextLines);
  }, []);

  React.useLayoutEffect(() => {
    recomputeLines();
  }, [recomputeLines, columns]);

  React.useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onScroll = () => recomputeLines();
    el.addEventListener("scroll", onScroll, { passive: true });

    const ro = new ResizeObserver(() => recomputeLines());
    ro.observe(el);

    const onResize = () => recomputeLines();
    window.addEventListener("resize", onResize);

    return () => {
      el.removeEventListener("scroll", onScroll);
      ro.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, [recomputeLines]);

  const hasActiveFilters = hasActiveTaskFilters(storedFilters);

  const viewToggle = (
    <ToggleGroup type="single" value={focusView} onValueChange={handleFocusViewChange} aria-label={t('taskboard.flowViewAria')}>
      <ToggleGroupItem value="subfocus" aria-label={t('taskboard.subfocusViewAria')}>
        {t('taskboard.subfocus')}
      </ToggleGroupItem>
      <ToggleGroupItem value="flow" aria-label={t('taskboard.flowViewAria')}>
        {t('taskboard.flow')}
      </ToggleGroupItem>
      <ToggleGroupItem value="todolist" aria-label={t('taskboard.todolistViewAria')}>
        {t('taskboard.todolist')}
      </ToggleGroupItem>
    </ToggleGroup>
  );

  return (
    <React.Profiler id="TaskBoard" onRender={telemetryProfilerCallback}>
    <FocusModeOverlay>
    <div className="w-full h-full flex flex-col">
      {isFocusMode && (
        <FocusModeBar
          title={focusView === 'flow' ? t('taskboard.flowViewTitle') : focusView === 'subfocus' ? t('taskboard.subfocusViewTitle') : t('taskboard.todolistViewTitle')}
          rightContent={viewToggle}
          hasActiveFilters={hasActiveFilters}
          filterDropdownContent={
            <FilterControls
              filters={storedFilters}
              setFilters={handleFiltersChange}
              defaultFilters={defaultTaskBoardFilters}
            />
          }
        />
      )}
      {!isFocusMode && (
      <div className="mb-4 flex flex-col gap-2 shrink-0">
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="p-0 h-6 w-6"
            onClick={() => setIsFiltersCollapsed(!isFiltersCollapsed)}
          >
            {isFiltersCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </Button>
          <span className="text-sm font-medium text-muted-foreground cursor-pointer select-none" onClick={() => setIsFiltersCollapsed(!isFiltersCollapsed)}>
            {t('taskboard.filtersAndControls')}
          </span>
          {focusView === "todolist" && (
            <div className="flex items-center gap-1 ml-2">
              <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={expandAllParents}>
                <PlusCircle className="w-3.5 h-3.5 mr-1" /> {t('taskboard.expandAll')}
              </Button>
              <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={collapseAllParents}>
                <MinusCircle className="w-3.5 h-3.5 mr-1" /> {t('taskboard.collapseAll')}
              </Button>
            </div>
          )}
          <div className="ml-auto">
            {viewToggle}
          </div>
        </div>

        {!isFiltersCollapsed && (
          <div className="flex flex-wrap items-center gap-4 border rounded-lg p-3">
            <FilterControls
              filters={storedFilters}
              setFilters={handleFiltersChange}
              defaultFilters={defaultTaskBoardFilters}
            />
          </div>
        )}
      </div>
      )}

      {focusView === "subfocus" && (() => {
        const selectedParentId = path.length > 0 ? path[path.length - 1] : (focusedTaskId ?? null);
        const subfocusDepth = path.length > 0 ? path.length : 0;
        return (
          <SubfocusView
            tasks={tasks}
            map={map}
            selectedParentId={selectedParentId}
            depth={subfocusDepth}
            focusedTaskId={focusedTaskId}
            currentUserId={currentUserId}
            displayFilters={displayFilters}
            storedFilters={storedFilters}
            updateStatus={handleChangeStatus}
            updateDifficulty={updateDifficulty}
            updateCategory={updateCategory}
            updateTitle={(id, title) => updateTitle(id, title)}
            updateUser={handleUpdateUser}
            deleteTask={deleteTask}
            duplicateTaskStructure={duplicateTaskStructure}
            toggleUrgent={toggleUrgent}
            toggleImpact={toggleImpact}
            toggleMajorIncident={toggleMajorIncident}
            toggleSprintTarget={toggleSprintTarget}
            toggleDone={id => toggleDone(id)}
            toggleTimer={(id, userId) => toggleTimer(id, userId || currentUserId)}
            reparent={reparent}
            updateTerminationDate={updateTerminationDate}
            updateComment={updateComment}
            updateDurationInMinutes={updateDurationInMinutes}
            updatePrioritiesBulk={updatePrioritiesBulk}
            onFocusOnTask={handleFocusOnTaskInternal}
          />
        );
      })()}

      {focusView === "todolist" && (
        <TodolistView
          tasks={tasks}
          displayFilters={displayFilters}
          storedFilters={storedFilters}
          loadingFilters={loadingFilters}
          updateStatus={handleChangeStatus}
          updateDifficulty={updateDifficulty}
          updateCategory={updateCategory}
          updateTitle={updateTitle}
          updateComment={updateComment}
          updateTerminationDate={updateTerminationDate}
          updateDurationInMinutes={updateDurationInMinutes}
          updateUser={handleUpdateUser}
          deleteTask={deleteTask}
          duplicateTaskStructure={duplicateTaskStructure}
          toggleUrgent={toggleUrgent}
          toggleImpact={toggleImpact}
          toggleMajorIncident={toggleMajorIncident}
          toggleSprintTarget={toggleSprintTarget}
          toggleDone={handleToggleDone}
          toggleTimer={handleToggleTimer}
          createTask={createTask}
          onFocusOnTask={handleFocusOnTaskInternal}
          onRowClick={handleRowClick}
          highlightedTaskId={highlightedTaskId}
          forcedTaskIds={forcedFocusIds}
          scrollTodolistRowRef={scrollTodolistRowRef}
          expandedParents={expandedParents}
          onToggleExpand={handleToggleExpand}
          editTaskId={editTaskId}
          onEditModalOpenChange={handleEditModalOpenChange}
        />
      )}

      {focusView === "flow" && (
      <div className="relative flex-1 min-h-0">
        <div ref={containerRef} className="board-scroll flex pb-4 relative gap-6 flex-nowrap justify-start h-full overflow-x-auto max-sm:snap-x max-sm:snap-mandatory max-sm:gap-3">
          <svg className="pointer-events-none absolute top-0 left-0 w-full h-full" width={containerRef.current?.clientWidth || 0} height={containerRef.current?.clientHeight || 0} style={{ overflow: "visible" }}>
            {lines.map((l, i) => (
              <path key={i} d={`M ${l.x1} ${l.y1} C ${l.x1 + 40} ${l.y1}, ${l.x2 - 40} ${l.y2}, ${l.x2} ${l.y2}`} stroke="#f97316" strokeWidth="3" fill="none" />
            ))}
          </svg>

          {columns.map((col, i) => (
            <div key={i} className="relative">
              <Card className="w-[calc(100vw-1.5rem)] max-w-full sm:w-[22rem] snap-start shrink-0 overflow-hidden flex flex-col">
                <div className="flex items-center justify-between px-3 py-2 border-b shrink-0">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    {col.parentId === "search-results" ? (
                      <Filter className="h-4 w-4 text-muted-foreground" />
                    ) : i === 0 ? (
                      <FolderTree className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <CornerDownRight className="h-4 w-4 text-muted-foreground" />
                    )}
                    <span>
                      {col.parentId === "search-results"
                        ? t('taskboard.results')
                        : i === 0
                          ? t('taskboard.topTasks')
                          : map[col.parentId!]?.title || t('taskboard.subtasks')}
                    </span>
                  </div>
                  <Button size="sm" variant="secondary" onClick={() => handleAdd(i, "New task")}>
                    <Printer className="h-4 w-4 mr-1" />
                    {t('taskboard.print')}
                  </Button>
                </div>

                <div className="p-3 border-b shrink-0">
                  <div className="flex gap-2">
                    <Input
                      placeholder={i === 0 ? t('taskboard.placeholder.topTask') : t('taskboard.placeholder.subtask')}
                      onKeyDown={(e) => {
                        const target = e.target as HTMLInputElement;
                        if (e.key === "Enter" && target.value.trim()) {
                          handleAdd(i, target.value);
                          target.value = "";
                        }
                      }}
                    />
                    <Button
                      onClick={(e) => {
                        const input = (e.currentTarget.parentElement?.querySelector("input") as HTMLInputElement) || null;
                        const v = input?.value?.trim();
                        if (input && v) {
                          handleAdd(i, v);
                          input.value = "";
                        }
                      }}
                    >
                      <Plus className="h-4 w-4" />
                    </Button>
                  </div>
                </div>

                <div
                  className="flex-1 p-2 space-y-2 overflow-y-auto min-h-0"
                  onDragOver={(e) => {
                    e.preventDefault(); // unconditional — required for HTML5 DnD
                  }}
                  onDrop={(e) => {
                    const id = e.dataTransfer.getData("text/task-id");
                    if (!id) return;
                    const parentId = i === 0 ? null : col.parentId!;
                    if (parentId !== undefined) reparent(id, parentId);
                  }}
                >
                  {loadingFilters ? (
                    <div className="text-xs text-muted-foreground px-2 py-6">{t('taskboard.loadingFilters')}</div>
                  ) : (() => {
                    // Apply text search filter only if this is the search results column
                    let filteredItems = col.items;
                    if (col.parentId === "search-results" && displayFilters.searchText?.trim()) {
                      // The items in this column are already pre-filtered by the global search
                      // No need to re-apply aStarTextSearch here, just use the items as is.
                    } else if (col.parentId !== "search-results" && displayFilters.searchText?.trim()) {
                      // If it's not the search results column, and there's a search text,
                      // we should not show any items in the regular columns — except the
                      // forced-focus chain, which must remain visible after a jump.
                      filteredItems = filteredItems.filter(t => forcedFocusIds.has(t.id));
                    }

                    // Apply all other filters
                    const fullyFilteredItems = filteredItems.filter(task => {
                      // A forced jump must never be silent: keep the target and its
                      // ancestor chain visible even when filters would hide them.
                      if (forcedFocusIds.has(task.id)) {
                        return true;
                      }

                      // Apply user filter first
                      if (storedFilters.selectedUserId) {
                        if (storedFilters.selectedUserId === 'UNASSIGNED') {
                          // Show tasks with no userId or empty userId or 'unassigned' string
                          if (task.userId && task.userId !== 'unassigned') {
                            return false;
                          }
                        } else {
                          // When a user is selected, only show tasks assigned to that user
                          if (task.userId !== storedFilters.selectedUserId) {
                            return false;
                          }
                        }
                      }

                      // For subtasks, we want them to be visible when their parent task matches the filters
                      // Subtasks themselves don't have tags, so we only apply status filtering to them.
                      // A subtask that carries its own role link must still obey the role/circle
                      // filters; subtasks without one inherit their parent's visibility.
                      if (task.parentId) {
                        // For subtasks, we only apply the status filter.
                        if (displayFilters.status && Array.isArray(displayFilters.status) && displayFilters.status.length > 0 && !displayFilters.status.includes(task.triageStatus)) {
                          return false;
                        }
                        if (!subtaskMatchesRoleFilters(task, displayFilters, circleRoleIds)) {
                          return false;
                        }
                        // Subtasks pass all other filters (urgent, impact, etc.)
                        return true;
                      }

                      // Apply urgent filter
                      if (displayFilters.showUrgent && !task.urgent) {
                        return false;
                      }

                      // Apply impact filter
                      if (displayFilters.showImpact && !task.impact) {
                        return false;
                      }

                      // Apply major incident filter
                      if (displayFilters.showMajorIncident && !task.majorIncident) {
                        return false;
                      }

                      // Apply sprint target filter
                      if (displayFilters.showSprintTarget && !task.sprintTarget) {
                        return false;
                      }

                      // Apply role/circle link filters
                      if (!matchesRoleFilters(task, displayFilters, circleRoleIds)) {
                        return false;
                      }

                      // Apply difficulty filter
                      if (displayFilters.difficulty && Array.isArray(displayFilters.difficulty) && displayFilters.difficulty.length > 0 && !displayFilters.difficulty.includes(task.difficulty)) {
                        return false;
                      }

                      // Apply category filter
                      if (displayFilters.category && Array.isArray(displayFilters.category) && displayFilters.category.length > 0 && task.category && !displayFilters.category.includes(task.category)) {
                        return false;
                      }

                      // Apply status filter for top-level tasks
                      if (displayFilters.status && Array.isArray(displayFilters.status) && displayFilters.status.length > 0 && !displayFilters.status.includes(task.triageStatus)) {
                        return false;
                      }

                      // If we reach here, the task passes all active filters.
                      return true;
                    });

                    return fullyFilteredItems.length === 0 ? (
                      <div className="text-xs text-muted-foreground px-2 py-6">{t('taskboard.noItems')}</div>
                    ) : (
                      fullyFilteredItems.map((t) => (
                        <LazyCard
                          key={t.id}
                          preview={<div className="truncate">{t.title}</div>}
                          forceMount={forcedFocusIds.has(t.id)}
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData("text/task-id", t.id);
                            e.dataTransfer.effectAllowed = "move";
                          }}
                          onDragOver={(e) => {
                            e.preventDefault(); // unconditional — required for HTML5 DnD
                            e.dataTransfer.dropEffect = "move";
                          }}
                          onDrop={(e) => {
                            e.stopPropagation(); // prevent column drop from also firing
                            const dragId = e.dataTransfer.getData("text/task-id");
                            if (!dragId || dragId === t.id) return;
                            reparent(dragId, t.id);
                          }}
                        >
                          <TaskCard
                            ref={(el) => (cardRefs.current[t.id] = el)}
                            task={t}
                            subtaskTasks={(t.children || []).map(id => map[id]).filter((child): child is Task => !!child)}
                            tasksForModal={editTaskId === t.id ? tasks : EMPTY_TASKS}
                            onEditModalOpenChange={handleEditModalOpenChange}
                            columnIndex={i}
                            isSearchResult={col.parentId === "search-results"}
                            onActivate={handleCardActivate}
                            isActive={t.id === col.activeId}
                            isHighlighted={t.id === highlightedTaskId || t.id === col.activeId}
                            isTriageBoard={true}
                            updateStatus={handleChangeStatus}
                            updateDifficulty={updateDifficulty}
                            updateCategory={updateCategory}
                            updateTitle={handleCardUpdateTitle}
                            updateUser={handleUpdateUser}
                            deleteTask={deleteTask}
                            duplicateTaskStructure={duplicateTaskStructure}
                            toggleUrgent={toggleUrgent}
                            toggleImpact={toggleImpact}
                            toggleMajorIncident={toggleMajorIncident}
                            toggleSprintTarget={toggleSprintTarget}
                            toggleTimer={handleToggleTimer}
                            toggleDone={handleToggleDone}
                            reparent={reparent}
                            onToggleOpen={handleCardToggleOpen}
                            updateComment={updateComment}
                            updateTerminationDate={updateTerminationDate}
                            updateDurationInMinutes={updateDurationInMinutes}
                            hoverEnterDelayMs={HOVER_ENTER_DELAY_MS}
                          />
                        </LazyCard>
                      ))
                    );
                  })()}
                </div>
              </Card>
            </div>
          ))}
        </div>
      </div>
      )}
    </div >
    </FocusModeOverlay>
    </React.Profiler>
  );
};

const TaskBoard: React.FC<{ focusedTaskId?: string | null; onFocusOnTask?: (taskId: string) => void }> = ({ focusedTaskId, onFocusOnTask }) => {
  return (
    <FocusModeProvider viewId="focus">
      <TaskBoardInner focusedTaskId={focusedTaskId} onFocusOnTask={onFocusOnTask} />
    </FocusModeProvider>
  );
};

export default TaskBoard;