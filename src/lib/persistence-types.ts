// Types for the persistence layer
// Matches the existing structures in useTasks, useUserSettings, useSettings, filter-storage, QoLIndexSurveyPage

// This module is reachable from the compiled server, which ships as ESM (Node
// resolves relative specifiers only with an explicit extension), so keep the
// `.js` suffix even though the sources are TypeScript.
import { PomodoroConfig, FocusModeConfig, PomodoroSession } from './pomodoro-types.js';
import { TravelerConfig } from './traveler-types.js';
import type { PokerConfig } from './poker.js';
import type { BudgetConfig } from './budget.js';
import type { ManualDrivingMetricsReport, SprintRetroContributionExport, SprintRetroContributionFields, SprintRetroStatus, SprintStateEntity, SprintWellbeingStatus, SprintOutcome } from './sprint-types.js';
import type { AccessGrantEntity, AccessRoleEntity } from './access/types.js';
import type { QliAggregate } from './qol-scoring.js';
import type { IndividualMetricsParams, IndividualMetricsResult } from './individual-metrics.js';
export type { SprintStateEntity, SprintRetroStatus, SprintRetroContributionExport, SprintWellbeingStatus } from './sprint-types.js';
export type { AccessGrantEntity, AccessRoleEntity } from './access/types.js';
export type { QliAggregate } from './qol-scoring.js';

export type { PomodoroConfig, FocusModeConfig, PomodoroSession } from './pomodoro-types.js';
export { DEFAULT_POMODORO_CONFIG, DEFAULT_FOCUS_MODE_CONFIG } from './pomodoro-types.js';
export type { TravelerConfig } from './traveler-types.js';
export { DEFAULT_TRAVELER_CONFIG } from './traveler-types.js';

export type TriageStatus = "Backlog" | "Ready" | "WIP" | "Blocked" | "Done" | "Dropped";

/**
 * Task categories are workspace settings (see `workspace-taxonomy.ts`), so
 * any non-empty name is valid here. `DEFAULT_CATEGORIES` seeds a workspace.
 */
export type Category = string;

export interface TaskTimer {
  startTime: number | null;
  elapsedTime: number;
  isRunning: boolean;
}

export interface TaskEntity {
  id: string;
  title: string;
  createdAt: string;
  triageStatus: TriageStatus | string;
  urgent: boolean;
  impact: boolean;
  majorIncident: boolean;
  sprintTarget: boolean;
  difficulty: number;
  timer: { startTime: number; endTime: number }[];
  category: Category | string;
  terminationDate: string | null;
  dueDate?: string | null;
  dueTime?: string | null;
  completedAt?: string | null;
  comment: string | null;
  durationInMinutes: number | null;
  priority: number | null;
  userId: string | null;
  parentId: string | null;
  roleId?: string | null;
  scopeCircleId?: string | null;
  children?: string[];
  updatedAt?: string | null;
  linkedVoteIds?: string[];
  blockedSince?: string | null;
  plannedDate?: string | null;
  plannedTime?: string | null;
  plannedPosition?: string | null;
  color?: string | null;
  recurrence?: string | null;
  seriesId?: string | null;
  occurrenceDate?: string | null;
  deletedAt?: string | null;
  /** Internal marker: legacy Done-recurrence row already reconciled. */
  doneRecurrenceReconciledAt?: string | null;
}

export interface MonthlyBalanceData {
  workload: number;
  hourlyBalance: number;
  hoursDone: number;
  vacationsHourlyBalance?: number;
  vacationsHourlyTaken?: number;
  isManual?: boolean;
  modifiedBy?: string;
}

export type ModuleId =
  | 'celebration'
  | 'dream'
  | 'plan'
  | 'program'
  | 'kanban'
  | 'focus'
  | 'timetable'
  | 'metrics'
  | 'settings'
  | 'voting'
  | 'dream.dream'
  | 'dream.storyboard'
  | 'dream.prioritization'
  | 'plan.circles'
  | 'plan.roles'
  | 'plan.tasks'
  | 'plan.salary'
  | 'program.calendar'
  | 'program.planner'
  | 'program.resources'
  | 'dream.intentionalFramework'
  | 'dream.collaborativeFramework'
  | 'pomodoro'
  | 'traveler'
  | 'tools'
  | 'timer';

/**
 * Group parents used to deactivate several modules at once.
 * A parent (e.g. "tools") is not a view itself: disabling it disables
 * every module mapped to it. Sub-view entries (dotted ids) keep their
 * textual parent as group (e.g. "plan.circles" → "plan").
 */
export const MODULE_GROUP_PARENT: Partial<Record<ModuleId, ModuleId>> = {
  timetable: 'tools',
  metrics: 'tools',
  voting: 'tools',
  pomodoro: 'timer',
  traveler: 'timer',
};

/**
 * True when the module is disabled directly or through its group parent
 * (single level: a child is off if it or its parent is in the list).
 */
export function isModuleEffectivelyDisabled(disabledModules: ModuleId[] | undefined, id: ModuleId): boolean {
  if (!disabledModules || disabledModules.length === 0) return false;
  if (disabledModules.includes(id)) return true;
  const parent = MODULE_GROUP_PARENT[id];
  return !!parent && disabledModules.includes(parent);
}

export interface AppSettingsEntity {
  splitTime: number;
  userWorkloadPercentage: number;
  weeksComputation: number;
  highImpactTaskGoal: number;
  failureRateGoal: number;
  qliGoal: number;
  newCapabilitiesGoal: number;
  vacationLimitMultiplier?: number;
  hourlyBalanceLimitUpper?: number;
  hourlyBalanceLimitLower?: number;
  hoursToBeDoneByDay?: number;
  timezone?: string;
  country?: string;
  region?: string;
  cardAgingBaseDays?: number;
  disabledModules?: ModuleId[];
  wipLimitPerUser?: number;
  pomodoroConfig?: PomodoroConfig;
  focusModeConfig?: FocusModeConfig;
  travelerConfig?: TravelerConfig;
  /**
   * The workspace's editable task categories, seeded from
   * `DEFAULT_CATEGORIES`. Absent on workspaces created before categories
   * became editable (readers fall back to the defaults).
   */
  categories?: string[];
  /**
   * Optional color associated with a category, keyed by preset color id or
   * free `#rrggbb`. A color without an entry keeps its default name.
   */
  colorLabels?: Record<string, string>;
}

