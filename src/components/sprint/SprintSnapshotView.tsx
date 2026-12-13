import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, History } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { BurndownChart } from './BurndownChart';
import { DrivingMetricGrid } from './DrivingMetricGrid';
import { SprintCurationPanel } from './SprintCurationPanel';
import { usePersistence } from '@/hooks/usePersistence';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useUsersContext } from '@/context/UsersContext';
import { formatSnapshotTimestamp } from '@/lib/board-snapshots';
import { formatWho5, resolveWho5 } from '@/lib/driving-metrics';
import {
  SPRINT_RETRO_FIELDS,
  buildSprintSnapshot,
  groupRetroContributions,
  reconcileChecklist,
  resolveScopeOutcome,
  type SprintEntity,
  type SprintOutcome,
  type SprintRetroContribution,
  type SprintTaskLike,
  type SprintWellbeingAggregate,
} from '@/lib/sprint-types';
import { cn } from '@/lib/utils';

interface SprintSnapshotViewProps {
  sprint: SprintEntity;
  tasks: SprintTaskLike[];
  timeZone: string;
  onBack: () => void;
}

const OUTCOMES: SprintOutcome[] = ['done', 'carried', 'backlog', 'dropped'];

function Stat({
  label,
  value,
  hint,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
}) {
  return (
    <div className="min-w-0 rounded-md bg-background/60 p-2">
      <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums">{value}</div>
      {hint && <div className="text-[10px] text-muted-foreground">{hint}</div>}
    </div>
  );
}

