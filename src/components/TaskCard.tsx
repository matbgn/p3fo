import React from "react";
import { useTranslation } from 'react-i18next';
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { GripVertical, Folder, AlertTriangle, CircleDot, Trash2, Clock2, Play, Pause, ChevronDown, ChevronRight, Flame, FileText, CalendarIcon, User, Crosshair, Vote as VoteIcon } from "lucide-react";
import { TaskStatusSelect } from "./TaskStatusSelect";
import { useTasks, Task, Category, TriageStatus } from "@/hooks/useTasks";
import { Badge } from "@/components/ui/badge";
import { eventBus } from "@/lib/events";
import { LinkedVoteButton } from "@/components/voting/LinkedVoteButton";
import { CreateLinkedVoteDialog } from "@/components/voting/CreateLinkedVoteDialog";
import { createVote, loadVotes, useLinkedVotes } from "@/hooks/useVotes";
import { TimeSheetDialog } from "./TimeSheetDialog";
import { Timer } from "@/features/timer/components/Timer";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CategorySelect } from "./CategorySelect";
import { RoleLinkBadge } from "./RoleLinkBadge";
import { Temporal } from '@js-temporal/polyfill';
import { cn } from '@/lib/utils';
import { formatDuration } from '@/lib/format-utils';
import { canUserToggleTaskTimer } from "@/utils/task-timer-ownership";
import { UserSelector } from "./UserSelector";
import { useUserSettings } from "@/hooks/useUserSettings";
import { useViewDisplay } from "@/hooks/useView";
import { COMPACTNESS_ULTRA, COMPACTNESS_COMPACT, COMPACTNESS_FULL } from "@/context/ViewContextDefinition";
import { TaskEditModal } from "./TaskEditModal";
import { useCardAging } from "@/hooks/useCardAging";
import { AgingDecorations } from "@/components/AgingOverlays";
import { LiveTimeBadge, EditableTitle, DIFFICULTY_OPTIONS, getDifficultyColor, DifficultyBadge } from "./SharedTaskControls";
import { SubtaskProgress } from "./SubtaskProgress";
import { taskColorBar } from "@/lib/planner/colors";
import { effectiveDueDate } from "@/lib/task-conversions";

interface TaskCardProps {
  task: Task;
  tasks?: Task[];
  subtaskTasks?: Task[];
  tasksForModal?: Task[];
  onEditModalOpenChange?: (taskId: string, open: boolean) => void;
  columnIndex?: number;
  isSearchResult?: boolean;
  updateStatus: (id: string, status: TriageStatus) => void;
  updateDifficulty: (id: string, difficulty: 0.5 | 1 | 2 | 3 | 5 | 8) => void;
  updateCategory: (id: string, category: Category) => void;
  updateTitle: (id: string, title: string) => void;
  updateComment: (id: string, comment: string) => void;
  updateTerminationDate: (id: string, terminationDate: number | undefined, dueTime?: string | null) => void;
  updateDurationInMinutes: (id: string, durationInMinutes: number | undefined) => void;
  updateUser: (id: string, userId: string | undefined) => void;
  deleteTask: (id: string) => void;
  duplicateTaskStructure: (id: string) => void;
  toggleUrgent: (id: string) => void;
  toggleImpact: (id: string) => void;
  toggleMajorIncident: (id: string) => void;
  toggleSprintTarget: (id: string) => void;
  toggleDone: (task: Task) => void;
  toggleTimer: (id: string, currentUserId?: string) => void;
  reparent: (id: string, parentId: string | null) => void;
  onActivate?: (id: string, columnIndex?: number, isSearchResult?: boolean) => void;
  isActive?: boolean;
  isHighlighted?: boolean; // Added for search result highlighting
  isTriageBoard?: boolean;
  open?: boolean;
  onToggleOpen?: (id: string, toggleAll?: boolean) => void;
  onFocusOnTask?: (taskId: string) => void;
  disableReparenting?: boolean; // New prop to disable reparenting on drop
  hoverEnterDelayMs?: number; // Delay (ms) before hover controls appear on enter
}

const sameTaskList = (a?: Task[], b?: Task[]): boolean => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const EMPTY_TASKS: Task[] = [];


