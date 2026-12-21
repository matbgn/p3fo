import { getPersistenceAdapter } from '@/lib/persistence-factory';
import { QolSurveyResponseEntity, MonthlyBalanceData } from '@/lib/persistence-types';
import { saveTemplates, type TaskTemplate } from '@/lib/task-templates';
import {
  yTasks,
  yUserSettings,
  yFertilizationState,
  yFertilizationCards,
  yFertilizationColumns,
  yDreamState,
  yDreamCards,
  yDreamColumns,
  yCircles,
  yFrameworks,
  yAppSettings,
  isCollaborationEnabled,
  transactResource,
} from '@/lib/collaboration';
import { useReminderStore, type Reminder } from '@/hooks/useReminders';
import { sanitizeReminderTaskLinks } from '@/lib/reminder-task-links';
import { tasksToEntities, convertEntitiesToTasks } from '@/lib/task-conversions';
import type { Task } from '@/hooks/useTasks';
import { sanitizeCategories, sanitizeColorLabels } from '@/lib/workspace-taxonomy';
import { migrateOfflineVotes } from '@/lib/board-migrations';
import { getActiveScopeId, normalizeActiveScopeId } from '@/lib/scope-state';
import { CURRENT_SCHEMA_VERSION } from '@/lib/schema-version';
import type { ManualDrivingMetricsReport, SprintRetroContributionExport } from '@/lib/sprint-types';

export { CURRENT_SCHEMA_VERSION };

export function extractImportErrorMessage(
  error: unknown,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (error instanceof SyntaxError) {
    return `Invalid JSON file: ${error.message}`;
  }
  if (error instanceof Error) {
    const httpMatch = error.message.match(/status: (\d+)/);
    if (httpMatch) {
      const status = httpMatch[1];
      const hintKey = `dataImport.error.${status}` as const;
      const hint = t(hintKey);
      return hint !== hintKey ? `HTTP ${status}: ${hint}` : `HTTP ${status}`;
    }
    if (error.message === 'Failed to fetch' || /NetworkError|fetch/i.test(error.message)) {
      return t('dataImport.networkError');
    }
    return error.message;
  }
  return typeof error === 'string' ? error : t('dataImport.unknownError');
}

