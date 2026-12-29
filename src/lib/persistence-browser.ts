import { PersistenceAdapter, TaskEntity, UserSettingsEntity, AppSettingsEntity, QolSurveyResponseEntity, FilterStateEntity, StorageMetadata, FertilizationBoardEntity, DreamBoardEntity, SalaryBoardEntity, ReminderEntity, CircleEntity, FrameworkEntity, FrameworkType, VoteEntity, VoteResponseEntity, VoteDraftEntity, VotePresenceEntity, VoteRankingSubmission, VoteLoop, VoteModerator, VoteKind, PomodoroSession, BoardSnapshot, BoardSnapshotSummary, BoardSnapshotType, CreateBoardSnapshotInput, AccessGrantEntity, AccessRoleEntity, QliAggregate, SprintRetroStatus, SprintRetroContributionExport, SprintWellbeingStatus } from './persistence-types';
import { computeQliAggregate } from './qol-scoring';
import { captureSprintDrivingMetrics, resolveClientCloseAnalytics, who5CaptureFields } from './driving-metrics';
import { toMetricTasks } from './metrics';
import { createDefaultAccessRoles, mergeDefaultAccessRoles } from './access/defaults';
import {
  BoardSnapshotNotFoundError,
  MAX_SNAPSHOT_TITLE_LENGTH,
  MAX_SNAPSHOT_TOTAL_BYTES,
  MAX_SNAPSHOTS_PER_BOARD,
  nextSnapshotCreatedAt,
  resolveSnapshotImportScopes,
  snapshotRowToSummary,
  withSnapshotMetrics,
} from './board-snapshots';
import type { SprintStateEntity, SprintEntity, SprintOutcome, SprintRetroAuthor, SprintRetroContributionFields } from './sprint-types';
import { computeIndividualMetrics, findMetricUser, resolveUserTaskRefs } from './individual-metrics';
import type { IndividualMetricsParams, IndividualMetricsResult } from './individual-metrics';
import {
  applyClose,
  applyReopen,
  buildScopeSnapshot,
  buildSprintRetroStatus,
  buildSprintTasks,
  buildWellbeingStatus,
  canEditWellbeingResponse,
  createEmptySprintState,
  isRetroRevealed,
  isTerminalTask,
  normalizeRetroContribution,
  previousClosedTargetPoints,
  reopenBlockedReason,
  scopeSprintTargetUpdates,
  startSprint as startSprintEntity,
} from './sprint-types';
import { DEFAULT_POMODORO_CONFIG, DEFAULT_FOCUS_MODE_CONFIG } from './pomodoro-types';
import { DEFAULT_TRAVELER_CONFIG } from './traveler-types';
import { DEFAULT_CATEGORIES, sanitizeAppSettingsTaxonomy } from './workspace-taxonomy';
import { getActiveRootScopeId, getActiveScopeId, normalizeActiveScopeId } from './scope-state';
import { sanitizeReminderTaskLinks } from './reminder-task-links';

// Storage keys
const TASKS_STORAGE_KEY = 'dyad_task_board_v1';
const USER_SETTINGS_STORAGE_KEY = 'p3fo_user_settings_v1';
const APP_SETTINGS_STORAGE_KEY = 'dyad_settings_v1';
const QOL_SURVEY_STORAGE_KEY = 'qolSurveyResponse';
const FILTERS_STORAGE_KEY = 'taskFilters';
const FERTILIZATION_BOARD_STORAGE_KEY = 'fertilizationBoard';
const DREAM_BOARD_STORAGE_KEY = 'dreamBoard';
const SALARY_BOARD_STORAGE_KEY = 'salaryBoard';
const SPRINT_STATE_STORAGE_KEY = 'sprintState';
const SPRINT_WELLBEING_STORAGE_KEY = 'p3fo_sprint_wellbeing_v1';
const SPRINT_RETRO_STORAGE_KEY = 'p3fo_sprint_retro_contributions_v1';

/**
 * Namespace the browser retro store by scope and sprint to match the server's
 * `(scopeCircleId, sprintId, userId)` primary key. Sprint ids are only unique
 * per scope, so a bare `sprintId` would let two circles overwrite each other.
 */
function retroStoreKey(scopeCircleId: string, sprintId: string): string {
  return `${scopeCircleId}::${sprintId}`;
}

/**
 * Namespace the browser well-being store by scope and sprint to match the
 * server's `(scopeCircleId, sprintId, userId)` primary key. A bare `sprintId`
 * would let two circles sharing an id read or overwrite each other's answers.
 */
function wellbeingStoreKey(scopeCircleId: string, sprintId: string): string {
  return `${scopeCircleId}::${sprintId}`;
}
const CIRCLES_STORAGE_KEY = 'p3fo_circles_v1';
const REMINDERS_STORAGE_KEY = 'p3fo_reminders_v1';
const FRAMEWORKS_STORAGE_KEY = 'p3fo_frameworks_v1';
const VOTES_STORAGE_KEY = 'p3fo_votes_v1';
const VOTE_RESPONSES_STORAGE_KEY = 'p3fo_vote_responses_v1';
const VOTE_RANKING_SUBMISSIONS_STORAGE_KEY = 'p3fo_vote_ranking_submissions_v1';
const VOTE_LOOPS_STORAGE_KEY = 'p3fo_vote_loops_v1';
const VOTE_MODERATORS_STORAGE_KEY = 'p3fo_vote_moderators_v1';
const POMODORO_SESSIONS_STORAGE_KEY = 'p3fo_pomodoro_sessions_v1';
const BOARD_SNAPSHOTS_STORAGE_KEY = 'boardSnapshots';
const NOTIFIED_KEYS_STORAGE_KEY = 'p3fo_notified_keys_v1';
const ACCESS_ROLES_STORAGE_KEY = 'p3fo_access_roles_v1';
const ACCESS_GRANTS_STORAGE_KEY = 'p3fo_access_grants_v1';

export { NOTIFIED_KEYS_STORAGE_KEY };

/**
 * Canonical localStorage key for a scoped board/sprint value.
 *
 * Writers normalize the legacy `'root'`/null sentinel to the resolved root id
 * before building the key. The reader must apply the same rule, or a
 * default-scope read (`'root'`) after the workspace root resolved probes
 * `${baseKey}_root` and never finds data written to `${baseKey}_<realRoot>`.
 * One helper keeps the two paths from drifting.
 */
function scopedStorageKey(baseKey: string, scopeCircleId: string): string {
  return `${baseKey}_${normalizeActiveScopeId(scopeCircleId)}`;
}

function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: string; code?: number };
  return (
    candidate.name === 'QuotaExceededError' ||
    candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    candidate.code === 22 ||
    candidate.code === 1014
  );
}

function sortSnapshotsNewestFirst<T extends { createdAt: string; id: string }>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    const byCreated = b.createdAt.localeCompare(a.createdAt);
    if (byCreated !== 0) return byCreated;
    return b.id.localeCompare(a.id);
  });
}

function toSnapshotSummary(snapshot: BoardSnapshot): BoardSnapshotSummary {
  // Delegate to the shared projection so the browser and server adapters
  // cannot drift on the summary shape.
  return snapshotRowToSummary(snapshot as unknown as Record<string, unknown>);
}

/**
 * Keep at most `MAX_SNAPSHOTS_PER_BOARD` snapshots per (board type, scope),
 * newest first, without touching the browser byte budget. Scoping the cap
 * matches the server adapter, where one scope's saves cannot evict another
 * scope's history.
 */
function capSnapshotsPerBoard(list: BoardSnapshot[]): BoardSnapshot[] {
  const sorted = sortSnapshotsNewestFirst(list);
  const perBoardCount = new Map<string, number>();
  const kept: BoardSnapshot[] = [];
  for (const snapshot of sorted) {
    // Normalize the legacy `'root'`/null sentinel to the resolved root id so a
    // pre-upgrade snapshot shares the bucket with post-upgrade root snapshots.
    const bucket = `${snapshot.boardType}\u0000${normalizeActiveScopeId(snapshot.scopeCircleId)}`;
    const count = perBoardCount.get(bucket) ?? 0;
    if (count >= MAX_SNAPSHOTS_PER_BOARD) continue;
    perBoardCount.set(bucket, count + 1);
    kept.push(snapshot);
  }
  return kept;
}

/**
 * Whether a task belongs to a sprint scope. Mirrors the server's
 * `COALESCE("scopeCircleId", 'root') = scopeId` membership filter. The sprint
 * start/close paths share this helper so they cannot silently diverge from each
 * other. (This is intentionally narrower than `isScopeInActiveScope`, which
 * also resolves the active scope to the real root id.)
 */
function taskMatchesSprintScope(taskScope: string | null | undefined, scopeCircleId: string): boolean {
  return (taskScope ?? 'root') === scopeCircleId;
}

/**
 * Enforce the per-board count cap and the browser byte budget, keeping the
 * newest snapshots and pruning the oldest first.
 */
function pruneSnapshots(list: BoardSnapshot[]): BoardSnapshot[] {
  const kept = capSnapshotsPerBoard(list);
  let totalBytes = kept.reduce((sum, snapshot) => sum + snapshot.sizeBytes, 0);
  while (totalBytes > MAX_SNAPSHOT_TOTAL_BYTES && kept.length > 0) {
    const removed = kept.pop();
    if (!removed) break;
    totalBytes -= removed.sizeBytes;
  }
  return kept;
}

function readSnapshotsFromStorage(): BoardSnapshot[] {
  if (typeof window === 'undefined') return [];
  try {
    const stored = localStorage.getItem(BOARD_SNAPSHOTS_STORAGE_KEY);
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed) ? (parsed as BoardSnapshot[]) : [];
  } catch (error) {
    console.error('Error reading board snapshots from localStorage:', error);
    return [];
  }
}

/**
 * Write snapshots, pruning the oldest and retrying once when the browser
 * quota is exceeded.
 */
function writeSnapshotsToStorage(snapshots: BoardSnapshot[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(BOARD_SNAPSHOTS_STORAGE_KEY, JSON.stringify(snapshots));
    return;
  } catch (error) {
    if (!isQuotaExceededError(error)) {
      throw error;
    }
  }
  // Retry once after pruning the oldest snapshot. With a single snapshot there
  // is nothing cheaper to write, so retry the same payload to surface the quota
  // error instead of silently dropping the new snapshot.
  const reduced = snapshots.length > 1 ? snapshots.slice(0, -1) : snapshots;
  try {
    localStorage.setItem(BOARD_SNAPSHOTS_STORAGE_KEY, JSON.stringify(reduced));
  } catch (error) {
    if (isQuotaExceededError(error)) {
      throw new Error('Unable to store board snapshot: browser storage is full.');
    }
    throw error;
  }
}

function normalizeSnapshotTitle(title: string): string {
  const trimmed = (title || '').trim();
  if (trimmed.length === 0) {
    throw new Error('Snapshot title cannot be empty.');
  }
  if (trimmed.length > MAX_SNAPSHOT_TITLE_LENGTH) {
    throw new Error(`Snapshot title must be at most ${MAX_SNAPSHOT_TITLE_LENGTH} characters.`);
  }
  return trimmed;
}