function areTaskCardPropsEqual(prev: TaskCardProps, next: TaskCardProps): boolean {
  if (prev.task !== next.task) return false;
  if (prev.isActive !== next.isActive) return false;
  if (prev.isHighlighted !== next.isHighlighted) return false;
  if (prev.isTriageBoard !== next.isTriageBoard) return false;
  if (prev.open !== next.open) return false;
  if (prev.disableReparenting !== next.disableReparenting) return false;
  if (prev.hoverEnterDelayMs !== next.hoverEnterDelayMs) return false;
  if (prev.columnIndex !== next.columnIndex) return false;
  if (prev.isSearchResult !== next.isSearchResult) return false;
  if (!sameTaskList(prev.subtaskTasks, next.subtaskTasks)) return false;
  if (prev.tasksForModal !== next.tasksForModal) return false;
  if (prev.onEditModalOpenChange !== next.onEditModalOpenChange) return false;
  if (prev.subtaskTasks === undefined && next.subtaskTasks === undefined && !sameTaskList(prev.tasks, next.tasks)) return false;
  if (prev.tasksForModal === undefined && next.tasksForModal === undefined && !sameTaskList(prev.tasks, next.tasks)) return false;

  const functionKeys: (keyof TaskCardProps)[] = [
    'updateStatus',
    'updateDifficulty',
    'updateCategory',
    'updateTitle',
    'updateComment',
    'updateTerminationDate',
    'updateDurationInMinutes',
    'updateUser',
    'deleteTask',
    'duplicateTaskStructure',
    'toggleUrgent',
    'toggleImpact',
    'toggleMajorIncident',
    'toggleSprintTarget',
    'toggleDone',
    'toggleTimer',
    'reparent',
    'onActivate',
    'onToggleOpen',
    'onFocusOnTask',
  ];
  for (const key of functionKeys) {
    if (prev[key] !== next[key]) return false;
  }
  return true;
}