export interface ImportedUserSettings {
  userId?: string;
  username?: string;
  logo?: string;
  hasCompletedOnboarding?: boolean;
  workload?: number;
  splitTime?: string;
  monthlyBalances?: Record<string, MonthlyBalanceData>;
  cardCompactness?: number;
  timezone?: string;
  weekStartDay?: 0 | 1;
  defaultPlanView?: 'week' | 'month';
  plannerDefault?: boolean;
  preferredWorkingDays?: number[];
  trigram?: string;
  nonActionPeriodHours?: number;
  drivingMetricsReports?: ManualDrivingMetricsReport[];
  archived?: boolean;
  hasSeenProductTour?: boolean;
  productTourVersion?: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyBoard = Record<string, any>;

interface SyncFertilizationArgs {
  board: AnyBoard;
}

async function syncFertilizationToYjs({ board }: SyncFertilizationArgs) {
  if (!isCollaborationEnabled()) return;
  const migratedCards = migrateOfflineVotes(board.cards);
  transactResource('fertilization', () => {
    yFertilizationState.set('moderatorId', board.moderatorId ?? null);
    yFertilizationState.set('isSessionActive', board.isSessionActive ?? false);
    yFertilizationState.set('timer', board.timer ?? null);
    yFertilizationState.set('hiddenEdition', board.hiddenEdition ?? true);
    yFertilizationState.set('votingMode', board.votingMode ?? 'THUMBS_UP');
    yFertilizationState.set('votingPhase', board.votingPhase ?? 'IDLE');
    yFertilizationState.set('areCursorsVisible', board.areCursorsVisible ?? true);
    yFertilizationState.set('showAllLinks', board.showAllLinks ?? false);
    if (board.maxPointsPerUser !== undefined) yFertilizationState.set('maxPointsPerUser', board.maxPointsPerUser);
    if (board.showOfflineVotesPanel !== undefined) yFertilizationState.set('showOfflineVotesPanel', board.showOfflineVotesPanel);
    yFertilizationState.set('groups', board.groups ?? []);
    yFertilizationColumns.clear();
    board.columns?.forEach((col: AnyBoard) => yFertilizationColumns.set(col.id, col));
    yFertilizationCards.clear();
    migratedCards.forEach((card: AnyBoard) => yFertilizationCards.set(card.id, card));
  });
}

interface SyncDreamArgs {
  board: AnyBoard;
}

async function syncDreamToYjs({ board }: SyncDreamArgs) {
  if (!isCollaborationEnabled()) return;
  const migratedCards = migrateOfflineVotes(board.cards);
  transactResource('dream', () => {
    yDreamState.set('moderatorId', board.moderatorId ?? null);
    yDreamState.set('isSessionActive', board.isSessionActive ?? false);
    yDreamState.set('timer', board.timer ?? null);
    yDreamState.set('hiddenEdition', board.hiddenEdition ?? true);
    yDreamState.set('votingMode', board.votingMode ?? 'THUMBS_UP');
    yDreamState.set('votingPhase', board.votingPhase ?? 'IDLE');
    yDreamState.set('areCursorsVisible', board.areCursorsVisible ?? true);
    yDreamState.set('showAllLinks', board.showAllLinks ?? false);
    if (board.maxPointsPerUser !== undefined) yDreamState.set('maxPointsPerUser', board.maxPointsPerUser);
    if (board.mjLabels !== undefined) yDreamState.set('mjLabels', board.mjLabels);
    if (board.showOfflineVotesPanel !== undefined) yDreamState.set('showOfflineVotesPanel', board.showOfflineVotesPanel);
    yDreamState.set('isTimelineExpanded', board.isTimelineExpanded ?? false);
    yDreamState.set('timeSortDirection', board.timeSortDirection ?? 'nearest');
    yDreamState.set('groups', board.groups ?? []);
    yDreamColumns.clear();
    board.columns?.forEach((col: AnyBoard) => yDreamColumns.set(col.id, col));
    yDreamCards.clear();
    migratedCards.forEach((card: AnyBoard) => yDreamCards.set(card.id, card));
  });
}

/**
 * Apply a parsed p3fo export object to the persistence layer and Yjs.
 *
 * This is the shared engine behind both the file-based DataImporter and the
 * ACME example-data modal. It accepts the same shape as the export JSON
 * (schemaVersion 4) and writes every present section.
 *
 * @param importedData The parsed export object (mutated in place is fine).
 * @param opts.tasksAsEntities When true, `importedData.tasks` is treated as
 *   `TaskEntity[]` (already in DB shape) and imported directly. When false
 *   (default, matches the file importer), tasks are treated as frontend `Task[]`
 *   and converted via `tasksToEntities`. The ACME builder emits TaskEntity[]
 *   so it passes `true`.
 */
/**
 * Whether an imported row's scope is the one whose live room this client has
 * open. Single-room resources (boards, frameworks) are bound to the active
 * scope, so importing another scope's rows into them would create a live/REST
 * divergence; those mirrors are skipped and REST stays authoritative.
 */
function isActiveScope(scopeCircleId: string | null | undefined): boolean {
  return normalizeActiveScopeId(scopeCircleId) === normalizeActiveScopeId(getActiveScopeId());
}

export interface ImportedDataResult {
  /**
   * Reminders that were kept but lost their `taskId` because the referenced
   * task did not exist (never imported or deleted since the backup). Non-zero
   * means the restore lost data the operator should be told about.
   */
  droppedReminderTaskLinks: number;
}

export async function applyImportedData(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  importedData: any,
  opts: { tasksAsEntities?: boolean } = {},
): Promise<ImportedDataResult> {
  const adapter = await getPersistenceAdapter();
  let droppedReminderTaskLinks = 0;

  // ---- Circles ----
  // Apply the hierarchy first so a restore can establish the workspace root
  // before any scoped data is written. Importing it last left the reset/startup
  // bootstrap root and the backup's root side by side, and tasks/boards/sprints
  // were written against the wrong one.
  if (importedData.circles && Array.isArray(importedData.circles)) {
    await adapter.importCircles(importedData.circles);
    if (isCollaborationEnabled()) {
      transactResource('circles', () => {
        yCircles.clear();
        importedData.circles.forEach((circle: { id: string; [key: string]: unknown }) => {
          yCircles.set(circle.id, circle);
        });
      });
    }
  }

  // ---- Tasks ----
  if (Array.isArray(importedData.tasks)) {
    const entities = opts.tasksAsEntities
      ? (importedData.tasks as Parameters<typeof adapter.importTasks>[0])
      : tasksToEntities(importedData.tasks as Task[]);
    await adapter.importTasks(entities);
    if (isCollaborationEnabled()) {
      // For entity-shaped imports we must convert back to the frontend Task
      // shape Yjs expects; for task-shaped imports we can use them as-is.
      const tasksForYjs = opts.tasksAsEntities
        ? convertEntitiesToTasks(entities)
        : (importedData.tasks as Task[]);
      transactResource('tasks', () => {
        yTasks.clear();
        tasksForYjs.forEach((task: Task) => yTasks.set(task.id, task));
      });
    }
  }

  // ---- Reminders (in-memory store + bulk import) ----
  const remindersData = importedData.scheduledReminders || importedData.reminders;
  if (remindersData && Array.isArray(remindersData)) {
    // Keep the in-memory store consistent with what the adapters persist: a
    // restored reminder whose task is missing loses its link on import. If the
    // store kept the raw link, its auto-persist (flushed on a timer and on
    // pagehide) would write the dangling id back over the sanitized data,
    // silently undoing the drop and contradicting the warning shown to the
    // operator. Tasks are imported above, so the task store reflects the restore.
    const existingTaskIds = new Set(
      (await adapter.listTasks()).map((task) => task.id).filter((id): id is string => Boolean(id)),
    );
    const { reminders: sanitizedReminders } = sanitizeReminderTaskLinks(
      remindersData as Reminder[],
      existingTaskIds,
    );
    useReminderStore.getState().setScheduledReminders(sanitizedReminders);
    useReminderStore.getState().checkAndTriggerReminders();
    const reminderImport = await adapter.importReminders(remindersData);
    droppedReminderTaskLinks = reminderImport?.droppedReminderTaskLinks ?? 0;
  }

  // ---- User settings ----
  const userSettingsData = importedData.allUserSettings || importedData.userSettings;
  if (userSettingsData) {
    const processUserSetting = async (settings: ImportedUserSettings) => {
      if (!settings.userId) return;
      const userId = settings.userId;
      const normalizedSettings = {
        userId,
        username: settings.username,
        logo: settings.logo,
        hasCompletedOnboarding: settings.hasCompletedOnboarding,
        workload: settings.workload,
        splitTime: settings.splitTime,
        monthlyBalances: settings.monthlyBalances,
        cardCompactness: settings.cardCompactness,
        timezone: settings.timezone,
        weekStartDay: settings.weekStartDay,
        defaultPlanView: settings.defaultPlanView,
        plannerDefault: settings.plannerDefault,
        preferredWorkingDays: settings.preferredWorkingDays,
        trigram: settings.trigram,
        nonActionPeriodHours: settings.nonActionPeriodHours,
        // Carry manually entered driving-metrics reports when the backup has
        // them, so a restore into an empty workspace does not silently drop the
        // field (it is omitted from a pre-feature backup and must not wipe an
        // existing user's reports).
        ...(settings.drivingMetricsReports !== undefined
          ? { drivingMetricsReports: settings.drivingMetricsReports }
          : {}),
        // Only carry the archive state when the backup actually has it, so a
        // pre-archive backup does not reactivate or archive existing users.
        ...(settings.archived !== undefined ? { archived: settings.archived } : {}),
        // Only carry the product-tour state when the backup actually has it.
        // A pre-tour backup must not reset a persisted "tour seen" state.
        ...(settings.hasSeenProductTour !== undefined
          ? { hasSeenProductTour: settings.hasSeenProductTour }
          : {}),
        ...(settings.productTourVersion !== undefined
          ? { productTourVersion: settings.productTourVersion }
          : {}),
      };
      // The adapter merges the sparse import payload onto the stored row, so
      // `savedSettings` is the full merged entity. `yUserSettings.set` replaces
      // the whole per-user value, so mirror that entity instead of
      // re-enumerating fields by hand (which dropped
      // pomodoroConfig/focusModeConfig/travelerConfig and would drift again as
      // the schema grows). Only coerce the two values Yjs consumers assume are
      // always populated; a pre-tour backup must not drop the tour state.
      const savedSettings = await adapter.updateUserSettings(userId, normalizedSettings);
      if (isCollaborationEnabled()) {
        yUserSettings.set(userId, {
          ...savedSettings,
          monthlyBalances: savedSettings.monthlyBalances || {},
          cardCompactness: savedSettings.cardCompactness ?? 0,
        });
      }
    };

    if (Array.isArray(userSettingsData)) {
      for (const settings of userSettingsData) {
        await processUserSetting(settings);
      }
    } else {
      for (const [key, settings] of Object.entries(userSettingsData)) {
        const s = settings as ImportedUserSettings;
        const settingsWithUserId: ImportedUserSettings = { ...s, userId: s.userId || key };
        await processUserSetting(settingsWithUserId);
      }
    }
  }

  // ---- App settings ----
  if (importedData.settings) {
    const appSettings = {
      userWorkloadPercentage: importedData.settings.userWorkloadPercentage ? Number(importedData.settings.userWorkloadPercentage) : undefined,
      weeksComputation: importedData.settings.weeksComputation ? Number(importedData.settings.weeksComputation) : undefined,
      highImpactTaskGoal: importedData.settings.highImpactTaskGoal ? Number(importedData.settings.highImpactTaskGoal) : undefined,
      failureRateGoal: importedData.settings.failureRateGoal ? Number(importedData.settings.failureRateGoal) : undefined,
      qliGoal: importedData.settings.qliGoal ? Number(importedData.settings.qliGoal) : undefined,
      newCapabilitiesGoal: importedData.settings.newCapabilitiesGoal ? Number(importedData.settings.newCapabilitiesGoal) : undefined,
      vacationLimitMultiplier: importedData.settings.vacationLimitMultiplier ? Number(importedData.settings.vacationLimitMultiplier) : undefined,
      hourlyBalanceLimitUpper: importedData.settings.hourlyBalanceLimitUpper ? Number(importedData.settings.hourlyBalanceLimitUpper) : undefined,
      hourlyBalanceLimitLower: importedData.settings.hourlyBalanceLimitLower ? Number(importedData.settings.hourlyBalanceLimitLower) : undefined,
      hoursToBeDoneByDay: importedData.settings.hoursToBeDoneByDay ? Number(importedData.settings.hoursToBeDoneByDay) : undefined,
      timezone: importedData.settings.timezone,
      country: importedData.settings.country,
      region: importedData.settings.region,
      splitTime: importedData.settings.splitTime ? Number(importedData.settings.splitTime) : undefined,
      cardAgingBaseDays: importedData.settings.cardAgingBaseDays ? Number(importedData.settings.cardAgingBaseDays) : undefined,
      disabledModules: importedData.settings.disabledModules || undefined,
      wipLimitPerUser: importedData.settings.wipLimitPerUser !== undefined ? Number(importedData.settings.wipLimitPerUser) : undefined,
      // Omit the keys entirely when the backup predates workspace taxonomy:
      // every adapter treats a present `categories`/`colorLabels` key as an
      // explicit "replace", and an explicit `undefined` sanitizes to an empty
      // list, which would wipe the workspace's saved taxonomy on restore.
      ...(importedData.settings.categories !== undefined
        ? { categories: sanitizeCategories(importedData.settings.categories) }
        : {}),
      ...(importedData.settings.colorLabels !== undefined
        ? { colorLabels: sanitizeColorLabels(importedData.settings.colorLabels) }
        : {}),
    };
    await adapter.updateAppSettings(appSettings);
    if (isCollaborationEnabled()) {
      transactResource('workspace', () => {
        for (const [key, value] of Object.entries(appSettings)) {
          if (value !== undefined) {
            yAppSettings.set(key, JSON.stringify(value));
          }
        }
      });
    }
  }

  // ---- Fertilization / Celebration board ----
  const fertilizationBoard = importedData.fertilizationBoard || importedData.celebrationBoard;
  if (fertilizationBoard) {
    const migratedCards = migrateOfflineVotes(fertilizationBoard.cards);
    const migratedBoard = { ...fertilizationBoard, cards: migratedCards };
    const boardScope = migratedBoard.scopeCircleId ?? importedData.boardScopeId ?? 'root';
    await adapter.updateFertilizationBoardState(migratedBoard, boardScope);
    // The live board room is bound to the active scope. Mirroring a board from
    // another scope would write it into the active scope's room while REST
    // stores it under the file's scope, leaving the two views divergent. Only
    // mirror when the scopes agree; otherwise REST stays authoritative and the
    // target scope reloads its board on navigation.
    if (isActiveScope(boardScope)) {
      await syncFertilizationToYjs({ board: fertilizationBoard });
    }
  }

  // ---- Dream board ----
  if (importedData.dreamBoard) {
    const board = importedData.dreamBoard;
    const migratedCards = migrateOfflineVotes(board.cards);
    const migratedBoard = { ...board, cards: migratedCards };
    const boardScope = migratedBoard.scopeCircleId ?? importedData.boardScopeId ?? 'root';
    await adapter.updateDreamBoardState(migratedBoard, boardScope);
    if (isActiveScope(boardScope)) {
      await syncDreamToYjs({ board });
    }
  }

  // ---- Board snapshot history (optional; absent keys are left untouched) ----
  if (importedData.boardSnapshots && typeof importedData.boardSnapshots === 'object') {
    const snapshotData = importedData.boardSnapshots as {
      dream?: unknown;
      fertilization?: unknown;
    };
    for (const boardType of ['dream', 'fertilization'] as const) {
      if (!(boardType in snapshotData)) continue;
      const list = snapshotData[boardType];
      if (!Array.isArray(list)) continue;
      const valid = list.filter(
        snapshot =>
          snapshot &&
          typeof snapshot === 'object' &&
          (snapshot as { boardType?: unknown }).boardType === boardType,
      );
      await adapter.importBoardSnapshots(
        boardType,
        valid as Parameters<typeof adapter.importBoardSnapshots>[1],
      );
    }
  }

  // ---- Salary board ----
  if (importedData.salaryBoard) {
    await adapter.updateSalaryBoardState(importedData.salaryBoard, importedData.salaryBoard.scopeCircleId ?? importedData.boardScopeId ?? 'root');
  }

  // ---- QoL survey responses ----
  const qolData = importedData.qolSurveyResponses || importedData.qolSurvey || importedData.qol_survey;
  if (qolData) {
    for (const [userId, responses] of Object.entries(qolData)) {
      await adapter.saveQolSurveyResponse(userId, responses as QolSurveyResponseEntity);
    }
  }

  // ---- Frameworks ----
  if (importedData.frameworks && Array.isArray(importedData.frameworks)) {
    await adapter.importFrameworks(importedData.frameworks);
    if (isCollaborationEnabled()) {
      // The frameworks room is bound to the active scope. Mirror only rows that
      // belong to it; writing other scopes' frameworks here would leak them into
      // the active scope's live map while REST stored them under their own scope.
      const activeFrameworks = importedData.frameworks.filter(
        (framework: { scopeCircleId?: string | null }) => isActiveScope(framework.scopeCircleId),
      );
      transactResource('frameworks', () => {
        yFrameworks.clear();
        activeFrameworks.forEach((framework: { id: string; [key: string]: unknown }) => {
          yFrameworks.set(framework.id, framework);
        });
      });
    }
  }

  // ---- Votes + vote artifacts ----
  if (importedData.votes && Array.isArray(importedData.votes)) {
    await adapter.importVotes(importedData.votes);
  }
  if (importedData.voteResponses && Array.isArray(importedData.voteResponses)) {
    await adapter.importVoteResponses(importedData.voteResponses);
  }

  if (Array.isArray(importedData.voteRankingSubmissions)) {
    // Scope the replacement to the votes the backup contains, including votes
    // with zero ballots, so a restore replaces instead of merging without
    // touching votes that were created after the export. A pre-v6 backup has no
    // ballot section and leaves existing ballots untouched.
    const backupVoteIds = Array.isArray(importedData.votes)
      ? Array.from(
          new Set(
            (importedData.votes as { id?: string }[])
              .map(vote => vote?.id)
              .filter((id): id is string => typeof id === 'string'),
          ),
        )
      : undefined;
    // Votes whose ballots the exporter could not read are absent from this file,
    // so they must stay out of the replace scope; replacing them would delete
    // ballots the backup never contained. Older backups lack the field (and were
    // exported before the read was gated), so they keep the full scope.
    const incompleteVoteIds = Array.isArray(importedData.incompleteRankingVoteIds)
      ? new Set(
          (importedData.incompleteRankingVoteIds as unknown[])
            .filter((id): id is string => typeof id === 'string'),
        )
      : null;
    const scopedVoteIds = backupVoteIds && incompleteVoteIds
      ? backupVoteIds.filter(id => !incompleteVoteIds.has(id))
      : backupVoteIds;
    await adapter.importVoteRankingSubmissions(
      importedData.voteRankingSubmissions,
      scopedVoteIds,
    );
  }
  if (importedData.voteLoops && Array.isArray(importedData.voteLoops)) {
    await adapter.importVoteLoops(importedData.voteLoops);
  }
  if (importedData.voteModerators && Array.isArray(importedData.voteModerators)) {
    await adapter.importVoteModerators(importedData.voteModerators);
  }

  // ---- Pomodoro sessions ----
  if (importedData.pomodoroSessions && Array.isArray(importedData.pomodoroSessions)) {
    await adapter.importPomodoroSessions(importedData.pomodoroSessions);
  }

  // ---- Task templates (localStorage-backed, scope-aware) ----
  if (Array.isArray(importedData.taskTemplates)) {
    const workspaceTemplates = (importedData.taskTemplates as TaskTemplate[])
      .filter(t => t && t.id && (!t.scope || t.scope === 'workspace'));
    const userTemplates = (importedData.taskTemplates as TaskTemplate[])
      .filter(t => t && t.id && t.scope === 'user');
    if (workspaceTemplates.length > 0) saveTemplates('workspace', workspaceTemplates);
    if (userTemplates.length > 0) saveTemplates('user', userTemplates);
  }

  // ---- Sprint ceremony (restore replaces server state) ----
  if (importedData.sprintState) {
    await adapter.updateSprintState(importedData.sprintState, { force: true });
  }

  // ---- Per-user retrospective contributions (separate store) ----
  // Replaces the scope's contributions so a restore cannot mix the backup with
  // rows left over from the pre-restore workspace. Older backups omit the field
  // and are left untouched, since they predate per-person contributions.
  if (Array.isArray(importedData.sprintRetroContributions)) {
    const scopeId =
      (importedData.sprintState as { scopeCircleId?: string | null } | undefined)?.scopeCircleId
      ?? importedData.boardScopeId
      ?? getActiveScopeId();
    await adapter.importSprintRetroContributions(
      importedData.sprintRetroContributions as SprintRetroContributionExport[],
      scopeId,
    );
  }

  // ---- Restore active user identity ----
  if (importedData.activeUserId) {
    const Cookies = (await import('js-cookie')).default;
    Cookies.set('p3fo_user_id', importedData.activeUserId, { expires: 365 * 10 });
    localStorage.setItem('p3fo_user_id', importedData.activeUserId);
  }

  return { droppedReminderTaskLinks };
}