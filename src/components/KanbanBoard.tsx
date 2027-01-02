import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useTasks, Task, TriageStatus, Category } from "@/hooks/useTasks";
import { TaskCard } from "./TaskCard";
import { QuickAddTask } from "./QuickAddTask";
import { byId, cn } from "@/lib/utils";
import { eventBus } from "@/lib/events";
import { toast } from "sonner";
import { FilterControls, Filters } from "./FilterControls";
import { aStarTextSearch } from "@/lib/a-star-search";
import { loadFiltersFromSessionStorage } from "@/lib/filter-storage";
import { getDefaultFilters, validateFilters, matchesRoleFilters, hasActiveTaskFilters, subtaskMatchesRoleFilters } from "@/lib/filter-merge";
import { getCircleRoleIds } from "@/lib/role-path";
import { useCircles } from "@/hooks/useCircles";
import { sortTasks } from "@/utils/taskSorting";

import { useUserSettings } from "@/hooks/useUserSettings";
import { useViewNavigation, useViewDisplay } from "@/hooks/useView";
import { COMPACTNESS_ULTRA, COMPACTNESS_FULL } from "@/context/ViewContextDefinition";
import { HOVER_ENTER_DELAY_MS } from "@/lib/hover-constants";
import { ChevronDown, ChevronRight, Archive, Repeat, StopCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useSettingsContext } from "@/context/SettingsContext";
import { useAllTasks } from "@/hooks/useAllTasks";
import { groupExceptionsBySeries, isSeriesTemplate, nextOccurrenceDate, ruleSummary } from "@/lib/recurrence/engine";
import { useToday } from "@/hooks/useToday";
import { TaskEditorDialog } from "@/components/planner/TaskEditorDialog";

import { FocusModeBar } from "./planView/FocusModeBar";
import { FocusModeProvider } from "./FocusModeProvider";
import { FocusModeOverlay } from "./FocusModeOverlay";
import { useFocusMode } from "@/hooks/useFocusMode";

import { DndContext, DragOverlay, MouseSensor, TouchSensor, useSensor, useSensors, useDraggable, useDroppable, type DragStartEvent, type DragEndEvent } from "@dnd-kit/core";

type BoardCard =
  | { kind: "parent"; task: Task }
  | { kind: "child"; task: Task; parent: Task };

import { LazyCard } from "./LazyCard";

const STATUSES: TriageStatus[] = ["Backlog", "Ready", "WIP", "Blocked", "Done", "Dropped", "Archived"];
const EMPTY_TASKS: Task[] = [];

interface DraggableCardProps {
  id: string;
  children: React.ReactNode;
}