export interface UserSettingsEntity {
  userId: string;
  username: string;
  logo: string;
  hasCompletedOnboarding: boolean;
  oidcSub?: string | null;
  oidcIssuer?: string | null;
  email?: string | null;
  emailVerified?: boolean;
  workload?: number;
  splitTime?: string;
  monthlyBalances?: Record<string, MonthlyBalanceData>;
  cardCompactness?: number;
  timezone?: string;
  weekStartDay?: 0 | 1;
  defaultPlanView?: 'week' | 'month';
  /** When true the new planner is the default Program layout. Kept separate
   *  from defaultPlanView so older bundles never receive an unknown view. */
  plannerDefault?: boolean;
  preferredWorkingDays?: number[] | Record<string, number>;
  trigram?: string;
  pomodoroConfig?: PomodoroConfig;
  focusModeConfig?: FocusModeConfig;
  travelerConfig?: TravelerConfig;
  nonActionPeriodHours?: number;
  drivingMetricsReports?: ManualDrivingMetricsReport[];
  /** Archived users keep their data but are hidden from active user lists. */
  archived?: boolean;
  /** Whether the user has completed or skipped the product tour. */
  hasSeenProductTour?: boolean;
  /** Version of the product tour the user has seen; lets a newer tour re-run. */
  productTourVersion?: number;
}

export interface QolSurveyResponseEntity {
  // This will be the JSON object from the QoL survey
  [key: string]: unknown;
}

export interface FilterStateEntity {
  showUrgent: boolean;
  showImpact: boolean;
  showMajorIncident: boolean;
  showSprintTarget: boolean;
  status: TriageStatus[];
  showDone?: boolean;
  searchText?: string;
  difficulty: number[];
  category: Category[];
}

export interface StorageMetadata {
  mode: 'browser-json' | 'server-sql';
  backend: 'local' | 'sqlite' | 'postgres';
  version: string;
}

export interface PersistenceAdapter {
  /** Which storage backend this adapter talks to. Server mode is authoritative for sprints. */
  readonly mode: 'browser' | 'http';
  // Tasks
  listTasks(userId?: string, excludeStatuses?: string[]): Promise<TaskEntity[]>;
  getTaskById(id: string): Promise<TaskEntity | null>;
  createTask(input: Partial<TaskEntity>): Promise<TaskEntity>;
  /** Create several tasks in one persistence round-trip where the backend supports it. */
  createTasks(tasks: TaskEntity[]): Promise<TaskEntity[]>;
  /** Update several complete tasks in one persistence round-trip where the backend supports it. */
  bulkUpdateTasks(tasks: TaskEntity[]): Promise<void>;
  updateTask(id: string, patch: Partial<TaskEntity>): Promise<TaskEntity>;
  deleteTask(id: string): Promise<void>;
  bulkUpdateTaskPriorities(items: { id: string; priority: number | undefined }[]): Promise<void>;
  bulkUpdateSprintTargets(items: { id: string; sprintTarget: boolean }[]): Promise<void>;
  clearAllTasks(): Promise<void>;
  importTasks(tasks: TaskEntity[]): Promise<void>;

  // User settings
  getUserSettings(userId: string): Promise<UserSettingsEntity | null>;
  updateUserSettings(userId: string, patch: Partial<UserSettingsEntity>): Promise<UserSettingsEntity>;
  listUsers(): Promise<UserSettingsEntity[]>;
  migrateUser(oldUserId: string, newUserId: string): Promise<void>;
  deleteUser(userId: string): Promise<void>;
  clearAllUsers(): Promise<void>;

  // App settings
  getAppSettings(): Promise<AppSettingsEntity>;
  updateAppSettings(patch: Partial<AppSettingsEntity>): Promise<AppSettingsEntity>;

  // Person-level metrics (forecast / hourly balance across readable scopes)
  getIndividualMetrics(params: IndividualMetricsParams): Promise<IndividualMetricsResult>;

  // QoL survey
  getQolSurveyResponse(userId: string): Promise<QolSurveyResponseEntity | null>;
  saveQolSurveyResponse(userId: string, data: QolSurveyResponseEntity): Promise<void>;
  getAllQolSurveyResponses(): Promise<Record<string, QolSurveyResponseEntity>>;
  /**
   * Aggregate QLI for the metrics card. Optional so existing adapters/mocks that
   * only expose the raw responses keep compiling; callers fall back to computing
   * the aggregate from `getAllQolSurveyResponses`.
   */
  getQolSurveyAggregate?(): Promise<QliAggregate | null>;

  // Filters
  getFilters(): Promise<FilterStateEntity | null>;
  saveFilters(data: FilterStateEntity): Promise<void>;
  clearFilters(): Promise<void>;

  // Metadata
  getMetadata(): Promise<StorageMetadata>;

  // Fertilization Board
  getFertilizationBoardState(scopeCircleId?: string): Promise<FertilizationBoardEntity | null>;
  updateFertilizationBoardState(state: FertilizationBoardEntity, scopeCircleId?: string): Promise<void>;

  // Dream Board
  getDreamBoardState(scopeCircleId?: string): Promise<DreamBoardEntity | null>;
  updateDreamBoardState(state: DreamBoardEntity, scopeCircleId?: string): Promise<void>;

