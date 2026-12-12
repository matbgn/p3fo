import React from 'react';
import { useMatch, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAllTasks } from '@/hooks/useAllTasks';
import { useTasks, getAllTasksSnapshot } from '@/hooks/useTasks';
import { Button } from '@/components/ui/button';
import { parseOccurrenceId } from '@/lib/recurrence/engine';
import { TASK_DEEP_LINK_PATH } from '@/lib/task-link';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

// The editor (and its BlockNote rich-text dependency) is only needed once a
// task actually resolves. Load it on demand so a `/task/:taskId` route does not
// pull the editor chunk into the initial bundle for every other route.
const TaskEditorDialog = React.lazy(() =>
  import('@/components/planner/TaskEditorDialog').then((module) => ({
    default: module.TaskEditorDialog,
  })),
);

/**
 * Opens a task from a shared `/task/:taskId` link. Rendered once inside the
 * router so the link works for every view and for recurring occurrences, which
 * are materialised on demand before the editor opens.
 */
export const DeepLinkTaskOpener: React.FC = () => {
  const match = useMatch(TASK_DEEP_LINK_PATH);
  const [searchParams] = useSearchParams();
  // Shared links use `?task=` so static hosts can serve `index.html`; keep the
  // `/task/:taskId` path working for in-app and legacy navigations.
  const taskId = match?.params.taskId ?? searchParams.get('task') ?? undefined;

  if (!taskId) return null;

  return <DeepLinkTaskHandler key={taskId} taskId={taskId} />;
};

const DeepLinkTaskHandler: React.FC<{ taskId: string }> = ({ taskId }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { tasks, isFullList } = useAllTasks({ includeRecurring: true, allScopes: true });
  // `useAllTasks` can expose the full workspace, but the editor's mutations write
  // through the module store, which is a user-filtered subset when a Kanban user
  // filter is active. Resolve the writable set too so a link to a task outside
  // that subset does not open an editor whose saves silently do nothing. The
  // module store is the full readable set (not active-subtree filtered), so a
  // link into another scope is still resolvable.
  const { materializeRecurringOccurrence } = useTasks({ includeRecurring: true });
  const writableTasks = getAllTasksSnapshot();
  const [missing, setMissing] = React.useState(false);
  const materializeAttemptedRef = React.useRef<string | null>(null);

  // Resolve against the live store on every render. Keeping the task object in
  // state froze the editor on the values it had when the link opened, so edits
  // saved through it later appeared to revert.
  const task = tasks.find((candidate) => candidate.id === taskId && !candidate.deletedAt) ?? null;
  const isWritable = task
    ? writableTasks.some((candidate) => candidate.id === task.id)
    : false;

  const close = React.useCallback(() => {
    navigate('/', { replace: true });
  }, [navigate]);

  React.useEffect(() => {
    if (task) return;
    if (materializeAttemptedRef.current === taskId) return;

    const occurrence = parseOccurrenceId(taskId);
    if (!occurrence) return;

    // Do not materialise until the complete workspace list has loaded. While a
    // user filter is active, `tasks` is initially the filtered subset, so an
    // occurrence that exists outside the filter is invisible here; recreating it
    // would overwrite the real occurrence's per-occurrence assignee/status/
    // overrides. `isFullList` flips to true once the full fetch resolves.
    if (!isFullList) return;

    // Wait until the series template is loaded before materialising; the
    // materialiser needs its recurrence rule and anchor date.
    const series = tasks.find((candidate) => candidate.id === occurrence.seriesId);
    if (!series) return;

    // The occurrence may already exist in the workspace but outside the filtered
    // writable store. Check the full list (not only `writableTasks`) so an
    // existing occurrence is never recreated; route it to the unavailable path.
    if (tasks.some((candidate) => candidate.id === taskId)) {
      setMissing(true);
      return;
    }

    // Materialising writes an occurrence into the module store, which is a
    // user-filtered subset when a filter is active. If the series is outside
    // that subset, do not materialise: that would inject an occurrence of a
    // series this user cannot edit. Materialise from the writable set so the
    // read and the write agree. Return rather than marking missing so a store
    // that is still hydrating can recover; the timeout below handles a series
    // that never becomes writable.
    if (!writableTasks.some((candidate) => candidate.id === occurrence.seriesId)) {
      return;
    }

    materializeAttemptedRef.current = taskId;
    void materializeRecurringOccurrence(occurrence.seriesId, occurrence.date, {}, writableTasks)
      .then((id) => {
        if (!id) setMissing(true);
      })
      .catch(() => setMissing(true));
  }, [isFullList, materializeRecurringOccurrence, task, taskId, tasks, writableTasks]);

  // A missing task should not flash while the workspace hydrates.
  React.useEffect(() => {
    if (task || missing) return;
    const timer = window.setTimeout(() => setMissing(true), 4000);
    return () => window.clearTimeout(timer);
  }, [missing, task]);

  if (task && isWritable) {
    return (
      <React.Suspense fallback={null}>
        <TaskEditorDialog
          task={task}
          open
          defaultTab="card"
          onOpenChange={(open) => {
            if (!open) close();
          }}
        />
      </React.Suspense>
    );
  }

  // A resolved-but-unwritable task (outside the active user filter) is treated
  // like a missing one: the not-found copy already explains it may belong to
  // another workspace, and opening a non-persisting editor would be worse.
  if (missing || task) {
    return (
      <Dialog open onOpenChange={(open) => !open && close()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('task.deepLink.notFoundTitle')}</DialogTitle>
            <DialogDescription>{t('task.deepLink.notFoundDescription')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={close}>{t('task.deepLink.backToBoard')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return null;
};
