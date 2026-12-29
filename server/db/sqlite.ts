import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { DbClient, SessionRecord, SprintWellbeingRecord, SprintRetroContributionRecord, VoteResponseUpsert, VoteResetGuard, VotePokerWriteGuard, POKER_BLIND_WARMUP_DAYS, LEGACY_DONE_RECURRENCE_PREDICATE, LEGACY_DONE_RECURRENCE_INDEX_PREDICATE, accessGrantRootAllowPredicate, voteResetGuardMatches, votePokerWriteGuardMatches, applyTaskTemporalMirror, parseStoredColumnOrder, type SeriesOccurrenceRow, type UserProfileRow, type UserWorkloadRow } from './index.js';
import { LEGACY_BOARD_TABLES, LEGACY_MIGRATION_BATCH_SIZE, LEGACY_ONE_ROW_TABLES, LEGACY_SCOPED_TABLES, buildLegacyScopesPendingSql, buildWellbeingMoveSql, buildWellbeingStrandedSql, isScopedWellbeingKey } from './legacy-scopes.js';
import type { SprintRetroContributionExport, SprintStateEntity } from '../../src/lib/sprint-types.js';
import { applyStoredSprintArtifacts, collectSprintArtifacts, mergeServerOwnedSprintArtifacts, parseSprintArtifacts } from './sprint-artifact-merge.js';
import { isSqliteForeignKeyViolation, resolveReminderTaskLinks, withReminderTaskLinkFallback } from './reminder-task-links.js';
import { restoreVoteResponseTokens } from '../../src/lib/vote-response-restore.js';
import { nearestScopeId } from '../../src/lib/scope-tree.js';
import { MEMBER_ROLE_ID, OWNER_ROLE_ID } from '../../src/lib/access/defaults.js';
import type {
  TaskEntity,
  UserSettingsEntity,
  AppSettingsEntity,
  QolSurveyResponseEntity,
  FilterStateEntity,
  FertilizationBoardEntity,
  DreamBoardEntity,
  SalaryBoardEntity,
  CircleEntity,
  CircleNodeType,
  CircleNodeModifier,
  ReminderEntity,
  FrameworkEntity,
  FrameworkType,
  VoteEntity,
  VoteResponseEntity,
  VoteRankingSubmission,
  VoteRankingBallot,
  VoteLoop,
  VoteModerator,
  VoteKind,
  PomodoroSession,
  BoardSnapshot,
  BoardSnapshotSummary,
  BoardSnapshotType,
  CreateBoardSnapshotInput,
  AccessRoleEntity,
  AccessGrantEntity,
} from '../../src/lib/persistence-types.js';
import {
  accumulateSnapshotImportScopes,
  assertSnapshotImportBatchWithinLimits,
  BoardSnapshotNotFoundError,
  BOARD_SNAPSHOT_SELECT_COLUMNS,
  isSnapshotImportSessionActive,
  MAX_SNAPSHOTS_PER_BOARD,
  mergeSnapshotImportBatches,
  parseSnapshotImportSessionScopes,
  SNAPSHOT_IMPORT_SESSION_TTL_MS,
  SnapshotImportSessionNotFoundError,
  nextSnapshotCreatedAt,
  resolveSnapshotImportScopes,
  snapshotRowToSnapshot,
  snapshotRowToSummary,
  withSnapshotMetrics,
} from '../../src/lib/board-snapshots.js';
import type { BallotParticipationStat } from '../../src/lib/vote-ranking.js';
import { mergeAttendeeDisplayName } from '../../src/lib/attendance.js';
import { DEFAULT_CATEGORIES, sanitizeAppSettingsTaxonomy, sanitizeCategories, sanitizeColorLabels } from '../../src/lib/workspace-taxonomy.js';

/**
 * SQLite `sprintWellbeing` table definition shared by the fresh-install create
 * and the migration rebuild (`_new` then rename), so a column change applied to
 * only one path cannot make migrated and new databases diverge.
 */
function sprintWellbeingTableSql(tableName: string, ifNotExists = false): string {
  return `CREATE TABLE ${ifNotExists ? 'IF NOT EXISTS ' : ''}"${tableName}" (
      "scopeCircleId" TEXT NOT NULL,
      "sprintId" TEXT NOT NULL,
      "userId" TEXT NOT NULL,
      "answers" TEXT NOT NULL, -- JSON number[5]
      "submittedAt" TEXT NOT NULL,
      PRIMARY KEY ("scopeCircleId", "sprintId", "userId")
    )`;
}

// Raw database row types (SQLite stores booleans as 0/1 integers and JSON as strings)
interface TaskDbRow {
  id: string;
  parentId: string | null;
  title: string;
  createdAt: string;
  updatedAt: string | null;
  triageStatus: string;
  urgent: number;
  impact: number;
  majorIncident: number;
  sprintTarget: number;
  difficulty: number;
  timer: string | null;
  category: string;
  terminationDate: string | null;
  dueDate: string | null;
  dueTime: string | null;
  completedAt: string | null;
  comment: string | null;
  durationInMinutes: number | null;
  priority: number | null;
  userId: string | null;
  roleId: string | null;
  scopeCircleId: string | null;
  linkedVoteIds: string | null;
  blockedSince: string | null;
  plannedDate: string | null;
  plannedTime: string | null;
  plannedPosition: string | null;
  color: string | null;
  recurrence: string | null;
  seriesId: string | null;
  occurrenceDate: string | null;
  deletedAt: string | null;
}

/** Map a raw `tasks` row to the entity shape in one place so every read path
 * (list, by-id and bulk-by-ids) stays consistent. */
function mapSqliteTaskRow(row: TaskDbRow): TaskEntity {
  return {
    ...row,
    urgent: Boolean(row.urgent),
    impact: Boolean(row.impact),
    majorIncident: Boolean(row.majorIncident),
    sprintTarget: Boolean(row.sprintTarget),
    timer: row.timer ? JSON.parse(row.timer) : { startTime: null, elapsedTime: 0, isRunning: false },
    updatedAt: row.updatedAt ?? undefined,
    linkedVoteIds: row.linkedVoteIds ? JSON.parse(row.linkedVoteIds) : undefined,
    blockedSince: row.blockedSince ?? undefined,
  };
}

interface UserSettingsDbRow {
  userId: string;
  username: string;
  logo: string;
  hasCompletedOnboarding: number;
  workload: number | null;
  splitTime: string | null;
  monthlyBalances: string | null;
  cardCompactness: number | null;
  timezone: string | null;
  weekStartDay: number | null;
  defaultPlanView: string | null;
  plannerDefault: number | null;
  preferredWorkingDays: string | null;
  trigram: string | null;
  pomodoroConfig: string | null;
  focusModeConfig: string | null;
  travelerConfig: string | null;
  nonActionPeriodHours: number | null;
  archived: number | null;
  hasSeenProductTour: number | null;
  productTourVersion: number | null;
  oidcSub: string | null;
  oidcIssuer: string | null;
  email: string | null;
  emailVerified: number | null;
  drivingMetricsReports: string | null;
}

interface AppSettingsDbRow {
  id: number;
  categories: string | null;
  colorLabels: string | null;
  splitTime: number;
  userWorkloadPercentage: number;
  weeksComputation: number;
  highImpactTaskGoal: number;
  failureRateGoal: number;
  qliGoal: number;
  newCapabilitiesGoal: number;
  hoursToBeDoneByDay: number | null;
  vacationLimitMultiplier: number | null;
  hourlyBalanceLimitUpper: number | null;
  hourlyBalanceLimitLower: number | null;
  cardAgingBaseDays: number | null;
  timezone: string | null;
  country: string | null;
  region: string | null;
  disabledModules: string | null;
  pomodoroConfig: string | null;
  focusModeConfig: string | null;
  travelerConfig: string | null;
  wipLimitPerUser: number | null;
}

interface CircleDbRow {
  id: string;
  name: string;
  parentId: string | null;
  nodeType: string;
  modifier: string | null;
  color: string | null;
  size: number | null;
  purpose: string | null;
  missions: string | null;
  authorityScope: string | null;
  order: number | null;
  assignments: string | null;
  createdAt: string;
  updatedAt: string;
}

interface AccessRoleDbRow {
  id: string;
  name: string;
  description: string | null;
  permissions: string;
  parentRoleIds: string;
  features: string;
  system: number;
  createdAt: string;
  updatedAt: string;
}

interface AccessGrantDbRow {
  id: string;
  userId: string;
  roleId: string;
  scopeCircleId: string;
  effect: 'allow' | 'deny';
  includeDescendants: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ReminderDbRow {
  id: string;
  userId: string;
  taskId: string | null;
  title: string;
  description: string | null;
  titleKey: string | null;
  titleParams: string | null;
  descriptionKey: string | null;
  descriptionParams: string | null;
  read: number;
  persistent: number;
  triggerDate: string | null;
  offsetMinutes: number | null;
  snoozeDurationMinutes: number | null;
  originalTriggerDate: string | null;
  state: string;
  createdAt: string;
  updatedAt: string;
}

interface FrameworkDbRow {
  id: string;
  name: string;
  scopeCircleId: string | null;
  frameworkType: string;
  parentId: string | null;
  categories: string;
  createdAt: string;
  updatedAt: string;
}

interface VoteDbRow {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  ownerId: string;
  proposals: string;
  config: string;
  outcome: string | null;
  linkedTaskId: string | null;
  scopeCircleId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface VoteResponseDbRow {
  id: string;
  voteId: string;
  proposalId: string | null;
  loopId: string | null;
  userId: string | null;
  voterToken: string;
  value: number;
  comment: string | null;
  submittedAt: string;
  attendeeData: string | null;
}

interface VoteRankingSubmissionDbRow {
  id: string;
  voteId: string;
  voterToken: string;
  userId: string | null;
  displayName: string | null;
  draftPayload: string | null;
  submittedPayload: string | null;
  draftUpdatedAt: string | null;
  submittedAt: string | null;
  lastSeenAt: string;
}

interface VoteRankingSubmittedDbRow {
  id: string;
  voteId: string;
  voterToken: string;
  userId: string | null;
  displayName: string | null;
  submittedPayload: string | null;
  draftUpdatedAt: string | null;
  submittedAt: string | null;
  lastSeenAt: string;
}

interface VoteLoopDbRow {
  id: string;
  voteId: string;
  proposalId: string;
  roundNumber: number;
  proposalContent: string;
  openedAt: string;
  closedAt: string | null;
  openedByUserId: string;
}

interface VoteModeratorDbRow {
  id: string;
  voteId: string;
  userId: string | null;
  displayName: string;
  email: string | null;
  token: string;
  addedByUserId: string;
  addedAt: string;
  active: number;
  lastSeenAt: string | null;
}

interface PomodoroSessionDbRow {
  id: string;
  taskId: string | null;
  userId: string;
  startTime: number;
  endTime: number;
  phase: string;
  duration: number;
  completed: number;
  multiplier?: number | null;
}

// Default values
const DEFAULT_USER_SETTINGS: UserSettingsEntity = {
  userId: 'default-user',
  username: 'User',
  logo: '',
  hasCompletedOnboarding: false,
  workload: 60,
  splitTime: '13:00',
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
  vacationLimitMultiplier: 1.5,
  hourlyBalanceLimitUpper: 0.5,
  hourlyBalanceLimitLower: -0.5,
  cardAgingBaseDays: 30,
  timezone: 'Europe/Zurich',
  country: 'CH',
  region: 'BE',
  disabledModules: [],
  pomodoroConfig: {
    workDuration: 25 * 60 * 1000,
    breakDuration: 5 * 60 * 1000,
    longBreakDuration: 15 * 60 * 1000,
    cyclesBeforeLongBreak: 4,
    pomodoroEnabled: true,
  },
  focusModeConfig: {
    enablePiP: true,
    autoOpenPiPOnStart: true,
    pipWidth: 320,
    pipHeight: 400,
    wakeLock: true,
    soundNotifications: true,
    showFocusOverlay: false,
    autoStartBreak: false,
    autoStartWork: false,
  },
  travelerConfig: {
    travelMode: 'flight',
    departure: '',
    destination: '',
    enabled: true,
  },
  categories: [...DEFAULT_CATEGORIES],
  colorLabels: {},
};



export async function createSqliteClient(dbFile: string = './p3fo.db'): Promise<DbClient> {
  const db = new DatabaseSync(dbFile);

  // Enable WAL mode for better concurrency
  db.exec('PRAGMA journal_mode = WAL;');

  return new SqliteClient(db);
}

/**
 * Rows still carrying the legacy `'root'` sentinel (or NULL for tasks). The
 * sprintState branch only counts as pending when neither a legacy `'root'` nor
 * a real-root scoped row exists yet; gating it on the whole table let any
 * single circle's sprint write suppress the historical root sprint forever.
 * The statement text is shared with the Postgres client (see legacy-scopes.ts).
 */
const LEGACY_SCOPES_PENDING_SQL = buildLegacyScopesPendingSql(() => '?');

class SqliteClient implements DbClient {
  /**
   * Serializes access-grant mutations. `node:sqlite` is synchronous, but the
   * read-check-write spans several awaited statements, so two requests could
   * interleave between them; a promise queue keeps the last-owner invariant
   * atomic without a cross-replica lock (single-writer deployment).
   */
  private accessGrantLock: Promise<void> = Promise.resolve();

  constructor(private db: DatabaseSync) { }

  async withBootstrapLock<T>(fn: () => Promise<T>): Promise<T> {
    // `node:sqlite` is a single synchronous connection, so statements execute
    // one at a time on this process; no cross-replica lock is available or
    // needed for the single-writer SQLite deployment.
    return fn();
  }

  async tryWithMigrationLock<T>(fn: () => Promise<T>): Promise<boolean> {
    await fn();
    return true;
  }