  // Board snapshots (content history for the Dream and Fertilization boards)
  listBoardSnapshots(boardType: BoardSnapshotType, scopeCircleId?: string): Promise<BoardSnapshotSummary[]>;
  getBoardSnapshot(id: string): Promise<BoardSnapshot | null>;
  /** Full snapshot content for one board type and scope, newest first. */
  getBoardSnapshots(boardType: BoardSnapshotType, scopeCircleId?: string): Promise<BoardSnapshot[]>;
  /**
   * Whether the backend honors per-snapshot `scopeCircleId` and `replaceScopes`
   * during import. Absent means the backend is always compatible (browser
   * adapter); server adapters must probe the server capability.
   */
  supportsScopedSnapshotImport?(): Promise<boolean>;
  createBoardSnapshot(input: CreateBoardSnapshotInput): Promise<BoardSnapshotSummary>;
  renameBoardSnapshot(id: string, title: string): Promise<void>;
  deleteBoardSnapshot(id: string): Promise<void>;
  /**
   * Backup restore: replaces one board type, preserving provided ids/timestamps.
   * When `options.replaceScopes` is provided it lists exactly the scopes whose
   * stored history is replaced (an empty list appends without deleting). Without
   * it, only scopes present in `snapshots` are replaced (legacy
   * single-scope/payload behavior).
   */
  importBoardSnapshots(
    boardType: BoardSnapshotType,
    snapshots: BoardSnapshot[],
    options?: { replaceScopes?: string[] },
  ): Promise<void>;
  /**
   * Stage a snapshot import batch for an atomic multi-request restore. Batches
   * are accumulated server-side without touching stored history; nothing is
   * replaced until `commitBoardSnapshotImportSession` runs in one transaction.
   */
  createBoardSnapshotImportSession?(): Promise<string>;
  stageBoardSnapshotImportBatch?(
    sessionId: string,
    boardType: BoardSnapshotType,
    snapshots: BoardSnapshot[],
    options?: { replaceScopes?: string[] },
  ): Promise<void>;
  commitBoardSnapshotImportSession?(sessionId: string): Promise<void>;
  abortBoardSnapshotImportSession?(sessionId: string): Promise<void>;

  // Salary Board (transparent salary system)
  getSalaryBoardState(scopeCircleId?: string): Promise<SalaryBoardEntity | null>;
  updateSalaryBoardState(state: SalaryBoardEntity, scopeCircleId?: string): Promise<void>;

  // Sprint ceremony
  getSprintState(scopeCircleId?: string): Promise<SprintStateEntity | null>;
  updateSprintState(
    state: SprintStateEntity,
    options?: { baseUpdatedAt?: string; force?: boolean },
  ): Promise<void>;
  closeSprint(sprintId: string, outcomes: Record<string, SprintOutcome>, timeZone?: string, scopeCircleId?: string): Promise<SprintStateEntity>;
  startSprint(sprintId: string, taskIds?: string[], timeZone?: string, scopeCircleId?: string): Promise<SprintStateEntity>;
  /** Reverse a close so the sprint can be closed again (e.g. to recapture WHO-5). */
  reopenSprint(sprintId: string, timeZone?: string, scopeCircleId?: string): Promise<SprintStateEntity>;

  // Sprint well-being (anonymous, one response per user per sprint)
  getSprintWellbeing(sprintId: string, userId: string, scopeCircleId?: string): Promise<SprintWellbeingStatus>;
  submitSprintWellbeing(sprintId: string, userId: string, answers: number[], scopeCircleId?: string): Promise<SprintWellbeingStatus>;

  // Per-user attributed retrospective contributions (revealed at close)
  getSprintRetro(sprintId: string, userId: string, scopeCircleId?: string): Promise<SprintRetroStatus>;
  submitSprintRetro(
    sprintId: string,
    userId: string,
    fields: SprintRetroContributionFields,
    scopeCircleId?: string,
  ): Promise<SprintRetroStatus>;

  // Backup: every stored retro contribution for a scope, and its restore.
  getAllSprintRetroContributions(scopeCircleId?: string): Promise<SprintRetroContributionExport[]>;
  importSprintRetroContributions(
    records: SprintRetroContributionExport[],
    scopeCircleId?: string,
  ): Promise<void>;

  // Reminders
  listReminders(userId?: string): Promise<ReminderEntity[]>;
  getReminderById(id: string): Promise<ReminderEntity | null>;
  createReminder(input: Partial<ReminderEntity>): Promise<ReminderEntity>;
  updateReminder(id: string, patch: Partial<ReminderEntity>): Promise<ReminderEntity>;
  deleteReminder(id: string): Promise<void>;
  deleteRemindersByTaskId(taskId: string): Promise<void>;
  clearAllReminders(): Promise<void>;
  /**
   * Restore reminders. Reminders whose `taskId` no longer exists are kept with
   * the dangling link removed; the returned count lets the restore warn the
   * operator about the dropped links.
   */
  importReminders(reminders: ReminderEntity[]): Promise<{ droppedReminderTaskLinks: number }>;

  // System
  clearAllData(): Promise<void>;

  // Access control
  listAccessRoles(): Promise<AccessRoleEntity[]>;
  upsertAccessRole(role: AccessRoleEntity): Promise<AccessRoleEntity>;
  deleteAccessRole(roleId: string): Promise<void>;
  listAccessGrants(userId?: string): Promise<AccessGrantEntity[]>;
  upsertAccessGrant(grant: AccessGrantEntity): Promise<AccessGrantEntity>;
  deleteAccessGrant(grantId: string): Promise<void>;

  // Circles
  listCircles(): Promise<CircleEntity[]>;
  importCircles(circles: CircleEntity[]): Promise<void>;

  // Frameworks
  listFrameworks(frameworkType?: FrameworkType, scopeCircleId?: string): Promise<FrameworkEntity[]>;
  getFrameworkById(id: string): Promise<FrameworkEntity | null>;
  createFramework(input: Partial<FrameworkEntity>): Promise<FrameworkEntity>;
  updateFramework(id: string, patch: Partial<FrameworkEntity>): Promise<FrameworkEntity | null>;
  deleteFramework(id: string): Promise<void>;
  importFrameworks(frameworks: FrameworkEntity[]): Promise<void>;