function newSnapshotId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `snap_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}


// Default values
const DEFAULT_USER_SETTINGS: UserSettingsEntity = {
  userId: 'default-user',
  username: 'User',
  logo: '',
  hasCompletedOnboarding: false,
  workload: 60,
  splitTime: '13:00',
  cardCompactness: 0,
  archived: false,
  hasSeenProductTour: false,
  productTourVersion: 0,
};

const DEFAULT_APP_SETTINGS: AppSettingsEntity = {
  splitTime: 40,
  userWorkloadPercentage: 80,
  weeksComputation: 4,
  highImpactTaskGoal: 5,
  failureRateGoal: 10,
  qliGoal: 7,
  newCapabilitiesGoal: 3,
  hoursToBeDoneByDay: 8,
  cardAgingBaseDays: 30,
  disabledModules: [],
  pomodoroConfig: DEFAULT_POMODORO_CONFIG,
  focusModeConfig: DEFAULT_FOCUS_MODE_CONFIG,
  travelerConfig: DEFAULT_TRAVELER_CONFIG,
  categories: [...DEFAULT_CATEGORIES],
  colorLabels: {},
};

type SnapshotImportOperation = {
  boardType: BoardSnapshotType;
  snapshots: BoardSnapshot[];
  replaceScopes?: string[];
};

export class BrowserJsonPersistence implements PersistenceAdapter {
  readonly mode = 'browser' as const;
  // Staging for multi-batch restores. Held in memory and applied in one
  // localStorage write at commit so a later batch failing on the browser byte
  // budget cannot leave earlier scopes replaced and the rest untouched.
  private snapshotImportSessions = new Map<string, SnapshotImportOperation[]>();

  async listTasks(userId?: string, excludeStatuses?: string[]): Promise<TaskEntity[]> {
    if (typeof window === 'undefined') {
      return [];
    }

    try {
      const stored = localStorage.getItem(TASKS_STORAGE_KEY);
      let allTasks = stored ? JSON.parse(stored) : [];

      if (userId) {
        allTasks = allTasks.filter((task: TaskEntity) => task.userId === userId);
      }

      if (excludeStatuses && excludeStatuses.length > 0) {
        allTasks = allTasks.filter((task: TaskEntity) => !excludeStatuses.includes(task.triageStatus || ''));
      }

      return allTasks;
    } catch (error) {
      console.error('Error reading tasks from localStorage:', error);
      return [];
    }
  }

  async getTaskById(id: string): Promise<TaskEntity | null> {
    if (typeof window === 'undefined') {
      return null;
    }

    try {
      const tasks = await this.listTasks();
      return tasks.find(task => task.id === id) || null;
    } catch (error) {
      console.error('Error getting task from localStorage:', error);
      return null;
    }
  }

  private buildTaskEntity(input: Partial<TaskEntity>): TaskEntity {
    return {
      id: input.id || crypto.randomUUID(),
      title: input.title || 'New Task',
      createdAt: input.createdAt || new Date().toISOString(),
      updatedAt: input.updatedAt ?? null,
      triageStatus: input.triageStatus || 'Backlog',
      urgent: input.urgent || false,
      impact: input.impact || false,
      majorIncident: input.majorIncident || false,
      sprintTarget: input.sprintTarget || false,
      difficulty: input.difficulty || 1,
      timer: input.timer || [],
      category: input.category || 'General',
      terminationDate: input.terminationDate || null,
      dueDate: input.dueDate || null,
      dueTime: input.dueTime ?? null,
      completedAt: input.completedAt || null,
      comment: input.comment || null,
      durationInMinutes: input.durationInMinutes || null,
      priority: input.priority || null,
      userId: input.userId || null,
      parentId: input.parentId || null,
      roleId: input.roleId || null,
      // Preserve the owning circle. Without this every browser-created task
      // became root-scoped, so tasks created inside a circle vanished from it.
      scopeCircleId: input.scopeCircleId ?? 'root',
      children: input.children || [],
      linkedVoteIds: input.linkedVoteIds || undefined,
      blockedSince: input.blockedSince ?? null,
      plannedDate: input.plannedDate ?? null,
      plannedTime: input.plannedTime ?? null,
      plannedPosition: input.plannedPosition ?? null,
      color: input.color ?? 'none',
      recurrence: input.recurrence ?? null,
      seriesId: input.seriesId ?? null,
      occurrenceDate: input.occurrenceDate ?? null,
      deletedAt: input.deletedAt ?? null,
    };
  }

  async createTask(input: Partial<TaskEntity>): Promise<TaskEntity> {
    if (typeof window === 'undefined') {
      throw new Error('Cannot create task in non-browser environment');
    }

    try {
      const tasks = await this.listTasks();
      const newTask = this.buildTaskEntity(input);

      tasks.push(newTask);
      localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(tasks));
      return newTask;
    } catch (error) {
      console.error('Error creating task in localStorage:', error);
      throw error;
    }
  }

  async createTasks(inputs: TaskEntity[]): Promise<TaskEntity[]> {
    if (typeof window === 'undefined') {
      throw new Error('Cannot create tasks in non-browser environment');
    }

    try {
      const tasks = await this.listTasks();
      const created = inputs.map((input) => this.buildTaskEntity(input));

      tasks.push(...created);
      localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(tasks));
      return created;
    } catch (error) {
      console.error('Error creating tasks in localStorage:', error);
      throw error;
    }
  }

  async updateTask(id: string, patch: Partial<TaskEntity>): Promise<TaskEntity> {
    if (typeof window === 'undefined') {
      throw new Error('Cannot update task in non-browser environment');
    }

    try {
      const tasks = await this.listTasks();
      const index = tasks.findIndex(task => task.id === id);

      if (index === -1) {
        throw new Error(`Task with id ${id} not found`);
      }

      tasks[index] = { ...tasks[index], ...patch };
      localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(tasks));
      return tasks[index];
    } catch (error) {
      console.error('Error updating task in localStorage:', error);
      throw error;
    }
  }

  async bulkUpdateTasks(inputs: TaskEntity[]): Promise<void> {
    if (typeof window === 'undefined') {
      throw new Error('Cannot update tasks in non-browser environment');
    }
    if (inputs.length === 0) return;

    try {
      const tasks = await this.listTasks();
      const patches = new Map(inputs.map((input) => [input.id, input]));

      const updated = tasks.map((task) => {
        const patch = patches.get(task.id);
        return patch ? { ...task, ...patch } : task;
      });

      localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(updated));
    } catch (error) {
      console.error('Error bulk-updating tasks in localStorage:', error);
      throw error;
    }
  }

  async deleteTask(id: string): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      const tasks = await this.listTasks();
      const filteredTasks = tasks.filter(task => task.id !== id);
      localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(filteredTasks));
    } catch (error) {
      console.error('Error deleting task from localStorage:', error);
      throw error;
    }
  }

  async bulkUpdateTaskPriorities(items: { id: string; priority: number | undefined }[]): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      const tasks = await this.listTasks();

      for (const { id, priority } of items) {
        const index = tasks.findIndex(task => task.id === id);
        if (index !== -1) {
          tasks[index].priority = priority;
        }
      }

      localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(tasks));
    } catch (error) {
      console.error('Error bulk updating priorities in localStorage:', error);
      throw error;
    }
  }

  async clearAllTasks(): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      localStorage.removeItem(TASKS_STORAGE_KEY);
    } catch (error) {
      console.error('Error clearing tasks from localStorage:', error);
      throw error;
    }
  }

  async importTasks(tasks: TaskEntity[]): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(tasks));
    } catch (error) {
      console.error('Error importing tasks to localStorage:', error);
      throw error;
    }
  }

  async getUserSettings(userId: string): Promise<UserSettingsEntity | null> {
    if (typeof window === 'undefined') {
      return null;
    }

    try {
      const stored = localStorage.getItem(`${USER_SETTINGS_STORAGE_KEY}_${userId}`);
      if (!stored) return null;

      const parsed = JSON.parse(stored);
      // Migration for legacy data
      if (parsed.workload === undefined && parsed.workload_percentage !== undefined) {
        parsed.workload = parsed.workload_percentage;
        delete parsed.workload_percentage;
      }
      return parsed;
    } catch (error) {
      console.error('Error reading user settings from localStorage:', error);
      return null;
    }
  }

  async updateUserSettings(userId: string, patch: Partial<UserSettingsEntity>): Promise<UserSettingsEntity> {
    if (typeof window === 'undefined') {
      throw new Error('Cannot update user settings in a non-browser environment.');
    }

    try {
      const current = await this.getUserSettings(userId) || { ...DEFAULT_USER_SETTINGS, userId };
      const updated = { ...current, ...patch };
      localStorage.setItem(`${USER_SETTINGS_STORAGE_KEY}_${userId}`, JSON.stringify(updated));
      return updated;
    } catch (error) {
      console.error('Error updating user settings in localStorage:', error);
      throw error;
    }
  }

  async listUsers(): Promise<UserSettingsEntity[]> {
    if (typeof window === 'undefined') {
      return [];
    }

    try {
      const users: UserSettingsEntity[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith(`${USER_SETTINGS_STORAGE_KEY}_`)) {
          const stored = localStorage.getItem(key);
          if (stored) {
            const parsed = JSON.parse(stored);
            // Migration for legacy data
            if (parsed.workload === undefined && parsed.workload_percentage !== undefined) {
              parsed.workload = parsed.workload_percentage;
              delete parsed.workload_percentage;
            }
            users.push(parsed);
          }
        }
      }
      return users;
    } catch (error) {
      console.error('Error listing users from localStorage:', error);
      return [];
    }
  }

  async migrateUser(oldUserId: string, newUserId: string): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      // 1. Delete old user's tasks (target UUID's tasks are the source of truth)
      const tasks = await this.listTasks();
      const filteredTasks = tasks.filter(task => task.userId !== oldUserId);
      localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(filteredTasks));

      // 2. Delete old user settings (target UUID's settings prevail)
      localStorage.removeItem(`${USER_SETTINGS_STORAGE_KEY}_${oldUserId}`);

      // 3. Delete old user's attributed retro notes so they do not linger as
      // unknown-author entries after the id migration.
      this.removeRetroContributionsForUser(oldUserId);

      console.log(`Switched from ${oldUserId} to ${newUserId} (old user data discarded)`);
    } catch (error) {
      console.error('Error migrating user data:', error);
      throw error;
    }
  }

  async deleteUser(userId: string): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      localStorage.removeItem(`${USER_SETTINGS_STORAGE_KEY}_${userId}`);
      localStorage.removeItem(`${QOL_SURVEY_STORAGE_KEY}_${userId}`);
      // Attributed retro notes are keyed by userId; drop them too so a deleted
      // account cannot keep surfacing in closed-sprint reports.
      this.removeRetroContributionsForUser(userId);
      console.log(`Deleted user ${userId}`);
    } catch (error) {
      console.error('Error deleting user from localStorage:', error);
      throw error;
    }
  }

  async clearAllUsers(): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && (key.startsWith(`${USER_SETTINGS_STORAGE_KEY}_`) || key.startsWith(`${QOL_SURVEY_STORAGE_KEY}_`))) {
          keysToRemove.push(key);
        }
      }

      keysToRemove.forEach(key => localStorage.removeItem(key));

      // Clearing every user also clears their attributed retro notes, matching
      // the server's `clearAllUsers` which deletes every contribution row.
      localStorage.removeItem(SPRINT_RETRO_STORAGE_KEY);
    } catch (error) {
      console.error('Error clearing users from localStorage:', error);
      throw error;
    }
  }

  async getAppSettings(): Promise<AppSettingsEntity> {
    if (typeof window === 'undefined') {
      return DEFAULT_APP_SETTINGS;
    }

    try {
      const stored = localStorage.getItem(APP_SETTINGS_STORAGE_KEY);
      return stored ? JSON.parse(stored) : DEFAULT_APP_SETTINGS;
    } catch (error) {
      console.error('Error reading app settings from localStorage:', error);
      return DEFAULT_APP_SETTINGS;
    }
  }

  async updateAppSettings(patch: Partial<AppSettingsEntity>): Promise<AppSettingsEntity> {
    if (typeof window === 'undefined') {
      return DEFAULT_APP_SETTINGS;
    }

    try {
      const current = await this.getAppSettings();
      const updated = { ...current, ...sanitizeAppSettingsTaxonomy(patch) };
      localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify(updated));
      return updated;
    } catch (error) {
      console.error('Error updating app settings in localStorage:', error);
      throw error;
    }
  }

  async getIndividualMetrics(params: IndividualMetricsParams): Promise<IndividualMetricsResult> {
    const [entities, users, settings] = await Promise.all([
      this.listTasks(),
      this.listUsers(),
      this.getAppSettings(),
    ]);

    const user = findMetricUser(users, params.userId);
    const { unassigned, refs } = resolveUserTaskRefs(params.userId, user);

    // Match the HTTP path: `db.getTasks` excludes soft-deleted tombstones
    // (`deletedAt` rows) by default, so drop them here too or recurrence
    // tombstones would inflate the browser-mode hours.
    const active = entities.filter((task) => !task.deletedAt);
    // Browser mode owns the whole local workspace, so the person-level metric
    // aggregates all of that user's local tasks (no active-scope filter).
    const tasks = unassigned
      ? active.filter((task) => !task.userId)
      : active.filter((task) => task.userId !== null && refs.has(task.userId));

    return computeIndividualMetrics({ ...params, tasks, settings, user });
  }

  async getQolSurveyResponse(userId: string): Promise<QolSurveyResponseEntity | null> {
    if (typeof window === 'undefined') {
      return null;
    }

    try {
      const stored = localStorage.getItem(`${QOL_SURVEY_STORAGE_KEY}_${userId}`);
      return stored ? JSON.parse(stored) : null;
    } catch (error) {
      console.error('Error reading QoL survey response from localStorage:', error);
      return null;
    }
  }

  async saveQolSurveyResponse(userId: string, data: QolSurveyResponseEntity): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      localStorage.setItem(`${QOL_SURVEY_STORAGE_KEY}_${userId}`, JSON.stringify(data));
    } catch (error) {
      console.error('Error saving QoL survey response to localStorage:', error);
      throw error;
    }
  }

  async getAllQolSurveyResponses(): Promise<Record<string, QolSurveyResponseEntity>> {
    if (typeof window === 'undefined') {
      return {};
    }

    try {
      const responses: Record<string, QolSurveyResponseEntity> = {};
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith(`${QOL_SURVEY_STORAGE_KEY}_`)) {
          const userId = key.replace(`${QOL_SURVEY_STORAGE_KEY}_`, '');
          const stored = localStorage.getItem(key);
          if (stored) {
            responses[userId] = JSON.parse(stored);
          }
        }
      }
      return responses;
    } catch (error) {
      console.error('Error getting all QoL survey responses from localStorage:', error);
      return {};
    }
  }

  async getQolSurveyAggregate(): Promise<QliAggregate | null> {
    return computeQliAggregate(await this.getAllQolSurveyResponses());
  }

  async getFilters(): Promise<FilterStateEntity | null> {
    if (typeof window === 'undefined') {
      return null;
    }

    try {
      const stored = sessionStorage.getItem(FILTERS_STORAGE_KEY);
      return stored ? JSON.parse(stored) : null;
    } catch (error) {
      console.error('Error reading filters from sessionStorage:', error);
      return null;
    }
  }

  async saveFilters(data: FilterStateEntity): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      sessionStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(data));
    } catch (error) {
      console.error('Error saving filters to sessionStorage:', error);
      throw error;
    }
  }

  async clearFilters(): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      sessionStorage.removeItem(FILTERS_STORAGE_KEY);
    } catch (error) {
      console.error('Error clearing filters from sessionStorage:', error);
      throw error;
    }
  }

  async getMetadata(): Promise<StorageMetadata> {
    return {
      mode: 'browser-json',
      backend: 'local',
      version: '1.0.0',
    };
  }

  /**
   * Whether `scopeCircleId` resolves to the workspace root. Pre-scope
   * workspace-global data may only be adopted by the resolved root scope; before
   * the root is known, only the literal `'root'` sentinel qualifies, so a child
   * scope can never steal the data.
   */
  private isResolvedRootScope(scopeCircleId: string): boolean {
    const rootScopeId = getActiveRootScopeId();
    return rootScopeId
      ? normalizeActiveScopeId(scopeCircleId) === normalizeActiveScopeId(rootScopeId)
      : scopeCircleId === 'root';
  }

  /**
   * Read a per-scope board/sprint state value, adopting the pre-upgrade bare key.
   *
   * Before scoping, boards and sprint state were stored under `baseKey`. They are
   * now stored under `${baseKey}_${scopeCircleId}`; without this fallback an
   * existing browser-only deployment would silently lose visibility of its data
   * on upgrade (browser localStorage is not migrated by the server).
   *
   * The legacy value is workspace-global, so only the resolved root scope may
   * adopt it. Adopting it from whichever scope happens to read first let a child
   * scope steal the root's data and, once copied, hid it from the real root.
   */
  private readScopedState<T extends object>(baseKey: string, scopeCircleId: string): T | null {
    const scopedKey = scopedStorageKey(baseKey, scopeCircleId);
    const scoped = localStorage.getItem(scopedKey);
    if (scoped) return { ...(JSON.parse(scoped) as object), scopeCircleId } as T;
    // A caller that still passes the literal `'root'` sentinel after the real
    // root resolved asks for the canonical real-root key above; also probe the
    // raw key so data written before normalization (or by an older build) is
    // not silently invisible.
    const rawKey = `${baseKey}_${scopeCircleId}`;
    if (rawKey !== scopedKey) {
      const rawScoped = localStorage.getItem(rawKey);
      if (rawScoped) return { ...(JSON.parse(rawScoped) as object), scopeCircleId } as T;
    }
    // The legacy value is workspace-global: only the resolved root scope may
    // adopt it.
    if (this.isResolvedRootScope(scopeCircleId)) {
      // A board/sprint write that happened before the workspace root was
      // resolved (e.g. during an import, or by the browser bootstrap) is stored
      // under the literal `'root'` sentinel key. The sentinel and the real root
      // are the same logical scope, so adopt it rather than losing the data.
      if (scopeCircleId !== 'root') {
        const sentinel = localStorage.getItem(`${baseKey}_root`);
        if (sentinel) {
          const adopted = { ...(JSON.parse(sentinel) as object), scopeCircleId } as T;
          try {
            localStorage.setItem(scopedKey, JSON.stringify(adopted));
          } catch {
            // Persisting the copy is best-effort (e.g. quota); still return the data.
          }
          return adopted;
        }
      }
      const legacy = localStorage.getItem(baseKey);
      if (legacy) {
        const adopted = { ...(JSON.parse(legacy) as object), scopeCircleId } as T;
        try {
          localStorage.setItem(scopedKey, JSON.stringify(adopted));
        } catch {
          // Persisting the copy is best-effort (e.g. quota); still return the data.
        }
        return adopted;
      }
    }
    return null;
  }


  async getFertilizationBoardState(scopeCircleId = 'root'): Promise<FertilizationBoardEntity | null> {
    if (typeof window === 'undefined') {
      return null;
    }

    try {
      return this.readScopedState<FertilizationBoardEntity>(FERTILIZATION_BOARD_STORAGE_KEY, scopeCircleId);
    } catch (error) {
      console.error('Error reading fertilization board state from localStorage:', error);
      return null;
    }
  }

  async updateFertilizationBoardState(state: FertilizationBoardEntity, scopeCircleId = 'root'): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      // Normalize the legacy `'root'`/null sentinel to the resolved root id so
      // the write lands on the same key `readScopedState` later reads. Writing
      // a restored/legacy board under the bare `'root'` key made it invisible
      // once the workspace root resolved to a real circle id.
      const scope = normalizeActiveScopeId(scopeCircleId);
      localStorage.setItem(scopedStorageKey(FERTILIZATION_BOARD_STORAGE_KEY, scopeCircleId), JSON.stringify({ ...state, scopeCircleId: scope }));
    } catch (error) {
      console.error('Error updating fertilization board state in localStorage:', error);
      throw error;
    }
  }

  async getDreamBoardState(scopeCircleId = 'root'): Promise<DreamBoardEntity | null> {
    if (typeof window === 'undefined') {
      return null;
    }

    try {
      return this.readScopedState<DreamBoardEntity>(DREAM_BOARD_STORAGE_KEY, scopeCircleId);
    } catch (error) {
      console.error('Error reading dream board state from localStorage:', error);
      return null;
    }
  }

  async updateDreamBoardState(state: DreamBoardEntity, scopeCircleId = 'root'): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      const scope = normalizeActiveScopeId(scopeCircleId);
      localStorage.setItem(scopedStorageKey(DREAM_BOARD_STORAGE_KEY, scopeCircleId), JSON.stringify({ ...state, scopeCircleId: scope }));
    } catch (error) {
      console.error('Error updating dream board state in localStorage:', error);
      throw error;
    }
  }

  // Board snapshots
  private scopedBoardSnapshots(boardType: BoardSnapshotType, scopeCircleId: string): BoardSnapshot[] {
    // Normalize both sides so a legacy snapshot stored without a scope id (or
    // under the `'root'` sentinel) stays visible when the workspace root is a
    // real circle id, matching `readScopedState`'s adoption of legacy state.
    const requestedScope = normalizeActiveScopeId(scopeCircleId);
    return sortSnapshotsNewestFirst(
      readSnapshotsFromStorage().filter(
        snapshot =>
          snapshot.boardType === boardType &&
          normalizeActiveScopeId(snapshot.scopeCircleId) === requestedScope,
      ),
    );
  }

  async listBoardSnapshots(boardType: BoardSnapshotType, scopeCircleId = 'root'): Promise<BoardSnapshotSummary[]> {
    return this.scopedBoardSnapshots(boardType, scopeCircleId).map(toSnapshotSummary);
  }

  async getBoardSnapshot(id: string): Promise<BoardSnapshot | null> {
    return readSnapshotsFromStorage().find(snapshot => snapshot.id === id) ?? null;
  }

  async getBoardSnapshots(boardType: BoardSnapshotType, scopeCircleId = 'root'): Promise<BoardSnapshot[]> {
    return this.scopedBoardSnapshots(boardType, scopeCircleId);
  }

  async createBoardSnapshot(input: CreateBoardSnapshotInput): Promise<BoardSnapshotSummary> {
    const title = normalizeSnapshotTitle(input.title);
    const existing = readSnapshotsFromStorage();
    // Keep createdAt strictly increasing so rapid consecutive saves still sort
    // newest-first and the new snapshot is never pruned as a same-millisecond
    // tie-break loser.
    const latestCreatedAt = existing.reduce(
      (latest, snapshot) =>
        snapshot.boardType === input.boardType
          ? Math.max(latest, Date.parse(snapshot.createdAt) || 0)
          : latest,
      0,
    );
    const createdAt = nextSnapshotCreatedAt(latestCreatedAt);
    const snapshot = withSnapshotMetrics({
      id: newSnapshotId(),
      boardType: input.boardType,
      scopeCircleId: input.scopeCircleId ?? 'root',
      title,
      createdAt,
      createdBy: input.createdBy,
      createdByLabel: input.createdByLabel,
      trigger: input.trigger,
      schemaVersion: input.schemaVersion,
      content: input.content,
    } as BoardSnapshot);
    if (snapshot.sizeBytes > MAX_SNAPSHOT_TOTAL_BYTES) {
      throw new Error('Board snapshot is too large to store in the browser.');
    }

    const next = pruneSnapshots([...existing, snapshot]);
    writeSnapshotsToStorage(next);
    return toSnapshotSummary(snapshot);
  }

  async renameBoardSnapshot(id: string, title: string): Promise<void> {
    const normalized = normalizeSnapshotTitle(title);
    const snapshots = readSnapshotsFromStorage();
    const index = snapshots.findIndex(snapshot => snapshot.id === id);
    if (index === -1) {
      throw new BoardSnapshotNotFoundError();
    }
    snapshots[index] = { ...snapshots[index], title: normalized };
    writeSnapshotsToStorage(snapshots);
  }

  async deleteBoardSnapshot(id: string): Promise<void> {
    const snapshots = readSnapshotsFromStorage();
    const next = snapshots.filter(snapshot => snapshot.id !== id);
    if (next.length === snapshots.length) {
      throw new BoardSnapshotNotFoundError();
    }
    writeSnapshotsToStorage(next);
  }

  private applySnapshotImportOperations(operations: SnapshotImportOperation[]): void {
    const incomingByBoard = new Map<BoardSnapshotType, BoardSnapshot[]>();
    const replaceByBoard = new Map<BoardSnapshotType, Set<string>>();
    for (const operation of operations) {
      const incoming: BoardSnapshot[] = [];
      for (const snapshot of operation.snapshots) {
        if (snapshot.boardType !== operation.boardType) continue;
        const measured = withSnapshotMetrics({
          ...snapshot,
          title: normalizeSnapshotTitle(snapshot.title),
        } as BoardSnapshot);
        // Reject an oversized snapshot up front. Pruning would otherwise drop it
        // (and possibly every other imported snapshot) while the import still
        // resolved successfully, silently deleting restored history.
        if (measured.sizeBytes > MAX_SNAPSHOT_TOTAL_BYTES) {
          throw new Error('Board snapshot is too large to store in the browser.');
        }
        incoming.push(measured);
      }
      // Replace history only for the named replacement scopes when provided,
      // matching the server adapter. An empty list appends without deleting.
      // Without `replaceScopes`, keep the legacy per-payload scope behavior.
      const replacedScopes = replaceByBoard.get(operation.boardType) ?? new Set<string>();
      for (const scopeCircleId of resolveSnapshotImportScopes(incoming, operation.replaceScopes).replaceScopes) {
        replacedScopes.add(normalizeActiveScopeId(scopeCircleId));
      }
      replaceByBoard.set(operation.boardType, replacedScopes);
      const boardIncoming = incomingByBoard.get(operation.boardType) ?? [];
      boardIncoming.push(...incoming);
      incomingByBoard.set(operation.boardType, boardIncoming);
    }
    const remaining = readSnapshotsFromStorage().filter(snapshot => {
      const replacedScopes = replaceByBoard.get(snapshot.boardType);
      return !(replacedScopes && replacedScopes.has(normalizeActiveScopeId(snapshot.scopeCircleId)));
    });
    const incomingAll = [...incomingByBoard.values()].flat();
    // Enforce the per-board count cap (newest win, like the server) but never
    // let the global byte budget silently prune imported or other-board
    // snapshots: import must not resolve while dropping restored history, so
    // fail loudly when the combined size cannot be stored.
    const capped = capSnapshotsPerBoard([...remaining, ...incomingAll]);
    const totalBytes = capped.reduce((sum, snapshot) => sum + snapshot.sizeBytes, 0);
    if (totalBytes > MAX_SNAPSHOT_TOTAL_BYTES) {
      throw new Error(
        'Board snapshot import exceeds the browser storage budget; reduce the backup size and retry.',
      );
    }
    writeSnapshotsToStorage(capped);
  }

  async importBoardSnapshots(
    boardType: BoardSnapshotType,
    snapshots: BoardSnapshot[],
    options?: { replaceScopes?: string[] },
  ): Promise<void> {
    this.applySnapshotImportOperations([{
      boardType,
      snapshots,
      replaceScopes: options?.replaceScopes,
    }]);
  }

  async createBoardSnapshotImportSession(): Promise<string> {
    const sessionId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `snapshot-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.snapshotImportSessions.set(sessionId, []);
    return sessionId;
  }

  async stageBoardSnapshotImportBatch(
    sessionId: string,
    boardType: BoardSnapshotType,
    snapshots: BoardSnapshot[],
    options?: { replaceScopes?: string[] },
  ): Promise<void> {
    const session = this.snapshotImportSessions.get(sessionId);
    if (!session) throw new Error('Board snapshot import session not found or expired.');
    session.push({ boardType, snapshots, replaceScopes: options?.replaceScopes });
  }

  async commitBoardSnapshotImportSession(sessionId: string): Promise<void> {
    const session = this.snapshotImportSessions.get(sessionId);
    if (!session) throw new Error('Board snapshot import session not found or expired.');
    try {
      this.applySnapshotImportOperations(session);
    } finally {
      this.snapshotImportSessions.delete(sessionId);
    }
  }

  async abortBoardSnapshotImportSession(sessionId: string): Promise<void> {
    this.snapshotImportSessions.delete(sessionId);
  }

  async getSalaryBoardState(scopeCircleId = 'root'): Promise<SalaryBoardEntity | null> {
    if (typeof window === 'undefined') {
      return null;
    }

    try {
      return this.readScopedState<SalaryBoardEntity>(SALARY_BOARD_STORAGE_KEY, scopeCircleId);
    } catch (error) {
      console.error('Error reading salary board state from localStorage:', error);
      return null;
    }
  }

  async updateSalaryBoardState(state: SalaryBoardEntity, scopeCircleId = 'root'): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      const scope = normalizeActiveScopeId(scopeCircleId);
      localStorage.setItem(scopedStorageKey(SALARY_BOARD_STORAGE_KEY, scopeCircleId), JSON.stringify({ ...state, scopeCircleId: scope }));
    } catch (error) {
      console.error('Error updating salary board state in localStorage:', error);
      throw error;
    }
  }

  // Sprint ceremony
  async getSprintState(scopeCircleId = 'root'): Promise<SprintStateEntity | null> {
    if (typeof window === 'undefined') {
      return null;
    }

    try {
      return this.readScopedState<SprintStateEntity>(SPRINT_STATE_STORAGE_KEY, scopeCircleId);
    } catch (error) {
      console.error('Error reading sprint state from localStorage:', error);
      return null;
    }
  }

  async updateSprintState(
    state: SprintStateEntity,
    _options?: { baseUpdatedAt?: string; force?: boolean },
  ): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      // Normalize a missing/legacy `'root'` scope to the resolved root id. A
      // restored sprint state without a `scopeCircleId` was written under the
      // bare `'root'` key while `getSprintState(realRoot)` reads the real-root
      // key, so the restored sprint silently disappeared from the workspace.
      const scopeCircleId = normalizeActiveScopeId(state.scopeCircleId ?? 'root');
      localStorage.setItem(scopedStorageKey(SPRINT_STATE_STORAGE_KEY, state.scopeCircleId ?? 'root'), JSON.stringify({ ...state, scopeCircleId }));
    } catch (error) {
      console.error('Error updating sprint state in localStorage:', error);
      throw error;
    }
  }

  async bulkUpdateSprintTargets(items: { id: string; sprintTarget: boolean }[]): Promise<void> {
    if (typeof window === 'undefined' || items.length === 0) {
      return;
    }

    try {
      const tasks = await this.listTasks();
      const updates = new Map(items.map((item) => [item.id, item.sprintTarget]));
      for (const task of tasks) {
        const next = updates.get(task.id);
        if (next !== undefined) task.sprintTarget = next;
      }
      localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(tasks));
    } catch (error) {
      console.error('Error bulk updating sprint targets in localStorage:', error);
      throw error;
    }
  }

  async closeSprint(
    sprintId: string,
    outcomes: Record<string, SprintOutcome>,
    timeZone = 'Europe/Zurich',
    scopeCircleId = 'root',
  ): Promise<SprintStateEntity> {
    const state = (await this.getSprintState(scopeCircleId)) ?? createEmptySprintState(scopeCircleId);
    const sprint = state.sprints.find((candidate) => candidate.id === sprintId);
    if (!sprint) throw new Error('Sprint not found');
    if (sprint.status !== 'active') throw new Error('Only an active sprint can be closed');

    const entities = (await this.listTasks()).filter((task) => taskMatchesSprintScope(task.scopeCircleId, scopeCircleId));
    const tasks = buildSprintTasks(entities);
    const closed = applyClose(
      sprint,
      tasks,
      outcomes,
      previousClosedTargetPoints(state, sprint),
      'manual',
      new Date().toISOString(),
      timeZone,
    );
    // Analytics capture must never abort the close itself; on failure the
    // sprint still closes, just without a driving-metrics record.
    let closedWithMetrics: SprintEntity = closed;
    try {
      const { appSettings, users, qli } = await resolveClientCloseAnalytics(this);
      const who5 = await this.getSprintWellbeing(sprint.id, '', scopeCircleId);
      closedWithMetrics = {
        ...closed,
        drivingMetrics: captureSprintDrivingMetrics({
          tasks: toMetricTasks(entities),
          users,
          settings: appSettings,
          effectiveness: qli?.score ?? null,
          ...who5CaptureFields(who5.aggregate),
          capturedAt: closed.updatedAt,
        }),
      };
    } catch (error) {
      console.error('Error capturing sprint driving metrics:', error);
    }
    const next: SprintStateEntity = {
      ...state,
      sprints: state.sprints.map((candidate) =>
        candidate.id === sprint.id ? closedWithMetrics : candidate,
      ),
      activeSprintId: state.activeSprintId === sprint.id ? null : state.activeSprintId,
      updatedAt: new Date().toISOString(),
    };
    const taskById = new Map(tasks.map((task) => [task.id, task]));
    await this.bulkUpdateSprintTargets(
      scopeSprintTargetUpdates(closedWithMetrics.scope)
        .filter(
          (update) => Boolean(taskById.get(update.id)?.sprintTarget) !== update.sprintTarget,
        ),
    );
    await this.updateSprintState(next);
    return next;
  }

  async startSprint(
    sprintId: string,
    taskIds?: string[],
    timeZone = 'Europe/Zurich',
    scopeCircleId = 'root',
  ): Promise<SprintStateEntity> {
    const state = (await this.getSprintState(scopeCircleId)) ?? createEmptySprintState(scopeCircleId);
    const sprint = state.sprints.find((candidate) => candidate.id === sprintId);
    if (!sprint) throw new Error('Sprint not found');
    if (sprint.status !== 'draft') throw new Error('Only a draft sprint can be started');
    if (state.activeSprintId && state.activeSprintId !== sprint.id) {
      throw new Error('Another sprint is already active');
    }

    const entities = (await this.listTasks()).filter((task) => taskMatchesSprintScope(task.scopeCircleId, scopeCircleId));
    const tasks = buildSprintTasks(entities);
    const taskById = new Map(tasks.map((task) => [task.id, task]));
    const scope = buildScopeSnapshot(
      (taskIds ?? sprint.scope.map((item) => item.taskId)).filter(
        (taskId) => !isTerminalTask(taskById.get(taskId)),
      ),
      tasks,
    );
    const started = startSprintEntity(
      sprint,
      scope,
      tasks,
      previousClosedTargetPoints(state, sprint),
      new Date().toISOString(),
      timeZone,
    );
    const next: SprintStateEntity = {
      ...state,
      sprints: state.sprints.map((candidate) =>
        candidate.id === sprint.id ? started : candidate,
      ),
      activeSprintId: started.id,
      draftSprintId: null,
      updatedAt: new Date().toISOString(),
    };

    const scopeIds = new Set(scope.map((item) => item.taskId));
    const updates = entities
      .filter((entity) => Boolean(entity.sprintTarget) !== scopeIds.has(entity.id))
      .map((entity) => ({ id: entity.id, sprintTarget: scopeIds.has(entity.id) }));
    await this.bulkUpdateSprintTargets(updates);
    await this.updateSprintState(next);
    return next;
  }

  async reopenSprint(
    sprintId: string,
    timeZone = 'Europe/Zurich',
    scopeCircleId = 'root',
  ): Promise<SprintStateEntity> {
    const state = (await this.getSprintState(scopeCircleId)) ?? createEmptySprintState(scopeCircleId);
    const sprint = state.sprints.find((candidate) => candidate.id === sprintId);
    if (!sprint) throw new Error('Sprint not found');
    // Idempotent: an already-active sprint is already reopened.
    if (sprint.status === 'active') return state;
    const blocked = reopenBlockedReason(state, sprint);
    if (blocked) throw new Error(blocked);

    const entities = (await this.listTasks()).filter((task) => taskMatchesSprintScope(task.scopeCircleId, scopeCircleId));
    const tasks = buildSprintTasks(entities);
    const reopened = applyReopen(
      sprint,
      tasks,
      previousClosedTargetPoints(state, sprint),
      new Date().toISOString(),
      timeZone,
    );
    const next: SprintStateEntity = {
      ...state,
      sprints: state.sprints.map((candidate) =>
        candidate.id === sprint.id ? reopened : candidate,
      ),
      activeSprintId: reopened.id,
      updatedAt: new Date().toISOString(),
    };

    const scopeTaskIds = new Set(reopened.scope.map((item) => item.taskId));
    const updates = entities
      .filter((entity) => scopeTaskIds.has(entity.id) && !entity.sprintTarget)
      .map((entity) => ({ id: entity.id, sprintTarget: true }));
    if (updates.length > 0) await this.bulkUpdateSprintTargets(updates);
    await this.updateSprintState(next);
    return next;
  }

  /**
   * Resolve the canonical scope and sprint for a ceremony read/write. Normalizing
   * the legacy `'root'`/null sentinel here keeps sprint state, store keys and
   * server queries on the same scope for well-being and retro alike.
   */
  private async resolveSprintScope(
    sprintId: string,
    scopeCircleId?: string,
  ): Promise<{ scope: string; sprint: SprintEntity }> {
    const scope = normalizeActiveScopeId(scopeCircleId ?? getActiveScopeId());
    const state = await this.getSprintState(scope);
    const sprint = state?.sprints.find((candidate) => candidate.id === sprintId);
    if (!sprint) throw new Error('Sprint not found');
    return { scope, sprint };
  }

  private readWellbeingStore(): Record<string, Record<string, { answers: number[]; submittedAt: string }>> {
    if (typeof window === 'undefined') return {};
    try {
      const raw = localStorage.getItem(SPRINT_WELLBEING_STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  /**
   * Adopt a pre-scope workspace-global bucket under the resolved root scope's
   * key. Legacy data may live under a bare key or the literal `'root'` sentinel
   * (before the root id resolved); only the resolved root scope may adopt it,
   * and the adoption is persisted best-effort so normalizing the sentinel cannot
   * hide existing data or let a child scope steal it.
   */
  private adoptLegacyBucket<T>(
    store: Record<string, T>,
    scopedKey: string,
    storageKey: string,
    scopeCircleId: string,
    legacyKeys: string[],
  ): T | undefined {
    const existing = store[scopedKey];
    if (existing) return existing;
    if (!this.isResolvedRootScope(scopeCircleId)) return undefined;
    const legacyKey = legacyKeys.find((key) => key !== scopedKey && store[key]);
    if (!legacyKey) return undefined;
    store[scopedKey] = store[legacyKey];
    delete store[legacyKey];
    try {
      localStorage.setItem(storageKey, JSON.stringify(store));
    } catch {
      // Persisting the adoption is best-effort; the returned bucket is still correct.
    }
    return store[scopedKey];
  }

  /**
   * Get the well-being bucket for one (scope, sprint), adopting a pre-scope
   * bare `sprintId` bucket under the resolved root scope so legacy browser data
   * stays visible instead of being silently dropped or stolen by a child scope.
   */
  private resolveWellbeingBucket(
    store: Record<string, Record<string, { answers: number[]; submittedAt: string }>>,
    scopeCircleId: string,
    sprintId: string,
  ): Record<string, { answers: number[]; submittedAt: string }> {
    // A pre-scope bare `sprintId` bucket belongs to the workspace root, and a
    // bucket written under the literal `'root'` key before the root id resolved
    // is the same logical scope; adopt either so it stays visible.
    return (
      this.adoptLegacyBucket(
        store,
        wellbeingStoreKey(scopeCircleId, sprintId),
        SPRINT_WELLBEING_STORAGE_KEY,
        scopeCircleId,
        [wellbeingStoreKey('root', sprintId), sprintId],
      ) ?? {}
    );
  }

  async getSprintWellbeing(
    sprintId: string,
    userId: string,
    scopeCircleId?: string,
  ): Promise<SprintWellbeingStatus> {
    const { scope, sprint } = await this.resolveSprintScope(sprintId, scopeCircleId);
    const store = this.readWellbeingStore();
    const bucket = this.resolveWellbeingBucket(store, scope, sprintId);
    const own = userId ? bucket[userId] : undefined;
    return buildWellbeingStatus({
      status: sprint.status,
      hasResponse: Boolean(own),
      ownAnswers: own?.answers,
      allAnswers: Object.values(bucket).map((entry) => entry.answers),
    });
  }

  async submitSprintWellbeing(
    sprintId: string,
    userId: string,
    answers: number[],
    scopeCircleId?: string,
  ): Promise<SprintWellbeingStatus> {
    const { scope, sprint } = await this.resolveSprintScope(sprintId, scopeCircleId);
    const store = this.readWellbeingStore();
    const bucket = this.resolveWellbeingBucket(store, scope, sprintId);
    const hadExisting = Boolean(bucket[userId]);
    if (!canEditWellbeingResponse(sprint.status, hadExisting)) {
      throw new Error('Sprint is closed; well-being responses can no longer be edited');
    }
    bucket[userId] = { answers: [...answers], submittedAt: new Date().toISOString() };
    store[wellbeingStoreKey(scope, sprintId)] = bucket;
    localStorage.setItem(SPRINT_WELLBEING_STORAGE_KEY, JSON.stringify(store));
    return buildWellbeingStatus({
      status: sprint.status,
      hasResponse: true,
      ownAnswers: answers,
      allAnswers: Object.values(bucket).map((entry) => entry.answers),
    });
  }

  private readRetroContributionStore(): Record<
    string,
    Record<string, { fields: SprintRetroContributionFields; updatedAt: string }>
  > {
    if (typeof window === 'undefined') return {};
    try {
      const raw = localStorage.getItem(SPRINT_RETRO_STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  /**
   * Drop one user's attributed retro entries from every (scope, sprint) bucket.
   * Mirrors the server's per-user DELETE: a removed or migrated account must not
   * keep appearing as an unknown-author note in closed-sprint reports.
   */
  private removeRetroContributionsForUser(userId: string): void {
    if (typeof window === 'undefined') return;
    const store = this.readRetroContributionStore();
    let changed = false;
    for (const [storeKey, byUser] of Object.entries(store)) {
      if (!Object.prototype.hasOwnProperty.call(byUser, userId)) continue;
      delete byUser[userId];
      changed = true;
      if (Object.keys(byUser).length === 0) delete store[storeKey];
    }
    if (changed) {
      localStorage.setItem(SPRINT_RETRO_STORAGE_KEY, JSON.stringify(store));
    }
  }

  /**
   * Resolve the retro bucket for one (scope, sprint), adopting a pre-scope
   * `root` bucket under the resolved root so normalizing the sentinel cannot
   * hide contributions written before the root id resolved.
   */
  private resolveRetroBucket(
    store: Record<string, Record<string, { fields: SprintRetroContributionFields; updatedAt: string }>>,
    scopeCircleId: string,
    sprintId: string,
  ): Record<string, { fields: SprintRetroContributionFields; updatedAt: string }> {
    return (
      this.adoptLegacyBucket(
        store,
        retroStoreKey(scopeCircleId, sprintId),
        SPRINT_RETRO_STORAGE_KEY,
        scopeCircleId,
        [retroStoreKey('root', sprintId)],
      ) ?? {}
    );
  }

  async getSprintRetro(
    sprintId: string,
    userId: string,
    scopeCircleId?: string,
  ): Promise<SprintRetroStatus> {
    const { scope, sprint } = await this.resolveSprintScope(sprintId, scopeCircleId);
    // Mirror the server's (scope, sprint, user) key: sprint ids are only unique
    // per scope, so the store is namespaced by both to avoid colliding across
    // circles that share an id (e.g. restored/imported state).
    const retroStore = this.readRetroContributionStore();
    const store = this.resolveRetroBucket(retroStore, scope, sprintId);
    const contributionsByUser = Object.entries(store);
    const records = contributionsByUser.map(([recordUserId, record]) => ({
      userId: recordUserId,
      fields: record.fields,
      updatedAt: record.updatedAt,
    }));
    // Resolve the caller directly; the full localStorage user scan is only
    // needed to attribute *other* contributors, which stay hidden until close.
    const authors = new Map<string, SprintRetroAuthor | null>();
    if (userId && store[userId]) {
      authors.set(userId, await this.getUserSettings(userId));
    }
    if (isRetroRevealed(sprint.status) && contributionsByUser.some(([recordUserId]) => recordUserId !== userId)) {
      for (const user of await this.listUsers()) authors.set(user.userId, user);
    }
    // The reveal rule lives in the shared builder so this adapter cannot drift
    // from the HTTP route and leak pre-close notes.
    return buildSprintRetroStatus({
      sprintId,
      status: sprint.status,
      viewerId: userId,
      records,
      authors,
    });
  }

  async submitSprintRetro(
    sprintId: string,
    userId: string,
    fields: SprintRetroContributionFields,
    scopeCircleId?: string,
  ): Promise<SprintRetroStatus> {
    const { scope } = await this.resolveSprintScope(sprintId, scopeCircleId);
    if (!userId) throw new Error('userId is required');
    if (typeof window === 'undefined') return this.getSprintRetro(sprintId, userId, scope);
    const store = this.readRetroContributionStore();
    const storeKey = retroStoreKey(scope, sprintId);
    const bySprint = this.resolveRetroBucket(store, scope, sprintId);
    bySprint[userId] = {
      fields: normalizeRetroContribution(fields as Record<string, unknown>),
      updatedAt: new Date().toISOString(),
    };
    store[storeKey] = bySprint;
    localStorage.setItem(SPRINT_RETRO_STORAGE_KEY, JSON.stringify(store));
    return this.getSprintRetro(sprintId, userId, scope);
  }

  async getAllSprintRetroContributions(
    scopeCircleId?: string,
  ): Promise<SprintRetroContributionExport[]> {
    const scope = scopeCircleId ?? getActiveScopeId();
    const store = this.readRetroContributionStore();
    const prefix = `${scope}::`;
    const records: SprintRetroContributionExport[] = [];
    for (const [storeKey, byUser] of Object.entries(store)) {
      if (!storeKey.startsWith(prefix)) continue;
      const sprintId = storeKey.slice(prefix.length);
      for (const [userId, entry] of Object.entries(byUser)) {
        records.push({
          sprintId,
          userId,
          fields: normalizeRetroContribution(entry.fields),
          updatedAt: entry.updatedAt,
        });
      }
    }
    return records;
  }

  async importSprintRetroContributions(
    records: SprintRetroContributionExport[],
    scopeCircleId?: string,
  ): Promise<void> {
    if (typeof window === 'undefined') return;
    const scope = scopeCircleId ?? getActiveScopeId();
    const store = this.readRetroContributionStore();
    const prefix = `${scope}::`;
    // Restore replaces the scope's stored contributions so rows absent from the
    // backup do not linger (e.g. a note deleted in the source workspace).
    for (const key of Object.keys(store)) {
      if (key.startsWith(prefix)) delete store[key];
    }
    for (const record of records) {
      const storeKey = retroStoreKey(scope, record.sprintId);
      const bySprint = store[storeKey] ?? (store[storeKey] = {});
      bySprint[record.userId] = {
        fields: normalizeRetroContribution(record.fields),
        updatedAt: record.updatedAt,
      };
    }
    localStorage.setItem(SPRINT_RETRO_STORAGE_KEY, JSON.stringify(store));
  }

  // Reminders
  async listReminders(userId?: string): Promise<ReminderEntity[]> {
    if (typeof window === 'undefined') {
      return [];
    }

    try {
      const stored = localStorage.getItem(REMINDERS_STORAGE_KEY);
      const allReminders = stored ? JSON.parse(stored) : [];

      // Filter by userId if provided
      if (userId) {
        return allReminders.filter((reminder: ReminderEntity) => reminder.userId === userId);
      }

      return allReminders;
    } catch (error) {
      console.error('Error reading reminders from localStorage:', error);
      return [];
    }
  }

  async getReminderById(id: string): Promise<ReminderEntity | null> {
    if (typeof window === 'undefined') {
      return null;
    }

    try {
      const reminders = await this.listReminders();
      return reminders.find(reminder => reminder.id === id) || null;
    } catch (error) {
      console.error('Error getting reminder from localStorage:', error);
      return null;
    }
  }

  async createReminder(input: Partial<ReminderEntity>): Promise<ReminderEntity> {
    if (typeof window === 'undefined') {
      throw new Error('Cannot create reminder in non-browser environment');
    }

    try {
      const reminders = await this.listReminders();
      const now = new Date().toISOString();
      const newReminder: ReminderEntity = {
        id: input.id || crypto.randomUUID(),
        userId: input.userId!,
        taskId: input.taskId,
        title: input.title!,
        description: input.description,
        titleKey: input.titleKey,
        titleParams: input.titleParams,
        descriptionKey: input.descriptionKey,
        descriptionParams: input.descriptionParams,
        read: input.read ?? false,
        persistent: input.persistent ?? false,
        triggerDate: input.triggerDate,
        offsetMinutes: input.offsetMinutes,
        snoozeDurationMinutes: input.snoozeDurationMinutes,
        originalTriggerDate: input.originalTriggerDate,
        state: input.state || 'scheduled',
        createdAt: input.createdAt || now,
        updatedAt: input.updatedAt || now,
      };

      reminders.push(newReminder);
      localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(reminders));
      return newReminder;
    } catch (error) {
      console.error('Error creating reminder in localStorage:', error);
      throw error;
    }
  }

  async updateReminder(id: string, patch: Partial<ReminderEntity>): Promise<ReminderEntity> {
    if (typeof window === 'undefined') {
      throw new Error('Cannot update reminder in non-browser environment');
    }

    try {
      const reminders = await this.listReminders();
      const index = reminders.findIndex(reminder => reminder.id === id);

      if (index === -1) {
        throw new Error(`Reminder with id ${id} not found`);
      }

      reminders[index] = { ...reminders[index], ...patch, updatedAt: new Date().toISOString() };
      localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(reminders));
      return reminders[index];
    } catch (error) {
      console.error('Error updating reminder in localStorage:', error);
      throw error;
    }
  }

  async deleteReminder(id: string): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      const reminders = await this.listReminders();
      const filteredReminders = reminders.filter(reminder => reminder.id !== id);
      localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(filteredReminders));
    } catch (error) {
      console.error('Error deleting reminder from localStorage:', error);
      throw error;
    }
  }

  async deleteRemindersByTaskId(taskId: string): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      const reminders = await this.listReminders();
      const filteredReminders = reminders.filter(reminder => reminder.taskId !== taskId);
      localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(filteredReminders));
    } catch (error) {
      console.error('Error deleting reminders by taskId from localStorage:', error);
      throw error;
    }
  }

  async clearAllReminders(): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      localStorage.removeItem(REMINDERS_STORAGE_KEY);
    } catch (error) {
      console.error('Error clearing reminders from localStorage:', error);
      throw error;
    }
  }

  async clearAllData(): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      // Clear all known keys
      localStorage.removeItem(TASKS_STORAGE_KEY);
      localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
      localStorage.removeItem(FERTILIZATION_BOARD_STORAGE_KEY);
      localStorage.removeItem(DREAM_BOARD_STORAGE_KEY);
      localStorage.removeItem(BOARD_SNAPSHOTS_STORAGE_KEY);
      localStorage.removeItem(SALARY_BOARD_STORAGE_KEY);
      localStorage.removeItem(SPRINT_STATE_STORAGE_KEY);
      localStorage.removeItem(SPRINT_WELLBEING_STORAGE_KEY);
      localStorage.removeItem(SPRINT_RETRO_STORAGE_KEY);
      localStorage.removeItem(REMINDERS_STORAGE_KEY);
      localStorage.removeItem(CIRCLES_STORAGE_KEY);
      localStorage.removeItem(FRAMEWORKS_STORAGE_KEY);
      localStorage.removeItem(POMODORO_SESSIONS_STORAGE_KEY);
      localStorage.removeItem(NOTIFIED_KEYS_STORAGE_KEY);
      localStorage.removeItem(VOTES_STORAGE_KEY);
      localStorage.removeItem(VOTE_RESPONSES_STORAGE_KEY);
      localStorage.removeItem(VOTE_RANKING_SUBMISSIONS_STORAGE_KEY);
      localStorage.removeItem(VOTE_LOOPS_STORAGE_KEY);
      localStorage.removeItem(VOTE_MODERATORS_STORAGE_KEY);
      localStorage.removeItem(ACCESS_ROLES_STORAGE_KEY);
      localStorage.removeItem(ACCESS_GRANTS_STORAGE_KEY);
      sessionStorage.removeItem(FILTERS_STORAGE_KEY);

      // Clear dynamic keys (users, QoL surveys) and the per-scope board/sprint
      // keys. Scoped state is stored as `${KEY}_${scopeCircleId}`, so removing
      // only the base key above would leave every scope's data behind.
      const scopedPrefixes = [
        `${FERTILIZATION_BOARD_STORAGE_KEY}_`,
        `${DREAM_BOARD_STORAGE_KEY}_`,
        `${SALARY_BOARD_STORAGE_KEY}_`,
        `${SPRINT_STATE_STORAGE_KEY}_`,
      ];
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (
          key &&
          (key.startsWith(`${USER_SETTINGS_STORAGE_KEY}_`) ||
            key.startsWith(`${QOL_SURVEY_STORAGE_KEY}_`) ||
            scopedPrefixes.some((prefix) => key.startsWith(prefix)))
        ) {
          keysToRemove.push(key);
        }
      }
      keysToRemove.forEach(key => localStorage.removeItem(key));

      console.log('All application data cleared from localStorage');
    } catch (error) {
      console.error('Error clearing all data from localStorage:', error);
      throw error;
    }
  }

  // Access control
  async listAccessRoles(): Promise<AccessRoleEntity[]> {
    if (typeof window === 'undefined') {
      return createDefaultAccessRoles();
    }

    try {
      const stored = localStorage.getItem(ACCESS_ROLES_STORAGE_KEY);
      if (!stored) {
        const seeded = createDefaultAccessRoles();
        localStorage.setItem(ACCESS_ROLES_STORAGE_KEY, JSON.stringify(seeded));
        return seeded;
      }
      const parsed = JSON.parse(stored) as AccessRoleEntity[];
      const merged = mergeDefaultAccessRoles(parsed);
      if (merged.some((role) => !parsed.some((existing) => existing.id === role.id && existing.updatedAt === role.updatedAt))) {
        localStorage.setItem(ACCESS_ROLES_STORAGE_KEY, JSON.stringify(merged));
      }
      return merged;
    } catch (error) {
      console.error('Error reading access roles from localStorage:', error);
      return createDefaultAccessRoles();
    }
  }

  async upsertAccessRole(role: AccessRoleEntity): Promise<AccessRoleEntity> {
    if (typeof window === 'undefined') {
      return role;
    }
    const roles = await this.listAccessRoles();
    const index = roles.findIndex((entry) => entry.id === role.id);
    const now = new Date().toISOString();
    const next: AccessRoleEntity = {
      ...role,
      createdAt: role.createdAt || now,
      updatedAt: now,
    };
    if (index === -1) roles.push(next);
    else roles[index] = next;
    localStorage.setItem(ACCESS_ROLES_STORAGE_KEY, JSON.stringify(roles));
    return next;
  }

  async deleteAccessRole(roleId: string): Promise<void> {
    if (typeof window === 'undefined') return;
    const roles = await this.listAccessRoles();
    localStorage.setItem(ACCESS_ROLES_STORAGE_KEY, JSON.stringify(roles.filter((role) => role.id !== roleId)));
    const grants = await this.listAccessGrants();
    localStorage.setItem(ACCESS_GRANTS_STORAGE_KEY, JSON.stringify(grants.filter((grant) => grant.roleId !== roleId)));
  }

  async listAccessGrants(userId?: string): Promise<AccessGrantEntity[]> {
    if (typeof window === 'undefined') return [];
    try {
      const stored = localStorage.getItem(ACCESS_GRANTS_STORAGE_KEY);
      const grants: AccessGrantEntity[] = stored ? JSON.parse(stored) : [];
      return userId ? grants.filter((grant) => grant.userId === userId) : grants;
    } catch (error) {
      console.error('Error reading access grants from localStorage:', error);
      return [];
    }
  }

  async upsertAccessGrant(grant: AccessGrantEntity): Promise<AccessGrantEntity> {
    if (typeof window === 'undefined') return grant;
    const grants = await this.listAccessGrants();
    const index = grants.findIndex((entry) => entry.id === grant.id);
    const now = new Date().toISOString();
    const next: AccessGrantEntity = {
      ...grant,
      createdAt: grant.createdAt || now,
      updatedAt: now,
    };
    if (index === -1) grants.push(next);
    else grants[index] = next;
    localStorage.setItem(ACCESS_GRANTS_STORAGE_KEY, JSON.stringify(grants));
    return next;
  }

  async deleteAccessGrant(grantId: string): Promise<void> {
    if (typeof window === 'undefined') return;
    const grants = await this.listAccessGrants();
    localStorage.setItem(ACCESS_GRANTS_STORAGE_KEY, JSON.stringify(grants.filter((grant) => grant.id !== grantId)));
  }

  // Circles
  async listCircles(): Promise<CircleEntity[]> {
    if (typeof window === 'undefined') {
      return [];
    }

    try {
      const stored = localStorage.getItem(CIRCLES_STORAGE_KEY);
      return stored ? JSON.parse(stored) : [];
    } catch (error) {
      console.error('Error reading circles from localStorage:', error);
      return [];
    }
  }

  async importCircles(circles: CircleEntity[]): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      localStorage.setItem(CIRCLES_STORAGE_KEY, JSON.stringify(circles));
    } catch (error) {
      console.error('Error importing circles to localStorage:', error);
      throw error;
    }
  }

  async importReminders(reminders: ReminderEntity[]): Promise<{ droppedReminderTaskLinks: number }> {
    if (typeof window === 'undefined') {
      return { droppedReminderTaskLinks: 0 };
    }

    try {
      // The browser store has no foreign key, but a restored reminder can still
      // point at a task missing from the backup. Apply the same restore policy
      // as the server backends: keep the reminder, drop the dangling link, and
      // report how many links were dropped. Tasks are imported before reminders,
      // so the current task store reflects the restored dataset. Reuse the
      // canonical task reader instead of a second parser of the task store.
      const existingTaskIds = new Set(
        (await this.listTasks()).map((task) => task.id).filter((id): id is string => Boolean(id)),
      );
      const { reminders: sanitized, droppedReminderTaskLinkCount } =
        sanitizeReminderTaskLinks(reminders, existingTaskIds);
      localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(sanitized));
      return { droppedReminderTaskLinks: droppedReminderTaskLinkCount };
    } catch (error) {
      console.error('Error importing reminders to localStorage:', error);
      throw error;
    }
  }

  // Frameworks
  async listFrameworks(frameworkType?: FrameworkType, scopeCircleId?: string): Promise<FrameworkEntity[]> {
    if (typeof window === 'undefined') {
      return [];
    }

    try {
      const stored = localStorage.getItem(FRAMEWORKS_STORAGE_KEY);
      const all: FrameworkEntity[] = stored ? JSON.parse(stored) : [];
      return all.filter((framework) => {
        if (frameworkType && framework.frameworkType !== frameworkType) return false;
        // Normalize the legacy 'root'/null sentinel on both sides, matching the
        // server's `?scope=` handling and this adapter's board/snapshot reads.
        // A raw id comparison dropped legacy 'root' rows once the workspace had
        // a real root circle id.
        if (scopeCircleId && normalizeActiveScopeId(framework.scopeCircleId) !== normalizeActiveScopeId(scopeCircleId)) return false;
        return true;
      });
    } catch (error) {
      console.error('Error reading frameworks from localStorage:', error);
      return [];
    }
  }

  async getFrameworkById(id: string): Promise<FrameworkEntity | null> {
    if (typeof window === 'undefined') {
      return null;
    }

    try {
      const frameworks = await this.listFrameworks();
      return frameworks.find(f => f.id === id) || null;
    } catch (error) {
      console.error('Error getting framework from localStorage:', error);
      return null;
    }
  }

  async createFramework(input: Partial<FrameworkEntity>): Promise<FrameworkEntity> {
    if (typeof window === 'undefined') {
      throw new Error('Cannot create framework in non-browser environment');
    }

    try {
      const frameworks = await this.listFrameworks();
      const now = new Date().toISOString();
      const newFramework: FrameworkEntity = {
        id: input.id || crypto.randomUUID(),
        name: input.name || 'New Framework',
        frameworkType: input.frameworkType || 'intentional',
        parentId: input.parentId ?? null,
        categories: input.categories || [],
        createdAt: input.createdAt || now,
        updatedAt: input.updatedAt || now,
      };
      frameworks.push(newFramework);
      localStorage.setItem(FRAMEWORKS_STORAGE_KEY, JSON.stringify(frameworks));
      return newFramework;
    } catch (error) {
      console.error('Error creating framework in localStorage:', error);
      throw error;
    }
  }

  async updateFramework(id: string, patch: Partial<FrameworkEntity>): Promise<FrameworkEntity | null> {
    if (typeof window === 'undefined') {
      throw new Error('Cannot update framework in non-browser environment');
    }

    try {
      const frameworks = await this.listFrameworks();
      const index = frameworks.findIndex(f => f.id === id);
      if (index === -1) {
        console.warn('Update framework: not found', id);
        return null;
      }
      frameworks[index] = { ...frameworks[index], ...patch, updatedAt: new Date().toISOString() };
      localStorage.setItem(FRAMEWORKS_STORAGE_KEY, JSON.stringify(frameworks));
      return frameworks[index];
    } catch (error) {
      console.error('Error updating framework in localStorage:', error);
      throw error;
    }
  }

  async deleteFramework(id: string): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      const frameworks = await this.listFrameworks();
      const filtered = frameworks.filter(f => f.id !== id);
      localStorage.setItem(FRAMEWORKS_STORAGE_KEY, JSON.stringify(filtered));
    } catch (error) {
      console.error('Error deleting framework from localStorage:', error);
      throw error;
    }
  }

  async importFrameworks(frameworks: FrameworkEntity[]): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      localStorage.setItem(FRAMEWORKS_STORAGE_KEY, JSON.stringify(frameworks));
    } catch (error) {
      console.error('Error importing frameworks to localStorage:', error);
      throw error;
    }
  }

  // Votes
  async listVotes(opts?: { linkedTaskId?: string; ownerId?: string; kind?: VoteKind }): Promise<VoteEntity[]> {
    try {
      const stored = localStorage.getItem(VOTES_STORAGE_KEY);
      const all: VoteEntity[] = stored ? JSON.parse(stored) : [];
      if (opts?.linkedTaskId) return all.filter(v => v.linkedTaskId === opts.linkedTaskId);
      if (opts?.ownerId) return all.filter(v => v.ownerId === opts.ownerId);
      if (opts?.kind) return all.filter(v => v.config.kind === opts.kind);
      return all;
    } catch (error) {
      console.error('Error reading votes from localStorage:', error);
      return [];
    }
  }

  async getVoteById(id: string): Promise<VoteEntity | null> {
    try {
      const votes = await this.listVotes();
      return votes.find(v => v.id === id) || null;
    } catch (error) {
      console.error('Error getting vote from localStorage:', error);
      return null;
    }
  }

  async getVoteBySlug(slug: string): Promise<VoteEntity | null> {
    try {
      const votes = await this.listVotes();
      return votes.find(v => v.slug === slug) || null;
    } catch (error) {
      console.error('Error getting vote by slug from localStorage:', error);
      return null;
    }
  }

  async createVote(input: Partial<VoteEntity>): Promise<VoteEntity> {
    if (typeof window === 'undefined') {
      throw new Error('Cannot create vote in non-browser environment');
    }

    try {
      const votes = await this.listVotes();
      const slug = input.slug || Math.random().toString(36).substring(2, 9);
      const newVote: VoteEntity = {
        id: input.id || crypto.randomUUID(),
        slug,
        title: input.title || 'New Vote',
        description: input.description,
        ownerId: input.ownerId || 'unknown',
        proposals: input.proposals || [],
        config: input.config || { mode: 'THUMBS_UP', kind: 'consultation', phase: 'IDLE' },
        outcome: input.outcome,
        createdAt: input.createdAt || new Date().toISOString(),
        updatedAt: input.updatedAt || new Date().toISOString(),
        linkedTaskId: input.linkedTaskId,
      };
      votes.push(newVote);
      localStorage.setItem(VOTES_STORAGE_KEY, JSON.stringify(votes));
      return newVote;
    } catch (error) {
      console.error('Error creating vote in localStorage:', error);
      throw error;
    }
  }

  async updateVote(id: string, patch: Partial<VoteEntity>): Promise<VoteEntity | null> {
    if (typeof window === 'undefined') {
      throw new Error('Cannot update vote in non-browser environment');
    }

    try {
      const votes = await this.listVotes();
      const index = votes.findIndex(v => v.id === id);
      if (index === -1) return null;
      votes[index] = { ...votes[index], ...patch, config: { ...votes[index].config, ...patch.config }, updatedAt: new Date().toISOString() };
      localStorage.setItem(VOTES_STORAGE_KEY, JSON.stringify(votes));
      return votes[index];
    } catch (error) {
      console.error('Error updating vote in localStorage:', error);
      throw error;
    }
  }

  async finalizeVote(id: string, outcome: VoteEntity['outcome']): Promise<VoteEntity | null> {
    if (typeof window === 'undefined') {
      throw new Error('Cannot finalize vote in non-browser environment');
    }

    try {
      const votes = await this.listVotes();
      const index = votes.findIndex(v => v.id === id);
      if (index === -1) return null;
      votes[index] = { ...votes[index], config: { ...votes[index].config, phase: 'FINALIZED' }, outcome, updatedAt: new Date().toISOString() };
      localStorage.setItem(VOTES_STORAGE_KEY, JSON.stringify(votes));
      return votes[index];
    } catch (error) {
      console.error('Error finalizing vote in localStorage:', error);
      throw error;
    }
  }

  private removeRankingSubmissionsForVote(id: string): void {
    const storedRankings = localStorage.getItem(VOTE_RANKING_SUBMISSIONS_STORAGE_KEY);
    if (!storedRankings) {
      this.rankingSubmissionsCache = null;
      return;
    }
    const rankings = this.readRankingSubmissions();
    this.writeRankingSubmissions(rankings.filter(item => item.voteId !== id));
  }

  async deleteVote(id: string): Promise<void> {
    try {
      const votes = await this.listVotes();
      const filtered = votes.filter(v => v.id !== id);
      localStorage.setItem(VOTES_STORAGE_KEY, JSON.stringify(filtered));
      this.removeRankingSubmissionsForVote(id);
    } catch (error) {
      console.error('Error deleting vote from localStorage:', error);
      throw error;
    }
  }

  async resetVote(id: string): Promise<VoteEntity | null> {
    if (typeof window === 'undefined') {
      throw new Error('Cannot reset vote in non-browser environment');
    }

    try {
      const votes = await this.listVotes();
      const index = votes.findIndex(v => v.id === id);
      if (index === -1) return null;

      votes[index] = {
        ...votes[index],
        config: { ...votes[index].config, phase: 'IDLE' },
        outcome: undefined,
        updatedAt: new Date().toISOString(),
      };
      localStorage.setItem(VOTES_STORAGE_KEY, JSON.stringify(votes));

      const storedResponses = localStorage.getItem(VOTE_RESPONSES_STORAGE_KEY);
      if (storedResponses) {
        const all: VoteResponseEntity[] = JSON.parse(storedResponses);
        localStorage.setItem(VOTE_RESPONSES_STORAGE_KEY, JSON.stringify(all.filter(r => r.voteId !== id)));
      }

      const storedLoops = localStorage.getItem(VOTE_LOOPS_STORAGE_KEY);
      if (storedLoops) {
        const all: VoteLoop[] = JSON.parse(storedLoops);
        localStorage.setItem(VOTE_LOOPS_STORAGE_KEY, JSON.stringify(all.filter(l => l.voteId !== id)));
      }

      this.removeRankingSubmissionsForVote(id);

      return votes[index];
    } catch (error) {
      console.error('Error resetting vote in localStorage:', error);
      throw error;
    }
  }

  async importVotes(items: VoteEntity[]): Promise<void> {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(VOTES_STORAGE_KEY, JSON.stringify(items));
    } catch (error) {
      console.error('Error importing votes to localStorage:', error);
      throw error;
    }
  }

  // Vote responses
  async listVoteResponses(voteId: string): Promise<VoteResponseEntity[]> {
    try {
      const stored = localStorage.getItem(VOTE_RESPONSES_STORAGE_KEY);
      const all: VoteResponseEntity[] = stored ? JSON.parse(stored) : [];
      return all.filter(r => r.voteId === voteId);
    } catch (error) {
      console.error('Error reading vote responses from localStorage:', error);
      return [];
    }
  }

  async getVoteResults(voteId: string): Promise<{
    vote: VoteEntity | null;
    responses: VoteResponseEntity[];
  }> {
    const [vote, responses] = await Promise.all([
      this.getVoteById(voteId),
      this.listVoteResponses(voteId),
    ]);
    return { vote, responses };
  }

  async createVoteResponse(voteId: string, response: Partial<VoteResponseEntity>): Promise<VoteResponseEntity> {
    const newResponse: VoteResponseEntity = {
      id: response.id || crypto.randomUUID(),
      voteId,
      proposalId: response.proposalId ?? null,
      loopId: response.loopId,
      userId: response.userId ?? null,
      voterToken: response.voterToken || crypto.randomUUID(),
      value: response.value ?? 0,
      comment: response.comment,
      submittedAt: response.submittedAt || new Date().toISOString(),
      attendeeData: response.attendeeData,
    };
    const stored = localStorage.getItem(VOTE_RESPONSES_STORAGE_KEY);
    const all: VoteResponseEntity[] = stored ? JSON.parse(stored) : [];
    const filtered = all.filter(
      r => !(
        r.voteId === voteId &&
        r.voterToken === newResponse.voterToken &&
        (r.proposalId ?? null) === (newResponse.proposalId ?? null) &&
        (r.loopId ?? null) === (newResponse.loopId ?? null)
      ),
    );
    filtered.push(newResponse);
    localStorage.setItem(VOTE_RESPONSES_STORAGE_KEY, JSON.stringify(filtered));
    return newResponse;
  }

  async deleteVoteResponse(
    voteId: string,
    voterToken: string,
    proposalId: string | null,
    loopId: string | null = null,
  ): Promise<void> {
    const stored = localStorage.getItem(VOTE_RESPONSES_STORAGE_KEY);
    const all: VoteResponseEntity[] = stored ? JSON.parse(stored) : [];
    const filtered = all.filter(
      r => !(
        r.voteId === voteId &&
        r.voterToken === voterToken &&
        (r.proposalId ?? null) === (proposalId ?? null) &&
        (r.loopId ?? null) === (loopId ?? null)
      ),
    );
    localStorage.setItem(VOTE_RESPONSES_STORAGE_KEY, JSON.stringify(filtered));
  }

  async importVoteResponses(items: VoteResponseEntity[]): Promise<void> {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(VOTE_RESPONSES_STORAGE_KEY, JSON.stringify(items));
    } catch (error) {
      console.error('Error importing vote responses to localStorage:', error);
      throw error;
    }
  }

  // Live in-progress selections and presence are server-only: the draft and
  // presence channels are read through a moderator capability and fed by a
  // participant HTTP write, and browser-only mode has neither a server nor the
  // Yjs revision signal that tells a viewer to refetch. Keeping a parallel
  // in-memory copy here would be a second implementation that nothing writes to,
  // so the reads are simply empty.
  async listVoteDrafts(_voteId: string): Promise<VoteDraftEntity[]> {
    return [];
  }

  async listVotePresence(_voteId: string): Promise<VotePresenceEntity[]> {
    return [];
  }

  // Comparative prioritization ballots
  private rankingSubmissionsCache: {
    raw: string;
    items: VoteRankingSubmission[];
  } | null = null;

  /**
   * Parse the ballot store once per stored value. Backup export reads this
   * store once per vote, and ballots are the largest dataset in the app, so
   * without the cache the whole store would be re-parsed for every vote.
   * The cache is keyed on the raw string, so any write invalidates it.
   */
  private readRankingSubmissions(): VoteRankingSubmission[] {
    const raw = localStorage.getItem(VOTE_RANKING_SUBMISSIONS_STORAGE_KEY);
    if (!raw) {
      this.rankingSubmissionsCache = null;
      return [];
    }
    if (this.rankingSubmissionsCache?.raw === raw) {
      return this.rankingSubmissionsCache.items;
    }
    const items: VoteRankingSubmission[] = JSON.parse(raw);
    this.rankingSubmissionsCache = { raw, items };
    return items;
  }

  async listVoteRankingSubmissions(
    voteId: string,
    _ownerId?: string,
    _moderatorToken?: string,
  ): Promise<VoteRankingSubmission[]> {
    try {
      return this.readRankingSubmissions().filter(item => item.voteId === voteId);
    } catch (error) {
      console.error('Error reading vote ranking submissions from localStorage:', error);
      return [];
    }
  }

  private writeRankingSubmissions(items: VoteRankingSubmission[]): void {
    const raw = JSON.stringify(items);
    localStorage.setItem(VOTE_RANKING_SUBMISSIONS_STORAGE_KEY, raw);
    this.rankingSubmissionsCache = { raw, items };
  }

  async importVoteRankingSubmissions(
    items: VoteRankingSubmission[],
    replaceVoteIds?: string[],
  ): Promise<void> {
    if (typeof window === 'undefined') return;
    const existing = this.readRankingSubmissions();
    const existingById = new Map(existing.map(item => [item.id, item]));
    // HTTP exports redact the participant credential; reissue one on restore so
    // every row still has a unique voterToken. A preserved id that already
    // belongs to a different vote is dropped, mirroring the SQL upserts' vote-id
    // guard so an incorrect backup cannot relocate a stored ballot only in
    // browser mode.
    const normalized = items
      .map(item => ({
        ...item,
        voterToken: item.voterToken || crypto.randomUUID(),
      }))
      .filter(item => {
        const previous = existingById.get(item.id);
        return !previous || previous.voteId === item.voteId;
      });
    // Both import modes must carry a stored draft forward when the incoming row
    // has none; the SQL adapters do this with COALESCE, and a redacted backup
    // may omit a draft it could not contain. Keeping this in one helper stops
    // the plain-upsert and replacement paths from diverging.
    const carryForwardDrafts = (
      incoming: VoteRankingSubmission[],
      stored: VoteRankingSubmission[],
    ): VoteRankingSubmission[] => {
      const storedById = new Map(stored.map(item => [item.id, item]));
      return incoming.map(item => {
        const previous = storedById.get(item.id);
        if (!previous || item.draft) return item;
        return {
          ...item,
          draft: previous.draft,
          draftUpdatedAt: previous.draftUpdatedAt,
        };
      });
    };
    if (!replaceVoteIds || replaceVoteIds.length === 0) {
      // Documented plain upsert (an empty array is a no-op): merge by id and
      // never delete ballots the payload does not mention, so a legacy or empty
      // payload cannot wipe the store.
      const merged = carryForwardDrafts(normalized, existing);
      const incomingIds = new Set(merged.map(item => item.id));
      const kept = existing.filter(item => !incomingIds.has(item.id));
      this.writeRankingSubmissions([...kept, ...merged]);
      return;
    }
    // Replace exactly the votes the backup covers, matching the HTTP adapter and
    // the DB clients so a restore cannot wipe or duplicate ballots for votes
    // created after the export. Mirror the SQL adapters' draft rule: the
    // redacted backup cannot carry in-progress drafts, so a replacement must
    // never delete a draft-bearing row. It clears its submitted snapshot so a
    // removed ballot stops feeding aggregation, while draftless rows are
    // deleted. A restored row carries the stored draft forward too, matching the
    // COALESCE in the SQL upserts.
    const replaceSet = new Set(replaceVoteIds);
    const incomingIds = new Set(normalized.map(item => item.id));
    const merged = carryForwardDrafts(normalized, existing);
    const kept: VoteRankingSubmission[] = [];
    for (const item of existing) {
      // Rows the import re-inserts are superseded by the merged payload.
      if (incomingIds.has(item.id)) continue;
      if (!replaceSet.has(item.voteId)) {
        kept.push(item);
        continue;
      }
      if (item.draft) {
        kept.push({ ...item, submitted: null, submittedAt: null });
      }
    }
    this.writeRankingSubmissions([...kept, ...merged]);
  }

  // Vote loops
  async listVoteLoops(voteId: string): Promise<VoteLoop[]> {
    try {
      const stored = localStorage.getItem(VOTE_LOOPS_STORAGE_KEY);
      const all: VoteLoop[] = stored ? JSON.parse(stored) : [];
      return all.filter(l => l.voteId === voteId);
    } catch (error) {
      console.error('Error reading vote loops from localStorage:', error);
      return [];
    }
  }

  async createVoteLoop(voteId: string, loop: Partial<VoteLoop>): Promise<VoteLoop> {
    if (typeof window === 'undefined') throw new Error('Cannot create vote loop in non-browser environment');
    try {
      const stored = localStorage.getItem(VOTE_LOOPS_STORAGE_KEY);
      const all: VoteLoop[] = stored ? JSON.parse(stored) : [];
      const newLoop: VoteLoop = {
        id: loop.id || crypto.randomUUID(),
        voteId,
        proposalId: loop.proposalId || '',
        roundNumber: loop.roundNumber ?? 1,
        proposalContent: loop.proposalContent || '',
        openedAt: loop.openedAt || new Date().toISOString(),
        closedAt: loop.closedAt,
        openedByUserId: loop.openedByUserId || 'unknown',
      };
      all.push(newLoop);
      localStorage.setItem(VOTE_LOOPS_STORAGE_KEY, JSON.stringify(all));
      return newLoop;
    } catch (error) {
      console.error('Error creating vote loop in localStorage:', error);
      throw error;
    }
  }

  async updateVoteLoop(loopId: string, patch: Partial<VoteLoop>): Promise<VoteLoop | null> {
    if (typeof window === 'undefined') throw new Error('Cannot update vote loop in non-browser environment');
    try {
      const stored = localStorage.getItem(VOTE_LOOPS_STORAGE_KEY);
      const all: VoteLoop[] = stored ? JSON.parse(stored) : [];
      const index = all.findIndex(l => l.id === loopId);
      if (index === -1) return null;
      all[index] = { ...all[index], ...patch };
      localStorage.setItem(VOTE_LOOPS_STORAGE_KEY, JSON.stringify(all));
      return all[index];
    } catch (error) {
      console.error('Error updating vote loop in localStorage:', error);
      throw error;
    }
  }

  async closeVoteLoop(loopId: string): Promise<VoteLoop | null> {
    if (typeof window === 'undefined') throw new Error('Cannot close vote loop in non-browser environment');
    try {
      const stored = localStorage.getItem(VOTE_LOOPS_STORAGE_KEY);
      const all: VoteLoop[] = stored ? JSON.parse(stored) : [];
      const index = all.findIndex(l => l.id === loopId);
      if (index === -1) return null;
      all[index] = { ...all[index], closedAt: new Date().toISOString() };
      localStorage.setItem(VOTE_LOOPS_STORAGE_KEY, JSON.stringify(all));
      return all[index];
    } catch (error) {
      console.error('Error closing vote loop in localStorage:', error);
      throw error;
    }
  }

  async importVoteLoops(items: VoteLoop[]): Promise<void> {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(VOTE_LOOPS_STORAGE_KEY, JSON.stringify(items));
    } catch (error) {
      console.error('Error importing vote loops to localStorage:', error);
      throw error;
    }
  }

  // Vote moderators
  async listVoteModerators(voteId: string): Promise<VoteModerator[]> {
    try {
      const stored = localStorage.getItem(VOTE_MODERATORS_STORAGE_KEY);
      const all: VoteModerator[] = stored ? JSON.parse(stored) : [];
      return all.filter(m => m.voteId === voteId && m.active);
    } catch (error) {
      console.error('Error reading vote moderators from localStorage:', error);
      return [];
    }
  }

  async addVoteModerator(voteId: string, input: { displayName: string; email?: string }): Promise<VoteModerator> {
    if (typeof window === 'undefined') throw new Error('Cannot add moderator in non-browser environment');
    try {
      const stored = localStorage.getItem(VOTE_MODERATORS_STORAGE_KEY);
      const all: VoteModerator[] = stored ? JSON.parse(stored) : [];
      const newModerator: VoteModerator = {
        id: crypto.randomUUID(),
        voteId,
        displayName: input.displayName,
        email: input.email,
        token: crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, ''),
        addedByUserId: 'unknown',
        addedAt: new Date().toISOString(),
        active: true,
      };
      all.push(newModerator);
      localStorage.setItem(VOTE_MODERATORS_STORAGE_KEY, JSON.stringify(all));
      return newModerator;
    } catch (error) {
      console.error('Error adding vote moderator in localStorage:', error);
      throw error;
    }
  }

  async revokeVoteModerator(
    _voteId: string,
    moderatorId: string,
    _moderatorToken?: string,
  ): Promise<void> {
    if (typeof window === 'undefined') throw new Error('Cannot revoke moderator in non-browser environment');
    try {
      const stored = localStorage.getItem(VOTE_MODERATORS_STORAGE_KEY);
      const all: VoteModerator[] = stored ? JSON.parse(stored) : [];
      const index = all.findIndex(m => m.id === moderatorId);
      if (index !== -1) {
        all[index].active = false;
        localStorage.setItem(VOTE_MODERATORS_STORAGE_KEY, JSON.stringify(all));
      }
    } catch (error) {
      console.error('Error revoking vote moderator in localStorage:', error);
      throw error;
    }
  }

  async resolveVoteModerator(token: string): Promise<{ vote: VoteEntity; moderator: VoteModerator } | null> {
    try {
      const stored = localStorage.getItem(VOTE_MODERATORS_STORAGE_KEY);
      const all: VoteModerator[] = stored ? JSON.parse(stored) : [];
      const moderator = all.find(m => m.token === token && m.active);
      if (!moderator) return null;
      const vote = await this.getVoteById(moderator.voteId);
      if (!vote) return null;
      return { vote, moderator };
    } catch (error) {
      console.error('Error resolving moderator token in localStorage:', error);
      return null;
    }
  }

  async importVoteModerators(items: VoteModerator[]): Promise<void> {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(VOTE_MODERATORS_STORAGE_KEY, JSON.stringify(items));
    } catch (error) {
      console.error('Error importing vote moderators to localStorage:', error);
      throw error;
    }
  }

  // Pomodoro sessions
  async listPomodoroSessions(userId?: string, since?: number): Promise<PomodoroSession[]> {
    if (typeof window === 'undefined') {
      return [];
    }

    try {
      const stored = localStorage.getItem(POMODORO_SESSIONS_STORAGE_KEY);
      let all: PomodoroSession[] = stored ? JSON.parse(stored) : [];

      if (userId) {
        all = all.filter((s: PomodoroSession) => s.userId === userId);
      }
      if (since) {
        all = all.filter((s: PomodoroSession) => s.startTime >= since);
      }

      return all;
    } catch (error) {
      console.error('Error reading pomodoro sessions from localStorage:', error);
      return [];
    }
  }

  async createPomodoroSession(session: PomodoroSession): Promise<PomodoroSession & { warnings?: string[] }> {
    if (typeof window === 'undefined') {
      throw new Error('Cannot create pomodoro session in non-browser environment');
    }

    try {
      const sessions = await this.listPomodoroSessions();
      // Idempotent by id: a restored session resumed in more than one tab, or a
      // retried write, must not add a second indistinguishable time row.
      const index = sessions.findIndex((s: PomodoroSession) => s.id === session.id);
      if (index >= 0) sessions[index] = session;
      else sessions.push(session);
      localStorage.setItem(POMODORO_SESSIONS_STORAGE_KEY, JSON.stringify(sessions));
      return session;
    } catch (error) {
      console.error('Error creating pomodoro session in localStorage:', error);
      throw error;
    }
  }

  async importPomodoroSessions(imported: PomodoroSession[]): Promise<void> {
    if (typeof window === 'undefined') {
      throw new Error('Cannot import pomodoro sessions in non-browser environment');
    }
    try {
      const existing = await this.listPomodoroSessions();
      const byId = new Map<string, PomodoroSession>();
      for (const s of existing) byId.set(s.id, s);
      for (const s of imported) byId.set(s.id, s);
      const merged = Array.from(byId.values());
      localStorage.setItem(POMODORO_SESSIONS_STORAGE_KEY, JSON.stringify(merged));
    } catch (error) {
      console.error('Error importing pomodoro sessions in localStorage:', error);
      throw error;
    }
  }

  async deletePomodoroSession(id: string): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      const sessions = await this.listPomodoroSessions();
      const filtered = sessions.filter((s: PomodoroSession) => s.id !== id);
      localStorage.setItem(POMODORO_SESSIONS_STORAGE_KEY, JSON.stringify(filtered));
    } catch (error) {
      console.error('Error deleting pomodoro session from localStorage:', error);
      throw error;
    }
  }

  async clearAllPomodoroSessions(): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      localStorage.removeItem(POMODORO_SESSIONS_STORAGE_KEY);
    } catch (error) {
      console.error('Error clearing pomodoro sessions from localStorage:', error);
      throw error;
    }
  }

  async deletePomodoroSessionsByUser(userId: string): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      const stored = localStorage.getItem(POMODORO_SESSIONS_STORAGE_KEY);
      if (!stored) return;
      const all: PomodoroSession[] = JSON.parse(stored);
      const filtered = all.filter((s: PomodoroSession) => s.userId !== userId);
      localStorage.setItem(POMODORO_SESSIONS_STORAGE_KEY, JSON.stringify(filtered));
    } catch (error) {
      console.error('Error deleting pomodoro sessions by user from localStorage:', error);
      throw error;
    }
  }
}