  async withAccessGrantLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.accessGrantLock;
    let release!: () => void;
    this.accessGrantLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async initialize(): Promise<void> {
    // Create tables FIRST before attempting migrations
    // This ensures tables exist when migrateSchema tries to add columns
    
    // Create tasks table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "tasks" (
        "id" TEXT PRIMARY KEY,
        "parentId" TEXT,
        "title" TEXT NOT NULL,
        "createdAt" TEXT NOT NULL,
        "triageStatus" TEXT NOT NULL,
        "urgent" BOOLEAN DEFAULT 0,
        "impact" BOOLEAN DEFAULT 0,
        "majorIncident" BOOLEAN DEFAULT 0,
        "sprintTarget" BOOLEAN DEFAULT 0,
        "difficulty" REAL DEFAULT 1,
        "timer" TEXT, -- JSON string
        "category" TEXT DEFAULT 'General',
        "terminationDate" TEXT,
        "dueDate" TEXT,
        "dueTime" TEXT,
        "completedAt" TEXT,
        "comment" TEXT,
        "durationInMinutes" INTEGER,
        "priority" REAL,
        "updatedAt" TEXT,
        "userId" TEXT,
        "roleId" TEXT,
        "linkedVoteIds" TEXT,
        "plannedDate" TEXT,
        "plannedTime" TEXT,
        "plannedPosition" TEXT,
        "color" TEXT DEFAULT 'none',
        "recurrence" TEXT,
        "seriesId" TEXT,
        "occurrenceDate" TEXT,
        "deletedAt" TEXT,
        "doneRecurrenceReconciledAt" TEXT,
        FOREIGN KEY("parentId") REFERENCES "tasks"("id")
      )
    `);

    // Create userSettings table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "userSettings" (
        "userId" TEXT PRIMARY KEY,
        "username" TEXT NOT NULL,
        "logo" TEXT,
        "hasCompletedOnboarding" BOOLEAN DEFAULT 0,
        "oidcSub" TEXT,
        "oidcIssuer" TEXT,
        "email" TEXT,
        "emailVerified" BOOLEAN DEFAULT 0,
        "workload" REAL DEFAULT 60,
        "splitTime" TEXT DEFAULT '13:00',
        "monthlyBalances" TEXT, -- JSON string
        "cardCompactness" INTEGER DEFAULT 0,
        "timezone" TEXT,
        "weekStartDay" INTEGER,
        "defaultPlanView" TEXT,
        "plannerDefault" INTEGER,
        "preferredWorkingDays" TEXT, -- JSON string
        "trigram" TEXT,
        "archived" BOOLEAN DEFAULT 0,
        "hasSeenProductTour" BOOLEAN DEFAULT 0,
        "productTourVersion" INTEGER DEFAULT 0,
        "drivingMetricsReports" TEXT
      )
    `);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "accessRoles" (
        "id" TEXT PRIMARY KEY,
        "name" TEXT NOT NULL,
        "description" TEXT,
        "permissions" TEXT NOT NULL,
        "parentRoleIds" TEXT NOT NULL DEFAULT '[]',
        "features" TEXT NOT NULL DEFAULT '{}',
        "system" INTEGER NOT NULL DEFAULT 0,
        "createdAt" TEXT NOT NULL,
        "updatedAt" TEXT NOT NULL
      )
    `);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "sessions" (
        "idHash" TEXT PRIMARY KEY,
        "userId" TEXT NOT NULL,
        "csrfSecret" TEXT NOT NULL,
        "claims" TEXT NOT NULL DEFAULT '{}',
        "createdAt" TEXT NOT NULL,
        "expiresAt" TEXT NOT NULL,
        "lastSeenAt" TEXT NOT NULL,
        "revokedAt" TEXT
      )
    `);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_sessions_user" ON "sessions"("userId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_sessions_expiry" ON "sessions"("expiresAt")`);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "accessGrants" (
        "id" TEXT PRIMARY KEY,
        "userId" TEXT NOT NULL,
        "roleId" TEXT NOT NULL,
        "scopeCircleId" TEXT NOT NULL,
        "effect" TEXT NOT NULL CHECK ("effect" IN ('allow', 'deny')),
        "includeDescendants" INTEGER NOT NULL DEFAULT 1,
        "createdBy" TEXT,
        "createdAt" TEXT NOT NULL,
        "updatedAt" TEXT NOT NULL
      )
    `);

    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_access_grants_userId" ON "accessGrants"("userId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_access_grants_scope" ON "accessGrants"("scopeCircleId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_access_grants_role" ON "accessGrants"("roleId")`);

    // Create appSettings table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "appSettings" (
        "id" INTEGER PRIMARY KEY DEFAULT 1,
        "splitTime" REAL DEFAULT 40,
        "userWorkloadPercentage" REAL DEFAULT 80,
        "weeksComputation" REAL DEFAULT 4,
        "highImpactTaskGoal" REAL DEFAULT 5,
        "failureRateGoal" REAL DEFAULT 10,
        "qliGoal" REAL DEFAULT 7,
        "newCapabilitiesGoal" REAL DEFAULT 3,
        "hoursToBeDoneByDay" REAL DEFAULT 8,
        "vacationLimitMultiplier" REAL DEFAULT 1.5,
        "hourlyBalanceLimitUpper" REAL DEFAULT 0.5,
        "hourlyBalanceLimitLower" REAL DEFAULT -0.5,
        "cardAgingBaseDays" REAL DEFAULT 30,
        "timezone" TEXT DEFAULT 'Europe/Zurich',
        "country" TEXT DEFAULT 'CH',
        "region" TEXT DEFAULT 'BE',
        "categories" TEXT,
        "colorLabels" TEXT
      )
    `);

    // Insert default app settings if not exists
    const appSettingsCount = this.db.prepare('SELECT COUNT(*) as count FROM "appSettings"').get() as { count: number };
    if (appSettingsCount.count === 0) {
      this.db.prepare(`
        INSERT INTO "appSettings"("id", "splitTime", "userWorkloadPercentage", "weeksComputation",
          "highImpactTaskGoal", "failureRateGoal", "qliGoal", "newCapabilitiesGoal", "hoursToBeDoneByDay",
          "vacationLimitMultiplier", "hourlyBalanceLimitUpper", "hourlyBalanceLimitLower", "cardAgingBaseDays", "timezone", "country", "region", "categories", "colorLabels")
        VALUES(1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        DEFAULT_APP_SETTINGS.splitTime,
        DEFAULT_APP_SETTINGS.userWorkloadPercentage,
        DEFAULT_APP_SETTINGS.weeksComputation,
        DEFAULT_APP_SETTINGS.highImpactTaskGoal,
        DEFAULT_APP_SETTINGS.failureRateGoal,
        DEFAULT_APP_SETTINGS.qliGoal,
        DEFAULT_APP_SETTINGS.newCapabilitiesGoal,
        DEFAULT_APP_SETTINGS.hoursToBeDoneByDay,
        DEFAULT_APP_SETTINGS.vacationLimitMultiplier ?? 1.5,
        DEFAULT_APP_SETTINGS.hourlyBalanceLimitUpper ?? 0.5,
        DEFAULT_APP_SETTINGS.hourlyBalanceLimitLower ?? -0.5,
        DEFAULT_APP_SETTINGS.cardAgingBaseDays ?? 30,
        DEFAULT_APP_SETTINGS.timezone ?? 'Europe/Zurich',
        DEFAULT_APP_SETTINGS.country ?? 'CH',
        DEFAULT_APP_SETTINGS.region ?? 'BE',
        JSON.stringify(DEFAULT_APP_SETTINGS.categories ?? []),
        JSON.stringify(DEFAULT_APP_SETTINGS.colorLabels ?? {})
      );
    }

    // Create qolSurvey table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "qolSurvey" (
          "userId" TEXT PRIMARY KEY,
          "responses" TEXT -- JSON string
        )
        `);

    // Create filters table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "filters" (
          "id" INTEGER PRIMARY KEY DEFAULT 1,
          "data" TEXT -- JSON string
        )
        `);

    // Create fertilizationBoard table
    this.db.exec(`
        CREATE TABLE IF NOT EXISTS "fertilizationBoard" (
          "id" INTEGER PRIMARY KEY,
          "data" TEXT NOT NULL -- JSON string
        )
        `);

    // Dream Board table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "dreamBoard" (
          "id" INTEGER PRIMARY KEY,
          "data" TEXT NOT NULL -- JSON string
        )
        `);

    // Board snapshots (content history for Dream / Fertilization boards)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "boardSnapshots" (
          "id" TEXT PRIMARY KEY,
          "boardType" TEXT NOT NULL,
          "title" TEXT NOT NULL,
          "createdAt" TEXT NOT NULL,
          "createdBy" TEXT,
          "createdByLabel" TEXT,
          "trigger" TEXT NOT NULL,
          "schemaVersion" INTEGER NOT NULL,
          "cardCount" INTEGER NOT NULL,
          "groupCount" INTEGER NOT NULL,
          "sizeBytes" INTEGER NOT NULL,
          "data" TEXT NOT NULL
        )
        `);

    // Staged snapshot imports: batches live here until an atomic commit applies
    // every touched scope in one transaction.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "boardSnapshotImportSessions" (
          "id" TEXT PRIMARY KEY,
          "userId" TEXT NOT NULL,
          "createdAt" INTEGER NOT NULL,
          "totalBytes" INTEGER NOT NULL DEFAULT 0,
          "scopes" TEXT NOT NULL DEFAULT '[]'
        )
        `);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "boardSnapshotImportBatches" (
          "sessionId" TEXT NOT NULL,
          "seq" INTEGER NOT NULL,
          "boardType" TEXT NOT NULL,
          "payload" TEXT NOT NULL,
          PRIMARY KEY ("sessionId", "seq")
        )
        `);

    // Salary Board table (transparent salary system)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "salaryBoard" (
          "id" INTEGER PRIMARY KEY,
          "data" TEXT NOT NULL -- JSON string
        )
        `);

    // Sprint ceremony state
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "sprintState" (
          "id" INTEGER PRIMARY KEY,
          "data" TEXT NOT NULL -- JSON string
        )
        `);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "sprintStateScoped" (
          "scopeCircleId" TEXT PRIMARY KEY,
          "data" TEXT NOT NULL,
          "serverArtifacts" TEXT
        )
        `);

    // Marker for one-off legacy-scope migrations whose source row is preserved
    // for rollback (mirrors the Postgres table).
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "legacyScopeMigrations" (
          "name" TEXT PRIMARY KEY,
          "completedAt" TEXT NOT NULL
        )
        `);

    // Anonymous WHO-5 responses: one row per user per sprint, editable until the
    // sprint closes and only ever returned to the contributing user. Sprint ids
    // are only unique per scope, so `scopeCircleId` is part of the key.
    //
    // Older databases keyed this table only by (sprintId, userId). Those
    // responses shipped before scopes existed and belong to the legacy root
    // scope. Boot performs only the additive, mixed-version-safe part of the
    // upgrade: add `scopeCircleId` (existing rows and pre-upgrade-replica writes
    // default to `'root'`) and a unique index on the scoped triple so upgraded
    // replicas can upsert with ON CONFLICT ("scopeCircleId","sprintId","userId").
    // The legacy primary key is intentionally kept so a pre-upgrade replica
    // keeps working; the destructive rebuild into the scoped primary key
    // happens only in the operator-triggered migrateLegacyScopes() path.
    const wellbeingColumns = this.db
      .prepare('PRAGMA table_info("sprintWellbeing")')
      .all() as { name: string; pk: number }[];
    const wellbeingPkColumns = wellbeingColumns.filter((column) => column.pk > 0);
    const hasScopedWellbeingPk = isScopedWellbeingKey(
      wellbeingPkColumns.map((column) => column.name),
    );
    if (wellbeingColumns.length > 0 && !hasScopedWellbeingPk) {
      if (!wellbeingColumns.some((column) => column.name === 'scopeCircleId')) {
        this.db.exec(
          `ALTER TABLE "sprintWellbeing" ADD COLUMN "scopeCircleId" TEXT NOT NULL DEFAULT 'root'`,
        );
      }
      this.db.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS "idx_sprintWellbeing_scoped_key" ON "sprintWellbeing" ("scopeCircleId", "sprintId", "userId")`,
      );
      console.warn(
        '[db] sprintWellbeing scoped key prepared; run POST /api/migrate-legacy-scopes after all replicas are upgraded to finalize the primary key.',
      );
    }
    this.db.exec(sprintWellbeingTableSql('sprintWellbeing', true));

    // Attributed retrospective contributions: one row per user per sprint,
    // revealed in the closing report only once the sprint is closed. Sprint ids
    // are only unique per scope, so `scopeCircleId` is part of the key.
    //
    // An earlier build of this feature created the table without that column,
    // keyed only by (sprintId, userId). `CREATE TABLE IF NOT EXISTS` would keep
    // that stale shape and every scope-bound query would fail, so reset it.
    // Only that unreleased intermediate schema matches, so no shipped data is
    // ever dropped here.
    const retroColumns = this.db
      .prepare('PRAGMA table_info("sprintRetroContribution")')
      .all() as { name: string }[];
    if (retroColumns.length > 0 && !retroColumns.some((column) => column.name === 'scopeCircleId')) {
      this.db.exec('DROP TABLE "sprintRetroContribution"');
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "sprintRetroContribution" (
          "scopeCircleId" TEXT NOT NULL,
          "sprintId" TEXT NOT NULL,
          "userId" TEXT NOT NULL,
          "fields" TEXT NOT NULL, -- JSON SprintRetroContributionFields
          "updatedAt" TEXT NOT NULL,
          PRIMARY KEY ("scopeCircleId", "sprintId", "userId")
        )
        `);
    // `deleteUserData`/`migrateUser` delete by `userId` alone, which the
    // composite primary key cannot serve (leftmost prefix only); index the
    // trailing column like the other user-scoped tables.
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_sprintRetroContribution_userId" ON "sprintRetroContribution"("userId")`);

    // Circles table (EasyCIRCLE - organizational structure visualization)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "circles" (
        "id" TEXT PRIMARY KEY,
        "name" TEXT NOT NULL,
        "parentId" TEXT,
        "nodeType" TEXT NOT NULL, -- 'organization', 'circle', 'group', 'role'
        "modifier" TEXT, -- 'template', 'hierarchy'
        "color" TEXT, -- Custom color for roles, e.g., "#FF6600"
        "size" REAL, -- Size weight for layout calculation
        "purpose" TEXT, -- What service or general functionality does the role-circle provide
        "missions" TEXT, -- What specific services or tasks does the role-circle provide
        "authorityScope" TEXT, -- What are the elements over which the role-circle has exclusive authority
        "order" INTEGER, -- Display order among siblings
        "assignments" TEXT, -- JSON string for role assignments
        "createdAt" TEXT NOT NULL,
        "updatedAt" TEXT NOT NULL,
        FOREIGN KEY("parentId") REFERENCES "circles"("id")
      )
    `);

    // Reminders table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "reminders" (
        "id" TEXT PRIMARY KEY,
        "userId" TEXT NOT NULL,
        "taskId" TEXT,
        "title" TEXT NOT NULL,
        "description" TEXT,
        "titleKey" TEXT,
        "titleParams" TEXT,
        "descriptionKey" TEXT,
        "descriptionParams" TEXT,
        "read" BOOLEAN DEFAULT 0,
        "persistent" BOOLEAN DEFAULT 0,
        "triggerDate" TEXT,
        "offsetMinutes" INTEGER,
        "snoozeDurationMinutes" INTEGER,
        "originalTriggerDate" TEXT,
        "state" TEXT DEFAULT 'scheduled' CHECK("state" IN ('scheduled', 'triggered', 'read', 'dismissed')),
        "createdAt" TEXT NOT NULL,
        "updatedAt" TEXT NOT NULL,
        FOREIGN KEY("taskId") REFERENCES "tasks"("id") ON DELETE CASCADE
      )
    `);

    // Frameworks table (intentional & collaborative frameworks)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "frameworks" (
        "id" TEXT PRIMARY KEY,
        "name" TEXT NOT NULL,
        "frameworkType" TEXT NOT NULL CHECK("frameworkType" IN ('intentional', 'collaborative')),
        "parentId" TEXT,
        "categories" TEXT NOT NULL DEFAULT '[]',
        "createdAt" TEXT NOT NULL,
        "updatedAt" TEXT NOT NULL,
        FOREIGN KEY("parentId") REFERENCES "frameworks"("id")
      )
    `);

    // Votes table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "votes" (
        "id" TEXT PRIMARY KEY,
        "slug" TEXT NOT NULL UNIQUE,
        "title" TEXT NOT NULL,
        "description" TEXT,
        "ownerId" TEXT NOT NULL,
        "proposals" TEXT NOT NULL DEFAULT '[]',
        "config" TEXT NOT NULL DEFAULT '{}',
        "outcome" TEXT,
        "linkedTaskId" TEXT,
        "createdAt" TEXT NOT NULL,
        "updatedAt" TEXT NOT NULL
      )
    `);

    // Vote responses table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "voteResponses" (
        "id" TEXT PRIMARY KEY,
        "voteId" TEXT NOT NULL REFERENCES "votes"("id") ON DELETE CASCADE,
        "proposalId" TEXT,
        "loopId" TEXT,
        "userId" TEXT,
        "voterToken" TEXT NOT NULL,
        "value" REAL NOT NULL,
        "comment" TEXT,
        "submittedAt" TEXT NOT NULL,
        "attendeeData" TEXT
      )
    `);
    // Replace legacy single-response-per-voter constraint with one that allows
    // one response per (voter, proposal[, loop]) so multi-proposal votes work.
    this.tryDropLegacyVoteResponseConstraint();
    // Drop the non-COALESCE version of the new index if it was created in a
    // previous (buggy) migration, so we can recreate it with COALESCE below.
    this.db.exec(`DROP INDEX IF EXISTS "idx_voteResponses_voter_proposal_loop"`);
    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS "idx_voteResponses_voter_proposal_loop"
        ON "voteResponses" ("voteId", "voterToken", COALESCE("proposalId", ''), COALESCE("loopId", ''))
    `);

    // Vote loops table (CONSENT_LOOP)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "voteLoops" (
        "id" TEXT PRIMARY KEY,
        "voteId" TEXT NOT NULL REFERENCES "votes"("id") ON DELETE CASCADE,
        "proposalId" TEXT NOT NULL,
        "roundNumber" INTEGER NOT NULL,
        "proposalContent" TEXT NOT NULL,
        "openedAt" TEXT NOT NULL,
        "closedAt" TEXT,
        "openedByUserId" TEXT NOT NULL,
        UNIQUE("voteId", "proposalId", "roundNumber")
      )
    `);

    // Vote moderators table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "voteModerators" (
        "id" TEXT PRIMARY KEY,
        "voteId" TEXT NOT NULL REFERENCES "votes"("id") ON DELETE CASCADE,
        "userId" TEXT,
        "displayName" TEXT NOT NULL,
        "email" TEXT,
        "token" TEXT NOT NULL UNIQUE,
        "addedByUserId" TEXT NOT NULL,
        "addedAt" TEXT NOT NULL,
        "active" INTEGER NOT NULL DEFAULT 1,
        "lastSeenAt" TEXT
      )
    `);

    // Comparative prioritization ballots
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "voteRankingSubmissions" (
        "id" TEXT PRIMARY KEY,
        "voteId" TEXT NOT NULL REFERENCES "votes"("id") ON DELETE CASCADE,
        "voterToken" TEXT NOT NULL,
        "userId" TEXT,
        "displayName" TEXT,
        "draftPayload" TEXT,
        "submittedPayload" TEXT,
        "draftUpdatedAt" TEXT,
        "submittedAt" TEXT,
        "lastSeenAt" TEXT NOT NULL,
        UNIQUE("voteId", "voterToken")
      )
    `);

    // Create pomodoroSessions table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "pomodoroSessions" (
        "id" TEXT PRIMARY KEY,
        "taskId" TEXT REFERENCES "tasks"("id") ON DELETE SET NULL,
        "userId" TEXT NOT NULL,
        "startTime" INTEGER NOT NULL,
        "endTime" INTEGER NOT NULL,
        "phase" TEXT NOT NULL,
        "duration" INTEGER NOT NULL,
        "completed" INTEGER NOT NULL DEFAULT 0,
        "multiplier" INTEGER NOT NULL DEFAULT 1
      )
    `);

    // Create indexes for performance optimization
    // These indexes dramatically improve query performance when filtering by userId, parentId, or triageStatus
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_tasks_userId" ON "tasks"("userId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_tasks_parentId" ON "tasks"("parentId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_tasks_triageStatus" ON "tasks"("triageStatus")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_tasks_createdAt" ON "tasks"("createdAt")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_tasks_priority" ON "tasks"("priority")`);
    // Composite index for common filtering patterns (user + status)
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_tasks_userId_triageStatus" ON "tasks"("userId", "triageStatus")`);

    // Circles indexes
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_circles_parentId" ON "circles"("parentId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_circles_nodeType" ON "circles"("nodeType")`);

    // Frameworks indexes
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_frameworks_frameworkType" ON "frameworks"("frameworkType")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_frameworks_parentId" ON "frameworks"("parentId")`);

    // Votes indexes
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_votes_slug" ON "votes"("slug")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_votes_ownerId" ON "votes"("ownerId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_votes_linkedTaskId" ON "votes"("linkedTaskId")`);
    // Startup poker recovery must find the handful of armed rounds without
    // scanning every historical vote. The partial index matches the predicate
    // of `getPokerVotesAwaitingReveal`.
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_votes_poker_armed" ON "votes"(json_extract("config", '$.poker.revealAt')) WHERE json_extract("config", '$.mode') = 'POKER_PLANNING' AND json_extract("config", '$.phase') = 'OPEN'`);
    // The startup blind-reveal warm must not full-scan the votes table; this
    // partial, expression index matches the predicate of
    // `getUnrevealedPokerVoteStates` exactly.
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_votes_poker_unrevealed" ON "votes"(json_extract("config", '$.poker.revealedAt')) WHERE json_type("config", '$.poker') = 'object' AND json_extract("config", '$.poker.revealedAt') IS NULL`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_voteResponses_voteId" ON "voteResponses"("voteId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_voteResponses_loopId" ON "voteResponses"("loopId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_voteLoops_voteId" ON "voteLoops"("voteId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_voteModerators_voteId" ON "voteModerators"("voteId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_voteModerators_token" ON "voteModerators"("token")`);
    // No separate voteId index for voteRankingSubmissions: the UNIQUE("voteId",
    // "voterToken") constraint already creates one whose leading column is voteId.

    // Reminders indexes
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_reminders_userId" ON "reminders"("userId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_reminders_taskId" ON "reminders"("taskId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_reminders_state" ON "reminders"("state")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_reminders_triggerDate" ON "reminders"("triggerDate")`);

    // Pomodoro sessions indexes
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_pomodoro_userId" ON "pomodoroSessions"("userId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_pomodoro_startTime" ON "pomodoroSessions"("startTime")`);

    // Board snapshot index: list history for one board, newest first.
    this.db.exec(`CREATE INDEX IF NOT EXISTS "boardSnapshots_board_created_idx" ON "boardSnapshots" ("boardType", "createdAt" DESC)`);

    // Now run migrations AFTER tables exist
    try {
      this.migrateSchema();
    } catch (error) {
      console.error('Migration failed:', error);
      // Continue initialization, as migration might be partial or already done
    }
  }

  private migrateSchema(): void {
    const runMigration = (table: string, oldCol: string, newCol: string) => {
      try {
        // Check if column exists
        const tableInfo = this.db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[];
        if (tableInfo.some(col => col.name === oldCol) && !tableInfo.some(col => col.name === newCol)) {
          console.log(`Migrating ${table}.${oldCol} to ${newCol}...`);
          this.db.exec(`ALTER TABLE "${table}" RENAME COLUMN "${oldCol}" TO "${newCol}"`);
        }
      } catch (e) {
        // ignore
      }
    };

    // Helper to add new columns if they don't exist
    const addColumn = (table: string, colName: string, colType: string) => {
      try {
        const tableInfo = this.db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[];
        if (!tableInfo.some(col => col.name === colName)) {
          console.log(`Adding column ${table}.${colName}...`);
          this.db.exec(`ALTER TABLE "${table}" ADD COLUMN "${colName}" ${colType}`);
        }
      } catch (e) {
        console.error(`Error adding column ${table}.${colName}:`, e);
      }
    }

    // Helper to drop a column an earlier schema revision left behind. Extra
    // columns are harmless to read, but `node:sqlite` rejects any object key
    // that the statement does not name, so a stale column can wedge unrelated
    // writes (a row read with SELECT * is bound back as named parameters).
    // A populated column is kept instead of destroyed; readers ignore it.
    const dropObsoleteColumn = (table: string, colName: string) => {
      try {
        const tableInfo = this.db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[];
        if (!tableInfo.some(col => col.name === colName)) return;
        const hasData = this.db
          .prepare(
            `SELECT 1 FROM "${table}" WHERE "${colName}" IS NOT NULL AND "${colName}" <> '' AND "${colName}" <> '[]' LIMIT 1`,
          )
          .get();
        if (hasData) {
          console.warn(`Keeping obsolete column ${table}.${colName}: it still contains data.`);
          return;
        }
        console.log(`Dropping obsolete column ${table}.${colName}...`);
        this.db.exec(`ALTER TABLE "${table}" DROP COLUMN "${colName}"`);
      } catch (e) {
        console.error(`Error dropping column ${table}.${colName}:`, e);
      }
    }

    // Rename legacy tables to camelCase if needed
    const renameTable = (oldName: string, newName: string) => {
      try {
        const exists = this.db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).get(oldName);
        if (exists) {
          console.log(`Renaming table ${oldName} to ${newName}...`);
          this.db.exec(`ALTER TABLE "${oldName}" RENAME TO "${newName}"`);
        }
      } catch (e) {
        console.error(`Error renaming table ${oldName}:`, e);
      }
    };

    renameTable('user_settings', 'userSettings');
    renameTable('app_settings', 'appSettings');
    renameTable('qol_survey', 'qolSurvey');
    renameTable('fertilization_board', 'fertilizationBoard');
    renameTable('dream_board', 'dreamBoard');
    renameTable('celebration_board', 'fertilizationBoard');

    // Tasks columns
    runMigration('tasks', 'parent_id', 'parentId');
    runMigration('tasks', 'created_at', 'createdAt');
    runMigration('tasks', 'triage_status', 'triageStatus');
    runMigration('tasks', 'major_incident', 'majorIncident');
    runMigration('tasks', 'termination_date', 'terminationDate');
    runMigration('tasks', 'duration_in_minutes', 'durationInMinutes');
    runMigration('tasks', 'user_id', 'userId');

    // UserSettings columns
    runMigration('userSettings', 'user_id', 'userId');
    runMigration('userSettings', 'has_completed_onboarding', 'hasCompletedOnboarding');
    runMigration('userSettings', 'workload_percentage', 'workload');
    runMigration('userSettings', 'split_time', 'splitTime');
    runMigration('userSettings', 'monthly_balances', 'monthlyBalances');
    runMigration('userSettings', 'card_compactness', 'cardCompactness');

    // Add sprintTarget column to tasks
    addColumn('tasks', 'sprintTarget', 'BOOLEAN DEFAULT 0');

    // Add updatedAt column to tasks
    addColumn('tasks', 'updatedAt', 'TEXT');

    // Circle columns (fields added after initial table creation)
    addColumn('circles', 'purpose', 'TEXT');
    addColumn('circles', 'authorityScope', 'TEXT');
    addColumn('circles', 'missions', 'TEXT');
    addColumn('circles', 'assignments', 'TEXT');

    // Migrate legacy circle columns: rename description→purpose, domains→missions, accountabilities→authorityScope
    runMigration('circles', 'description', 'purpose');
    runMigration('circles', 'domains', 'missions');
    runMigration('circles', 'accountabilities', 'authorityScope');

    // Add new columns for UserSettings
    addColumn('userSettings', 'weekStartDay', 'INTEGER');
    addColumn('userSettings', 'defaultPlanView', 'TEXT');
    addColumn('userSettings', 'plannerDefault', 'INTEGER');
    addColumn('userSettings', 'preferredWorkingDays', 'TEXT');
    addColumn('userSettings', 'trigram', 'TEXT');
    addColumn('userSettings', 'pomodoroConfig', 'TEXT');
    addColumn('userSettings', 'focusModeConfig', 'TEXT');
    addColumn('userSettings', 'travelerConfig', 'TEXT');
    addColumn('userSettings', 'nonActionPeriodHours', 'REAL DEFAULT 3');
    addColumn('userSettings', 'archived', 'BOOLEAN DEFAULT 0');
    addColumn('userSettings', 'hasSeenProductTour', 'BOOLEAN DEFAULT 0');
    addColumn('userSettings', 'productTourVersion', 'INTEGER DEFAULT 0');
    addColumn('userSettings', 'drivingMetricsReports', 'TEXT');
    // Older builds stored driving-metrics reports on appSettings. That column is
    // no longer part of the schema; leaving it behind leaks it out of
    // getAppSettings and makes PATCH /api/settings fail with "Unknown named
    // parameter" when the row is bound back as named SQL parameters.
    dropObsoleteColumn('appSettings', 'drivingMetricsReports');
    // Server-owned sprint artifacts mirrored outside the client-writable
    // document so a pre-fix replica cannot erase them during a rolling deploy.
    addColumn('sprintStateScoped', 'serverArtifacts', 'TEXT');
    addColumn('userSettings', 'oidcSub', 'TEXT');
    addColumn('userSettings', 'oidcIssuer', 'TEXT');
    addColumn('userSettings', 'email', 'TEXT');
    addColumn('userSettings', 'emailVerified', 'BOOLEAN DEFAULT 0');
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS "idx_userSettings_oidc" ON "userSettings"("oidcIssuer", "oidcSub") WHERE "oidcSub" IS NOT NULL`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_userSettings_email" ON "userSettings"("email")`);

    addColumn('tasks', 'scopeCircleId', "TEXT DEFAULT 'root'");
    addColumn('votes', 'scopeCircleId', "TEXT DEFAULT 'root'");
    addColumn('frameworks', 'scopeCircleId', "TEXT DEFAULT 'root'");
    addColumn('boardSnapshots', 'scopeCircleId', "TEXT DEFAULT 'root'");
    addColumn('reminders', 'scopeCircleId', 'TEXT');
    addColumn('pomodoroSessions', 'scopeCircleId', 'TEXT');
    addColumn('fertilizationBoard', 'scopeCircleId', "TEXT DEFAULT 'root'");
    addColumn('dreamBoard', 'scopeCircleId', "TEXT DEFAULT 'root'");
    addColumn('salaryBoard', 'scopeCircleId', "TEXT DEFAULT 'root'");
    // Only the tables that are actually scope-filtered keep a scope index.
    // Reminders and pomodoro sessions are per-user private data with no scope
    // reader: leaving them out keeps them from re-flagging the legacy pending
    // migration each time a new row is written. Existing rows already received
    // the legacy 'root' sentinel from ADD COLUMN ... DEFAULT, so no NULL
    // normalization runs at startup; POST /api/migrate-legacy-scopes owns any
    // legacy rewrite (including a straggling NULL).
    for (const table of LEGACY_SCOPED_TABLES) {
      this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_${table}_scope" ON "${table}"("scopeCircleId")`);
    }
    // Scope filters use COALESCE("scopeCircleId", 'root'), which a plain column
    // index cannot satisfy. Add matching expression indexes so those filters
    // stay index-backed instead of falling back to a scan.
    for (const table of LEGACY_SCOPED_TABLES) {
      this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_${table}_scope_coalesce" ON "${table}"(COALESCE("scopeCircleId", 'root'))`);
    }
    for (const table of LEGACY_BOARD_TABLES) {
      this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS "idx_${table}_scope" ON "${table}"("scopeCircleId")`);
    }

    // AppSettings columns
    runMigration('appSettings', 'split_time', 'splitTime');
    runMigration('appSettings', 'user_workload_percentage', 'userWorkloadPercentage');
    runMigration('appSettings', 'weeks_computation', 'weeksComputation');
    runMigration('appSettings', 'high_impact_task_goal', 'highImpactTaskGoal');
    runMigration('appSettings', 'failure_rate_goal', 'failureRateGoal');
    runMigration('appSettings', 'qli_goal', 'qliGoal');
    runMigration('appSettings', 'new_capabilities_goal', 'newCapabilitiesGoal');
    runMigration('appSettings', 'hours_to_be_done_by_day', 'hoursToBeDoneByDay');
    runMigration('appSettings', 'vacation_limit_multiplier', 'vacationLimitMultiplier');
    runMigration('appSettings', 'hourly_balance_limit_upper', 'hourlyBalanceLimitUpper');
    runMigration('appSettings', 'hourly_balance_limit_lower', 'hourlyBalanceLimitLower');

    addColumn('appSettings', 'cardAgingBaseDays', 'REAL DEFAULT 30');
    addColumn('appSettings', 'disabledModules', 'TEXT');
    addColumn('appSettings', 'pomodoroConfig', 'TEXT');
    addColumn('appSettings', 'focusModeConfig', 'TEXT');
    addColumn('appSettings', 'travelerConfig', 'TEXT');
    addColumn('appSettings', 'wipLimitPerUser', 'INTEGER DEFAULT 5');
    addColumn('appSettings', 'categories', 'TEXT');
    addColumn('appSettings', 'colorLabels', 'TEXT');

    // QolSurvey columns
    runMigration('qolSurvey', 'user_id', 'userId');

    // Tasks organizational role link
    addColumn('tasks', 'roleId', 'TEXT');
    // The legacy-scope migration places role-linked tasks with an UPDATE
    // filtered on `roleId`. Build the index here, after the column is guaranteed
    // to exist, so every SQLite database gets it. The priority table rebuild
    // below recreates it for databases that take that branch; Postgres builds the
    // equivalent index in `ensureScopeIndexes`, so this keeps the backends aligned.
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_tasks_roleId" ON "tasks"("roleId")`);

    // Tasks linkedVoteIds column
    addColumn('tasks', 'linkedVoteIds', 'TEXT');

    // Tasks blockedSince column (EF prosthetic: tracks when task entered Blocked status)
    addColumn('tasks', 'blockedSince', 'TEXT');

    // Temporal split columns + one-time backfill. A migration marker (rather
    // than a pre-DDL column probe) keeps the backfill retryable: if the process
    // dies after the columns are added but before the backfill commits, the
    // next boot runs it again instead of skipping it forever.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS "_migrations" (
        "id" TEXT PRIMARY KEY,
        "appliedAt" TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `);

    addColumn('tasks', 'dueDate', 'TEXT');
    addColumn('tasks', 'dueTime', 'TEXT');
    addColumn('tasks', 'completedAt', 'TEXT');

    // Planner columns
    addColumn('tasks', 'plannedDate', 'TEXT');
    addColumn('tasks', 'plannedTime', 'TEXT');
    addColumn('tasks', 'plannedPosition', 'TEXT');
    addColumn('tasks', 'color', "TEXT DEFAULT 'none'");
    addColumn('tasks', 'recurrence', 'TEXT');
    addColumn('tasks', 'seriesId', 'TEXT');
    addColumn('tasks', 'occurrenceDate', 'TEXT');
    addColumn('tasks', 'deletedAt', 'TEXT');
    addColumn('tasks', 'doneRecurrenceReconciledAt', 'TEXT');
    // Occurrence lookups filter tasks by `seriesId`; the partial index matches
    // the periodic legacy Done-recurrence probe (normally empty once reconciled).
    // The `triageStatus = 'Done'` predicate keeps active recurring templates out.
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_tasks_seriesId" ON "tasks"("seriesId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_tasks_done_recurrence_legacy" ON "tasks"("id") WHERE ${LEGACY_DONE_RECURRENCE_INDEX_PREDICATE}`);

    // Lazy backfill: before the temporal split, terminationDate was both the
    // deadline and the completion timestamp. Preserve both meanings for rows
    // touched since the deploy window. The marker is written in the same
    // transaction as the updates, so a crash or failed migration retries on
    // the next start. Older rows are not rewritten: readers fall back to
    // terminationDate for historical data, and touching the full history at
    // boot would block startup on large databases.
    const TEMPORAL_BACKFILL_WINDOW_DAYS = 2;
    const temporalBackfillCutoff = new Date(
      Date.now() - TEMPORAL_BACKFILL_WINDOW_DAYS * 86_400_000,
    ).toISOString();
    const temporalSplitMigrationId = 'tasks.temporal-split-backfill';
    try {
      this.db.exec('BEGIN');
      const marker = this.db
        .prepare('SELECT 1 FROM "_migrations" WHERE "id" = ?')
        .get(temporalSplitMigrationId);
      if (!marker) {
        this.db.prepare(`
          UPDATE "tasks"
          SET "dueDate" = "terminationDate"
          WHERE "dueDate" IS NULL
            AND "completedAt" IS NULL
            AND "terminationDate" IS NOT NULL
            AND "triageStatus" <> 'Done'
            AND datetime("updatedAt") >= datetime(?)
        `).run(temporalBackfillCutoff);
        this.db.prepare(`
          UPDATE "tasks"
          SET "completedAt" = "terminationDate"
          WHERE "completedAt" IS NULL
            AND "terminationDate" IS NOT NULL
            AND "triageStatus" = 'Done'
            AND datetime("updatedAt") >= datetime(?)
        `).run(temporalBackfillCutoff);
        this.db
          .prepare('INSERT OR IGNORE INTO "_migrations" ("id") VALUES (?)')
          .run(temporalSplitMigrationId);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // The transaction may already be closed; the marker is only written on success.
      }
      console.error('Task temporal split backfill failed; it will retry on next start:', error);
    }

    // Historical timed deadlines are derived on read (see normalizeDueTime).
    // Do not backfill the new dueTime column here: dueDate stores an instant in
    // the device-local date domain, so any single app/session timezone (e.g.
    // appSettings.timezone, usually UTC in the container) would bake a shifted
    // wall clock into every historical row, and an explicit dueTime wins on
    // read, making that shift permanent. A full-history rewrite at boot would
    // also contradict the bounded temporal-split backfill above.

    // VoteLoops proposalId column (per-proposal loops)
    addColumn('voteLoops', 'proposalId', 'TEXT NOT NULL DEFAULT \'\'');

    // Event RSVP metadata for ATTENDANCE votes (JSON-encoded)
    addColumn('voteResponses', 'attendeeData', 'TEXT');

    // Reminders i18n columns (system-generated reminders store a translation
    // key + params instead of baked-in text, so they re-localize on language
    // change). Stored as TEXT; params are JSON-encoded.
    addColumn('reminders', 'titleKey', 'TEXT');
    addColumn('reminders', 'titleParams', 'TEXT');
    addColumn('reminders', 'descriptionKey', 'TEXT');
    addColumn('reminders', 'descriptionParams', 'TEXT');

    // Pomodoro sessions boost multiplier (1 = normal, 2/3 = boosted round)
    addColumn('pomodoroSessions', 'multiplier', 'INTEGER DEFAULT 1');

    this.tryFixVoteLoopsUniqueConstraint();

    // Migrate tasks.priority column type from INTEGER to REAL so dot-notation
    // float priorities (e.g. 1.01, 1.0102) can be stored. SQLite cannot
    // ALTER COLUMN type in place, so we rebuild the table when needed.
    this.tryMigrateTasksPriorityToReal();
  }

  /**
   * Rebuild the tasks table if the priority column is still INTEGER.
   * SQLite has dynamic typing (INTEGER columns accept REAL values), so this
   * migration is mainly cosmetic — but it keeps `PRAGMA table_info` honest
   * and avoids surprises with strict-mode databases.
   */
  private tryMigrateTasksPriorityToReal(): void {
    try {
      const tableInfo = this.db.prepare(`PRAGMA table_info("tasks")`).all() as { name: string; type: string }[];
      const priorityCol = tableInfo.find(col => col.name === 'priority');
      if (!priorityCol) return;
      // SQLite type affinity: INTEGER/INT means integer affinity. REAL/FLOAT/DOUBLE means real affinity.
      const typeUpper = (priorityCol.type || '').toUpperCase();
      if (typeUpper === 'INTEGER' || typeUpper === 'INT' || typeUpper === '') {
        console.log('Migrating tasks.priority INTEGER -> REAL (table rebuild)...');
        // Disable FK enforcement for the rebuild: the bulk INSERT may copy
        // child rows before their parent rows, which violates the
        // parentId self-reference even though the final data is consistent.
        const fkState = this.db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
        const wasFkEnabled = fkState.foreign_keys === 1;
        this.db.exec('PRAGMA foreign_keys = OFF');
        try {
          // Drop any stale "tasks_new" left behind by a previously failed
          // migration attempt before recreating it fresh.
          this.db.exec(`DROP TABLE IF EXISTS "tasks_new";`);
          this.db.exec(`
            CREATE TABLE "tasks_new" (
              "id" TEXT PRIMARY KEY,
              "parentId" TEXT,
              "title" TEXT NOT NULL,
              "createdAt" TEXT NOT NULL,
              "triageStatus" TEXT NOT NULL,
              "urgent" BOOLEAN DEFAULT 0,
              "impact" BOOLEAN DEFAULT 0,
              "majorIncident" BOOLEAN DEFAULT 0,
              "sprintTarget" BOOLEAN DEFAULT 0,
              "difficulty" REAL DEFAULT 1,
              "timer" TEXT,
              "category" TEXT DEFAULT 'General',
              "terminationDate" TEXT,
              "dueDate" TEXT,
              "dueTime" TEXT,
              "completedAt" TEXT,
              "comment" TEXT,
              "durationInMinutes" INTEGER,
              "priority" REAL,
              "updatedAt" TEXT,
              "userId" TEXT,
              "roleId" TEXT,
              "scopeCircleId" TEXT DEFAULT 'root',
              "linkedVoteIds" TEXT,
              "blockedSince" TEXT,
              "plannedDate" TEXT,
              "plannedTime" TEXT,
              "plannedPosition" TEXT,
              "color" TEXT DEFAULT 'none',
              "recurrence" TEXT,
              "seriesId" TEXT,
              "occurrenceDate" TEXT,
              "deletedAt" TEXT,
              "doneRecurrenceReconciledAt" TEXT,
              FOREIGN KEY("parentId") REFERENCES "tasks"("id")
            );
          `);
          // Copy by explicit column name. `ALTER TABLE ... ADD COLUMN` appends
          // new columns at the end of an existing table, so a positional
          // `SELECT *` copy would shift every column added after the original
          // schema into the wrong destination column.
          this.db.exec(`
            INSERT INTO "tasks_new" (
              "id", "parentId", "title", "createdAt", "triageStatus", "urgent", "impact", "majorIncident", "sprintTarget",
              "difficulty", "timer", "category", "terminationDate", "dueDate", "dueTime", "completedAt", "comment", "durationInMinutes",
              "priority", "updatedAt", "userId", "roleId", "scopeCircleId", "linkedVoteIds", "blockedSince", "plannedDate", "plannedTime",
              "plannedPosition", "color", "recurrence", "seriesId", "occurrenceDate", "deletedAt", "doneRecurrenceReconciledAt"
            )
            SELECT
              "id", "parentId", "title", "createdAt", "triageStatus", "urgent", "impact", "majorIncident", "sprintTarget",
              "difficulty", "timer", "category", "terminationDate", "dueDate", "dueTime", "completedAt", "comment", "durationInMinutes",
              "priority", "updatedAt", "userId", "roleId", "scopeCircleId", "linkedVoteIds", "blockedSince", "plannedDate", "plannedTime",
              "plannedPosition", "color", "recurrence", "seriesId", "occurrenceDate", "deletedAt", "doneRecurrenceReconciledAt"
            FROM "tasks";
          `);
          this.db.exec(`DROP TABLE "tasks";`);
          this.db.exec(`ALTER TABLE "tasks_new" RENAME TO "tasks";`);
          // Recreate indexes dropped with the table.
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_tasks_priority" ON "tasks"("priority")`);
    // The legacy-scope migration places role-linked tasks with an UPDATE
    // filtered on `roleId`; without this each role iteration scans the table.
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_tasks_roleId" ON "tasks"("roleId")`);
    // The rebuild dropped the scope indexes created earlier in migrateSchema.
    // Recreate them on the rebuilt table, otherwise scoped task filters fall back
    // to a full scan (and the `scopeCircleId` column must survive the copy).
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_tasks_scope" ON "tasks"("scopeCircleId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_tasks_scope_coalesce" ON "tasks"(COALESCE("scopeCircleId", 'root'))`);
    // Same rebuild caveat for the recurrence lookup/legacy-probe indexes.
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_tasks_seriesId" ON "tasks"("seriesId")`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS "idx_tasks_done_recurrence_legacy" ON "tasks"("id") WHERE ${LEGACY_DONE_RECURRENCE_INDEX_PREDICATE}`);
          console.log('tasks.priority migrated to REAL.');
        } finally {
          if (wasFkEnabled) this.db.exec('PRAGMA foreign_keys = ON');
        }
      }
    } catch (e) {
      console.error('Error migrating tasks.priority to REAL:', e);
    }
  }

  async testConnection(): Promise<void> {
    this.db.prepare('SELECT 1').run();
  }

  async close(): Promise<void> {
    this.db.close();
  }

  // Tasks
  async getTasks(
    userId?: string,
    pagination?: { limit?: number; offset?: number },
    excludeStatuses?: string[],
    triageStatuses?: string[],
    includeSubtasks?: boolean,
    options?: { search?: string; active?: boolean; includeDeleted?: boolean; scopeIds?: string[]; parentId?: string; unassigned?: boolean; userIds?: string[]; skipCount?: boolean; legacyDoneRecurrence?: boolean; afterId?: string },
  ): Promise<{ data: TaskEntity[]; total: number }> {
    const conditions: string[] = [];
    const params: (string | number | null)[] = [];

    if (userId) {
      conditions.push('"userId" = ?');
      params.push(userId);
    }

    if (options?.unassigned) {
      conditions.push('"userId" IS NULL');
    }

    if (options?.userIds && options.userIds.length > 0) {
      // Match any of the id/username spellings a task may be stored under.
      conditions.push(`"userId" IN (SELECT value FROM json_each(?))`);
      params.push(JSON.stringify(Array.from(new Set(options.userIds))));
    }

    if (options?.parentId) {
      conditions.push('"parentId" = ?');
      params.push(options.parentId);
    }

    if (options?.legacyDoneRecurrence) {
      // Literal predicate matching `idx_tasks_done_recurrence_legacy` so the
      // periodic legacy-row probe is an index scan, not a table scan.
      conditions.push(LEGACY_DONE_RECURRENCE_PREDICATE);
    }

    if (options?.afterId !== undefined) {
      // Keyset cursor for batch loops that mutate the filtered rows.
      conditions.push('"id" > ?');
      params.push(options.afterId);
    }

    if (excludeStatuses && excludeStatuses.length > 0) {
      const placeholders = excludeStatuses.map(() => '?').join(', ');
      conditions.push(`"triageStatus" NOT IN (${placeholders})`);
      params.push(...excludeStatuses);
    }

    if (triageStatuses && triageStatuses.length > 0) {
      const placeholders = triageStatuses.map(() => '?').join(', ');
      conditions.push(`"triageStatus" IN (${placeholders})`);
      params.push(...triageStatuses);
    }

    if (options?.active) {
      conditions.push(`"triageStatus" IN ('WIP', 'Ready', 'Blocked')`);
    }

    if (options?.search) {
      conditions.push(`"title" LIKE ?`);
      params.push(`%${options.search}%`);
    }

    if (includeSubtasks === false) {
      conditions.push('"parentId" IS NULL');
    }

    if (options?.scopeIds && options.scopeIds.length > 0) {
      // `json_each` binds the whole scope set as one parameter. An IN-list with
      // one placeholder per readable circle made the statement grow with the
      // workspace's circle count for an un-scoped list request.
      conditions.push(`COALESCE("scopeCircleId", 'root') IN (SELECT value FROM json_each(?))`);
      params.push(JSON.stringify(Array.from(new Set(options.scopeIds))));
    }

    // Soft-deleted tombstone rows stay in the table so recurrence expansion can
    // suppress deleted occurrences. Callers that render tasks must opt in to
    // receive them; MCP listings and audits use the default and exclude them.
    if (!options?.includeDeleted) {
      conditions.push('"deletedAt" IS NULL');
    }

    const whereClause = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';

    // Skipping the count avoids a second scan for callers that only read the rows
    // (e.g. the person-metrics projection). Without pagination the total is just
    // the returned row count, so it is filled after the data query.
    let total = 0;
    if (!options?.skipCount) {
      const countSql = `SELECT COUNT(*) as count FROM "tasks"${whereClause}`;
      const countResult = this.db.prepare(countSql).get(...params) as { count: number };
      total = countResult.count;
    }

    let sql = `SELECT * FROM "tasks"${whereClause}`;
    // Priority is ascending (1 = highest). Unprioritized tasks sort last so a
    // default listing starts with actionable work instead of archived/legacy
    // low-value rows. A keyset cursor needs a stable id order instead.
    sql += options?.afterId !== undefined
      ? ' ORDER BY "id" ASC'
      : ' ORDER BY "priority" ASC NULLS LAST, "createdAt" ASC';

    if (pagination?.limit !== undefined) {
      sql += ' LIMIT ?';
      params.push(pagination.limit);
    }
    if (pagination?.offset !== undefined) {
      sql += ' OFFSET ?';
      params.push(pagination.offset);
    }

    const rows = this.db.prepare(sql).all(...params) as unknown as TaskDbRow[];

    const data = rows.map(mapSqliteTaskRow);
    if (options?.skipCount) total = data.length;

    return { data, total };
  }

  async getTaskById(id: string): Promise<TaskEntity | null> {
    const row = this.db.prepare('SELECT * FROM "tasks" WHERE "id" = ?').get(id) as unknown as TaskDbRow | undefined;
    if (!row) {
      return null;
    }
    return mapSqliteTaskRow(row);
  }

  async getTasksByIds(ids: string[]): Promise<TaskEntity[]> {
    if (ids.length === 0) return [];
    // `json_each` binds the whole id list as one parameter, so a bulk
    // authorization costs one statement instead of one per requested id.
    const rows = this.db
      .prepare('SELECT * FROM "tasks" WHERE "id" IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(Array.from(new Set(ids)))) as unknown as TaskDbRow[];
    return rows.map(mapSqliteTaskRow);
  }

  async getSeriesOccurrences(seriesIds: string[]): Promise<SeriesOccurrenceRow[]> {
    if (seriesIds.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT "id", "seriesId", "occurrenceDate", "triageStatus", "recurrence", "createdAt"
         FROM (
           SELECT "id", "seriesId", "occurrenceDate", "triageStatus", "recurrence", "createdAt",
                  ROW_NUMBER() OVER (PARTITION BY "seriesId" ORDER BY "id") AS rn
           FROM "tasks"
           WHERE "seriesId" IN (SELECT value FROM json_each(?))
         ) ranked
         WHERE rn <= 2`,
      )
      .all(JSON.stringify(Array.from(new Set(seriesIds)))) as {
        id: string;
        seriesId: string | null;
        occurrenceDate: string | null;
        triageStatus: string;
        recurrence: string | null;
        createdAt: string | number | null;
      }[];
    return rows
      .filter((row): row is typeof row & { seriesId: string } =>
        typeof row.seriesId === 'string' && row.seriesId.length > 0,
      )
      .map((row) => ({
        id: row.id,
        seriesId: row.seriesId,
        occurrenceDate: row.occurrenceDate ?? null,
        triageStatus: row.triageStatus,
        recurrence: row.recurrence ?? null,
        createdAt: row.createdAt === null ? '' : String(row.createdAt),
      }));
  }

  async markDoneRecurrenceReconciled(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    this.db
      .prepare(
        'UPDATE "tasks" SET "doneRecurrenceReconciledAt" = ? WHERE "id" IN (SELECT value FROM json_each(?))',
      )
      .run(new Date().toISOString(), JSON.stringify(Array.from(new Set(ids))));
  }

  async createTask(input: Partial<TaskEntity>): Promise<TaskEntity> {
    const newTask: TaskEntity = {
      id: input.id || crypto.randomUUID(),
      title: input.title || 'New Task',
      createdAt: input.createdAt || new Date().toISOString(),
      updatedAt: input.updatedAt ?? new Date().toISOString(),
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
      priority: input.priority ?? null,
      userId: input.userId || null,
      parentId: input.parentId || null,
      roleId: input.roleId || null,
      scopeCircleId: input.scopeCircleId || 'root',
      children: input.children || [],
      linkedVoteIds: input.linkedVoteIds || undefined,
      blockedSince: input.blockedSince || null,
      plannedDate: input.plannedDate ?? null,
      plannedTime: input.plannedTime ?? null,
      plannedPosition: input.plannedPosition ?? null,
      color: input.color ?? 'none',
      recurrence: input.recurrence ?? null,
      seriesId: input.seriesId ?? null,
      occurrenceDate: input.occurrenceDate ?? null,
      deletedAt: input.deletedAt ?? null,
    };

    applyTaskTemporalMirror(newTask, input);

    const params = {
      id: newTask.id,
      parentId: newTask.parentId,
      title: newTask.title,
      createdAt: newTask.createdAt,
      updatedAt: newTask.updatedAt,
      triageStatus: newTask.triageStatus,
      urgent: newTask.urgent ? 1 : 0,
      impact: newTask.impact ? 1 : 0,
      majorIncident: newTask.majorIncident ? 1 : 0,
      sprintTarget: newTask.sprintTarget ? 1 : 0,
      difficulty: newTask.difficulty,
      timer: JSON.stringify(newTask.timer),
      category: newTask.category,
      terminationDate: newTask.terminationDate,
      dueDate: newTask.dueDate,
      dueTime: newTask.dueTime ?? null,
      completedAt: newTask.completedAt,
      comment: newTask.comment,
      durationInMinutes: newTask.durationInMinutes,
      priority: newTask.priority,
      userId: newTask.userId,
      roleId: newTask.roleId,
      scopeCircleId: newTask.scopeCircleId ?? 'root',
      linkedVoteIds: newTask.linkedVoteIds ? JSON.stringify(newTask.linkedVoteIds) : null,
      blockedSince: newTask.blockedSince,
      plannedDate: newTask.plannedDate,
      plannedTime: newTask.plannedTime,
      plannedPosition: newTask.plannedPosition,
      color: newTask.color,
      recurrence: newTask.recurrence ?? null,
      seriesId: newTask.seriesId ?? null,
      occurrenceDate: newTask.occurrenceDate ?? null,
      deletedAt: newTask.deletedAt ?? null,
    };

    this.db.prepare(`
      INSERT INTO "tasks"("id", "parentId", "title", "createdAt", "updatedAt", "triageStatus", "urgent", "impact", "majorIncident", "sprintTarget", "difficulty", "timer", "category", "terminationDate", "dueDate", "dueTime", "completedAt", "comment", "durationInMinutes", "priority", "userId", "roleId", "scopeCircleId", "linkedVoteIds", "blockedSince", "plannedDate", "plannedTime", "plannedPosition", "color", "recurrence", "seriesId", "occurrenceDate", "deletedAt")
      VALUES(@id, @parentId, @title, @createdAt, @updatedAt, @triageStatus, @urgent, @impact, @majorIncident, @sprintTarget, @difficulty, @timer, @category, @terminationDate, @dueDate, @dueTime, @completedAt, @comment, @durationInMinutes, @priority, @userId, @roleId, @scopeCircleId, @linkedVoteIds, @blockedSince, @plannedDate, @plannedTime, @plannedPosition, @color, @recurrence, @seriesId, @occurrenceDate, @deletedAt)
    `).run(params);

    return newTask;
  }

  async updateTask(id: string, patch: Partial<TaskEntity>): Promise<TaskEntity | null> {
    const current = await this.getTaskById(id);
    if (!current) {
      return null;
    }

    const updated = applyTaskTemporalMirror({ ...current, ...patch }, patch, current.triageStatus) as TaskEntity;

    const params = {
      id: updated.id,
      parentId: updated.parentId,
      title: updated.title,
      updatedAt: updated.updatedAt ?? null,
      triageStatus: updated.triageStatus,
      urgent: updated.urgent ? 1 : 0,
      impact: updated.impact ? 1 : 0,
      majorIncident: updated.majorIncident ? 1 : 0,
      sprintTarget: updated.sprintTarget ? 1 : 0,
      difficulty: updated.difficulty,
      timer: JSON.stringify(updated.timer),
      category: updated.category,
      terminationDate: updated.terminationDate,
      dueDate: updated.dueDate ?? null,
      dueTime: updated.dueTime ?? null,
      completedAt: updated.completedAt ?? null,
      comment: updated.comment,
      durationInMinutes: updated.durationInMinutes,
      priority: updated.priority,
      userId: updated.userId,
      roleId: updated.roleId,
      scopeCircleId: updated.scopeCircleId ?? 'root',
      linkedVoteIds: updated.linkedVoteIds ? JSON.stringify(updated.linkedVoteIds) : null,
      blockedSince: updated.blockedSince ?? null,
      plannedDate: updated.plannedDate ?? null,
      plannedTime: updated.plannedTime ?? null,
      plannedPosition: updated.plannedPosition ?? null,
      color: updated.color ?? 'none',
      recurrence: updated.recurrence ?? null,
      seriesId: updated.seriesId ?? null,
      occurrenceDate: updated.occurrenceDate ?? null,
      deletedAt: updated.deletedAt ?? null,
    };

    this.db.prepare(`
      UPDATE "tasks" SET
      "parentId" = @parentId,
        "title" = @title,
        "updatedAt" = @updatedAt,
        "triageStatus" = @triageStatus,
        "urgent" = @urgent,
        "impact" = @impact,
        "majorIncident" = @majorIncident,
        "sprintTarget" = @sprintTarget,
        "difficulty" = @difficulty,
        "timer" = @timer,
        "category" = @category,
        "terminationDate" = @terminationDate,
        "dueDate" = @dueDate,
        "dueTime" = @dueTime,
        "completedAt" = @completedAt,
        "comment" = @comment,
        "durationInMinutes" = @durationInMinutes,
        "priority" = @priority,
        "userId" = @userId,
        "roleId" = @roleId,
        "scopeCircleId" = @scopeCircleId,
        "linkedVoteIds" = @linkedVoteIds,
        "blockedSince" = @blockedSince,
        "plannedDate" = @plannedDate,
        "plannedTime" = @plannedTime,
        "plannedPosition" = @plannedPosition,
        "color" = @color,
        "recurrence" = @recurrence,
        "seriesId" = @seriesId,
        "occurrenceDate" = @occurrenceDate,
        "deletedAt" = @deletedAt
      WHERE "id" = @id
        `).run(params);

    return updated;
  }

  async deleteTask(id: string): Promise<void> {
    this.db.exec('BEGIN');
    try {
      // Find all descendants recursively using a CTE with depth to ensure bottom-up deletion
      const descendants = this.db.prepare(`
        WITH RECURSIVE descendants(id, depth) AS (
          SELECT id, 1 FROM "tasks" WHERE "parentId" = ?
          UNION ALL
          SELECT t.id, d.depth + 1 FROM "tasks" t
          INNER JOIN descendants d ON t."parentId" = d.id
        )
        SELECT id FROM descendants ORDER BY depth DESC
      `).all(id) as { id: string }[];

      const deleteStmt = this.db.prepare('DELETE FROM "tasks" WHERE "id" = ?');

      // Delete descendants first (deepest first) to avoid FK violations
      for (const row of descendants) {
        deleteStmt.run(row.id);
      }

      // Finally delete the parent
      deleteStmt.run(id);

      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async bulkUpdateTaskPriorities(items: { id: string; priority: number | undefined }[]): Promise<void> {
    this.db.exec('BEGIN');
    try {
      const updateStmt = this.db.prepare('UPDATE "tasks" SET "priority" = @priority WHERE "id" = @id');
      for (const item of items) {
        updateStmt.run({ priority: item.priority, id: item.id });
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async bulkUpdateSprintTargets(items: { id: string; sprintTarget: boolean }[]): Promise<void> {
    this.db.exec('BEGIN');
    try {
      const updateStmt = this.db.prepare(
        'UPDATE "tasks" SET "sprintTarget" = @sprintTarget WHERE "id" = @id',
      );
      for (const item of items) {
        updateStmt.run({ sprintTarget: item.sprintTarget ? 1 : 0, id: item.id });
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async clearAllTasks(): Promise<void> {
    this.db.prepare('DELETE FROM "tasks"').run();
  }

  async importTasks(tasks: TaskEntity[]): Promise<void> {
    // 1. Get current FK state
    const fkState = this.db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
    const wasFkEnabled = fkState.foreign_keys === 1;

    // 2. Disable FKs (must be done outside transaction)
    if (wasFkEnabled) {
      this.db.exec('PRAGMA foreign_keys = OFF');
    }

    const insertStmt = this.db.prepare(`
      INSERT INTO "tasks"("id", "parentId", "title", "createdAt", "updatedAt", "triageStatus", "urgent", "impact", "majorIncident", "sprintTarget", "difficulty", "timer", "category", "terminationDate", "dueDate", "dueTime", "completedAt", "comment", "durationInMinutes", "priority", "userId", "roleId", "scopeCircleId", "linkedVoteIds", "blockedSince", "plannedDate", "plannedTime", "plannedPosition", "color", "recurrence", "seriesId", "occurrenceDate", "deletedAt")
      VALUES(@id, @parentId, @title, @createdAt, @updatedAt, @triageStatus, @urgent, @impact, @majorIncident, @sprintTarget, @difficulty, @timer, @category, @terminationDate, @dueDate, @dueTime, @completedAt, @comment, @durationInMinutes, @priority, @userId, @roleId, @scopeCircleId, @linkedVoteIds, @blockedSince, @plannedDate, @plannedTime, @plannedPosition, @color, @recurrence, @seriesId, @occurrenceDate, @deletedAt)
      ON CONFLICT("id") DO UPDATE SET
      "parentId" = excluded."parentId",
        "title" = excluded."title",
        "updatedAt" = excluded."updatedAt",
        "triageStatus" = excluded."triageStatus",
        "urgent" = excluded."urgent",
        "impact" = excluded."impact",
        "majorIncident" = excluded."majorIncident",
        "sprintTarget" = excluded."sprintTarget",
        "difficulty" = excluded."difficulty",
        "timer" = excluded."timer",
        "category" = excluded."category",
        "terminationDate" = excluded."terminationDate",
        "dueDate" = excluded."dueDate",
        "dueTime" = excluded."dueTime",
        "completedAt" = excluded."completedAt",
        "comment" = excluded."comment",
        "durationInMinutes" = excluded."durationInMinutes",
        "priority" = excluded."priority",
        "userId" = excluded."userId",
        "roleId" = excluded."roleId",
        "scopeCircleId" = excluded."scopeCircleId",
        "linkedVoteIds" = excluded."linkedVoteIds",
        "blockedSince" = excluded."blockedSince",
        "plannedDate" = excluded."plannedDate",
        "plannedTime" = excluded."plannedTime",
        "plannedPosition" = excluded."plannedPosition",
        "color" = excluded."color",
        "recurrence" = excluded."recurrence",
        "seriesId" = excluded."seriesId",
        "occurrenceDate" = excluded."occurrenceDate",
        "deletedAt" = excluded."deletedAt"
          `);

    const checkFk = this.db.prepare('PRAGMA foreign_key_check');
    const repairStmt = this.db.prepare('UPDATE "tasks" SET "parentId" = NULL WHERE rowid = ?');

    this.db.exec('BEGIN');
    try {
      for (const task of tasks) {
        applyTaskTemporalMirror(task, task, task.triageStatus);
        insertStmt.run({
          id: task.id,
          parentId: task.parentId,
          title: task.title,
          createdAt: task.createdAt,
          updatedAt: task.updatedAt ?? null,
          triageStatus: task.triageStatus,
          urgent: task.urgent ? 1 : 0,
          impact: task.impact ? 1 : 0,
          majorIncident: task.majorIncident ? 1 : 0,
          sprintTarget: task.sprintTarget ? 1 : 0,
          difficulty: task.difficulty,
          timer: JSON.stringify(task.timer),
          category: task.category,
          terminationDate: task.terminationDate ?? null,
          dueDate: task.dueDate ?? null,
          dueTime: task.dueTime ?? null,
          completedAt: task.completedAt ?? null,
          comment: task.comment,
          durationInMinutes: task.durationInMinutes,
          priority: task.priority,
          userId: task.userId,
          roleId: task.roleId ?? null,
          scopeCircleId: task.scopeCircleId ?? 'root',
          linkedVoteIds: task.linkedVoteIds ? JSON.stringify(task.linkedVoteIds) : null,
          blockedSince: task.blockedSince ?? null,
          plannedDate: task.plannedDate ?? null,
          plannedTime: task.plannedTime ?? null,
          plannedPosition: task.plannedPosition ?? null,
          color: task.color ?? 'none',
          recurrence: task.recurrence ?? null,
          seriesId: task.seriesId ?? null,
          occurrenceDate: task.occurrenceDate ?? null,
          deletedAt: task.deletedAt ?? null,
        });
      }

      // 3. Check for violations
      let violations = checkFk.all() as { table: string, rowid: number, parent: string, fkid: number }[];

      if (violations.length > 0) {
        console.log(`SQLite: Found ${violations.length} foreign key violations. Attempting to auto-repair orphaned tasks...`);

        for (const violation of violations) {
          if (violation.table === 'tasks' && violation.parent === 'tasks') {
            repairStmt.run(violation.rowid);
          }
        }

        // Re-check violations
        violations = checkFk.all() as { table: string, rowid: number, parent: string, fkid: number }[];

        if (violations.length > 0) {
          console.error('SQLite: Foreign key violations persisted after repair attempt:', violations);
          throw new Error(`Foreign key constraint failed: ${violations.length} violations found after repair attempt.`);
        } else {
          console.log('SQLite: All foreign key violations repaired successfully.');
        }
      }

      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      // 4. Restore FK state
      if (wasFkEnabled) {
        this.db.exec('PRAGMA foreign_keys = ON');
      }
    }
  }

  // User settings
  async getUserSettings(userId: string): Promise<UserSettingsEntity | null> {
    const row = this.db.prepare('SELECT * FROM "userSettings" WHERE "userId" = ?').get(userId) as unknown as UserSettingsDbRow | undefined;
    if (!row) {
      return null;
    }
    return {
      ...row,
      hasCompletedOnboarding: Boolean(row.hasCompletedOnboarding),
      monthlyBalances: row.monthlyBalances ? JSON.parse(row.monthlyBalances) : {},
      weekStartDay: row.weekStartDay as 0 | 1 | undefined,
      defaultPlanView: row.defaultPlanView as 'week' | 'month' | undefined,
      plannerDefault: Boolean(row.plannerDefault),
      preferredWorkingDays: row.preferredWorkingDays ? JSON.parse(row.preferredWorkingDays) : undefined,
      trigram: row.trigram || undefined,
      pomodoroConfig: row.pomodoroConfig ? JSON.parse(row.pomodoroConfig) : undefined,
      focusModeConfig: row.focusModeConfig ? JSON.parse(row.focusModeConfig) : undefined,
      travelerConfig: row.travelerConfig ? JSON.parse(row.travelerConfig) : undefined,
      nonActionPeriodHours: row.nonActionPeriodHours ?? undefined,
      drivingMetricsReports: row.drivingMetricsReports ? JSON.parse(row.drivingMetricsReports) : [],
      archived: Boolean(row.archived),
      hasSeenProductTour: Boolean(row.hasSeenProductTour),
      productTourVersion: row.productTourVersion ?? 0,
      oidcSub: row.oidcSub ?? null,
      oidcIssuer: row.oidcIssuer ?? null,
      email: row.email ?? null,
      emailVerified: Boolean(row.emailVerified),
    };
  }

  async updateUserSettings(userId: string, data: Partial<UserSettingsEntity>): Promise<UserSettingsEntity> {
    const current = await this.getUserSettings(userId) || { ...DEFAULT_USER_SETTINGS, userId };
    const updated = { ...current, ...data, userId };

    const params = {
      userId: updated.userId,
      username: updated.username,
      logo: updated.logo,
      hasCompletedOnboarding: updated.hasCompletedOnboarding ? 1 : 0,
      workload: updated.workload ?? null,
      splitTime: updated.splitTime ?? null,
      monthlyBalances: updated.monthlyBalances ? JSON.stringify(updated.monthlyBalances) : null,
      timezone: updated.timezone ?? null,
      cardCompactness: updated.cardCompactness ?? 0,
      weekStartDay: updated.weekStartDay ?? null,
      defaultPlanView: updated.defaultPlanView ?? null,
      plannerDefault: updated.plannerDefault ? 1 : 0,
      preferredWorkingDays: updated.preferredWorkingDays ? JSON.stringify(updated.preferredWorkingDays) : null,
      trigram: updated.trigram ?? null,
      pomodoroConfig: updated.pomodoroConfig ? JSON.stringify(updated.pomodoroConfig) : null,
      focusModeConfig: updated.focusModeConfig ? JSON.stringify(updated.focusModeConfig) : null,
      travelerConfig: updated.travelerConfig ? JSON.stringify(updated.travelerConfig) : null,
      nonActionPeriodHours: updated.nonActionPeriodHours ?? null,
      drivingMetricsReports: updated.drivingMetricsReports ? JSON.stringify(updated.drivingMetricsReports) : null,
      archived: updated.archived ? 1 : 0,
      hasSeenProductTour: updated.hasSeenProductTour ? 1 : 0,
      productTourVersion: updated.productTourVersion ?? 0,
      oidcSub: updated.oidcSub ?? null,
      oidcIssuer: updated.oidcIssuer ?? null,
      email: updated.email ?? null,
      emailVerified: updated.emailVerified ? 1 : 0,
    };

    this.db.prepare(`
      INSERT INTO "userSettings"("userId", "username", "logo", "hasCompletedOnboarding", "workload", "splitTime", "monthlyBalances", "timezone", "cardCompactness", "weekStartDay", "defaultPlanView", "plannerDefault", "preferredWorkingDays", "trigram", "pomodoroConfig", "focusModeConfig", "travelerConfig", "nonActionPeriodHours", "drivingMetricsReports", "archived", "hasSeenProductTour", "productTourVersion", "oidcSub", "oidcIssuer", "email", "emailVerified")
      VALUES(@userId, @username, @logo, @hasCompletedOnboarding, @workload, @splitTime, @monthlyBalances, @timezone, @cardCompactness, @weekStartDay, @defaultPlanView, @plannerDefault, @preferredWorkingDays, @trigram, @pomodoroConfig, @focusModeConfig, @travelerConfig, @nonActionPeriodHours, @drivingMetricsReports, @archived, @hasSeenProductTour, @productTourVersion, @oidcSub, @oidcIssuer, @email, @emailVerified)
      ON CONFLICT("userId") DO UPDATE SET
      "username" = excluded."username",
        "logo" = excluded."logo",
        "hasCompletedOnboarding" = excluded."hasCompletedOnboarding",
        "workload" = excluded."workload",
        "splitTime" = excluded."splitTime",
        "monthlyBalances" = excluded."monthlyBalances",
        "timezone" = excluded."timezone",
        "cardCompactness" = excluded."cardCompactness",
        "weekStartDay" = excluded."weekStartDay",
        "defaultPlanView" = excluded."defaultPlanView",
        "plannerDefault" = excluded."plannerDefault",
        "preferredWorkingDays" = excluded."preferredWorkingDays",
        "trigram" = excluded."trigram",
        "pomodoroConfig" = excluded."pomodoroConfig",
        "focusModeConfig" = excluded."focusModeConfig",
        "travelerConfig" = excluded."travelerConfig",
        "nonActionPeriodHours" = excluded."nonActionPeriodHours",
        "drivingMetricsReports" = excluded."drivingMetricsReports",
        "archived" = excluded."archived",
        "hasSeenProductTour" = excluded."hasSeenProductTour",
        "productTourVersion" = excluded."productTourVersion",
        "oidcSub" = excluded."oidcSub",
        "oidcIssuer" = excluded."oidcIssuer",
        "email" = excluded."email",
        "emailVerified" = excluded."emailVerified"
          `).run(params);

    return updated;
  }

  async listUsers(): Promise<UserSettingsEntity[]> {
    const rows = this.db.prepare('SELECT * FROM "userSettings"').all() as unknown as UserSettingsDbRow[];
    return rows.map(row => ({
      ...row,
      hasCompletedOnboarding: Boolean(row.hasCompletedOnboarding),
      monthlyBalances: row.monthlyBalances ? JSON.parse(row.monthlyBalances) : {},
      weekStartDay: row.weekStartDay as 0 | 1 | undefined,
      defaultPlanView: row.defaultPlanView as 'week' | 'month' | undefined,
      plannerDefault: Boolean(row.plannerDefault),
      preferredWorkingDays: row.preferredWorkingDays ? JSON.parse(row.preferredWorkingDays) : undefined,
      trigram: row.trigram || undefined,
      pomodoroConfig: row.pomodoroConfig ? JSON.parse(row.pomodoroConfig) : undefined,
      focusModeConfig: row.focusModeConfig ? JSON.parse(row.focusModeConfig) : undefined,
      travelerConfig: row.travelerConfig ? JSON.parse(row.travelerConfig) : undefined,
      nonActionPeriodHours: row.nonActionPeriodHours ?? undefined,
      drivingMetricsReports: row.drivingMetricsReports ? JSON.parse(row.drivingMetricsReports) : [],
      archived: Boolean(row.archived),
      hasSeenProductTour: Boolean(row.hasSeenProductTour),
      productTourVersion: row.productTourVersion ?? 0,
      oidcSub: row.oidcSub ?? null,
      oidcIssuer: row.oidcIssuer ?? null,
      email: row.email ?? null,
      emailVerified: Boolean(row.emailVerified),
    }));
  }

  async listUserWorkloads(): Promise<UserWorkloadRow[]> {
    const rows = this.db
      .prepare('SELECT "userId", "workload", "archived" FROM "userSettings"')
      .all() as { userId: string; workload: number | null; archived: number | null }[];
    return rows.map((row) => ({
      userId: row.userId,
      workload: row.workload ?? undefined,
      archived: Boolean(row.archived),
    }));
  }

  async getUserProfiles(userIds: string[]): Promise<UserProfileRow[]> {
    if (userIds.length === 0) return [];
    const placeholders = userIds.map(() => '?').join(', ');
    const rows = this.db.prepare(
      `SELECT "userId", "trigram", "username" FROM "userSettings" WHERE "userId" IN (${placeholders})`,
    ).all(...userIds) as { userId: string; trigram: string | null; username: string | null }[];
    return rows.map((row) => ({
      userId: row.userId,
      trigram: row.trigram ?? undefined,
      username: row.username ?? undefined,
    }));
  }

  async migrateUser(oldUserId: string, newUserId: string): Promise<void> {
    this.db.exec('BEGIN');
    try {
      // 1. Delete old user's tasks (target UUID's tasks are the source of truth)
      this.db.prepare('DELETE FROM "tasks" WHERE "userId" = ?').run(oldUserId);

      // 2. Delete old user settings (target UUID's settings prevail)
      this.db.prepare('DELETE FROM "userSettings" WHERE "userId" = ?').run(oldUserId);

      // 3. Delete old user's attributed retro notes so they do not linger as
      // unknown-author entries after the id migration.
      this.db.prepare('DELETE FROM "sprintRetroContribution" WHERE "userId" = ?').run(oldUserId);

      this.db.exec('COMMIT');
      console.log(`SQLite: Switched from ${oldUserId} to ${newUserId} (old user data discarded)`);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async deleteUser(userId: string): Promise<void> {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM "qolSurvey" WHERE "userId" = ?').run(userId);
      // Personal attributed retro notes are keyed by userId and would otherwise
      // survive account deletion, still shown in closed-sprint reports under an
      // unknown author; purge them alongside the rest of the user's data.
      this.db.prepare('DELETE FROM "sprintRetroContribution" WHERE "userId" = ?').run(userId);
      this.db.prepare('DELETE FROM "userSettings" WHERE "userId" = ?').run(userId);
      // A deleted account must not keep authenticating or authorizing: remove
      // its live sessions and access grants in the same transaction, otherwise
      // an existing cookie stays valid until the session TTL and the orphaned
      // grants keep granting access (and can leave a ghost owner grant).
      this.db.prepare('DELETE FROM "sessions" WHERE "userId" = ?').run(userId);
      this.db.prepare('DELETE FROM "accessGrants" WHERE "userId" = ?').run(userId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async clearAllUsers(): Promise<void> {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM "qolSurvey"').run();
      this.db.prepare('DELETE FROM "sprintRetroContribution"').run();
      this.db.prepare('DELETE FROM "userSettings"').run();
      // Clearing every user also invalidates every session and revokes the
      // now-orphaned grants; the next sign-in re-provisions ownership so a
      // wiped workspace is not left owned by a ghost grant.
      this.db.prepare('DELETE FROM "sessions"').run();
      this.db.prepare('DELETE FROM "accessGrants"').run();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // App settings
  async getAppSettings(): Promise<AppSettingsEntity> {
    const row = this.db.prepare('SELECT * FROM "appSettings" WHERE "id" = 1').get() as unknown as AppSettingsDbRow | undefined;
    if (!row) {
      return DEFAULT_APP_SETTINGS;
    }

    // Map the known columns explicitly instead of spreading the raw row: a
    // legacy or stray column must never reach callers (and, in particular, must
    // never be bound back into the parameterized write in updateAppSettings).
    return {
      splitTime: row.splitTime,
      userWorkloadPercentage: row.userWorkloadPercentage,
      weeksComputation: row.weeksComputation,
      highImpactTaskGoal: row.highImpactTaskGoal,
      failureRateGoal: row.failureRateGoal,
      qliGoal: row.qliGoal,
      newCapabilitiesGoal: row.newCapabilitiesGoal,
      hoursToBeDoneByDay: row.hoursToBeDoneByDay ?? 8,
      vacationLimitMultiplier: row.vacationLimitMultiplier ?? 1.5,
      hourlyBalanceLimitUpper: row.hourlyBalanceLimitUpper ?? 0.5,
      hourlyBalanceLimitLower: row.hourlyBalanceLimitLower ?? -0.5,
      cardAgingBaseDays: row.cardAgingBaseDays ?? 30,
      timezone: row.timezone ?? 'Europe/Zurich',
      country: row.country ?? 'CH',
      region: row.region ?? 'BE',
      disabledModules: row.disabledModules ? JSON.parse(row.disabledModules) : [],
      categories: row.categories ? sanitizeCategories(JSON.parse(row.categories)) : [...DEFAULT_CATEGORIES],
      colorLabels: row.colorLabels ? sanitizeColorLabels(JSON.parse(row.colorLabels)) : {},
      pomodoroConfig: row.pomodoroConfig ? JSON.parse(row.pomodoroConfig) : DEFAULT_APP_SETTINGS.pomodoroConfig,
      focusModeConfig: row.focusModeConfig ? JSON.parse(row.focusModeConfig) : DEFAULT_APP_SETTINGS.focusModeConfig,
      travelerConfig: row.travelerConfig ? JSON.parse(row.travelerConfig) : DEFAULT_APP_SETTINGS.travelerConfig,
      wipLimitPerUser: row.wipLimitPerUser ?? 5,
    };
  }

  async updateAppSettings(patch: Partial<AppSettingsEntity>): Promise<AppSettingsEntity> {
    const current = await this.getAppSettings();
    const updated = { ...current, ...sanitizeAppSettingsTaxonomy(patch) };

    // Enumerate the bind parameters explicitly rather than spreading `updated`:
    // `node:sqlite` rejects any key the statement does not name, so a stray key
    // from the raw row or a stale client payload would throw before the write.
    const params = {
      id: 1,
      splitTime: updated.splitTime,
      userWorkloadPercentage: updated.userWorkloadPercentage,
      weeksComputation: updated.weeksComputation,
      highImpactTaskGoal: updated.highImpactTaskGoal,
      failureRateGoal: updated.failureRateGoal,
      qliGoal: updated.qliGoal,
      newCapabilitiesGoal: updated.newCapabilitiesGoal,
      hoursToBeDoneByDay: updated.hoursToBeDoneByDay,
      vacationLimitMultiplier: updated.vacationLimitMultiplier,
      hourlyBalanceLimitUpper: updated.hourlyBalanceLimitUpper,
      hourlyBalanceLimitLower: updated.hourlyBalanceLimitLower,
      cardAgingBaseDays: updated.cardAgingBaseDays,
      timezone: updated.timezone,
      country: updated.country,
      region: updated.region,
      disabledModules: JSON.stringify(updated.disabledModules ?? []),
      pomodoroConfig: JSON.stringify(updated.pomodoroConfig ?? DEFAULT_APP_SETTINGS.pomodoroConfig),
      focusModeConfig: JSON.stringify(updated.focusModeConfig ?? DEFAULT_APP_SETTINGS.focusModeConfig),
      travelerConfig: JSON.stringify(updated.travelerConfig ?? DEFAULT_APP_SETTINGS.travelerConfig),
      categories: JSON.stringify(updated.categories ?? DEFAULT_APP_SETTINGS.categories ?? []),
      colorLabels: JSON.stringify(updated.colorLabels ?? {}),
      wipLimitPerUser: updated.wipLimitPerUser ?? 5,
    };

    this.db.prepare(`
      INSERT INTO "appSettings"("id", "splitTime", "userWorkloadPercentage", "weeksComputation", "highImpactTaskGoal", "failureRateGoal", "qliGoal", "newCapabilitiesGoal", "hoursToBeDoneByDay", "vacationLimitMultiplier", "hourlyBalanceLimitUpper", "hourlyBalanceLimitLower", "cardAgingBaseDays", "timezone", "country", "region", "disabledModules", "pomodoroConfig", "focusModeConfig", "travelerConfig", "categories", "colorLabels", "wipLimitPerUser")
      VALUES(@id, @splitTime, @userWorkloadPercentage, @weeksComputation, @highImpactTaskGoal, @failureRateGoal, @qliGoal, @newCapabilitiesGoal, @hoursToBeDoneByDay, @vacationLimitMultiplier, @hourlyBalanceLimitUpper, @hourlyBalanceLimitLower, @cardAgingBaseDays, @timezone, @country, @region, @disabledModules, @pomodoroConfig, @focusModeConfig, @travelerConfig, @categories, @colorLabels, @wipLimitPerUser)
      ON CONFLICT("id") DO UPDATE SET
        "splitTime" = excluded."splitTime",
        "userWorkloadPercentage" = excluded."userWorkloadPercentage",
        "weeksComputation" = excluded."weeksComputation",
        "highImpactTaskGoal" = excluded."highImpactTaskGoal",
        "failureRateGoal" = excluded."failureRateGoal",
        "qliGoal" = excluded."qliGoal",
        "newCapabilitiesGoal" = excluded."newCapabilitiesGoal",
        "hoursToBeDoneByDay" = excluded."hoursToBeDoneByDay",
        "vacationLimitMultiplier" = excluded."vacationLimitMultiplier",
        "hourlyBalanceLimitUpper" = excluded."hourlyBalanceLimitUpper",
        "hourlyBalanceLimitLower" = excluded."hourlyBalanceLimitLower",
        "cardAgingBaseDays" = excluded."cardAgingBaseDays",
        "timezone" = excluded."timezone",
        "country" = excluded."country",
        "region" = excluded."region",
        "disabledModules" = excluded."disabledModules",
        "pomodoroConfig" = excluded."pomodoroConfig",
        "focusModeConfig" = excluded."focusModeConfig",
        "travelerConfig" = excluded."travelerConfig",
        "categories" = excluded."categories",
        "colorLabels" = excluded."colorLabels",
        "wipLimitPerUser" = excluded."wipLimitPerUser"
    `).run(params);

    // Re-read so callers receive exactly the persisted, whitelisted shape even
    // when the patch carried unknown keys.
    return this.getAppSettings();
  }

  // QoL survey
  async getQolSurveyResponse(userId: string): Promise<QolSurveyResponseEntity | null> {
    const row = this.db.prepare('SELECT responses FROM "qolSurvey" WHERE "userId" = ?').get(userId) as { responses?: string } | undefined;
    return row?.responses ? JSON.parse(row.responses) : null;
  }

  async saveQolSurveyResponse(userId: string, data: QolSurveyResponseEntity): Promise<void> {
    this.db.prepare(`
      INSERT INTO "qolSurvey"("userId", "responses")
      VALUES(@userId, @responses)
      ON CONFLICT("userId") DO UPDATE SET "responses" = excluded."responses"
        `).run({
      userId,
      responses: JSON.stringify(data),
    });
  }

  async getAllQolSurveyResponses(): Promise<Record<string, QolSurveyResponseEntity>> {
    const rows = this.db.prepare('SELECT "userId", "responses" FROM "qolSurvey"').all() as { userId: string; responses: string }[];
    const result: Record<string, QolSurveyResponseEntity> = {};
    for (const row of rows) {
      if (row.responses) {
        try {
          result[row.userId] = JSON.parse(row.responses);
        } catch (e) {
          console.error(`Failed to parse QoL response for user ${row.userId}`, e);
        }
      }
    }
    return result;
  }

  // Filters
  async getFilters(): Promise<FilterStateEntity | null> {
    const row = this.db.prepare('SELECT data FROM "filters" WHERE "id" = 1').get() as { data?: string } | undefined;
    return row?.data ? JSON.parse(row.data) : null;
  }

  async saveFilters(data: FilterStateEntity): Promise<void> {
    this.db.prepare(`
      INSERT INTO "filters"("id", "data")
      VALUES(1, @data)
      ON CONFLICT("id") DO UPDATE SET "data" = excluded."data"
        `).run({ data: JSON.stringify(data) });
  }

  async clearFilters(): Promise<void> {
    this.db.prepare('DELETE FROM "filters" WHERE "id" = 1').run();
  }

  async hasPendingLegacyScopes(rootScopeId: string): Promise<boolean> {
    if (rootScopeId === 'root') return false;
    return Boolean(
      this.db
        .prepare(LEGACY_SCOPES_PENDING_SQL)
        .get(rootScopeId, rootScopeId, rootScopeId, rootScopeId, rootScopeId, rootScopeId),
    );
  }

  async findStrandedLegacyScopes(rootScopeId: string): Promise<string[]> {
    if (rootScopeId === 'root') return [];
    const stranded: string[] = [];
    // One-row-per-scope tables: the admin migration preserves a legacy 'root'
    // row when a real-root row already exists (rollback safety), so it can no
    // longer be renamed and must be reconciled by hand.
    for (const table of LEGACY_ONE_ROW_TABLES) {
      const row = this.db
        .prepare(
          `SELECT 1 FROM "${table}" WHERE "scopeCircleId" = 'root' AND EXISTS (SELECT 1 FROM "${table}" WHERE "scopeCircleId" = ?)`,
        )
        .get(rootScopeId);
      if (row) stranded.push(table);
    }
    // The legacy single-row `sprintState` is preserved after a successful copy
    // so a rolled-back pre-upgrade replica still reads sprint ceremony state.
    // The `legacyScopeMigrations` marker distinguishes that completed copy from a
    // skipped one (a scoped sprint write created a real-root row first).
    const legacySprint = this.db
      .prepare(
        `SELECT 1 FROM "sprintState"
           WHERE "id" = 1 AND "data" IS NOT NULL
             AND EXISTS (SELECT 1 FROM "sprintStateScoped" WHERE "scopeCircleId" = ?)
             AND NOT EXISTS (SELECT 1 FROM "legacyScopeMigrations" WHERE "name" = 'sprintState')`,
      )
      .get(rootScopeId);
    if (legacySprint) stranded.push('sprintState');
    // Pre-scope well-being rows keyed by (sprintId, userId) cannot move under a
    // real-root row for the same sprint and user without violating the key, so
    // those conflicts are preserved for manual reconciliation.
    const shadowedWellbeing = this.db
      .prepare(buildWellbeingStrandedSql(() => '?'))
      .get(rootScopeId);
    if (shadowedWellbeing) stranded.push('sprintWellbeing');
    return stranded;
  }

  /**
   * Finalize the scoped `sprintWellbeing` primary key. Boot only adds the scope
   * column and the scoped unique index so a mixed-version deploy keeps
   * pre-upgrade replicas working; this operator-triggered step rebuilds the
   * table with the scoped primary key once every replica runs the new version.
   */
  private finalizeSprintWellbeingKey(): void {
    const columns = this.db
      .prepare('PRAGMA table_info("sprintWellbeing")')
      .all() as { name: string; pk: number }[];
    if (columns.length === 0) return;
    const pkColumns = columns.filter((column) => column.pk > 0);
    if (isScopedWellbeingKey(pkColumns.map((column) => column.name))) return;
    // SQLite DDL is transactional, so wrapping the rebuild (and dropping any
    // stale temp table from an interrupted attempt) keeps a crash from losing
    // shipped responses or blocking the next run on CREATE TABLE.
    this.db.exec('BEGIN');
    try {
      if (!columns.some((column) => column.name === 'scopeCircleId')) {
        this.db.exec(
          `ALTER TABLE "sprintWellbeing" ADD COLUMN "scopeCircleId" TEXT NOT NULL DEFAULT 'root'`,
        );
      }
      this.db.exec(`
        DROP TABLE IF EXISTS "sprintWellbeing_new";
        ${sprintWellbeingTableSql('sprintWellbeing_new')};
        INSERT INTO "sprintWellbeing_new"("scopeCircleId", "sprintId", "userId", "answers", "submittedAt")
          SELECT "scopeCircleId", "sprintId", "userId", "answers", "submittedAt" FROM "sprintWellbeing";
        DROP TABLE "sprintWellbeing";
        ALTER TABLE "sprintWellbeing_new" RENAME TO "sprintWellbeing";
        `);
      this.db.exec('COMMIT');
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // The transaction may already be closed; the original error is what matters.
      }
      throw error;
    }
  }

  async migrateLegacyScopes(rootScopeId: string): Promise<void> {
    // Finalize the scoped key before any early return: the additive boot
    // migration defers this destructive rebuild until the operator runs it.
    this.finalizeSprintWellbeingKey();
    if (rootScopeId === 'root') return;
    // Cheap idempotency guard: skip the full-table rewrite once nothing is left
    // under the legacy 'root' sentinel (or NULL for tasks).
    if (!this.db.prepare(LEGACY_SCOPES_PENDING_SQL).get(rootScopeId, rootScopeId, rootScopeId, rootScopeId, rootScopeId, rootScopeId)) return;
    // `node:sqlite` is synchronous, so a single full-table transaction blocks the
    // event loop (and every other request) for the whole rewrite. Split it into
    // short per-phase transactions and yield between them; every phase is
    // idempotent, so an interrupted run safely resumes on the next call.
    const runInTransaction = <T>(fn: () => T): T => {
      this.db.exec('BEGIN');
      try {
        const result = fn();
        this.db.exec('COMMIT');
        return result;
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    };
    const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

    // Phase 1: copy the legacy single-row sprint state into the scoped table.
    // Only when no root-scoped destination row already exists. Preserve the
    // legacy source row so a rolled-back pre-upgrade replica still reads sprint
    // ceremony state; record completion in `legacyScopeMigrations` so a skipped
    // copy is still distinguishable from a successful one in findStrandedLegacyScopes.
    runInTransaction(() => {
      const result = this.db.prepare(`INSERT OR IGNORE INTO "sprintStateScoped"("scopeCircleId", "data") SELECT 'root', "data" FROM "sprintState" WHERE "id" = 1 AND "data" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "sprintStateScoped" WHERE "scopeCircleId" IN ('root', ?))`).run(rootScopeId);
      if (Number(result.changes) > 0) {
        this.db.prepare(`INSERT OR REPLACE INTO "legacyScopeMigrations"("name", "completedAt") VALUES ('sprintState', ?)`).run(new Date().toISOString());
      }
    });
    await yieldToEventLoop();

    // Phase 2: place legacy role-linked tasks in the role's enclosing circle.
    // One transaction (and a yield) per role keeps the synchronous rewrite from
    // blocking the event loop for the whole workspace and releases locks early;
    // each UPDATE is idempotent and the phase resumes safely.
    const circles = this.db.prepare('SELECT "id", "parentId", "nodeType" FROM "circles"').all() as Array<{ id: string; parentId: string | null; nodeType: string }>;
    const roleRows = this.db.prepare('SELECT DISTINCT "roleId" FROM "tasks" WHERE "roleId" IS NOT NULL').all() as Array<{ roleId: string }>;
    for (const { roleId } of roleRows) {
      const scopeId = nearestScopeId(circles, roleId);
      if (!scopeId) continue;
      runInTransaction(() => {
        // Only the legacy sentinel/NULL is unmigrated. Including the real
        // root scope id here would re-run the placement on every startup and
        // silently pull a deliberately root-scoped role task into the role's
        // circle each boot.
        this.db.prepare('UPDATE "tasks" SET "scopeCircleId" = ? WHERE "roleId" = ? AND ("scopeCircleId" IS NULL OR "scopeCircleId" = \'root\')').run(scopeId, roleId);
      });
      await yieldToEventLoop();
    }
    await yieldToEventLoop();

    // Phase 3: rewrite each legacy-scoped table in bounded batches. `node:sqlite`
    // is synchronous, so a single full-table UPDATE would block the event loop;
    // each batch commits separately and yields before the next.
    for (const table of LEGACY_SCOPED_TABLES) {
      for (;;) {
        const changes = runInTransaction(() =>
          this.db.prepare(`UPDATE "${table}" SET "scopeCircleId" = ? WHERE "id" IN (SELECT "id" FROM "${table}" WHERE "scopeCircleId" = 'root' OR "scopeCircleId" IS NULL LIMIT ?)`).run(rootScopeId, LEGACY_MIGRATION_BATCH_SIZE).changes,
        );
        if (Number(changes) === 0) break;
        await yieldToEventLoop();
      }
    }

    // Phase 4: rename the one-row-per-scope tables when no destination exists.
    runInTransaction(() => {
      const sprintTarget = this.db.prepare('SELECT 1 FROM "sprintStateScoped" WHERE "scopeCircleId" = ?').get(rootScopeId);
      // If a destination row already exists, keep the legacy 'root' row instead
      // of deleting it. Deleting silently discarded state that a mixed-version
      // rollout could still write under 'root', and made rollback unsafe.
      if (!sprintTarget) this.db.prepare(`UPDATE "sprintStateScoped" SET "scopeCircleId" = ? WHERE "scopeCircleId" = 'root'`).run(rootScopeId);
      for (const table of LEGACY_BOARD_TABLES) {
        const target = this.db.prepare(`SELECT 1 FROM "${table}" WHERE "scopeCircleId" = ?`).get(rootScopeId);
        // Preserve the legacy 'root' row when a destination row exists; do not
        // delete it (see sprint state note above).
        if (!target) this.db.prepare(`UPDATE "${table}" SET "scopeCircleId" = ? WHERE "scopeCircleId" = 'root'`).run(rootScopeId);
      }
    });

    // Phase 5: move pre-scope well-being rows to the real root scope in bounded
    // batches. `node:sqlite` is synchronous, so a single full-table UPDATE would
    // block the event loop; each batch commits separately and yields before the
    // next. Skip a row that already has a real-root counterpart so the composite
    // primary key is never violated and no response is discarded;
    // findStrandedLegacyScopes reports those conflicts for manual reconciliation.
    for (;;) {
      const changes = runInTransaction(() =>
        this.db
          .prepare(buildWellbeingMoveSql(() => '?'))
          .run(rootScopeId, rootScopeId, rootScopeId, LEGACY_MIGRATION_BATCH_SIZE).changes,
      );
      if (Number(changes) === 0) break;
      await yieldToEventLoop();
    }
  }

  // Fertilization Board
  async getFertilizationBoardState(scopeCircleId = 'root'): Promise<FertilizationBoardEntity | null> {
    const row = this.db.prepare('SELECT data FROM "fertilizationBoard" WHERE "scopeCircleId" = ?').get(scopeCircleId) as { data?: string } | undefined;
    return row?.data ? { ...JSON.parse(row.data), scopeCircleId } : null;
  }

  async getFertilizationBoardColumnOrder(scopeCircleId = 'root'): Promise<string[] | undefined> {
    const row = this.db
      .prepare(`SELECT json_extract("data", '$.columnOrder') AS "columnOrder" FROM "fertilizationBoard" WHERE "scopeCircleId" = ?`)
      .get(scopeCircleId) as { columnOrder?: unknown } | undefined;
    return parseStoredColumnOrder(row?.columnOrder);
  }

  async updateFertilizationBoardState(state: FertilizationBoardEntity, scopeCircleId = 'root'): Promise<void> {
    this.db.prepare(`
      INSERT INTO "fertilizationBoard"("id", "scopeCircleId", "data")
      VALUES((SELECT COALESCE(MAX("id"), 0) + 1 FROM "fertilizationBoard"), @scopeCircleId, @data)
      ON CONFLICT("scopeCircleId") DO UPDATE SET "data" = excluded."data"
        `).run({ scopeCircleId, data: JSON.stringify({ ...state, scopeCircleId }) });
  }

  // Dream Board
  async getDreamBoardState(scopeCircleId = 'root'): Promise<DreamBoardEntity | null> {
    const row = this.db.prepare('SELECT data FROM "dreamBoard" WHERE "scopeCircleId" = ?').get(scopeCircleId) as { data?: string } | undefined;
    return row?.data ? { ...JSON.parse(row.data), scopeCircleId } : null;
  }

  async getDreamBoardColumnOrder(scopeCircleId = 'root'): Promise<string[] | undefined> {
    const row = this.db
      .prepare(`SELECT json_extract("data", '$.columnOrder') AS "columnOrder" FROM "dreamBoard" WHERE "scopeCircleId" = ?`)
      .get(scopeCircleId) as { columnOrder?: unknown } | undefined;
    return parseStoredColumnOrder(row?.columnOrder);
  }

  async updateDreamBoardState(state: DreamBoardEntity, scopeCircleId = 'root'): Promise<void> {
    this.db.prepare(`
      INSERT INTO "dreamBoard"("id", "scopeCircleId", "data")
      VALUES((SELECT COALESCE(MAX("id"), 0) + 1 FROM "dreamBoard"), @scopeCircleId, @data)
      ON CONFLICT("scopeCircleId") DO UPDATE SET "data" = excluded."data"
        `).run({ scopeCircleId, data: JSON.stringify({ ...state, scopeCircleId }) });
  }

  // Board snapshots
  private queryBoardSnapshots(
    boardType: BoardSnapshotType,
    scopeCircleId: string,
    includeContent: boolean,
  ): Record<string, unknown>[] {
    const columns = includeContent
      ? `${BOARD_SNAPSHOT_SELECT_COLUMNS}, "data"`
      : BOARD_SNAPSHOT_SELECT_COLUMNS;
    return this.db
      .prepare(
        `SELECT ${columns}
         FROM "boardSnapshots"
         WHERE "boardType" = ? AND COALESCE("scopeCircleId", 'root') = ?
         ORDER BY "createdAt" DESC, "id" DESC`,
      )
      .all(boardType, scopeCircleId) as Record<string, unknown>[];
  }

  async listBoardSnapshots(boardType: BoardSnapshotType, scopeCircleId = 'root'): Promise<BoardSnapshotSummary[]> {
    return this.queryBoardSnapshots(boardType, scopeCircleId, false).map(row => snapshotRowToSummary(row));
  }

  async listBoardSnapshotsWithContent(
    boardType: BoardSnapshotType,
    scopeCircleId = 'root',
  ): Promise<BoardSnapshot[]> {
    return this.queryBoardSnapshots(boardType, scopeCircleId, true).map(row =>
      snapshotRowToSnapshot(row, JSON.parse(String(row.data)) as BoardSnapshot['content']),
    );
  }

  async getBoardSnapshot(id: string): Promise<BoardSnapshot | null> {
    const row = this.db
      .prepare('SELECT * FROM "boardSnapshots" WHERE "id" = ?')
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return snapshotRowToSnapshot(row, JSON.parse(String(row.data)) as BoardSnapshot['content']);
  }

  private pruneBoardSnapshots(boardType: BoardSnapshotType, scopeCircleId = 'root'): void {
    this.db
      .prepare(
        `DELETE FROM "boardSnapshots"
         WHERE "boardType" = ? AND COALESCE("scopeCircleId", 'root') = ? AND "id" NOT IN (
           SELECT "id" FROM "boardSnapshots"
           WHERE "boardType" = ? AND COALESCE("scopeCircleId", 'root') = ?
           ORDER BY "createdAt" DESC, "id" DESC
           LIMIT ?
         )`,
      )
      .run(boardType, scopeCircleId, boardType, scopeCircleId, MAX_SNAPSHOTS_PER_BOARD);
  }

  private insertBoardSnapshot(snapshot: BoardSnapshot): void {
    this.db
      .prepare(
        `INSERT INTO "boardSnapshots"
           ("id", "boardType", "scopeCircleId", "title", "createdAt", "createdBy", "createdByLabel", "trigger",
            "schemaVersion", "cardCount", "groupCount", "sizeBytes", "data")
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        snapshot.id,
        snapshot.boardType,
        snapshot.scopeCircleId ?? 'root',
        snapshot.title,
        snapshot.createdAt,
        snapshot.createdBy,
        snapshot.createdByLabel,
        snapshot.trigger,
        snapshot.schemaVersion,
        snapshot.cardCount,
        snapshot.groupCount,
        snapshot.sizeBytes,
        JSON.stringify(snapshot.content),
      );
  }

  async createBoardSnapshot(input: CreateBoardSnapshotInput): Promise<BoardSnapshotSummary> {
    this.db.exec('BEGIN');
    try {
      // Assign createdAt strictly greater than the newest stored snapshot so the
      // new row cannot be pruned as a tie-break loser (same-millisecond saves) or
      // below a future-dated imported snapshot, which would delete it while the
      // caller still reports success.
      const latestRow = this.db
        .prepare('SELECT MAX("createdAt") AS "latest" FROM "boardSnapshots" WHERE "boardType" = ?')
        .get(input.boardType) as { latest?: string | null } | undefined;
      const latestMs = latestRow?.latest ? Date.parse(latestRow.latest) || 0 : 0;
      const createdAt = nextSnapshotCreatedAt(latestMs);
      const snapshot = withSnapshotMetrics({
        id: randomUUID(),
        boardType: input.boardType,
        scopeCircleId: input.scopeCircleId ?? 'root',
        title: input.title,
        createdAt,
        createdBy: input.createdBy,
        createdByLabel: input.createdByLabel,
        trigger: input.trigger,
        schemaVersion: input.schemaVersion,
        content: input.content,
      } as BoardSnapshot);

      this.insertBoardSnapshot(snapshot);
      this.pruneBoardSnapshots(input.boardType, input.scopeCircleId ?? 'root');
      const summary = snapshotRowToSummary(snapshot as unknown as Record<string, unknown>);
      this.db.exec('COMMIT');
      return summary;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async renameBoardSnapshot(id: string, title: string): Promise<void> {
    const result = this.db
      .prepare('UPDATE "boardSnapshots" SET "title" = ? WHERE "id" = ?')
      .run(title, id);
    if (result.changes === 0) {
      throw new BoardSnapshotNotFoundError();
    }
  }

  async deleteBoardSnapshot(id: string): Promise<void> {
    const result = this.db.prepare('DELETE FROM "boardSnapshots" WHERE "id" = ?').run(id);
    if (result.changes === 0) {
      throw new BoardSnapshotNotFoundError();
    }
  }

  private applyBoardSnapshotImportRows(
    boardType: BoardSnapshotType,
    snapshots: BoardSnapshot[],
    replaceScopes?: string[],
  ): void {
    const { replaceScopes: scopes, pruneScopes } = resolveSnapshotImportScopes(snapshots, replaceScopes);
    for (const scope of scopes) {
      this.db.prepare('DELETE FROM "boardSnapshots" WHERE "boardType" = ? AND COALESCE("scopeCircleId", \'root\') = ?').run(boardType, scope);
    }
    for (const snapshot of snapshots) {
      if (snapshot.boardType !== boardType) continue;
      this.insertBoardSnapshot(withSnapshotMetrics(snapshot));
    }
    for (const scope of pruneScopes) this.pruneBoardSnapshots(boardType, scope);
  }

  async importBoardSnapshots(
    boardType: BoardSnapshotType,
    snapshots: BoardSnapshot[],
    replaceScopes?: string[],
  ): Promise<void> {
    this.db.exec('BEGIN');
    try {
      this.applyBoardSnapshotImportRows(boardType, snapshots, replaceScopes);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async createBoardSnapshotImportSession(sessionId: string, userId: string, now = Date.now()): Promise<void> {
    this.db.exec('BEGIN');
    try {
      const cutoff = now - SNAPSHOT_IMPORT_SESSION_TTL_MS;
      this.db.prepare(
        'DELETE FROM "boardSnapshotImportBatches" WHERE "sessionId" IN (SELECT "id" FROM "boardSnapshotImportSessions" WHERE "createdAt" < ?)',
      ).run(cutoff);
      this.db.prepare('DELETE FROM "boardSnapshotImportSessions" WHERE "createdAt" < ?').run(cutoff);
      this.db.prepare(
        'INSERT INTO "boardSnapshotImportSessions" ("id", "userId", "createdAt", "totalBytes", "scopes") VALUES (?, ?, ?, 0, ?)',
      ).run(sessionId, userId, now, '[]');
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async stageBoardSnapshotImportBatch(
    sessionId: string,
    userId: string,
    boardType: BoardSnapshotType,
    snapshots: BoardSnapshot[],
    replaceScopes: string[] | undefined,
    now = Date.now(),
  ): Promise<void> {
    const payload = JSON.stringify({ snapshots, replaceScopes });
    const payloadBytes = Buffer.byteLength(payload, 'utf8');
    this.db.exec('BEGIN');
    try {
      const session = this.db.prepare(
        'SELECT "userId", "createdAt", "totalBytes", "scopes" FROM "boardSnapshotImportSessions" WHERE "id" = ?',
      ).get(sessionId) as
        | { userId: string; createdAt: number; totalBytes: number; scopes: string }
        | undefined;
      if (!isSnapshotImportSessionActive(session, userId, now)) {
        throw new SnapshotImportSessionNotFoundError();
      }
      const countRow = this.db.prepare(
        'SELECT COUNT(*) AS "count" FROM "boardSnapshotImportBatches" WHERE "sessionId" = ?',
      ).get(sessionId) as { count: number };
      const nextTotalBytes = assertSnapshotImportBatchWithinLimits(
        Number(countRow.count),
        Number(session.totalBytes),
        payloadBytes,
      );
      const seqRow = this.db.prepare(
        'SELECT COALESCE(MAX("seq"), -1) + 1 AS "next" FROM "boardSnapshotImportBatches" WHERE "sessionId" = ?',
      ).get(sessionId) as { next: number };
      this.db.prepare(
        'INSERT INTO "boardSnapshotImportBatches" ("sessionId", "seq", "boardType", "payload") VALUES (?, ?, ?, ?)',
      ).run(sessionId, Number(seqRow.next), boardType, payload);
      const scopes = accumulateSnapshotImportScopes(
        parseSnapshotImportSessionScopes(session.scopes),
        snapshots,
        replaceScopes,
      );
      this.db.prepare(
        'UPDATE "boardSnapshotImportSessions" SET "totalBytes" = ?, "scopes" = ? WHERE "id" = ?',
      ).run(nextTotalBytes, JSON.stringify(scopes), sessionId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async getBoardSnapshotImportSession(
    sessionId: string,
    userId: string,
    now = Date.now(),
  ): Promise<{ scopes: string[] } | null> {
    const session = this.db.prepare(
      'SELECT "userId", "createdAt", "scopes" FROM "boardSnapshotImportSessions" WHERE "id" = ?',
    ).get(sessionId) as { userId: string; createdAt: number; scopes: string } | undefined;
    if (!isSnapshotImportSessionActive(session, userId, now)) {
      return null;
    }
    return { scopes: parseSnapshotImportSessionScopes(session.scopes) };
  }

  async commitBoardSnapshotImportSession(sessionId: string, userId: string, now = Date.now()): Promise<void> {
    this.db.exec('BEGIN');
    try {
      const session = this.db.prepare(
        'SELECT "userId", "createdAt" FROM "boardSnapshotImportSessions" WHERE "id" = ?',
      ).get(sessionId) as { userId: string; createdAt: number } | undefined;
      if (!isSnapshotImportSessionActive(session, userId, now)) {
        throw new SnapshotImportSessionNotFoundError();
      }
      const rows = this.db.prepare(
        'SELECT "boardType", "payload" FROM "boardSnapshotImportBatches" WHERE "sessionId" = ? ORDER BY "seq" ASC',
      ).all(sessionId) as Array<{ boardType: BoardSnapshotType; payload: string }>;
      const byBoard = mergeSnapshotImportBatches(rows);
      for (const [boardType, entry] of byBoard) {
        this.applyBoardSnapshotImportRows(boardType, entry.snapshots, [...entry.replaceScopes]);
      }
      this.db.prepare('DELETE FROM "boardSnapshotImportBatches" WHERE "sessionId" = ?').run(sessionId);
      this.db.prepare('DELETE FROM "boardSnapshotImportSessions" WHERE "id" = ?').run(sessionId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async abortBoardSnapshotImportSession(sessionId: string, userId: string): Promise<void> {
    this.db.exec('BEGIN');
    try {
      this.db.prepare(
        'DELETE FROM "boardSnapshotImportBatches" WHERE "sessionId" IN (SELECT "id" FROM "boardSnapshotImportSessions" WHERE "id" = ? AND "userId" = ?)',
      ).run(sessionId, userId);
      this.db.prepare('DELETE FROM "boardSnapshotImportSessions" WHERE "id" = ? AND "userId" = ?').run(sessionId, userId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // Salary Board
  async getSalaryBoardState(scopeCircleId = 'root'): Promise<SalaryBoardEntity | null> {
    const row = this.db.prepare('SELECT data FROM "salaryBoard" WHERE "scopeCircleId" = ?').get(scopeCircleId) as { data?: string } | undefined;
    return row?.data ? { ...JSON.parse(row.data), scopeCircleId } : null;
  }

  async updateSalaryBoardState(state: SalaryBoardEntity, scopeCircleId = 'root'): Promise<void> {
    this.db.prepare(`
      INSERT INTO "salaryBoard"("id", "scopeCircleId", "data")
      VALUES((SELECT COALESCE(MAX("id"), 0) + 1 FROM "salaryBoard"), @scopeCircleId, @data)
      ON CONFLICT("scopeCircleId") DO UPDATE SET "data" = excluded."data"
        `).run({ scopeCircleId, data: JSON.stringify({ ...state, scopeCircleId }) });
  }

  // Sprint ceremony
  /**
   * Synchronous per-scope document read plus artifact projection. Shared by the
   * async getter and the update transaction, which must stay await-free so the
   * BEGIN IMMEDIATE ... COMMIT section cannot interleave with another handler.
   */
  private readSprintState(scopeCircleId: string): SprintStateEntity | null {
    const row = this.db
      .prepare('SELECT data, serverArtifacts FROM "sprintStateScoped" WHERE "scopeCircleId" = ?')
      .get(scopeCircleId) as { data?: string; serverArtifacts?: string | null } | undefined;
    if (!row?.data) return null;
    return applyStoredSprintArtifacts(
      { ...JSON.parse(row.data), scopeCircleId },
      parseSprintArtifacts(row.serverArtifacts),
    );
  }

  async getSprintState(scopeCircleId = 'root'): Promise<SprintStateEntity | null> {
    return this.readSprintState(scopeCircleId);
  }

  async getAllSprintStates(): Promise<SprintStateEntity[]> {
    const rows = this.db
      .prepare('SELECT scopeCircleId, data, serverArtifacts FROM "sprintStateScoped"')
      .all() as { scopeCircleId: string; data?: string; serverArtifacts?: string | null }[];
    return rows
      .filter((row) => row.data)
      .map((row) =>
        applyStoredSprintArtifacts(
          { ...JSON.parse(row.data as string), scopeCircleId: row.scopeCircleId },
          parseSprintArtifacts(row.serverArtifacts),
        ),
      );
  }

  async updateSprintState(
    state: SprintStateEntity,
    scopeCircleId = 'root',
    options: { mergeServerArtifacts?: boolean } = {},
  ): Promise<void> {
    // IMMEDIATE takes the write lock before the read so the artifact merge and
    // the upsert cannot interleave with another process sharing this file. The
    // stored document is read inside the transaction (never from a caller
    // snapshot taken before the lock) so a concurrent close is always merged.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      let next = state;
      if (options.mergeServerArtifacts !== false) {
        next = mergeServerOwnedSprintArtifacts(state, this.readSprintState(scopeCircleId));
      }
      this.db.prepare(`
      INSERT INTO "sprintStateScoped"("scopeCircleId", "data", "serverArtifacts")
      VALUES(@scopeCircleId, @data, @serverArtifacts)
      ON CONFLICT("scopeCircleId") DO UPDATE SET
        "data" = excluded."data",
        "serverArtifacts" = excluded."serverArtifacts"
        `).run({
          scopeCircleId,
          data: JSON.stringify({ ...next, scopeCircleId }),
          serverArtifacts: JSON.stringify(collectSprintArtifacts(next)),
        });
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async compareAndUpdateSprintState(
    state: SprintStateEntity,
    expectedUpdatedAt: string | null,
    scopeCircleId = 'root',
  ): Promise<boolean> {
    // IMMEDIATE takes the write lock before the read so another server process
    // sharing this file cannot commit between our compare and our write.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare('SELECT data FROM "sprintStateScoped" WHERE "scopeCircleId" = ?').get(scopeCircleId) as
        | { data?: string }
        | undefined;
      const current = row?.data ? (JSON.parse(row.data) as SprintStateEntity) : null;
      if ((current?.updatedAt ?? null) !== expectedUpdatedAt) {
        this.db.exec('ROLLBACK');
        return false;
      }

      this.db.prepare(`
        INSERT INTO "sprintStateScoped"("scopeCircleId", "data", "serverArtifacts")
        VALUES(@scopeCircleId, @data, @serverArtifacts)
        ON CONFLICT("scopeCircleId") DO UPDATE SET
          "data" = excluded."data",
          "serverArtifacts" = excluded."serverArtifacts"
          `).run({
            scopeCircleId,
            data: JSON.stringify({ ...state, scopeCircleId }),
            serverArtifacts: JSON.stringify(collectSprintArtifacts(state)),
          });
      this.db.exec('COMMIT');
      return true;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async getSprintWellbeing(scopeCircleId: string, sprintId: string): Promise<SprintWellbeingRecord[]> {
    const rows = this.db.prepare(
      'SELECT "userId", "answers", "submittedAt" FROM "sprintWellbeing" WHERE "scopeCircleId" = ? AND "sprintId" = ?',
    ).all(scopeCircleId, sprintId) as { userId: string; answers: string; submittedAt: string }[];
    return rows.map((row) => ({
      userId: row.userId,
      answers: JSON.parse(row.answers) as number[],
      submittedAt: row.submittedAt,
    }));
  }

  async hasSprintWellbeing(
    scopeCircleId: string,
    sprintId: string,
    userId: string,
  ): Promise<boolean> {
    const row = this.db
      .prepare(
        'SELECT 1 FROM "sprintWellbeing" WHERE "scopeCircleId" = ? AND "sprintId" = ? AND "userId" = ? LIMIT 1',
      )
      .get(scopeCircleId, sprintId, userId);
    return Boolean(row);
  }

  async submitSprintWellbeing(
    scopeCircleId: string,
    sprintId: string,
    userId: string,
    answers: number[],
  ): Promise<void> {
    this.db.prepare(`
      INSERT INTO "sprintWellbeing"("scopeCircleId", "sprintId", "userId", "answers", "submittedAt")
      VALUES(?, ?, ?, ?, ?)
      ON CONFLICT("scopeCircleId", "sprintId", "userId") DO UPDATE SET
        "answers" = excluded."answers",
        "submittedAt" = excluded."submittedAt"
        `).run(scopeCircleId, sprintId, userId, JSON.stringify(answers), new Date().toISOString());
  }

  async getSprintRetroContributions(
    scopeCircleId: string,
    sprintId: string,
    userId?: string,
  ): Promise<SprintRetroContributionRecord[]> {
    // Before the sprint closes only the caller's own row is exposed, so filter
    // it out in SQL rather than transferring every contributor's text just to
    // discard it in `buildSprintRetroStatus`.
    let sql =
      'SELECT "userId", "fields", "updatedAt" FROM "sprintRetroContribution" WHERE "scopeCircleId" = ? AND "sprintId" = ?';
    if (userId) sql += ' AND "userId" = ?';
    sql += ' ORDER BY "updatedAt" ASC';
    const rows = this.db.prepare(sql).all(
      ...(userId ? [scopeCircleId, sprintId, userId] : [scopeCircleId, sprintId]),
    ) as { userId: string; fields: string; updatedAt: string }[];
    return rows.map((row) => ({
      userId: row.userId,
      fields: JSON.parse(row.fields) as Record<string, string>,
      updatedAt: row.updatedAt,
    }));
  }

  async upsertSprintRetroContribution(
    scopeCircleId: string,
    sprintId: string,
    userId: string,
    fields: Record<string, string>,
  ): Promise<void> {
    this.db.prepare(`
      INSERT INTO "sprintRetroContribution"("scopeCircleId", "sprintId", "userId", "fields", "updatedAt")
      VALUES(?, ?, ?, ?, ?)
      ON CONFLICT("scopeCircleId", "sprintId", "userId")
      DO UPDATE SET "fields" = excluded."fields", "updatedAt" = excluded."updatedAt"
        `).run(scopeCircleId, sprintId, userId, JSON.stringify(fields), new Date().toISOString());
  }

  async getAllSprintRetroContributions(
    scopeCircleId: string,
  ): Promise<SprintRetroContributionExport[]> {
    const rows = this.db.prepare(
      'SELECT "sprintId", "userId", "fields", "updatedAt" FROM "sprintRetroContribution" WHERE "scopeCircleId" = ? ORDER BY "sprintId" ASC, "updatedAt" ASC',
    ).all(scopeCircleId) as { sprintId: string; userId: string; fields: string; updatedAt: string }[];
    return rows.map((row) => ({
      sprintId: row.sprintId,
      userId: row.userId,
      fields: JSON.parse(row.fields) as SprintRetroContributionExport['fields'],
      updatedAt: row.updatedAt,
    }));
  }

  async importSprintRetroContributions(
    scopeCircleId: string,
    records: readonly SprintRetroContributionExport[],
  ): Promise<void> {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM "sprintRetroContribution" WHERE "scopeCircleId" = ?').run(scopeCircleId);
      const insert = this.db.prepare(`
        INSERT INTO "sprintRetroContribution"("scopeCircleId", "sprintId", "userId", "fields", "updatedAt")
        VALUES(?, ?, ?, ?, ?)
      `);
      for (const record of records) {
        insert.run(
          scopeCircleId,
          record.sprintId,
          record.userId,
          JSON.stringify(record.fields ?? {}),
          record.updatedAt,
        );
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // Auth sessions
  async createSession(session: SessionRecord): Promise<void> {
    this.db.prepare(`
      INSERT INTO "sessions"("idHash", "userId", "csrfSecret", "claims", "createdAt", "expiresAt", "lastSeenAt", "revokedAt")
      VALUES(@idHash, @userId, @csrfSecret, @claims, @createdAt, @expiresAt, @lastSeenAt, @revokedAt)
    `).run({
      idHash: session.idHash,
      userId: session.userId,
      csrfSecret: session.csrfSecret,
      claims: JSON.stringify(session.claims),
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
      lastSeenAt: session.lastSeenAt,
      revokedAt: session.revokedAt,
    });
  }

  async getSession(idHash: string): Promise<SessionRecord | null> {
    const row = this.db.prepare('SELECT * FROM "sessions" WHERE "idHash" = ?').get(idHash) as
      | { idHash: string; userId: string; csrfSecret: string; claims: string; createdAt: string; expiresAt: string; lastSeenAt: string; revokedAt: string | null }
      | undefined;
    if (!row) return null;
    return {
      idHash: row.idHash,
      userId: row.userId,
      csrfSecret: row.csrfSecret,
      claims: JSON.parse(row.claims || '{}'),
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      lastSeenAt: row.lastSeenAt,
      revokedAt: row.revokedAt ?? null,
    };
  }

  async touchSession(idHash: string, lastSeenAt: string): Promise<void> {
    this.db.prepare('UPDATE "sessions" SET "lastSeenAt" = ? WHERE "idHash" = ?').run(lastSeenAt, idHash);
  }

  async revokeSession(idHash: string): Promise<void> {
    this.db.prepare('UPDATE "sessions" SET "revokedAt" = ? WHERE "idHash" = ?').run(new Date().toISOString(), idHash);
  }

  async deleteExpiredSessions(now: string): Promise<void> {
    this.db.prepare('DELETE FROM "sessions" WHERE "expiresAt" < ?').run(now);
  }

  // Access control
  private mapAccessRoleRow(row: AccessRoleDbRow): AccessRoleEntity {
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? undefined,
      permissions: JSON.parse(row.permissions),
      parentRoleIds: JSON.parse(row.parentRoleIds),
      features: JSON.parse(row.features),
      system: Boolean(row.system),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapAccessGrantRow(row: AccessGrantDbRow): AccessGrantEntity {
    return {
      id: row.id,
      userId: row.userId,
      roleId: row.roleId,
      scopeCircleId: row.scopeCircleId,
      effect: row.effect,
      includeDescendants: Boolean(row.includeDescendants),
      createdBy: row.createdBy ?? undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async listAccessRoles(): Promise<AccessRoleEntity[]> {
    const rows = this.db.prepare('SELECT * FROM "accessRoles" ORDER BY "system" DESC, "name" ASC')
      .all() as unknown as AccessRoleDbRow[];
    return rows.map((row) => this.mapAccessRoleRow(row));
  }

  async upsertAccessRole(role: AccessRoleEntity): Promise<AccessRoleEntity> {
    const now = new Date().toISOString();
    const entity: AccessRoleEntity = {
      ...role,
      createdAt: role.createdAt || now,
      updatedAt: now,
    };
    this.db.prepare(`
      INSERT INTO "accessRoles"("id", "name", "description", "permissions", "parentRoleIds", "features", "system", "createdAt", "updatedAt")
      VALUES(@id, @name, @description, @permissions, @parentRoleIds, @features, @system, @createdAt, @updatedAt)
      ON CONFLICT("id") DO UPDATE SET
        "name" = excluded."name",
        "description" = excluded."description",
        "permissions" = excluded."permissions",
        "parentRoleIds" = excluded."parentRoleIds",
        "features" = excluded."features",
        "system" = excluded."system",
        "updatedAt" = excluded."updatedAt"
    `).run({
      id: entity.id,
      name: entity.name,
      description: entity.description ?? null,
      permissions: JSON.stringify(entity.permissions),
      parentRoleIds: JSON.stringify(entity.parentRoleIds),
      features: JSON.stringify(entity.features),
      system: entity.system ? 1 : 0,
      createdAt: entity.createdAt,
      updatedAt: entity.updatedAt,
    });
    return entity;
  }

  async deleteAccessRole(roleId: string): Promise<void> {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM "accessGrants" WHERE "roleId" = ?').run(roleId);
      this.db.prepare('DELETE FROM "accessRoles" WHERE "id" = ?').run(roleId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async importAccessRoles(roles: AccessRoleEntity[]): Promise<void> {
    this.db.exec('BEGIN');
    try {
      const stmt = this.db.prepare(`
        INSERT INTO "accessRoles"("id", "name", "description", "permissions", "parentRoleIds", "features", "system", "createdAt", "updatedAt")
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT("id") DO UPDATE SET
          "name" = excluded."name",
          "description" = excluded."description",
          "permissions" = excluded."permissions",
          "parentRoleIds" = excluded."parentRoleIds",
          "features" = excluded."features",
          "system" = excluded."system",
          "updatedAt" = excluded."updatedAt"
      `);
      for (const role of roles) {
        stmt.run(
          role.id,
          role.name,
          role.description ?? null,
          JSON.stringify(role.permissions),
          JSON.stringify(role.parentRoleIds),
          JSON.stringify(role.features),
          role.system ? 1 : 0,
          role.createdAt,
          role.updatedAt,
        );
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async listAccessGrants(userId?: string): Promise<AccessGrantEntity[]> {
    const rows = userId
      ? this.db.prepare('SELECT * FROM "accessGrants" WHERE "userId" = ? ORDER BY "createdAt" ASC').all(userId)
      : this.db.prepare('SELECT * FROM "accessGrants" ORDER BY "createdAt" ASC').all();
    return (rows as unknown as AccessGrantDbRow[]).map((row) => this.mapAccessGrantRow(row));
  }

  async hasOwnerAccessGrant(rootScopeId: string): Promise<boolean> {
    // Bounded existence check mirroring `hasOwnerGrant`: an allow Owner grant at
    // the workspace root, including the legacy `'root'`/empty sentinels. LIMIT 1
    // lets the database short-circuit instead of loading every Owner grant row.
    const row = this.db
      .prepare(
        `SELECT 1 FROM "accessGrants"
         WHERE ${accessGrantRootAllowPredicate('?', '?')}
         LIMIT 1`,
      )
      .get(OWNER_ROLE_ID, rootScopeId);
    return row !== undefined;
  }

  async countAutoProvisionedRootMemberGrants(rootScopeId: string): Promise<number> {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS "count" FROM "accessGrants"
         WHERE ${accessGrantRootAllowPredicate('?', '?')}
           AND "createdBy" = 'system'`,
      )
      .get(MEMBER_ROLE_ID, rootScopeId) as { count: number };
    return row.count;
  }

  async upsertAccessGrant(grant: AccessGrantEntity): Promise<AccessGrantEntity> {
    const now = new Date().toISOString();
    const entity: AccessGrantEntity = {
      ...grant,
      createdAt: grant.createdAt || now,
      updatedAt: now,
    };
    this.db.prepare(`
      INSERT INTO "accessGrants"("id", "userId", "roleId", "scopeCircleId", "effect", "includeDescendants", "createdBy", "createdAt", "updatedAt")
      VALUES(@id, @userId, @roleId, @scopeCircleId, @effect, @includeDescendants, @createdBy, @createdAt, @updatedAt)
      ON CONFLICT("id") DO UPDATE SET
        "userId" = excluded."userId",
        "roleId" = excluded."roleId",
        "scopeCircleId" = excluded."scopeCircleId",
        "effect" = excluded."effect",
        "includeDescendants" = excluded."includeDescendants",
        "createdBy" = excluded."createdBy",
        "updatedAt" = excluded."updatedAt"
    `).run({
      id: entity.id,
      userId: entity.userId,
      roleId: entity.roleId,
      scopeCircleId: entity.scopeCircleId,
      effect: entity.effect,
      includeDescendants: entity.includeDescendants ? 1 : 0,
      createdBy: entity.createdBy ?? null,
      createdAt: entity.createdAt,
      updatedAt: entity.updatedAt,
    });
    return entity;
  }

  async deleteAccessGrant(grantId: string): Promise<void> {
    this.db.prepare('DELETE FROM "accessGrants" WHERE "id" = ?').run(grantId);
  }

  async importAccessGrants(grants: AccessGrantEntity[]): Promise<void> {
    this.db.exec('BEGIN');
    try {
      const stmt = this.db.prepare(`
        INSERT INTO "accessGrants"("id", "userId", "roleId", "scopeCircleId", "effect", "includeDescendants", "createdBy", "createdAt", "updatedAt")
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT("id") DO UPDATE SET
          "userId" = excluded."userId",
          "roleId" = excluded."roleId",
          "scopeCircleId" = excluded."scopeCircleId",
          "effect" = excluded."effect",
          "includeDescendants" = excluded."includeDescendants",
          "createdBy" = excluded."createdBy",
          "updatedAt" = excluded."updatedAt"
      `);
      for (const grant of grants) {
        stmt.run(
          grant.id,
          grant.userId,
          grant.roleId,
          grant.scopeCircleId,
          grant.effect,
          grant.includeDescendants ? 1 : 0,
          grant.createdBy ?? null,
          grant.createdAt,
          grant.updatedAt,
        );
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // Circles (EasyCIRCLE)
  async getCircles(): Promise<CircleEntity[]> {
    const rows = this.db.prepare('SELECT * FROM "circles" ORDER BY "order" ASC NULLS LAST, "createdAt" ASC').all() as unknown as CircleDbRow[];
    return rows.map(row => this.mapCircleDbRowToEntity(row));
  }

  async getCircleById(id: string): Promise<CircleEntity | null> {
    const row = this.db.prepare('SELECT * FROM "circles" WHERE "id" = ?').get(id) as unknown as CircleDbRow | undefined;
    if (!row) {
      return null;
    }
    return this.mapCircleDbRowToEntity(row);
  }

  async createCircle(input: Partial<CircleEntity>): Promise<CircleEntity> {
    const now = new Date().toISOString();
    const newCircle: CircleEntity = {
      id: input.id || crypto.randomUUID(),
      name: input.name || 'New Circle',
      parentId: input.parentId || null,
      nodeType: input.nodeType || 'circle',
      modifier: input.modifier,
      color: input.color,
      size: input.size,
      purpose: input.purpose,
      missions: input.missions,
      authorityScope: input.authorityScope,
      order: input.order,
      assignments: input.assignments,
      createdAt: input.createdAt || now,
      updatedAt: input.updatedAt || now,
    };

    const params = {
      id: newCircle.id,
      name: newCircle.name,
      parentId: newCircle.parentId,
      nodeType: newCircle.nodeType,
      modifier: newCircle.modifier ?? null,
      color: newCircle.color ?? null,
      size: newCircle.size ?? null,
      purpose: newCircle.purpose ?? null,
      missions: newCircle.missions ?? null,
      authorityScope: newCircle.authorityScope ?? null,
      order: newCircle.order ?? null,
      assignments: newCircle.assignments ? JSON.stringify(newCircle.assignments) : null,
      createdAt: newCircle.createdAt,
      updatedAt: newCircle.updatedAt,
    };

    this.db.prepare(`
      INSERT INTO "circles"("id", "name", "parentId", "nodeType", "modifier", "color", "size", "purpose", "missions", "authorityScope", "order", "assignments", "createdAt", "updatedAt")
      VALUES(@id, @name, @parentId, @nodeType, @modifier, @color, @size, @purpose, @missions, @authorityScope, @order, @assignments, @createdAt, @updatedAt)
    `).run(params);

    return newCircle;
  }

  async updateCircle(id: string, patch: Partial<CircleEntity>): Promise<CircleEntity | null> {
    const current = await this.getCircleById(id);
    if (!current) {
      return null;
    }

    const updated = { ...current, ...patch, updatedAt: new Date().toISOString() };

    const params = {
      id: updated.id,
      name: updated.name,
      parentId: updated.parentId,
      nodeType: updated.nodeType,
      modifier: updated.modifier ?? null,
      color: updated.color ?? null,
      size: updated.size ?? null,
      purpose: updated.purpose ?? null,
      missions: updated.missions ?? null,
      authorityScope: updated.authorityScope ?? null,
      order: updated.order ?? null,
      assignments: updated.assignments ? JSON.stringify(updated.assignments) : null,
      updatedAt: updated.updatedAt,
    };

    this.db.prepare(`
      UPDATE "circles" SET
        "name" = @name,
        "parentId" = @parentId,
        "nodeType" = @nodeType,
        "modifier" = @modifier,
        "color" = @color,
        "size" = @size,
        "purpose" = @purpose,
        "missions" = @missions,
        "authorityScope" = @authorityScope,
        "order" = @order,
        "assignments" = @assignments,
        "updatedAt" = @updatedAt
      WHERE "id" = @id
    `).run(params);

    return updated;
  }

  async deleteCircle(id: string): Promise<void> {
    this.db.exec('BEGIN');
    try {
      // Find all descendants recursively using a CTE with depth to ensure bottom-up deletion
      const descendants = this.db.prepare(`
        WITH RECURSIVE descendants(id, depth) AS (
          SELECT id, 1 FROM "circles" WHERE "parentId" = ?
          UNION ALL
          SELECT c.id, d.depth + 1 FROM "circles" c
          INNER JOIN descendants d ON c."parentId" = d.id
        )
        SELECT id FROM descendants ORDER BY depth DESC
      `).all(id) as { id: string }[];

      const deleteStmt = this.db.prepare('DELETE FROM "circles" WHERE "id" = ?');

      // Delete descendants first (deepest first) to avoid FK violations
      for (const row of descendants) {
        deleteStmt.run(row.id);
      }

      // Finally delete the parent
      deleteStmt.run(id);

      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async clearAllCircles(): Promise<void> {
    this.db.prepare('DELETE FROM "circles"').run();
  }

  async importCircles(circles: CircleEntity[]): Promise<void> {
    // 1. Get current FK state
    const fkState = this.db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
    const wasFkEnabled = fkState.foreign_keys === 1;

    // 2. Disable FKs (must be done outside transaction)
    if (wasFkEnabled) {
      this.db.exec('PRAGMA foreign_keys = OFF');
    }

    const insertStmt = this.db.prepare(`
      INSERT INTO "circles"("id", "name", "parentId", "nodeType", "modifier", "color", "size", "purpose", "missions", "authorityScope", "order", "assignments", "createdAt", "updatedAt")
      VALUES(@id, @name, @parentId, @nodeType, @modifier, @color, @size, @purpose, @missions, @authorityScope, @order, @assignments, @createdAt, @updatedAt)
      ON CONFLICT("id") DO UPDATE SET
        "name" = excluded."name",
        "parentId" = excluded."parentId",
        "nodeType" = excluded."nodeType",
        "modifier" = excluded."modifier",
        "color" = excluded."color",
        "size" = excluded."size",
        "purpose" = excluded."purpose",
        "missions" = excluded."missions",
        "authorityScope" = excluded."authorityScope",
        "order" = excluded."order",
        "assignments" = excluded."assignments",
        "createdAt" = excluded."createdAt",
        "updatedAt" = excluded."updatedAt"
    `);

    const checkFk = this.db.prepare('PRAGMA foreign_key_check');
    const repairStmt = this.db.prepare('UPDATE "circles" SET "parentId" = NULL WHERE rowid = ?');

    this.db.exec('BEGIN');
    try {
      for (const circle of circles) {
        insertStmt.run({
          id: circle.id,
          name: circle.name,
          parentId: circle.parentId,
          nodeType: circle.nodeType,
          modifier: circle.modifier ?? null,
          color: circle.color ?? null,
          size: circle.size ?? null,
          purpose: circle.purpose ?? null,
          missions: circle.missions ?? null,
          authorityScope: circle.authorityScope ?? null,
          order: circle.order ?? null,
          assignments: circle.assignments ? JSON.stringify(circle.assignments) : null,
          createdAt: circle.createdAt,
          updatedAt: circle.updatedAt,
        });
      }

      // 3. Check for violations
      let violations = checkFk.all() as { table: string, rowid: number, parent: string, fkid: number }[];

      if (violations.length > 0) {
        console.log(`SQLite: Found ${violations.length} foreign key violations in circles. Attempting to auto-repair...`);

        for (const violation of violations) {
          if (violation.table === 'circles' && violation.parent === 'circles') {
            repairStmt.run(violation.rowid);
          }
        }

        // Re-check violations
        violations = checkFk.all() as { table: string, rowid: number, parent: string, fkid: number }[];

        if (violations.length > 0) {
          console.error('SQLite: Foreign key violations in circles persisted after repair attempt:', violations);
          throw new Error(`Foreign key constraint failed in circles import: ${violations.length} violations found.`);
        }
      }

      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      // 4. Restore FK state
      if (wasFkEnabled) {
        this.db.exec('PRAGMA foreign_keys = ON');
      }
    }
  }

  // Reminders
  async listReminders(userId?: string): Promise<ReminderEntity[]> {
    let sql = 'SELECT * FROM "reminders"';
    const params: (string | number)[] = [];
    
    if (userId) {
      sql += ' WHERE "userId" = ?';
      params.push(userId);
    }
    
    sql += ' ORDER BY "createdAt" DESC';
    
    const rows = this.db.prepare(sql).all(...params) as unknown as ReminderDbRow[];
    return rows.map(row => this.mapReminderDbRowToEntity(row));
  }

  async getReminderById(id: string): Promise<ReminderEntity | null> {
    const row = this.db.prepare('SELECT * FROM "reminders" WHERE "id" = ?').get(id) as unknown as ReminderDbRow | undefined;
    if (!row) return null;
    return this.mapReminderDbRowToEntity(row);
  }

  async createReminder(input: Partial<ReminderEntity>): Promise<ReminderEntity> {
    const now = new Date().toISOString();
    const reminder: ReminderEntity = {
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
    const insertStmt = this.db.prepare(`
      INSERT INTO "reminders"("id", "userId", "taskId", "title", "description", "titleKey", "titleParams",
        "descriptionKey", "descriptionParams", "read", "persistent",
        "triggerDate", "offsetMinutes", "snoozeDurationMinutes", "originalTriggerDate", "state", "createdAt", "updatedAt")
      VALUES(@id, @userId, @taskId, @title, @description, @titleKey, @titleParams,
        @descriptionKey, @descriptionParams, @read, @persistent,
        @triggerDate, @offsetMinutes, @snoozeDurationMinutes, @originalTriggerDate, @state, @createdAt, @updatedAt)
    `);
    const insert = () => insertStmt.run({
      id: reminder.id,
      userId: reminder.userId,
      taskId: reminder.taskId ?? null,
      title: reminder.title,
      description: reminder.description ?? null,
      titleKey: reminder.titleKey ?? null,
      titleParams: reminder.titleParams ? JSON.stringify(reminder.titleParams) : null,
      descriptionKey: reminder.descriptionKey ?? null,
      descriptionParams: reminder.descriptionParams ? JSON.stringify(reminder.descriptionParams) : null,
      read: reminder.read ? 1 : 0,
      persistent: reminder.persistent ? 1 : 0,
      triggerDate: reminder.triggerDate ?? null,
      offsetMinutes: reminder.offsetMinutes ?? null,
      snoozeDurationMinutes: reminder.snoozeDurationMinutes ?? null,
      originalTriggerDate: reminder.originalTriggerDate ?? null,
      state: reminder.state,
      createdAt: reminder.createdAt,
      updatedAt: reminder.updatedAt,
    });

    // A reminder may reference a task that no longer exists (deleted on another
    // client or a stale import). Keep the reminder and drop the dangling link.
    await withReminderTaskLinkFallback(reminder, insert, isSqliteForeignKeyViolation, 'SQLite');

    return reminder;
  }

  async updateReminder(id: string, patch: Partial<ReminderEntity>): Promise<ReminderEntity> {
    const current = await this.getReminderById(id);
    if (!current) {
      throw new Error(`Reminder with id ${id} not found`);
    }

    const updated = { ...current, ...patch, updatedAt: new Date().toISOString() };

    this.db.prepare(`
      UPDATE "reminders" SET
        "title" = @title,
        "description" = @description,
        "titleKey" = @titleKey,
        "titleParams" = @titleParams,
        "descriptionKey" = @descriptionKey,
        "descriptionParams" = @descriptionParams,
        "read" = @read,
        "persistent" = @persistent,
        "triggerDate" = @triggerDate,
        "offsetMinutes" = @offsetMinutes,
        "snoozeDurationMinutes" = @snoozeDurationMinutes,
        "originalTriggerDate" = @originalTriggerDate,
        "state" = @state,
        "updatedAt" = @updatedAt
      WHERE "id" = @id
    `).run({
      id: updated.id,
      title: updated.title,
      description: updated.description ?? null,
      titleKey: updated.titleKey ?? null,
      titleParams: updated.titleParams ? JSON.stringify(updated.titleParams) : null,
      descriptionKey: updated.descriptionKey ?? null,
      descriptionParams: updated.descriptionParams ? JSON.stringify(updated.descriptionParams) : null,
      read: updated.read ? 1 : 0,
      persistent: updated.persistent ? 1 : 0,
      triggerDate: updated.triggerDate ?? null,
      offsetMinutes: updated.offsetMinutes ?? null,
      snoozeDurationMinutes: updated.snoozeDurationMinutes ?? null,
      originalTriggerDate: updated.originalTriggerDate ?? null,
      state: updated.state,
      updatedAt: updated.updatedAt,
    });

    return updated;
  }

  async deleteReminder(id: string): Promise<void> {
    this.db.prepare('DELETE FROM "reminders" WHERE "id" = ?').run(id);
  }

  async deleteRemindersByTaskId(taskId: string, userId?: string): Promise<void> {
    if (userId) {
      this.db.prepare('DELETE FROM "reminders" WHERE "taskId" = ? AND "userId" = ?').run(taskId, userId);
      return;
    }
    this.db.prepare('DELETE FROM "reminders" WHERE "taskId" = ?').run(taskId);
  }

  async clearAllReminders(userId?: string): Promise<void> {
    if (userId) {
      this.db.prepare('DELETE FROM "reminders" WHERE "userId" = ?').run(userId);
      return;
    }
    this.db.prepare('DELETE FROM "reminders"').run();
  }

  async importReminders(reminders: ReminderEntity[]): Promise<{ droppedReminderTaskLinks: number }> {
    const insertStmt = this.db.prepare(`
      INSERT INTO "reminders"("id", "userId", "taskId", "title", "description", "titleKey", "titleParams",
        "descriptionKey", "descriptionParams", "read", "persistent",
        "triggerDate", "offsetMinutes", "snoozeDurationMinutes", "originalTriggerDate", "state", "createdAt", "updatedAt")
      VALUES(@id, @userId, @taskId, @title, @description, @titleKey, @titleParams,
        @descriptionKey, @descriptionParams, @read, @persistent,
        @triggerDate, @offsetMinutes, @snoozeDurationMinutes, @originalTriggerDate, @state, @createdAt, @updatedAt)
      ON CONFLICT("id") DO UPDATE SET
        "userId" = excluded."userId",
        "taskId" = excluded."taskId",
        "title" = excluded."title",
        "description" = excluded."description",
        "titleKey" = excluded."titleKey",
        "titleParams" = excluded."titleParams",
        "descriptionKey" = excluded."descriptionKey",
        "descriptionParams" = excluded."descriptionParams",
        "read" = excluded."read",
        "persistent" = excluded."persistent",
        "triggerDate" = excluded."triggerDate",
        "offsetMinutes" = excluded."offsetMinutes",
        "snoozeDurationMinutes" = excluded."snoozeDurationMinutes",
        "originalTriggerDate" = excluded."originalTriggerDate",
        "state" = excluded."state",
        "updatedAt" = excluded."updatedAt"
      WHERE "reminders"."userId" = excluded."userId"
    `);

    this.db.exec('BEGIN');
    try {
      // One existence query for every distinct task id beats a per-reminder
      // query (a restore can carry thousands of reminders).
      const { effectiveTaskIds, droppedReminderTaskLinkCount } = await resolveReminderTaskLinks(
        reminders,
        (candidateTaskIds) => {
          const rows = this.db
            .prepare('SELECT "id" FROM "tasks" WHERE "id" IN (SELECT value FROM json_each(?))')
            .all(JSON.stringify(candidateTaskIds)) as Array<{ id: string }>;
          return new Set(rows.map((row) => row.id));
        },
        'SQLite',
      );

      for (let index = 0; index < reminders.length; index++) {
        const reminder = reminders[index];
        insertStmt.run({
          id: reminder.id,
          userId: reminder.userId,
          taskId: effectiveTaskIds[index],
          title: reminder.title,
          description: reminder.description ?? null,
          titleKey: reminder.titleKey ?? null,
          titleParams: reminder.titleParams ? JSON.stringify(reminder.titleParams) : null,
          descriptionKey: reminder.descriptionKey ?? null,
          descriptionParams: reminder.descriptionParams ? JSON.stringify(reminder.descriptionParams) : null,
          read: reminder.read ? 1 : 0,
          persistent: reminder.persistent ? 1 : 0,
          triggerDate: reminder.triggerDate ?? null,
          offsetMinutes: reminder.offsetMinutes ?? null,
          snoozeDurationMinutes: reminder.snoozeDurationMinutes ?? null,
          originalTriggerDate: reminder.originalTriggerDate ?? null,
          state: reminder.state,
          createdAt: reminder.createdAt,
          updatedAt: reminder.updatedAt,
        });
      }
      this.db.exec('COMMIT');
      return { droppedReminderTaskLinks: droppedReminderTaskLinkCount };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // Frameworks
  async getFrameworks(frameworkType?: string, scopeCircleIds?: string[]): Promise<FrameworkEntity[]> {
    let sql = 'SELECT * FROM "frameworks"';
    const params: string[] = [];
    const conditions: string[] = [];
    if (frameworkType) {
      conditions.push('"frameworkType" = ?');
      params.push(frameworkType);
    }
    if (scopeCircleIds && scopeCircleIds.length > 0) {
      conditions.push(`COALESCE("scopeCircleId", 'root') IN (SELECT value FROM json_each(?))`);
      params.push(JSON.stringify(Array.from(new Set(scopeCircleIds))));
    }
    if (conditions.length > 0) sql += ` WHERE ${conditions.join(' AND ')}`;
    sql += ' ORDER BY "createdAt" ASC';
    const rows = this.db.prepare(sql).all(...params) as unknown as FrameworkDbRow[];
    return rows.map(row => this.mapFrameworkDbRowToEntity(row));
  }

  async getFrameworkById(id: string): Promise<FrameworkEntity | null> {
    const row = this.db.prepare('SELECT * FROM "frameworks" WHERE "id" = ?').get(id) as unknown as FrameworkDbRow | undefined;
    if (!row) return null;
    return this.mapFrameworkDbRowToEntity(row);
  }

  async createFramework(input: Partial<FrameworkEntity>): Promise<FrameworkEntity> {
    const now = new Date().toISOString();
    const newFramework: FrameworkEntity = {
      id: input.id || crypto.randomUUID(),
      name: input.name || 'New Framework',
      scopeCircleId: input.scopeCircleId ?? 'root',
      frameworkType: input.frameworkType || 'intentional',
      parentId: input.parentId ?? null,
      categories: input.categories || [],
      createdAt: input.createdAt || now,
      updatedAt: input.updatedAt || now,
    };

    this.db.prepare(`
      INSERT INTO "frameworks"("id", "name", "scopeCircleId", "frameworkType", "parentId", "categories", "createdAt", "updatedAt")
      VALUES(@id, @name, @scopeCircleId, @frameworkType, @parentId, @categories, @createdAt, @updatedAt)
    `).run({
      id: newFramework.id,
      name: newFramework.name,
      scopeCircleId: newFramework.scopeCircleId ?? 'root',
      frameworkType: newFramework.frameworkType,
      parentId: newFramework.parentId,
      categories: JSON.stringify(newFramework.categories),
      createdAt: newFramework.createdAt,
      updatedAt: newFramework.updatedAt,
    });

    return newFramework;
  }

  async updateFramework(id: string, patch: Partial<FrameworkEntity>): Promise<FrameworkEntity | null> {
    const current = await this.getFrameworkById(id);
    if (!current) return null;

    const updated = { ...current, ...patch, updatedAt: new Date().toISOString() };

    this.db.prepare(`
      UPDATE "frameworks" SET
        "name" = @name,
        "scopeCircleId" = @scopeCircleId,
        "frameworkType" = @frameworkType,
        "parentId" = @parentId,
        "categories" = @categories,
        "updatedAt" = @updatedAt
      WHERE "id" = @id
    `).run({
      id: updated.id,
      name: updated.name,
      scopeCircleId: updated.scopeCircleId ?? 'root',
      frameworkType: updated.frameworkType,
      parentId: updated.parentId,
      categories: JSON.stringify(updated.categories),
      updatedAt: updated.updatedAt,
    });

    return updated;
  }

  async deleteFramework(id: string): Promise<void> {
    this.db.prepare('DELETE FROM "frameworks" WHERE "id" = ?').run(id);
  }

  async importFrameworks(frameworks: FrameworkEntity[]): Promise<void> {
    const insertStmt = this.db.prepare(`
      INSERT INTO "frameworks"("id", "name", "scopeCircleId", "frameworkType", "parentId", "categories", "createdAt", "updatedAt")
      VALUES(@id, @name, @scopeCircleId, @frameworkType, @parentId, @categories, @createdAt, @updatedAt)
      ON CONFLICT("id") DO UPDATE SET
        "name" = excluded."name",
        "scopeCircleId" = excluded."scopeCircleId",
        "frameworkType" = excluded."frameworkType",
        "parentId" = excluded."parentId",
        "categories" = excluded."categories",
        "updatedAt" = excluded."updatedAt"
    `);

    this.db.exec('BEGIN');
    try {
      for (const framework of frameworks) {
        insertStmt.run({
          id: framework.id,
          name: framework.name,
          scopeCircleId: framework.scopeCircleId ?? 'root',
          frameworkType: framework.frameworkType,
          parentId: framework.parentId,
          categories: JSON.stringify(framework.categories),
          createdAt: framework.createdAt,
          updatedAt: framework.updatedAt,
        });
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private mapFrameworkDbRowToEntity(row: FrameworkDbRow): FrameworkEntity {
    return {
      id: row.id,
      name: row.name,
      scopeCircleId: row.scopeCircleId ?? 'root',
      frameworkType: row.frameworkType as FrameworkType,
      parentId: row.parentId,
      categories: JSON.parse(row.categories || '[]'),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  // Votes
  async getVotes(opts?: { linkedTaskId?: string; ownerId?: string; kind?: VoteKind; scopeCircleIds?: string[] }): Promise<VoteEntity[]> {
    const conditions: string[] = [];
    const params: string[] = [];

    if (opts?.linkedTaskId) {
      conditions.push('"linkedTaskId" = ?');
      params.push(opts.linkedTaskId);
    }
    if (opts?.ownerId) {
      conditions.push('"ownerId" = ?');
      params.push(opts.ownerId);
    }
    if (opts?.kind) {
      conditions.push("json_extract(\"config\", '$.kind') = ?");
      params.push(opts.kind);
    }
    if (opts?.scopeCircleIds && opts.scopeCircleIds.length > 0) {
      conditions.push(`COALESCE("scopeCircleId", 'root') IN (SELECT value FROM json_each(?))`);
      params.push(JSON.stringify(Array.from(new Set(opts.scopeCircleIds))));
    }

    const whereClause = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT * FROM "votes"${whereClause} ORDER BY "createdAt" DESC`).all(...params) as unknown as VoteDbRow[];
    return rows.map(row => this.mapVoteDbRowToEntity(row));
  }

  async getVotesByIds(ids: string[]): Promise<VoteEntity[]> {
    if (ids.length === 0) return [];
    // `json_each` keeps the statement to one bound value no matter how many ids
    // the import names, so the read stays proportional to the payload.
    const rows = this.db.prepare(`
      SELECT * FROM "votes" WHERE "id" IN (SELECT value FROM json_each(?))
    `).all(JSON.stringify(Array.from(new Set(ids)))) as unknown as VoteDbRow[];
    return rows.map((row) => this.mapVoteDbRowToEntity(row));
  }

  async getPokerVotesAwaitingReveal(): Promise<VoteEntity[]> {
    const rows = this.db.prepare(`
      SELECT * FROM "votes"
      WHERE json_extract("config", '$.mode') = 'POKER_PLANNING'
        AND json_extract("config", '$.phase') = 'OPEN'
        AND json_extract("config", '$.poker.revealAt') IS NOT NULL
        AND json_extract("config", '$.poker.revealedAt') IS NULL
    `).all() as unknown as VoteDbRow[];
    return rows.map(row => this.mapVoteDbRowToEntity(row));
  }

  async getUnrevealedPokerVoteStates(): Promise<Array<Pick<VoteEntity, 'id' | 'config'>>> {
    // Only votes that still carry a response can leak an estimate into the
    // shared document, so the warm set is bounded to those instead of every
    // hidden poker vote ever created. The partial `idx_votes_poker_unrevealed`
    // index serves the predicate; the EXISTS probe uses idx_voteResponses_voteId.
    // Keep this predicate in step with the Postgres adapter: open rounds are
    // always warmed; closed/finalized rounds are bounded to a recent window so
    // the startup scan does not grow with the entire vote history.
    const rows = this.db.prepare(`
      SELECT v."id", v."config" FROM "votes" v
      WHERE json_type(v."config", '$.poker') = 'object'
        AND json_extract(v."config", '$.poker.revealedAt') IS NULL
        AND EXISTS (SELECT 1 FROM "voteResponses" r WHERE r."voteId" = v."id")
        AND (
          json_extract(v."config", '$.phase') = 'OPEN'
          OR datetime(v."updatedAt") >= datetime('now', ?)
        )
    `).all(`-${POKER_BLIND_WARMUP_DAYS} days`) as unknown as Array<{ id: string; config: string }>;
    return rows.map((row) => ({
      id: row.id,
      config: JSON.parse(row.config || '{}'),
    }));
  }

  async getVoteById(id: string): Promise<VoteEntity | null> {
    const row = this.db.prepare('SELECT * FROM "votes" WHERE "id" = ?').get(id) as unknown as VoteDbRow | undefined;
    if (!row) return null;
    return this.mapVoteDbRowToEntity(row);
  }

  async getVoteBySlug(slug: string): Promise<VoteEntity | null> {
    const row = this.db.prepare('SELECT * FROM "votes" WHERE "slug" = ?').get(slug) as unknown as VoteDbRow | undefined;
    if (!row) return null;
    return this.mapVoteDbRowToEntity(row);
  }

  async createVote(input: Partial<VoteEntity>): Promise<VoteEntity> {
    const now = new Date().toISOString();
    const slug = input.slug || this.generateSlug();
    const newVote: VoteEntity = {
      id: input.id || crypto.randomUUID(),
      slug,
      title: input.title || 'New Vote',
      description: input.description,
      ownerId: input.ownerId || 'unknown',
      proposals: input.proposals || [],
      config: input.config || { mode: 'THUMBS_UP', kind: 'consultation', phase: 'IDLE' },
      outcome: input.outcome,
      createdAt: input.createdAt || now,
      updatedAt: input.updatedAt || now,
      linkedTaskId: input.linkedTaskId,
      scopeCircleId: input.scopeCircleId ?? 'root',
    };

    this.db.prepare(`
      INSERT INTO "votes"("id", "slug", "title", "description", "ownerId", "proposals", "config", "outcome", "linkedTaskId", "scopeCircleId", "createdAt", "updatedAt")
      VALUES(@id, @slug, @title, @description, @ownerId, @proposals, @config, @outcome, @linkedTaskId, @scopeCircleId, @createdAt, @updatedAt)
    `).run({
      id: newVote.id,
      slug: newVote.slug,
      title: newVote.title,
      description: newVote.description ?? null,
      ownerId: newVote.ownerId,
      proposals: JSON.stringify(newVote.proposals),
      config: JSON.stringify(newVote.config),
      outcome: newVote.outcome ? JSON.stringify(newVote.outcome) : null,
      linkedTaskId: newVote.linkedTaskId ?? null,
      scopeCircleId: newVote.scopeCircleId ?? 'root',
      createdAt: newVote.createdAt,
      updatedAt: newVote.updatedAt,
    });

    return newVote;
  }

  async updateVote(id: string, patch: Partial<VoteEntity>): Promise<VoteEntity | null> {
    const current = await this.getVoteById(id);
    if (!current) return null;

    if (current.config.phase === 'FINALIZED' && patch.config?.phase === 'FINALIZED') {
      return current;
    }

    const updated: VoteEntity = {
      ...current,
      ...patch,
      config: patch.config ? { ...current.config, ...patch.config } : current.config,
      proposals: patch.proposals ?? current.proposals,
      outcome: patch.outcome ?? current.outcome,
      updatedAt: new Date().toISOString(),
    };

    this.db.prepare(`
      UPDATE "votes" SET
        "title" = @title,
        "description" = @description,
        "ownerId" = @ownerId,
        "proposals" = @proposals,
        "config" = @config,
        "outcome" = @outcome,
        "linkedTaskId" = @linkedTaskId,
        "scopeCircleId" = @scopeCircleId,
        "updatedAt" = @updatedAt
      WHERE "id" = @id
    `).run({
      id: updated.id,
      title: updated.title,
      description: updated.description ?? null,
      ownerId: updated.ownerId,
      proposals: JSON.stringify(updated.proposals),
      config: JSON.stringify(updated.config),
      outcome: updated.outcome ? JSON.stringify(updated.outcome) : null,
      linkedTaskId: updated.linkedTaskId ?? null,
      scopeCircleId: updated.scopeCircleId ?? 'root',
      updatedAt: updated.updatedAt,
    });

    return updated;
  }

  async updateVotePokerConfig(
    id: string,
    patch: Partial<NonNullable<VoteEntity['config']['poker']>>,
    guard: VotePokerWriteGuard,
  ): Promise<VoteEntity | null> {
    // The server-owned arm/cancel/reveal writes must not go through
    // `updateVote`: its config patch is merged over a caller-read snapshot, so a
    // close/finalize or a competing reveal that lands between the read and the
    // write is silently overwritten (re-opening the vote or un-revealing a
    // round). Re-check the row inside the transaction, then merge only the poker
    // fields so `phase` and every other key stay authoritative. Node's SQLite
    // driver is synchronous, so no other write can interleave inside this block.
    this.db.exec('BEGIN');
    try {
      const currentRow = this.db
        .prepare('SELECT "config" FROM "votes" WHERE "id" = ?')
        .get(id) as unknown as { config: string } | undefined;
      if (!currentRow) {
        this.db.exec('ROLLBACK');
        return null;
      }
      const current = JSON.parse(currentRow.config || '{}');
      if (!votePokerWriteGuardMatches(current, guard)) {
        this.db.exec('ROLLBACK');
        return null;
      }
      const nextConfig = {
        ...current,
        poker: { ...(current?.poker ?? {}), ...patch },
      };
      const row = this.db.prepare(`
        UPDATE "votes" SET "config" = ?, "updatedAt" = ? WHERE "id" = ? RETURNING *
      `).get(JSON.stringify(nextConfig), new Date().toISOString(), id) as unknown as VoteDbRow | undefined;
      if (!row) {
        this.db.exec('ROLLBACK');
        return null;
      }
      this.db.exec('COMMIT');
      return this.mapVoteDbRowToEntity(row);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async finalizeVote(id: string, outcome: VoteEntity['outcome']): Promise<VoteEntity | null> {
    const current = await this.getVoteById(id);
    if (!current) return null;

    const updated: VoteEntity = {
      ...current,
      config: { ...current.config, phase: 'FINALIZED' },
      outcome,
      updatedAt: new Date().toISOString(),
    };

    this.db.prepare(`
      UPDATE "votes" SET
        "config" = @config,
        "outcome" = @outcome,
        "updatedAt" = @updatedAt
      WHERE "id" = @id
    `).run({
      id: updated.id,
      config: JSON.stringify(updated.config),
      outcome: JSON.stringify(updated.outcome),
      updatedAt: updated.updatedAt,
    });

    return updated;
  }

  async deleteVote(id: string): Promise<void> {
    this.db.prepare('DELETE FROM "votes" WHERE "id" = ?').run(id);
  }

  async resetVote(id: string): Promise<VoteEntity | null> {
    // Delegate so the child-table list and outcome reset live in one place; a
    // table added to resetVoteWithConfig is cleared here automatically. The
    // patch is applied inside the transaction, so no stale config snapshot is
    // read here.
    return this.resetVoteWithConfig(id, { phase: 'IDLE' });
  }

  async resetVoteWithConfig(
    id: string,
    configPatch: Partial<VoteEntity['config']>,
    guard?: VoteResetGuard,
  ): Promise<VoteEntity | null> {
    // Wrap the destructive reset and the config change in one transaction.
    // Callers use this when the two writes must not be observed apart (a poker
    // round rollover), so SQLite either applies both or rolls both back.
    this.db.exec('BEGIN');
    try {
      // Always re-read inside the transaction so the patch merges onto the
      // current config; a snapshot the caller read before BEGIN could otherwise
      // revert a concurrent update to an unrelated key. Node's SQLite driver is
      // synchronous, so no other write can interleave here.
      const currentRow = this.db
        .prepare('SELECT "config" FROM "votes" WHERE "id" = ?')
        .get(id) as unknown as { config: string } | undefined;
      if (!currentRow) {
        this.db.exec('ROLLBACK');
        return null;
      }
      const current = JSON.parse(currentRow.config || '{}');
      if (guard && !voteResetGuardMatches(current, guard)) {
        // Abandon the reset if the round a concurrent request already advanced
        // no longer matches.
        this.db.exec('ROLLBACK');
        return null;
      }
      const nextConfig = { ...(current ?? {}), ...configPatch };
      this.db.prepare('DELETE FROM "voteResponses" WHERE "voteId" = ?').run(id);
      this.db.prepare('DELETE FROM "voteRankingSubmissions" WHERE "voteId" = ?').run(id);
      this.db.prepare('DELETE FROM "voteLoops" WHERE "voteId" = ?').run(id);
      const row = this.db.prepare(`
        UPDATE "votes" SET "config" = ?, "outcome" = NULL, "updatedAt" = ? WHERE "id" = ? RETURNING *
      `).get(JSON.stringify(nextConfig), new Date().toISOString(), id) as unknown as VoteDbRow | undefined;
      if (!row) {
        this.db.exec('ROLLBACK');
        return null;
      }
      this.db.exec('COMMIT');
      return this.mapVoteDbRowToEntity(row);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async importVotes(items: VoteEntity[]): Promise<void> {
    const insertStmt = this.db.prepare(`
      INSERT INTO "votes"("id", "slug", "title", "description", "ownerId", "proposals", "config", "outcome", "linkedTaskId", "scopeCircleId", "createdAt", "updatedAt")
      VALUES(@id, @slug, @title, @description, @ownerId, @proposals, @config, @outcome, @linkedTaskId, @scopeCircleId, @createdAt, @updatedAt)
      ON CONFLICT("id") DO UPDATE SET
        "slug" = excluded."slug",
        "title" = excluded."title",
        "description" = excluded."description",
        "ownerId" = excluded."ownerId",
        "proposals" = excluded."proposals",
        "config" = excluded."config",
        "outcome" = excluded."outcome",
        "linkedTaskId" = excluded."linkedTaskId",
        "scopeCircleId" = excluded."scopeCircleId",
        "updatedAt" = excluded."updatedAt"
    `);

    this.db.exec('BEGIN');
    try {
      for (const vote of items) {
        insertStmt.run({
          id: vote.id,
          slug: vote.slug,
          title: vote.title,
          description: vote.description ?? null,
          ownerId: vote.ownerId,
          proposals: JSON.stringify(vote.proposals),
          config: JSON.stringify(vote.config),
          outcome: vote.outcome ? JSON.stringify(vote.outcome) : null,
          linkedTaskId: vote.linkedTaskId ?? null,
          scopeCircleId: vote.scopeCircleId ?? 'root',
          createdAt: vote.createdAt,
          updatedAt: vote.updatedAt,
        });
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private generateSlug(): string {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let slug = '';
    for (let i = 0; i < 7; i++) {
      slug += chars[Math.floor(Math.random() * chars.length)];
    }
    return slug;
  }

  private mapVoteDbRowToEntity(row: VoteDbRow): VoteEntity {
    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      description: row.description ?? undefined,
      ownerId: row.ownerId,
      proposals: JSON.parse(row.proposals || '[]'),
      config: JSON.parse(row.config || '{}'),
      outcome: row.outcome ? JSON.parse(row.outcome) : undefined,
      linkedTaskId: row.linkedTaskId ?? undefined,
      scopeCircleId: row.scopeCircleId ?? 'root',
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  // Vote responses
  async getVoteResponses(voteId: string): Promise<VoteResponseEntity[]> {
    const rows = this.db.prepare('SELECT * FROM "voteResponses" WHERE "voteId" = ? ORDER BY "submittedAt" ASC').all(voteId) as unknown as VoteResponseDbRow[];
    return rows.map(row => this.mapVoteResponseDbRowToEntity(row));
  }

  async getVoteParticipantCoverage(
    voteId: string,
  ): Promise<Array<{ voterToken: string; proposalId: string | null }>> {
    const rows = this.db
      .prepare('SELECT "voterToken", "proposalId" FROM "voteResponses" WHERE "voteId" = ?')
      .all(voteId) as Array<{ voterToken: string; proposalId: string | null }>;
    return rows.map((row) => ({
      voterToken: row.voterToken,
      proposalId: row.proposalId ?? null,
    }));
  }

  async getVoteResponsesForVoter(
    voteId: string,
    voterToken: string,
  ): Promise<VoteResponseEntity[]> {
    const rows = this.db.prepare(
      'SELECT * FROM "voteResponses" WHERE "voteId" = ? AND "voterToken" = ? ORDER BY "submittedAt" ASC'
    ).all(voteId, voterToken) as unknown as VoteResponseDbRow[];
    return rows.map(row => this.mapVoteResponseDbRowToEntity(row));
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

    // `RETURNING *` is required: on conflict the upsert keeps the existing row
    // (and its id), so returning the generated `newResponse.id` would publish a
    // key that has no database row. The live Yjs map and the delete broadcast
    // must both use the persisted id so an upsert replaces a voter's live entry
    // instead of duplicating it.
    const persisted = this.db.prepare(`
      INSERT INTO "voteResponses"("id", "voteId", "proposalId", "loopId", "userId", "voterToken", "value", "comment", "submittedAt", "attendeeData")
      VALUES(@id, @voteId, @proposalId, @loopId, @userId, @voterToken, @value, @comment, @submittedAt, @attendeeData)
      ON CONFLICT("voteId", "voterToken", COALESCE("proposalId", ''), COALESCE("loopId", '')) DO UPDATE SET
        "proposalId" = excluded."proposalId",
        "loopId" = excluded."loopId",
        "userId" = excluded."userId",
        "value" = excluded."value",
        "comment" = excluded."comment",
        "submittedAt" = excluded."submittedAt",
        "attendeeData" = excluded."attendeeData"
      RETURNING *
    `).get({
      id: newResponse.id,
      voteId: newResponse.voteId,
      proposalId: newResponse.proposalId,
      loopId: newResponse.loopId ?? null,
      userId: newResponse.userId,
      voterToken: newResponse.voterToken,
      value: newResponse.value,
      comment: newResponse.comment ?? null,
      submittedAt: newResponse.submittedAt,
      attendeeData: newResponse.attendeeData ? JSON.stringify(newResponse.attendeeData) : null,
    }) as unknown as VoteResponseDbRow | undefined;

    return persisted ? this.mapVoteResponseDbRowToEntity(persisted) : newResponse;
  }

  async deleteVoteResponsesForVoter(
    voteId: string,
    voterToken: string,
  ): Promise<string[]> {
    const rows = this.db.prepare(`
      DELETE FROM "voteResponses"
      WHERE "voteId" = ? AND "voterToken" = ?
      RETURNING "id"
    `).all(voteId, voterToken) as unknown as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  async deleteVoteResponse(
    voteId: string,
    voterToken: string,
    proposalId: string | null,
    loopId: string | null = null,
  ): Promise<string[]> {
    // One predicate for both statements: the ids returned for Yjs eviction must
    // be exactly the rows this call deletes.
    const predicate = `
      "voteId" = @voteId
        AND "voterToken" = @voterToken
        AND COALESCE("proposalId", '') = COALESCE(@proposalId, '')
        AND COALESCE("loopId", '') = COALESCE(@loopId, '')
    `;
    const rows = this.db
      .prepare(`SELECT "id" FROM "voteResponses" WHERE ${predicate}`)
      .all({ voteId, voterToken, proposalId, loopId }) as unknown as Array<{ id: string }>;
    this.db
      .prepare(`DELETE FROM "voteResponses" WHERE ${predicate}`)
      .run({ voteId, voterToken, proposalId, loopId });
    return rows.map((row) => row.id);
  }

  async replaceVoteResponsesForVoter(
    voteId: string,
    voterToken: string,
    upserts: VoteResponseUpsert[],
    scopeProposalIds: string[],
    options?: { rejectIfExisting?: boolean },
  ): Promise<{
    responses: VoteResponseEntity[];
    removedIds: string[];
    rejected?: 'locked';
  }> {
    // Prepare once, then reuse inside the transaction instead of re-preparing
    // the upsert for every selected slot.
    const insertStmt = this.db.prepare(`
      INSERT INTO "voteResponses"("id", "voteId", "proposalId", "loopId", "userId", "voterToken", "value", "comment", "submittedAt", "attendeeData")
      VALUES(@id, @voteId, @proposalId, @loopId, @userId, @voterToken, @value, @comment, @submittedAt, @attendeeData)
      ON CONFLICT("voteId", "voterToken", COALESCE("proposalId", ''), COALESCE("loopId", '')) DO UPDATE SET
        "proposalId" = excluded."proposalId",
        "loopId" = excluded."loopId",
        "userId" = excluded."userId",
        "value" = excluded."value",
        "comment" = excluded."comment",
        "submittedAt" = excluded."submittedAt",
        "attendeeData" = excluded."attendeeData"
      RETURNING *
    `);
    // The delete set is derived inside the transaction: every in-scope row for
    // this voter that is not a canonical (loopId = null) row for a kept slot.
    // `json_each` keeps the statement to two bound values no matter how many
    // slots are in scope.
    const predicate = `
      "voteId" = @voteId
        AND "voterToken" = @voterToken
        AND "proposalId" IN (SELECT value FROM json_each(@scope))
        AND NOT ("loopId" IS NULL AND "proposalId" IN (SELECT value FROM json_each(@keep)))
    `;
    const selectStmt = this.db.prepare(`SELECT "id" FROM "voteResponses" WHERE ${predicate}`);
    const deleteStmt = this.db.prepare(`DELETE FROM "voteResponses" WHERE ${predicate}`);

    this.db.exec('BEGIN');
    try {
      if (options?.rejectIfExisting && scopeProposalIds.length > 0) {
        // Evaluated inside the transaction so a concurrent first submission
        // cannot pass on a pre-read and replace a ballot that must stay final.
        const existing = this.db
          .prepare(
            `SELECT 1 FROM "voteResponses"
             WHERE "voteId" = @voteId
               AND "voterToken" = @voterToken
               AND "proposalId" IN (SELECT value FROM json_each(@scope))
             LIMIT 1`,
          )
          .get({
            voteId,
            voterToken,
            scope: JSON.stringify(scopeProposalIds),
          });
        if (existing) {
          this.db.exec('ROLLBACK');
          return { responses: [], removedIds: [], rejected: 'locked' };
        }
      }
      const responses: VoteResponseEntity[] = [];
      const submittedAt = new Date().toISOString();
      for (const upsert of upserts) {
        const persisted = insertStmt.get({
          id: crypto.randomUUID(),
          voteId,
          proposalId: upsert.proposalId,
          loopId: null,
          userId: null,
          voterToken,
          value: upsert.value,
          comment: upsert.comment ?? null,
          submittedAt,
          attendeeData: upsert.attendeeData ? JSON.stringify(upsert.attendeeData) : null,
        }) as unknown as VoteResponseDbRow | undefined;
        if (persisted) responses.push(this.mapVoteResponseDbRowToEntity(persisted));
      }
      let removedIds: string[] = [];
      if (scopeProposalIds.length > 0) {
        const params = {
          voteId,
          voterToken,
          scope: JSON.stringify(scopeProposalIds),
          keep: JSON.stringify(upserts.map((upsert) => upsert.proposalId)),
        };
        const rows = selectStmt.all(params) as unknown as Array<{ id: string }>;
        deleteStmt.run(params);
        removedIds = rows.map((row) => row.id);
      }
      this.db.exec('COMMIT');
      return { responses, removedIds };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async updateVoteResponsesComment(
    voteId: string,
    voterToken: string,
    comment: string | null,
  ): Promise<VoteResponseEntity[]> {
    const rows = this.db.prepare(`
      UPDATE "voteResponses"
      SET "comment" = ?
      WHERE "voteId" = ? AND "voterToken" = ?
      RETURNING *
    `).all(comment, voteId, voterToken) as unknown as VoteResponseDbRow[];
    return rows.map(row => this.mapVoteResponseDbRowToEntity(row));
  }

  async renameVoteResponsesForVoter(
    voteId: string,
    voterToken: string,
    displayName: string,
    options: { proposalId: string | null; visibility: 'hidden' | 'auto' },
  ): Promise<VoteResponseEntity[]> {
    // Read and update inside one transaction: SQLite serializes writers, so an
    // availability replace cannot interleave between the read and the write and
    // resurrect a deleted slot from a stale snapshot.
    // Loop-scoped rows are included: a CONSENT_LOOP participant's identity is
    // per voter across rounds, so filtering on `loopId IS NULL` made a rename
    // silently match nothing and return success.
    const proposalClause =
      options.proposalId === null
        ? ''
        : ' AND "proposalId" = @proposalId';
    const selectStmt = this.db.prepare(`
      SELECT * FROM "voteResponses"
      WHERE "voteId" = @voteId
        AND "voterToken" = @voterToken
        AND "proposalId" IS NOT NULL${proposalClause}
      ORDER BY "submittedAt" ASC
    `);
    const updateStmt = this.db.prepare(
      'UPDATE "voteResponses" SET "attendeeData" = @attendeeData WHERE "id" = @id RETURNING *',
    );
    this.db.exec('BEGIN');
    try {
      const params =
        options.proposalId === null
          ? { voteId, voterToken }
          : { voteId, voterToken, proposalId: options.proposalId };
      const rows = selectStmt.all(params) as unknown as VoteResponseDbRow[];
      const updated: VoteResponseEntity[] = [];
      for (const raw of rows) {
        const row = this.mapVoteResponseDbRowToEntity(raw);
        const attendeeData = mergeAttendeeDisplayName(
          row.attendeeData,
          displayName,
          options.visibility,
        );
        const persisted = updateStmt.get({
          id: row.id,
          attendeeData: JSON.stringify(attendeeData),
        }) as unknown as VoteResponseDbRow | undefined;
        if (persisted) updated.push(this.mapVoteResponseDbRowToEntity(persisted));
      }
      this.db.exec('COMMIT');
      return updated;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async importVoteResponses(items: VoteResponseEntity[]): Promise<void> {
    const restored = restoreVoteResponseTokens(items);
    const voteIds = Array.from(new Set(restored.map((item) => item.voteId)));
    const insertStmt = this.db.prepare(`
      INSERT INTO "voteResponses"("id", "voteId", "proposalId", "loopId", "userId", "voterToken", "value", "comment", "submittedAt", "attendeeData")
      VALUES(@id, @voteId, @proposalId, @loopId, @userId, @voterToken, @value, @comment, @submittedAt, @attendeeData)
      ON CONFLICT("voteId", "voterToken", COALESCE("proposalId", ''), COALESCE("loopId", '')) DO UPDATE SET
        "proposalId" = excluded."proposalId",
        "value" = excluded."value",
        "comment" = excluded."comment",
        "submittedAt" = excluded."submittedAt",
        "attendeeData" = excluded."attendeeData"
    `);
    const deleteStmt = this.db.prepare(
      'DELETE FROM "voteResponses" WHERE "voteId" = ?',
    );

    this.db.exec('BEGIN');
    try {
      // A backup is a full snapshot for the votes it contains. Replace their
      // existing responses so a re-import does not duplicate restored rows.
      for (const voteId of voteIds) deleteStmt.run(voteId);
      for (const item of restored) {
        insertStmt.run({
          id: item.id,
          voteId: item.voteId,
          proposalId: item.proposalId,
          loopId: item.loopId ?? null,
          userId: item.userId,
          voterToken: item.voterToken,
          value: item.value,
          comment: item.comment ?? null,
          submittedAt: item.submittedAt,
          attendeeData: item.attendeeData ? JSON.stringify(item.attendeeData) : null,
        });
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // Comparative prioritization ballots
  async getVoteRankingSubmissions(voteId: string): Promise<VoteRankingSubmission[]> {
    const rows = this.db.prepare(
      'SELECT * FROM "voteRankingSubmissions" WHERE "voteId" = ? ORDER BY "lastSeenAt" DESC'
    ).all(voteId) as unknown as VoteRankingSubmissionDbRow[];
    return rows.map(row => this.mapVoteRankingSubmissionDbRowToEntity(row));
  }

  async getVoteRankingSubmission(voteId: string, voterToken: string): Promise<VoteRankingSubmission | null> {
    const row = this.db.prepare(
      'SELECT * FROM "voteRankingSubmissions" WHERE "voteId" = ? AND "voterToken" = ?'
    ).get(voteId, voterToken) as unknown as VoteRankingSubmissionDbRow | undefined;
    return row ? this.mapVoteRankingSubmissionDbRowToEntity(row) : null;
  }

  async upsertVoteRankingSubmission(
    voteId: string,
    patch: {
      voterToken: string;
      userId?: string | null;
      displayName?: string | null;
      draft?: VoteRankingBallot | null;
      draftUpdatedAt?: string | null;
      submitted?: VoteRankingBallot | null;
      submittedAt?: string | null;
      lastSeenAt?: string;
    },
  ): Promise<VoteRankingSubmission> {
    // Write only the fields the patch carries. Reading the row first and
    // rewriting every column is not atomic: an autosave that read before a
    // concurrent submit committed would overwrite `submittedPayload` with null
    // and silently erase the ballot. It also re-read/re-serialized the whole
    // (potentially huge) submitted payload on every draft autosave.
    const now = new Date().toISOString();
    const setClauses: string[] = [];
    if (patch.userId !== undefined) setClauses.push('"userId" = excluded."userId"');
    if (patch.displayName !== undefined) setClauses.push('"displayName" = excluded."displayName"');
    if (patch.draft !== undefined) setClauses.push('"draftPayload" = excluded."draftPayload"');
    if (patch.submitted !== undefined) setClauses.push('"submittedPayload" = excluded."submittedPayload"');
    if (patch.draftUpdatedAt !== undefined) setClauses.push('"draftUpdatedAt" = excluded."draftUpdatedAt"');
    if (patch.submittedAt !== undefined) setClauses.push('"submittedAt" = excluded."submittedAt"');
    setClauses.push('"lastSeenAt" = excluded."lastSeenAt"');

    const row = this.db.prepare(`
      INSERT INTO "voteRankingSubmissions"(
        "id", "voteId", "voterToken", "userId", "displayName",
        "draftPayload", "submittedPayload", "draftUpdatedAt", "submittedAt", "lastSeenAt"
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT("voteId", "voterToken") DO UPDATE SET ${setClauses.join(', ')}
      RETURNING *
    `).get(
      crypto.randomUUID(),
      voteId,
      patch.voterToken,
      patch.userId ?? null,
      patch.displayName ?? null,
      patch.draft ? JSON.stringify(patch.draft) : null,
      patch.submitted ? JSON.stringify(patch.submitted) : null,
      patch.draftUpdatedAt ?? null,
      patch.submittedAt ?? null,
      patch.lastSeenAt ?? now,
    ) as unknown as VoteRankingSubmissionDbRow;
    return this.mapVoteRankingSubmissionDbRowToEntity(row);
  }

  async deleteVoteRankingSubmission(voteId: string, voterToken: string): Promise<void> {
    this.db.prepare(
      'DELETE FROM "voteRankingSubmissions" WHERE "voteId" = ? AND "voterToken" = ?'
    ).run(voteId, voterToken);
  }

  async renameVoteRankingSubmissionForVoter(
    voteId: string,
    voterToken: string,
    displayName: string,
  ): Promise<boolean> {
    // One column, one row: no need to read/re-serialize the (potentially huge)
    // ballot payloads just to rename the participant.
    const result = this.db.prepare(
      'UPDATE "voteRankingSubmissions" SET "displayName" = ? WHERE "voteId" = ? AND "voterToken" = ?',
    ).run(displayName, voteId, voterToken);
    return Number(result.changes) > 0;
  }

  async getVoteRankingSubmittedBallots(voteId: string): Promise<VoteRankingSubmission[]> {
    const rows = this.db.prepare(`
      SELECT "id", "voteId", "voterToken", "userId", "displayName",
             "submittedPayload", "draftUpdatedAt", "submittedAt", "lastSeenAt"
      FROM "voteRankingSubmissions"
      WHERE "voteId" = ? AND "submittedPayload" IS NOT NULL
      ORDER BY "lastSeenAt" DESC
    `).all(voteId) as unknown as VoteRankingSubmittedDbRow[];
    // Reuse the row mapper so a new entity field cannot silently disappear from
    // this lean read path (the Postgres implementation does the same).
    return rows.map((row) =>
      this.mapVoteRankingSubmissionDbRowToEntity({ ...row, draftPayload: null }),
    );
  }

  async countVoteRankingSubmittedBallots(voteId: string): Promise<number> {
    const row = this.db.prepare(
      'SELECT COUNT(*) AS "count" FROM "voteRankingSubmissions" WHERE "voteId" = ? AND "submittedPayload" IS NOT NULL'
    ).get(voteId) as unknown as { count: number };
    return Number(row?.count ?? 0);
  }

  async countVoteRankingParticipants(voteId: string): Promise<number> {
    const row = this.db.prepare(
      'SELECT COUNT(*) AS "count" FROM "voteRankingSubmissions" WHERE "voteId" = ?'
    ).get(voteId) as unknown as { count: number };
    return Number(row?.count ?? 0);
  }

  async getVoteRankingParticipationStats(voteId: string): Promise<BallotParticipationStat[]> {
    // `json_extract` parses its whole document once per call, so avoid wrapping
    // it in a redundant `json_valid` guard (also a full parse) and drop the
    // guards that only test for NULL. That keeps this per-poll query at four
    // parses per row instead of ten.
    const rows = this.db.prepare(`
      SELECT
        "voterToken",
        "displayName",
        CASE WHEN "draftPayload" IS NOT NULL THEN 1 ELSE 0 END AS "hasDraft",
        CASE WHEN "submittedPayload" IS NOT NULL THEN 1 ELSE 0 END AS "hasSubmitted",
        json_extract("draftPayload", '$.coverage.percent') AS "draftCoveragePercent",
        json_extract("draftPayload", '$.confidencePercent') AS "draftConfidencePercent",
        json_extract("submittedPayload", '$.coverage.percent') AS "submittedCoveragePercent",
        json_extract("submittedPayload", '$.confidencePercent') AS "submittedConfidencePercent",
        "draftUpdatedAt",
        "submittedAt",
        "lastSeenAt"
      FROM "voteRankingSubmissions"
      WHERE "voteId" = ?
      ORDER BY "lastSeenAt" DESC
    `).all(voteId) as unknown as Array<Record<string, unknown>>;
    const numberOrNull = (value: unknown): number | null =>
      typeof value === 'number' && Number.isFinite(value) ? value : null;
    return rows.map((row) => ({
      voterToken: row.voterToken as string,
      displayName: (row.displayName as string | null) ?? null,
      hasDraft: Boolean(row.hasDraft),
      hasSubmitted: Boolean(row.hasSubmitted),
      draftCoveragePercent: numberOrNull(row.draftCoveragePercent),
      draftConfidencePercent: numberOrNull(row.draftConfidencePercent),
      submittedCoveragePercent: numberOrNull(row.submittedCoveragePercent),
      submittedConfidencePercent: numberOrNull(row.submittedConfidencePercent),
      draftUpdatedAt: (row.draftUpdatedAt as string | null) ?? null,
      submittedAt: (row.submittedAt as string | null) ?? null,
      lastSeenAt: row.lastSeenAt as string,
    }));
  }

  async hasVoteRankingSubmissionIdentities(voteId: string): Promise<boolean> {
    const row = this.db.prepare(`
      SELECT 1 AS "one" FROM "voteRankingSubmissions"
      WHERE "voteId" = ? AND ("userId" IS NOT NULL OR "displayName" IS NOT NULL)
      LIMIT 1
    `).get(voteId) as unknown as { one: number } | undefined;
    return Boolean(row);
  }

  async scrubVoteRankingSubmissionIdentities(voteId: string): Promise<void> {
    this.db.prepare(`
      UPDATE "voteRankingSubmissions"
      SET "userId" = NULL, "displayName" = NULL
      WHERE "voteId" = ? AND ("userId" IS NOT NULL OR "displayName" IS NOT NULL)
    `).run(voteId);
  }

  async importVoteRankingSubmissions(
    items: VoteRankingSubmission[],
    replaceVoteIds?: string[],
  ): Promise<void> {
    const stmt = this.db.prepare(`
      INSERT INTO "voteRankingSubmissions"(
        "id", "voteId", "voterToken", "userId", "displayName",
        "draftPayload", "submittedPayload", "draftUpdatedAt", "submittedAt", "lastSeenAt"
      ) VALUES(@id, @voteId, @voterToken, @userId, @displayName,
        @draftPayload, @submittedPayload, @draftUpdatedAt, @submittedAt, @lastSeenAt)
      ON CONFLICT("id") DO UPDATE SET
        "userId" = excluded."userId",
        "displayName" = excluded."displayName",
        -- Backups never carry in-progress drafts (they are live participation
        -- data), so a restore must not clear a stored draft it could not contain.
        "draftPayload" = COALESCE(excluded."draftPayload", "voteRankingSubmissions"."draftPayload"),
        "submittedPayload" = excluded."submittedPayload",
        -- Keep the preserved draft and its timestamp paired. The backup withholds
        -- the draft payload but still carries its draftUpdatedAt column;
        -- overwriting the timestamp would make a newer local draft look older
        -- than the restored submission and flip the participant back to
        -- "submitted".
        "draftUpdatedAt" = CASE
          WHEN excluded."draftPayload" IS NULL THEN "voteRankingSubmissions"."draftUpdatedAt"
          ELSE excluded."draftUpdatedAt"
        END,
        "submittedAt" = excluded."submittedAt",
        "lastSeenAt" = excluded."lastSeenAt"
      -- A preserved id must never overwrite a row that belongs to another vote.
      WHERE "voteRankingSubmissions"."voteId" = excluded."voteId"
    `);
    // A preserved `id` can collide with the primary key on re-import (exports
    // redact voterToken, so the composite conflict target no longer matches).
    // Drop a row that already holds the same participant token under another id
    // so the insert cannot violate UNIQUE(voteId, voterToken) either.
    const deleteConflict = this.db.prepare(
      'DELETE FROM "voteRankingSubmissions" WHERE "voteId" = ? AND "voterToken" = ? AND "id" <> ?'
    );
    this.db.exec('BEGIN');
    try {
      // Restores must replace, not merge: rows absent from the backup must stop
      // feeding aggregation. Rows that only hold an in-progress draft are kept,
      // because the redacted backup cannot carry drafts and deleting them would
      // be unrecoverable data loss; their submitted payload is cleared instead
      // (a restored row re-adds it) and the draft columns survive the upsert via
      // COALESCE. A non-empty id list scopes the change; an empty list is a
      // no-op so a stray empty payload can never wipe ballots for unrelated votes.
      if (replaceVoteIds && replaceVoteIds.length > 0) {
        const clearSubmitted = this.db.prepare(
          'UPDATE "voteRankingSubmissions" SET "submittedPayload" = NULL, "submittedAt" = NULL WHERE "voteId" = ? AND "draftPayload" IS NOT NULL'
        );
        const deleteDraftless = this.db.prepare(
          'DELETE FROM "voteRankingSubmissions" WHERE "voteId" = ? AND "draftPayload" IS NULL'
        );
        for (const voteId of replaceVoteIds) {
          clearSubmitted.run(voteId);
          deleteDraftless.run(voteId);
        }
      }
      for (const item of items) {
        const voterToken = item.voterToken || crypto.randomUUID();
        if (item.voterToken) {
          deleteConflict.run(item.voteId, item.voterToken, item.id);
        }
        stmt.run({
          id: item.id,
          voteId: item.voteId,
          // Exports redact the participant credential; reissue one on restore.
          voterToken,
          userId: item.userId,
          displayName: item.displayName,
          draftPayload: item.draft ? JSON.stringify(item.draft) : null,
          submittedPayload: item.submitted ? JSON.stringify(item.submitted) : null,
          draftUpdatedAt: item.draftUpdatedAt,
          submittedAt: item.submittedAt,
          lastSeenAt: item.lastSeenAt,
        });
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private parseRankingPayload(value: string | null | undefined) {
    if (!value) return null;
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }

  private mapVoteRankingSubmissionDbRowToEntity(
    row: VoteRankingSubmissionDbRow,
  ): VoteRankingSubmission {
    return {
      id: row.id,
      voteId: row.voteId,
      voterToken: row.voterToken,
      userId: row.userId,
      displayName: row.displayName,
      draft: this.parseRankingPayload(row.draftPayload),
      submitted: this.parseRankingPayload(row.submittedPayload),
      draftUpdatedAt: row.draftUpdatedAt,
      submittedAt: row.submittedAt,
      lastSeenAt: row.lastSeenAt,
    };
  }

  private tryFixVoteLoopsUniqueConstraint(): void {
    const tableRow = this.db.prepare(
      `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'voteLoops'`
    ).get() as { sql: string } | undefined;
    if (!tableRow) return;
    if (/UNIQUE\(\s*"voteId"\s*,\s*"proposalId"\s*,\s*"roundNumber"\s*\)/i.test(tableRow.sql)) return;

    this.db.exec('PRAGMA foreign_keys=OFF');
    this.db.exec('BEGIN');
    try {
      this.db.exec(`
        CREATE TABLE "voteLoops_new" (
          "id" TEXT PRIMARY KEY,
          "voteId" TEXT NOT NULL REFERENCES "votes"("id") ON DELETE CASCADE,
          "proposalId" TEXT NOT NULL DEFAULT '',
          "roundNumber" INTEGER NOT NULL,
          "proposalContent" TEXT NOT NULL,
          "openedAt" TEXT NOT NULL,
          "closedAt" TEXT,
          "openedByUserId" TEXT NOT NULL,
          "gatingValue" INTEGER,
          "gatingComment" TEXT,
          UNIQUE("voteId", "proposalId", "roundNumber")
        )
      `);
      this.db.exec(`
        INSERT INTO "voteLoops_new"
          ("id", "voteId", "proposalId", "roundNumber", "proposalContent", "openedAt", "closedAt", "openedByUserId", "gatingValue", "gatingComment")
        SELECT
          "id", "voteId", "proposalId", "roundNumber", "proposalContent", "openedAt", "closedAt", "openedByUserId", "gatingValue", "gatingComment"
        FROM "voteLoops"
      `);
      this.db.exec(`DROP TABLE "voteLoops"`);
      this.db.exec(`ALTER TABLE "voteLoops_new" RENAME TO "voteLoops"`);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.db.exec('PRAGMA foreign_keys=ON');
    }
  }

  private tryDropLegacyVoteResponseConstraint(): void {
    // SQLite doesn't support dropping a UNIQUE constraint from a table definition
    // without recreating the table. Detect the legacy schema and rebuild.
    const tableRow = this.db.prepare(
      `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'voteResponses'`
    ).get() as { sql: string } | undefined;
    if (!tableRow) return;
    if (!/UNIQUE\(\s*"voteId"\s*,\s*"voterToken"\s*\)/i.test(tableRow.sql)) return;

    this.db.exec('PRAGMA foreign_keys=OFF');
    this.db.exec('BEGIN');
    try {
      this.db.exec(`
        CREATE TABLE "voteResponses_new" (
          "id" TEXT PRIMARY KEY,
          "voteId" TEXT NOT NULL REFERENCES "votes"("id") ON DELETE CASCADE,
          "proposalId" TEXT,
          "loopId" TEXT,
          "userId" TEXT,
          "voterToken" TEXT NOT NULL,
          "value" REAL NOT NULL,
          "comment" TEXT,
          "submittedAt" TEXT NOT NULL
        )
      `);
      this.db.exec(`
        INSERT INTO "voteResponses_new"
          ("id", "voteId", "proposalId", "loopId", "userId", "voterToken", "value", "comment", "submittedAt")
        SELECT
          "id", "voteId", "proposalId", "loopId", "userId", "voterToken", "value", "comment", "submittedAt"
        FROM "voteResponses"
      `);
      this.db.exec(`DROP TABLE "voteResponses"`);
      this.db.exec(`ALTER TABLE "voteResponses_new" RENAME TO "voteResponses"`);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.db.exec('PRAGMA foreign_keys=ON');
    }
  }

  private mapVoteResponseDbRowToEntity(row: VoteResponseDbRow): VoteResponseEntity {
    return {
      id: row.id,
      voteId: row.voteId,
      proposalId: row.proposalId,
      loopId: row.loopId ?? undefined,
      userId: row.userId,
      voterToken: row.voterToken,
      value: row.value,
      comment: row.comment ?? undefined,
      submittedAt: row.submittedAt,
      attendeeData: row.attendeeData ? JSON.parse(row.attendeeData) : undefined,
    };
  }

  // Vote loops (CONSENT_LOOP)
  async getVoteLoops(voteId: string): Promise<VoteLoop[]> {
    const rows = this.db.prepare('SELECT * FROM "voteLoops" WHERE "voteId" = ? ORDER BY "proposalId" ASC, "roundNumber" ASC').all(voteId) as unknown as VoteLoopDbRow[];
    return rows.map(row => this.mapVoteLoopDbRowToEntity(row));
  }

  async createVoteLoop(voteId: string, loop: Partial<VoteLoop>): Promise<VoteLoop> {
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

    this.db.prepare(`
      INSERT INTO "voteLoops"("id", "voteId", "proposalId", "roundNumber", "proposalContent", "openedAt", "closedAt", "openedByUserId")
      VALUES(@id, @voteId, @proposalId, @roundNumber, @proposalContent, @openedAt, @closedAt, @openedByUserId)
    `).run({
      id: newLoop.id,
      voteId: newLoop.voteId,
      proposalId: newLoop.proposalId,
      roundNumber: newLoop.roundNumber,
      proposalContent: newLoop.proposalContent,
      openedAt: newLoop.openedAt,
      closedAt: newLoop.closedAt ?? null,
      openedByUserId: newLoop.openedByUserId,
    });

    return newLoop;
  }

  async updateVoteLoop(loopId: string, patch: Partial<VoteLoop>): Promise<VoteLoop | null> {
    const rows = this.db.prepare('SELECT * FROM "voteLoops" WHERE "id" = ?').all(loopId) as unknown as VoteLoopDbRow[];
    if (rows.length === 0) return null;
    const current = this.mapVoteLoopDbRowToEntity(rows[0]);

    const updated: VoteLoop = { ...current, ...patch };

    this.db.prepare(`
      UPDATE "voteLoops" SET
        "proposalContent" = @proposalContent,
        "closedAt" = @closedAt
      WHERE "id" = @id
    `).run({
      id: updated.id,
      proposalContent: updated.proposalContent,
      closedAt: updated.closedAt ?? null,
    });

    return updated;
  }

  async closeVoteLoop(loopId: string): Promise<VoteLoop | null> {
    const rows = this.db.prepare('SELECT * FROM "voteLoops" WHERE "id" = ?').all(loopId) as unknown as VoteLoopDbRow[];
    if (rows.length === 0) return null;

    this.db.prepare(`
      UPDATE "voteLoops" SET
        "closedAt" = @closedAt
      WHERE "id" = @id
    `).run({
      id: loopId,
      closedAt: new Date().toISOString(),
    });

    const updatedRows = this.db.prepare('SELECT * FROM "voteLoops" WHERE "id" = ?').all(loopId) as unknown as VoteLoopDbRow[];
    return this.mapVoteLoopDbRowToEntity(updatedRows[0]);
  }

  async importVoteLoops(items: VoteLoop[]): Promise<void> {
    const insertStmt = this.db.prepare(`
      INSERT INTO "voteLoops"("id", "voteId", "proposalId", "roundNumber", "proposalContent", "openedAt", "closedAt", "openedByUserId")
      VALUES(@id, @voteId, @proposalId, @roundNumber, @proposalContent, @openedAt, @closedAt, @openedByUserId)
      ON CONFLICT("voteId", "proposalId", "roundNumber") DO UPDATE SET
        "proposalContent" = excluded."proposalContent",
        "closedAt" = excluded."closedAt"
    `);

    this.db.exec('BEGIN');
    try {
      for (const item of items) {
        insertStmt.run({
          id: item.id,
          voteId: item.voteId,
          proposalId: item.proposalId,
          roundNumber: item.roundNumber,
          proposalContent: item.proposalContent,
          openedAt: item.openedAt,
          closedAt: item.closedAt ?? null,
          openedByUserId: item.openedByUserId,
        });
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private mapVoteLoopDbRowToEntity(row: VoteLoopDbRow): VoteLoop {
    return {
      id: row.id,
      voteId: row.voteId,
      proposalId: row.proposalId,
      roundNumber: row.roundNumber,
      proposalContent: row.proposalContent,
      openedAt: row.openedAt,
      closedAt: row.closedAt ?? undefined,
      openedByUserId: row.openedByUserId,
    };
  }

  // Vote moderators
  async getVoteModerators(voteId: string): Promise<VoteModerator[]> {
    const rows = this.db.prepare('SELECT * FROM "voteModerators" WHERE "voteId" = ? AND "active" = 1 ORDER BY "addedAt" ASC').all(voteId) as unknown as VoteModeratorDbRow[];
    return rows.map(row => this.mapVoteModeratorDbRowToEntity(row));
  }

  async addVoteModerator(voteId: string, input: { displayName: string; email?: string; addedByUserId: string }): Promise<VoteModerator> {
    const newModerator: VoteModerator = {
      id: crypto.randomUUID(),
      voteId,
      displayName: input.displayName,
      email: input.email,
      token: crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, ''),
      addedByUserId: input.addedByUserId,
      addedAt: new Date().toISOString(),
      active: true,
    };

    this.db.prepare(`
      INSERT INTO "voteModerators"("id", "voteId", "userId", "displayName", "email", "token", "addedByUserId", "addedAt", "active", "lastSeenAt")
      VALUES(@id, @voteId, @userId, @displayName, @email, @token, @addedByUserId, @addedAt, @active, @lastSeenAt)
    `).run({
      id: newModerator.id,
      voteId: newModerator.voteId,
      userId: newModerator.userId ?? null,
      displayName: newModerator.displayName,
      email: newModerator.email ?? null,
      token: newModerator.token,
      addedByUserId: newModerator.addedByUserId,
      addedAt: newModerator.addedAt,
      active: 1,
      lastSeenAt: null,
    });

    return newModerator;
  }

  async revokeVoteModerator(moderatorId: string): Promise<void> {
    this.db.prepare('UPDATE "voteModerators" SET "active" = 0 WHERE "id" = ?').run(moderatorId);
  }

  async verifyVoteModeratorToken(token: string): Promise<{ vote: VoteEntity; moderator: VoteModerator } | null> {
    const rows = this.db.prepare('SELECT * FROM "voteModerators" WHERE "token" = ? AND "active" = 1').all(token) as unknown as VoteModeratorDbRow[];
    if (rows.length === 0) return null;
    const moderator = this.mapVoteModeratorDbRowToEntity(rows[0]);
    const vote = await this.getVoteById(moderator.voteId);
    if (!vote) return null;
    return { vote, moderator };
  }

  async resolveVoteModeratorToken(token: string): Promise<{ vote: VoteEntity; moderator: VoteModerator } | null> {
    const resolved = await this.verifyVoteModeratorToken(token);
    if (!resolved) return null;
    this.db.prepare('UPDATE "voteModerators" SET "lastSeenAt" = ? WHERE "id" = ?').run(new Date().toISOString(), resolved.moderator.id);
    return resolved;
  }

  async importVoteModerators(items: VoteModerator[]): Promise<void> {
    const insertStmt = this.db.prepare(`
      INSERT INTO "voteModerators"("id", "voteId", "userId", "displayName", "email", "token", "addedByUserId", "addedAt", "active", "lastSeenAt")
      VALUES(@id, @voteId, @userId, @displayName, @email, @token, @addedByUserId, @addedAt, @active, @lastSeenAt)
      ON CONFLICT("token") DO UPDATE SET
        "displayName" = excluded."displayName",
        "active" = excluded."active"
    `);

    this.db.exec('BEGIN');
    try {
      for (const item of items) {
        insertStmt.run({
          id: item.id,
          voteId: item.voteId,
          userId: item.userId ?? null,
          displayName: item.displayName,
          email: item.email ?? null,
          token: item.token,
          addedByUserId: item.addedByUserId,
          addedAt: item.addedAt,
          active: item.active ? 1 : 0,
          lastSeenAt: item.lastSeenAt ?? null,
        });
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private mapVoteModeratorDbRowToEntity(row: VoteModeratorDbRow): VoteModerator {
    return {
      id: row.id,
      voteId: row.voteId,
      userId: row.userId ?? undefined,
      displayName: row.displayName,
      email: row.email ?? undefined,
      token: row.token,
      addedByUserId: row.addedByUserId,
      addedAt: row.addedAt,
      active: row.active === 1,
      lastSeenAt: row.lastSeenAt ?? undefined,
    };
  }

  private mapCircleDbRowToEntity(row: CircleDbRow): CircleEntity {
    return {
      id: row.id,
      name: row.name,
      parentId: row.parentId,
      nodeType: row.nodeType as CircleNodeType,
      modifier: row.modifier as CircleNodeModifier | undefined,
      color: row.color ?? undefined,
      size: row.size ?? undefined,
      purpose: row.purpose ?? undefined,
      missions: row.missions ?? undefined,
      authorityScope: row.authorityScope ?? undefined,
      order: row.order ?? undefined,
      assignments: row.assignments ? JSON.parse(row.assignments) : undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapReminderDbRowToEntity(row: ReminderDbRow): ReminderEntity {
    return {
      id: row.id,
      userId: row.userId,
      taskId: row.taskId ?? undefined,
      title: row.title,
      description: row.description ?? undefined,
      titleKey: row.titleKey ?? undefined,
      titleParams: row.titleParams ? JSON.parse(row.titleParams) : undefined,
      descriptionKey: row.descriptionKey ?? undefined,
      descriptionParams: row.descriptionParams ? JSON.parse(row.descriptionParams) : undefined,
      read: row.read === 1,
      persistent: row.persistent === 1,
      triggerDate: row.triggerDate ?? undefined,
      offsetMinutes: row.offsetMinutes ?? undefined,
      snoozeDurationMinutes: row.snoozeDurationMinutes ?? undefined,
      originalTriggerDate: row.originalTriggerDate ?? undefined,
      state: row.state as 'scheduled' | 'triggered' | 'read' | 'dismissed',
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  // Pomodoro sessions
  async listPomodoroSessions(userId?: string, since?: number): Promise<PomodoroSession[]> {
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (userId) {
      conditions.push('"userId" = ?');
      params.push(userId);
    }
    if (since) {
      conditions.push('"startTime" >= ?');
      params.push(since);
    }

    const whereClause = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT * FROM "pomodoroSessions"${whereClause} ORDER BY "startTime" DESC`).all(...params) as unknown as PomodoroSessionDbRow[];

    return rows.map(row => ({
      id: row.id,
      taskId: row.taskId ?? undefined,
      userId: row.userId,
      startTime: row.startTime,
      endTime: row.endTime,
      phase: row.phase as 'work' | 'short-break' | 'long-break',
      duration: row.duration,
      completed: row.completed === 1,
      ...(row.multiplier != null && row.multiplier > 1 ? { multiplier: row.multiplier as 2 | 3 } : {}),
    }));
  }

  async createPomodoroSession(session: PomodoroSession): Promise<PomodoroSession & { warnings?: string[] }> {
    let taskId = session.taskId ?? null;
    const warnings: string[] = [];
    if (taskId !== null) {
      const task = this.db.prepare('SELECT "id" FROM "tasks" WHERE "id" = ?').get(taskId);
      if (!task) {
        taskId = null;
        warnings.push(`taskId "${session.taskId}" does not exist; session saved without task link`);
      }
    }
    this.db.prepare(`
      INSERT INTO "pomodoroSessions"("id", "taskId", "userId", "startTime", "endTime", "phase", "duration", "completed", "multiplier")
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT("id") DO UPDATE SET
        "taskId" = excluded."taskId",
        "userId" = excluded."userId",
        "startTime" = excluded."startTime",
        "endTime" = excluded."endTime",
        "phase" = excluded."phase",
        "duration" = excluded."duration",
        "completed" = excluded."completed",
        "multiplier" = excluded."multiplier"
      WHERE "pomodoroSessions"."userId" = excluded."userId"
    `).run(
      session.id,
      taskId,
      session.userId,
      session.startTime,
      session.endTime,
      session.phase,
      session.duration,
      session.completed ? 1 : 0,
      session.multiplier ?? 1,
    );
    const result: PomodoroSession & { warnings?: string[] } = { ...session, taskId: taskId ?? undefined };
    if (warnings.length > 0) result.warnings = warnings;
    return result;
  }

  async deletePomodoroSession(id: string, userId?: string): Promise<number> {
    // See the Postgres implementation: an optional userId scopes the delete to
    // its owner so a non-manager route does not have to read the full history.
    const result = userId
      ? this.db.prepare('DELETE FROM "pomodoroSessions" WHERE "id" = ? AND "userId" = ?').run(id, userId)
      : this.db.prepare('DELETE FROM "pomodoroSessions" WHERE "id" = ?').run(id);
    return Number(result.changes ?? 0);
  }

  async importPomodoroSessions(sessions: PomodoroSession[]): Promise<void> {
    const insertStmt = this.db.prepare(`
      INSERT INTO "pomodoroSessions"("id", "taskId", "userId", "startTime", "endTime", "phase", "duration", "completed", "multiplier")
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT("id") DO UPDATE SET
        "taskId" = excluded."taskId",
        "userId" = excluded."userId",
        "startTime" = excluded."startTime",
        "endTime" = excluded."endTime",
        "phase" = excluded."phase",
        "duration" = excluded."duration",
        "completed" = excluded."completed",
        "multiplier" = excluded."multiplier"
      WHERE "pomodoroSessions"."userId" = excluded."userId"
    `);

    this.db.exec('BEGIN');
    try {
      for (const session of sessions) {
        insertStmt.run(
          session.id,
          session.taskId ?? null,
          session.userId,
          session.startTime,
          session.endTime,
          session.phase,
          session.duration,
          session.completed ? 1 : 0,
          session.multiplier ?? 1,
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  async clearAllPomodoroSessions(): Promise<void> {
    this.db.exec('DELETE FROM "pomodoroSessions"');
  }

  async deletePomodoroSessionsByUser(userId: string): Promise<void> {
    this.db.prepare('DELETE FROM "pomodoroSessions" WHERE "userId" = ?').run(userId);
  }

  async hasWorkspaceContent(): Promise<boolean> {
    // Structural rows (circles, users, grants) are deliberately excluded: a
    // freshly reset workspace has those but no user content.
    const contentTables = [
      'tasks',
      'reminders',
      'pomodoroSessions',
      'qolSurvey',
      'fertilizationBoard',
      'dreamBoard',
      'salaryBoard',
      'boardSnapshots',
      'sprintStateScoped',
      'sprintState',
      'votes',
      'voteResponses',
      'voteRankingSubmissions',
      'voteLoops',
      'voteModerators',
      'frameworks',
    ];
    for (const table of contentTables) {
      if (this.db.prepare(`SELECT 1 FROM "${table}" LIMIT 1`).get()) return true;
    }
    return false;
  }

  async clearAllData(): Promise<void> {
    // Drop all tables to prompt a full schema reset on next initialize or strictly here
    this.db.exec('BEGIN');
    try {
      this.db.exec('DROP TABLE IF EXISTS "tasks"');
      this.db.exec('DROP TABLE IF EXISTS "userSettings"');
      this.db.exec('DROP TABLE IF EXISTS "appSettings"');
      this.db.exec('DROP TABLE IF EXISTS "qolSurvey"');
      this.db.exec('DROP TABLE IF EXISTS "filters"');
      this.db.exec('DROP TABLE IF EXISTS "fertilizationBoard"');
      this.db.exec('DROP TABLE IF EXISTS "dreamBoard"');
      this.db.exec('DROP TABLE IF EXISTS "boardSnapshots"');
      this.db.exec('DROP TABLE IF EXISTS "salaryBoard"');
      this.db.exec('DROP TABLE IF EXISTS "sprintState"');
      this.db.exec('DROP TABLE IF EXISTS "sprintStateScoped"');
      this.db.exec('DROP TABLE IF EXISTS "legacyScopeMigrations"');
      this.db.exec('DROP TABLE IF EXISTS "sprintWellbeing"');
      this.db.exec('DROP TABLE IF EXISTS "sprintRetroContribution"');
      this.db.exec('DROP TABLE IF EXISTS "circles"');
      this.db.exec('DROP TABLE IF EXISTS "reminders"');
      this.db.exec('DROP TABLE IF EXISTS "frameworks"');
      this.db.exec('DROP TABLE IF EXISTS "votes"');
      this.db.exec('DROP TABLE IF EXISTS "voteResponses"');
      this.db.exec('DROP TABLE IF EXISTS "voteRankingSubmissions"');
      this.db.exec('DROP TABLE IF EXISTS "voteLoops"');
      this.db.exec('DROP TABLE IF EXISTS "voteModerators"');
      this.db.exec('DROP TABLE IF EXISTS "pomodoroSessions"');
      this.db.exec('DROP TABLE IF EXISTS "accessGrants"');
      this.db.exec('DROP TABLE IF EXISTS "sessions"');
      this.db.exec('DROP TABLE IF EXISTS "accessRoles"');

      // Also drop legacy tables if they exist
      this.db.exec('DROP TABLE IF EXISTS tasks');
      this.db.exec('DROP TABLE IF EXISTS user_settings');
      this.db.exec('DROP TABLE IF EXISTS app_settings');
      this.db.exec('DROP TABLE IF EXISTS qol_survey');
      this.db.exec('DROP TABLE IF EXISTS filters');
      this.db.exec('DROP TABLE IF EXISTS fertilization_board');
      this.db.exec('DROP TABLE IF EXISTS dream_board');
      this.db.exec('DROP TABLE IF EXISTS celebration_board');

      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    // Re-initialize OUTSIDE the transaction to avoid auto-commit conflicts
    await this.initialize();
  }
}