  // Votes
  listVotes(opts?: { linkedTaskId?: string; ownerId?: string; kind?: VoteKind }): Promise<VoteEntity[]>;
  getVoteById(id: string): Promise<VoteEntity | null>;
  getVoteBySlug(slug: string): Promise<VoteEntity | null>;
  createVote(input: Partial<VoteEntity>): Promise<VoteEntity>;
  updateVote(id: string, patch: Partial<VoteEntity>): Promise<VoteEntity | null>;
  finalizeVote(id: string, outcome: VoteEntity['outcome']): Promise<VoteEntity | null>;
  deleteVote(id: string): Promise<void>;
  resetVote(id: string): Promise<VoteEntity | null>;
  importVotes(items: VoteEntity[]): Promise<void>;

  // Vote responses
  listVoteResponses(voteId: string, moderatorToken?: string): Promise<VoteResponseEntity[]>;
  /**
   * Responses plus the persisted vote they belong to, in one round-trip. The
   * unauthenticated Yjs `voteProposals` map is client-writable, so a security
   * decision (e.g. whether a poker round is still blind) must read the vote from
   * this authoritative copy, not from the shared projection.
   */
  getVoteResults?(voteId: string, moderatorToken?: string): Promise<{
    vote: VoteEntity | null;
    responses: VoteResponseEntity[];
  }>;
  createVoteResponse?(voteId: string, response: Partial<VoteResponseEntity>): Promise<VoteResponseEntity>;
  deleteVoteResponse?(voteId: string, voterToken: string, proposalId: string | null, loopId?: string | null): Promise<void>;
  importVoteResponses(items: VoteResponseEntity[]): Promise<void>;

  // Ephemeral in-progress selections (non-comparative modes). Read-only here:
  // the public page writes through the participant-authenticated endpoints, and
  // a read requires the moderator capability.
  listVoteDrafts(voteId: string, moderatorToken?: string): Promise<VoteDraftEntity[]>;

  // Ephemeral presence: who has the public page open, whether or not they have
  // touched a ballot. Read-only here for the same reason.
  listVotePresence(voteId: string, moderatorToken?: string): Promise<VotePresenceEntity[]>;

  // Comparative prioritization ballots
  listVoteRankingSubmissions(
    voteId: string,
    ownerId?: string,
    moderatorToken?: string,
  ): Promise<VoteRankingSubmission[]>;
  /**
   * Import ballots. When `replaceVoteIds` is provided, the stored ballots for
   * those votes are replaced (rows absent from `items` are deleted) instead of
   * merged. When omitted, the import is a plain upsert. `replaceVoteIds` should
   * cover every vote the backup represents, including votes with zero ballots,
   * so a restore cannot leave stale ballots behind. An empty array is a no-op
   * and never clears unrelated votes. In-progress drafts are never deleted by a
   * replacement, because a redacted backup cannot contain them.
   */
  importVoteRankingSubmissions(
    items: VoteRankingSubmission[],
    replaceVoteIds?: string[],
  ): Promise<void>;

  // Vote loops (CONSENT_LOOP)
  listVoteLoops(voteId: string): Promise<VoteLoop[]>;
  createVoteLoop(voteId: string, loop: Partial<VoteLoop>): Promise<VoteLoop>;
  updateVoteLoop(loopId: string, patch: Partial<VoteLoop>): Promise<VoteLoop | null>;
  closeVoteLoop(loopId: string): Promise<VoteLoop | null>;
  importVoteLoops(items: VoteLoop[]): Promise<void>;

  // Vote moderators
  listVoteModerators(voteId: string): Promise<VoteModerator[]>;
  addVoteModerator(voteId: string, input: { displayName: string; email?: string }): Promise<VoteModerator>;
  revokeVoteModerator(voteId: string, moderatorId: string, moderatorToken?: string): Promise<void>;
  resolveVoteModerator(token: string): Promise<{ vote: VoteEntity; moderator: VoteModerator } | null>;
  importVoteModerators(items: VoteModerator[]): Promise<void>;

  // Pomodoro sessions
  listPomodoroSessions(userId?: string, since?: number): Promise<PomodoroSession[]>;
  createPomodoroSession(session: PomodoroSession): Promise<PomodoroSession & { warnings?: string[] }>;
  importPomodoroSessions(sessions: PomodoroSession[]): Promise<void>;
  deletePomodoroSession(id: string): Promise<void>;
  clearAllPomodoroSessions(): Promise<void>;
  deletePomodoroSessionsByUser(userId: string): Promise<void>;
}

export type FactTag = 'A' | 'N' | 'K' | 'P';

export interface CardComment {
  id: string;
  content: string;
  /** Internal owner, retained for anonymous comments so the author can edit/delete. */
  authorId: string | null;
  /** When true the author is hidden in the UI while ownership is preserved. */
  isAnonymous?: boolean;
  createdAt: number;
  updatedAt?: number;
}

export interface FertilizationCard {
  id: string;
  columnId: string;
  content: string;
  /**
   * Displayed author of the card. Anonymous cards keep this null so older
   * clients (which only know `authorId`) render them anonymously; visibility
   * is governed by `isAnonymous` (and legacy `authorId === null` cards stay
   * anonymous).
   */
  authorId: string | null;
  /** When true, the author is hidden in the UI. */
  isAnonymous?: boolean;
  /**
   * Internal owner of an anonymous card, used only for edit/delete/drag
   * rights so authorship survives without exposing it to older readers.
   */
  ownerId?: string | null;
  votes: Record<string, number>;
  offlineVotes: Record<string, number>;
  isRevealed: boolean;
  linkedCardIds?: string[];
  promotedTaskId?: string | null;
  factTag?: FactTag;
  pinnedAt?: number | null;
  comments?: CardComment[];
}

export interface DreamCard extends FertilizationCard {
  timeFrame: TimeFrame;
}

