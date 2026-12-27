import { getPersistenceAdapter } from '@/lib/persistence-factory';
import { QolSurveyResponseEntity, MonthlyBalanceData } from '@/lib/persistence-types';
import { saveTemplates, type TaskTemplate } from '@/lib/task-templates';
import {
  yTasks,
  yUserSettings,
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
import { resolveColumnOrder } from '@/lib/column-order';
import { syncDreamBoardToYjs, syncFertilizationBoardToYjs } from '@/lib/board-yjs-sync';
import type {
  BoardSnapshot,
  BoardSnapshotType,
  DreamBoardEntity,
  FertilizationBoardEntity,
  SalaryBoardEntity,
  SprintStateEntity,
} from '@/lib/persistence-types';
import { getActiveScopeId, normalizeActiveScopeId } from '@/lib/scope-state';
import { CURRENT_BACKUP_SCHEMA_VERSION } from '@/lib/schema-version';
import {
  BOARD_SNAPSHOT_TYPES,
  MAX_SCOPES_PER_IMPORT,
  MAX_SNAPSHOTS_PER_IMPORT,
  MAX_SNAPSHOT_IMPORT_BODY_BYTES,
} from '@/lib/board-snapshots';
import { forEachWithConcurrency } from '@/lib/concurrency';
import type { ManualDrivingMetricsReport, SprintRetroContributionExport } from '@/lib/sprint-types';

export { CURRENT_BACKUP_SCHEMA_VERSION };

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

/**
 * Per-scope backup payload. Every field is optional so an exporter that could
 * not read one resource (or an incomplete older backup) leaves that resource
 * untouched on restore instead of clearing it.
 */
export interface ScopedBackupData {
  fertilizationBoard?: FertilizationBoardEntity | null;
  dreamBoard?: DreamBoardEntity | null;
  salaryBoard?: SalaryBoardEntity | null;
  sprintState?: SprintStateEntity | null;
  sprintRetroContributions?: SprintRetroContributionExport[];
  boardSnapshots?: { dream?: BoardSnapshot[]; fertilization?: BoardSnapshot[] };
}

export type ScopedBackupDataByScope = Record<string, ScopedBackupData>;

function isScopedBackupEntry(value: unknown): value is ScopedBackupData {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getScopedBackupData(importedData: {
  scopedData?: unknown;
}): ScopedBackupDataByScope | null {
  const raw = importedData.scopedData;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as ScopedBackupDataByScope;
}

function isSnapshotForBoardType(value: unknown, boardType: BoardSnapshotType): value is BoardSnapshot {
  return Boolean(value) &&
    typeof value === 'object' &&
    (value as { boardType?: unknown }).boardType === boardType;
}

// Keep each board-snapshot import request below the server's shared zod caps
// and JSON body limit, with a margin for the request envelope. Multi-scope
// backups would otherwise be rejected mid-restore after other resources were
// replaced.
const MAX_SNAPSHOT_IMPORT_BYTES = Math.floor(MAX_SNAPSHOT_IMPORT_BODY_BYTES * 0.8);
// Bounded concurrency for independent per-scope writes; high enough to hide
// network latency, low enough to avoid piling up requests on SQLite/Postgres.
const SCOPED_WRITE_CONCURRENCY = 4;

interface ScopedSnapshotGroup {
  scopeId: string;
  snapshots: BoardSnapshot[];
}

interface SnapshotImportBatch {
  snapshots: BoardSnapshot[];
  replaceScopes: string[];
}

function jsonByteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/**
 * Pack scope snapshot groups into atomic import requests. Each scope's complete
 * history must fit in the same request as its `replaceScopes` entry: splitting
 * one scope across requests would delete its existing history in the first
 * request and leave it truncated if a later chunk failed.
 */
function buildSnapshotImportBatches(groups: ScopedSnapshotGroup[]): SnapshotImportBatch[] {
  const batches: SnapshotImportBatch[] = [];
  let current: SnapshotImportBatch | null = null;
  let currentBytes = 0;

  const flush = () => {
    if (current) {
      batches.push(current);
      current = null;
      currentBytes = 0;
    }
  };

  for (const group of groups) {
    const groupBytes = group.snapshots.reduce((sum, snapshot) => sum + jsonByteLength(snapshot), 0);
    const fitsInCurrent =
      current !== null &&
      current.replaceScopes.length < MAX_SCOPES_PER_IMPORT &&
      current.snapshots.length + group.snapshots.length <= MAX_SNAPSHOTS_PER_IMPORT &&
      currentBytes + groupBytes <= MAX_SNAPSHOT_IMPORT_BYTES;
    if (fitsInCurrent) {
      current!.snapshots.push(...group.snapshots);
      current!.replaceScopes.push(group.scopeId);
      currentBytes += groupBytes;
      continue;
    }

    const fitsAlone =
      group.snapshots.length <= MAX_SNAPSHOTS_PER_IMPORT &&
      groupBytes <= MAX_SNAPSHOT_IMPORT_BYTES;
    if (fitsAlone) {
      flush();
      current = {
        snapshots: [...group.snapshots],
        replaceScopes: [group.scopeId],
      };
      currentBytes = groupBytes;
      continue;
    }

    // Oversized single scope: fail before any destructive request is issued
    // rather than split the replacement across transactions where a later
    // chunk failure would leave the scope's old history gone and only a prefix
    // of the backup restored.
    throw new Error(
      `Board snapshot history for scope "${group.scopeId}" is too large to restore atomically ` +
      `(${group.snapshots.length} snapshots, ${groupBytes} bytes). No data was changed; ` +
      'trim that scope\'s snapshots from the backup or restore it separately.',
    );
  }
  flush();
  return batches;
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
  const scopedData = getScopedBackupData(importedData);
  const scopedEntries = scopedData
    ? Object.entries(scopedData).filter(
        (entry): entry is [string, ScopedBackupData] => isScopedBackupEntry(entry[1]),
      )
    : [];
  // A server predating per-snapshot scope ids strips `scopeCircleId` and
  // `replaceScopes`, collapsing every scope's snapshots into the root scope and
  // deleting root history. Fail before writing anything when that support is
  // absent instead of silently corrupting snapshot history mid-restore.
  if (
    scopedEntries.some(([, entry]) => entry.boardSnapshots !== undefined) &&
    adapter.supportsScopedSnapshotImport &&
    !(await adapter.supportsScopedSnapshotImport())
  ) {
    throw new Error(
      'This backup contains per-scope board snapshots, but the server does not support scoped snapshot restore. Upgrade the server before restoring this backup.',
    );
  }
  // Build (and validate) every snapshot batch before any write, so an oversized
  // scope aborts the restore instead of failing after other resources were
  // replaced or after a scope's old snapshot history was deleted.
  const scopedSnapshotBatches: Partial<Record<BoardSnapshotType, SnapshotImportBatch[]>> = {};
  if (scopedData) {
    for (const boardType of BOARD_SNAPSHOT_TYPES) {
      const groups: ScopedSnapshotGroup[] = [];
      for (const [scopeId, rawScopeData] of scopedEntries) {
        const list = rawScopeData.boardSnapshots?.[boardType];
        // An absent key means that scope/board history failed to export or
        // predates snapshots; leave its stored history untouched. An explicit
        // empty array means "no snapshots", so include the scope in
        // replaceScopes to clear it on restore.
        if (!Array.isArray(list)) continue;
        const validSnapshots = list
          .filter((snapshot): snapshot is BoardSnapshot => isSnapshotForBoardType(snapshot, boardType))
          .map(snapshot => ({ ...snapshot, scopeCircleId: scopeId }));
        // A non-empty list that filters to zero valid snapshots is a corrupt or
        // mismatched backup, not an intentional "no snapshots" marker. Failing
        // before any write keeps legacy behavior from silently clearing history.
        if (list.length > 0 && validSnapshots.length === 0) {
          throw new Error(
            `Board snapshot history for scope "${scopeId}" (${boardType}) is non-empty but ` +
            'contains no valid snapshots for that board type. No data was changed; repair the backup and retry.',
          );
        }
        groups.push({ scopeId, snapshots: validSnapshots });
      }
      if (groups.length > 0) {
        scopedSnapshotBatches[boardType] = buildSnapshotImportBatches(groups);
      }
    }
  }
  let droppedReminderTaskLinks = 0;

  const resolveImportedScope = (
    entityScope: string | null | undefined,
    fallbackScope?: string | null,
  ): string => entityScope ?? fallbackScope ?? importedData.boardScopeId ?? 'root';

  // Shared tail for both board types: resolve the write scope, persist via the
  // board-specific adapter call, then mirror to the active Yjs room only when
  // the scopes agree. The live board room is bound to the active scope, so
  // mirroring a board from another scope would write it into the active scope's
  // room while REST stores it under the file's scope; otherwise REST stays
  // authoritative and the target scope reloads its board on navigation.
  const applyMigratedBoard = async <T extends { scopeCircleId?: string | null }>(
    migratedBoard: T,
    fallbackScope: string | null | undefined,
    update: (board: T, scopeId: string) => Promise<void>,
    sync: (board: T) => void,
  ): Promise<void> => {
    const boardScope = resolveImportedScope(migratedBoard.scopeCircleId, fallbackScope);
    await update(migratedBoard, boardScope);
    if (isActiveScope(boardScope)) {
      sync(migratedBoard);
    }
  };

  const migrateBoard = <T extends {
    cards: { offlineVotes?: number | Record<string, number> }[];
    columns: { id: string }[];
    columnOrder?: string[];
  }>(board: T): T & { columnOrder: string[] } => ({
    ...board,
    cards: migrateOfflineVotes(board.cards) as T['cards'],
    // The server preserves an existing custom order when an older backup
    // omits `columnOrder`, so send the backup's column order explicitly to
    // keep REST and the mirrored Yjs room consistent.
    columnOrder: resolveColumnOrder(board.columns, board.columnOrder),
  });

  const applyFertilizationBoard = async (
    fertilizationBoard: FertilizationBoardEntity,
    fallbackScope?: string | null,
  ): Promise<void> => {
    const migratedBoard = migrateBoard(fertilizationBoard);
    await applyMigratedBoard(
      migratedBoard,
      fallbackScope,
      (board, scopeId) => adapter.updateFertilizationBoardState(board, scopeId),
      board => syncFertilizationBoardToYjs(board as Partial<FertilizationBoardEntity>),
    );
  };

  const applyDreamBoard = async (
    board: DreamBoardEntity,
    fallbackScope?: string | null,
  ): Promise<void> => {
    const migratedBoard = migrateBoard(board);
    await applyMigratedBoard(
      migratedBoard,
      fallbackScope,
      (migrated, scopeId) => adapter.updateDreamBoardState(migrated, scopeId),
      migrated => syncDreamBoardToYjs(migrated as Partial<DreamBoardEntity>),
    );
  };

  const applySalaryBoard = async (
    salaryBoard: SalaryBoardEntity,
    fallbackScope?: string | null,
  ): Promise<void> => {
    const scopeId = resolveImportedScope(salaryBoard.scopeCircleId, fallbackScope);
    await adapter.updateSalaryBoardState(salaryBoard, scopeId);
  };

  const applySprintState = async (
    state: SprintStateEntity,
    fallbackScope?: string | null,
  ): Promise<void> => {
    const scopeId = resolveImportedScope(state.scopeCircleId, fallbackScope);
    await adapter.updateSprintState({ ...state, scopeCircleId: scopeId }, { force: true });
  };

  const applySprintRetroContributions = async (
    records: SprintRetroContributionExport[],
    scopeId: string,
  ): Promise<void> => {
    await adapter.importSprintRetroContributions(records, scopeId);
  };

  // Run one bounded-concurrency write per scope entry whose selected value is
  // present, so every scoped resource shares the same filtering/concurrency
  // semantics while each caller keeps its own apply helper.
  const forEachScopedEntry = async <T,>(
    select: (scopeData: ScopedBackupData) => T | undefined,
    apply: (selected: T, scopeId: string, scopeData: ScopedBackupData) => Promise<void>,
  ): Promise<void> => {
    const items = scopedEntries
      .map(([scopeId, scopeData]) => ({ scopeId, scopeData, selected: select(scopeData) }))
      .filter(
        (item): item is { scopeId: string; scopeData: ScopedBackupData; selected: T } =>
          item.selected !== undefined,
      );
    await forEachWithConcurrency(items, SCOPED_WRITE_CONCURRENCY, async ({ scopeId, scopeData, selected }) => {
      await apply(selected, scopeId, scopeData);
    });
  };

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

  // ---- Board snapshot history (optional; absent keys are left untouched) ----
  // Restore snapshots right after the circle hierarchy, before any other
  // destructive write. Scoped snapshot import is the newest server-only route;
  // running it first means a mixed-version rolling deploy where the probe hit a
  // new replica but this request lands on an old one aborts before tasks,
  // reminders, settings and boards are overwritten. Circles are a prerequisite
  // upsert (new child scopes must exist for the server to resolve them) and are
  // non-destructive.
  // Restore a set of snapshot batches atomically. A single batch is one
  // destructive request (already transactional on the server). More than one
  // batch (multiple scopes and/or both board types) is staged without touching
  // live history and committed in one DB transaction, so a later failure cannot
  // leave earlier scopes or board types replaced.
  const restoreSnapshotBatches = async (
    batches: Array<{
      boardType: BoardSnapshotType;
      snapshots: BoardSnapshot[];
      replaceScopes?: string[];
    }>,
  ): Promise<void> => {
    if (batches.length === 0) return;
    if (batches.length === 1) {
      const [{ boardType, snapshots, replaceScopes }] = batches;
      if (replaceScopes === undefined) {
        await adapter.importBoardSnapshots(boardType, snapshots);
      } else {
        await adapter.importBoardSnapshots(boardType, snapshots, { replaceScopes });
      }
      return;
    }
    const createSession = adapter.createBoardSnapshotImportSession?.bind(adapter);
    const stageBatch = adapter.stageBoardSnapshotImportBatch?.bind(adapter);
    const commitSession = adapter.commitBoardSnapshotImportSession?.bind(adapter);
    const abortSession = adapter.abortBoardSnapshotImportSession?.bind(adapter);
    if (!createSession || !stageBatch || !commitSession || !abortSession) {
      throw new Error(
        'This backup requires a multi-batch board snapshot restore, but the current backend ' +
        'does not support atomic staged restores. No data was changed; upgrade the server and retry.',
      );
    }
    const sessionId = await createSession();
    try {
      for (const { boardType, snapshots, replaceScopes } of batches) {
        if (replaceScopes === undefined) {
          await stageBatch(sessionId, boardType, snapshots);
        } else {
          await stageBatch(sessionId, boardType, snapshots, { replaceScopes });
        }
      }
      await commitSession(sessionId);
    } catch (error) {
      try {
        await abortSession(sessionId);
      } catch {
        // Best effort cleanup; the server expires abandoned sessions by TTL.
      }
      throw error;
    }
  };

  if (scopedData) {
    const pendingBatches: Array<{
      boardType: BoardSnapshotType;
      snapshots: BoardSnapshot[];
      replaceScopes: string[];
    }> = [];
    for (const boardType of BOARD_SNAPSHOT_TYPES) {
      for (const batch of scopedSnapshotBatches[boardType] ?? []) {
        pendingBatches.push({
          boardType,
          snapshots: batch.snapshots,
          replaceScopes: batch.replaceScopes,
        });
      }
    }
    await restoreSnapshotBatches(pendingBatches);
  } else if (importedData.boardSnapshots && typeof importedData.boardSnapshots === 'object') {
    const snapshotData = importedData.boardSnapshots as {
      dream?: unknown;
      fertilization?: unknown;
    };
    const legacyBatches: Array<{ boardType: BoardSnapshotType; snapshots: BoardSnapshot[] }> = [];
    for (const boardType of BOARD_SNAPSHOT_TYPES) {
      if (!(boardType in snapshotData)) continue;
      const list = snapshotData[boardType];
      if (!Array.isArray(list)) continue;
      const valid = list.filter((snapshot): snapshot is BoardSnapshot =>
        isSnapshotForBoardType(snapshot, boardType),
      );
      legacyBatches.push({ boardType, snapshots: valid });
    }
    // Legacy backups can carry both board types. Route them through the same
    // staged commit as scoped restores so a failure on the second board type
    // cannot leave the first replaced and the second untouched.
    await restoreSnapshotBatches(legacyBatches);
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
  if (scopedData) {
    await forEachScopedEntry(
      scopeData => scopeData.fertilizationBoard ?? undefined,
      (board, scopeId) => applyFertilizationBoard(board, scopeId),
    );
  } else {
    const fertilizationBoard = importedData.fertilizationBoard || importedData.celebrationBoard;
    if (fertilizationBoard) {
      await applyFertilizationBoard(fertilizationBoard);
    }
  }

  // ---- Dream board ----
  if (scopedData) {
    await forEachScopedEntry(
      scopeData => scopeData.dreamBoard ?? undefined,
      (board, scopeId) => applyDreamBoard(board, scopeId),
    );
  } else if (importedData.dreamBoard) {
    await applyDreamBoard(importedData.dreamBoard);
  }

  // ---- Salary board ----
  if (scopedData) {
    await forEachScopedEntry(
      scopeData => scopeData.salaryBoard ?? undefined,
      (board, scopeId) => applySalaryBoard(board, scopeId),
    );
  } else if (importedData.salaryBoard) {
    await applySalaryBoard(importedData.salaryBoard);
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
  if (scopedData) {
    await forEachScopedEntry(
      scopeData => scopeData.sprintState ?? undefined,
      (state, scopeId) => applySprintState(state, scopeId),
    );
  } else if (importedData.sprintState) {
    await applySprintState(importedData.sprintState);
  }

  // ---- Per-user retrospective contributions (separate store) ----
  // Replaces each scope's contributions so a restore cannot mix the backup with
  // rows left over from the pre-restore workspace. Older backups omit the field
  // and are left untouched, since they predate per-person contributions.
  if (scopedData) {
    await forEachScopedEntry(
      scopeData => Array.isArray(scopeData.sprintRetroContributions)
        ? scopeData.sprintRetroContributions
        : undefined,
      (records, scopeId, scopeData) => {
        const retroScope = resolveImportedScope(scopeData.sprintState?.scopeCircleId, scopeId);
        return applySprintRetroContributions(records, retroScope);
      },
    );
  } else if (Array.isArray(importedData.sprintRetroContributions)) {
    const scopeId =
      (importedData.sprintState as { scopeCircleId?: string | null } | undefined)?.scopeCircleId
      ?? importedData.boardScopeId
      ?? getActiveScopeId();
    await applySprintRetroContributions(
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