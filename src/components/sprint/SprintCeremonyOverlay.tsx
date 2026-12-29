import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ArrowRight, BarChart3, Check, History, Info, Plus, Target, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { UserAvatar } from '@/components/UserAvatar';
import { useSprints, toSprintTask } from '@/hooks/useSprints';
import { SprintCurationPanel } from './SprintCurationPanel';
import { BurndownChart } from './BurndownChart';
import { SprintHistoryDialog } from './SprintHistoryDialog';
import { SprintDrivingMetricsReportDialog } from './SprintDrivingMetricsReportDialog';
import { usePersistence } from '@/hooks/usePersistence';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useUsersContext } from '@/context/UsersContext';
import { useAccess } from '@/hooks/useAccess';
import { getActiveScopeId, isScopeInActiveScope } from '@/lib/scope-state';
import { captureSprintDrivingMetrics, who5CaptureFields } from '@/lib/driving-metrics';
import { QOL_DIMENSION_KEYS, resolveQliAggregate } from '@/lib/qol-scoring';
import type { SprintWellbeingStatus } from '@/lib/persistence-types';
import { useAllTasks } from '@/hooks/useAllTasks';
import { useSettingsContext } from '@/context/SettingsContext';
import { AutoClosePanel } from './AutoClosePanel';
import { sortTasks } from '@/utils/taskSorting';
import {
  SPRINT_RETRO_FIELDS,
  RETRO_CONTRIBUTION_MAX_LENGTH,
  normalizeRetroContribution,
  buildSprintCurationReport,
  reconcileChecklist,
  type SprintRetroContributionFields,
  WHO5_OPTIONS,
  WHO5_QUESTIONS,
  SprintEntity,
  SprintImpediment,
  SprintOutcome,
  SprintWellbeingAggregate,
  addDaysToDateOnly,
  buildBurndown,
  canEditWellbeingResponse,
  computeCapacity,
  daysBetweenInclusive,
  indexTasks,
  isDoneInRange,
  rangeBounds,
  roundPoints,
  sprintNameFor,
  totalPoints,
} from '@/lib/sprint-types';

const STEPS = ['open', 'review', 'close', 'retro'] as const;

interface SprintCeremonyOverlayProps {
  initialStep?: number;
  onClose?: () => void;
  embedded?: boolean;
}

function KpiCard({
  label,
  value,
  hint,
  unit,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  unit?: string;
}) {
  return (
    <div className="rounded-lg bg-muted/40 p-3">
      <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">
        {value}
        {unit && <span className="ml-1 text-sm font-medium text-muted-foreground">{unit}</span>}
      </div>
      {hint && <div className="mt-1 text-[11px] text-muted-foreground">{hint}</div>}
    </div>
  );
}

function Burndown({
  sprint,
  tasks,
}: {
  sprint: SprintEntity;
  tasks: ReturnType<typeof toSprintTask>[];
}) {
  const { settings } = useSettingsContext();
  const timeZone = settings.timezone ?? 'Europe/Zurich';
  const points = React.useMemo(
    () => buildBurndown(sprint, tasks, timeZone),
    [sprint, tasks, timeZone],
  );
  return <BurndownChart sprint={sprint} points={points} />;
}

// Derived from the shared field list so adding a prompt to SPRINT_RETRO_FIELDS
// cannot leave the editor's empty draft missing a key.
const EMPTY_RETRO_CONTRIBUTION = normalizeRetroContribution(null);