export interface FertilizationColumn {
  id: string;
  title: string;
  color: string; // For UI styling
  isLocked: boolean;
  votingMode?: VotingMode; // Per-column override; falls back to board-level
  votingPhase?: VotingPhase; // Per-column override; falls back to board-level
  maxPointsPerUser?: number; // Per-column budget for POINTS mode
  mjLabels?: Record<number, string>; // Per-column override for Majority Judgment grade labels
}

export type DreamColumn = FertilizationColumn;

/**
 * A group of two or more board cards that render as a single column item.
 *
 * Groups are a client-side presentation concern persisted alongside the board
 * JSON blob. `columnId` is the *display* column the group belongs to, which for
 * the Dream board may be a time-frame column while its member cards keep their
 * native category (their `timeFrame` is updated to match). `position` is a
 * fallback insertion index used only when none of a group's members appear in
 * the rendered column (for example when filters hide every member).
 */
export interface CardGroup {
  id: string;
  cardIds: string[];
  columnId: string;
  position: number;
  pinnedAt?: number | null;
}

export type TimeFrame = '3mo' | '6mo' | '1y' | '2y' | '4y';
export type VotingMode = 'THUMBS_UP' | 'THUMBS_UD_NEUTRAL' | 'POINTS' | 'MAJORITY_JUDGMENT';
export type VotingPhase = 'IDLE' | 'VOTING' | 'REVEALED';

export type VoteMode =
  | VotingMode
  | 'ATTENDANCE'
  | 'CONSENT_LOOP'
  | 'COMPARATIVE_PRIORITIZATION'
  | 'SCHEDULING'
  | 'POKER_PLANNING';

/**
 * The runtime list of `VoteMode` values. It lives beside the type so adding a
 * mode means touching one place: server validation (`isVoteMode`) and the mode
 * selector both read this list, so a UI mode the server rejects cannot slip in.
 */
export const VOTE_MODES: readonly VoteMode[] = [
  'THUMBS_UP',
  'THUMBS_UD_NEUTRAL',
  'POINTS',
  'MAJORITY_JUDGMENT',
  'ATTENDANCE',
  'CONSENT_LOOP',
  'COMPARATIVE_PRIORITIZATION',
  'SCHEDULING',
  'POKER_PLANNING',
];

/**
 * Modes whose ballot is not a per-proposal multi-select, so `multipleChoiceVote`
 * must not be persisted for them. The editor's save path and the toggle
 * visibility both read this predicate; keeping the list here stops a mode from
 * being added to one copy and not the other (which would persist a flag the UI
 * hides, or hide a flag the vote actually uses).
 */
const MODES_WITHOUT_MULTIPLE_CHOICE: ReadonlySet<VoteMode> = new Set<VoteMode>([
  'POINTS',
  'CONSENT_LOOP',
  'COMPARATIVE_PRIORITIZATION',
  'ATTENDANCE',
  'SCHEDULING',
  'POKER_PLANNING',
]);

export function votingModeSupportsMultipleChoice(mode: VoteMode): boolean {
  return !MODES_WITHOUT_MULTIPLE_CHOICE.has(mode);
}

export type RankingEngine = 'bt-k2' | 'bt-k4';
export type VoteKind = 'consultation' | 'decision';
export type VotePhase = 'IDLE' | 'OPEN' | 'CLOSED' | 'FINALIZED';

export interface SchedulingTimeSlot {
  startAt: string;
  endAt: string;
}

export interface VoteProposal {
  id: string;
  content: string;
  description?: string;
  infoUrl?: string;
  position: number;
  active: boolean;
  /** Candidate slot for SCHEDULING votes. */
  timeSlot?: SchedulingTimeSlot;
}

export interface AttendanceQuestion {
  id: string;
  prompt: string;
  type: 'text' | 'choice';
  options?: string[];
  required?: boolean;
}

export interface AttendanceConfig {
  /** ISO timestamp for the event start. */
  eventStartAt?: string;
  /** ISO timestamp for the event end. */
  eventEndAt?: string;
  location?: string;
  coverImageUrl?: string;
  infoUrl?: string;
  /** Show the "choose a display name" welcome modal on non-anonymous votes. */
  welcomeModal?: boolean;
  askEmail?: boolean;
  allowPartySize?: boolean;
  maxPartySize?: number;
  allowHiddenAttendance?: boolean;
  /** Maximum total party size for "going" RSVPs; 0/undefined = unlimited. */
  maxAttendees?: number;
  customQuestions?: AttendanceQuestion[];
}

export interface AttendanceResponseData {
  displayName?: string;
  email?: string;
  partySize?: number;
  visibility?: 'public' | 'hidden';
  /** Server-generated token for the private RSVP removal link. */
  removalToken?: string;
  answers?: Record<string, string>;
}

export interface SchedulingConfig {
  /** Whether participants pick time slots within a day or whole days. Default: 'time'. */
  unit?: 'time' | 'day';
  /** IANA time zone the candidate slots are generated in. */
  timeZone: string;
  /** Slot granularity in minutes. One of 15, 30 or 60. */
  granularityMinutes: number;
  /** Meeting length in minutes; a multiple of the granularity. */
  durationMinutes: number;
  /** Local calendar dates (YYYY-MM-DD). */
  dates: string[];
  /** Earliest local time of a candidate slot (HH:mm). */
  dayStart: string;
  /** Latest local time a candidate slot may end (HH:mm). */
  dayEnd: string;
  /** Let voters answer "if needed" (value 0). */
  allowIfNeeded?: boolean;
  /** Hard cap on generated candidate slots. */
  maxSlots?: number;
}