const DraggableCard: React.FC<DraggableCardProps> = ({ id, children }) => {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id });
  const style: React.CSSProperties = transform
    ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)`, touchAction: 'none' }
    : { touchAction: 'manipulation' };
  return (
    <div ref={setNodeRef} style={style} {...attributes} {...listeners} className={isDragging ? 'opacity-50' : ''}>
      {children}
    </div>
  );
};

function sameColumnCards(
  prevCards: BoardCard[],
  nextCards: BoardCard[],
  prevTasksById: Map<string, Task>,
  nextTasksById: Map<string, Task>,
): boolean {
  if (prevCards === nextCards) return true;
  if (prevCards.length !== nextCards.length) return false;
  for (let i = 0; i < prevCards.length; i += 1) {
    const prev = prevCards[i];
    const next = nextCards[i];
    if (prev.kind !== next.kind || prev.task !== next.task) return false;
    if (prev.kind === "child" && next.kind === "child" && prev.parent !== next.parent) return false;
    const prevChildren = prev.task.children || [];
    const nextChildren = next.task.children || [];
    if (prevChildren.length !== nextChildren.length) return false;
    for (let j = 0; j < prevChildren.length; j += 1) {
      if (prevChildren[j] !== nextChildren[j]) return false;
      if (prevTasksById.get(prevChildren[j]) !== nextTasksById.get(nextChildren[j])) return false;
    }
  }
  return true;
}


function areColumnPropsEqual(
  prev: React.ComponentProps<typeof Column>,
  next: React.ComponentProps<typeof Column>,
): boolean {
  if (prev.title !== next.title) return false;
  if (prev.isOver !== next.isOver) return false;
  if (prev.openParents !== next.openParents) return false;
  if (prev.highlightedTaskId !== next.highlightedTaskId) return false;
  if (prev.highlightedCardRef !== next.highlightedCardRef) return false;
  if (prev.wipLimit !== next.wipLimit) return false;
  if (prev.editTaskId !== next.editTaskId) return false;
  if (!sameColumnCards(prev.cards, next.cards, prev.tasksById, next.tasksById)) return false;

  const keys: (keyof React.ComponentProps<typeof Column>)[] = [
    "onChangeStatus",
    "onUpdateCategory",
    "onUpdateUser",
    "onToggleUrgent",
    "onToggleImpact",
    "onToggleMajorIncident",
    "onToggleSprintTarget",
    "onToggleDone",
    "onUpdateDifficulty",
    "onUpdateTitle",
    "onDelete",
    "duplicateTaskStructure",
    "onToggleParent",
    "onReparent",
    "onFocusOnTask",
    "updateTerminationDate",
    "updateDurationInMinutes",
    "updateComment",
    "onToggleTimer",
    "onArchive",
    "onEditModalOpenChange",
  ];
  for (const key of keys) {
    if (prev[key] !== next[key]) return false;
  }
  return true;
}

// Column renders a mixture of single cards and grouped children for expanded parents
// Wrapped in React.memo to only re-render when its specific cards/props change
const Column: React.FC<{
  title: TriageStatus;
  cards: BoardCard[];
  tasksById: Map<string, Task>;
  isOver?: boolean;
  onChangeStatus: (id: string, s: TriageStatus) => void;
  onUpdateCategory: (id: string, category: Category) => void;
  onUpdateUser: (id: string, userId: string | undefined) => void;
  onToggleUrgent: (id: string) => void;
  onToggleImpact: (id: string) => void;
  onToggleMajorIncident: (id: string) => void;
  onToggleSprintTarget: (id: string) => void;
  onToggleDone: (task: Task) => void;
  onUpdateDifficulty: (id: string, difficulty: 0.5 | 1 | 2 | 3 | 5 | 8) => void;
  onUpdateTitle: (id: string, title: string) => void;
  onDelete: (id: string) => void;
  duplicateTaskStructure: (taskId: string) => Promise<string | null>;
  openParents: Record<string, boolean>;
  onToggleParent: (id: string, toggleAll?: boolean) => void;
  onReparent: (id: string, parentId: string | null) => void;
  onFocusOnTask?: (taskId: string) => void;
  updateTerminationDate: (id: string, terminationDate: number | undefined) => void;
  updateDurationInMinutes: (id: string, durationInMinutes: number | undefined) => void;
  updateComment: (id: string, comment: string) => void;
  onToggleTimer: (id: string) => void;
  highlightedTaskId?: string | null;
  highlightedCardRef?: React.RefObject<HTMLDivElement | null>;
  onArchive?: (title: TriageStatus) => void;
  wipLimit?: number;
  editTaskId?: string | null;
  onEditModalOpenChange?: (taskId: string, open: boolean) => void;
}> = React.memo(({ title, cards, tasksById, isOver, onChangeStatus, onUpdateCategory, onUpdateUser, onToggleUrgent, onToggleImpact, onToggleMajorIncident, onToggleSprintTarget, onToggleDone, onUpdateDifficulty, onUpdateTitle, onDelete, duplicateTaskStructure, openParents, onToggleParent, onReparent, onFocusOnTask, updateTerminationDate, updateDurationInMinutes, updateComment, onToggleTimer, highlightedTaskId, highlightedCardRef, onArchive, wipLimit = 5, editTaskId, onEditModalOpenChange }) => {
  const { t } = useTranslation();
  const handleToggleParent = React.useCallback((id: string) => onToggleParent(id, true), [onToggleParent]);
  // Calculate total difficulty points for this column
  // Only count leaf tasks (tasks with no children) to avoid double-counting
  // Parent tasks and intermediate parents should not be counted
  const totalDifficulty = cards.reduce((sum, card) => {
    const task = card.task;
    const hasChildren = task.children && task.children.length > 0;
    
    if (!hasChildren) {
      return sum + (task.difficulty || 0);
    }
    return sum;
  }, 0);

  // Build render blocks: either a single ParentCard/ChildCard or a group block for open parent children
  type Block =
    | { type: "single"; node: React.ReactNode; key: string }
    | { type: "group"; key: string; parent: Task; children: Array<{ task: Task; parent: Task }> };

  const blocks: Block[] = [];
  const groupedChildren = new Map<string, Array<{ task: Task; parent: Task }>>();

  for (const c of cards) {
    if (c.kind === "parent") {
      const isHighlighted = highlightedTaskId === c.task.id;
      const subtaskTasks = (c.task.children || [])
        .map(id => tasksById.get(id))
        .filter((child): child is Task => !!child);
      const tasksForModal = editTaskId === c.task.id ? Array.from(tasksById.values()) : EMPTY_TASKS;
      blocks.push({
        type: "single",
        key: `p-${c.task.id}`,
        node: (
          <div ref={isHighlighted ? highlightedCardRef : undefined}>
            <TaskCard
              key={`p-${c.task.id}`}
              task={c.task}
              subtaskTasks={subtaskTasks}
              tasksForModal={tasksForModal}
              onEditModalOpenChange={onEditModalOpenChange}
              updateStatus={onChangeStatus}
              updateCategory={onUpdateCategory}
              updateUser={onUpdateUser}
              open={!!openParents[c.task.id]}
              onToggleOpen={handleToggleParent}
              toggleUrgent={onToggleUrgent}
              toggleImpact={onToggleImpact}
              toggleMajorIncident={onToggleMajorIncident}
              toggleSprintTarget={onToggleSprintTarget}
              updateDifficulty={onUpdateDifficulty}
              updateTitle={onUpdateTitle}
              deleteTask={onDelete}
              duplicateTaskStructure={duplicateTaskStructure}
              toggleDone={onToggleDone}
              toggleTimer={onToggleTimer}
              isTriageBoard={true}
              reparent={onReparent}
              disableReparenting
              onFocusOnTask={onFocusOnTask}
              updateTerminationDate={updateTerminationDate}
              updateDurationInMinutes={updateDurationInMinutes}
              updateComment={updateComment}
              isHighlighted={isHighlighted}
              hoverEnterDelayMs={HOVER_ENTER_DELAY_MS}
            />
          </div>
        ),
      });
    } else {
      // Only consider children if their parent is currently open; otherwise omit them entirely
      const pid = c.parent.id;
      if (!openParents[pid]) {
        continue;
      }
      const key = `${pid}-${title}`;
      if (!groupedChildren.has(key)) groupedChildren.set(key, []);
      groupedChildren.get(key)!.push({ task: c.task, parent: c.parent });
    }
  }

  // Interleave groups right after their parent card
  const finalBlocks: Block[] = [];
  const pendingGroups = new Map(groupedChildren);
  for (const b of blocks) {
    finalBlocks.push(b);
    const m = b.type === "single" ? /^p-(.+)$/.exec(b.key) : null;
    if (m) {
      const parentId = m[1];
      const groupKey = `${parentId}-${title}`;
      if (pendingGroups.has(groupKey)) {
        const children = pendingGroups.get(groupKey)!;
        const parent = children[0].parent;
        finalBlocks.push({
          type: "group",
          key: `g-${groupKey}`,
          parent,
          children,
        });
        pendingGroups.delete(groupKey);
      }
    }
  }
  // Groups whose parent isn't visible in this column are still shown at the top for visibility
  for (const [gkey, children] of pendingGroups) {
    finalBlocks.unshift({
      type: "group",
      key: `g-${gkey}`,
      parent: children[0].parent,
      children,
    });
  }

  const { setNodeRef, isOver: droppableIsOver } = useDroppable({ id: `column-${title}`, data: { type: 'column', status: title } });

  return (
    <Card
      data-column-status={title}
      className={`w-[calc(100vw-1.5rem)] max-w-full sm:w-[22rem] shrink-0 snap-start overflow-hidden flex flex-col transition-colors ${droppableIsOver || isOver ? 'ring-2 ring-primary/50' : ''}`}
    >
      <div className="px-3 py-2 border-b text-sm font-medium flex items-center justify-between shrink-0">
        <span>{title === "WIP" ? t('kanban.wipHeader', { n: wipLimit }) : t(`kanban.column.${title}`)}</span>
        <div className="flex items-center gap-2">
          {totalDifficulty > 0 && (
            <Badge variant="secondary" className="ml-2">
              {totalDifficulty} pts
            </Badge>
          )}
          {(title === "Done" || title === "Dropped") && cards.length > 0 && onArchive && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => onArchive(title)}
              title={t('kanban.archiveAllTitle', { n: cards.length, title: t(`kanban.column.${title}`) })}
            >
              <Archive className="h-3 w-3 mr-1" />
              {t('kanban.archiveCount', { n: cards.length })}
            </Button>
          )}
        </div>
      </div>
      <div ref={setNodeRef} className="board-scroll flex-1 p-2 space-y-2 overflow-y-auto min-h-0">
        {finalBlocks.length === 0 ? (
          <div className="text-xs text-muted-foreground px-2 py-6">{t('kanban.noTasks')}</div>
        ) : (
          finalBlocks.map((blk) =>
            blk.type === "single" ? (
               (() => {
                 const m = /^p-(.+)$/.exec(blk.key);
                 const taskId = m ? m[1] : undefined;
                 const previewTask = taskId ? tasksById.get(taskId) : undefined;
                 return taskId ? (
                   <DraggableCard key={blk.key} id={taskId}>
                     <LazyCard preview={previewTask ? <div className="truncate">{previewTask.title}</div> : undefined}>
                       {blk.node}
                     </LazyCard>
                   </DraggableCard>
                 ) : (
                   <LazyCard key={blk.key}>
                     {blk.node}
                   </LazyCard>
                 );
               })()
            ) : (
              <LazyCard
                key={blk.key}
                className="rounded-md border border-blue-300/60 bg-blue-50/50 dark:bg-blue-950/20 p-2 space-y-2"
              >
                <div className="text-xs font-medium text-blue-700 dark:text-blue-300 px-1">
                  {t('kanban.subtasksOf', { title: blk.parent.title })}
                </div>
                {blk.children.map(({ task, parent }) => {
                  const subtaskTasks = (task.children || [])
                    .map(id => tasksById.get(id))
                    .filter((child): child is Task => !!child);
                  const tasksForModal = editTaskId === task.id ? Array.from(tasksById.values()) : EMPTY_TASKS;
                  return (
                  <TaskCard
                    key={`gc-${task.id}`}
                    task={task}
                    subtaskTasks={subtaskTasks}
                    tasksForModal={tasksForModal}
                    onEditModalOpenChange={onEditModalOpenChange}
                    updateStatus={onChangeStatus}
                    updateCategory={onUpdateCategory}
                    updateUser={onUpdateUser}
                    toggleUrgent={onToggleUrgent}
                    toggleImpact={onToggleImpact}
                    toggleMajorIncident={onToggleMajorIncident}
                    toggleSprintTarget={onToggleSprintTarget}
                    updateDifficulty={onUpdateDifficulty}
                    updateTitle={onUpdateTitle}
                    deleteTask={onDelete}
                    duplicateTaskStructure={duplicateTaskStructure}
                    toggleDone={onToggleDone}
                    toggleTimer={onToggleTimer}
                    isTriageBoard={true}
                    reparent={onReparent}
                    disableReparenting
                    onFocusOnTask={onFocusOnTask}
                    updateTerminationDate={updateTerminationDate}
                    updateDurationInMinutes={updateDurationInMinutes}
                    updateComment={updateComment}
                    hoverEnterDelayMs={HOVER_ENTER_DELAY_MS}
                  />
                  );
                })}
              </LazyCard>
            ),
          )
        )}
      </div>
    </Card>
  );
}, areColumnPropsEqual);

const KanbanBoard: React.FC<{ onFocusOnTask?: (taskId: string) => void; highlightedTaskId?: string | null }> = ({ onFocusOnTask, highlightedTaskId }) => {
  return (
    <FocusModeProvider viewId="kanban">
      <KanbanBoardInner onFocusOnTask={onFocusOnTask} highlightedTaskId={highlightedTaskId} />
    </FocusModeProvider>
  );
};

const KanbanBoardInner: React.FC<{ onFocusOnTask?: (taskId: string) => void; highlightedTaskId?: string | null }> = ({ onFocusOnTask, highlightedTaskId }) => {
  const { t } = useTranslation();
  const { isFocusMode } = useFocusMode();
  const { tasks, updateStatus, createTask, toggleUrgent, toggleImpact, toggleMajorIncident, toggleSprintTarget, updateDifficulty, updateCategory, updateTitle, updateUser, deleteTask, duplicateTaskStructure, reparent, toggleDone, toggleTimer, updateTerminationDate, updateDurationInMinutes, updateComment, loadTasksByUser, reloadTasks, stopRecurrence } = useTasks();
  const tasksById = React.useMemo(() => new Map(tasks.map(t => [t.id, t])), [tasks]);
  const tasksRef = React.useRef(tasks);
  tasksRef.current = tasks;
  const [editTaskId, setEditTaskId] = React.useState<string | null>(null);
  const handleEditModalOpenChange = React.useCallback((taskId: string, open: boolean) => {
    setEditTaskId(prev => (open ? taskId : prev === taskId ? null : prev));
  }, []);
  const { userId: currentUserId } = useUserSettings();
  const { setFocusedTaskId } = useViewNavigation();
  const { settings } = useSettingsContext();
  const { circles } = useCircles();
  const [isLoadingTasks, setIsLoadingTasks] = React.useState(false);

  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: { distance: 8 },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 250,
        tolerance: { y: 5 },
      },
    })
  );

  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const { tasks: rawTasks } = useAllTasks({ includeRecurring: true });
  const today = useToday();
  const recurringSeries = React.useMemo(
    () => rawTasks.filter((task) =>
      isSeriesTemplate(task) &&
      !task.deletedAt &&
      task.triageStatus !== 'Dropped' &&
      task.triageStatus !== 'Archived',
    ),
    [rawTasks],
  );
  const exceptionsBySeries = React.useMemo(
    () => groupExceptionsBySeries(rawTasks),
    [rawTasks],
  );
  const [recurringEditTaskId, setRecurringEditTaskId] = React.useState<string | null>(null);
  const recurringEditTask = recurringEditTaskId
    ? rawTasks.find((task) => task.id === recurringEditTaskId) ?? null
    : null;

  const handleDragStart = React.useCallback((event: DragStartEvent) => {
    setActiveTaskId(String(event.active.id));
  }, []);

  const handleDragEnd = React.useCallback(async (event: DragEndEvent) => {
    setActiveTaskId(null);
    const { active, over } = event;
    if (!over) return;

    const taskId = String(active.id);
    const overId = String(over.id);

    const columnMatch = STATUSES.find(s => `column-${s}` === overId);
    if (columnMatch) {
      const result = await updateStatus(taskId, columnMatch);
      if (!result.success && result.reason) {
        toast.error(result.reason);
      }
    }
  }, [updateStatus]);

  // Stable callback references for Column props (prevents Column/TaskCard re-renders)
  const handleChangeStatus = React.useCallback(async (id: string, status: TriageStatus) => {
    const result = await updateStatus(id, status);
    if (!result.success && result.reason) {
      toast.error(result.reason);
    }
  }, [updateStatus]);

  const handleUpdateCategory = React.useCallback((id: string, category: Category) => {
    updateCategory(id, category);
  }, [updateCategory]);

  const handleUpdateUser = React.useCallback((id: string, userId: string | undefined) => {
    updateUser(id, userId === 'current-user' ? currentUserId : userId);
  }, [updateUser, currentUserId]);

  const handleToggleDone = React.useCallback((task: Task) => {
    toggleDone(task.id);
  }, [toggleDone]);

  // Archive dialog state
  const [archiveDialogOpen, setArchiveDialogOpen] = React.useState(false);
  const [archiveColumnTitle, setArchiveColumnTitle] = React.useState<TriageStatus | null>(null);
  const [archiveOnlyOldCards, setArchiveOnlyOldCards] = React.useState(false);

  // Local state to manage highlighting with auto-clear
  const [localHighlightedTaskId, setLocalHighlightedTaskId] = React.useState<string | null>(null);
  const highlightedCardRef = React.useRef<HTMLDivElement | null>(null);

  // When highlightedTaskId changes from props, set local state and auto-clear after delay
  React.useEffect(() => {
    if (highlightedTaskId) {
      setLocalHighlightedTaskId(highlightedTaskId);
      // Auto-clear the highlight after 3 seconds
      const timer = setTimeout(() => {
        setLocalHighlightedTaskId(null);
        setFocusedTaskId(null); // Clear global state too
      }, 3000);
      return () => clearTimeout(timer);
    }
  }, [highlightedTaskId, setFocusedTaskId]);

  // Scroll to highlighted card when it appears
  React.useEffect(() => {
    if (localHighlightedTaskId && highlightedCardRef.current) {
      highlightedCardRef.current.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
        inline: 'center'
      });
    }
  }, [localHighlightedTaskId]);

   // Separate stored filters (user preferences) from display filters (view-specific)
   // storedFilters: Original user preferences from localStorage (never modified by view)
   // displayFilters: Derived for rendering (may include view-specific defaults)
   const [storedFilters, setStoredFilters] = React.useState<Filters>(getDefaultFilters);
   const [loadingFilters, setLoadingFilters] = React.useState(true);
   const [initialLoadComplete, setInitialLoadComplete] = React.useState(false);
   const { cardCompactness } = useViewDisplay();
    const [isFiltersCollapsed, setIsFiltersCollapsed] = React.useState(false);
    const boardRef = React.useRef<HTMLDivElement | null>(null);
    const [activeColumn, setActiveColumn] = React.useState<TriageStatus>("Backlog");
    const activeColumnRef = React.useRef<TriageStatus>("Backlog");
    const scrollToColumn = React.useCallback((status: TriageStatus) => {
      const board = boardRef.current;
      const column = board?.querySelector<HTMLElement>(`[data-column-status="${status}"]`);
      if (!board || !column) return;
      activeColumnRef.current = status;
      setActiveColumn(status);
      const left = board.scrollLeft + column.getBoundingClientRect().left - board.getBoundingClientRect().left;
      board.scrollTo({ left, behavior: "smooth" });
    }, []);
    const handleBoardScroll = React.useCallback(() => {
      const board = boardRef.current;
      if (!board) return;
      const boardLeft = board.getBoundingClientRect().left;
      const columns = Array.from(board.querySelectorAll<HTMLElement>("[data-column-status]"));
      let closest: TriageStatus | null = null;
      let closestDistance = Infinity;
      for (const column of columns) {
        const distance = Math.abs(column.getBoundingClientRect().left - boardLeft);
        if (distance < closestDistance) {
          closestDistance = distance;
          closest = column.dataset.columnStatus as TriageStatus;
        }
      }
      if (closest && closest !== activeColumnRef.current) {
        activeColumnRef.current = closest;
        setActiveColumn(closest);
      }
    }, []);

    // Collapse filters by default when entering focus mode
    React.useEffect(() => {
        if (isFocusMode) {
            setIsFiltersCollapsed(true);
        }
    }, [isFocusMode]);
   
  const displayFilters = React.useMemo(() => {
    // KanbanBoard shows all statuses by default when status array is empty
    if (storedFilters.status.length === 0) {
      return {
        ...storedFilters,
        status: ["Backlog", "Ready", "WIP", "Blocked", "Done", "Dropped"] as TriageStatus[]
      };
    }
    return storedFilters;
  }, [storedFilters]);

  const circleRoleIds = React.useMemo(
    () => getCircleRoleIds(displayFilters.circleId, circles),
    [circles, displayFilters.circleId],
  );

  // Auto-collapse filters when switching to Ultra Compact mode
  // Auto-expand filters when switching to Full mode
  React.useEffect(() => {
    if (cardCompactness === COMPACTNESS_ULTRA) {
      setIsFiltersCollapsed(true);
    } else if (cardCompactness === COMPACTNESS_FULL) {
      setIsFiltersCollapsed(false);
    }
  }, [cardCompactness]);

  // Load filters on mount
  useEffect(() => {
    const loadFilters = async () => {
      try {
        const loaded = await loadFiltersFromSessionStorage();
        if (loaded) {
          const validated = validateFilters(loaded);
          setStoredFilters(validated);
        }
      } catch (error) {
        console.error("Error loading filters:", error);
      } finally {
        setLoadingFilters(false);
      }
    };

    loadFilters();
  }, []);

   // Server-side filtering: reload tasks when userId filter changes
   // This dramatically improves performance by fetching only relevant tasks from the database
   const prevUserIdRef = React.useRef<string | null | undefined>(undefined);
   useEffect(() => {
     // Skip on initial render (wait for filters to load from session storage)
     if (loadingFilters) return;

     // Only reload if userId actually changed (after initial load)
     if (prevUserIdRef.current === storedFilters.selectedUserId && initialLoadComplete) {
       return;
     }
     prevUserIdRef.current = storedFilters.selectedUserId;

     const loadFilteredTasks = async () => {
       setIsLoadingTasks(true);
       try {
         if (storedFilters.selectedUserId) {
           // Use server-side filtering for specific user
           await loadTasksByUser(storedFilters.selectedUserId);
         } else {
           // No user filter - reload all tasks
           await reloadTasks();
         }
       } catch (error) {
         console.error("Error loading filtered tasks:", error);
       } finally {
         setIsLoadingTasks(false);
         setInitialLoadComplete(true);
       }
     };

     loadFilteredTasks();
   }, [storedFilters.selectedUserId, loadingFilters, loadTasksByUser, reloadTasks, initialLoadComplete]);

  const map = React.useMemo(() => byId(tasks), [tasks]);
  const topTasks = React.useMemo(() => {
    let filtered = tasks.filter((t) => !t.parentId);

    // Note: Server-side filtering is now applied via loadTasksByUser.
    // Client-side filtering below is kept as a fallback for edge cases
    // and for filtering UNASSIGNED tasks (which need special handling)
    if (storedFilters.selectedUserId) {
      if (storedFilters.selectedUserId === 'UNASSIGNED') {
        // UNASSIGNED needs client-side filter since server returns tasks with no userId
        filtered = filtered.filter(t => !t.userId || t.userId === 'unassigned');
      }
      // For specific userId, server already filtered - no client filter needed
    }

    // Apply text search filter using A* algorithm
    if (displayFilters.searchText?.trim()) {
      const searchResults = aStarTextSearch(displayFilters.searchText, filtered.map(t => ({ id: t.id, title: t.title })));
      const matchingTaskIds = new Set(searchResults.filter(r => r.score >= 0.001).map(r => r.taskId));
      filtered = filtered.filter(t => matchingTaskIds.has(t.id));
    }

    if (displayFilters.showUrgent) filtered = filtered.filter(t => t.urgent);
    if (displayFilters.showImpact) filtered = filtered.filter(t => t.impact);
    if (displayFilters.showMajorIncident) filtered = filtered.filter(t => t.majorIncident);
    if (displayFilters.showSprintTarget) filtered = filtered.filter(t => t.sprintTarget);
    if (displayFilters.difficulty && Array.isArray(displayFilters.difficulty) && displayFilters.difficulty.length > 0) {
      filtered = filtered.filter(t => displayFilters.difficulty.includes(t.difficulty));
    }
    if (displayFilters.category && Array.isArray(displayFilters.category) && displayFilters.category.length > 0) {
      filtered = filtered.filter(t => !t.category || displayFilters.category.includes(t.category));
    }
    if (displayFilters.status && Array.isArray(displayFilters.status) && displayFilters.status.length > 0) {
      filtered = filtered.filter(t => displayFilters.status.includes(t.triageStatus));
    }
    if (displayFilters.roleId || circleRoleIds) {
      filtered = filtered.filter(t => matchesRoleFilters(t, displayFilters, circleRoleIds));
    }
    return filtered;
  }, [circleRoleIds, tasks, displayFilters, storedFilters.selectedUserId]);

  // Track which parents are expanded; default: collapsed (no children shown)
  const [openParents, setOpenParents] = React.useState<Record<string, boolean>>({});
  const toggleParent = React.useCallback((id: string, toggleAll = false) => {
    setOpenParents((p) => {
      const isOpen = !p[id];
      const newOpen = { ...p, [id]: isOpen };

      if (toggleAll) {
        const taskMap = new Map(tasksRef.current.map(t => [t.id, t]));
        const traverse = (taskId: string) => {
          const task = taskMap.get(taskId);
          if (task && task.children) {
            task.children.forEach((childId) => {
              newOpen[childId] = isOpen;
              traverse(childId);
            });
          }
        };
        traverse(id);
      }

      return newOpen;
    });
  }, []);

  // Force re-render when timer updates
  // Note: tasksChanged is already handled by useTasks() hook — no duplicate listener needed
  const [, setForceRender] = React.useState({});
  React.useEffect(() => {
    const onTimerToggled = () => {
      setForceRender({});
    };

    eventBus.subscribe("timerToggled", onTimerToggled);
    return () => {
      eventBus.unsubscribe("timerToggled", onTimerToggled);
    };
  }, []);

  // Build cards per column: parents always included in their status column.
  // Children are included ONLY if their parent is open (handled inside Column via openParents).
  const grouped = React.useMemo(() => {
    const acc: Record<TriageStatus, BoardCard[]> = {
      Backlog: [],
      Ready: [],
      WIP: [],
      Blocked: [],
      Done: [],
      Dropped: [],
      Archived: [],
    };

    for (const parent of topTasks) {
      const status = (parent.triageStatus || 'Backlog') as TriageStatus;
      if (acc[status]) {
        acc[status].push({ kind: "parent", task: parent });
      } else {
        // Fallback for completely unknown status, though 'Backlog' should cover it
        acc['Backlog'].push({ kind: "parent", task: parent });
      }
    }
    // Recursively find all children and add them to the dataset
    const getAllChildren = (task: Task) => {
      let children: Task[] = [];
      if (task.children) {
        for (const childId of task.children) {
          const child = map[childId];
          if (child) {
            children.push(child);
            children = children.concat(getAllChildren(child));
          }
        }
      }
      return children;
    };

    for (const parent of topTasks) {
      const allChildren = getAllChildren(parent);
      for (const child of allChildren) {
        // A child with its own role link must obey the role/circle filter;
        // children without one inherit their parent's visibility.
        if (!subtaskMatchesRoleFilters(child, displayFilters, circleRoleIds)) continue;
        const childStatus = (child.triageStatus || 'Backlog') as TriageStatus;
        if (acc[childStatus]) {
          acc[childStatus].push({ kind: "child", task: child, parent });
        } else {
          acc['Backlog'].push({ kind: "child", task: child, parent });
        }
      }
    }

    // Order: parents first, then children by priority (urgent, impact, deadline, recency)
    for (const s of STATUSES) {
      acc[s] = acc[s].sort((a, b) => {
        // Use the same sorting logic as TaskBoard.tsx for consistency
        const sortResult = sortTasks.kanban(a.task, b.task);
        if (sortResult !== 0) return sortResult;

        // If tasks are equal in priority, maintain parent-child ordering
        const at = a.kind === "parent" ? 0 : 1;
        const bt = b.kind === "parent" ? 0 : 1;
        if (at !== bt) return at - bt;
        return 0;
      });
    }

    return acc;
  }, [topTasks, map, displayFilters, circleRoleIds]); // Removed tasks as dependency as topTasks and map are derived from it

  // Archive handlers
  const handleArchiveClick = React.useCallback((columnTitle: TriageStatus) => {
    setArchiveColumnTitle(columnTitle);
    setArchiveOnlyOldCards(false);
    setArchiveDialogOpen(true);
  }, []);

  const handleConfirmArchive = () => {
    if (!archiveColumnTitle) return;

    const weeksComputation = settings.weeksComputation || 4;
    const cutoffDate = Date.now() - (weeksComputation * 7 * 24 * 60 * 60 * 1000);

    // Get all cards in the column
    const cardsToArchive = grouped[archiveColumnTitle];
    let archivedCount = 0;

    cardsToArchive.forEach((card) => {
      const task = card.task;
      const taskDate = task.terminationDate || task.createdAt;

      // If archiveOnlyOldCards is checked, only archive tasks older than weeksComputation
      if (!archiveOnlyOldCards || taskDate < cutoffDate) {
        updateStatus(task.id, "Archived");
        archivedCount++;
      }
    });

    setArchiveDialogOpen(false);
    setArchiveColumnTitle(null);

    // Show success message
    if (archivedCount > 0) {
      console.log(`Archived ${archivedCount} tasks from ${archiveColumnTitle}`);
    }
  };

  const handleCancelArchive = () => {
    setArchiveDialogOpen(false);
    setArchiveColumnTitle(null);
  };

  return (
    <FocusModeOverlay>
      <div className="flex flex-col h-full">
        {!isFocusMode && (
          <>
            <div className="mb-2 flex items-center justify-between sm:mb-0">
              <QuickAddTask
                userId={storedFilters.selectedUserId && storedFilters.selectedUserId !== 'UNASSIGNED' ? storedFilters.selectedUserId : undefined}
                onCreatedFromTemplate={onFocusOnTask}
                className="max-w-md sm:mb-4"
              />
            </div>

            <div className="relative mb-2 flex flex-col gap-2 sm:mb-4">
              <div className="relative z-30 flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  className="p-0 h-6 w-6"
                  onClick={() => setIsFiltersCollapsed(!isFiltersCollapsed)}
                >
                  {isFiltersCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                </Button>
                <span className="text-sm font-medium text-muted-foreground cursor-pointer select-none" onClick={() => setIsFiltersCollapsed(!isFiltersCollapsed)}>
                  {t('kanban.filtersAndControls')}
                </span>
              </div>

              {!isFiltersCollapsed && (
                <>
                  {/* On phones the opened filters float above the board instead of
                      shrinking the columns to near-zero height. */}
                  <div
                    className="fixed inset-0 z-20 bg-background/30 min-[900px]:hidden"
                    aria-hidden="true"
                    onClick={() => setIsFiltersCollapsed(true)}
                  />
                  <div className="relative z-30 flex flex-wrap items-center gap-4 rounded-lg border bg-background p-3 max-[899px]:absolute max-[899px]:inset-x-0 max-[899px]:top-full max-[899px]:mt-1 max-[899px]:max-h-[60dvh] max-[899px]:overflow-y-auto max-[899px]:shadow-lg min-[900px]:static">
                    <FilterControls
                      filters={storedFilters}
                      setFilters={setStoredFilters}
                      defaultFilters={{
                        ...getDefaultFilters(),
                        status: ["Backlog", "Ready", "WIP", "Blocked", "Done", "Dropped"]
                      }}
                    />
                  </div>
                </>
              )}
            </div>
          </>
        )}

        {isFocusMode && (
          <FocusModeBar
            title={t('kanban.boardTitle')}
            leftContent={
              <QuickAddTask
                userId={storedFilters.selectedUserId && storedFilters.selectedUserId !== 'UNASSIGNED' ? storedFilters.selectedUserId : undefined}
                onCreatedFromTemplate={onFocusOnTask}
                className="w-64 sm:w-80"
              />
            }
            hasActiveFilters={hasActiveTaskFilters(storedFilters)}
            filterDropdownContent={
              <FilterControls
                filters={storedFilters}
                setFilters={setStoredFilters}
                defaultFilters={{
                  ...getDefaultFilters(),
                  status: ["Backlog", "Ready", "WIP", "Blocked", "Done", "Dropped"]
                }}
              />
            }
          />
        )}

        {loadingFilters ? (
          <div className="mb-4 flex items-center gap-2 text-sm text-muted-foreground">
            <div className="animate-spin h-4 w-4 border-2 border-primary border-t-transparent rounded-full" />
            {t('kanban.loadingFilters')}
          </div>
        ) : !initialLoadComplete ? (
          <div className="mb-4 flex items-center gap-2 text-sm text-muted-foreground">
            <div className="animate-spin h-4 w-4 border-2 border-primary border-t-transparent rounded-full" />
            {t('kanban.applyingFilters')}
          </div>
        ) : (
          <>
            {isLoadingTasks && (
              <div className="mb-4 flex items-center gap-2 text-sm text-muted-foreground">
                <div className="animate-spin h-4 w-4 border-2 border-primary border-t-transparent rounded-full" />
                {t('kanban.loadingTasks')}
              </div>
            )}
            <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
            <div
              className="mb-2 flex items-center gap-1.5 overflow-x-auto pb-1 min-[900px]:hidden"
              role="tablist"
              aria-label={t('kanban.boardTitle')}
            >
              {STATUSES.map((s) => {
                const count = grouped[s].filter((card) => card.kind === "parent" || openParents[card.parent.id]).length;
                const isActive = activeColumn === s;
                return (
                  <button
                    key={s}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => scrollToColumn(s)}
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-2 text-xs font-medium transition-colors",
                      isActive
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-card text-muted-foreground",
                    )}
                  >
                    {t(`kanban.column.${s}`)}
                    <span className={cn(
                      "rounded-full px-1.5 text-[10px] tabular-nums",
                      isActive ? "bg-primary-foreground/20" : "bg-muted",
                    )}>
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
            <div
              ref={boardRef}
              onScroll={handleBoardScroll}
              className="board-scroll flex gap-4 pb-4 overflow-x-auto flex-1 min-h-0 max-sm:snap-x max-sm:snap-mandatory max-sm:gap-3"
            >
              {STATUSES.map((s) => (
                <Column
                  key={s}
                  title={s}
                  cards={grouped[s]}
                  tasksById={tasksById}
                  editTaskId={editTaskId}
                  onEditModalOpenChange={handleEditModalOpenChange}
                  onChangeStatus={handleChangeStatus}
                  onUpdateCategory={handleUpdateCategory}
                  onUpdateUser={handleUpdateUser}
                  onToggleUrgent={toggleUrgent}
                  onToggleImpact={toggleImpact}
                  onToggleMajorIncident={toggleMajorIncident}
                  onToggleSprintTarget={toggleSprintTarget}
                  onToggleDone={handleToggleDone}
                  onUpdateDifficulty={updateDifficulty}
                  onUpdateTitle={updateTitle}
                  onDelete={deleteTask}
                  duplicateTaskStructure={duplicateTaskStructure}
                  openParents={openParents}
                  onToggleParent={toggleParent}
                  onReparent={reparent}
                  onFocusOnTask={onFocusOnTask}
                  onToggleTimer={toggleTimer}
                  updateTerminationDate={updateTerminationDate}
                  updateDurationInMinutes={updateDurationInMinutes}
                  updateComment={updateComment}
                  highlightedTaskId={localHighlightedTaskId}
                  highlightedCardRef={highlightedCardRef}
                  onArchive={handleArchiveClick}
                  wipLimit={settings.wipLimitPerUser}
                />
              ))}
              {recurringSeries.length > 0 && (
                <section className="flex w-64 shrink-0 flex-col rounded-lg border bg-muted/20 p-2" aria-label={t('planner.recurring')}>
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {t('planner.recurring')}
                    </h3>
                    <Badge variant="secondary">{recurringSeries.length}</Badge>
                  </div>
                  <div className="space-y-1.5 overflow-y-auto">
                    {recurringSeries.map((series) => (
                      <div
                        key={series.id}
                        className="cursor-pointer rounded-md border bg-card p-2 text-sm"
                        onDoubleClick={() => setRecurringEditTaskId(series.id)}
                        title="Double-click to edit"
                      >
                        <div className="flex items-start gap-1.5">
                          <Repeat className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium">{series.title}</p>
                            <p className="truncate text-[10px] text-muted-foreground">
                              {ruleSummary(series.recurrence)}
                            </p>
                            <p className="text-[10px] text-muted-foreground">
                              {t('planner.nextOccurrence')}: {nextOccurrenceDate(series, today, exceptionsBySeries.get(series.id) ?? []) ?? '—'}
                            </p>
                          </div>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="mt-1 h-6 w-full gap-1 text-[10px]"
                          onClick={() => {
                            void stopRecurrence(series.id).then(() => toast.success(t('planner.stopRepeating')));
                          }}
                        >
                          <StopCircle className="h-3 w-3" />
                          {t('planner.stopRepeating')}
                        </Button>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
            <DragOverlay dropAnimation={null}>
              {activeTaskId ? (
                <div className="opacity-80 rotate-2 pointer-events-none">
                  <div className="bg-card border rounded-lg shadow-lg p-2 max-w-xs">
                    {(() => {
                      const task = tasks.find(t => t.id === activeTaskId);
                      return task ? <span className="text-sm font-medium truncate block">{task.title}</span> : null;
                    })()}
                  </div>
                </div>
              ) : null}
            </DragOverlay>
            </DndContext>
          </>
        )}

        {/* Archive Confirmation Dialog */}
        <Dialog open={archiveDialogOpen} onOpenChange={setArchiveDialogOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('kanban.archiveDialogTitle')}</DialogTitle>
              <DialogDescription>
                {t('kanban.archiveDialogDescription', { column: archiveColumnTitle ? t(`kanban.column.${archiveColumnTitle}`) : '' })}
                {grouped[archiveColumnTitle || "Done"]?.length > 0 && (
                  <span className="block mt-2">
                    {t('kanban.archiveCountDescription', { n: grouped[archiveColumnTitle || "Done"].length })}
                  </span>
                )}
              </DialogDescription>
            </DialogHeader>
            <div className="py-4">
              <div className="flex items-center space-x-2">
                <Checkbox
                  id="archive-old-only"
                  checked={archiveOnlyOldCards}
                  onCheckedChange={(checked) => setArchiveOnlyOldCards(!!checked)}
                />
                <Label htmlFor="archive-old-only">
                  {t('kanban.archiveOldOnly', { n: settings.weeksComputation || 4 })}
                </Label>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={handleCancelArchive}>
                {t('common.cancel')}
              </Button>
              <Button onClick={handleConfirmArchive} variant="default">
                {t('kanban.archive')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <TaskEditorDialog
          task={recurringEditTask}
          open={Boolean(recurringEditTask)}
          onOpenChange={(open) => {
            if (!open) setRecurringEditTaskId(null);
          }}
          defaultTab="card"
          onDelete={(task) => {
            setRecurringEditTaskId(null);
            void stopRecurrence(task.id);
          }}
          onDuplicate={(task) => {
            setRecurringEditTaskId(null);
            void duplicateTaskStructure(task.id);
          }}
        />
      </div>
    </FocusModeOverlay>
  );
};

export default KanbanBoard;