const TaskCardInner = React.forwardRef<HTMLDivElement, TaskCardProps>((
  {
    task,
    tasks,
    subtaskTasks,
    tasksForModal,
    onEditModalOpenChange,
    columnIndex,
    isSearchResult,
    updateStatus,
    updateDifficulty,
    updateCategory,
    updateTitle,
    updateUser,
    deleteTask,
    duplicateTaskStructure,
    toggleUrgent,
    toggleImpact,
    toggleMajorIncident,
    toggleSprintTarget,
    toggleDone,
    toggleTimer,
    reparent,
    onActivate,
    isActive,
    isHighlighted,
    isTriageBoard,
    open,
    onToggleOpen,
    onFocusOnTask,
    updateComment,
    updateTerminationDate,
    updateDurationInMinutes,
    disableReparenting,
    hoverEnterDelayMs,
  },
  ref
) => {
  const { t } = useTranslation();
  // Done tasks may carry their completion time in the legacy terminationDate;
  // convertEntitiesToTasks maps that to completedAt, so do not show it as due.
  const effectiveDue = effectiveDueDate(task);
  const [isHovered, setIsHovered] = React.useState(false);
  const [isHoverPinned, setIsHoverPinned] = React.useState(false);
  const hoverTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const rootRef = React.useRef<HTMLDivElement | null>(null);

  // Track open dropdowns so hover-gated controls stay mounted while a
  // portaled Select/Popover is open (prevents the card from collapsing
  // when the pointer moves into the portaled dropdown content).
  const [isAnyDropdownOpen, setIsAnyDropdownOpen] = React.useState(false);
  const openDropdownCountRef = React.useRef(0);
  // True while the pointer is physically over the card element.
  const pointerOverCardRef = React.useRef(false);

  const handleDropdownOpenChange = React.useCallback((open: boolean) => {
    if (open) {
      openDropdownCountRef.current += 1;
      setIsAnyDropdownOpen(true);
    } else {
      openDropdownCountRef.current = Math.max(0, openDropdownCountRef.current - 1);
      const stillOpen = openDropdownCountRef.current > 0;
      setIsAnyDropdownOpen(stillOpen);
      // When the last dropdown closes and the pointer is no longer over the
      // card, clear hover so the controls collapse again.
      if (!stillOpen && !pointerOverCardRef.current) {
        setIsHovered(false);
      }
    }
  }, []);

  const handleMouseEnter = React.useCallback(() => {
    pointerOverCardRef.current = true;
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    if (hoverEnterDelayMs && hoverEnterDelayMs > 0) {
      hoverTimeoutRef.current = setTimeout(() => {
        hoverTimeoutRef.current = null;
        if (!pointerOverCardRef.current) return;
        setIsHovered(true);
      }, hoverEnterDelayMs);
    } else {
      setIsHovered(true);
    }
  }, [hoverEnterDelayMs]);

  const handleMouseLeave = React.useCallback(() => {
    pointerOverCardRef.current = false;
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    hoverTimeoutRef.current = setTimeout(() => {
      hoverTimeoutRef.current = null;
      // Keep controls mounted while a dropdown is open so the user can
      // interact with portaled content without the card collapsing.
      if (openDropdownCountRef.current > 0) return;
      setIsHovered(false);
    }, 300);
  }, []);
  React.useEffect(() => {
    return () => {
      if (hoverTimeoutRef.current) {
        clearTimeout(hoverTimeoutRef.current);
      }
    };
  }, []);
  const [isTimeSheetOpen, setIsTimeSheetOpen] = React.useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = React.useState(false); // New state for full edit modal
  const [editModalDefaultTab, setEditModalDefaultTab] = React.useState<'card' | 'details'>('details');
  React.useLayoutEffect(() => {
    onEditModalOpenChange?.(task.id, isEditModalOpen);
  }, [isEditModalOpen, task.id, onEditModalOpenChange]);
  const { userSettings, userId: currentUserId } = useUserSettings();
  const votes = useLinkedVotes(task.linkedVoteIds);

  const [linkedVoteDialogOpen, setLinkedVoteDialogOpen] = React.useState(false);

  React.useEffect(() => {
    if (task.linkedVoteIds && task.linkedVoteIds.length > 0) {
      loadVotes();
    }
  }, [task.linkedVoteIds]);
  const { cardCompactness } = useViewDisplay();
  const aging = useCardAging(task);

  const isUltraCompact = cardCompactness === COMPACTNESS_ULTRA;
  const isCompact = cardCompactness === COMPACTNESS_COMPACT;
  const isFull = cardCompactness === COMPACTNESS_FULL;
  const colorBar = taskColorBar(task.color);

  // Keep hover-gated controls mounted while any portaled dropdown is open
  // so the card does not collapse when the pointer moves into the dropdown.
  const showHoverControls = isHovered || isAnyDropdownOpen || isHoverPinned;
  // The primary row (time badge, timer, date, edit) stays visible on every
  // device so the card has the same grouped rhythm on phone and desktop.
  const showPrimaryControls = true;

  React.useEffect(() => {
    if (!isHoverPinned || isAnyDropdownOpen) return;
    const handlePointerDownOutside = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setIsHoverPinned(false);
    };
    document.addEventListener("pointerdown", handlePointerDownOutside);
    return () => document.removeEventListener("pointerdown", handlePointerDownOutside);
  }, [isHoverPinned, isAnyDropdownOpen]);

  const setCardRef = React.useCallback((node: HTMLDivElement | null) => {
    rootRef.current = node;
    if (typeof ref === "function") {
      ref(node);
    } else if (ref) {
      ref.current = node;
    }
  }, [ref]);

  const openEditModal = React.useCallback((tab: 'card' | 'details') => {
    setEditModalDefaultTab(tab);
    setIsEditModalOpen(true);
  }, []);

  const handleCardDoubleClick = (e: React.MouseEvent) => {
    // Prevent opening if clicking on interactive elements that might bubble up
    // (Though most should handle their own stopPropagation)
    if (e.defaultPrevented) return;

    openEditModal('details');
  };

  const handleCardClick = React.useCallback(() => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    setIsHoverPinned(true);
    setIsHovered(true);
    onActivate?.(task.id, columnIndex, isSearchResult);
  }, [onActivate, task.id, columnIndex, isSearchResult]);

  const hasSubtasks = !!task.children && task.children.length > 0;
  // Parent cards render aggregate time/difficulty over all descendants. The
  // memo comparator only sees direct children, so keep the tasks subscription
  // for parents to refresh aggregates when a deeper descendant changes.
  const { calculateTotalTime, calculateTotalDifficulty, updateLinkedVoteIds } = useTasks({ subscribe: hasSubtasks });
  const effectiveSubtaskTasks = subtaskTasks ?? tasks ?? EMPTY_TASKS;
  const effectiveModalTasks = tasksForModal ?? tasks ?? EMPTY_TASKS;
  const canHaveTimer = !hasSubtasks; // Only tasks without children can have timers

  const taskTimerRunning = task.timer?.some(e => !e.endTime);
  const canTrackTask = canUserToggleTaskTimer(task, currentUserId);
  const trackDisabledReason = canTrackTask ? undefined : 'Assigned to another user';
  const totalDifficulty = hasSubtasks ? calculateTotalDifficulty(task.id) : task.difficulty || 0;
  const totalTime = hasSubtasks ? calculateTotalTime(task.id) : (task.timer || []).reduce((acc, entry) => {
    if (entry.endTime) {
      return acc + (entry.endTime - entry.startTime);
    }
    return acc;
  }, 0);

  const handleToggleDoneSmart = React.useCallback(
    (task: Task) => {
      toggleDone(task);
    },
    [toggleDone],
  );

  const handleUserChange = React.useCallback((selectedId: string | undefined) => {
    updateUser(task.id, selectedId === 'current-user' ? currentUserId : selectedId);
  }, [updateUser, task.id, currentUserId]);

  const handleStatusChange = React.useCallback((status: TriageStatus) => {
    updateStatus(task.id, status);
  }, [updateStatus, task.id]);

  const handleCategoryChange = React.useCallback((category: Category | "none" | undefined) => {
    updateCategory(task.id, category === "none" ? undefined : category);
  }, [updateCategory, task.id]);

  const handleNavigateToVote = React.useCallback((voteId: string) => {
    const vote = votes.find((v) => v.id === voteId);
    if (vote?.slug) {
      window.open(`${window.location.origin}/v/${vote.slug}`, "_blank");
    }
  }, [votes]);

  const handleCreateLinkedVote = React.useCallback(() => {
    setLinkedVoteDialogOpen(true);
  }, []);

  const handleCloseEditModal = React.useCallback(() => {
    setIsEditModalOpen(false);
  }, []);

  // Listen for openTimeSheet events from the timetable
  React.useEffect(() => {
    const handleOpenTimeSheet = (event: CustomEvent) => {
      console.log('Received openTimeSheet event:', event.detail);
      if (event.detail.taskId === task.id) {
        console.log('Opening TimeSheet for task:', task.id);
        setIsTimeSheetOpen(true);
        // Store the entry index to scroll to it when the TimeSheet opens
        if (event.detail.entryIndex !== undefined) {
          // We'll use a global variable to pass this information to TimeSheet
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (window as any).scrollToTimeEntryIndex = event.detail.entryIndex;
        }
      }
    };

    window.addEventListener('openTimeSheet', handleOpenTimeSheet as EventListener);
    return () => {
      window.removeEventListener('openTimeSheet', handleOpenTimeSheet as EventListener);
    };
  }, [task.id]);

  return (
    <Card
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      ref={setCardRef}
      className={cn(
        `relative overflow-hidden mb-2 transition-all duration-200 hover:shadow-md ${isActive ? "ring-2 ring-primary" : ""} ${isHighlighted ? "ring-2 ring-yellow-400 bg-yellow-50 dark:bg-yellow-900/20" : ""}`,
        isUltraCompact ? "p-2" : "p-3",
        aging.className
      )}
      onClick={handleCardClick}
      onDoubleClick={handleCardDoubleClick}
      draggable={!disableReparenting}
      onDragStart={disableReparenting ? undefined : (e) => {
        e.dataTransfer.setData("text/task-id", task.id);
        e.dataTransfer.effectAllowed = "move";
      }}
      onDragOver={disableReparenting ? undefined : (e) => {
        if (e.dataTransfer.types.includes("text/task-id")) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
        }
      }}
      onDrop={disableReparenting ? undefined : (e) => {
        const dragId = e.dataTransfer.getData("text/task-id");
        if (!dragId || dragId === task.id) return;
        e.preventDefault();
        e.stopPropagation();
        reparent(dragId, task.id);
      }}
      data-active-card={isActive ? "true" : undefined}
      data-tour="task-card"
    >
      {colorBar && (
        <span
          className="absolute inset-y-0 left-0 w-1"
          style={{ backgroundColor: colorBar }}
          aria-hidden
        />
      )}
      <AgingDecorations level={aging.level} />
      <div
        className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1"
      >
         <div className={`flex min-w-0 justify-start gap-1 transition-opacity duration-200 ${isUltraCompact ? (showPrimaryControls ? 'opacity-100' : 'opacity-0') : 'opacity-100'}`}>
            {(isUltraCompact ? showPrimaryControls : true) && (
             <>
               <div className="flex gap-1 items-center">
                 <LiveTimeBadge
                   task={task}
                   totalTime={hasSubtasks ? totalTime : undefined}
                   ariaLabel={t('task.openInFocusView')}
                   onClick={() => {
                     if (onFocusOnTask) {
                       onFocusOnTask(task.id);
                     }
                   }}
                 />
               </div>
               <div className="text-muted-foreground">/</div>
               {hasSubtasks ? (
                 <DifficultyBadge difficulty={totalDifficulty} />
               ) : (
                  <Select value={task.difficulty?.toString() || "1"} onValueChange={(v) => updateDifficulty(task.id, parseFloat(v) as 0.5 | 1 | 2 | 3 | 5 | 8)} onOpenChange={handleDropdownOpenChange}>
                   <SelectTrigger className="h-6 w-14 p-0 text-xs sm:w-16 touch-target">
                     <SelectValue>
                       {task.difficulty ? (
                         <div className="flex items-center">
                           <div className={`w-3 h-3 rounded-full ${getDifficultyColor(task.difficulty)} mr-2`} />
                           <span>{task.difficulty}</span>
                         </div>
                       ) : (
                         <div className="flex items-center">
                           <div className={`w-3 h-3 rounded-full ${getDifficultyColor(1)} mr-2`} />
                           <span>1</span>
                         </div>
                       )}
                     </SelectValue>
                   </SelectTrigger>
                   <SelectContent>
                      {DIFFICULTY_OPTIONS.map((difficulty) => (
                        <SelectItem key={difficulty} value={difficulty.toString()}>
                          <div className="flex items-center">
                            <div className={`w-3 h-3 rounded-full ${getDifficultyColor(difficulty)} mr-2`} />
                            <span>{difficulty}</span>
                            {difficulty === 8 && (
                              <span className="text-xs text-muted-foreground ml-2">{t('task.difficulty8Hint')}</span>
                            )}
                          </div>
                        </SelectItem>
                      ))}
                   </SelectContent>
                 </Select>
               )}
             </>
           )}
         </div>
         {/* Right-aligned primary actions (timer, time sheet, date) */}
         <div className="ml-auto flex items-center gap-1 sm:gap-2">
         {/* Timer controls - show in Compact/Full always, Ultra Compact on hover */}
         {!hasSubtasks && (
           isUltraCompact ? (
              <div className={`flex items-center gap-1 sm:gap-2 transition-opacity duration-200 ${showPrimaryControls ? 'opacity-100' : 'opacity-0'}`}>
                 {showPrimaryControls && (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 w-6 p-0 touch-target"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleTimer(task.id, currentUserId);
                      }}
                      disabled={!canTrackTask}
                      title={trackDisabledReason}
                      aria-label={trackDisabledReason || (taskTimerRunning ? t('task.pauseTimer') : t('task.startTimer'))}
                    >
                      {taskTimerRunning ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                    </Button>
                    <Button
                     size="sm"
                     variant="ghost"
                     className="h-6 w-6 p-0 touch-target"
                     onClick={(e) => { e.stopPropagation(); setIsTimeSheetOpen(true); }}
                     aria-label={t('task.openTimeSheet')}
                   >
                     <Clock2 className="h-4 w-4" />
                   </Button>
                 </>
               )}
             </div>
           ) : (
              <div className="flex items-center gap-1 sm:gap-2">
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 w-6 p-0 touch-target"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleTimer(task.id, currentUserId);
                    }}
                    disabled={!canTrackTask}
                    title={trackDisabledReason}
                    aria-label={trackDisabledReason || (taskTimerRunning ? t('task.pauseTimer') : t('task.startTimer'))}
                  >
                    {taskTimerRunning ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                  </Button>
                </>
                <Button
                 size="sm"
                 variant="ghost"
                 className="h-6 w-6 p-0 touch-target"
                 onClick={(e) => { e.stopPropagation(); setIsTimeSheetOpen(true); }}
                 aria-label={t('task.openTimeSheet')}
               >
                 <Clock2 className="h-4 w-4" />
               </Button>
              </div>
           )
         )}
         {!task.parentId && (
           <Button
             size="sm"
             variant="ghost"
             className="h-6 w-6 p-0 touch-target"
             onClick={(e) => {
               e.stopPropagation();
               openEditModal('card');
             }}
             aria-label={t('task.openDateControls')}
           >
             <CalendarIcon className={`h-4 w-4 ${(!hasSubtasks && (effectiveDue || task.durationInMinutes)) ? "text-blue-500" : "text-gray-400"}`} />
           </Button>
         )}
         <Button
           size="sm"
           variant="ghost"
           className="h-6 w-6 p-0 shrink-0 touch-target"
           onClick={(e) => {
             e.stopPropagation();
             openEditModal('details');
           }}
           aria-label={t('task.editDetails')}
         >
           <FileText className={`h-4 w-4 ${task.comment ? "text-blue-500" : "text-gray-400"}`} />
         </Button>
         </div>
      </div>
      <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
        <GripVertical className="h-4 w-4 shrink-0 text-muted-foreground" />
        {hasSubtasks ? (
          <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
        ) : (
          <input
            type="checkbox"
            className="h-4 w-4 shrink-0 accent-orange-500"
            checked={task.triageStatus === "Done"}
            onChange={(e) => {
              e.stopPropagation();
              handleToggleDoneSmart(task);
            }}
            onClick={(e) => e.stopPropagation()}
          />
        )}
        <EditableTitle
          title={task.title}
          done={task.triageStatus === "Done" || task.triageStatus === "Dropped"}
          onUpdateTitle={(title) => updateTitle(task.id, title)}
        />
        {task.children && task.children.length > 0 && (
          <span className="hidden shrink-0 sm:inline-flex">
            <SubtaskProgress task={task} tasks={effectiveSubtaskTasks} />
          </span>
        )}
      </div>
      {/* Subtasks toggle - show in ALL modes (Ultra, Compact, Full) */}
      {hasSubtasks && onToggleOpen && (
        <div className="flex justify-between items-center mt-2">
          <div className="flex flex-col gap-2">
            <button
              className="inline-flex items-center text-xs px-2 py-1 rounded-md border hover:bg-accent/60 transition w-fit touch-target"
              onClick={(e) => {
                e.stopPropagation(); // Prevent onActivate from being called
                onToggleOpen(task.id, true);
              }}
              aria-expanded={open}
            >
               {open ? <ChevronDown className="h-4 w-4 mr-1" /> : <ChevronRight className="h-4 w-4 mr-1" />}
               {t('task.subtasks')}
              <SubtaskProgress task={task} tasks={effectiveSubtaskTasks} />
            </button>
            <div className="flex flex-wrap gap-1">
              {task.urgent && (
                <Badge
                  variant="destructive"
                  className="cursor-default"
                >
                  <AlertTriangle className="h-3 w-3 mr-1" />
                  {t('task.badge.urgent')}
                 </Badge>
               )}
               {task.impact && (
                 <Badge
                   variant="secondary"
                   className="bg-yellow-500 hover:bg-yellow-600 text-yellow-900 cursor-default"
                 >
                   <CircleDot className="h-3 w-3 mr-1" />
                   {t('task.badge.highImpact')}
                 </Badge>
               )}
               {task.majorIncident && (
                 <Badge
                   variant="destructive"
                   className="bg-red-700 hover:bg-red-800 text-white cursor-default"
                 >
                   <Flame className="h-3 w-3 mr-1" />
                   {t('task.badge.incidentOnDelivery')}
                 </Badge>
               )}
               {task.sprintTarget && (
                 <Badge
                   variant="secondary"
                   className="bg-violet-500 hover:bg-violet-600 text-violet-100 cursor-default"
                 >
                   <Crosshair className="h-3 w-3 mr-1" />
                   {t('task.badge.sprintTarget')}
                 </Badge>
              )}
              {task.roleId && <RoleLinkBadge roleId={task.roleId} />}
            </div>
          </div>
          <div className="shrink-0">
            <UserSelector
              value={task.userId || ''}
              onChange={handleUserChange}
            />
          </div>
        </div>
      )}
      {/* UserSelector and Badges for non-subtasks */}
      {!hasSubtasks && (
        <div className="mt-2 flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            {task.urgent && !task.parentId && (
              <Badge
                variant="destructive"
                className="cursor-default"
              >
                <AlertTriangle className="h-3 w-3 mr-1" />
                {t('task.badge.urgent')}
              </Badge>
            )}
            {task.impact && !task.parentId && (
              <Badge
                variant="secondary"
                className="bg-yellow-500 hover:bg-yellow-600 text-yellow-900 cursor-default"
              >
                <CircleDot className="h-3 w-3 mr-1" />
                {t('task.badge.highImpact')}
              </Badge>
            )}
            {task.majorIncident && !task.parentId && (
              <Badge
                variant="destructive"
                className="bg-red-700 hover:bg-red-800 text-white cursor-default"
              >
                <Flame className="h-3 w-3 mr-1" />
                {t('task.badge.incidentOnDelivery')}
              </Badge>
            )}
            {task.sprintTarget && !task.parentId && (
              <Badge
                variant="secondary"
                className="bg-violet-500 hover:bg-violet-600 text-violet-100 cursor-default"
              >
                <Crosshair className="h-3 w-3 mr-1" />
                {t('task.badge.sprintTarget')}
              </Badge>
            )}
            {task.roleId && !task.parentId && (
              <RoleLinkBadge roleId={task.roleId} />
            )}
          </div>
          {/* UserSelector - always show? "shows only the card name and the user assigned to it" - Yes */}
          <div className="shrink-0">
            <UserSelector
              value={task.userId || ''}
              onChange={handleUserChange}
            />
          </div>
        </div>
      )}
      {/* Category Select - show in Full or when hovered (any compactness) */}
      {canHaveTimer && (isFull || showHoverControls) && (
        <div className="mt-2 w-full">
          <CategorySelect
            value={task.category || "none"}
            onChange={handleCategoryChange}
            className="h-6 w-full px-2 text-xs touch-target"
            onOpenChange={handleDropdownOpenChange}
          />
        </div>
      )}
      {/* Bottom controls - Status and extra buttons */}
      {/* 
          Ultra Compact: Status hidden until hover.
          Compact: Status hidden until hover.
          Full: Show Status.
      */}
      {(isFull || showHoverControls) && (
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        {isFull ? (
          <div className="flex items-center gap-2">
            <TaskStatusSelect
              value={task.triageStatus}
              onChange={handleStatusChange}
              className="h-6 w-auto min-w-20 shrink-0 whitespace-nowrap px-2 text-xs touch-target"
            />
          </div>
        ) : (
          <div className={`flex items-center gap-2 transition-opacity duration-200 ${showHoverControls ? 'opacity-100' : 'opacity-0'}`}>
            {showHoverControls && (
              <TaskStatusSelect
                value={task.triageStatus}
                onChange={handleStatusChange}
                onOpenChange={handleDropdownOpenChange}
                className="h-6 w-auto min-w-20 shrink-0 whitespace-nowrap px-2 text-xs touch-target"
              />
            )}
          </div>
        )}
          {!task.parentId && (
            <div className={`ml-auto flex flex-wrap justify-end gap-1 transition-opacity duration-200 ${showHoverControls ? 'opacity-100' : 'opacity-0'}`}>
              {showHoverControls && (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 w-6 p-0"
                    aria-label={t('task.urgentLabel')}
                    aria-pressed={task.urgent}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleUrgent(task.id);
                    }}
                  >
                    <AlertTriangle className={`h-4 w-4 ${task.urgent ? "text-red-500" : "text-gray-400"}`} />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 w-6 p-0"
                    aria-label={t('task.highImpactLabel')}
                    aria-pressed={task.impact}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleImpact(task.id);
                    }}
                  >
                    <CircleDot className={`h-4 w-4 ${task.impact ? "text-yellow-500" : "text-gray-400"}`} />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 w-6 p-0"
                    aria-label={t('task.incidentLabel')}
                    aria-pressed={task.majorIncident}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleMajorIncident(task.id);
                    }}
                  >
                    <Flame className={`h-4 w-4 ${task.majorIncident ? "text-red-700" : "text-gray-400"}`} />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 w-6 p-0"
                    aria-label={t('task.sprintTargetLabel')}
                    aria-pressed={task.sprintTarget}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSprintTarget(task.id);
                    }}
                  >
                    <Crosshair className={`h-4 w-4 ${task.sprintTarget ? "text-violet-500" : "text-gray-400"}`} />
                  </Button>
                  <LinkedVoteButton
                    taskId={task.id}
                    taskTitle={task.title}
                    linkedVoteIds={task.linkedVoteIds}
                    linkedVotes={votes}
                    onNavigateToVote={handleNavigateToVote}
                    onCreateLinkedVote={handleCreateLinkedVote}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 w-6 p-0"
                    aria-label={t('planner.duplicate')}
                    onClick={(e) => {
                      e.stopPropagation();
                      duplicateTaskStructure(task.id);
                    }}
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
                      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
                    </svg>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 w-6 p-0 hover:text-red-500"
                    aria-label={t('planner.delete')}
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteTask(task.id);
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </>
              )}
            </div>
          )}
          {task.parentId && (
            <div className={`ml-auto flex flex-wrap justify-end gap-1 transition-opacity duration-200 ${showHoverControls ? 'opacity-100' : 'opacity-0'}`}>
              {showHoverControls && (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 w-6 p-0"
                    aria-label={t('planner.duplicate')}
                    onClick={(e) => {
                      e.stopPropagation();
                      duplicateTaskStructure(task.id);
                    }}
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
                      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
                    </svg>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 w-6 p-0 hover:text-red-500"
                    aria-label={t('planner.delete')}
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteTask(task.id);
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {/* Task Edit Modal - only mount when opened to save DOM */}
      {isEditModalOpen && (
        <TaskEditModal
          task={task}
          tasks={effectiveModalTasks}
          isOpen={isEditModalOpen}
          defaultTab={editModalDefaultTab}
          onClose={handleCloseEditModal}
          updateTitle={updateTitle}
          updateComment={updateComment}
          updateStatus={updateStatus}
          updateCategory={updateCategory}
          updateDifficulty={updateDifficulty}
          updateUser={updateUser}
          updateTerminationDate={updateTerminationDate}
          updateDurationInMinutes={updateDurationInMinutes}
          toggleUrgent={toggleUrgent}
          toggleImpact={toggleImpact}
          toggleMajorIncident={toggleMajorIncident}
          toggleSprintTarget={toggleSprintTarget}
          onToggleTimer={toggleTimer}
          currentUserId={currentUserId}
          updateLinkedVoteIds={updateLinkedVoteIds}
        />
      )}
      {/* Create Linked Vote Dialog */}
      <CreateLinkedVoteDialog
        open={linkedVoteDialogOpen}
        onOpenChange={setLinkedVoteDialogOpen}
        taskId={task.id}
        taskTitle={task.title}
        taskComment={task.comment}
        onSave={async (input) => {
          const newVote = await createVote(input);
          if (newVote) {
            const currentIds = task.linkedVoteIds || [];
            await updateLinkedVoteIds(task.id, [...currentIds, newVote.id]);
            setLinkedVoteDialogOpen(false);
          }
          return newVote;
        }}
      />
      {/* TimeSheet Dialog */}
      {!hasSubtasks && (
        <TimeSheetDialog
          taskId={task.id}
          taskTitle={task.title}
          open={isTimeSheetOpen}
          onOpenChange={setIsTimeSheetOpen}
        />
      )}
    </Card>
  );
});

export const TaskCard = React.memo(TaskCardInner, areTaskCardPropsEqual);