export interface VoteConfig {
  mode: VoteMode;
  kind: VoteKind;
  phase: VotePhase;
  allowMultiple?: boolean;
  maxPointsPerUser?: number;
  /** Spending variation for POINTS votes: flexible points or fixed notes. */
  budget?: BudgetConfig;
  mjLabels?: Record<number, string>;
  isAnonymous?: boolean;
  allowFreeText?: boolean;
  requireObjectionComment?: boolean;
  allowAudienceProposals?: boolean;
  showResultsBeforeClose?: boolean;
  allowVoteChangeUntilClose?: boolean;
  multipleChoiceVote?: boolean;
  isHiddenFromHome?: boolean;
  openAt?: string;
  closeAt?: string;
  /** Comparative prioritization ballot engine. Default: 'bt-k4'. */
  rankingEngine?: RankingEngine;
  /** Preserve collective ties instead of requiring a moderator tie-break. Default: true. */
  allowTies?: boolean;
  /** Event RSVP settings for ATTENDANCE votes. */
  attendance?: AttendanceConfig;
  /** Candidate slot settings for SCHEDULING votes. */
  scheduling?: SchedulingConfig;
  /** Card deck and reveal state for POKER_PLANNING votes. */
  poker?: PokerConfig;
}

export interface VoteRankingComparison {
  a: string;
  b: string;
  winner: string;
}

export interface VoteRankingCoverage {
  coveredPairs: number;
  totalPairs: number;
  percent: number;
}

export interface VoteRankingBallot {
  itemIds: string[];
  comparisons: VoteRankingComparison[];
  batchCount: number;
  coverage: VoteRankingCoverage;
  confidencePercent: number;
  stopReason: string | null;
  engine: RankingEngine;
  engineVersion: string;
  /**
   * Optional free-text comment from the voter, when the vote allows it.
   * Stored inside the ballot payload so no separate column is needed.
   */
  comment?: string | null;
}

export interface VoteRankingGroup {
  rank: number;
  proposalIds: string[];
  score: number;
}

export interface VoteRankingResult {
  groups: VoteRankingGroup[];
  method: 'weighted-partial-ranking-bt';
  engine: RankingEngine;
  participantCount: number;
  coverage: { mean: number; min: number; max: number };
  condorcetWinnerId: string | null;
  hasMajorityCycle: boolean;
}

export interface VoteRankingSubmission {
  id: string;
  voteId: string;
  voterToken: string;
  userId: string | null;
  displayName: string | null;
  /** Latest progress; used by the facilitator panel. */
  draft: VoteRankingBallot | null;
  /** Last explicitly submitted ballot; the only payload used for aggregation. */
  submitted: VoteRankingBallot | null;
  draftUpdatedAt: string | null;
  submittedAt: string | null;
  lastSeenAt: string;
}

export interface VoteEntity {
  id: string;
  slug: string;
  title: string;
  description?: string;
  ownerId: string;
  proposals: VoteProposal[];
  config: VoteConfig;
  outcome?: {
    winningProposalId: string | null;
    winningLoopId?: string | null;
    summary: string;
    finalizedAt: string;
    finalizedByUserId: string;
    signature?: string;
    ranking?: VoteRankingResult;
  };
  moderationTokens?: VoteModerator[];
  createdAt: string;
  updatedAt: string;
  linkedTaskId?: string;
  scopeCircleId?: string | null;
}

export interface VoteResponseEntity {
  id: string;
  voteId: string;
  proposalId: string | null;
  loopId?: string;
  userId: string | null;
  voterToken: string;
  /**
   * Non-credential pseudonym used when a response is published in the shared
   * Yjs document. The shared copy blanks `voterToken` and carries this instead.
   */
  voterAlias?: string;
  /**
   * Vote-scoped, one-way participant digest (server-derived). Only returned to
   * a moderator-authenticated reader, where it is the collision-resistant join
   * key for the in-progress draft channel. Never a credential and never exposed
   * on the public results route.
   */
  participantId?: string;
  value: number;
  comment?: string;
  submittedAt: string;
  /** Event RSVP metadata for ATTENDANCE votes. */
  attendeeData?: AttendanceResponseData;
}

export interface VoteDraftEntity {
  voteId: string;
  /** Stable, non-credential pseudonym (`voterAlias`); never the raw token. */
  voterAlias: string;
  /**
   * Vote-scoped, one-way participant digest (server-derived). The moderator-only
   * draft channel joins these to submitted responses instead of the short
   * public alias, which can be brute-forced into a collision.
   */
  participantId?: string;
  /** Local selections keyed by proposal id. */
  values: Record<string, number>;
  /**
   * Display name the participant chose for a non-anonymous vote, carried on the
   * moderator-only draft channel so the live participant matrix can name someone
   * who has not submitted yet. Never public: drafts are read only through the
   * moderator capability.
   */
  displayName?: string;
  updatedAt: string;
  /** Per-tab writer id so one tab cannot delete another tab's draft. */
  publisherId?: string;
}

export interface VotePresenceEntity {
  voteId: string;
  /** Stable, non-credential pseudonym (`voterAlias`); never the raw token. */
  voterAlias: string;
  /**
   * Vote-scoped, one-way participant digest (server-derived). The moderator-only
   * presence channel dedupes on this rather than the short public alias, which a
   * participant can brute-force into a collision.
   */
  participantId?: string;
  /**
   * Display name for a non-anonymous vote, carried only on the
   * moderator-authenticated presence channel so a participant who opened the
   * page but has not submitted yet is named instead of shown as their alias.
   * Never present for anonymous votes.
   */
  displayName?: string;
  joinedAt: string;
  lastSeenAt: string;
}

export interface VoteLoop {
  id: string;
  voteId: string;
  proposalId: string;
  roundNumber: number;
  proposalContent: string;
  openedAt: string;
  closedAt?: string;
  openedByUserId: string;
}

export interface VoteModerator {
  id: string;
  voteId: string;
  userId?: string;
  displayName: string;
  email?: string;
  token: string;
  addedByUserId: string;
  addedAt: string;
  active: boolean;
  lastSeenAt?: string;
}