export function SprintSnapshotView({
  sprint,
  tasks,
  timeZone,
  onBack,
}: SprintSnapshotViewProps) {
  const { t, i18n } = useTranslation();
  const persistence = usePersistence();
  const { userId } = useCurrentUser();
  const { users } = useUsersContext();
  // The server stores only an explicitly persisted trigram, but the rest of the
  // UI falls back to a trigram derived from the username (UsersContext). Use the
  // same resolved value here so a contributor without a stored trigram is not
  // shown as "???" in the closing report while the ceremony attributed their
  // note with a computed trigram.
  const authorTrigramById = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const user of users) {
      if (user.trigram) map.set(user.userId, user.trigram);
    }
    return map;
  }, [users]);
  const driving = sprint.drivingMetrics;
  // The close-time record is authoritative when it captured a WHO-5 value; a
  // live aggregate is only needed when the sprint captured none at all. Derive
  // presence from the shared resolution rule so a malformed recorded value is
  // treated as absent here exactly as it is when the block is rendered.
  const hasStoredWho5 = resolveWho5(driving, null).score !== null;
  const [liveWellbeing, setLiveWellbeing] = React.useState<SprintWellbeingAggregate | null>(null);
  const [wellbeingLoading, setWellbeingLoading] = React.useState(
    () => !sprint.retro?.wellbeing && !hasStoredWho5,
  );
  const snapshot = React.useMemo(
    () =>
      sprint.snapshot ??
      buildSprintSnapshot(sprint, tasks, timeZone, sprint.closedAt ?? sprint.updatedAt),
    [sprint, tasks, timeZone],
  );
  const reconstructed = !sprint.snapshot;
  const checklist = reconcileChecklist(sprint.retro?.checklist);
  const [contributions, setContributions] = React.useState<SprintRetroContribution[]>([]);
  const [contributionsLoading, setContributionsLoading] = React.useState(true);
  const [contributionsError, setContributionsError] = React.useState(false);

  React.useEffect(() => {
    if (sprint.retro?.wellbeing || hasStoredWho5) {
      setLiveWellbeing(null);
      setWellbeingLoading(false);
      return;
    }
    let cancelled = false;
    setLiveWellbeing(null);
    setWellbeingLoading(true);
    persistence
      .getSprintWellbeing(sprint.id, userId ?? '')
      .then((status) => {
        if (!cancelled) setLiveWellbeing(status.aggregate);
      })
      .catch((error) => {
        console.error('Error loading sprint well-being snapshot:', error);
      })
      .finally(() => {
        if (!cancelled) setWellbeingLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [persistence, sprint.id, sprint.retro?.wellbeing, hasStoredWho5, userId]);

  const wellbeing = sprint.retro?.wellbeing ?? liveWellbeing;
  // Single WHO-5 resolution shared by the grid and the retro block, matching the
  // history list: prefer the recorded driving-metrics value, then the retro/live
  // team aggregate.
  const { score: who5Score, count: who5Count } = resolveWho5(driving, wellbeing);

  React.useEffect(() => {
    let cancelled = false;
    setContributions([]);
    setContributionsError(false);
    setContributionsLoading(true);
    persistence
      .getSprintRetro(sprint.id, userId ?? '')
      .then((status) => {
        if (!cancelled) setContributions(status.contributions);
      })
      .catch((error) => {
        console.error('Error loading sprint retro contributions:', error);
        // A failed fetch must not fall through to the "no contributions"
        // empty state, which would misreport an error as a genuinely empty
        // closing report.
        if (!cancelled) setContributionsError(true);
      })
      .finally(() => {
        if (!cancelled) setContributionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [persistence, sprint.id, userId]);

  const groupedContributions = React.useMemo(
    () => groupRetroContributions(contributions),
    [contributions],
  );
  const hasContributions = groupedContributions.some((group) => group.entries.length > 0);
  const hasLegacyRetro = SPRINT_RETRO_FIELDS.some(
    ({ key }) => (sprint.retro?.[key] ?? '').trim().length > 0,
  );

  const outcomeCounts = React.useMemo(() => {
    const counts: Record<SprintOutcome, number> = {
      done: 0,
      carried: 0,
      backlog: 0,
      dropped: 0,
    };
    sprint.scope.forEach((item) => {
      counts[resolveScopeOutcome(item)] += 1;
    });
    return counts;
  }, [sprint.scope]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Button type="button" variant="ghost" size="sm" className="-ml-2 gap-1" onClick={onBack}>
            <ArrowLeft className="h-4 w-4" />
            {t('sprint.history.back', 'Back to history')}
          </Button>
          <h3 className="mt-2 text-lg font-semibold">{sprint.name}</h3>
          <p className="text-xs text-muted-foreground">
            {sprint.startDate} → {sprint.endDate}
            {sprint.closedAt
              ? ` · ${t('sprint.history.closedAt', 'Closed {{date}}', {
                  date: formatSnapshotTimestamp(sprint.closedAt, i18n.language),
                })}`
              : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
            {t('sprint.status.closed', 'Closed')}
          </span>
          <span
            className={cn(
              'rounded-full px-2 py-0.5 text-[11px] font-medium',
              reconstructed
                ? 'bg-amber-600/10 text-amber-700 dark:text-amber-300'
                : 'bg-emerald-600/10 text-emerald-700 dark:text-emerald-300',
            )}
          >
            {reconstructed
              ? t('sprint.history.reconstructed', 'Reconstructed')
              : t('sprint.history.snapshot', 'Snapshot')}
          </span>
        </div>
      </div>

      <p className="text-[11px] text-muted-foreground">
        <History className="mr-1 inline h-3 w-3" />
        {t('sprint.history.capturedAt', 'Captured {{date}}', {
          date: formatSnapshotTimestamp(snapshot.capturedAt, i18n.language),
        })}
      </p>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label={t('sprint.kpi.goal', 'Sprint goal')} value={`${sprint.metrics.committedPoints} ${t('task.pts', 'pts')}`} />
        <Stat label={t('sprint.kpi.goalDone', 'Goal done')} value={`${sprint.metrics.scopeDonePoints} ${t('task.pts', 'pts')}`} hint={`${sprint.metrics.completionPct}%`} />
        <Stat label={t('sprint.kpi.impactDone', 'Impact done')} value={`${sprint.metrics.achievedPoints} ${t('task.pts', 'pts')}`} />
        <Stat label={t('sprint.kpi.remaining', 'Remaining')} value={`${sprint.metrics.remainingToTarget} ${t('task.pts', 'pts')}`} />
        <Stat label={t('sprint.history.velocity', 'Velocity')} value={`${sprint.metrics.velocity} ${t('task.pts', 'pts')}`} />
        <Stat label={t('sprint.history.error', 'Error')} value={`${sprint.metrics.errorPct}%`} />
      </div>

      <section>
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <h4 className="text-sm font-semibold">
            {t('sprint.history.drivingMetrics', 'Driving metrics record')}
          </h4>
          {driving && (
            <span className="text-[11px] text-muted-foreground">
              {t('sprint.history.capturedAt', 'Captured {{date}}', {
                date: formatSnapshotTimestamp(driving.capturedAt, i18n.language),
              })}
            </span>
          )}
        </div>
        {driving ? (
          <DrivingMetricGrid
            metrics={driving}
            previous={null}
            who5Fallback={
              wellbeing ? { score: wellbeing.score, count: wellbeing.count } : undefined
            }
          />
        ) : (
          <div className="rounded-lg bg-muted/40 p-4 text-xs text-muted-foreground">
            {t(
              'sprint.history.drivingMetricsNotCaptured',
              'No driving-metrics record was captured for this sprint.',
            )}
          </div>
        )}
      </section>

      <section>
        <h4 className="mb-2 text-sm font-semibold">
          {t('sprint.history.capacity', 'Sprint capacity matrix')}
        </h4>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          <Stat label={t('sprint.capacity.theoretical', 'Theoretical')} value={`${sprint.capacity.theoreticalPoints} ${t('task.pts', 'pts')}`} />
          <Stat label={t('sprint.history.practice', 'Practice')} value={`${sprint.capacity.practicePct}%`} />
          <Stat label={t('sprint.capacity.corrected', 'Corrected')} value={`${sprint.capacity.correctedPct.toFixed(2)}%`} />
          <Stat label={t('sprint.capacity.target', 'Target')} value={`${sprint.capacity.targetPoints} ${t('task.pts', 'pts')}`} />
          <Stat label={t('sprint.history.lastTheoretical', 'Last theoretical')} value={`${sprint.metrics.lastTheoreticalPoints} ${t('task.pts', 'pts')}`} />
          <Stat label={t('sprint.history.workingDays', 'Working days')} value={sprint.capacity.workingDays} />
          <Stat label={t('sprint.history.impedimentDays', 'Impediment days')} value={sprint.capacity.impedimentDays} />
          <Stat label={t('sprint.capacity.costPerDay', 'Cost per impediment day')} value={`${sprint.capacity.costPerDayPct.toFixed(2)}%`} />
        </div>
      </section>

      <section>
        <h4 className="mb-2 text-sm font-semibold">{t('sprint.history.burndown', 'Burndown at close')}</h4>
        <BurndownChart sprint={sprint} points={snapshot.burndown} allowExpand={false} />
      </section>

      <section>
        <h4 className="mb-2 text-sm font-semibold">{t('sprint.history.scope', 'Sprint goal and outcomes')}</h4>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {OUTCOMES.map((outcome) => (
            <div key={outcome} className="rounded-md bg-muted/40 p-2 text-center">
              <div className="text-lg font-semibold tabular-nums">{outcomeCounts[outcome]}</div>
              <div className="text-[10px] text-muted-foreground">
                {t(`sprint.outcome.${outcome}`, outcome)}
              </div>
            </div>
          ))}
        </div>
        <div className="mt-2 max-h-72 space-y-1 overflow-auto rounded-lg bg-muted/40 p-2">
          {sprint.scope.map((item) => (
            <div key={item.taskId} className="flex items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-background/60">
              <span className="min-w-0 flex-1 leading-snug">{item.title}</span>
              <span className="shrink-0 rounded-full bg-background/60 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {t(
                  `sprint.outcome.${resolveScopeOutcome(item)}`,
                  resolveScopeOutcome(item),
                )}
              </span>
              <span className="w-10 shrink-0 text-right text-xs font-semibold tabular-nums">
                {item.points} {t('task.pts', 'pts')}
              </span>
            </div>
          ))}
          {sprint.scope.length === 0 && (
            <p className="py-4 text-center text-xs text-muted-foreground">
              {t('sprint.history.noScope', 'No scope was committed.')}
            </p>
          )}
        </div>
      </section>

      <section>
        <h4 className="mb-2 text-sm font-semibold">
          {t('sprint.history.contributions', 'Team contributions')}
        </h4>
        <div className="rounded-lg bg-muted/40 p-4">
          {contributionsLoading ? (
            <p className="text-xs text-muted-foreground">{t('common.loading', 'Loading...')}</p>
          ) : hasContributions ? (
            <div className="space-y-4">
              {groupedContributions.map(({ key, label, entries }) =>
                entries.length === 0 ? null : (
                  <div key={key}>
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                      {t(`sprint.retro.${key}`, label)}
                    </div>
                    <div className="mt-1.5 space-y-2">
                      {entries.map((entry) => (
                        <div
                          key={`${key}-${entry.userId}`}
                          className="flex items-start gap-2 rounded-md bg-background/50 p-2"
                        >
                          <span
                            title={entry.username || undefined}
                            className="shrink-0 rounded bg-background px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground"
                          >
                            {authorTrigramById.get(entry.userId)
                              || entry.trigram
                              || t('sprint.history.unknownAuthor', '???')}
                          </span>
                          <p className="min-w-0 whitespace-pre-wrap text-xs leading-relaxed">
                            {entry.text}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                ),
              )}
            </div>
          ) : hasLegacyRetro ? (
            <>
              <p className="mb-2 text-[11px] text-muted-foreground">
                {t(
                  'sprint.history.legacyNotes',
                  'Shared notes recorded before per-person contributions.',
                )}
              </p>
              <div className="grid gap-4 md:grid-cols-2">
                {SPRINT_RETRO_FIELDS.map(({ key, label }) => {
                  const value = sprint.retro?.[key]?.trim();
                  return (
                    <div key={key}>
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                        {t(`sprint.retro.${key}`, label)}
                      </div>
                      <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed">
                        {value || t('sprint.history.emptyEntry', 'No entry.')}
                      </p>
                    </div>
                  );
                })}
              </div>
            </>
          ) : contributionsError ? (
            <p className="text-xs text-destructive">
              {t(
                'sprint.history.contributionsError',
                'Could not load team contributions. Please try again later.',
              )}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t('sprint.history.noContributions', 'No team contributions were recorded.')}
            </p>
          )}
          <div className="mt-4 border-t pt-3">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              {t('sprint.retro.who5Title', 'WHO-5 well-being index')}
            </div>
            {who5Score !== null ? (
              <div className="mt-1 flex flex-wrap items-baseline gap-2">
                <span className="text-2xl font-semibold tabular-nums">{formatWho5(who5Score)}</span>
                <span className="text-xs text-muted-foreground">
                  {t('sprint.history.who5Aggregate', '{{count}} responses · team aggregate only', {
                    count: who5Count,
                  })}
                </span>
              </div>
            ) : wellbeingLoading ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {t('common.loading', 'Loading...')}
              </p>
            ) : (
              <p className="mt-1 text-xs text-muted-foreground">
                {t('sprint.history.who5None', 'No team aggregate recorded.')}
              </p>
            )}
            <p className="mt-1 text-[11px] text-muted-foreground">
              {t(
                'sprint.retro.who5Privacy',
                'One response per person per sprint. Only the team aggregate is visible; individual answers are never shown.',
              )}
            </p>
          </div>
        </div>
      </section>

      <section>
        <h4 className="mb-2 text-sm font-semibold">{t('sprint.history.curation', 'Curation snapshot')}</h4>
        <SprintCurationPanel report={snapshot.curation} checklist={checklist} readOnly />
      </section>

      <p className="pb-2 text-[11px] text-muted-foreground">
        {t('sprint.history.readOnly', 'Read-only historical view. Restoring a closed sprint is not supported.')}
      </p>
    </div>
  );
}
