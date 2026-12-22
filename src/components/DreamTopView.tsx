import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { DreamView } from './DreamView';
import { useViewNavigation, useViewDisplay } from '@/hooks/useView';
import { useTasks, Task } from '@/hooks/useTasks';
import { useAllTasks } from '@/hooks/useAllTasks';
import { QuickAddTask } from './QuickAddTask';
import { useUserSettings } from '@/hooks/useUserSettings';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StoryboardCard } from './StoryboardCard';
import ComparativePrioritizationView from './ComparativePrioritizationView';
import { Button } from '@/components/ui/button';
import { sortTasks } from '@/utils/taskSorting';
import { FilterControls, Filters } from "./FilterControls";
import { loadFiltersFromSessionStorage } from "@/lib/filter-storage";
import { getDefaultFilters, validateFilters, mergeViewFilters, matchesRoleFilters, hasActiveTaskFilters } from "@/lib/filter-merge";
import { getCircleRoleIds } from "@/lib/role-path";
import { useCircles } from "@/hooks/useCircles";
import { COMPACTNESS_ULTRA, COMPACTNESS_FULL } from "@/context/ViewContextDefinition";
import { ChevronDown, ChevronRight } from "lucide-react";
import { renumberSiblings } from "@/utils/priorityEncoding";
import { FocusModeProvider } from "./FocusModeProvider";
import { FocusModeOverlay } from "./FocusModeOverlay";
import { FocusModeBar } from './planView/FocusModeBar';
import { IntentionalFrameworkViewInner } from './IntentionalFrameworkView';
import { CollaborativeFrameworkViewInner } from './CollaborativeFrameworkView';
import { useFocusMode } from "@/hooks/useFocusMode";
import type { ModuleId } from '@/lib/persistence-types';
import { cn } from '@/lib/utils';
import { isActionableStatus, resolveStoryboardInsertion } from '@/lib/storyboard-drop';
import { useStoryboardDragDrop } from '@/hooks/useStoryboardDragDrop';
import { StoryboardDropIndicator } from './StoryboardDropIndicator';

interface DreamTopViewProps {
  onFocusOnTask: (taskId: string) => void;
  isActive?: boolean;
}

type ActiveView = 'intentionalFramework' | 'collaborativeFramework' | 'dream' | 'storyboard' | 'prioritization';

const ViewToggleButtons: React.FC<{ activeView: ActiveView; setActiveView: (v: ActiveView) => void; enabledSubViews: ActiveView[] }> = React.memo(({ activeView, setActiveView, enabledSubViews }) => {
  const { t } = useTranslation();
  return (
  <div className="flex flex-wrap gap-2">
    {enabledSubViews.includes('intentionalFramework') && (
    <Button
      variant={activeView === 'intentionalFramework' ? 'default' : 'outline'}
      onClick={() => setActiveView('intentionalFramework')}
    >
      {t('dreamTop.toggle.intention')}
    </Button>
    )}
    {enabledSubViews.includes('collaborativeFramework') && (
    <Button
      variant={activeView === 'collaborativeFramework' ? 'default' : 'outline'}
      onClick={() => setActiveView('collaborativeFramework')}
    >
      {t('dreamTop.toggle.collaboration')}
    </Button>
    )}
    {enabledSubViews.includes('dream') && (
    <Button
      variant={activeView === 'dream' ? 'default' : 'outline'}
      onClick={() => setActiveView('dream')}
    >
      {t('dreamTop.toggle.dream')}
    </Button>
    )}
    {enabledSubViews.includes('storyboard') && (
    <Button
      variant={activeView === 'storyboard' ? 'default' : 'outline'}
      onClick={() => setActiveView('storyboard')}
    >
      {t('dreamTop.toggle.storyboard')}
    </Button>
    )}
    {enabledSubViews.includes('prioritization') && (
    <Button
      variant={activeView === 'prioritization' ? 'default' : 'outline'}
      onClick={() => setActiveView('prioritization')}
    >
      {t('dreamTop.toggle.prioritization')}
    </Button>
    )}
  </div>
  );
});