export interface FertilizationBoardEntity {
  scopeCircleId?: string | null;
  moderatorId: string | null;
  isSessionActive: boolean;
  columns: FertilizationColumn[];
  columnOrder?: string[];
  cards: FertilizationCard[];
  groups?: CardGroup[];
  timer: {
    isRunning: boolean;
    startTime: number | null;
    duration: number;
  } | null;
  hiddenEdition: boolean;
  votingMode: VotingMode;
  votingPhase: VotingPhase;
  maxPointsPerUser?: number;
  mjLabels?: Record<number, string>;
  areCursorsVisible?: boolean;
  showAllLinks?: boolean;
  showOfflineVotesPanel?: boolean;
}

export interface DreamBoardEntity {
  scopeCircleId?: string | null;
  moderatorId: string | null;
  isSessionActive: boolean;
  columns: DreamColumn[];
  columnOrder?: string[];
  cards: DreamCard[];
  groups?: CardGroup[];
  timer: {
    isRunning: boolean;
    startTime: number | null;
    duration: number;
  } | null;
  hiddenEdition: boolean;
  votingMode: VotingMode;
  votingPhase: VotingPhase;
  maxPointsPerUser?: number;
  isTimelineExpanded: boolean;
  timeSortDirection: 'nearest' | 'farthest';
  areCursorsVisible?: boolean;
  showAllLinks?: boolean;
  mjLabels?: Record<number, string>;
  showOfflineVotesPanel?: boolean;
}

export type BoardSnapshotType = 'dream' | 'fertilization';
export type BoardSnapshotTrigger = 'manual' | 'before-restart' | 'before-restore';

export interface DreamSnapshotContent {
  columns: DreamColumn[];
  columnOrder?: string[];
  cards: DreamCard[];
  groups: CardGroup[];
  hiddenEdition: boolean;
  votingMode: VotingMode;
  votingPhase: VotingPhase;
  maxPointsPerUser?: number;
  isTimelineExpanded: boolean;
  timeSortDirection: 'nearest' | 'farthest';
  showAllLinks?: boolean;
  showOfflineVotesPanel?: boolean;
  mjLabels?: Record<number, string>;
}

export interface FertilizationSnapshotContent {
  columns: FertilizationColumn[];
  columnOrder?: string[];
  cards: FertilizationCard[];
  groups: CardGroup[];
  hiddenEdition: boolean;
  votingMode: VotingMode;
  votingPhase: VotingPhase;
  maxPointsPerUser?: number;
  showAllLinks?: boolean;
  showOfflineVotesPanel?: boolean;
  mjLabels?: Record<number, string>;
}

export interface BoardSnapshotSummary {
  id: string;
  boardType: BoardSnapshotType;
  title: string;
  /** ISO timestamp; server-assigned in server mode. Authoritative for ordering. */
  createdAt: string;
  /** Informational only; never used for authorization. */
  createdBy: string | null;
  createdByLabel: string | null;
  trigger: BoardSnapshotTrigger;
  schemaVersion: number;
  cardCount: number;
  groupCount: number;
  sizeBytes: number;
  scopeCircleId?: string | null;
}

export type BoardSnapshot =
  | (BoardSnapshotSummary & { boardType: 'dream'; content: DreamSnapshotContent })
  | (BoardSnapshotSummary & { boardType: 'fertilization'; content: FertilizationSnapshotContent });

export interface CreateBoardSnapshotInput {
  boardType: BoardSnapshotType;
  title: string;
  createdBy: string | null;
  createdByLabel: string | null;
  trigger: BoardSnapshotTrigger;
  schemaVersion: number;
  content: DreamSnapshotContent | FertilizationSnapshotContent;
  scopeCircleId?: string | null;
}

// Salary System (transparent salary calculator)
// Transparent salary system with fully configurable dimensions/levels
// so it can be tailored to any client.

export interface SalaryDimension {
  id: string;
  name: string;
  /** Monetary step added to base salary per level (CHF/month at 100%). */
  stepValue: number;
  /** Maximum level reachable for this dimension (0..maxLevel). */
  maxLevel: number;
  /** Optional human-readable description per level (index 0..maxLevel). */
  levelDescriptions?: string[];
  /** Whether this dimension contributes additively to the base salary (default true).
   *  When false, the dimension is stored for information only and does not affect the computed salary. */
  affectsSalary?: boolean;
  /** Optional color used in the UI to distinguish the dimension. */
  color?: string;
}

export interface SalaryEmployeeLevel {
  dimensionId: string;
  level: number;
}

export interface SalaryEmployee {
  id: string;
  name: string;
  /** Workload percentage, 0..100 (e.g. 40, 80, 100). */
  workload: number;
  /** Age in years (drives age-bracket increases). */
  age: number;
  /** Years of seniority (drives seniority compounding). */
  seniority: number;
  /** Per-dimension level picks. Missing entries default to level 0. */
  levels: SalaryEmployeeLevel[];
  /** Optional row highlight color (light hex) used in the salary grid. */
  color?: string;
  /** Optional employer-paid complements added on top of the formula salary
   *  (e.g. 13th salary top-up, bonus, transport, etc.). Each has a label and
   *  a monthly amount in CHF. */
  employerAdjustments?: EmployerAdjustment[];
  /** Free-form comment/note. */
  comment?: string;
  /** Internal: temporarily hidden in team simulator (not persisted). */
  _simHidden?: boolean;
}

export type EmployerAdjustmentFrequency = 'monthly' | 'semesterly' | 'annually';

export interface EmployerAdjustment {
  id: string;
  label: string;
  /** Amount per frequency period (CHF). */
  amount: number;
  /** How often the amount is paid. Monthly amounts are added as-is to the
   *  monthly gross. Semesterly is divided by 6, annually by 12 to get the
   *  monthly equivalent. */
  frequency: EmployerAdjustmentFrequency;
}

