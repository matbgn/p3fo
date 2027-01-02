import { useEffect, Profiler, Suspense, lazy } from "react";
import { telemetryProfilerCallback } from "./telemetry";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { NotificationCenter } from "./components/NotificationCenter";
import { NotificationManager } from "./components/NotificationManager";
import { UserSection } from "./components/UserSection";
import { PersistenceProvider } from "@/lib/PersistenceProvider";
import { UserProvider } from "@/context/UserContext";
import { AccessProvider } from "@/context/AccessContext";
import { ScopeProvider } from "@/context/ScopeContext";
import { UserSettingsProvider } from "@/context/UserSettingsContext";
import { UsersProvider } from "@/context/UsersContext";
import { SettingsProvider } from "@/context/SettingsContext";
import { PomodoroProvider } from "@/context/PomodoroContext";
import { TravelerProvider } from "@/context/TravelerContext";
import { useTrackingPresencePublisher } from "@/hooks/useTrackingPresence";
import { PomodoroPiPWindow } from "@/components/PomodoroPiPWindow";
import { PomodoroFocusOverlay } from "@/components/PomodoroFocusOverlay";
import { PomodoroTransitionAlert } from "@/components/PomodoroTransitionAlert";
import Index from "./pages/Index";
import NotFound from "./pages/NotFound";
import { LoadingSpinner } from "./components/ui/loading-spinner";
import { LazyErrorBoundary } from "./components/ui/lazy-error-boundary";
// The public vote and moderation routes are not part of the board shell. Loading
// them on demand keeps the board's first paint from parsing the whole vote UI
// (including the rich-text proposal editor) before the board is interactive.
const PublicVotePage = lazy(() => import("./pages/PublicVotePage"));
const ModerationPopout = lazy(() => import("./components/voting/ModerationPopout"));
import { useReminderStore } from "./hooks/useReminders";
import { ViewProvider } from "@/context/ViewContext";
import { TourProvider } from "@/context/TourContext";
import { DEFAULT_TASKS_INITIALIZED_KEY } from "./hooks/useTasks";
import { destroyTravelerIdleState } from "@/lib/traveler-idle-state";
import { useSettingsContext } from "@/context/SettingsContext";
import { DEFAULT_FOCUS_MODE_CONFIG } from "@/lib/pomodoro-types";
import { useToast } from "@/hooks/use-toast";
import { useTranslation } from "react-i18next";
import { takeImportWarning } from "@/lib/import-notice";
import "@/i18n";

declare global {
  interface Window {
    _appStartupTime?: number;
  }
}

const queryClient = new QueryClient();

import { CursorOverlay } from "@/components/CursorOverlay";
import { DeepLinkTaskOpener } from "@/components/DeepLinkTaskOpener";
import { TASK_DEEP_LINK_PATH } from "@/lib/task-link";

const App = () => {
  const checkAndTriggerReminders = useReminderStore(state => state.checkAndTriggerReminders);
  const { toast } = useToast();
  const { t } = useTranslation();

  // A restore reloads the page, so a dropped reminder→task link warning is
  // queued across the reload and surfaced here once, after the restored data
  // is actually on screen.
  useEffect(() => {
    const droppedTaskLinks = takeImportWarning();
    if (droppedTaskLinks === null) return;
    toast({
      variant: 'destructive',
      title: t('dataImport.droppedTaskLinksTitle'),
      description: t('dataImport.droppedTaskLinks', { count: droppedTaskLinks }),
    });
  }, [t, toast]);

  useEffect(() => {
    import('@/lib/collaboration').then(({ ySystemState, clearCollaborationDocuments }) => {
      const observer = () => {
        const command = ySystemState.get('command') as { type: string, timestamp: number } | undefined;
        if (command && command.type === 'CLEAR_ALL') {
          const startupTime = window._appStartupTime || 0;
          if (command.timestamp > startupTime) {
            console.log('Received global CLEAR_ALL command. Wiping data...');
            clearCollaborationDocuments();
            localStorage.clear();
            localStorage.setItem(DEFAULT_TASKS_INITIALIZED_KEY, 'true');
            sessionStorage.clear();
            window.indexedDB.databases().then(dbs => {
              dbs.forEach(db => {
                if (db.name && db.name.includes('p3fo')) window.indexedDB.deleteDatabase(db.name);
              });
              window.indexedDB.deleteDatabase('p3fo-yjs-tasks');
            });

            setTimeout(() => window.location.reload(), 500);
          }
        }
      };
      ySystemState.observe(observer);
      window._appStartupTime = Date.now();

      return () => ySystemState.unobserve(observer);
    });
  }, []);

  useEffect(() => {
    return () => {
      destroyTravelerIdleState();
    };
  }, []);

  return (
    <Profiler id="Root-App" onRender={telemetryProfilerCallback}>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <PersistenceProvider>
            <UserProvider>
              <AccessProvider>
                <ScopeProvider>
                <UserSettingsProvider>
                  <UsersProvider>
                    <SettingsProvider>
                      <PomodoroProvider>
                        <TravelerProvider>
                          <TrackingPresencePublisher />
                          <TimerOverlays />
                          <ViewProvider>
                            <TourProvider>
                            <Toaster />
                            <Sonner />
                            <CursorOverlay />
                            <NotificationManager />
                            <div className="relative">
                              <BrowserRouter basename={import.meta.env.VITE_BASE_URL || "/p3fo"} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                                <LazyErrorBoundary>
                                  <DeepLinkTaskOpener />
                                  <Suspense
                                    fallback={
                                      <div className="flex min-h-screen items-center justify-center">
                                        <LoadingSpinner />
                                      </div>
                                    }
                                  >
                                    <Routes>
                                      <Route path="/v/:slug" element={<PublicVotePage />} />
                                      <Route path="/v/:slug/m/:token" element={<ModerationPopout />} />
                                      <Route path={TASK_DEEP_LINK_PATH} element={<Index />} />
                                      <Route path="/" element={<Index />} />
                                      <Route path="*" element={<NotFound />} />
                                    </Routes>
                                  </Suspense>
                                </LazyErrorBoundary>
                              </BrowserRouter>
                            </div>
                            </TourProvider>
                          </ViewProvider>
                        </TravelerProvider>
                      </PomodoroProvider>
                    </SettingsProvider>
                  </UsersProvider>
                </UserSettingsProvider>
                </ScopeProvider>
              </AccessProvider>
            </UserProvider>
          </PersistenceProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </Profiler>
  );
};

/** Announces this device's running timer to other clients (display-only). */
const TrackingPresencePublisher: React.FC = () => {
  useTrackingPresencePublisher();
  return null;
};

const TimerOverlays: React.FC = () => {
  const { settings } = useSettingsContext();
  const focusConfig = settings.focusModeConfig ?? DEFAULT_FOCUS_MODE_CONFIG;
  return (
    <>
      <PomodoroTransitionAlert />
      <PomodoroPiPWindow />
      {focusConfig.showFocusOverlay && <PomodoroFocusOverlay />}
    </>
  );
};

export default App;