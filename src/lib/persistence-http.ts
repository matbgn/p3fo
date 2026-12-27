import Cookies from 'js-cookie';
import { PersistenceAdapter, TaskEntity, UserSettingsEntity, AppSettingsEntity, QolSurveyResponseEntity, FilterStateEntity, StorageMetadata, FertilizationBoardEntity, DreamBoardEntity, SalaryBoardEntity, ReminderEntity, CircleEntity, FrameworkEntity, FrameworkType, VoteEntity, VoteResponseEntity, VoteDraftEntity, VotePresenceEntity, VoteRankingSubmission, VoteLoop, VoteModerator, VoteKind, PomodoroSession, BoardSnapshot, BoardSnapshotSummary, BoardSnapshotType, CreateBoardSnapshotInput, AccessGrantEntity, AccessRoleEntity, QliAggregate } from './persistence-types';
import type { SprintRetroContributionExport, SprintRetroContributionFields, SprintStateEntity, SprintOutcome } from './sprint-types';
import type { IndividualMetricsParams, IndividualMetricsResult } from './individual-metrics';
import { DEFAULT_TASKS_INITIALIZED_KEY } from '@/hooks/useTasks';
import { getActiveScopeId, normalizeActiveScopeId } from './scope-state';
import { isPublicVoteRoute } from './public-vote-route';
import { probeAuthSession, redirectToLoginIfOidc } from './auth/login-redirect';
import { createConcurrencyLimiter, forEachWithConcurrency } from './concurrency';

let authRedirectPending = false;
function handleAuthRedirect() {
  if (authRedirectPending || typeof window === 'undefined') return;
  authRedirectPending = true;
  window.location.reload();
}

const SNAPSHOT_FETCH_CONCURRENCY = 4;
// Shared by every `getBoardSnapshots` call in this module. The exporter fans
// out over scopes and board types concurrently, so a per-call bound would
// multiply across those callers; a single limiter bounds total in-flight
// snapshot content fetches, both the inline listing and the old-server fallback.
const snapshotContentFetchLimiter = createConcurrencyLimiter(SNAPSHOT_FETCH_CONCURRENCY);

export class HttpApiPersistence implements PersistenceAdapter {
  readonly mode = 'http' as const;
  private baseUrl: string;
  private authPromise: Promise<void> | null = null;
  private csrfToken: string | null = null;

  constructor(apiUrl: string) {
    this.baseUrl = apiUrl;
  }

  private async ensureAuth(): Promise<void> {
    if (!this.authPromise) {
      this.authPromise = (async () => {
        const userId = typeof window !== 'undefined' ? Cookies.get('p3fo_user_id') : undefined;
        // Shared bootstrap with UserContext: fetch /api/auth/me, apply the same
        // 401 → OIDC redirect and public-route guard, and pick up the CSRF token.
        const probe = await probeAuthSession(this.baseUrl, userId);
        if (probe.redirectedToLogin) {
          throw new Error('Authentication required');
        }
        if (probe.ok) {
          this.csrfToken = probe.csrfToken ?? null;
        }
      })();
    }
    return this.authPromise;
  }

  private async makeRequest(endpoint: string, options: RequestInit = {}) {
    const url = `${this.baseUrl}${endpoint}`;
    const method = (options.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      await this.ensureAuth();
    }
    const userId = typeof window !== 'undefined' ? Cookies.get('p3fo_user_id') : undefined;
    const response = await fetch(url, {
      credentials: 'include',
      // Spread caller options before `headers`: otherwise a caller-supplied
      // `headers` (e.g. X-Voter-Token) replaces this merged object wholesale via
      // the later `...options`, dropping Content-Type, the identity header and
      // the CSRF token and breaking mutating requests (notably OIDC CSRF).
      ...options,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...(userId ? { 'X-P3FO-User-Id': userId } : {}),
        ...(this.csrfToken ? { 'X-CSRF-Token': this.csrfToken } : {}),
        ...options.headers,
      },
    });

    if (response.status === 401) {
      const data = await response.clone().json().catch(() => ({})) as { authMode?: string };
      // Public vote/moderation links are anonymous capability routes. Never
      // redirect them to the login flow: a background provider request must not
      // take over the page. Callers handle the thrown 401 locally.
      if (isPublicVoteRoute()) {
        throw new Error(`HTTP error! status: 401`);
      }
      if (!redirectToLoginIfOidc(data, this.baseUrl)) {
        handleAuthRedirect();
      }
      throw new Error(`HTTP error! status: 401`);
    }

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    // For DELETE requests or other requests that don't return content
    if (response.status === 204 || endpoint.includes('/clear') || endpoint.includes('/delete')) {
      return null;
    }