export interface SalaryConfig {
  /** Reference minimum hourly wage (CHF/h). */
  indexHourlyWage: number;
  /** Reference weekly hours (e.g. 40). */
  hoursPerWeek: number;
  /** Weeks per month divisor (golden standard uses 4.33333333333333). */
  weeksPerMonth: number;
  /** Annual seniority raise applied as a compounding factor (e.g. 0.01 = 1%/year). */
  seniorityIncrease: number;
  /** Age-bracket raise applied as a compounding factor (e.g. 0.05 = 5%).
   *  Triggered when the employee crosses each threshold in `ageBrackets`. */
  ageIncrease: number;
  /** Age thresholds that trigger an `ageIncrease` step (e.g. [25,35,45,55,65]). */
  ageBrackets: number[];
  /** Social charges rate deducted from gross to obtain net (e.g. 0.1202). */
  socialChargesRate: number;
  /** Whether a 13th salary is included (affects monthly = annual/13 vs /12). */
  include13thSalary: boolean;
  /** Hours per day and days per week used for hourly-rate derivation (golden standard: 8h x 5d). */
  hoursPerDay: number;
  daysPerWeek: number;
  /** Round salary to the nearest multiple of this value (golden standard: 5). */
  roundingStep: number;
  /** Currency label (e.g. 'CHF'). */
  currency: string;
  /** Optional client-specific name for the system. */
  label?: string;

  /** Expense factor — multiplier applied to annual gross to compute the total
   *  employer cost (social insurances, AVS, 2nd pillar, building maintenance, etc.).
   *  Golden standard: 1.80 (= +80% on top of gross).
   *  Employer cost = grossAnnual × expenseFactor. */
  expenseFactor: number;

  /** Default persona for the "Taux horaire" tab. */
  hourlyRatePersona?: {
    seniorityYears: number;
    age: number;
    reducedRateMultiplier: number;
    riskBenefitMultiplier: number;
    levels: { dimensionId: string; level: number }[];
  };
}

/** Budget target for the salary system. Reproduces the "Bilan prévisionnel"
 *  block: revenues minus non-salary charges
 *  leaves a masse salariale disponible that must cover the computed salaries.
 *  Stored as 1-3 scenarios (min / intermediate / max). */
export interface SalaryBudgetScenario {
  id: string;
  name: string;
  /** Total annual revenues (CHF). */
  revenues: number;
  /** Total annual non-salary charges (CHF): rent, lab, insurances, etc.
   *  Used when `chargesMode` is 'manual'. Ignored when 'expenseFactor'. */
  charges: number;
  /** Annual reserve to keep (CHF). */
  reserve: number;
  /** How the charges are computed for this scenario.
   *  - 'manual'        → use the `charges` field directly. Charges include
   *                      everything (rent, lab, employer social charges, etc.).
   *                      Balance = revenues − charges − reserve.
   *  - 'expenseFactor' → charges are computed as totalGrossAnnual × expenseFactor.
   *                      The manual `charges` field is ignored.
   *                      Balance = revenues − (gross × expenseFactor) − reserve.
   *                      The expense factor can be overridden per scenario. */
  chargesMode?: 'manual' | 'expenseFactor';
  /** Expense factor override for this scenario. Falls back to config.expenseFactor. */
  expenseFactorOverride?: number;
  /** Computed = revenues - charges - reserve. The available salary mass. */
  // (computed at runtime, not persisted)
}

export interface SalaryBudget {
  scenarios: SalaryBudgetScenario[];
  /** Selected scenario id used for the "budget vs computed" comparison. */
  activeScenarioId?: string;
}

export interface SalaryBoardEntity {
  scopeCircleId?: string | null;
  config: SalaryConfig;
  dimensions: SalaryDimension[];
  employees: SalaryEmployee[];
  budget?: SalaryBudget;
  /** ISO timestamp of last edit. */
  updatedAt?: string;
}

// Circles (EasyCIRCLE) - Organizational structure visualization
// Based on OMO2 holon types: 1=Role, 2=Circle, 3=Group, 4=Organization
export type CircleNodeType = 'organization' | 'circle' | 'group' | 'role';
export type CircleNodeModifier = 'template' | 'hierarchy';

export type RoleInvolvementType = 'P' | 'CP' | 'PA' | 'F' | 'A' | 'R';

export interface RoleAssignment {
  userId: string;
  involvementType: RoleInvolvementType;
}

export interface CircleEntity {
  id: string;
  name: string;
  parentId: string | null;
  nodeType: CircleNodeType;
  modifier?: CircleNodeModifier; // 'template' for predefined roles, 'hierarchy' for octagon display
  color?: string; // Custom color (mainly for roles), e.g., "#FF6600"
  size?: number; // Size weight for layout calculation
  purpose?: string; // What service or general functionality does the role-circle provide
  missions?: string; // What specific services or tasks does the role-circle provide
  authorityScope?: string; // What are the elements over which the role-circle has exclusive authority
  order?: number; // Display order among siblings
  assignments?: RoleAssignment[]; // Users assigned to this role with involvement types
  createdAt: string;
  updatedAt: string;
}

export interface ReminderEntity {
  id: string;
  userId: string;
  taskId?: string;
  title: string;
  description?: string;
  // i18n fields (preferred over title/description for system-generated reminders).
  // When present, the UI renders via t(titleKey, titleParams) so the reminder
  // stays localized after a language switch instead of baking in one language.
  titleKey?: string;
  titleParams?: Record<string, unknown>;
  descriptionKey?: string;
  descriptionParams?: Record<string, unknown>;
  read: boolean;
  persistent: boolean;
  triggerDate?: string; // ISO date string for scheduling
  offsetMinutes?: number;
  snoozeDurationMinutes?: number;
  originalTriggerDate?: string;
  state: 'scheduled' | 'triggered' | 'read' | 'dismissed';
  createdAt: string;
  updatedAt: string;
}

export type FrameworkType = 'intentional' | 'collaborative';

export interface FrameworkCategory {
  id: string;
  label: string;
  description: string;
  optional?: boolean;
  content: string;
  order: number;
}

export interface FrameworkEntity {
  id: string;
  name: string;
  scopeCircleId?: string | null;
  frameworkType: FrameworkType;
  parentId: string | null;
  categories: FrameworkCategory[];
  createdAt: string;
  updatedAt: string;
}