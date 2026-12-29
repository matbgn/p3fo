import React, { Suspense, useEffect, useState, useCallback } from "react";
import { useTranslation } from 'react-i18next';
const TaskBoard = React.lazy(() => import("@/components/TaskBoard"));
const KanbanBoard = React.lazy(() => import("@/components/KanbanBoard"));
import { ViewSwitcher } from "@/components/ViewSwitcher";
const Timetable = React.lazy(() => import("@/components/Timetable").then(m => ({ default: m.Timetable })));
const ProgramTopView = React.lazy(() => import("@/components/ProgramTopView"));
import SettingsPage from "./SettingsPage";
const MetricsPage = React.lazy(() => import("./MetricsPage"));
const VotingPage = React.lazy(() => import("./VotingPage"));


import { useUserSettingsContext } from "@/context/UserSettingsContext";
import { useTour } from "@/context/TourContext";
import { PRODUCT_TOUR_VERSION } from "@/components/tour/tour-steps";
const PlanView = React.lazy(() => import("@/components/PlanView"));
const CelebrationView = React.lazy(() => import("@/components/CelebrationView"));
const DreamTopView = React.lazy(() => import("@/components/DreamTopView"));
import { useViewNavigation } from "@/hooks/useView";
import { isModuleEffectivelyDisabled, type ModuleId } from "@/lib/persistence-types";
import { hasAnyWorkspaceData } from "@/lib/has-workspace-data";

import { CompactnessSelector } from "@/components/CompactnessSelector";
import { NotificationCenter } from "@/components/NotificationCenter";
import { UserSection } from "@/components/UserSection";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { HeaderOptionsMenu } from "@/components/HeaderOptionsMenu";
import { QuickTimer } from "@/components/QuickTimer";
import { UmbrellaNavigation } from "@/components/UmbrellaNavigation";
import { ScopeMenu } from "@/components/structure/ScopeMenu";
import { GlobalFocusModeToggle } from "@/components/GlobalFocusModeToggle";
import { NextTaskSpotlight } from "@/components/NextTaskSpotlight";
import { ConfirmModalHost } from "@/components/ConfirmModalHost";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { LazyErrorBoundary } from "@/components/ui/lazy-error-boundary";
import ExampleDataModal, { EXAMPLE_DATA_PROMPTED_KEY } from "@/components/ExampleDataModal";
import { useHasTasks } from "@/hooks/useTasks";
import { useSprintAutoCloseSweep } from "@/hooks/useSprints";

const LazyWrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { t } = useTranslation();
  return (
    <LazyErrorBoundary>
      <Suspense fallback={<LoadingSpinner label={t('common.loading')} />}>
        {children}
      </Suspense>
    </LazyErrorBoundary>
  );
};

// Styles for the keep-alive view slots.
// content-visibility:hidden tells the browser to skip layout+paint for hidden subtrees.
// This is far cheaper than display:none which forces full layout recalculation on toggle.
const hiddenStyle: React.CSSProperties = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  contentVisibility: "hidden" as any,
  position: "absolute",
  width: 0,
  height: 0,
  overflow: "hidden",
  pointerEvents: "none",
};
const activeStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  flex: 1,
  minHeight: 0,
};