    return response.json();
  }

  // Tasks
  async listTasks(userId?: string, excludeStatuses?: string[]): Promise<TaskEntity[]> {
    let endpoint = '/api/tasks';
    // The shared store must see deleted tombstones so recurrence expansion keeps
    // suppressing deleted occurrences; other API consumers use the default.
    const params: string[] = ['include_deleted=true'];
    if (userId) params.push(`user_id=${encodeURIComponent(userId)}`);
    if (excludeStatuses && excludeStatuses.length > 0) {
      params.push(`exclude_statuses=${encodeURIComponent(excludeStatuses.join(','))}`);
    }
    if (params.length > 0) endpoint += '?' + params.join('&');
    const result = await this.makeRequest(endpoint);
    return result.data;
  }

  async getTaskById(id: string): Promise<TaskEntity | null> {
    return this.makeRequest(`/api/tasks/${id}`);
  }

  async createTask(input: Partial<TaskEntity>): Promise<TaskEntity> {
    return this.makeRequest('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async createTasks(tasks: TaskEntity[]): Promise<TaskEntity[]> {
    if (tasks.length === 0) return [];

    // The server exposes a bulk upsert for task lists; use it instead of one
    // POST per task. The adapter contract requires complete entities here.
    await this.makeRequest('/api/tasks/import', {
      method: 'POST',
      body: JSON.stringify(tasks),
    });

    return tasks;
  }

  async updateTask(id: string, patch: Partial<TaskEntity>): Promise<TaskEntity> {
    return this.makeRequest(`/api/tasks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  async bulkUpdateTasks(tasks: TaskEntity[]): Promise<void> {
    if (tasks.length === 0) return;

    // The import endpoint is a full-row upsert. The adapter contract requires
    // complete entities so browser and HTTP adapters share the same semantics.
    await this.makeRequest('/api/tasks/import', {
      method: 'POST',
      body: JSON.stringify(tasks),
    });
  }

  async deleteTask(id: string): Promise<void> {
    await this.makeRequest(`/api/tasks/${id}`, {
      method: 'DELETE',
    });
  }

  async bulkUpdateTaskPriorities(items: { id: string; priority: number | undefined }[]): Promise<void> {
    await this.makeRequest('/api/tasks/bulk-priorities', {
      method: 'POST',
      body: JSON.stringify({ items }),
    });
  }

  async bulkUpdateSprintTargets(items: { id: string; sprintTarget: boolean }[]): Promise<void> {
    await this.makeRequest('/api/tasks/bulk-sprint-targets', {
      method: 'POST',
      body: JSON.stringify({ items }),
    });
  }

  async clearAllTasks(): Promise<void> {
    await this.makeRequest('/api/tasks/clear', {
      method: 'POST',
    });
  }

  async importTasks(tasks: TaskEntity[]): Promise<void> {
    await this.makeRequest('/api/tasks/import', {
      method: 'POST',
      body: JSON.stringify(tasks),
    });
  }

  // User settings
  async getUserSettings(userId: string): Promise<UserSettingsEntity | null> {
    try {
      return await this.makeRequest(`/api/user-settings/${userId}`);
    } catch (error) {
      // If user settings don't exist (404), return null so they can be created
      if (error instanceof Error && error.message.includes('404')) {
        return null;
      }
      throw error;
    }
  }

  async updateUserSettings(userId: string, patch: Partial<UserSettingsEntity>): Promise<UserSettingsEntity> {
    return this.makeRequest(`/api/user-settings/${userId}`, {
      method: 'POST', // Using POST to create or update
      body: JSON.stringify(patch),
    });
  }

  async listUsers(): Promise<UserSettingsEntity[]> {
    return this.makeRequest('/api/users');
  }

  async migrateUser(oldUserId: string, newUserId: string): Promise<void> {
    await this.makeRequest('/api/users/migrate', {
      method: 'POST',
      body: JSON.stringify({ oldUserId, newUserId }),
    });
  }

  async deleteUser(userId: string): Promise<void> {
    await this.makeRequest(`/api/users/${userId}`, {
      method: 'DELETE',
    });
  }

  async clearAllUsers(): Promise<void> {
    await this.makeRequest('/api/users/clear', {
      method: 'POST',
    });
  }

  // App settings
  async getAppSettings(): Promise<AppSettingsEntity> {
    return this.makeRequest('/api/settings');
  }

  async updateAppSettings(patch: Partial<AppSettingsEntity>): Promise<AppSettingsEntity> {
    return this.makeRequest('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  // Person-level metrics
  async getIndividualMetrics(params: IndividualMetricsParams): Promise<IndividualMetricsResult> {
    const query = new URLSearchParams({
      userId: params.userId,
      year: String(params.year),
      month: String(params.month),
    });
    if (params.monthsForward !== undefined) {
      query.set('monthsForward', String(params.monthsForward));
    }
    // Send the client's reference instant so the server classifies the current
    // month and projects against the user's clock, not its own timezone.
    if (params.now !== undefined) {
      query.set('now', String(params.now));
    }
    return this.makeRequest(`/api/metrics/individual?${query.toString()}`);
  }

  // QoL survey
  async getQolSurveyResponse(userId: string): Promise<QolSurveyResponseEntity | null> {
    return this.makeRequest(`/api/qol/${userId}`);
  }

  async saveQolSurveyResponse(userId: string, data: QolSurveyResponseEntity): Promise<void> {
    await this.makeRequest(`/api/qol/${userId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async getAllQolSurveyResponses(): Promise<Record<string, QolSurveyResponseEntity>> {
    return this.makeRequest('/api/qol/all');
  }

  async getQolSurveyAggregate(): Promise<QliAggregate | null> {
    return this.makeRequest('/api/qol/aggregate');
  }

  // Filters
  async getFilters(): Promise<FilterStateEntity | null> {
    return this.makeRequest('/api/filters');
  }

  async saveFilters(data: FilterStateEntity): Promise<void> {
    await this.makeRequest('/api/filters', {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async clearFilters(): Promise<void> {
    await this.makeRequest('/api/filters', {
      method: 'DELETE',
    });
  }

  // Metadata
  async getMetadata(): Promise<StorageMetadata> {
    // We'll need to enhance the backend to provide this info
    // For now, we'll default to sqlite as specified in the proposal
    return {
      mode: 'server-sql',
      backend: 'sqlite', // Default assumption until backend provides this info
      version: '1.0.0',
    };
  }

  // Fertilization Board
  async getFertilizationBoardState(scopeCircleId = 'root'): Promise<FertilizationBoardEntity | null> {
    return this.makeRequest(`/api/fertilization-board?scope=${encodeURIComponent(scopeCircleId)}`);
  }

  async updateFertilizationBoardState(state: FertilizationBoardEntity, scopeCircleId = 'root'): Promise<void> {
    await this.makeRequest(`/api/fertilization-board?scope=${encodeURIComponent(scopeCircleId)}`, {
      method: 'PUT',
      body: JSON.stringify({ ...state, scopeCircleId }),
    });
  }

  // Dream Board
  async getDreamBoardState(scopeCircleId = 'root'): Promise<DreamBoardEntity | null> {
    return this.makeRequest(`/api/dream-board?scope=${encodeURIComponent(scopeCircleId)}`);
  }

  async updateDreamBoardState(state: DreamBoardEntity, scopeCircleId = 'root'): Promise<void> {
    await this.makeRequest(`/api/dream-board?scope=${encodeURIComponent(scopeCircleId)}`, {
      method: 'PUT',
      body: JSON.stringify({ ...state, scopeCircleId }),
    });
  }

  // Board snapshots
  async listBoardSnapshots(boardType: BoardSnapshotType, scopeCircleId = 'root'): Promise<BoardSnapshotSummary[]> {
    const result = await this.makeRequest(
      `/api/board-snapshots?boardType=${encodeURIComponent(boardType)}&scope=${encodeURIComponent(scopeCircleId)}`,
    );
    return result?.data ?? [];
  }

  async getBoardSnapshot(id: string): Promise<BoardSnapshot | null> {
    return this.makeRequest(`/api/board-snapshots/${encodeURIComponent(id)}`);
  }

  async supportsScopedSnapshotImport(): Promise<boolean> {
    // Probe on every restore (no cached `true`): a rollback or a rolling deploy
    // can put an older server back in front, and a cached positive result would
    // otherwise let a destructive scoped import reach it.
    try {
      const response = await fetch(`${this.baseUrl}/api/health`, {
        credentials: 'include',
        cache: 'no-store',
      });
      if (!response.ok) return false;
      const data = await response.json() as { scopedBoardSnapshotImport?: unknown };
      return data.scopedBoardSnapshotImport === true;
    } catch {
      return false;
    }
  }

  async getBoardSnapshots(boardType: BoardSnapshotType, scopeCircleId = 'root'): Promise<BoardSnapshot[]> {
    const query = `boardType=${encodeURIComponent(boardType)}&scope=${encodeURIComponent(scopeCircleId)}`;
    // The inline response can approach the server's per-response content cap, so
    // run it through the module-wide limiter too: the exporter fans out over
    // every scope and board type, and bounding only the fallback would let many
    // near-cap payloads load, parse and stay retained at once.
    const result = await snapshotContentFetchLimiter.run(() =>
      this.makeRequest(`/api/board-snapshots?${query}&includeContent=true`),
    );
    if (result?.contentIncluded === true && Array.isArray(result.data)) {
      return result.data as BoardSnapshot[];
    }
    if (!Array.isArray(result?.data)) {
      throw new Error('Malformed board snapshots response');
    }
    // Older servers ignore `includeContent` and return the same `{ data }`
    // shape with summaries; fetch content per id so export still works during
    // a rolling deploy.
    const summaries = result.data as BoardSnapshotSummary[];
    const snapshots = new Array<BoardSnapshot>(summaries.length);
    // Bound the per-snapshot fan-out through the module-wide limiter: the
    // exporter fetches every scope and board type concurrently, so a per-call
    // bound would still multiply into many simultaneous requests.
    await forEachWithConcurrency(summaries, SNAPSHOT_FETCH_CONCURRENCY, async (summary, index) => {
      const snapshot = await snapshotContentFetchLimiter.run(() => this.getBoardSnapshot(summary.id));
      if (!snapshot) {
        throw new Error(`Board snapshot ${summary.id} not found`);
      }
      snapshots[index] = snapshot;
    });
    return snapshots;
  }

  async createBoardSnapshot(input: CreateBoardSnapshotInput): Promise<BoardSnapshotSummary> {
    return this.makeRequest('/api/board-snapshots', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async renameBoardSnapshot(id: string, title: string): Promise<void> {
    await this.makeRequest(`/api/board-snapshots/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    });
  }

  async deleteBoardSnapshot(id: string): Promise<void> {
    await this.makeRequest(`/api/board-snapshots/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  async importBoardSnapshots(
    boardType: BoardSnapshotType,
    snapshots: BoardSnapshot[],
    options?: { replaceScopes?: string[] },
  ): Promise<void> {
    const body: Record<string, unknown> = { boardType, snapshots };
    // Legacy backups carry per-snapshot `scopeCircleId` without `replaceScopes`.
    // Route non-root scopes through the scoped route too: a pre-rollback replica
    // has no such route (404, fail closed) instead of stripping the field and
    // collapsing every scope into root. Root-only imports stay on the legacy
    // route so they remain restorable during a rolling deploy.
    const activeRoot = normalizeActiveScopeId(undefined);
    const hasNonRootScope = snapshots.some(
      snapshot =>
        typeof snapshot.scopeCircleId === 'string' &&
        snapshot.scopeCircleId.length > 0 &&
        normalizeActiveScopeId(snapshot.scopeCircleId) !== activeRoot,
    );
    const scoped = options?.replaceScopes !== undefined || hasNonRootScope;
    if (scoped) body.replaceScopes = options?.replaceScopes;
    await this.makeRequest(scoped ? '/api/board-snapshots/import-scoped' : '/api/board-snapshots/import', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async createBoardSnapshotImportSession(): Promise<string> {
    const result = await this.makeRequest('/api/board-snapshots/import-session', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (typeof result?.sessionId !== 'string' || result.sessionId.length === 0) {
      throw new Error('Malformed board snapshot import session response');
    }
    return result.sessionId;
  }

  async stageBoardSnapshotImportBatch(
    sessionId: string,
    boardType: BoardSnapshotType,
    snapshots: BoardSnapshot[],
    options?: { replaceScopes?: string[] },
  ): Promise<void> {
    const body: Record<string, unknown> = { boardType, snapshots };
    if (options?.replaceScopes !== undefined) body.replaceScopes = options.replaceScopes;
    await this.makeRequest(`/api/board-snapshots/import-session/${encodeURIComponent(sessionId)}/batch`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async commitBoardSnapshotImportSession(sessionId: string): Promise<void> {
    await this.makeRequest(`/api/board-snapshots/import-session/${encodeURIComponent(sessionId)}/commit`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async abortBoardSnapshotImportSession(sessionId: string): Promise<void> {
    await this.makeRequest(`/api/board-snapshots/import-session/${encodeURIComponent(sessionId)}/abort`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  // Salary Board
  async getSalaryBoardState(scopeCircleId = 'root'): Promise<SalaryBoardEntity | null> {
    return this.makeRequest(`/api/salary-board?scope=${encodeURIComponent(scopeCircleId)}`);
  }

  async updateSalaryBoardState(state: SalaryBoardEntity, scopeCircleId = 'root'): Promise<void> {
    await this.makeRequest(`/api/salary-board?scope=${encodeURIComponent(scopeCircleId)}`, {
      method: 'PUT',
      body: JSON.stringify({ ...state, scopeCircleId }),
    });
  }

  // Sprint ceremony
  async getSprintState(scopeCircleId = 'root'): Promise<SprintStateEntity | null> {
    return this.makeRequest(`/api/sprint-state?scope=${encodeURIComponent(scopeCircleId)}`);
  }

  async updateSprintState(
    state: SprintStateEntity,
    options: { baseUpdatedAt?: string; force?: boolean } = {},
  ): Promise<void> {
    const body: Record<string, unknown> = { ...state };
    if (options.baseUpdatedAt) body.baseUpdatedAt = options.baseUpdatedAt;
    if (options.force) body.force = true;
    const scopeCircleId = state.scopeCircleId ?? 'root';
    await this.makeRequest(`/api/sprint-state?scope=${encodeURIComponent(scopeCircleId)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  async closeSprint(
    sprintId: string,
    outcomes: Record<string, SprintOutcome>,
    _timeZone?: string,
    scopeCircleId = 'root',
  ): Promise<SprintStateEntity> {
    return this.makeRequest('/api/sprint-state/close', {
      method: 'POST',
      body: JSON.stringify({ sprintId, outcomes, scopeCircleId }),
    });
  }

  async startSprint(
    sprintId: string,
    taskIds?: string[],
    _timeZone?: string,
    scopeCircleId = 'root',
  ): Promise<SprintStateEntity> {
    return this.makeRequest('/api/sprint-state/start', {
      method: 'POST',
      body: JSON.stringify({ sprintId, taskIds, scopeCircleId }),
    });
  }

  async reopenSprint(
    sprintId: string,
    _timeZone?: string,
    scopeCircleId = 'root',
  ): Promise<SprintStateEntity> {
    return this.makeRequest('/api/sprint-state/reopen', {
      method: 'POST',
      body: JSON.stringify({ sprintId, scopeCircleId }),
    });
  }

  async getSprintWellbeing(sprintId: string, userId: string, scopeCircleId?: string) {
    const scopeId = scopeCircleId ?? getActiveScopeId();
    return this.makeRequest(
      `/api/sprint-wellbeing/${encodeURIComponent(sprintId)}?userId=${encodeURIComponent(userId)}&scope=${encodeURIComponent(scopeId)}`,
    );
  }

  async submitSprintWellbeing(
    sprintId: string,
    userId: string,
    answers: number[],
    scopeCircleId?: string,
  ) {
    const scopeId = scopeCircleId ?? getActiveScopeId();
    return this.makeRequest(
      `/api/sprint-wellbeing/${encodeURIComponent(sprintId)}?scope=${encodeURIComponent(scopeId)}`,
      {
        method: 'POST',
        body: JSON.stringify({ userId, answers, scopeCircleId: scopeId }),
      },
    );
  }

  async getSprintRetro(sprintId: string, _userId: string, scopeCircleId?: string) {
    const scopeId = scopeCircleId ?? getActiveScopeId();
    return this.makeRequest(
      `/api/sprint-retro/${encodeURIComponent(sprintId)}?scope=${encodeURIComponent(scopeId)}`,
    );
  }

  async submitSprintRetro(
    sprintId: string,
    _userId: string,
    fields: SprintRetroContributionFields,
    scopeCircleId?: string,
  ) {
    const scopeId = scopeCircleId ?? getActiveScopeId();
    return this.makeRequest(`/api/sprint-retro/${encodeURIComponent(sprintId)}`, {
      method: 'POST',
      body: JSON.stringify({ fields, scopeCircleId: scopeId }),
    });
  }

  async getAllSprintRetroContributions(
    scopeCircleId?: string,
  ): Promise<SprintRetroContributionExport[]> {
    const scopeId = scopeCircleId ?? getActiveScopeId();
    return this.makeRequest(
      `/api/sprint-retro/export?scope=${encodeURIComponent(scopeId)}`,
    );
  }

  async importSprintRetroContributions(
    records: SprintRetroContributionExport[],
    scopeCircleId?: string,
  ): Promise<void> {
    const scopeId = scopeCircleId ?? getActiveScopeId();
    await this.makeRequest('/api/sprint-retro/import', {
      method: 'POST',
      body: JSON.stringify({ scopeCircleId: scopeId, contributions: records }),
    });
  }

  // Reminders
  async listReminders(userId?: string): Promise<ReminderEntity[]> {
    const endpoint = userId ? `/api/reminders?user_id=${encodeURIComponent(userId)}` : '/api/reminders';
    return this.makeRequest(endpoint);
  }

  async getReminderById(id: string): Promise<ReminderEntity | null> {
    try {
      return await this.makeRequest(`/api/reminders/${id}`);
    } catch (error) {
      // A missing reminder is expected before the first save; treat the 404
      // as null so callers can create it instead of failing.
      if (error instanceof Error && error.message.includes('404')) {
        return null;
      }
      throw error;
    }
  }

  async createReminder(input: Partial<ReminderEntity>): Promise<ReminderEntity> {
    return this.makeRequest('/api/reminders', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async updateReminder(id: string, patch: Partial<ReminderEntity>): Promise<ReminderEntity> {
    return this.makeRequest(`/api/reminders/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  async deleteReminder(id: string): Promise<void> {
    await this.makeRequest(`/api/reminders/${id}`, {
      method: 'DELETE',
    });
  }

  async deleteRemindersByTaskId(taskId: string): Promise<void> {
    await this.makeRequest(`/api/reminders/task/${taskId}`, {
      method: 'DELETE',
    });
  }

  async clearAllReminders(): Promise<void> {
    await this.makeRequest('/api/reminders/clear', {
      method: 'POST',
    });
  }

  async clearAllData(): Promise<void> {
    // 1. Clear Server Data
    await this.makeRequest('/api/admin/clear-all-data', {
      method: 'POST',
    });

    // 2. Clear Browser LocalStorage/SessionStorage
    if (typeof window !== 'undefined') {
      localStorage.clear();
      // Preserve the initialized flag to prevent default tasks from being recreated
      localStorage.setItem(DEFAULT_TASKS_INITIALIZED_KEY, 'true');
      sessionStorage.clear();

      // 3. Clear IndexedDB (Yjs persistence)
      try {
        const dbs = await window.indexedDB.databases();
        dbs.forEach(db => {
          if (db.name && db.name.includes('p3fo') || db.name === 'item') { // 'item' is default for localforage sometimes, but p3fo-yjs-tasks is key
            window.indexedDB.deleteDatabase(db.name);
          }
        });
        // Specifically delete the known one
        window.indexedDB.deleteDatabase('p3fo-yjs-tasks');
        console.log('Cleared browser storage and IndexedDB');
      } catch (e) {
        console.error('Error clearing IndexedDB:', e);
      }
    }

    // 4. Broadcast the global clear command and clear this client's resource
    // documents. The command lives in its own root room so only data.clear
    // managers can publish it, and every signed-in client can receive it.
    try {
      const { ySystemState, clearCollaborationDocuments, transactResource } = await import('./collaboration');
      clearCollaborationDocuments();
      transactResource('system', () => {
        ySystemState.set('command', { type: 'CLEAR_ALL', timestamp: Date.now() });
      });
      console.log('Cleared Yjs resource documents and broadcasted CLEAR_ALL command');
    } catch (e) {
      console.error('Error clearing Yjs documents:', e);
    }
  }

  // Access control
  async listAccessRoles(): Promise<AccessRoleEntity[]> {
    return this.makeRequest('/api/access/roles');
  }

  async upsertAccessRole(role: AccessRoleEntity): Promise<AccessRoleEntity> {
    return this.makeRequest('/api/access/roles', {
      method: 'POST',
      body: JSON.stringify(role),
    });
  }

  async deleteAccessRole(roleId: string): Promise<void> {
    await this.makeRequest(`/api/access/roles/${encodeURIComponent(roleId)}`, {
      method: 'DELETE',
    });
  }

  async listAccessGrants(userId?: string): Promise<AccessGrantEntity[]> {
    const endpoint = userId
      ? `/api/access/grants?userId=${encodeURIComponent(userId)}`
      : '/api/access/grants';
    return this.makeRequest(endpoint);
  }

  async upsertAccessGrant(grant: AccessGrantEntity): Promise<AccessGrantEntity> {
    return this.makeRequest('/api/access/grants', {
      method: 'POST',
      body: JSON.stringify(grant),
    });
  }

  async deleteAccessGrant(grantId: string): Promise<void> {
    await this.makeRequest(`/api/access/grants/${encodeURIComponent(grantId)}`, {
      method: 'DELETE',
    });
  }

  // Circles
  async listCircles(): Promise<CircleEntity[]> {
    return this.makeRequest('/api/circles');
  }

  async importCircles(circles: CircleEntity[]): Promise<void> {
    await this.makeRequest('/api/circles/import', {
      method: 'POST',
      body: JSON.stringify(circles),
    });
  }

  // Frameworks
  async listFrameworks(frameworkType?: FrameworkType, scopeCircleId?: string): Promise<FrameworkEntity[]> {
    const params = new URLSearchParams();
    if (frameworkType) params.set('frameworkType', frameworkType);
    if (scopeCircleId) params.set('scope', scopeCircleId);
    const query = params.toString();
    return this.makeRequest(`/api/frameworks${query ? `?${query}` : ''}`);
  }

  async getFrameworkById(id: string): Promise<FrameworkEntity | null> {
    return this.makeRequest(`/api/frameworks/${id}`);
  }

  async createFramework(input: Partial<FrameworkEntity>): Promise<FrameworkEntity> {
    return this.makeRequest('/api/frameworks', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async updateFramework(id: string, patch: Partial<FrameworkEntity>): Promise<FrameworkEntity | null> {
    return this.makeRequest(`/api/frameworks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  async deleteFramework(id: string): Promise<void> {
    await this.makeRequest(`/api/frameworks/${id}`, {
      method: 'DELETE',
    });
  }

  async importFrameworks(frameworks: FrameworkEntity[]): Promise<void> {
    await this.makeRequest('/api/frameworks/import', {
      method: 'POST',
      body: JSON.stringify(frameworks),
    });
  }

  // Votes
  async listVotes(opts?: { linkedTaskId?: string; ownerId?: string; kind?: VoteKind }): Promise<VoteEntity[]> {
    const params = new URLSearchParams();
    if (opts?.linkedTaskId) params.set('linkedTaskId', opts.linkedTaskId);
    if (opts?.ownerId) params.set('ownerId', opts.ownerId);
    if (opts?.kind) params.set('kind', opts.kind);
    const qs = params.toString();
    return this.makeRequest(`/api/votes${qs ? `?${qs}` : ''}`);
  }

  async getVoteById(id: string): Promise<VoteEntity | null> {
    return this.makeRequest(`/api/votes/${id}`);
  }

  async getVoteBySlug(slug: string): Promise<VoteEntity | null> {
    return this.makeRequest(`/api/votes/${slug}`);
  }

  async createVote(input: Partial<VoteEntity>): Promise<VoteEntity> {
    return this.makeRequest('/api/votes', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async updateVote(id: string, patch: Partial<VoteEntity>): Promise<VoteEntity | null> {
    return this.makeRequest(`/api/votes/${id}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  }

  async finalizeVote(id: string, outcome: VoteEntity['outcome']): Promise<VoteEntity | null> {
    return this.makeRequest(`/api/votes/${id}/finalize`, {
      method: 'POST',
      body: JSON.stringify(outcome),
    });
  }

  async deleteVote(id: string): Promise<void> {
    await this.makeRequest(`/api/votes/${id}`, { method: 'DELETE' });
  }

  async resetVote(id: string): Promise<VoteEntity | null> {
    return this.makeRequest(`/api/votes/${id}/reset`, {
      method: 'POST',
    });
  }

  async importVotes(items: VoteEntity[]): Promise<void> {
    await this.makeRequest('/api/votes/import', {
      method: 'POST',
      body: JSON.stringify(items),
    });
  }

  // Vote responses
  async listVoteResponses(
    voteId: string,
    moderatorToken?: string,
  ): Promise<VoteResponseEntity[]> {
    // A moderator token selects the collision-resistant `participantId`
    // projection used to merge the draft channel; the public call stays
    // alias-only and never receives a per-participant digest.
    const { responses } = await this.getVoteResults(voteId, moderatorToken);
    return responses;
  }

  /**
   * The results response also carries the persisted vote. Callers must base
   * security-relevant projections (notably the poker blind reveal) on this
   * server copy rather than on a vote read from the unauthenticated Yjs
   * `voteProposals` map, which any peer can forge.
   */
  async getVoteResults(
    voteId: string,
    moderatorToken?: string,
  ): Promise<{ vote: VoteEntity | null; responses: VoteResponseEntity[] }> {
    const headers: Record<string, string> = {};
    if (moderatorToken) headers['X-Moderator-Token'] = moderatorToken;
    const result = (await this.makeRequest(`/api/votes/${voteId}/results`, {
      headers,
    })) as { vote?: VoteEntity | null; responses?: VoteResponseEntity[] } | null;
    return {
      vote: result?.vote ?? null,
      responses: result?.responses ?? [],
    };
  }

  async createVoteResponse(voteId: string, response: Partial<VoteResponseEntity>): Promise<VoteResponseEntity> {
    return this.makeRequest(`/api/votes/${voteId}/responses`, {
      method: 'POST',
      body: JSON.stringify(response),
    });
  }

  async deleteVoteResponse(
    voteId: string,
    voterToken: string,
    proposalId: string | null,
    loopId: string | null = null,
  ): Promise<void> {
    const params = new URLSearchParams();
    if (proposalId) params.set('proposalId', proposalId);
    if (loopId) params.set('loopId', loopId);
    const query = params.toString();
    // The voter token is a bearer credential: send it as a header so it never
    // lands in access/proxy logs or browser history.
    await this.makeRequest(`/api/votes/${voteId}/responses${query ? `?${query}` : ''}`, {
      method: 'DELETE',
      headers: { 'X-Voter-Token': voterToken },
    });
  }

  async importVoteResponses(items: VoteResponseEntity[]): Promise<void> {
    await this.makeRequest('/api/vote-responses/import', {
      method: 'POST',
      body: JSON.stringify(items),
    });
  }

  // Ephemeral in-progress selections. Reads require the moderator capability;
  // the public page writes through the participant-authenticated endpoint.
  async listVoteDrafts(voteId: string, moderatorToken?: string): Promise<VoteDraftEntity[]> {
    const headers: Record<string, string> = {};
    if (moderatorToken) headers['X-Moderator-Token'] = moderatorToken;
    return this.makeRequest(`/api/votes/${voteId}/drafts`, { headers }).then(
      (result: { drafts?: VoteDraftEntity[] }) => result.drafts ?? [],
    );
  }

  // Ephemeral presence. A read requires the moderator capability; the write is
  // authenticated by the participant's voter token.
  async listVotePresence(
    voteId: string,
    moderatorToken?: string,
  ): Promise<VotePresenceEntity[]> {
    const headers: Record<string, string> = {};
    if (moderatorToken) headers['X-Moderator-Token'] = moderatorToken;
    return this.makeRequest(`/api/votes/${voteId}/presence`, { headers }).then(
      (result: { presence?: VotePresenceEntity[] }) => result.presence ?? [],
    );
  }

  // Comparative prioritization ballots
  async listVoteRankingSubmissions(
    voteId: string,
    ownerId?: string,
    moderatorToken?: string,
  ): Promise<VoteRankingSubmission[]> {
    const params = new URLSearchParams();
    const resolvedOwnerId = ownerId ?? (typeof localStorage !== 'undefined'
      ? localStorage.getItem('p3fo_user_id')
      : null);
    if (resolvedOwnerId) params.set('ownerId', resolvedOwnerId);
    // The facilitator credential is a bearer capability: send it as a header so
    // it never lands in access/proxy logs or browser history. Only the public
    // ownerId stays in the query.
    const headers: Record<string, string> = {};
    if (moderatorToken) headers['X-Moderator-Token'] = moderatorToken;
    const query = params.toString();
    const response = await this.makeRequest(
      `/api/votes/${voteId}/ranking-submissions${query ? `?${query}` : ''}`,
      { headers },
    ) as { submissions?: VoteRankingSubmission[] };
    return response.submissions || [];
  }

  async importVoteRankingSubmissions(
    items: VoteRankingSubmission[],
    replaceVoteIds?: string[],
  ): Promise<void> {
    // Ranking ballots can hold tens of thousands of comparisons, and the server
    // caps each request body at 10 MB. Send one request per vote so the server
    // can delete and re-insert that vote's ballots inside a single transaction.
    // Batched multi-vote requests would delete every vote's ballots up front and
    // then commit only the first batch, so a later failure would permanently
    // erase the ballots that the remaining batches were supposed to restore.
    const MAX_REQUEST_BYTES = 9 * 1024 * 1024; // stay under the server's 10 MB cap
    // Only a non-empty `replaceVoteIds` scopes a restore, matching the DB
    // clients and the documented contract: an empty array is a no-op and never
    // deletes ballots. The delete scope is exactly `replaceVoteIds`, which must
    // already cover every vote in the backup, including zero-ballot votes.
    const hasScope = Array.isArray(replaceVoteIds) && replaceVoteIds.length > 0;
    const scopeSet = hasScope ? new Set(replaceVoteIds) : null;

    // Serialize each ballot once and reuse the fragment for sizing and the body.
    const serializedByVote = new Map<string, string[]>();
    for (const item of items) {
      const list = serializedByVote.get(item.voteId) ?? [];
      list.push(JSON.stringify(item));
      serializedByVote.set(item.voteId, list);
    }

    // Build every mutating body up front so the whole restore can be
    // size-checked before any request is issued. Sizing uses UTF-8 bytes (not
    // JS string length) so non-ASCII ballots cannot slip past the server's
    // 10 MB body cap. `replaceVoteIds` is only included when the caller scoped
    // the restore; a bare `{ items }` body is a plain upsert.
    const encoder = new TextEncoder();
    const bodyByVote = new Map<string, string>();
    for (const [voteId, fragments] of serializedByVote) {
      const scope = scopeSet?.has(voteId)
        ? `,"replaceVoteIds":${JSON.stringify([voteId])}`
        : '';
      bodyByVote.set(voteId, `{"items":[${fragments.join(',')}]${scope}}`);
    }
    for (const [voteId, body] of bodyByVote) {
      const bytes = encoder.encode(body).length;
      if (bytes > MAX_REQUEST_BYTES) {
        throw new Error(
          `Ranking ballots for vote ${voteId} are ~${Math.ceil(bytes / (1024 * 1024))} MB, ` +
          `exceeding the ${Math.floor(MAX_REQUEST_BYTES / (1024 * 1024))} MB restore request limit. ` +
          'Nothing was deleted; split the vote or raise the server limit before restoring.',
        );
      }
    }

    const send = async (body: string): Promise<void> => {
      await this.makeRequest('/api/vote-ranking-submissions/import', {
        method: 'POST',
        body,
      });
    };

    // Restore votes that have ballots first, then clear the covered votes that
    // have none last. If a per-vote request fails, the zero-ballot votes still
    // hold their previous (if stale) ballots instead of being erased, so a
    // failed restore never destroys data; re-running it converges. Scoped to
    // the covered votes; never an unscoped delete, so unrelated votes are left
    // intact.
    for (const body of bodyByVote.values()) {
      await send(body);
    }

    if (scopeSet) {
      const zeroBallotVoteIds = Array.from(scopeSet).filter(id => !serializedByVote.has(id));
      if (zeroBallotVoteIds.length > 0) {
        await send(
          `{"items":[],"replaceVoteIds":${JSON.stringify(zeroBallotVoteIds)}}`,
        );
      }
    }
  }

  // Vote loops
  async listVoteLoops(voteId: string): Promise<VoteLoop[]> {
    return this.makeRequest(`/api/votes/${voteId}/loops`);
  }

  async createVoteLoop(voteId: string, loop: Partial<VoteLoop>): Promise<VoteLoop> {
    return this.makeRequest(`/api/votes/${voteId}/loops`, {
      method: 'POST',
      body: JSON.stringify(loop),
    });
  }

  async updateVoteLoop(loopId: string, patch: Partial<VoteLoop>): Promise<VoteLoop | null> {
    return this.makeRequest(`/api/votes/loops/${loopId}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  }

  async closeVoteLoop(loopId: string): Promise<VoteLoop | null> {
    return this.makeRequest(`/api/votes/loops/${loopId}/close`, {
      method: 'POST',
    });
  }

  async importVoteLoops(items: VoteLoop[]): Promise<void> {
    await this.makeRequest('/api/vote-loops/import', {
      method: 'POST',
      body: JSON.stringify(items),
    });
  }

  // Vote moderators
  async listVoteModerators(voteId: string): Promise<VoteModerator[]> {
    return this.makeRequest(`/api/votes/${voteId}/moderators`);
  }

  async addVoteModerator(voteId: string, input: { displayName: string; email?: string }): Promise<VoteModerator> {
    return this.makeRequest(`/api/votes/${voteId}/moderators`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async revokeVoteModerator(
    voteId: string,
    moderatorId: string,
    moderatorToken?: string,
  ): Promise<void> {
    // Revocation is a moderator-capability operation: the server verifies that
    // the presented token belongs to this vote before deactivating any link.
    const headers: Record<string, string> = {};
    if (moderatorToken) headers['X-Moderator-Token'] = moderatorToken;
    await this.makeRequest(`/api/votes/${voteId}/moderators/${moderatorId}`, {
      method: 'DELETE',
      headers,
    });
  }

  async resolveVoteModerator(token: string): Promise<{ vote: VoteEntity; moderator: VoteModerator } | null> {
    return this.makeRequest(`/api/votes/moderate/${token}`);
  }

  async importVoteModerators(items: VoteModerator[]): Promise<void> {
    await this.makeRequest('/api/vote-moderators/import', {
      method: 'POST',
      body: JSON.stringify(items),
    });
  }

  async importReminders(reminders: ReminderEntity[]): Promise<{ droppedReminderTaskLinks: number }> {
    const result = (await this.makeRequest('/api/reminders/import', {
      method: 'POST',
      body: JSON.stringify(reminders),
    })) as { droppedReminderTaskLinks?: number } | null;
    return { droppedReminderTaskLinks: result?.droppedReminderTaskLinks ?? 0 };
  }

  // Pomodoro sessions
  async listPomodoroSessions(userId?: string, since?: number): Promise<PomodoroSession[]> {
    const params = new URLSearchParams();
    if (userId) params.set('userId', userId);
    if (since) params.set('since', since.toString());
    const qs = params.toString();
    const result = await this.makeRequest(`/api/pomodoro-sessions${qs ? `?${qs}` : ''}`);
    if (Array.isArray(result)) return result;
    const wrapped = result as { data: PomodoroSession[] };
    return wrapped.data ?? [];
  }

  async createPomodoroSession(session: PomodoroSession): Promise<PomodoroSession & { warnings?: string[] }> {
    return this.makeRequest('/api/pomodoro-sessions', {
      method: 'POST',
      body: JSON.stringify(session),
    });
  }

  async importPomodoroSessions(sessions: PomodoroSession[]): Promise<void> {
    await this.makeRequest('/api/pomodoro-sessions/import', {
      method: 'POST',
      body: JSON.stringify(sessions),
    });
  }

  async deletePomodoroSession(id: string): Promise<void> {
    await this.makeRequest(`/api/pomodoro-sessions/${id}`, {
      method: 'DELETE',
    });
  }

  async clearAllPomodoroSessions(): Promise<void> {
    await this.makeRequest('/api/pomodoro-sessions/clear', {
      method: 'POST',
    });
  }

  async deletePomodoroSessionsByUser(userId: string): Promise<void> {
    await this.makeRequest(`/api/pomodoro-sessions/user/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    });
  }
}