const DreamTopViewInner: React.FC<DreamTopViewProps> = ({ onFocusOnTask, isActive = true }) => {
  const { t } = useTranslation();
  const { setFocusedTaskId, focusedTaskId, pendingSubView, clearPendingSubView, disabledModules } = useViewNavigation();
  const { cardCompactness } = useViewDisplay();
  const { updateStatus, updateDifficulty, updateCategory, updateTitle, updateUser, deleteTask, duplicateTaskStructure, toggleUrgent, toggleImpact, toggleMajorIncident, toggleSprintTarget, toggleDone, toggleTimer, reparent, updateTerminationDate, updateComment, updateDurationInMinutes, updatePrioritiesBulk } = useTasks();
  const { tasks } = useAllTasks();
  const { userId: currentUserId } = useUserSettings();
  const { isFocusMode } = useFocusMode();
  const { circles } = useCircles();

  const enabledSubViews: ActiveView[] = (['intentionalFramework', 'collaborativeFramework', 'dream', 'storyboard', 'prioritization'] as ActiveView[]).filter(
    v => !disabledModules.includes(`dream.${v}` as ModuleId)
  );

  const [activeView, setActiveView] = useState<ActiveView>('storyboard');
  const [openParents, setOpenParents] = useState<Record<string, boolean>>({});
  const [isFiltersCollapsed, setIsFiltersCollapsed] = useState(false);
  const [loadingFilters, setLoadingFilters] = useState(true);

  const [storedFilters, setStoredFilters] = useState<Filters>(() => getDefaultFilters());

  const displayFilters = React.useMemo(() => {
    return mergeViewFilters(storedFilters, { defaultActiveStatuses: true });
  }, [storedFilters]);

  const circleRoleIds = React.useMemo(
    () => getCircleRoleIds(displayFilters.circleId, circles),
    [circles, displayFilters.circleId],
  );

  const handlePromoteToKanban = React.useCallback((taskId: string) => {
    setFocusedTaskId(taskId);
    // Navigate to storyboard view within Dream Board instead of global Kanban
    setActiveView('storyboard');
  }, [setFocusedTaskId]);

  // Auto-switch to storyboard when focusedTaskId is set (e.g., after promoting from fertilization/dream)
  useEffect(() => {
    if (focusedTaskId && activeView !== 'storyboard') {
      setActiveView('storyboard');
    }
  }, [focusedTaskId, activeView]);

  // Auto-collapse filters when switching to Ultra Compact mode
  // Auto-expand filters when switching to Full mode
  useEffect(() => {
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

  // Consume pending sub-view from Umbrella navigation
  useEffect(() => {
    if (!pendingSubView) return;
    const valid: ActiveView[] = ['intentionalFramework', 'collaborativeFramework', 'dream', 'storyboard', 'prioritization'];
    if (valid.includes(pendingSubView as ActiveView) && enabledSubViews.includes(pendingSubView as ActiveView)) {
      setActiveView(pendingSubView as ActiveView);
      clearPendingSubView();
    }
  }, [pendingSubView, clearPendingSubView, enabledSubViews]);

  // Auto-select enabled sub-view if current is disabled
  useEffect(() => {
    if (enabledSubViews.length > 0 && !enabledSubViews.includes(activeView)) {
      setActiveView(enabledSubViews[0]);
    }
  }, [enabledSubViews, activeView]);

  const prioritizedTasks = React.useMemo(() => {
    return tasks
      .filter(task => !task.parentId && task.triageStatus !== 'Done' && task.triageStatus !== 'Dropped' && task.triageStatus !== 'Archived')
      .filter(task => {
        if (displayFilters.searchText?.trim()) {
          const searchText = displayFilters.searchText.toLowerCase();
          if (!task.title.toLowerCase().includes(searchText)) {
            return false;
          }
        }

        if (displayFilters.showUrgent && !task.urgent) {
          return false;
        }

        if (displayFilters.showImpact && !task.impact) {
          return false;
        }

        if (displayFilters.showMajorIncident && !task.majorIncident) {
          return false;
        }

        if (displayFilters.showSprintTarget && !task.sprintTarget) {
          return false;
        }

        if (displayFilters.difficulty && Array.isArray(displayFilters.difficulty) && displayFilters.difficulty.length > 0 && !displayFilters.difficulty.includes(task.difficulty)) {
          return false;
        }

        if (displayFilters.category && Array.isArray(displayFilters.category) && displayFilters.category.length > 0 && task.category && !displayFilters.category.includes(task.category)) {
          return false;
        }

        if (displayFilters.status && Array.isArray(displayFilters.status) && displayFilters.status.length > 0 && !displayFilters.status.includes(task.triageStatus)) {
          return false;
        }

        if (!matchesRoleFilters(task, displayFilters, circleRoleIds)) {
          return false;
        }

        if (displayFilters.selectedUserId) {
          if (displayFilters.selectedUserId === 'UNASSIGNED') {
            if (task.userId && task.userId !== 'unassigned') {
              return false;
            }
          } else {
            if (task.userId !== displayFilters.selectedUserId) {
              return false;
            }
          }
        }

        return true;
      })
      .sort(sortTasks.plan);
  }, [circleRoleIds, tasks, displayFilters]);

  const handleStoryboardReorder = React.useCallback(
    (ordered: Task[]) => updatePrioritiesBulk(renumberSiblings(ordered, 0, 0)),
    [updatePrioritiesBulk],
  );

  const {
    containerRef: storyboardContainerRef,
    draggedId: draggedTaskId,
    dropPreview,
    reorderingId: reorderingTaskId,
    handleDragStart,
    handleDragOver,
    handleDrop,
    handleDragEnd,
    handleDragLeave,
  } = useStoryboardDragDrop<Task>({
    items: prioritizedTasks,
    onReorder: handleStoryboardReorder,
    resolveInsertion: resolveStoryboardInsertion,
  });

  // Get all children for a parent task (recursively)
  const getAllChildren = (task: Task): Task[] => {
    let children: Task[] = [];
    if (task.children) {
      for (const childId of task.children) {
        const child = tasks.find(t => t.id === childId);
        if (child) {
          children.push(child);
          children = children.concat(getAllChildren(child));
        }
      }
    }
    return children;
  };

  // Toggle parent expansion
  const toggleParent = (id: string) => {
    setOpenParents(prev => ({
      ...prev,
      [id]: !prev[id]
    }));
  };

  // Render Dream Board
  if (activeView === 'dream') {
    return (
      <div className="h-full flex flex-col">
        <Card className={`flex-1 flex flex-col border-0 shadow-none ${isFocusMode ? 'overflow-auto' : ''}`}>
          {!isFocusMode && (
            <CardHeader className="flex flex-col space-y-4 pb-2">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <CardTitle>{t('dreamTop.dreamBoard')}</CardTitle>
                <ViewToggleButtons activeView={activeView} setActiveView={setActiveView} enabledSubViews={enabledSubViews} />
              </div>
            </CardHeader>
          )}
          <CardContent className="flex-grow overflow-hidden p-0">
            <DreamView
              onPromoteToKanban={handlePromoteToKanban}
              isActive={isActive}
              focusModeHeaderContent={isFocusMode ? <ViewToggleButtons activeView={activeView} setActiveView={setActiveView} enabledSubViews={enabledSubViews} /> : undefined}
            />
          </CardContent>
        </Card>
      </div>
    );
  }

  // Render Intentional Framework sub-view
  if (activeView === 'intentionalFramework') {
    const viewTitle = t('dreamTop.intentionalFramework');
    return (
      <div className={`h-full flex flex-col ${isFocusMode ? 'relative' : ''}`}>
        {isFocusMode && <FocusModeBar title={viewTitle} rightContent={<ViewToggleButtons activeView={activeView} setActiveView={setActiveView} enabledSubViews={enabledSubViews} />} />}
        <Card className={`flex-1 flex flex-col border-0 shadow-none ${isFocusMode ? 'overflow-auto' : ''}`}>
          {!isFocusMode && (
            <CardHeader className="flex flex-col space-y-4 pb-2">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <CardTitle>{viewTitle}</CardTitle>
                <ViewToggleButtons activeView={activeView} setActiveView={setActiveView} enabledSubViews={enabledSubViews} />
              </div>
            </CardHeader>
          )}
          <CardContent className="flex-grow overflow-auto">
            <IntentionalFrameworkViewInner hideHeader />
          </CardContent>
        </Card>
      </div>
    );
  }

  // Render Collaborative Framework sub-view
  if (activeView === 'collaborativeFramework') {
    const viewTitle = t('dreamTop.collaborativeFramework');
    return (
      <div className={`h-full flex flex-col ${isFocusMode ? 'relative' : ''}`}>
        {isFocusMode && <FocusModeBar title={viewTitle} rightContent={<ViewToggleButtons activeView={activeView} setActiveView={setActiveView} enabledSubViews={enabledSubViews} />} />}
        <Card className={`flex-1 flex flex-col border-0 shadow-none ${isFocusMode ? 'overflow-auto' : ''}`}>
          {!isFocusMode && (
            <CardHeader className="flex flex-col space-y-4 pb-2">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <CardTitle>{viewTitle}</CardTitle>
                <ViewToggleButtons activeView={activeView} setActiveView={setActiveView} enabledSubViews={enabledSubViews} />
              </div>
            </CardHeader>
          )}
          <CardContent className="flex-grow overflow-auto">
            <CollaborativeFrameworkViewInner hideHeader />
          </CardContent>
        </Card>
      </div>
    );
  }

  // Render Storyboard or Prioritization view
  const viewTitle = activeView === 'storyboard' ? t('dreamTop.storyboardView') : t('dreamTop.prioritizationView');

  return (
    <div className={`h-full flex flex-col ${isFocusMode ? 'relative' : ''}`}>
      {isFocusMode && (
        <>
          <FocusModeBar
            title={viewTitle}
            rightContent={
              <ViewToggleButtons activeView={activeView} setActiveView={setActiveView} enabledSubViews={enabledSubViews} />
            }
            hasActiveFilters={hasActiveTaskFilters(storedFilters)}
            filterDropdownContent={
              <FilterControls
                filters={storedFilters}
                setFilters={setStoredFilters}
                defaultFilters={getDefaultFilters()}
              />
            }
          />
        </>
      )}
      <Card className={`flex-1 flex flex-col border-0 shadow-none ${isFocusMode ? 'overflow-auto' : ''}`}>
        {!isFocusMode && (
          <CardHeader className="flex flex-col space-y-4 pb-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <CardTitle>{viewTitle}</CardTitle>
              <ViewToggleButtons activeView={activeView} setActiveView={setActiveView} enabledSubViews={enabledSubViews} />
            </div>

            <div className="mb-2 flex gap-2 items-center">
              <QuickAddTask
                userId={storedFilters.selectedUserId && storedFilters.selectedUserId !== 'UNASSIGNED' ? storedFilters.selectedUserId : undefined}
                onCreatedFromTemplate={(parentId) => onFocusOnTask?.(parentId)}
                className="max-w-md"
              />
            </div>

            <div className="mb-4 flex flex-col gap-2">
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
                  {t('dreamTop.filtersAndControls')}
                </span>
              </div>

              {!isFiltersCollapsed && (
                <div className="flex flex-wrap items-center gap-4 border rounded-lg p-3">
                  <FilterControls
                    filters={storedFilters}
                    setFilters={setStoredFilters}
                    defaultFilters={getDefaultFilters()}
                  />
                </div>
              )}
            </div>
          </CardHeader>
        )}
        <CardContent className="flex-grow overflow-hidden">
          {activeView === 'storyboard' ? (
            <div
              className="relative flex flex-nowrap overflow-x-auto h-full p-2 gap-3"
              ref={storyboardContainerRef}
              onDragOver={handleDragOver}
              onDrop={handleDrop}
              onDragEndCapture={handleDragEnd}
              onDragLeave={handleDragLeave}
            >
              <StoryboardDropIndicator preview={dropPreview} />
              {prioritizedTasks.length === 0 ? (
                <div className="text-muted-foreground p-4">{t('dreamTop.noTasksToPlan')}</div>
              ) : (
                prioritizedTasks.map(task => {
                  const children = getAllChildren(task);
                  const isReordering = reorderingTaskId === task.id;
                  const isDimmed = dropPreview?.lockedGroup
                    ? dropPreview.lockedGroup === 'actionable'
                      ? isActionableStatus(task.triageStatus)
                      : !isActionableStatus(task.triageStatus)
                    : false;
                  return (
                    <div
                      key={task.id}
                      className="flex flex-col gap-2 min-w-fit"
                      data-storyboard-column
                      data-task-id={task.id}
                    >
                      <StoryboardCard
                        task={task}
                        tasks={tasks}
                        className={cn(
                          'transition-[opacity,filter] duration-150',
                          isDimmed && 'opacity-30 grayscale',
                        )}
                        isHighlighted={task.id === focusedTaskId}
                        updateStatus={updateStatus}
                        updateDifficulty={updateDifficulty}
                        updateCategory={updateCategory}
                        updateTitle={updateTitle}
                        updateUser={(id, userId) => updateUser(id, userId === 'current-user' ? currentUserId : userId)}
                        deleteTask={deleteTask}
                        duplicateTaskStructure={duplicateTaskStructure}
                        toggleUrgent={toggleUrgent}
                        toggleImpact={toggleImpact}
                        toggleMajorIncident={toggleMajorIncident}
                        toggleSprintTarget={toggleSprintTarget}
                        toggleDone={() => toggleDone(task.id)}
                        toggleTimer={toggleTimer}
                        reparent={reparent}
                        onFocusOnTask={onFocusOnTask}
                        updateTerminationDate={updateTerminationDate}
                        updateComment={updateComment}
                        updateDurationInMinutes={updateDurationInMinutes}
                        disableReparenting={true}
                        open={!!openParents[task.id]}
                        onToggleOpen={toggleParent}
                        isReordering={isReordering}
                        isDragged={draggedTaskId === task.id}
                        draggable={!isReordering}
                        onDragStart={(e) => handleDragStart(e, task.id)}
                      />

                      {openParents[task.id] && children.length > 0 && (
                        <div className="space-y-2">
                          <div className="text-xs font-medium text-muted-foreground px-1">
                            {t('dreamTop.subtasksOf', { title: task.title })}
                          </div>
                          {children.map(child => (
                            <StoryboardCard
                              key={child.id}
                              task={child}
                              tasks={tasks}
                              isHighlighted={child.id === focusedTaskId}
                              updateStatus={updateStatus}
                              updateDifficulty={updateDifficulty}
                              updateCategory={updateCategory}
                              updateTitle={updateTitle}
                              updateUser={(id, userId) => updateUser(id, userId === 'current-user' ? currentUserId : userId)}
                              deleteTask={deleteTask}
                              duplicateTaskStructure={duplicateTaskStructure}
                              toggleUrgent={toggleUrgent}
                              toggleImpact={toggleImpact}
                              toggleMajorIncident={toggleMajorIncident}
                              toggleSprintTarget={toggleSprintTarget}
                              toggleDone={() => toggleDone(child.id)}
                              toggleTimer={toggleTimer}
                              reparent={reparent}
                              onFocusOnTask={onFocusOnTask}
                              updateTerminationDate={updateTerminationDate}
                              updateComment={updateComment}
                              updateDurationInMinutes={updateDurationInMinutes}
                              disableReparenting={true}
                              isDragged={draggedTaskId === child.id}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <ComparativePrioritizationView
              tasks={prioritizedTasks}
              onClose={() => setActiveView('dream')}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
};

const DreamTopView: React.FC<DreamTopViewProps> = ({ onFocusOnTask, isActive = true }) => {
  return (
    <FocusModeProvider viewId="dream">
      <FocusModeOverlay>
        <DreamTopViewInner onFocusOnTask={onFocusOnTask} isActive={isActive} />
      </FocusModeOverlay>
    </FocusModeProvider>
  );
};

export default DreamTopView;
