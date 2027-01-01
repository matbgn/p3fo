import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Play, X, ArrowRight, Clock } from 'lucide-react';
import { useNextAction } from '@/hooks/useNextAction';
import { useAllTasks } from '@/hooks/useAllTasks';
import { useTasks } from '@/hooks/useTasks';
import { useUserSettings } from '@/hooks/useUserSettings';
import { useNonActionPeriod } from '@/hooks/useNonActionPeriod';
import { useViewNavigation } from '@/hooks/useView';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { isModuleEffectivelyDisabled, type ModuleId } from '@/lib/persistence-types';
import { adaptTaskToMood, type MoodLevel, type MoodAdaptationResult } from '@/utils/mood-adaptation';
import { getDifficultyColor } from '@/components/SharedTaskControls';
import { ConsistencySparkline } from '@/components/ConsistencySparkline';
import { SprintBurndownSparkline } from '@/components/SprintBurndownSparkline';
import { ForecastSummaryMini } from '@/components/ForecastSummaryMini';
import { eventBus } from '@/lib/events';
import { cn } from '@/lib/utils';

const IDLE_THRESHOLD_MS = 5 * 60 * 1000;
const DISMISS_KEY = 'p3fo_spotlight_dismissed';
const WELCOME_BACK_KEY = 'p3fo_welcome_back_shown';

interface NextTaskSpotlightProps {
  onFocusOnTask: (taskId: string) => void;
  onNavigateToFocusSessions: () => void;
  onNavigateToBurndown: () => void;
  onNavigateToForecast: () => void;
}

