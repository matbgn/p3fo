import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, History } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatSnapshotTimestamp } from '@/lib/board-snapshots';
import { formatWho5, resolveWho5 } from '@/lib/driving-metrics';
import type { SprintEntity, SprintTaskLike } from '@/lib/sprint-types';
import { cn } from '@/lib/utils';
import { CompactDrivingMetricSummary } from './DrivingMetricGrid';
import { SprintSnapshotView } from './SprintSnapshotView';

interface SprintHistoryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sprints: SprintEntity[];
  tasks: SprintTaskLike[];
  timeZone: string;
}

export function SprintHistoryDialog({
  open,
  onOpenChange,
  sprints,
  tasks,
  timeZone,
}: SprintHistoryDialogProps) {
  const { t, i18n } = useTranslation();
  const [selectedId, setSelectedId] = React.useState<string | null>(null);

  const closed = React.useMemo(
    () =>
      sprints
        .filter((sprint) => sprint.status === 'closed')
        .slice()
        .sort((a, b) =>
          (b.closedAt ?? b.endDate).localeCompare(a.closedAt ?? a.endDate),
        ),
    [sprints],
  );
  const selected = closed.find((sprint) => sprint.id === selectedId) ?? null;

  React.useEffect(() => {
    if (!open) setSelectedId(null);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-5xl overflow-hidden p-0">
        <DialogHeader className="border-b px-4 py-3 pr-12 sm:px-6 sm:py-4">
          <DialogTitle>{t('sprint.history.title', 'Sprint history')}</DialogTitle>
          <DialogDescription>
            {t(
              'sprint.history.description',
              'Read-only snapshots of closed sprints: burndown, key numbers, outcomes, retro and team well-being.',
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[calc(100dvh-8rem)] overflow-y-auto p-4 sm:p-6">
          {selected ? (
            <SprintSnapshotView
              sprint={selected}
              tasks={tasks}
              timeZone={timeZone}
              onBack={() => setSelectedId(null)}
            />
          ) : closed.length === 0 ? (
            <div className="rounded-lg bg-muted/40 p-8 text-center">
              <History className="mx-auto h-6 w-6 text-muted-foreground" />
              <p className="mt-2 text-sm font-medium">
                {t('sprint.history.empty', 'No closed sprint yet.')}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t(
                  'sprint.history.emptyHelp',
                  'Close a sprint to capture its burndown and retrospective.',
                )}
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {closed.map((sprint) => {
                const wellbeing = sprint.retro?.wellbeing ?? null;
                const driving = sprint.drivingMetrics;
                const { score: who5 } = resolveWho5(driving, wellbeing);
                const snapshot = Boolean(sprint.snapshot);
                return (
                  <button
                    key={sprint.id}
                    type="button"
                    onClick={() => setSelectedId(sprint.id)}
                    className="flex w-full items-start gap-3 rounded-lg bg-muted/40 p-3 text-left transition hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium">{sprint.name}</span>
                        <span
                          className={cn(
                            'rounded-full px-1.5 py-0.5 text-[10px] font-medium',
                            snapshot
                              ? 'bg-emerald-600/10 text-emerald-700 dark:text-emerald-300'
                              : 'bg-amber-600/10 text-amber-700 dark:text-amber-300',
                          )}
                        >
                          {snapshot
                            ? t('sprint.history.snapshot', 'Snapshot')
                            : t('sprint.history.reconstructed', 'Reconstructed')}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        {sprint.startDate} → {sprint.endDate}
                        {sprint.closedAt
                          ? ` · ${formatSnapshotTimestamp(sprint.closedAt, i18n.language)}`
                          : ''}
                      </div>
                      {driving ? (
                        <CompactDrivingMetricSummary
                          metrics={driving}
                          who5Override={who5}
                        />
                      ) : (
                        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                          <span>
                            {t(
                              'sprint.history.drivingMetricsNotCapturedShort',
                              'Driving metrics not captured',
                            )}
                          </span>
                        </div>
                      )}
                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                        <span>
                          {t('sprint.history.velocity', 'Velocity')}{' '}
                          <span className="font-semibold text-foreground">
                            {sprint.metrics.velocity} {t('task.pts', 'pts')}
                          </span>
                        </span>
                        <span>
                          {t('sprint.kpi.goalDone', 'Goal done')}{' '}
                          <span className="font-semibold text-foreground">
                            {sprint.metrics.scopeDonePoints} {t('task.pts', 'pts')}
                          </span>
                        </span>
                        {!driving && (
                          <span>
                            {t('sprint.history.who5Short', 'WHO-5')}{' '}
                            <span className="font-semibold text-foreground">
                              {formatWho5(wellbeing?.score)}
                            </span>
                          </span>
                        )}
                      </div>
                    </div>
                    <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" />
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