const Index: React.FC = () => {
  useSprintAutoCloseSweep();
  const { view, setView, focusedTaskId, handleFocusOnTask, disabledModules, navigateTo } = useViewNavigation();

  const handleNavigateToFocusSessions = useCallback(() => {
    navigateTo('metrics', 'focus-sessions');
  }, [navigateTo]);
  const handleNavigateToBurndown = useCallback(() => {
    navigateTo('metrics', 'burndown');
  }, [navigateTo]);
  const handleNavigateToForecast = useCallback(() => {
    navigateTo('metrics', 'forecast');
  }, [navigateTo]);
  const { userSettings, loading: userSettingsLoading, userId } = useUserSettingsContext();
  const { startTour } = useTour();
  const hasTasks = useHasTasks();

  // Track which views have been mounted (lazy-mount on first visit, keep-alive after)
  const [mountedViews, setMountedViews] = React.useState<Set<string>>(() => new Set([view]));

  // Global focus mode state driven by body data attribute
  const [isGlobalFocusMode, setIsGlobalFocusMode] = useState(false);

  // Umbrella overlay open state
  const [umbrellaOpen, setUmbrellaOpen] = useState(false);
  // The product tour opens the umbrella to demonstrate it; in that case the
  // overlay is shown above the tour dimmer and must not steal keyboard focus
  // from the tour popover.
  const [tourUmbrella, setTourUmbrella] = useState(false);

  // Example-data onboarding modal: show only when the user has not completed
  // onboarding and the workspace holds no data at all (no tasks, no other
  // users, no salaries, votes, circles, boards, …). The "prompted" flag only
  // suppresses the prompt for the CURRENT workspace generation: if the
  // workspace has been emptied again (clear-all, DB reset), the empty
  // data-check wins and the prompt is offered once more.
  const [exampleModalOpen, setExampleModalOpen] = useState(false);
  // Whether the async example-data gate has finished deciding. The tour must
  // not start until this settles, or it can race the modal (start on top of it
  // when the check is slow) or be skipped (when the gate only mutates
  // localStorage and triggers no re-render).
  const [exampleGateSettled, setExampleGateSettled] = useState(false);
  React.useEffect(() => {
    if (userSettingsLoading) return;
    if (userSettings.hasCompletedOnboarding) {
      setExampleGateSettled(true);
      return;
    }
    // Defer until tasks have been loaded so we don't flash the modal over
    // data that's still hydrating from persistence.
    if (hasTasks) {
      setExampleGateSettled(true);
      return;
    }
    let cancelled = false;
    setExampleGateSettled(false);
    import("@/lib/persistence-factory").then(async m => {
      const adapter = await m.getPersistenceAdapter();
      const hasData = await hasAnyWorkspaceData(adapter, userId || null);
      if (cancelled) return;
      if (hasData) {
        // Mark as prompted so this real data set is not proposed over
        localStorage.setItem(EXAMPLE_DATA_PROMPTED_KEY, 'true');
        setExampleGateSettled(true);
        return;
      }
      setExampleModalOpen(true);
      setExampleGateSettled(true);
    }).catch(err => {
      console.error('Example data gate check failed:', err);
      if (!cancelled) setExampleGateSettled(true);
    });
    return () => { cancelled = true; };
  }, [userSettingsLoading, userSettings.hasCompletedOnboarding, userId, hasTasks]);

  // Product tour: start once after onboarding is complete and the example-data
  // prompt has been answered. Keep this last in the first-run flow so a modal
  // never competes with the tour overlay.
  const autoTourStartedRef = React.useRef(false);
  React.useEffect(() => {
    if (userSettingsLoading) return;
    // Wait for the example-data gate so the tour never races the onboarding
    // modal (and is not skipped by a localStorage-only gate result).
    if (!exampleGateSettled) return;
    if (exampleModalOpen) return;
    // Onboarding flips to true only once a task exists. Users who answer the
    // example-data prompt by starting empty never flip it, so also honour an
    // answered prompt — otherwise the first-run tour never starts for them.
    const onboardingSettled =
      userSettings.hasCompletedOnboarding ||
      localStorage.getItem(EXAMPLE_DATA_PROMPTED_KEY) === 'true';
    if (!onboardingSettled) return;
    if (
      userSettings.hasSeenProductTour &&
      (userSettings.productTourVersion ?? 0) >= PRODUCT_TOUR_VERSION
    ) {
      return;
    }
    if (autoTourStartedRef.current) return;

    const timer = window.setTimeout(() => {
      autoTourStartedRef.current = true;
      // Start on the view the user is already on: forcing the focus board here
      // would mount TaskBoard during first load and regress the render budget.
      void startTour();
    }, 600);
    return () => window.clearTimeout(timer);
  }, [
    userSettingsLoading,
    exampleGateSettled,
    userSettings.hasCompletedOnboarding,
    userSettings.hasSeenProductTour,
    userSettings.productTourVersion,
    exampleModalOpen,
    startTour,
  ]);

  const toggleUmbrella = useCallback(() => {
    setUmbrellaOpen(prev => !prev);
  }, []);

  // The product tour opens the umbrella for its "umbrella" step so the user
  // sees the real navigation overlay instead of only reading about it.
  React.useEffect(() => {
    const onTourUmbrella = (event: Event) => {
      const detail = (event as CustomEvent<{ open?: boolean }>).detail;
      const open = Boolean(detail?.open);
      setTourUmbrella(open);
      setUmbrellaOpen(open);
    };
    window.addEventListener('p3fo:tour-umbrella', onTourUmbrella as EventListener);
    return () => window.removeEventListener('p3fo:tour-umbrella', onTourUmbrella as EventListener);
  }, []);

  React.useEffect(() => {
    setMountedViews(prev => {
      if (prev.has(view)) return prev;
      const next = new Set(prev);
      next.add(view);
      return next;
    });
  }, [view]);

  // Remove disabled modules from mounted views (unmount them).
  // Sub-module entries (e.g. "plan.circles") only toggle a sub-view inside the
  // parent view, so they must NOT unmount the whole parent. Also never unmount
  // the currently active view: settings can load/refresh after the user has
  // already navigated, and removing it would blank the screen. Group parents
  // ("tools", "timer") are virtual and never unmount anything themselves;
  // their children are unmounted through their own entries.
  React.useEffect(() => {
    if (disabledModules.length === 0) return;
    setMountedViews(prev => {
      const next = new Set(prev);
      let changed = false;
      for (const m of disabledModules) {
        if (m.includes('.') || m === 'tools' || m === 'timer') continue;
        if (next.has(m) && m !== view) {
          next.delete(m);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [disabledModules, view]);

  React.useEffect(() => {
    const onChange = (e: CustomEvent) => setIsGlobalFocusMode(e.detail.active);
    window.addEventListener('focusmodechange', onChange as EventListener);
    return () => window.removeEventListener('focusmodechange', onChange as EventListener);
  }, []);

  // Global Ctrl+K / Cmd+K shortcut to toggle umbrella
  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        toggleUmbrella();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [toggleUmbrella]);

  // Touch devices have no Ctrl+K: a 3-finger tap opens the umbrella.
  // The listener must be non-passive so preventDefault() also suppresses
  // text selection / emulated mouse events after the gesture.
  React.useEffect(() => {
    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length < 3 || umbrellaOpen) return;
      e.preventDefault();
      setUmbrellaOpen(true);
    };
    window.addEventListener('touchstart', handleTouchStart, { passive: false });
    return () => window.removeEventListener('touchstart', handleTouchStart);
  }, [umbrellaOpen]);

  // Global F11 shortcut: toggles focus mode for the currently active view
  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F11') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('togglefocusmode', { detail: { viewId: view } }));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [view]);

  // Track active view on body for per-view focus mode providers
  React.useEffect(() => {
    document.body.dataset.activeView = view;
  }, [view]);

  const handleViewChange = React.useCallback((newView: typeof view) => {
    setView(newView);
  }, [setView]);



  // Memoize each view element so switching tabs doesn't reconcile them.
  // Each element is re-created only when its own dependencies change, not when `view` changes.
  const focusView = React.useMemo(() => <LazyWrapper><TaskBoard focusedTaskId={focusedTaskId} onFocusOnTask={handleFocusOnTask} /></LazyWrapper>, [focusedTaskId, handleFocusOnTask]);
  const kanbanView = React.useMemo(() => <LazyWrapper><KanbanBoard onFocusOnTask={handleFocusOnTask} highlightedTaskId={focusedTaskId} /></LazyWrapper>, [handleFocusOnTask, focusedTaskId]);
  const timetableView = React.useMemo(() => <LazyWrapper><Timetable onJumpToTask={handleFocusOnTask} /></LazyWrapper>, [handleFocusOnTask]);
  const programView = React.useMemo(() => <LazyWrapper><ProgramTopView /></LazyWrapper>, []);
  const planView = React.useMemo(() => <LazyWrapper><PlanView onFocusOnTask={handleFocusOnTask} /></LazyWrapper>, [handleFocusOnTask]);
  const isCelebrationActive = view === "celebration";
  const isDreamActive = view === "dream";
  const celebrationView = React.useMemo(() => <LazyWrapper><CelebrationView onFocusOnTask={handleFocusOnTask} isActive={isCelebrationActive} /></LazyWrapper>, [handleFocusOnTask, isCelebrationActive]);
  const dreamView = React.useMemo(() => <LazyWrapper><DreamTopView onFocusOnTask={handleFocusOnTask} isActive={isDreamActive} /></LazyWrapper>, [handleFocusOnTask, isDreamActive]);
  const metricsView = React.useMemo(() => <LazyWrapper><MetricsPage activeView={view} /></LazyWrapper>, [view]);
  const votingView = React.useMemo(() => <LazyWrapper><VotingPage /></LazyWrapper>, []);
  const settingsView = React.useMemo(() => <SettingsPage />, []);

  return (
      <div className={`flex flex-col h-screen bg-background ${isGlobalFocusMode ? 'focus-mode-active' : ''}`}>
      <header className={`shrink-0 border-b transition-all duration-300 ${isGlobalFocusMode ? 'hidden' : 'block'}`}>
        <div className="container mx-auto px-4 py-3 sm:py-4">
          <ViewSwitcher
            value={view}
            onChange={handleViewChange}
            disabledModules={disabledModules}
            utilityItems={
              <>
                <span className="hidden min-[620px]:inline-flex">
                  <NotificationCenter />
                </span>
                <span className="hidden min-[620px]:inline-flex">
                  <UserSection />
                </span>
                <span className="hidden md:inline-flex">
                  <LanguageSwitcher />
                </span>
                {/* Card density joins the utility row from md up to lg; above lg it sits with the timer */}
                <span className="hidden md:inline-flex lg:hidden">
                  <CompactnessSelector />
                </span>
                {/* Focus joins the utility row from md up to 900px; from 900px it sits with the timer */}
                <span className="hidden md:inline-flex min-[900px]:hidden">
                  <GlobalFocusModeToggle activeViewId={view} compact />
                </span>
                <HeaderOptionsMenu activeViewId={view} />
              </>
            }
          />
          <div className="mt-2 flex flex-wrap items-center gap-2 lg:grid lg:grid-cols-[auto_minmax(0,1fr)_auto]">
            <div className="shrink-0">
              <ScopeMenu />
            </div>
            <div data-tour="quick-timer" className="min-w-[250px] flex-1 sm:min-w-0 lg:flex lg:min-w-0 lg:justify-center">
              <QuickTimer onJumpToTask={handleFocusOnTask} />
            </div>
            {/* From 900px up, Focus sits on the timer row; the density slider joins it above lg */}
            <div className="hidden min-[900px]:flex items-center gap-2 ml-auto shrink-0 lg:ml-0 lg:justify-self-end">
              <CompactnessSelector className="hidden lg:flex" />
              <GlobalFocusModeToggle activeViewId={view} />
            </div>
          </div>
        </div>
      </header>

      {/* Slim bar that stays visible even in focus mode */}
      {isGlobalFocusMode && (
        <div className="flex items-center justify-end gap-2 px-4 py-1 border-b bg-background/95 backdrop-blur-sm">
          <CompactnessSelector />
          <GlobalFocusModeToggle activeViewId={view} />
        </div>
      )}

      <main className={`flex flex-1 min-h-0 flex-col px-4 sm:px-8 md:px-12 py-4 sm:py-8 transition-all duration-300 ${isGlobalFocusMode ? 'px-0 py-0' : ''}`}>
        {!isGlobalFocusMode && (
          <div data-tour="next-task" className="mb-3 space-y-2">
            <NextTaskSpotlight onFocusOnTask={handleFocusOnTask} onNavigateToFocusSessions={handleNavigateToFocusSessions} onNavigateToBurndown={handleNavigateToBurndown} onNavigateToForecast={handleNavigateToForecast} />
          </div>
        )}
        {/* Keep-alive: mount on first visit, hide with content-visibility:hidden, skip reconciliation via useMemo */}
        {/* content-visibility:hidden tells the browser to skip layout+paint entirely for hidden views */}
        {/* Disabled modules (directly or via group parent) are completely excluded from rendering */}
        {!isModuleEffectivelyDisabled(disabledModules, 'focus') && (
        <div style={view === "focus" ? activeStyle : hiddenStyle}>
          {mountedViews.has("focus") && focusView}
        </div>
        )}
        {!isModuleEffectivelyDisabled(disabledModules, 'kanban') && (
        <div style={view === "kanban" ? activeStyle : hiddenStyle}>
          {mountedViews.has("kanban") && kanbanView}
        </div>
        )}
        {!isModuleEffectivelyDisabled(disabledModules, 'timetable') && (
        <div style={view === "timetable" ? activeStyle : hiddenStyle}>
          {mountedViews.has("timetable") && timetableView}
        </div>
        )}
        {!isModuleEffectivelyDisabled(disabledModules, 'program') && (
        <div style={view === "program" ? activeStyle : hiddenStyle}>
          {mountedViews.has("program") && programView}
        </div>
        )}
        {!isModuleEffectivelyDisabled(disabledModules, 'plan') && (
        <div style={view === "plan" ? activeStyle : hiddenStyle}>
          {mountedViews.has("plan") && planView}
        </div>
        )}
        {!isModuleEffectivelyDisabled(disabledModules, 'celebration') && (
        <div style={view === "celebration" ? activeStyle : hiddenStyle}>
          {mountedViews.has("celebration") && celebrationView}
        </div>
        )}
        {!isModuleEffectivelyDisabled(disabledModules, 'dream') && (
        <div style={view === "dream" ? activeStyle : hiddenStyle}>
          {mountedViews.has("dream") && dreamView}
        </div>
        )}
        {!isModuleEffectivelyDisabled(disabledModules, 'metrics') && (
        <div style={view === "metrics" ? activeStyle : hiddenStyle}>
          {mountedViews.has("metrics") && metricsView}
        </div>
        )}
        {!isModuleEffectivelyDisabled(disabledModules, 'voting') && (
        <div style={view === "voting" ? activeStyle : hiddenStyle}>
          {mountedViews.has("voting") && votingView}
        </div>
        )}
        {!isModuleEffectivelyDisabled(disabledModules, 'settings') && (
        <div style={view === "settings" ? activeStyle : hiddenStyle}>
          {mountedViews.has("settings") && settingsView}
        </div>
        )}
      </main>

      {/* Invisible anchor used by the product tour to frame the umbrella
          overlay; it mirrors the circular menu's position even while closed. */}
      <div
        data-tour="umbrella-anchor"
        aria-hidden="true"
        style={{ top: 'calc(50% + 1.875rem)' }}
        className="pointer-events-none fixed left-1/2 h-96 w-96 -translate-x-1/2 -translate-y-1/2"
      />
      <UmbrellaNavigation
        open={umbrellaOpen}
        onClose={() => setUmbrellaOpen(false)}
        onFocusOnTask={handleFocusOnTask}
        autoFocusSearch={!tourUmbrella}
        elevatedForTour={tourUmbrella}
      />
      <ExampleDataModal open={exampleModalOpen} onOpenChange={setExampleModalOpen} />
      <ConfirmModalHost />
    </div>
  );
};

export default Index;