export const NextTaskSpotlight: React.FC<NextTaskSpotlightProps> = ({ onFocusOnTask, onNavigateToFocusSessions, onNavigateToBurndown, onNavigateToForecast }) => {
  const { t } = useTranslation();
  const { nextAction } = useNextAction();
  const { tasks, loading } = useAllTasks();
  const { toggleTimer, createTask } = useTasks();
  const { userId: currentUserId } = useUserSettings();
  const { disabledModules } = useViewNavigation();
  const { isNonAction, isDisabled: isMoodDisabled, updateInteraction } = useNonActionPeriod();
  const isWide = useMediaQuery('(min-width: 1280px)');
  const isLaptop = useMediaQuery('(min-width: 1024px)');
  // Between lg and xl all three charts share the row, so they compact slightly
  // to keep the text column readable; below lg the CSS breakpoints hide charts
  // instead and the remaining ones keep their full size.
  const compactCharts = isLaptop && !isWide;
  const chartWidth = compactCharts ? 112 : 132;
  const chartHeight = compactCharts ? 54 : 64;
  const [dismissed, setDismissed] = useState(false);
  const [lastInteraction, setLastInteraction] = useState(Date.now());
  const [showWelcomeBack, setShowWelcomeBack] = useState(false);
  const [selectedMood, setSelectedMood] = useState<MoodLevel | null>(null);
  const [useAlt, setUseAlt] = useState(false);

  useEffect(() => {
    const updateInteraction = () => setLastInteraction(Date.now());
    window.addEventListener('click', updateInteraction);
    window.addEventListener('keydown', updateInteraction);
    return () => {
      window.removeEventListener('click', updateInteraction);
      window.removeEventListener('keydown', updateInteraction);
    };
  }, []);

  const idleTime = Date.now() - lastInteraction;
  const isIdle = idleTime > IDLE_THRESHOLD_MS;

  useEffect(() => {
    if (isIdle) {
      setDismissed(false);
      localStorage.removeItem(DISMISS_KEY);
    }
  }, [isIdle]);

  useEffect(() => {
    const stored = localStorage.getItem(DISMISS_KEY);
    if (stored) setDismissed(true);
  }, []);

  // Reset dismissal when the active user changes so a new user joining the
  // board sees the spotlight/empty-state invite instead of inheriting the
  // previous user's dismissed state from localStorage.
  const prevUserIdRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (prevUserIdRef.current !== undefined && prevUserIdRef.current !== currentUserId) {
      setDismissed(false);
      localStorage.removeItem(DISMISS_KEY);
    }
    prevUserIdRef.current = currentUserId;
  }, [currentUserId]);

  useEffect(() => {
    if (isNonAction && !sessionStorage.getItem(WELCOME_BACK_KEY)) {
      setShowWelcomeBack(true);
      sessionStorage.setItem(WELCOME_BACK_KEY, 'true');
    }
  }, [isNonAction]);

  useEffect(() => {
    const onReopen = () => {
      setDismissed(false);
      localStorage.removeItem(DISMISS_KEY);
    };
    eventBus.subscribe('spotlightReopen', onReopen);
    return () => {
      eventBus.unsubscribe('spotlightReopen', onReopen);
    };
  }, []);

  const handleDismiss = useCallback(() => {
    setDismissed(true);
    setShowWelcomeBack(false);
    localStorage.setItem(DISMISS_KEY, 'true');
  }, []);

  // Include the empty-state in visibility so the QuickTimer's "What's next"
  // button hides when the invite card is on screen, and reappears when it
  // is dismissed — regardless of whether nextAction exists.
  const hasNoTasks = !loading && tasks.length === 0;
  const hasNoAssignedTasks = !loading && !nextAction && tasks.length > 0;
  // Task creation is physically impossible when every module that offers a
  // create-task UI is disabled (Kanban, Focus board, Program calendar). A
  // disabled top-level module also disables its sub-modules. In that case
  // never invite the user to "create their first task".
  const isModuleOff = (id: ModuleId) => isModuleEffectivelyDisabled(disabledModules, id);
  const canCreateTasks = !isModuleOff('kanban')
    || !isModuleOff('focus')
    || (!isModuleOff('program') && !isModuleOff('program.calendar'));
  const showEmptyStateInvite = canCreateTasks;
  const isVisible = (!dismissed) && (!!nextAction || (hasNoTasks && showEmptyStateInvite) || hasNoAssignedTasks);

  useEffect(() => {
    eventBus.publish('spotlightVisibilityChange', isVisible);
  }, [isVisible]);

  const moodAdaptation = useMemo<MoodAdaptationResult | null>(() => {
    if (!selectedMood) return null;
    return adaptTaskToMood(selectedMood, tasks, currentUserId);
  }, [selectedMood, tasks, currentUserId]);

  const previewAdaptation = useMemo<MoodAdaptationResult | null>(() => {
    return adaptTaskToMood('green', tasks, currentUserId);
  }, [tasks, currentUserId]);

  const shouldAskMood = isNonAction && !isMoodDisabled && selectedMood === null;

  const effectiveTask = useAlt && moodAdaptation?.alternatives[0]
    ? moodAdaptation.alternatives[0]
    : moodAdaptation?.task ?? nextAction?.task ?? null;
  const effectiveReason = moodAdaptation
    ? (selectedMood === 'green'
      ? t('spotlight.moodReason.green')
      : selectedMood === 'orange'
        ? t('spotlight.moodReason.orange')
        : t('spotlight.moodReason.red'))
    : nextAction?.reasonKeys.map(k => t(k)).join(', ') ?? '';

  const handleStart = useCallback(async () => {
    if (!effectiveTask) return;
    const hasRunningTimer = effectiveTask.timer?.some(e => e.endTime === 0);
    if (!hasRunningTimer) {
      const result = await toggleTimer(effectiveTask.id, currentUserId);
      if (!result.success) return;
    }
    onFocusOnTask(effectiveTask.id);
    handleDismiss();
  }, [effectiveTask, toggleTimer, currentUserId, onFocusOnTask, handleDismiss]);

  const handleMoodSelect = useCallback((mood: MoodLevel) => {
    setSelectedMood(mood);
    setUseAlt(false);
    updateInteraction();
  }, [updateInteraction]);

  const handleCreateFirstTask = useCallback(async () => {
    const title = t('spotlight.empty.firstTaskTitle');
    await createTask(title, null, currentUserId ?? undefined);
    handleDismiss();
  }, [createTask, currentUserId, t, handleDismiss]);

  if (dismissed) return null;

  // Empty state: no tasks at all OR tasks exist but none are assigned to this
  // user (e.g. a new member joining a shared board). Invite them to create
  // their first task instead of showing nothing. (hasNoTasks and
  // hasNoAssignedTasks are computed above for isVisible.)
  if (hasNoTasks || hasNoAssignedTasks) {
    if (!showEmptyStateInvite) return null;
    return (
      <Card className="border-primary/30 bg-primary/5 shadow-md">
        <CardContent className="relative p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="flex-1 min-w-0 pr-9 sm:pr-0">
              <span className="text-xs font-medium text-primary uppercase tracking-wide">
                {t('spotlight.empty.greeting')}
              </span>
              <p className="text-sm font-medium mt-1">
                {hasNoTasks
                  ? t('spotlight.empty.message')
                  : t('spotlight.empty.noAssignedMessage')}
              </p>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <Button size="sm" onClick={handleCreateFirstTask} className="gap-1.5 w-full sm:w-auto">
                <Play className="h-3.5 w-3.5" />
                {t('spotlight.empty.createFirstTask')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={handleDismiss}
                aria-label={t('common.dismiss', 'Dismiss')}
                className="h-8 w-8 p-0 absolute right-2 top-2 sm:static sm:right-auto sm:top-auto"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (!nextAction) return null;

  const hasRunningTimer = effectiveTask?.timer?.some(e => e.endTime === 0) ?? false;

  const greeting = showWelcomeBack
    ? t('spotlight.greeting.welcomeBack')
    : hasRunningTimer
      ? t('spotlight.greeting.workingOn')
      : t('spotlight.greeting.nextTask');

  const moodButton = (mood: MoodLevel, label: string, color: string, borderColor: string, hoverBg: string) => (
    <button
      onClick={() => handleMoodSelect(mood)}
      className={cn(
        'flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs transition-all',
        selectedMood === mood
          ? cn(borderColor, hoverBg, 'opacity-100')
          : shouldAskMood
            ? cn(borderColor, hoverBg, 'opacity-100')
            : 'border-transparent opacity-40 hover:opacity-70',
      )}
    >
      <div className={cn('w-2.5 h-2.5 rounded-full', color)} />
      <span>{label}</span>
    </button>
  );

  // Mood-question state uses a distinct centered layout (stacked, no
  // sparkline/actions column) so it reads clearly differently from the
  // default next-task state — that difference is also why the consistency
  // sparkline is absent here.
  if (shouldAskMood) {
    return (
      <Card className="border-primary/30 bg-primary/5 shadow-md">
        <CardContent className="p-4 relative">
          <Button
            size="sm"
            variant="ghost"
            onClick={handleDismiss}
            className="h-8 w-8 p-0 absolute top-2 right-2"
          >
            <X className="h-4 w-4" />
          </Button>
          <div className="flex flex-col items-center justify-center text-center gap-2 py-2">
            {showWelcomeBack && (
              <div className="text-sm font-medium text-primary">
                {t('spotlight.welcomeBackBanner')}
              </div>
            )}
            <span className="text-xs font-medium text-primary uppercase tracking-wide">
              {t('spotlight.moodQuestion')}
            </span>
            <p className="text-xs text-muted-foreground max-w-sm">
              {t('spotlight.moodHelper')}
            </p>
            <div className="flex items-center justify-center gap-2 mt-1">
              {moodButton('green', t('spotlight.mood.ready'), 'bg-green-500', 'border-green-500/30', 'hover:bg-green-500/10')}
              {moodButton('orange', t('spotlight.mood.steady'), 'bg-orange-500', 'border-orange-500/30', 'hover:bg-orange-500/10')}
              {moodButton('red', t('spotlight.mood.struggling'), 'bg-red-500', 'border-red-500/30', 'hover:bg-red-500/10')}
            </div>
            {previewAdaptation && (
              <div className="flex items-center gap-2 mt-1 opacity-40 max-w-full">
                {previewAdaptation.task.difficulty && (
                  <div className={cn('w-2.5 h-2.5 rounded-full shrink-0', getDifficultyColor(previewAdaptation.task.difficulty))} />
                )}
                <span className="text-sm font-medium truncate">{previewAdaptation.task.title}</span>
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="border-primary/30 bg-primary/5 shadow-md">
      <CardContent className="relative p-3 sm:p-4">
        {showWelcomeBack && (
          <div className="mb-2 text-sm font-medium text-primary">
            {t('spotlight.welcomeBackBanner')}
          </div>
        )}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3 lg:gap-2 xl:gap-3">
          <div className="flex-1 min-w-0 pr-9 sm:pr-0">
            <div className="flex flex-col gap-0.5 mb-1 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-2 sm:gap-y-0.5">
              <span className="text-xs font-medium text-primary uppercase tracking-wide">
                {greeting}
              </span>
              {!showWelcomeBack && (
                <span className="text-xs text-muted-foreground min-w-0">· {effectiveReason}</span>
              )}
            </div>
            {effectiveTask && (
              <div className="flex items-center gap-2">
                {effectiveTask.difficulty && (
                  <div className={cn('w-2.5 h-2.5 rounded-full shrink-0', getDifficultyColor(effectiveTask.difficulty))} />
                )}
                <span className="text-sm font-medium truncate min-w-0">{effectiveTask.title}</span>
                {hasRunningTimer && (
                  <Clock className="w-3.5 h-3.5 text-blue-500 shrink-0 animate-pulse" />
                )}
              </div>
            )}
            {moodAdaptation && moodAdaptation.alternatives.length > 0 && (
              <button
                onClick={() => setUseAlt(prev => !prev)}
                className={cn(
                  'mt-1 text-xs flex items-center gap-1 transition-colors',
                  useAlt ? 'text-primary font-medium' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {useAlt ? t('spotlight.alternativeChecked') : t('spotlight.alternative')}
                {moodAdaptation.alternatives[0].title}
              </button>
            )}
            <p className="hidden sm:block text-xs text-muted-foreground mt-3">
              {t('spotlight.moodUpdatePrompt')}
            </p>
            <div className="hidden sm:flex flex-wrap items-center gap-1.5 mt-2">
              {moodButton('green', t('spotlight.mood.ready'), 'bg-green-500', 'border-green-500/30', 'hover:bg-green-500/10')}
              {moodButton('orange', t('spotlight.mood.steady'), 'bg-orange-500', 'border-orange-500/30', 'hover:bg-orange-500/10')}
              {moodButton('red', t('spotlight.mood.struggling'), 'bg-red-500', 'border-red-500/30', 'hover:bg-red-500/10')}
            </div>
          </div>
          <button
            onClick={onNavigateToBurndown}
            className="shrink-0 hidden lg:block cursor-pointer hover:opacity-80 transition-opacity"
            title={t('spotlight.viewBurndownDetails', 'View sprint burndown')}
          >
            <SprintBurndownSparkline width={chartWidth} height={chartHeight} />
          </button>
          <button
            onClick={onNavigateToForecast}
            className="shrink-0 hidden lg:block cursor-pointer hover:opacity-80 transition-opacity"
            title={t('spotlight.viewForecastDetails', 'View forecast details')}
          >
            <ForecastSummaryMini width={chartWidth} height={chartHeight} />
          </button>
          <button
            onClick={onNavigateToFocusSessions}
            className="shrink-0 hidden md:block cursor-pointer hover:opacity-80 transition-opacity"
            title={t('spotlight.viewConsistencyDetails')}
          >
            <ConsistencySparkline width={chartWidth} height={chartHeight} />
          </button>
          <div className="flex items-center gap-1 shrink-0">
            <Button size="sm" onClick={handleStart} className="gap-1.5 w-full sm:w-auto">
              {hasRunningTimer ? (
                <>
                  <ArrowRight className="h-3.5 w-3.5" />
                  {t('spotlight.jumpToTask')}
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" />
                  {t('spotlight.startWorking')}
                </>
              )}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={handleDismiss}
              aria-label={t('common.dismiss', 'Dismiss')}
              className="h-8 w-8 p-0 absolute right-2 top-2 sm:static sm:right-auto sm:top-auto"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
};