export function SprintCeremonyOverlay({ initialStep = 0, onClose, embedded = false }: SprintCeremonyOverlayProps) {
  const { t } = useTranslation();
  const { sprints, activeSprint, draftSprint, loading, createDraft, createNextDraft, updateSprint, setImpediments, setScope, closeSprint, startSprint, reopenSprint, armAutoClose, disarmAutoClose } = useSprints();
  const { tasks: allTasks } = useAllTasks();
  const { settings } = useSettingsContext();
  const { activeUsers, users } = useUsersContext();
  const persistence = usePersistence();
  // Sprint state (checklist, WHO-5 aggregate) is team-owned and writable only by
  // managers; the personal retrospective contribution is not.
  const { can: canAccess, loading: accessLoading } = useAccess();
  // The QLI aggregate is fetched lazily (see loadQliScore) so mounting the
  // ceremony overlay does not duplicate the request already made by the
  // QualityOfLifeIndexMetric card on the same Metrics page.
  const [qliScore, setQliScore] = React.useState<number | null>(null);
  const { userId } = useCurrentUser();
  // `users` includes archived users and is a superset of `activeUsers`, so it
  // resolves the author for historical sprints too.
  const currentAuthor = userId ? users.find((user) => user.userId === userId) ?? null : null;

  const firstSprintId = activeSprint?.id ?? draftSprint?.id ?? null;
  const [step, setStep] = React.useState(() => {
    if (initialStep > 0) return initialStep;
    return activeSprint ? 1 : 0;
  });
  const [sprintId, setSprintId] = React.useState<string | null>(firstSprintId);
  const sprint = sprints.find((candidate) => candidate.id === sprintId) ?? null;

  // Sprint state hydrates asynchronously, so the initial useState above sees
  // an empty list. Select the persisted sprint (and its natural step) once it
  // arrives instead of showing "No sprint yet".
  const fallbackSprintId = activeSprint?.id ?? draftSprint?.id;
  const fallbackSprintStatus = activeSprint?.status ?? draftSprint?.status;

  React.useEffect(() => {
    if (sprintId || !fallbackSprintId) return;
    setSprintId(fallbackSprintId);
    setStep(fallbackSprintStatus === 'active' ? 1 : 0);
  }, [fallbackSprintId, fallbackSprintStatus, sprintId]);
  // Sprints are stored per circle; the server evaluates them over exactly
  // `scopeCircleId = scopeId`. Use the same list here so the live curation and
  // driving metrics agree with the snapshot saved at close.
  const scopedTasks = React.useMemo(
    () => allTasks.filter((task) => isScopeInActiveScope(task.scopeCircleId)),
    [allTasks],
  );
  const tasks = React.useMemo(() => scopedTasks.map(toSprintTask), [scopedTasks]);
  const tasksById = React.useMemo(() => indexTasks(tasks), [tasks]);
  // The curation scan walks every scoped task several times but the panel is
  // only shown on the retro step. Gate it on that step so an embedded overlay
  // does not rescan on every task-store change while planning.
  const curationReport = React.useMemo(
    () =>
      step === 3 && sprint
        ? buildSprintCurationReport(
            sprint,
            tasks,
            settings.timezone ?? 'Europe/Zurich',
          )
        : null,
    [step, sprint, tasks, settings.timezone],
  );

  const [outcomes, setOutcomes] = React.useState<Record<string, SprintOutcome>>({});
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [search, setSearch] = React.useState('');
  const [name, setName] = React.useState('');
  const [lengthWeeks, setLengthWeeks] = React.useState(4);
  const [retro, setRetro] = React.useState<SprintRetroContributionFields>(() => ({
    ...EMPTY_RETRO_CONTRIBUTION,
  }));
  const [contributionLoading, setContributionLoading] = React.useState(false);
  // The sprint id whose contribution is currently in `retro`. Saves only submit
  // when this matches the selected sprint, so an empty or stale draft can never
  // overwrite a stored contribution.
  const [loadedContributionSprintId, setLoadedContributionSprintId] = React.useState<string | null>(null);
  // Tracks the sprint id already loaded into `retro` so navigating away from and
  // back to the retro step keeps unsaved edits instead of refetching.
  const loadedContributionSprintRef = React.useRef<string | null>(null);
  const [checklist, setChecklist] = React.useState<Record<string, boolean>>({});
  const [wellbeing, setWellbeing] = React.useState<SprintWellbeingStatus | null>(null);
  const [who5, setWho5] = React.useState<(number | null)[]>([null, null, null, null, null]);
  const [wellbeingBusy, setWellbeingBusy] = React.useState(false);
  const [impedimentLabel, setImpedimentLabel] = React.useState('');
  const [impedimentDays, setImpedimentDays] = React.useState(0.5);
  const [busy, setBusy] = React.useState(false);
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [reportOpen, setReportOpen] = React.useState(false);
  const [reopenTargetId, setReopenTargetId] = React.useState<string | null>(null);
  const closedSprints = React.useMemo(
    () => sprints.filter((candidate) => candidate.status === 'closed'),
    [sprints],
  );

  React.useEffect(() => {
    if (!sprint) return;
    setOutcomes(
      Object.fromEntries(
        sprint.scope.map((item) => [item.taskId, item.outcome ?? 'carried']),
      ) as Record<string, SprintOutcome>,
    );
    setSelected(new Set(sprint.scope.map((item) => item.taskId)));
    setName(sprint.name);
    setLengthWeeks(Math.max(1, Math.round(daysBetweenInclusive(sprint.startDate, sprint.endDate) / 7)));
    setChecklist(reconcileChecklist(sprint.retro?.checklist));
    setWellbeing(null);
    setWho5([null, null, null, null, null]);
    // Form state is initialised once per sprint; user edits must not be reset.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sprint?.id]);

  // Load the current user's retro contribution. The five prompts are personal
  // (attributed by trigram); the shared `sprint.retro` text is legacy only and
  // must not be copied into the editor. Only fetch on the retro step so an
  // overlay embedded on the Metrics page does not issue a request on every
  // visit for data the other steps never render.
  const contributionSprintId = sprint?.id ?? null;
  const retroStepActive = step === 3;
  React.useEffect(() => {
    if (!retroStepActive) {
      // Cancel any in-flight load so its result cannot land after we leave.
      setContributionLoading(false);
      return;
    }
    if (!contributionSprintId || !userId) {
      setRetro({ ...EMPTY_RETRO_CONTRIBUTION });
      setLoadedContributionSprintId(null);
      setContributionLoading(false);
      loadedContributionSprintRef.current = null;
      return;
    }
    // Already loaded this sprint (the user came back to the retro step): keep
    // the in-memory edits rather than refetching and discarding them.
    if (loadedContributionSprintRef.current === contributionSprintId) return;
    let cancelled = false;
    let completed = false;
    loadedContributionSprintRef.current = contributionSprintId;
    setContributionLoading(true);
    setLoadedContributionSprintId(null);
    setRetro({ ...EMPTY_RETRO_CONTRIBUTION });
    persistence
      .getSprintRetro(contributionSprintId, userId)
      .then((status) => {
        if (cancelled) return;
        completed = true;
        setRetro(
          normalizeRetroContribution(status.mine as Record<string, unknown> | null),
        );
        setLoadedContributionSprintId(contributionSprintId);
      })
      .catch((error) => {
        // Leave the sprint id unset on failure so a later save must not treat
        // the empty in-memory draft as the stored contribution, and retry on
        // the next visit.
        if (!cancelled) loadedContributionSprintRef.current = null;
        console.error('Error loading sprint retrospective contribution:', error);
      })
      .finally(() => {
        if (!cancelled) setContributionLoading(false);
      });
    return () => {
      cancelled = true;
      // A cancelled load never populated `retro`, so allow a refetch on return.
      if (!completed) loadedContributionSprintRef.current = null;
    };
  }, [retroStepActive, contributionSprintId, userId, persistence]);

  const activeSprintId = sprint?.id;
  const activeSprintStatus = sprint?.status;
  const applyWellbeingStatus = React.useCallback((status: SprintWellbeingStatus) => {
    setWellbeing(status);
    if (status.answers && status.answers.length === WHO5_QUESTIONS.length) {
      setWho5(status.answers);
    } else if (!status.editable) {
      // A stored response exists but is no longer editable (e.g. the sprint
      // closed meanwhile) so its answers are omitted. Drop any rejected
      // in-memory selections so they neither look applied nor resurface if the
      // sprint is later reopened.
      setWho5(WHO5_QUESTIONS.map(() => null));
    }
  }, []);

  React.useEffect(() => {
    if (!activeSprintId || !userId) {
      setWellbeing(null);
      return;
    }
    let cancelled = false;
    persistence
      .getSprintWellbeing(activeSprintId, userId)
      .then((status) => {
        if (!cancelled) applyWellbeingStatus(status);
      })
      .catch((error) => {
        console.error('Error loading sprint well-being:', error);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSprintId, activeSprintStatus, userId, persistence, applyWellbeingStatus]);

  const aggregateWellbeing = wellbeing?.aggregate ?? sprint?.retro?.wellbeing ?? null;
  const canEditWho5 = sprint
    ? canEditWellbeingResponse(sprint.status, Boolean(wellbeing?.answered))
    : true;

  // QLI is only needed by the live report, so fetch it on demand instead of on
  // mount (the Metrics page already renders its own QLI card and would otherwise
  // issue a duplicate aggregate request).
  const loadQliScore = React.useCallback(async () => {
    try {
      const aggregate = await resolveQliAggregate(persistence);
      const score = aggregate?.score ?? null;
      setQliScore(score);
      return score;
    } catch (error) {
      console.error('Error loading the QLI aggregate for live metrics:', error);
      return null;
    }
  }, [persistence]);

  // The live metrics are only needed for the report dialog, so compute them on
  // demand instead of on every ceremony render.
  const buildLiveMetrics = React.useCallback(
    (effectiveness: number | null) => {
      if (!sprint) return null;
      return captureSprintDrivingMetrics({
        tasks: scopedTasks,
        users: activeUsers,
        settings,
        effectiveness,
        ...who5CaptureFields(aggregateWellbeing),
        capturedAt: new Date().toISOString(),
      });
    },
    [sprint, scopedTasks, settings, activeUsers, aggregateWellbeing],
  );

  React.useEffect(() => {
    if (reportOpen) void loadQliScore();
  }, [reportOpen, loadQliScore]);

  // Live numbers describe the current moment and are built from the selected
  // sprint's task scope plus the WHO-5 aggregate loaded for it (the wellbeing
  // effect keys on the selected sprint). Only build them when the selected
  // sprint is the active one, otherwise the row labelled with `liveSprint`'s
  // name/dates would pair a different sprint's WHO-5. For a closed or draft
  // sprint the dialog falls back to the recorded history instead.
  const currentDrivingMetrics = React.useMemo(
    () => (reportOpen && sprint?.status === 'active' ? buildLiveMetrics(qliScore) : null),
    [reportOpen, sprint?.status, buildLiveMetrics, qliScore],
  );

  // Live numbers describe the current moment, so attribute them to the active
  // sprint. When the ceremony is showing a closed or draft sprint they must not
  // be labelled with that sprint's name and dates.
  const liveSprint = sprint?.status === 'active' ? sprint : activeSprint ?? null;

  // Single persist path for the retro plus the late WHO-5 → driving-metrics
  // sync. `submitWho5` (fresh aggregate from the submit response) and the
  // "Save retro" / "Save & plan next" step (current aggregate) both call this,
  // so the two payloads and the WHO-5 merge rule cannot drift.
  const persistRetroWithAggregate = React.useCallback(
    async (aggregate: SprintWellbeingAggregate | null): Promise<boolean> => {
      if (!sprint) return false;
      // The five prompts are the current user's attributed contribution and are
      // saved separately from the shared checklist/WHO-5 aggregate. The retro
      // step runs after the sprint is closed, so the caller's own contribution
      // stays writable then; only other people's notes are gated on close. Only
      // submit once the loaded contribution belongs to this sprint, so an empty
      // or stale in-memory draft (e.g. closing without opening the retro step,
      // or a failed load) cannot overwrite the stored one.
      const contributionReady =
        Boolean(userId) &&
        !contributionLoading &&
        loadedContributionSprintId === sprint.id;
      // The editor stays enabled when the contribution load failed (or no user
      // is available), so typed text can exist without a loaded baseline. Saving
      // must not report success and advance while that text is unpersisted: the
      // only safe outcome is to block and ask the user to retry the load.
      const unpersistedRetro =
        step === 3 &&
        !contributionLoading &&
        !contributionReady &&
        SPRINT_RETRO_FIELDS.some(({ key }) => (retro[key] ?? '').trim().length > 0);
      let contributionSaved = true;
      if (unpersistedRetro) {
        toast.error(
          t(
            'sprint.retro.loadError',
            'Could not load your saved retrospective. Reopen the retro step and try again.',
          ),
        );
        contributionSaved = false;
      }
      if (contributionReady && userId) {
        try {
          await persistence.submitSprintRetro(sprint.id, userId, retro);
        } catch (error) {
          console.error('Error saving sprint retrospective contribution:', error);
          toast.error(t('sprint.retro.saveError', 'Could not save the retrospective'));
          contributionSaved = false;
        }
      }
      // Only write the team-level checklist/WHO-5 aggregate when it changed, so
      // a personal contribution save does not require manager write access.
      const storedChecklist = reconcileChecklist(sprint.retro?.checklist);
      const storedWellbeing = sprint.retro?.wellbeing ?? null;
      const checklistChanged = JSON.stringify(checklist) !== JSON.stringify(storedChecklist);
      const wellbeingChanged =
        Boolean(aggregate) &&
        (aggregate?.score !== storedWellbeing?.score || aggregate?.count !== storedWellbeing?.count);
      // The live WHO-5 aggregate drifts from the stored copy whenever anyone
      // submits a late survey, so writing it from every save would force a
      // manager-only `updateSprint` and fail a member's personal save with a
      // 403. Skip the aggregate sync for callers who cannot manage sprints; a
      // checklist edit is still attempted so an unauthorized team edit surfaces
      // as an error instead of being silently dropped.
      const canManageSprints =
        accessLoading || canAccess('sprints', 'manage', getActiveScopeId());
      let sprintSaved = true;
      if (checklistChanged || (wellbeingChanged && canManageSprints)) {
        sprintSaved = await updateSprint(sprint.id, {
          retro: {
            ...sprint.retro,
            checklist,
            wellbeing: aggregate ?? sprint.retro?.wellbeing,
          },
        });
      }
      // Both writes must have landed for the caller to claim success: a failed
      // team-level edit must not be masked by a successful contribution save.
      return contributionSaved && sprintSaved;
    },
    [
      sprint,
      updateSprint,
      retro,
      checklist,
      userId,
      persistence,
      t,
      contributionLoading,
      loadedContributionSprintId,
      step,
      accessLoading,
      canAccess,
    ],
  );

  const submitWho5 = async () => {
    if (!sprint || !userId || who5.some((value) => value === null)) return;
    setWellbeingBusy(true);
    try {
      const status = await persistence.submitSprintWellbeing(sprint.id, userId, who5 as number[]);
      applyWellbeingStatus(status);
      if (sprint.status === 'closed' && status.aggregate) {
        await persistRetroWithAggregate(status.aggregate);
      }
    } catch (error) {
      console.error('Error submitting sprint well-being:', error);
      toast.error(
        t('sprint.retro.who5Error', 'Could not update your well-being response'),
      );
      // A rejected edit (for example, the sprint closed meanwhile) must not
      // leave the unsaved selections looking applied: resync stored state.
      try {
        const status = await persistence.getSprintWellbeing(sprint.id, userId);
        applyWellbeingStatus(status);
      } catch (refreshError) {
        console.error('Error reloading sprint well-being:', refreshError);
      }
    } finally {
      setWellbeingBusy(false);
    }
  };

  // Shared by the "Save retro" button and the "Save & plan next" step so both
  // write the same payload, including the WHO-5 sync into the recorded driving
  // metrics. One persist path stops the primary advance from leaving the
  // metrics stale relative to `retro.wellbeing`.
  const persistRetro = React.useCallback(
    () => persistRetroWithAggregate(aggregateWellbeing),
    [persistRetroWithAggregate, aggregateWellbeing],
  );

  const saveRetro = async () => {
    if (!sprint) return;
    setBusy(true);
    try {
      // Only claim success when the write actually landed; `updateSprint`
      // resolves `false` when persistence failed (it already surfaces its own
      // error toast), so a success toast here would contradict that failure.
      const saved = await persistRetro();
      if (saved) {
        toast.success(t('sprint.retro.saved', 'Retrospective saved'));
      }
    } catch (error) {
      console.error('Error saving retrospective:', error);
      toast.error(t('sprint.retro.saveError', 'Could not save the retrospective'));
    } finally {
      setBusy(false);
    }
  };

  const confirmReopen = async () => {
    const target = reopenTargetId
      ? sprints.find((candidate) => candidate.id === reopenTargetId)
      : null;
    if (!target || target.status !== 'closed') {
      setReopenTargetId(null);
      return;
    }
    setBusy(true);
    try {
      const reopened = await reopenSprint(target.id);
      if (reopened) {
        toast.success(
          t('sprint.reopen.success', 'Sprint reopened. Close it again to recapture metrics.'),
        );
        setSprintId(target.id);
        setStep(2);
        setHistoryOpen(false);
      }
    } finally {
      setBusy(false);
      setReopenTargetId(null);
    }
  };

  const openItems = React.useMemo(() => {
    if (!sprint) return [];
    const bounds = rangeBounds(
      sprint.startDate,
      sprint.endDate,
      settings.timezone ?? 'Europe/Zurich',
    );
    return sprint.scope.filter((item) => {
      const task = tasksById.get(item.taskId);
      if (!task) return true;
      if (['Done', 'Dropped', 'Archived'].includes(task.triageStatus)) return false;
      return !isDoneInRange(task, bounds.startMs, bounds.endMs);
    });
  }, [sprint, tasksById, settings.timezone]);

  const saveOutcomes = React.useCallback(
    (nextOutcomes: Record<string, SprintOutcome>) => {
      setOutcomes(nextOutcomes);
      if (!sprint) return;
      void updateSprint(sprint.id, {
        scope: sprint.scope.map((item) => ({
          ...item,
          outcome: nextOutcomes[item.taskId] ?? item.outcome,
        })),
      }).catch((error) => {
        console.error('Error saving sprint outcomes:', error);
      });
    },
    [sprint, updateSprint],
  );

  const outcomeCounts = React.useMemo(() => {
    const counts: Record<'carried' | 'backlog' | 'dropped', number> = {
      carried: 0,
      backlog: 0,
      dropped: 0,
    };
    openItems.forEach((item) => {
      const outcome = outcomes[item.taskId] ?? item.outcome ?? 'carried';
      if (outcome === 'carried' || outcome === 'backlog' || outcome === 'dropped') {
        counts[outcome] += 1;
      }
    });
    return counts;
  }, [openItems, outcomes]);

  const candidates = React.useMemo(() => {
    const list = allTasks.filter(
      (task) =>
        !task.parentId &&
        !['Done', 'Dropped', 'Archived'].includes(task.triageStatus) &&
        (!search.trim() || task.title.toLowerCase().includes(search.trim().toLowerCase())),
    );
    return [...list].sort(sortTasks.plan);
  }, [allTasks, search]);

  const selectedPoints = React.useMemo(() => {
    return roundPoints(
      [...selected].reduce((acc, id) => acc + totalPoints(id, tasksById), 0),
    );
  }, [selected, tasksById]);

  const capacity = sprint?.capacity;
  const targetPoints = capacity?.targetPoints ?? 0;
  const practiceDisplay = capacity
    ? capacity.practicePct > 0 && capacity.practicePct <= 1
      ? capacity.practicePct * 100
      : capacity.practicePct
    : 0;
  const peopleDisplay = capacity
    ? Math.round(capacity.eftCount * 1000) / 10
    : 0;

  const next = async () => {
    if (!sprint) return;
    if (step === 0) {
      if (sprint.status === 'active') {
        setStep(2);
        return;
      }
      if (sprint.status === 'closed') {
        setStep(3);
        return;
      }
      setStep(1);
      return;
    }
    if (step === 1) {
      setStep(sprint.status === 'active' ? 2 : sprint.status === 'closed' ? 3 : 0);
      return;
    }
    if (step === 2) {
      setBusy(true);
      try {
        const closed = await closeSprint(sprint.id, outcomes);
        if (!closed) return;
        try {
          const status = await persistence.getSprintWellbeing(sprint.id, userId ?? '');
          await persistRetroWithAggregate(status.aggregate);
        } catch (error) {
          console.error('Error saving sprint well-being snapshot:', error);
        }
        setStep(3);
      } finally {
        setBusy(false);
      }
      return;
    }
    if (step === 3) {
      setBusy(true);
      try {
        // Only advance and create the next draft when the retro actually
        // persisted. `updateSprint` resolves false when the write failed (and
        // already surfaces its own error toast); advancing anyway would discard
        // the unsaved retrospective text.
        const saved = await persistRetro();
        if (!saved) return;
        let nextDraft = draftSprint;
        if (!nextDraft && sprint.status === 'closed') {
          nextDraft = await createNextDraft(sprint.id);
        }
        if (nextDraft) setSprintId(nextDraft.id);
        setStep(0);
      } finally {
        setBusy(false);
      }
      return;
    }
  };

  const toggleSelected = (taskId: string) => {
    setSelected((previous) => {
      const nextSet = new Set(previous);
      if (nextSet.has(taskId)) nextSet.delete(taskId);
      else nextSet.add(taskId);
      return nextSet;
    });
  };

  const selectTopGoals = () => {
    setSelected(new Set(candidates.slice(0, 3).map((task) => task.id)));
  };

  const applyTheoretical = async (value: number) => {
    if (!sprint) return;
    await updateSprint(sprint.id, {
      capacity: computeCapacity({
        theoreticalPoints: Math.max(1, value),
        practicePct: sprint.capacity.practicePct,
        eftCount: sprint.capacity.eftCount,
        workingDays: sprint.capacity.workingDays,
        impediments: sprint.capacity.impediments,
      }),
    });
  };

  const isDefaultSprintName = (value: string) =>
    !value.trim() || /^Sprint \d{4}-\d{2}-\d{2} → \d{4}-\d{2}-\d{2}$/.test(value);

  const applySprintLength = async (weeks: number) => {
    if (!sprint) return;
    const safe = Math.max(1, Math.round(weeks));
    const endDate = addDaysToDateOnly(sprint.startDate, safe * 7 - 1);
    const nextName = isDefaultSprintName(name)
      ? sprintNameFor(sprint.startDate, endDate)
      : name;
    setLengthWeeks(safe);
    setName(nextName);
    await updateSprint(sprint.id, { endDate, name: nextName });
  };

  const applyStartDate = async (value: string) => {
    if (!sprint || !value) return;
    const endDate = addDaysToDateOnly(value, lengthWeeks * 7 - 1);
    const nextName = isDefaultSprintName(name) ? sprintNameFor(value, endDate) : name;
    setName(nextName);
    await updateSprint(sprint.id, { startDate: value, endDate, name: nextName });
  };

  const applyEndDate = async (value: string) => {
    if (!sprint || !value) return;
    const startDate = addDaysToDateOnly(value, -(lengthWeeks * 7 - 1));
    const nextName = isDefaultSprintName(name) ? sprintNameFor(startDate, value) : name;
    setName(nextName);
    await updateSprint(sprint.id, { startDate, endDate: value, name: nextName });
  };

  const sprintStartDate = sprint?.startDate;
  const sprintEndDate = sprint?.endDate;

  React.useEffect(() => {
    if (!sprintStartDate || !sprintEndDate) return;
    const isDefault =
      !name.trim() || /^Sprint \d{4}-\d{2}-\d{2} → \d{4}-\d{2}-\d{2}$/.test(name);
    if (!isDefault) return;
    const expected = sprintNameFor(sprintStartDate, sprintEndDate);
    if (name !== expected) setName(expected);
  }, [sprintStartDate, sprintEndDate, name]);

  const applyCapacity = async (patch: { practicePct?: number; eftCount?: number }) => {
    if (!sprint) return;
    const nextPractice = Number.isFinite(patch.practicePct)
      ? (patch.practicePct as number)
      : sprint.capacity.practicePct;
    const nextEft = Number.isFinite(patch.eftCount)
      ? (patch.eftCount as number)
      : sprint.capacity.eftCount;
    await updateSprint(sprint.id, {
      capacity: computeCapacity({
        theoreticalPoints: sprint.capacity.theoreticalPoints,
        practicePct: nextPractice,
        eftCount: nextEft,
        workingDays: sprint.capacity.workingDays,
        impediments: sprint.capacity.impediments,
      }),
    });
  };

  const addImpediment = async () => {
    if (!sprint || !impedimentLabel.trim()) return;
    const nextImpediments: SprintImpediment[] = [
      ...sprint.capacity.impediments,
      { id: crypto.randomUUID(), label: impedimentLabel.trim(), days: Math.max(0, impedimentDays) },
    ];
    setImpedimentLabel('');
    setImpedimentDays(0.5);
    await setImpediments(sprint.id, nextImpediments);
  };

  const removeImpediment = async (id: string) => {
    if (!sprint) return;
    await setImpediments(
      sprint.id,
      sprint.capacity.impediments.filter((item) => item.id !== id),
    );
  };

  const saveDraft = async () => {
    if (!sprint) return;
    setBusy(true);
    try {
      await updateSprint(sprint.id, { name });
      await setScope(sprint.id, [...selected]);
    } finally {
      setBusy(false);
    }
  };

  const launch = async () => {
    if (!sprint) return;
    setBusy(true);
    try {
      await updateSprint(sprint.id, { name });
      await setScope(sprint.id, [...selected]);
      await startSprint(sprint.id);
      onClose?.();
    } finally {
      setBusy(false);
    }
  };

  const stepLabel = (key: (typeof STEPS)[number]) =>
    t(`sprint.step.${key}`, key.charAt(0).toUpperCase() + key.slice(1));

  const stepAllowed = (index: number) =>
    index === 0 ||
    index === 1 ||
    (index === 2 && sprint?.status === 'active') ||
    (index === 3 && Boolean(sprint));

  const statusLabel = sprint ? t(`sprint.status.${sprint.status}`, sprint.status) : '';
  const statusChipClass =
    sprint?.status === 'active'
      ? 'bg-primary/10 text-primary'
      : 'bg-muted text-muted-foreground';

  const primaryLabel =
    step === 2
      ? t('sprint.close.close', 'Close sprint')
      : step === 3
        ? t('sprint.retro.saveNext', 'Save & plan next')
        : step === 0 && sprint?.status === 'active'
          ? t('sprint.open.goClose', 'Go to Close')
          : step === 0 && sprint?.status === 'closed'
            ? t('sprint.open.goRetro', 'Go to Retro')
            : t('sprint.next', 'Next');

  const canNext =
    Boolean(sprint) &&
    !(step === 1 && sprint?.status === 'draft') &&
    !(step === 3 && contributionLoading);

  const previousStep = () => {
    if (step === 0) return 0;
    if (step === 3) return sprint?.status === 'active' ? 2 : 1;
    return step - 1;
  };

  return (
    <div
      className={
        embedded
          ? 'flex shrink-0 flex-col overflow-hidden rounded-lg border bg-card'
          : 'fixed inset-0 z-50 flex flex-col bg-background'
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h2 className="truncate text-sm font-semibold sm:text-lg">{sprint?.name ?? t('sprint.newSprint', 'New sprint')}</h2>
          {sprint && (
            <span
              className={`hidden shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium sm:inline-block ${statusChipClass}`}
            >
              {statusLabel}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {(sprint || closedSprints.length > 0) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1"
              aria-label={t('sprint.report.button', 'Metrics report')}
              onClick={() => setReportOpen(true)}
            >
              <BarChart3 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t('sprint.report.button', 'Metrics report')}</span>
            </Button>
          )}
          {closedSprints.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1"
              aria-label={t('sprint.history.button', 'History')}
              onClick={() => setHistoryOpen(true)}
            >
              <History className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t('sprint.history.button', 'History')}</span>
            </Button>
          )}
          {sprint && (
            <span className="hidden rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary sm:inline">
              {sprint.metrics.committedPoints} / {targetPoints} {t('task.pts', 'pts')}
            </span>
          )}
          {onClose && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onClose}
              aria-label={t('common.close', 'Close')}
            >
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      <nav
        className="grid grid-cols-2 gap-1 border-b px-4 py-2 sm:flex sm:flex-wrap"
        aria-label={t('sprint.stepsLabel', 'Sprint ceremony steps')}
      >
        {STEPS.map((key, index) => {
          const allowed = stepAllowed(index);
          return (
            <button
              key={key}
              type="button"
              aria-current={step === index ? 'step' : undefined}
              disabled={!allowed}
              onClick={() => {
                if (allowed) setStep(index);
              }}
              className={`w-full whitespace-nowrap rounded-md px-3 py-1.5 text-center text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40 sm:w-auto sm:min-w-[7.5rem] ${
                step === index
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted'
              }`}
            >
              {index + 1}. {stepLabel(key)}
            </button>
          );
        })}
      </nav>

      <div
        className={embedded ? 'p-4 sm:p-6' : 'flex-1 overflow-auto p-4 sm:p-6'}
        role="region"
        aria-label={stepLabel(STEPS[step])}
      >
        <div className={`mx-auto space-y-4 ${embedded ? 'max-w-none' : 'max-w-6xl'}`}>
          {!sprint && loading && (
            <div
              className="space-y-3"
              aria-busy="true"
              aria-label={t('sprint.loading', 'Loading sprint')}
            >
              <div className="h-24 animate-pulse rounded-lg bg-muted/60" />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="h-48 animate-pulse rounded-lg bg-muted/60" />
                <div className="h-48 animate-pulse rounded-lg bg-muted/60" />
              </div>
            </div>
          )}

          {!sprint && !loading && (
            <div className="rounded-lg bg-muted/40 p-6 text-center">
              <h3 className="text-lg font-semibold">{t('sprint.noSprint', 'No sprint yet')}</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                {t('sprint.noSprintHelp', 'Create a draft, pick the scope, then start it.')}
              </p>
              <Button
                type="button"
                className="mt-4"
                onClick={async () => {
                  const draft = await createDraft();
                  setSprintId(draft.id);
                  setStep(0);
                }}
              >
                <Plus className="mr-2 h-4 w-4" />
                {t('sprint.createDraft', 'Create draft')}
              </Button>
            </div>
          )}

          {sprint && step === 1 && (
            <>
              <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-3 lg:grid-cols-4">
                <KpiCard
                  label={t('sprint.kpi.goal', 'Sprint goal')}
                  value={sprint.metrics.committedPoints}
                  unit={t('task.pts', 'pts')}
                  hint={t('sprint.kpi.goalHint', '{{count}} goal items', { count: sprint.scope.length })}
                />
                <KpiCard
                  label={t('sprint.kpi.goalDone', 'Goal done')}
                  value={sprint.metrics.scopeDonePoints}
                  unit={t('task.pts', 'pts')}
                  hint={`${sprint.metrics.completionPct}%`}
                />
                <KpiCard
                  label={t('sprint.kpi.impactDone', 'Impact done')}
                  value={sprint.metrics.achievedPoints}
                  unit={t('task.pts', 'pts')}
                  hint={t('sprint.kpi.impactHint', 'all Impact Done, Admin excluded')}
                />
                <KpiCard
                  label={t('sprint.kpi.remaining', 'Remaining to target')}
                  value={sprint.metrics.remainingToTarget}
                  unit={t('task.pts', 'pts')}
                  hint={t('sprint.kpi.remainingHint', 'target {{target}} pts', { target: targetPoints })}
                />
              </div>
              <div
                className={`grid grid-cols-1 gap-4 ${
                  sprint.status === 'active'
                    ? 'md:grid-cols-[1.3fr_1fr] xl:grid-cols-[1.3fr_1fr_0.9fr]'
                    : 'md:grid-cols-[1.3fr_1fr]'
                }`}
              >
                <Burndown sprint={sprint} tasks={tasks} />
                <div className="min-w-0 rounded-lg bg-muted/40 p-3">
                  <div className="mb-2 flex items-center justify-between text-sm">
                    <span className="font-medium">{t('sprint.goal.title', 'Sprint goal')}</span>
                    <span className="text-xs text-muted-foreground">
                      {t('sprint.goal.items', '{{count}} items · {{points}} pts', {
                        count: sprint.scope.length,
                        points: sprint.metrics.committedPoints,
                      })}
                    </span>
                  </div>
                  <div className="max-h-72 space-y-1 overflow-auto pr-1">
                    {sprint.scope.map((item) => {
                      const task = tasksById.get(item.taskId);
                      return (
                        <div key={item.taskId} className="flex items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50">
                          <span className="min-w-0 flex-1 leading-snug">{item.title}</span>
                          <span className="shrink-0 text-[11px] text-muted-foreground">{task?.triageStatus ?? item.statusAtCommit}</span>
                          <span className="w-8 shrink-0 text-right text-xs font-semibold tabular-nums">{item.points}</span>
                        </div>
                      );
                    })}
                    {sprint.scope.length === 0 && (
                      <p className="py-6 text-center text-xs text-muted-foreground">
                        {t('sprint.scopeEmpty', 'No scope selected yet.')}
                      </p>
                    )}
                  </div>
                </div>
                {sprint.status === 'active' && (
                  <div className="min-w-0 md:col-span-2 xl:col-span-1">
                    <AutoClosePanel
                      sprint={sprint}
                      tasks={tasks}
                      timezone={settings.timezone ?? 'Europe/Zurich'}
                      onArm={(config) => armAutoClose(sprint.id, config)}
                      onDisarm={() => disarmAutoClose(sprint.id)}
                    />
                  </div>
                )}
              </div>
            </>
          )}

          {sprint && step === 2 && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-[1.4fr_1fr]">
              <div className="min-w-0 rounded-lg bg-muted/40 p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-sm font-semibold">{t('sprint.close.openGoals', 'Open goals')}</h3>
                  <span className="rounded-full bg-background/60 px-2 py-0.5 text-xs">
                    {sprint.metrics.openPoints} {t('task.pts', 'pts')}
                  </span>
                </div>
                <div className="max-h-[50vh] space-y-2 overflow-auto pr-1">
                  {openItems.map((item) => (
                    <div key={item.taskId} className="flex flex-wrap items-center gap-2 rounded-md bg-background/60 p-2">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium" title={item.title}>{item.title}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {tasksById.get(item.taskId)?.triageStatus ?? item.statusAtCommit} · {item.points}{' '}
                          {t('task.pts', 'pts')}
                        </div>
                      </div>
                      <select
                        aria-label={t('sprint.close.outcomeFor', 'Outcome for {{title}}', {
                          title: item.title,
                        })}
                        value={outcomes[item.taskId] ?? 'carried'}
                        onChange={(event) => {
                          saveOutcomes({
                            ...outcomes,
                            [item.taskId]: event.target.value as SprintOutcome,
                          });
                        }}
                        className="h-8 rounded-md border bg-background px-2 text-xs"
                      >
                        <option value="carried">{t('sprint.outcome.carried', 'Carry')}</option>
                        <option value="backlog">{t('sprint.outcome.backlog', 'Backlog')}</option>
                        <option value="dropped">{t('sprint.outcome.dropped', 'Drop')}</option>
                      </select>
                    </div>
                  ))}
                  {openItems.length === 0 && (
                    <p className="py-6 text-center text-xs text-muted-foreground">
                      {t('sprint.close.nothingOpen', 'Everything is done.')}
                    </p>
                  )}
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={openItems.length === 0}
                    onClick={() =>
                      saveOutcomes(
                        Object.fromEntries(
                          openItems.map((item) => [item.taskId, 'carried']),
                        ) as Record<string, SprintOutcome>,
                      )
                    }
                  >
                    {t('sprint.close.allCarry', 'All → next sprint')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={openItems.length === 0}
                    onClick={() =>
                      saveOutcomes(
                        Object.fromEntries(
                          openItems.map((item) => [item.taskId, 'backlog']),
                        ) as Record<string, SprintOutcome>,
                      )
                    }
                  >
                    {t('sprint.close.allBacklog', 'All → backlog')}
                  </Button>
                </div>
              </div>
              <div className="min-w-0 rounded-lg bg-muted/40 p-4 text-sm">
                <h3 className="font-semibold">{t('sprint.close.whatHappens', 'What closing writes')}</h3>
                <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                  <li>{t('sprint.close.bullet1', 'Sprint status becomes closed.')}</li>
                  <li>{t('sprint.close.bullet2', 'Each open item receives an outcome.')}</li>
                  <li>{t('sprint.close.bullet3', 'Carried goals keep sprintTarget; the rest are cleared.')}</li>
                  <li>{t('sprint.close.bullet4', 'Velocity is computed from High Impact Done tasks, Admin excluded.')}</li>
                </ul>
                <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                  {(['carried', 'backlog', 'dropped'] as const).map((outcome) => (
                    <div key={outcome} className="rounded-md bg-background/60 px-2 py-2">
                      <div className="text-lg font-semibold tabular-nums">{outcomeCounts[outcome]}</div>
                      <div className="text-[11px] text-muted-foreground">
                        {t(`sprint.outcome.${outcome}`, outcome)}
                      </div>
                    </div>
                  ))}
                </div>
                <Button type="button" className="mt-4 w-full" onClick={next} disabled={busy}>
                  <Check className="mr-2 h-4 w-4" />
                  {t('sprint.close.close', 'Close sprint')}
                </Button>
              </div>
            </div>
          )}

          {sprint && step === 3 && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-[1.3fr_1fr]">
              <div className="min-w-0 space-y-3">
                <div className="min-w-0 rounded-lg bg-muted/40 p-4">
                  <div className="mb-3 flex items-start gap-3">
                    <UserAvatar
                      username={currentAuthor?.username ?? t('sprint.retro.you', 'You')}
                      trigram={currentAuthor?.trigram}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold">
                        {t('sprint.retro.yourContribution', 'Your contribution')}
                      </h3>
                      <p className="text-[11px] text-muted-foreground">
                        {t(
                          'sprint.retro.contributionReveal',
                          'Attributed to your trigram. Everyone’s notes appear in the closing report once the sprint is closed.',
                        )}
                      </p>
                    </div>
                  </div>
                  <h4 className="text-sm font-semibold">
                    {t('sprint.retro.gladSadMad', 'Glad–Sad–Mad & interactions between people')}
                  </h4>
                  <p className="mb-2 text-[11px] text-muted-foreground">
                    {t('sprint.retro.gladSadMadHint', 'Support from colleagues, autonomy at work, workload.')}
                  </p>
                  <Textarea
                    aria-label={t('sprint.retro.gladSadMad', 'Glad–Sad–Mad & interactions between people')}
                    disabled={contributionLoading}
                    maxLength={RETRO_CONTRIBUTION_MAX_LENGTH}
                    value={retro.gladSadMad}
                    onChange={(event) => setRetro((previous) => ({ ...previous, gladSadMad: event.target.value }))}
                    rows={4}
                    className="text-sm"
                  />

                  <div className="mt-4 rounded-md bg-background/60 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold">
                        {t('sprint.retro.who5Title', 'WHO-5 well-being index')}
                      </h4>
                      <span className="text-[11px] text-muted-foreground">
                        {t('sprint.retro.who5Scale', 'Last four weeks · 0 at no time, 5 all of the time')}
                      </span>
                    </div>

                    {!canEditWho5 ? (
                      <p className="mt-2 text-xs text-muted-foreground">
                        {t('sprint.retro.who5Recorded', 'Your response is recorded anonymously. It cannot be changed.')}
                      </p>
                    ) : (
                      <div className="mt-2 space-y-1.5">
                        {wellbeing?.answered && (
                          <p className="text-[11px] text-muted-foreground">
                            {t(
                              'sprint.retro.who5Editable',
                              'You can change your response until the sprint is closed.',
                            )}
                          </p>
                        )}
                        {WHO5_QUESTIONS.map((question, index) => (
                          <div key={question} className="grid grid-cols-[1fr_9rem] items-center gap-2">
                            <span className="text-[11px]">
                              {index + 1}. {t(`sprint.who5.q${index + 1}`, question)}
                            </span>
                            <select
                              aria-label={t('sprint.who5.answerLabel', 'Answer for: {{question}}', {
                                question: t(`sprint.who5.q${index + 1}`, question),
                              })}
                              value={who5[index] ?? ''}
                              onChange={(event) => {
                                const value = event.target.value === '' ? null : Number(event.target.value);
                                setWho5((previous) =>
                                  previous.map((entry, position) => (position === index ? value : entry)),
                                );
                              }}
                              className="h-7 rounded-md border bg-background px-1 text-[11px]"
                            >
                              <option value="">—</option>
                              {WHO5_OPTIONS.map((option) => (
                                <option key={option.value} value={option.value}>
                                  {option.value} · {t(`sprint.who5.option.${option.value}`, option.label)}
                                </option>
                              ))}
                            </select>
                          </div>
                        ))}
                        <Button
                          type="button"
                          size="sm"
                          className="mt-2"
                          onClick={() => void submitWho5()}
                          disabled={wellbeingBusy || who5.some((value) => value === null)}
                        >
                          {wellbeing?.answered
                            ? t('sprint.retro.who5Update', 'Update response')
                            : t('sprint.retro.who5Submit', 'Submit anonymously')}
                        </Button>
                      </div>
                    )}

                    <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-semibold">
                        {aggregateWellbeing ? `${aggregateWellbeing.score}/100` : '—'}
                      </span>
                      <span className="text-muted-foreground">
                        {aggregateWellbeing
                          ? t('sprint.retro.who5Aggregate', '{{count}} responses · team aggregate only', {
                              count: aggregateWellbeing.count,
                            })
                          : t('sprint.retro.who5None', 'No responses yet')}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {t(
                        'sprint.retro.who5Privacy',
                        'One response per person per sprint. Only the team aggregate is visible; individual answers are never shown.',
                      )}
                    </p>
                  </div>

                  {SPRINT_RETRO_FIELDS.filter(({ key }) => key !== 'gladSadMad').map(
                    ({ key, label }) => (
                    <div key={key} className="mt-4 border-t pt-4">
                      <div className="mb-1 flex items-center gap-1">
                        <Label htmlFor={`retro-${key}`} className="text-xs">
                          {t(`sprint.retro.${key}`, label)}
                        </Label>
                        {key === 'improvements' && (
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <button
                                  type="button"
                                  aria-label={t(
                                    'sprint.retro.improvementsHelpTitle',
                                    'Quality-of-life dimensions',
                                  )}
                                  className="text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  <Info className="h-3.5 w-3.5" />
                                </button>
                              </TooltipTrigger>
                              <TooltipContent side="top" className="max-w-xs">
                                <p className="mb-1 font-medium">
                                  {t(
                                    'sprint.retro.improvementsHelpTitle',
                                    'Quality-of-life dimensions',
                                  )}
                                </p>
                                <p className="mb-1 text-[11px]">
                                  {t(
                                    'sprint.retro.improvementsHelpHint',
                                    'Consider where comfort or efficiency is lost:',
                                  )}
                                </p>
                                <ul className="list-disc space-y-0.5 pl-4 text-[11px]">
                                  {QOL_DIMENSION_KEYS.map((dimension) => (
                                    <li key={dimension}>
                                      {t(`metrics.qolSurvey.question.${dimension}`, dimension)}
                                    </li>
                                  ))}
                                </ul>
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        )}
                      </div>
                      <Textarea
                        id={`retro-${key}`}
                        disabled={contributionLoading}
                        maxLength={RETRO_CONTRIBUTION_MAX_LENGTH}
                        value={retro[key]}
                        onChange={(event) =>
                          setRetro((previous) => ({ ...previous, [key]: event.target.value }))
                        }
                        rows={3}
                        className="text-sm"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {curationReport && (
                <SprintCurationPanel
                  report={curationReport}
                  checklist={checklist}
                  onChecklistChange={(id, checked) =>
                    setChecklist((previous) => ({ ...previous, [id]: checked }))
                  }
                  className="order-first self-start md:order-none"
                />
              )}
            </div>
          )}

          {sprint && step === 0 && (
            <>
              {sprint.status !== 'draft' ? (
                <div className="rounded-lg bg-muted/40 p-6 text-center text-sm">
                  <p className="font-medium">
                    {sprint.status === 'active'
                      ? t('sprint.open.closeFirst', 'Close the active sprint before opening the next one.')
                      : t('sprint.open.noDraft', 'No draft is ready.')}
                  </p>
                  <div className="mt-3 flex flex-wrap justify-center gap-2">
                    <Button type="button" variant="outline" onClick={() => setStep(sprint.status === 'active' ? 2 : 3)}>
                      {sprint.status === 'active'
                        ? t('sprint.open.goClose', 'Go to Close')
                        : t('sprint.open.goRetro', 'Go to Retro')}
                    </Button>
                    {sprint.status === 'closed' && (
                      <Button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            const draft = await createDraft();
                            setSprintId(draft.id);
                            setStep(0);
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        <Plus className="mr-2 h-4 w-4" />
                        {t('sprint.createDraft', 'Create draft')}
                      </Button>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-[1.2fr_1fr]">
                    <div className="min-w-0 space-y-3 rounded-lg bg-muted/40 p-4">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <KpiCard
                          label={t('sprint.capacity.theoretical', 'Theoretical')}
                          value={sprint.capacity.theoreticalPoints}
                          unit={t('task.pts', 'pts')}
                          hint={t('sprint.capacity.theoreticalHint', 'per 1.0 EFT')}
                        />
                        <KpiCard
                          label={t('sprint.capacity.practice', 'Practice')}
                          value={`${practiceDisplay}%`}
                          hint={t('sprint.capacity.practiceHint', 'team planning input')}
                        />
                        <KpiCard
                          label={t('sprint.capacity.target', 'Target')}
                          value={targetPoints}
                          unit={t('task.pts', 'pts')}
                          hint={`${sprint.capacity.correctedPct.toFixed(2)}%`}
                        />
                      </div>

                      <Label className="space-y-1 text-xs">
                        <span>{t('sprint.open.name', 'Name')}</span>
                        <Input value={name} onChange={(event) => setName(event.target.value)} />
                      </Label>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <Label className="space-y-1 text-xs">
                          <span>{t('sprint.open.startDate', 'Start')}</span>
                          <Input
                            type="date"
                            value={sprint.startDate}
                            onChange={(event) => void applyStartDate(event.target.value)}
                          />
                        </Label>
                        <Label className="space-y-1 text-xs">
                          <span>{t('sprint.open.length', 'Length (weeks)')}</span>
                          <Input
                            type="number"
                            min={1}
                            max={12}
                            step={1}
                            value={lengthWeeks}
                            onChange={(event) => void applySprintLength(Number(event.target.value))}
                          />
                        </Label>
                        <Label className="space-y-1 text-xs">
                          <span>{t('sprint.open.end', 'End')}</span>
                          <Input
                            type="date"
                            value={sprint.endDate}
                            onChange={(event) => void applyEndDate(event.target.value)}
                          />
                        </Label>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <Label className="space-y-1 text-xs">
                          <span>{t('sprint.capacity.theoretical', 'Theoretical')}</span>
                          <Input
                            type="number"
                            min={1}
                            defaultValue={sprint.capacity.theoreticalPoints}
                            onBlur={(event) => void applyTheoretical(Number(event.target.value))}
                          />
                        </Label>
                        <Label className="space-y-1 text-xs">
                          <span>{t('sprint.capacity.people')}</span>
                          <Input
                            type="number"
                            min={1}
                            step={1}
                            defaultValue={peopleDisplay}
                            onBlur={(event) => void applyCapacity({ eftCount: Number(event.target.value) / 100 })}
                          />
                        </Label>
                        <Label className="space-y-1 text-xs">
                          <span>{t('sprint.capacity.practice', 'Practice %')}</span>
                          <Input
                            type="number"
                            min={1}
                            max={500}
                            step={1}
                            defaultValue={practiceDisplay}
                            onBlur={(event) => void applyCapacity({ practicePct: Number(event.target.value) })}
                          />
                        </Label>
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="rounded-md bg-background/60 p-2 text-xs">
                          <div className="text-muted-foreground">{t('sprint.capacity.workingDays', 'Working days')}</div>
                          <div className="text-lg font-semibold">{sprint.capacity.workingDays}</div>
                        </div>
                        <div className="rounded-md bg-background/60 p-2 text-xs">
                          <div className="text-muted-foreground">{t('sprint.capacity.costPerDay', 'Cost per impediment day')}</div>
                          <div className="text-lg font-semibold">{sprint.capacity.costPerDayPct.toFixed(2)}%</div>
                        </div>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        {t(
                          'sprint.capacity.practiceHelp',
                          'Practice % is the percentage achievable in reality due to untraceable microtasks. It is usually lower than the theoretical / contract workload.',
                        )}
                      </p>

                      <div>
                        <div className="mb-1 flex items-center justify-between">
                          <span className="text-xs font-medium">{t('sprint.capacity.impediments', 'Impediments')}</span>
                          <span className="text-xs text-muted-foreground">
                            {sprint.capacity.impedimentDays} d → {sprint.capacity.correctedPct.toFixed(2)}%
                          </span>
                        </div>
                        <div className="space-y-1">
                          {sprint.capacity.impediments.map((item) => (
                            <div key={item.id} className="flex items-center gap-2 rounded-md bg-background/60 px-2 py-1 text-xs">
                              <span className="min-w-0 flex-1 truncate">{item.label}</span>
                              <span className="tabular-nums">{item.days} d</span>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6"
                                aria-label={t('sprint.capacity.removeImpediment', 'Remove {{label}}', {
                                  label: item.label,
                                })}
                                onClick={() => void removeImpediment(item.id)}
                              >
                                <Trash2 className="h-3 w-3" />
                              </Button>
                            </div>
                          ))}
                        </div>
                        <div className="mt-2 flex gap-2">
                          <Input
                            value={impedimentLabel}
                            onChange={(event) => setImpedimentLabel(event.target.value)}
                            placeholder={t('sprint.capacity.impedimentLabel', 'Label')}
                            aria-label={t('sprint.capacity.impedimentLabel', 'Label')}
                            className="h-8 text-xs"
                          />
                          <Input
                            type="number"
                            min={0}
                            step={0.5}
                            value={impedimentDays}
                            onChange={(event) => setImpedimentDays(Number(event.target.value))}
                            aria-label={t('sprint.capacity.impediments', 'Impediments')}
                            className="h-8 w-20 text-xs"
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-label={t('sprint.capacity.addImpediment', 'Add impediment')}
                            onClick={() => void addImpediment()}
                          >
                            <Plus className="h-3 w-3" />
                          </Button>
                        </div>
                      </div>

                      <div className="rounded-md bg-background/60 p-3 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-medium">{t('sprint.open.goalCommitment', 'Sprint goal commitment')}</span>
                          <span className="font-semibold">
                            {selectedPoints} {t('task.pts', 'pts')} · {selected.size} items
                          </span>
                        </div>
                        <div className="mt-1 flex items-center justify-between text-muted-foreground">
                          <span>{t('sprint.open.teamTarget', 'Team target')}</span>
                          <span>
                            {targetPoints} {t('task.pts', 'pts')}
                          </span>
                        </div>
                        <p className="mt-2 text-[11px] text-muted-foreground">
                          {t(
                            'sprint.open.goalVsBurndown',
                            'The goal is the commitment. The burndown counts every Impact task that reaches Done.',
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="min-w-0 rounded-lg bg-muted/40 p-4">
                      <div className="mb-1">
                        <h3 className="text-sm font-semibold">{t('sprint.open.candidates', 'Sprint goal candidates')}</h3>
                        <p className="text-[11px] text-muted-foreground">
                          {t('sprint.open.candidatesHelp', 'Pick the 2–3 outcomes the team commits to.')}
                        </p>
                      </div>
                      <div className="mb-2 mt-2 flex items-center gap-2">
                        <Input
                          value={search}
                          onChange={(event) => setSearch(event.target.value)}
                          placeholder={t('sprint.open.search', 'Filter candidates')}
                          aria-label={t('sprint.open.search', 'Filter candidates')}
                          className="h-8 text-xs"
                        />
                        <Button type="button" variant="outline" size="sm" onClick={selectTopGoals}>
                          <Target className="mr-1 h-3 w-3" />
                          {t('sprint.open.top3', 'Top 3 goals')}
                        </Button>
                      </div>
                      <div className="max-h-[42vh] space-y-1 overflow-auto pr-1">
                        {candidates.map((task) => {
                          const checked = selected.has(task.id);
                          return (
                            <label key={task.id} className="flex items-center gap-2 rounded-md px-1 py-1.5 text-xs hover:bg-background/60">
                              <Checkbox checked={checked} onCheckedChange={() => toggleSelected(task.id)} />
                              <span className="min-w-0 flex-1 truncate" title={task.title}>{task.title}</span>
                              <span className="text-muted-foreground">{task.triageStatus}</span>
                              <span className="w-8 text-right font-semibold tabular-nums">
                                {totalPoints(task.id, tasksById)}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                      <div className="mt-3 flex justify-end gap-2">
                        <Button type="button" variant="outline" size="sm" onClick={() => void saveDraft()} disabled={busy}>
                          {t('sprint.open.saveDraft', 'Save draft')}
                        </Button>
                        <Button type="button" size="sm" onClick={() => void launch()} disabled={busy || selected.size === 0}>
                          {t('sprint.open.startSprint', 'Start sprint')}
                          <ArrowRight className="ml-1 h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                  </div>

                  <AutoClosePanel
                    sprint={sprint}
                    tasks={tasks}
                    timezone={settings.timezone ?? 'Europe/Zurich'}
                    onArm={(config) => armAutoClose(sprint.id, config)}
                    onDisarm={() => disarmAutoClose(sprint.id)}
                  />
                </>
              )}
            </>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3">
        <span className="text-xs text-muted-foreground">
          {t('sprint.stepOf', 'Step {{current}} of {{total}}', { current: step + 1, total: STEPS.length })}
        </span>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setStep(previousStep())} disabled={step === 0}>
            <ArrowLeft className="mr-1 h-3 w-3" />
            {t('sprint.back', 'Back')}
          </Button>
          {step === 3 && sprint && (
            <Button type="button" variant="outline" size="sm" onClick={() => void saveRetro()} disabled={busy || contributionLoading}>
              {t('sprint.retro.save', 'Save retro')}
            </Button>
          )}
          {sprint && (
            <Button type="button" size="sm" onClick={() => void next()} disabled={!canNext || busy}>
              {primaryLabel}
              <ArrowRight className="ml-1 h-3 w-3" />
            </Button>
          )}
        </div>
      </div>

      <AlertDialog
        open={reopenTargetId !== null}
        onOpenChange={(open) => {
          if (!open) setReopenTargetId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('sprint.reopen.title', 'Reopen this sprint?')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                'sprint.reopen.description',
                'This clears the recorded driving metrics and close snapshot, and restores the sprint as active so you can close it again. Use it when a close captured the wrong values (for example WHO-5).',
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel', 'Cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmReopen()}>
              {t('sprint.reopen.confirm', 'Reopen sprint')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <SprintHistoryDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        sprints={sprints}
        tasks={tasks}
        timeZone={settings.timezone ?? 'Europe/Zurich'}
        onReopen={setReopenTargetId}
      />
      <SprintDrivingMetricsReportDialog
        open={reportOpen}
        onOpenChange={setReportOpen}
        sprints={sprints}
        liveMetrics={currentDrivingMetrics}
        liveSprintName={liveSprint?.name}
        liveSprintDates={liveSprint ? `${liveSprint.startDate} → ${liveSprint.endDate}` : undefined}
      />
    </div>
  );
}
