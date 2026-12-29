import { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { DbClient, SessionRecord, SprintWellbeingRecord, SprintRetroContributionRecord, VoteResponseUpsert, VoteResetGuard, VotePokerWriteGuard, POKER_BLIND_WARMUP_DAYS, LEGACY_DONE_RECURRENCE_PREDICATE, LEGACY_DONE_RECURRENCE_INDEX_PREDICATE, accessGrantRootAllowPredicate, voteResetGuardMatches, votePokerWriteGuardMatches, applyTaskTemporalMirror, parseStoredColumnOrder, type SeriesOccurrenceRow, type UserProfileRow, type UserWorkloadRow } from './index.js';
import type { SprintRetroContributionExport } from '../../src/lib/sprint-types.js';
import { LEGACY_BOARD_TABLES, LEGACY_MIGRATION_BATCH_SIZE, LEGACY_ONE_ROW_TABLES, LEGACY_SCOPED_TABLES, buildLegacyScopesPendingSql, buildWellbeingMoveSql, buildWellbeingStrandedSql, isScopedWellbeingKey } from './legacy-scopes.js';
import type { SprintStateEntity } from '../../src/lib/sprint-types.js';
import { applyStoredSprintArtifacts, collectSprintArtifacts, mergeServerOwnedSprintArtifacts, parseSprintArtifacts } from './sprint-artifact-merge.js';
import { isPostgresForeignKeyViolation, resolveReminderTaskLinks, withReminderTaskLinkFallback } from './reminder-task-links.js';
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
  MonthlyBalanceData,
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
import { DEFAULT_CATEGORIES, sanitizeAppSettingsTaxonomy, sanitizeCategories, sanitizeColorLabels } from '../../src/lib/workspace-taxonomy.js';
import { mergeAttendeeDisplayName } from '../../src/lib/attendance.js';

// Raw database row types for pg (JSONB is already parsed, booleans are booleans)
interface TaskDbRow {
  id: string;
  parentId: string | null;
  title: string;
  createdAt: string;
  updatedAt: string | null;
  triageStatus: string;
  urgent: boolean;
  impact: boolean;
  majorIncident: boolean;
  sprintTarget: boolean;
  difficulty: number;
  timer: { startTime: number | null; elapsedTime: number; isRunning: boolean } | null;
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
  linkedVoteIds: string[] | null;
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

interface UserSettingsDbRow {
  userId: string;
  username: string;
  logo: string;
  hasCompletedOnboarding: boolean;
  workload: number | null;
  splitTime: string | null;
  monthlyBalances: Record<string, unknown> | null;
  cardCompactness: number | null;
  timezone: string | null;
  weekStartDay: number | null;
  defaultPlanView: string | null;
  plannerDefault: boolean | null;
  preferredWorkingDays: number[] | Record<string, number> | null;
  trigram: string | null;
  pomodoroConfig: Record<string, unknown> | null;
  focusModeConfig: Record<string, unknown> | null;
  travelerConfig: Record<string, unknown> | null;
  nonActionPeriodHours: number | null;
  drivingMetricsReports: unknown;
  archived: boolean | null;
  hasSeenProductTour: boolean | null;
  productTourVersion: number | null;
  oidcSub: string | null;
  oidcIssuer: string | null;
  email: string | null;
  emailVerified: boolean | null;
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
  assignments: unknown;
  createdAt: string;
  updatedAt: string;
}

interface AccessRoleDbRow {
  id: string;
  name: string;
  description: string | null;
  permissions: AccessRoleEntity['permissions'];
  parentRoleIds: string[];
  features: Record<string, boolean>;
  system: boolean;
  createdAt: string;
  updatedAt: string;
}

interface AccessGrantDbRow {
  id: string;
  userId: string;
  roleId: string;
  scopeCircleId: string;
  effect: 'allow' | 'deny';
  includeDescendants: boolean;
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
   titleParams: Record<string, unknown> | null;
   descriptionKey: string | null;
   descriptionParams: Record<string, unknown> | null;
   read: boolean;
   persistent: boolean;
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
  wipLimitPerUser: 5,  categories: [...DEFAULT_CATEGORIES],
  colorLabels: {},
};
export async function createPostgresClient(connectionString?: string): Promise<DbClient> {
  // Use connection string from parameter or environment variable
  const dbUrl = connectionString || process.env.DATABASE_URL;
  if (!dbUrl) {
    throw new Error('Database connection string not provided. Set DATABASE_URL environment variable or pass as parameter.');
  }

  const pool = new Pool({
    connectionString: dbUrl,
    max: 20, // Maximum number of clients in the pool
    idleTimeoutMillis: 30000, // Close idle clients after 30 seconds
    connectionTimeoutMillis: 2000, // Return an error after 2 seconds if connection could not be established
  });

  return new PostgresClient(pool);
}

/**
 * Rows still carrying the legacy `'root'` sentinel (or NULL for tasks). The
 * sprintState branch only counts as pending when neither a legacy `'root'` nor
 * a real-root scoped row exists yet; gating it on the whole table let any
 * single circle's sprint write suppress the historical root sprint forever.
 * The statement text is shared with the SQLite client (see legacy-scopes.ts).
 */
const LEGACY_SCOPES_PENDING_SQL = buildLegacyScopesPendingSql((index) => `$${index}`);

/**
 * Fixed advisory-lock key that serializes the concurrent board-unique-index build
 * across replicas. Chosen once and never changed so all pods compete for it.
 */
const SCOPE_INDEX_ADVISORY_LOCK = 0x7033666f; // "p3fo"

/**
 * Separate advisory-lock key for the large-table scope-index build. Reusing the
 * board-index key let a background large-table build running on one replica (it
 * can take minutes) block a freshly started replica inside `initialize()` while
 * it waited to build the small board indexes, stalling readiness in a rolling
 * deploy. The two builds target disjoint tables, so distinct keys are safe.
 */
const LARGE_TABLE_INDEX_ADVISORY_LOCK = 0x70336671; // "p3fq"

/** Large scope-filtered tables whose scope indexes are built after `listen`. */
const SCOPE_INDEXED_TABLES = LEGACY_SCOPED_TABLES;
/** One-row-per-scope board tables whose unique scope index is needed by ON CONFLICT. */
const BOARD_SCOPE_TABLES = LEGACY_BOARD_TABLES;

interface ConcurrentIndexDefinition {
  name: string;
  definition: string;
  unique?: boolean;
}

/**
 * Small, hot indexes that must exist before the first write: the board upserts
 * rely on `ON CONFLICT ("scopeCircleId")`, which requires the unique index.
 */
const BOARD_SCOPE_UNIQUE_INDEXES: ConcurrentIndexDefinition[] = BOARD_SCOPE_TABLES.map((table) => ({
  name: `idx_${table}_scope`,
  definition: `"${table}"("scopeCircleId")`,
  unique: true,
}));

/**
 * Indexes over the large historical tables. A CONCURRENTLY build does not block
 * writes, but on a large table it can take minutes, so it runs after the server
 * is listening instead of gating readiness (a killed boot left an invalid index
 * and a crash-loop).
 */
const LARGE_TABLE_SCOPE_INDEXES: ConcurrentIndexDefinition[] = SCOPE_INDEXED_TABLES.flatMap((table) => [
  { name: `idx_${table}_scope`, definition: `"${table}"("scopeCircleId")` },
  // Scope filters use COALESCE("scopeCircleId", 'root'), which a plain column
  // index cannot satisfy.
  { name: `idx_${table}_scope_coalesce`, definition: `"${table}"(COALESCE("scopeCircleId", 'root'))` },
]);

/**
 * Fixed advisory-lock key that serializes the boot-time workspace-root
 * check-and-create across replicas. Distinct from the scope-index lock so the
 * two critical sections do not block each other.
 */
const ROOT_BOOTSTRAP_ADVISORY_LOCK = 0x70336670; // "p3fp"

/**
 * Fixed advisory-lock key that serializes access-grant mutations so the
 * last-owner check and the write are atomic across replicas. Distinct from the
 * bootstrap and scope-index locks so the critical sections do not block each
 * other.
 */
const ACCESS_GRANT_ADVISORY_LOCK = 0x70336672; // "p3fr"

/**
 * Serializes Done-recurrence reconciliation across replicas. Kept distinct from
 * the bootstrap lock so a long sweep cannot block workspace-root creation on
 * another replica; acquired with `pg_try_advisory_lock` so a replica whose
 * periodic tick loses the race skips instead of queuing a pooled connection.
 */
const MIGRATION_ADVISORY_LOCK = 0x70336673; // "p3fs"

class PostgresClient implements DbClient {
  constructor(private pool: Pool) { }

  async withBootstrapLock<T>(fn: () => Promise<T>): Promise<T> {
    // Session-level lock on a dedicated connection so every replica's
    // check-then-create is serialized; the callback may use other pooled
    // connections to read/create circles while this one holds the lock.
    const client = await this.pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock($1)', [ROOT_BOOTSTRAP_ADVISORY_LOCK]);
      return await fn();
    } finally {
      await client
        .query('SELECT pg_advisory_unlock($1)', [ROOT_BOOTSTRAP_ADVISORY_LOCK])
        .catch(() => undefined);
      client.release();
    }
  }

  async tryWithMigrationLock<T>(fn: () => Promise<T>): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock($1) AS locked',
        [MIGRATION_ADVISORY_LOCK],
      );
      if (!result.rows[0]?.locked) return false;
      try {
        await fn();
      } finally {
        await client
          .query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK])
          .catch(() => undefined);
      }
      return true;
    } finally {
      client.release();
    }
  }

  async withAccessGrantLock<T>(fn: () => Promise<T>): Promise<T> {
    // Session-level lock on a dedicated connection so the read-check-write of
    // the owner invariant is single-writer across replicas; the callback reads
    // and writes grants through other pooled connections.
    const client = await this.pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock($1)', [ACCESS_GRANT_ADVISORY_LOCK]);
      return await fn();
    } finally {
      await client
        .query('SELECT pg_advisory_unlock($1)', [ACCESS_GRANT_ADVISORY_LOCK])
        .catch(() => undefined);
      client.release();
    }
  }

  async initialize(): Promise<void> {
    // 1. Create tables FIRST before migration
    // This ensures tables exist when migrateSchema tries to add columns
    
    // Create tasks table
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "tasks" (
        "id" TEXT PRIMARY KEY,
        "parentId" TEXT,
        "title" TEXT NOT NULL,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        "triageStatus" TEXT NOT NULL,
        "urgent" BOOLEAN DEFAULT false,
        "impact" BOOLEAN DEFAULT false,
        "majorIncident" BOOLEAN DEFAULT false,
        "sprintTarget" BOOLEAN DEFAULT false,
        "difficulty" REAL DEFAULT 1,
        "timer" JSONB, -- JSONB for efficient JSON operations
        "category" TEXT DEFAULT 'General',
        "terminationDate" TIMESTAMP WITH TIME ZONE,
        "dueDate" TIMESTAMP WITH TIME ZONE,
        "dueTime" TEXT,
        "completedAt" TIMESTAMP WITH TIME ZONE,
        "comment" TEXT,
        "durationInMinutes" INTEGER,
        "priority" REAL,
        "userId" TEXT,
        "roleId" TEXT,
        "linkedVoteIds" JSONB,
        "blockedSince" TIMESTAMP WITH TIME ZONE,
        "plannedDate" TEXT,
        "plannedTime" TEXT,
        "plannedPosition" TEXT,
        "color" TEXT DEFAULT 'none',
        "recurrence" TEXT,
        "seriesId" TEXT,
        "occurrenceDate" TEXT,
        "deletedAt" TIMESTAMP WITH TIME ZONE,
        "doneRecurrenceReconciledAt" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "fk_tasks_parent" FOREIGN KEY ("parentId") REFERENCES "tasks" ("id") ON DELETE SET NULL DEFERRABLE INITIALLY IMMEDIATE
      )
    `);

    // Create userSettings table
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "userSettings" (
        "userId" TEXT PRIMARY KEY,
        "username" TEXT NOT NULL,
        "logo" TEXT,
        "hasCompletedOnboarding" BOOLEAN DEFAULT false,
        "workload" REAL DEFAULT 60,
        "splitTime" TEXT DEFAULT '13:00',
        "monthlyBalances" JSONB,
        "cardCompactness" INTEGER DEFAULT 0,
        "timezone" TEXT,
        "weekStartDay" INTEGER,
        "defaultPlanView" TEXT,
        "plannerDefault" BOOLEAN,
        "preferredWorkingDays" JSONB,
        "trigram" TEXT,
         "pomodoroConfig" JSONB,
         "focusModeConfig" JSONB,
         "travelerConfig" JSONB,
         "archived" BOOLEAN DEFAULT false,
         "hasSeenProductTour" BOOLEAN DEFAULT false,
         "productTourVersion" INTEGER DEFAULT 0,
         "drivingMetricsReports" JSONB,
         "oidcSub" TEXT,
         "oidcIssuer" TEXT,
         "email" TEXT,
         "emailVerified" BOOLEAN DEFAULT false
      )
    `);
    await this.pool.query(`ALTER TABLE "userSettings" ADD COLUMN IF NOT EXISTS "oidcSub" TEXT`);
    await this.pool.query(`ALTER TABLE "userSettings" ADD COLUMN IF NOT EXISTS "oidcIssuer" TEXT`);
    await this.pool.query(`ALTER TABLE "userSettings" ADD COLUMN IF NOT EXISTS "email" TEXT`);
    await this.pool.query(`ALTER TABLE "userSettings" ADD COLUMN IF NOT EXISTS "emailVerified" BOOLEAN DEFAULT false`);
    await this.pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS "idx_userSettings_oidc" ON "userSettings"("oidcIssuer", "oidcSub") WHERE "oidcSub" IS NOT NULL`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_userSettings_email" ON "userSettings"("email")`);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "sessions" (
        "idHash" TEXT PRIMARY KEY,
        "userId" TEXT NOT NULL,
        "csrfSecret" TEXT NOT NULL,
        "claims" JSONB NOT NULL DEFAULT '{}'::jsonb,
        "createdAt" TEXT NOT NULL,
        "expiresAt" TEXT NOT NULL,
        "lastSeenAt" TEXT NOT NULL,
        "revokedAt" TEXT
      )
    `);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_sessions_user" ON "sessions"("userId")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_sessions_expiry" ON "sessions"("expiresAt")`);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "accessRoles" (
        "id" TEXT PRIMARY KEY,
        "name" TEXT NOT NULL,
        "description" TEXT,
        "permissions" JSONB NOT NULL,
        "parentRoleIds" JSONB NOT NULL DEFAULT '[]'::jsonb,
        "features" JSONB NOT NULL DEFAULT '{}'::jsonb,
        "system" BOOLEAN NOT NULL DEFAULT false,
        "createdAt" TEXT NOT NULL,
        "updatedAt" TEXT NOT NULL
      )
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "accessGrants" (
        "id" TEXT PRIMARY KEY,
        "userId" TEXT NOT NULL,
        "roleId" TEXT NOT NULL,
        "scopeCircleId" TEXT NOT NULL,
        "effect" TEXT NOT NULL CHECK ("effect" IN ('allow', 'deny')),
        "includeDescendants" BOOLEAN NOT NULL DEFAULT true,
        "createdBy" TEXT,
        "createdAt" TEXT NOT NULL,
        "updatedAt" TEXT NOT NULL
      )
    `);

    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_access_grants_userId" ON "accessGrants"("userId")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_access_grants_scope" ON "accessGrants"("scopeCircleId")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_access_grants_role" ON "accessGrants"("roleId")`);

    // Create appSettings table
    await this.pool.query(`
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
        "categories" JSONB,
        "colorLabels" JSONB
      )
    `);

    // Insert default app settings if not exists
    const appSettingsResult = await this.pool.query('SELECT COUNT(*) as count FROM "appSettings"');
    if (parseInt(appSettingsResult.rows[0].count) === 0) {
      await this.pool.query(`
        INSERT INTO "appSettings" ("id", "splitTime", "userWorkloadPercentage", "weeksComputation", 
                                  "highImpactTaskGoal", "failureRateGoal", "qliGoal", "newCapabilitiesGoal", "hoursToBeDoneByDay",
                                  "vacationLimitMultiplier", "hourlyBalanceLimitUpper", "hourlyBalanceLimitLower", "cardAgingBaseDays", "timezone", "country", "region", "categories", "colorLabels") 
        VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
      `, [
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
      ]);
    }

    // Create qolSurvey table
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "qolSurvey" (
        "userId" TEXT PRIMARY KEY,
        "responses" JSONB
      )
    `);

    // Create filters table
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "filters" (
        "id" INTEGER PRIMARY KEY DEFAULT 1,
        "data" JSONB
      )
    `);

    // Create fertilizationBoard table
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "fertilizationBoard" (
        "id" INTEGER PRIMARY KEY DEFAULT 1,
        "data" JSONB
      )
    `);

    // Create dreamBoard table
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "dreamBoard" (
        "id" INTEGER PRIMARY KEY DEFAULT 1,
        "data" JSONB
      )
    `);

    // Board snapshots (content history for Dream / Fertilization boards)
    await this.pool.query(`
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
        "data" JSONB NOT NULL
      )
    `);

    // Staged snapshot imports: batches live here until an atomic commit applies
    // every touched scope in one transaction.
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "boardSnapshotImportSessions" (
        "id" TEXT PRIMARY KEY,
        "userId" TEXT NOT NULL,
        "createdAt" BIGINT NOT NULL,
        "totalBytes" BIGINT NOT NULL DEFAULT 0,
        "scopes" JSONB NOT NULL DEFAULT '[]'
      )
    `);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "boardSnapshotImportBatches" (
        "sessionId" TEXT NOT NULL,
        "seq" INTEGER NOT NULL,
        "boardType" TEXT NOT NULL,
        "payload" JSONB NOT NULL,
        PRIMARY KEY ("sessionId", "seq")
      )
    `);

    // Create salaryBoard table (transparent salary system)
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "salaryBoard" (
        "id" INTEGER PRIMARY KEY DEFAULT 1,
        "data" JSONB
      )
    `);

    // Sprint ceremony state
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "sprintState" (
        "id" INTEGER PRIMARY KEY DEFAULT 1,
        "data" JSONB
      )
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "sprintStateScoped" (
        "scopeCircleId" TEXT PRIMARY KEY,
        "data" JSONB NOT NULL,
        "serverArtifacts" JSONB
      )
    `);

    // Marker for one-off legacy-scope migrations whose source row is preserved
    // for rollback. Keeping the legacy `sprintState` row lets a rolled-back
    // pre-upgrade replica still read sprint ceremony state, while this marker
    // distinguishes a completed copy from a skipped one in findStrandedLegacyScopes.
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "legacyScopeMigrations" (
        "name" TEXT PRIMARY KEY,
        "completedAt" TEXT NOT NULL
      )
    `);

    // Anonymous WHO-5 responses: one row per user per sprint, editable until the
    // sprint closes and only ever returned to the contributing user. Sprint ids
    // are only unique per scope, so `scopeCircleId` is part of the key.
    //
    // Older databases created the table keyed only by (sprintId, userId). Those
    // responses shipped before scopes existed and belong to the legacy root
    // scope. Boot performs only the additive, mixed-version-safe part of the
    // upgrade: add `scopeCircleId` (existing rows and pre-upgrade-replica writes
    // default to `'root'`) and a unique index on the scoped triple so upgraded
    // replicas can upsert with ON CONFLICT ("scopeCircleId","sprintId","userId").
    // The legacy (sprintId, userId) primary key is intentionally kept so a
    // pre-upgrade replica's ON CONFLICT ("sprintId","userId") keeps working
    // during a rolling deploy. The destructive key swap happens only in the
    // operator-triggered migrateLegacyScopes() path, after every replica runs
    // the new version.
    const wellbeingColumns = await this.pool.query(
      `SELECT "column_name" FROM "information_schema"."columns"
       WHERE "table_schema" = current_schema() AND "table_name" = 'sprintWellbeing'`,
    );
    if (wellbeingColumns.rowCount > 0) {
      const wellbeingPk = await this.pool.query(
        `SELECT a."attname" AS "column" FROM pg_constraint con
         JOIN pg_attribute a ON a."attrelid" = con."conrelid" AND a."attnum" = ANY(con."conkey")
         WHERE con."conrelid" = '"sprintWellbeing"'::regclass AND con."contype" = 'p'`,
      );
      const hasScopedWellbeingPk = isScopedWellbeingKey(
        wellbeingPk.rows.map((row) => row.column as string),
      );
      if (!hasScopedWellbeingPk) {
        await this.pool.query(
          `ALTER TABLE "sprintWellbeing" ADD COLUMN IF NOT EXISTS "scopeCircleId" TEXT NOT NULL DEFAULT 'root'`,
        );
        await this.pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS "idx_sprintWellbeing_scoped_key"
             ON "sprintWellbeing" ("scopeCircleId", "sprintId", "userId")`,
        );
        console.warn(
          '[db] sprintWellbeing scoped key prepared; run POST /api/migrate-legacy-scopes after all replicas are upgraded to finalize the primary key.',
        );
      }
    }
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "sprintWellbeing" (
        "scopeCircleId" TEXT NOT NULL,
        "sprintId" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "answers" JSONB NOT NULL,
        "submittedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY ("scopeCircleId", "sprintId", "userId")
      )
    `);

    // Attributed retrospective contributions: one row per user per sprint,
    // revealed in the closing report only once the sprint is closed. Sprint ids
    // are only unique per scope, so `scopeCircleId` is part of the key.
    //
    // An earlier build of this feature created the table without that column,
    // keyed only by (sprintId, userId). `CREATE TABLE IF NOT EXISTS` would keep
    // that stale shape and every scope-bound query would fail, so reset it.
    // Only that unreleased intermediate schema matches, so no shipped data is
    // ever dropped here.
    const retroColumns = await this.pool.query(
      `SELECT "column_name" FROM "information_schema"."columns"
       WHERE "table_schema" = current_schema() AND "table_name" = 'sprintRetroContribution'`,
    );
    if (
      retroColumns.rowCount > 0 &&
      !retroColumns.rows.some((row) => row.column_name === 'scopeCircleId')
    ) {
      await this.pool.query('DROP TABLE "sprintRetroContribution" CASCADE');
    }
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "sprintRetroContribution" (
        "scopeCircleId" TEXT NOT NULL,
        "sprintId" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "fields" JSONB NOT NULL,
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY ("scopeCircleId", "sprintId", "userId")
      )
    `);
    // `deleteUserData`/`migrateUser` delete by `userId` alone, which the
    // composite primary key cannot serve (leftmost prefix only); index the
    // trailing column like the other user-scoped tables.
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_sprintRetroContribution_userId" ON "sprintRetroContribution"("userId")`);

    // Circles table (EasyCIRCLE - organizational structure visualization)
    await this.pool.query(`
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
        "assignments" JSONB, -- Users assigned to this role with involvement types
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        CONSTRAINT "fk_circles_parent" FOREIGN KEY ("parentId") REFERENCES "circles" ("id") ON DELETE SET NULL DEFERRABLE INITIALLY IMMEDIATE
      )
    `);

    // Reminders table
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "reminders" (
        "id" TEXT PRIMARY KEY,
        "userId" TEXT NOT NULL,
        "taskId" TEXT,
        "title" TEXT NOT NULL,
        "description" TEXT,
        "titleKey" TEXT,
        "titleParams" JSONB,
        "descriptionKey" TEXT,
        "descriptionParams" JSONB,
        "read" BOOLEAN DEFAULT false,
        "persistent" BOOLEAN DEFAULT false,
        "triggerDate" TIMESTAMP WITH TIME ZONE,
        "offsetMinutes" INTEGER,
        "snoozeDurationMinutes" INTEGER,
        "originalTriggerDate" TIMESTAMP WITH TIME ZONE,
        "state" TEXT DEFAULT 'scheduled' CHECK ("state" IN ('scheduled', 'triggered', 'read', 'dismissed')),
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        CONSTRAINT "fk_reminders_task" FOREIGN KEY ("taskId") REFERENCES "tasks" ("id") ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
      )
    `);

    // Frameworks table
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "frameworks" (
        "id" TEXT PRIMARY KEY,
        "name" TEXT NOT NULL,
        "frameworkType" TEXT NOT NULL CHECK ("frameworkType" IN ('intentional', 'collaborative')),
        "parentId" TEXT,
        "categories" JSONB NOT NULL DEFAULT '[]',
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        CONSTRAINT "fk_frameworks_parent" FOREIGN KEY ("parentId") REFERENCES "frameworks" ("id") DEFERRABLE INITIALLY DEFERRED
      )
    `);

    // Votes table
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "votes" (
        "id" TEXT PRIMARY KEY,
        "slug" TEXT NOT NULL UNIQUE,
        "title" TEXT NOT NULL,
        "description" TEXT,
        "ownerId" TEXT NOT NULL,
        "proposals" JSONB NOT NULL DEFAULT '[]',
        "config" JSONB NOT NULL DEFAULT '{}',
        "outcome" JSONB,
        "linkedTaskId" TEXT,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL
      )
    `);

    // Vote responses table
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "voteResponses" (
        "id" TEXT PRIMARY KEY,
        "voteId" TEXT NOT NULL REFERENCES "votes"("id") ON DELETE CASCADE,
        "proposalId" TEXT,
        "loopId" TEXT,
        "userId" TEXT,
        "voterToken" TEXT NOT NULL,
        "value" DOUBLE PRECISION NOT NULL,
        "comment" TEXT,
        "submittedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        "attendeeData" JSONB
      )
    `);
    // Replace legacy single-response-per-voter constraint with one that allows
    // one response per (voter, proposal[, loop]) so multi-proposal votes work.
    await this.pool.query(`
      DO $$
      DECLARE
        constraint_record RECORD;
      BEGIN
        FOR constraint_record IN
          SELECT conname FROM pg_constraint
          WHERE conrelid = '"voteResponses"'::regclass
            AND contype = 'u'
            AND ARRAY(
              SELECT attname FROM pg_attribute
              WHERE attrelid = conrelid AND attnum = ANY(conkey)
              ORDER BY array_position(conkey, attnum)
            ) = ARRAY["voteId", "voterToken"]
        LOOP
          EXECUTE format('ALTER TABLE "voteResponses" DROP CONSTRAINT %I', constraint_record.conname);
        END LOOP;
      END $$;
    `);
    await this.pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "idx_voteResponses_voter_proposal_loop"
        ON "voteResponses" ("voteId", "voterToken", COALESCE("proposalId", ''), COALESCE("loopId", ''))
    `);

    // Comparative prioritization ballots
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "voteRankingSubmissions" (
        "id" TEXT PRIMARY KEY,
        "voteId" TEXT NOT NULL REFERENCES "votes"("id") ON DELETE CASCADE,
        "voterToken" TEXT NOT NULL,
        "userId" TEXT,
        "displayName" TEXT,
        "draftPayload" JSONB,
        "submittedPayload" JSONB,
        "draftUpdatedAt" TIMESTAMP WITH TIME ZONE,
        "submittedAt" TIMESTAMP WITH TIME ZONE,
        "lastSeenAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        UNIQUE("voteId", "voterToken")
      )
    `);
    // The UNIQUE("voteId", "voterToken") constraint already provides a btree
    // index whose leading column is voteId, so no separate voteId index is needed.

    // Vote loops table (CONSENT_LOOP)
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "voteLoops" (
        "id" TEXT PRIMARY KEY,
        "voteId" TEXT NOT NULL REFERENCES "votes"("id") ON DELETE CASCADE,
        "proposalId" TEXT NOT NULL DEFAULT '',
        "roundNumber" INTEGER NOT NULL,
        "proposalContent" TEXT NOT NULL,
        "openedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        "closedAt" TIMESTAMP WITH TIME ZONE,
        "openedByUserId" TEXT NOT NULL,
        "gatingValue" INTEGER,
        "gatingComment" TEXT,
        UNIQUE("voteId", "proposalId", "roundNumber")
      )
    `);

    // Vote moderators table
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "voteModerators" (
        "id" TEXT PRIMARY KEY,
        "voteId" TEXT NOT NULL REFERENCES "votes"("id") ON DELETE CASCADE,
        "userId" TEXT,
        "displayName" TEXT NOT NULL,
        "email" TEXT,
        "token" TEXT NOT NULL UNIQUE,
        "addedByUserId" TEXT NOT NULL,
        "addedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        "active" BOOLEAN NOT NULL DEFAULT TRUE,
        "lastSeenAt" TIMESTAMP WITH TIME ZONE
      )
    `);

    // Create pomodoroSessions table
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "pomodoroSessions" (
        "id" TEXT PRIMARY KEY,
        "taskId" TEXT REFERENCES "tasks"("id") ON DELETE SET NULL,
        "userId" TEXT NOT NULL,
        "startTime" BIGINT NOT NULL,
        "endTime" BIGINT NOT NULL,
        "phase" TEXT NOT NULL,
        "duration" BIGINT NOT NULL,
        "completed" BOOLEAN NOT NULL DEFAULT FALSE,
        "multiplier" INTEGER NOT NULL DEFAULT 1
      )
    `);
    // Add multiplier column for existing deployments (pomodoro boost feature)
    await this.pool.query(`ALTER TABLE "pomodoroSessions" ADD COLUMN IF NOT EXISTS "multiplier" INTEGER NOT NULL DEFAULT 1`);
    await this.pool.query(`ALTER TABLE "voteResponses" ADD COLUMN IF NOT EXISTS "attendeeData" JSONB`);
    // These indexes dramatically improve query performance when filtering by userId, parentId, or triageStatus
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_tasks_userId" ON "tasks"("userId")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_tasks_parentId" ON "tasks"("parentId")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_tasks_triageStatus" ON "tasks"("triageStatus")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_tasks_createdAt" ON "tasks"("createdAt")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_tasks_priority" ON "tasks"("priority")`);
    // Composite index for common filtering patterns (user + status)
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_tasks_userId_triageStatus" ON "tasks"("userId", "triageStatus")`);

    // Circles indexes
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_circles_parentId" ON "circles"("parentId")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_circles_nodeType" ON "circles"("nodeType")`);

    // Reminders indexes
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_reminders_userId" ON "reminders"("userId")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_reminders_taskId" ON "reminders"("taskId")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_reminders_state" ON "reminders"("state")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_reminders_triggerDate" ON "reminders"("triggerDate")`);

    // Frameworks indexes
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_frameworks_frameworkType" ON "frameworks"("frameworkType")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_frameworks_parentId" ON "frameworks"("parentId")`);

    // Votes indexes
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_votes_slug" ON "votes"("slug")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_votes_ownerId" ON "votes"("ownerId")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_votes_linkedTaskId" ON "votes"("linkedTaskId")`);
    // Startup poker recovery must find the handful of armed rounds without
    // scanning every historical vote. The partial index matches the predicate
    // of `getPokerVotesAwaitingReveal`.
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_votes_poker_armed" ON "votes"(("config"->'poker'->>'revealAt')) WHERE "config"->>'mode' = 'POKER_PLANNING' AND "config"->>'phase' = 'OPEN'`);
    // The startup blind-reveal warm must not full-scan the votes table; this
    // partial, expression index matches the predicate of
    // `getUnrevealedPokerVoteStates` exactly.
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_votes_poker_unrevealed" ON "votes"(("config"->'poker'->>'revealedAt')) WHERE jsonb_typeof("config"->'poker') = 'object' AND "config"->'poker'->>'revealedAt' IS NULL`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_voteResponses_voteId" ON "voteResponses"("voteId")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_voteResponses_loopId" ON "voteResponses"("loopId")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_voteLoops_voteId" ON "voteLoops"("voteId")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_voteModerators_voteId" ON "voteModerators"("voteId")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_voteModerators_token" ON "voteModerators"("token")`);

    // Pomodoro sessions indexes
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_pomodoro_userId" ON "pomodoroSessions"("userId")`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "idx_pomodoro_startTime" ON "pomodoroSessions"("startTime")`);

    // Board snapshot index: list history for one board, newest first.
    await this.pool.query(`CREATE INDEX IF NOT EXISTS "boardSnapshots_board_created_idx" ON "boardSnapshots" ("boardType", "createdAt" DESC)`);

    // Add the per-scope column only after every target table exists. This block
    // previously ran right after `userSettings` and crashed a fresh database
    // ("relation does not exist") because votes/frameworks/boardSnapshots and
    // the board tables are created later in this method.
    for (const table of ['tasks', 'votes', 'frameworks', 'boardSnapshots', 'reminders', 'pomodoroSessions', 'fertilizationBoard', 'dreamBoard', 'salaryBoard']) {
      // Default to the legacy 'root' scope so adding the column to an existing
      // table is metadata-only: Postgres fills existing rows with the default
      // instead of needing a full-table UPDATE on the first deploy.
      await this.pool.query(`ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "scopeCircleId" TEXT DEFAULT 'root'`);
    }
    // Existing rows already received the legacy 'root' sentinel from
    // `ADD COLUMN ... DEFAULT 'root'` above (metadata-only on Postgres), so no
    // NULL normalization runs here. Re-running `UPDATE ... WHERE IS NULL` on
    // every boot scanned each large table to rewrite nothing, and the goal is
    // that legacy data is only normalized by POST /api/migrate-legacy-scopes.
    // A straggling NULL (a pre-default write) is handled by that migration.
    //
    // The one-row-per-scope boards use a surrogate primary key so several scopes
    // can coexist. Allocating it with MAX(id)+1 raced concurrent writers into a
    // primary-key violation that ON CONFLICT (scopeCircleId) cannot catch, so the
    // id comes from a sequence instead.
    for (const table of BOARD_SCOPE_TABLES) {
      const sequence = `${table.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}_id_seq`;
      await this.pool.query(`CREATE SEQUENCE IF NOT EXISTS ${sequence}`);
      await this.pool.query(
        `ALTER TABLE "${table}" ALTER COLUMN "id" SET DEFAULT nextval('${sequence}')`,
      );
      // Seed a freshly created sequence past any existing row. Only when it has
      // never been called, so a rolling-deploy boot cannot move a live sequence
      // backwards and hand out an id another replica already used.
      await this.pool.query(
        `SELECT setval('${sequence}', (SELECT COALESCE(MAX("id"), 0) + 1 FROM "${table}"))
         FROM ${sequence} WHERE NOT is_called`,
      );
    }
    // Build the small, hot unique board indexes before serving: the board
    // upserts rely on ON CONFLICT ("scopeCircleId"). They are non-blocking
    // (CONCURRENTLY) and serialized with an advisory lock against other replicas;
    // an interrupted build's INVALID index is dropped and rebuilt here.
    await this.buildConcurrentIndexes(BOARD_SCOPE_UNIQUE_INDEXES);

    // 2. Run migrations AFTER tables exist
    try {
      await this.migrateSchema();
    } catch (error) {
      console.error('PostgreSQL migration failed:', error);
    }
  }

  private async migrateSchema(): Promise<void> {
    const runMigration = async (table: string, oldCol: string, newCol: string) => {
      try {
        // Check if column exists. Note: table names and column names in information_schema are usually lowercase for unquoted identifiers.
        // But here we are dealing with renaming from snake_case (likely unquoted creation) to camelCase (quoted).
        // If table was created as `CREATE TABLE tasks`, it is 'tasks'.
        // If created as `CREATE TABLE "tasks"`, it is 'tasks' (case sensitive if it had mixed case, but it was just lowercase tasks).
        // So 'tasks' is safe for table name pattern matching if we assume standard postgres usage.

        // However, correct params for information_schema should be exact string match.
        // In my previous `postgres.ts`, tables were created as `CREATE TABLE IF NOT EXISTS tasks` (unquoted).
        // So they are 'tasks' in DB.
        // NEW tables are `CREATE TABLE IF NOT EXISTS "tasks"` (quoted). This is also 'tasks' effectively.
        // So checking for 'tasks' is fine.

        const colCheck = await this.pool.query(
          `SELECT 1 FROM information_schema.columns WHERE table_name=$1 AND column_name=$2`,
          [table.replace(/"/g, ''), oldCol]
        );

        const newColCheck = await this.pool.query(
          `SELECT 1 FROM information_schema.columns WHERE table_name=$1 AND column_name=$2`,
          [table.replace(/"/g, ''), newCol.replace(/"/g, '')] // Remove quotes for check
        );

        if (colCheck.rows.length > 0 && newColCheck.rows.length === 0) {
          console.log(`Migrating ${table}.${oldCol} to ${newCol}...`);
          await this.pool.query(`ALTER TABLE "${table.replace(/"/g, '')}" RENAME COLUMN "${oldCol}" TO "${newCol}"`);
        }
      } catch (e) {
        console.error(`Error migrating ${table}.${oldCol}:`, e);
      }
    };

    const addColumn = async (table: string, colName: string, colType: string) => {
      try {
        const colCheck = await this.pool.query(
          `SELECT 1 FROM information_schema.columns WHERE table_name=$1 AND column_name=$2`,
          [table.replace(/"/g, ''), colName.replace(/"/g, '')]
        );

        if (colCheck.rows.length === 0) {
          console.log(`Adding column ${table}.${colName}...`);
          await this.pool.query(`ALTER TABLE "${table.replace(/"/g, '')}" ADD COLUMN "${colName}" ${colType}`);
        }
      } catch (e) {
        console.error(`Error adding column ${table}.${colName}:`, e);
      }
    };

    // Drop a column an earlier schema revision left behind. A populated column
    // is kept instead of destroyed; readers ignore it.
    const dropObsoleteColumn = async (table: string, colName: string) => {
      try {
        const cleanTable = table.replace(/"/g, '');
        const cleanCol = colName.replace(/"/g, '');
        const colCheck = await this.pool.query(
          `SELECT 1 FROM information_schema.columns WHERE table_name=$1 AND column_name=$2`,
          [cleanTable, cleanCol]
        );
        if (colCheck.rows.length === 0) return;
        const hasData = await this.pool.query(
          `SELECT 1 FROM "${cleanTable}" WHERE "${cleanCol}" IS NOT NULL AND "${cleanCol}"::text NOT IN ('', '[]') LIMIT 1`
        );
        if (hasData.rows.length > 0) {
          console.warn(`Keeping obsolete column ${table}.${colName}: it still contains data.`);
          return;
        }
        console.log(`Dropping obsolete column ${table}.${colName}...`);
        await this.pool.query(`ALTER TABLE "${cleanTable}" DROP COLUMN "${cleanCol}"`);
      } catch (e) {
        console.error(`Error dropping column ${table}.${colName}:`, e);
      }
    };

    // Rename legacy tables to camelCase if needed
    const renameTable = async (oldName: string, newName: string) => {
      try {
        const exists = await this.pool.query(`SELECT 1 FROM information_schema.tables WHERE table_name=$1`, [oldName]);
        if (exists.rows.length > 0) {
          // Check if new table already exists (if so, we might have a conflict or need to merge? For now assume rename is what we want if new doesn't exist)
          const newExists = await this.pool.query(`SELECT 1 FROM information_schema.tables WHERE table_name=$1`, [newName]);
          if (newExists.rows.length === 0) {
            console.log(`Renaming table ${oldName} to ${newName}...`);
            await this.pool.query(`ALTER TABLE "${oldName}" RENAME TO "${newName}"`);
          }
        }
      } catch (e) {
        console.error(`Error renaming table ${oldName}:`, e);
      }
    };

    // Note: old tables were snake_case e.g. user_settings. New are userSettings.
    // However, if I used quotes for new tables, they are case sensitive "userSettings". 
    // "user_settings" vs "userSettings".

    await renameTable('user_settings', 'userSettings');
    await renameTable('app_settings', 'appSettings');
    await renameTable('qol_survey', 'qolSurvey');
    await renameTable('fertilization_board', 'fertilizationBoard');
    await renameTable('dream_board', 'dreamBoard');
    await renameTable('celebration_board', 'fertilizationBoard');

    // Tasks columns
    await runMigration('tasks', 'parent_id', 'parentId');
    await runMigration('tasks', 'created_at', 'createdAt');
    await runMigration('tasks', 'triage_status', 'triageStatus');
    await runMigration('tasks', 'major_incident', 'majorIncident');
    await runMigration('tasks', 'termination_date', 'terminationDate');
    await runMigration('tasks', 'duration_in_minutes', 'durationInMinutes');
    await runMigration('tasks', 'user_id', 'userId');

    // UserSettings columns
    await runMigration('userSettings', 'user_id', 'userId');
    await runMigration('userSettings', 'has_completed_onboarding', 'hasCompletedOnboarding');
    await runMigration('userSettings', 'workload_percentage', 'workload');
    await runMigration('userSettings', 'split_time', 'splitTime');
    await runMigration('userSettings', 'monthly_balances', 'monthlyBalances');
    await runMigration('userSettings', 'card_compactness', 'cardCompactness');

    // Add sprintTarget column to tasks
    await addColumn('tasks', 'sprintTarget', 'BOOLEAN DEFAULT false');

    // Add updatedAt column to tasks
    await addColumn('tasks', 'updatedAt', 'TIMESTAMP WITH TIME ZONE');

    // Circle columns (fields added after initial table creation)
    await addColumn('circles', 'purpose', 'TEXT');
    await addColumn('circles', 'authorityScope', 'TEXT');
    await addColumn('circles', 'missions', 'TEXT');
    await addColumn('circles', 'assignments', 'JSONB');

    // Migrate legacy circle columns: rename description→purpose, domains→missions, accountabilities→authorityScope
    await runMigration('circles', 'description', 'purpose');
    await runMigration('circles', 'domains', 'missions');
    await runMigration('circles', 'accountabilities', 'authorityScope');

    // Add new columns for UserSettings
    await addColumn('userSettings', 'weekStartDay', 'INTEGER');
    await addColumn('userSettings', 'defaultPlanView', 'TEXT');
    await addColumn('userSettings', 'plannerDefault', 'BOOLEAN');
    await addColumn('userSettings', 'preferredWorkingDays', 'JSONB');
    await addColumn('userSettings', 'trigram', 'TEXT');
    await addColumn('userSettings', 'pomodoroConfig', 'JSONB');
    await addColumn('userSettings', 'focusModeConfig', 'JSONB');
    await addColumn('userSettings', 'travelerConfig', 'JSONB');
    await addColumn('userSettings', 'nonActionPeriodHours', 'REAL DEFAULT 3');
    await addColumn('userSettings', 'archived', 'BOOLEAN DEFAULT false');
    await addColumn('userSettings', 'hasSeenProductTour', 'BOOLEAN DEFAULT false');
    await addColumn('userSettings', 'productTourVersion', 'INTEGER DEFAULT 0');
    await addColumn('userSettings', 'drivingMetricsReports', 'JSONB');
    // Server-owned sprint artifacts mirrored outside the client-writable
    // document so a pre-fix replica cannot erase them during a rolling deploy.
    await addColumn('sprintStateScoped', 'serverArtifacts', 'JSONB');

    // AppSettings columns
    await runMigration('appSettings', 'split_time', 'splitTime');
    await runMigration('appSettings', 'user_workload_percentage', 'userWorkloadPercentage');
    await runMigration('appSettings', 'weeks_computation', 'weeksComputation');
    await runMigration('appSettings', 'high_impact_task_goal', 'highImpactTaskGoal');
    await runMigration('appSettings', 'failure_rate_goal', 'failureRateGoal');
    await runMigration('appSettings', 'qli_goal', 'qliGoal');
    await runMigration('appSettings', 'new_capabilities_goal', 'newCapabilitiesGoal');
    await runMigration('appSettings', 'hours_to_be_done_by_day', 'hoursToBeDoneByDay');
    await runMigration('appSettings', 'vacation_limit_multiplier', 'vacationLimitMultiplier');
    await runMigration('appSettings', 'hourly_balance_limit_upper', 'hourlyBalanceLimitUpper');
    await runMigration('appSettings', 'hourly_balance_limit_lower', 'hourlyBalanceLimitLower');

    await addColumn('appSettings', 'cardAgingBaseDays', 'REAL DEFAULT 30');
    await addColumn('appSettings', 'disabledModules', 'JSONB');
await addColumn('appSettings', 'pomodoroConfig', 'JSONB');
await addColumn('appSettings', 'focusModeConfig', 'JSONB');
await addColumn('appSettings', 'travelerConfig', 'JSONB');
    await addColumn('appSettings', 'wipLimitPerUser', 'INTEGER DEFAULT 5');
    await addColumn('appSettings', 'categories', 'JSONB');
    await addColumn('appSettings', 'colorLabels', 'JSONB');
    // Older builds stored driving-metrics reports on appSettings. That column
    // is obsolete now that the value lives on userSettings.
    await dropObsoleteColumn('appSettings', 'drivingMetricsReports');

    // QolSurvey columns
    await runMigration('qolSurvey', 'user_id', 'userId');

    // Tasks linkedVoteIds column
    await addColumn('tasks', 'roleId', 'TEXT');

    await addColumn('tasks', 'linkedVoteIds', 'JSONB');

    // Tasks blockedSince column (EF prosthetic: tracks when task entered Blocked status)
    await addColumn('tasks', 'blockedSince', 'TIMESTAMP WITH TIME ZONE');

    // Temporal split columns + one-time backfill. A migration marker (rather
    // than a pre-DDL column probe) keeps the backfill retryable: if the process
    // dies after the columns are added but before the backfill commits, the
    // next boot runs it again instead of skipping it forever.
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS "_migrations" (
        "id" TEXT PRIMARY KEY,
        "appliedAt" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )
    `);

    await addColumn('tasks', 'dueDate', 'TIMESTAMP WITH TIME ZONE');
    await addColumn('tasks', 'dueTime', 'TEXT');
    await addColumn('tasks', 'completedAt', 'TIMESTAMP WITH TIME ZONE');

    // Planner columns
    await addColumn('tasks', 'plannedDate', 'TEXT');
    await addColumn('tasks', 'plannedTime', 'TEXT');
    await addColumn('tasks', 'plannedPosition', 'TEXT');
    await addColumn('tasks', 'color', "TEXT DEFAULT 'none'");
    await addColumn('tasks', 'recurrence', 'TEXT');
    await addColumn('tasks', 'seriesId', 'TEXT');
    await addColumn('tasks', 'occurrenceDate', 'TEXT');
    await addColumn('tasks', 'deletedAt', 'TIMESTAMP WITH TIME ZONE');
    await addColumn('tasks', 'doneRecurrenceReconciledAt', 'TIMESTAMP WITH TIME ZONE');

    // Lazy backfill: before the temporal split, terminationDate was both the
    // deadline and the completion timestamp. Preserve both meanings for rows
    // touched since the deploy window. The marker is written in the same
    // transaction as the updates, so a crash or failed migration retries on
    // the next start. Older rows are not rewritten: readers fall back to
    // terminationDate for historical data, and touching the full history at
    // boot would lock a large part of the table.
    const TEMPORAL_BACKFILL_WINDOW_DAYS = 2;
    const temporalBackfillCutoff = new Date(
      Date.now() - TEMPORAL_BACKFILL_WINDOW_DAYS * 86_400_000,
    ).toISOString();
    const temporalSplitMigrationId = 'tasks.temporal-split-backfill';
    const migrationClient = await this.pool.connect();
    try {
      await migrationClient.query('BEGIN');
      const marker = await migrationClient.query(
        `SELECT 1 FROM "_migrations" WHERE "id" = $1`,
        [temporalSplitMigrationId],
      );
      if (marker.rows.length === 0) {
        await migrationClient.query(`
          UPDATE "tasks"
          SET "dueDate" = "terminationDate"
          WHERE "dueDate" IS NULL
            AND "completedAt" IS NULL
            AND "terminationDate" IS NOT NULL
            AND "triageStatus" <> 'Done'
            AND "updatedAt" >= $1::timestamptz
        `, [temporalBackfillCutoff]);
        await migrationClient.query(`
          UPDATE "tasks"
          SET "completedAt" = "terminationDate"
          WHERE "completedAt" IS NULL
            AND "terminationDate" IS NOT NULL
            AND "triageStatus" = 'Done'
            AND "updatedAt" >= $1::timestamptz
        `, [temporalBackfillCutoff]);
        await migrationClient.query(
          `INSERT INTO "_migrations" ("id") VALUES ($1) ON CONFLICT ("id") DO NOTHING`,
          [temporalSplitMigrationId],
        );
      }
      await migrationClient.query('COMMIT');
    } catch (error) {
      await migrationClient.query('ROLLBACK').catch(() => undefined);
      console.error('Task temporal split backfill failed; it will retry on next start:', error);
    } finally {
      migrationClient.release();
    }

    // Historical timed deadlines are derived on read (see normalizeDueTime).
    // Do not backfill the new dueTime column here: dueDate stores an instant in
    // the device-local date domain, so any single app/session timezone (e.g.
    // appSettings.timezone, usually UTC on the server) would bake a shifted
    // wall clock into every historical row, and an explicit dueTime wins on
    // read, making that shift permanent. A full-history rewrite at boot would
    // also contradict the bounded temporal-split backfill above.

    // VoteLoops proposalId column (per-proposal loops)
    await addColumn('voteLoops', 'proposalId', 'TEXT NOT NULL DEFAULT \'\'');
    await addColumn('voteLoops', 'gatingValue', 'INTEGER');
    await addColumn('voteLoops', 'gatingComment', 'TEXT');

    // Reminders i18n columns (system-generated reminders store a translation
    // key + params instead of baked-in text, so they re-localize on language
    // change). Params stored as JSONB for native parsing.
    await addColumn('reminders', 'titleKey', 'TEXT');
    await addColumn('reminders', 'titleParams', 'JSONB');
    await addColumn('reminders', 'descriptionKey', 'TEXT');
    await addColumn('reminders', 'descriptionParams', 'JSONB');

     await this.tryAddVoteLoopsUniqueConstraint();

    // Migrate tasks.priority from INTEGER to REAL so dot-notation float
    // priorities (e.g. 1.01, 1.0102) can be stored and ordered correctly.
    await this.tryMigrateTasksPriorityToReal();
  }

  /**
   * Alter tasks.priority column type from INTEGER to REAL if needed.
   * Postgres supports ALTER COLUMN TYPE in place — no table rebuild required.
   */
  private async tryMigrateTasksPriorityToReal(): Promise<void> {
    try {
      const res = await this.pool.query(
        `SELECT data_type FROM information_schema.columns
         WHERE table_name = 'tasks' AND column_name = 'priority'`,
      );
      if (res.rows.length === 0) return;
      const dataType = (res.rows[0] as { data_type: string }).data_type;
      // integer → needs migration. real/double precision/numeric are already float-compatible.
      if (dataType === 'integer') {
        console.log('Migrating tasks.priority INTEGER -> REAL...');
        await this.pool.query(`ALTER TABLE "tasks" ALTER COLUMN "priority" TYPE REAL`);
        console.log('tasks.priority migrated to REAL.');
      }
    } catch (e) {
      console.error('Error migrating tasks.priority to REAL:', e);
    }
  }

  private async tryAddVoteLoopsUniqueConstraint(): Promise<void> {
    try {
      const constraintCheck = await this.pool.query(
        `SELECT 1 FROM information_schema.table_constraints
         WHERE table_name = 'voteLoops' AND constraint_type = 'UNIQUE'`
      );
      if (constraintCheck.rows.length > 0) return;

      await this.pool.query(
        `ALTER TABLE "voteLoops" ADD CONSTRAINT "voteLoops_voteId_proposalId_roundNumber_key" UNIQUE ("voteId", "proposalId", "roundNumber")`
      );
    } catch (e) {
      console.error('Error adding voteLoops unique constraint:', e);
    }
  }

  /**
   * Build a set of indexes CONCURRENTLY, serialized across replicas and rebuilding
   * any INVALID index left by a previously interrupted build.
   *
   * A plain CREATE INDEX holds a SHARE lock for the whole build; two replicas also
   * race on the same index name, and a pod killed mid-build leaves an INVALID
   * index that `IF NOT EXISTS` then skips forever. The advisory lock and the
   * invalid-index drop make the build safe to retry.
   */
  private async buildConcurrentIndexes(
    indexes: ConcurrentIndexDefinition[],
    advisoryLock: number = SCOPE_INDEX_ADVISORY_LOCK,
  ): Promise<void> {
    if (indexes.length === 0) return;
    const indexClient = await this.pool.connect();
    try {
      await indexClient.query('SELECT pg_advisory_lock($1)', [advisoryLock]);
      const invalid = await indexClient.query<{ relname: string }>(
        `SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
         WHERE NOT i.indisvalid AND c.relname = ANY($1)`,
        [indexes.map((index) => index.name)],
      );
      for (const row of invalid.rows) {
        await indexClient.query(`DROP INDEX CONCURRENTLY IF EXISTS "${row.relname}"`);
      }
      for (const index of indexes) {
        await indexClient.query(
          `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX CONCURRENTLY IF NOT EXISTS "${index.name}" ON ${index.definition}`,
        );
      }
    } finally {
      await indexClient
        .query('SELECT pg_advisory_unlock($1)', [advisoryLock])
        .catch(() => undefined);
      indexClient.release();
    }
  }

  /**
   * Build the large-table scope indexes after the server is listening. They are
   * non-blocking (CONCURRENTLY) but can take minutes on a large historical table;
   * running them before `listen` gated readiness and let an orchestrator kill the
   * pod mid-build. The unique board indexes stay in initialize() because
   * ON CONFLICT depends on them.
   */
  async ensureScopeIndexes(): Promise<void> {
    await this.buildConcurrentIndexes(
      [
        ...LARGE_TABLE_SCOPE_INDEXES,
        // The legacy-scope migration places role-linked tasks with an UPDATE
        // filtered on `roleId`; without this index each role iteration is a
        // full sequential scan of `tasks`.
        { name: 'idx_tasks_roleId', definition: '"tasks"("roleId")' },
        // Occurrence lookups (import/backfill) filter tasks by `seriesId`.
        { name: 'idx_tasks_seriesId', definition: '"tasks"("seriesId")' },
        // Partial index matching the periodic legacy Done-recurrence probe.
        // The predicate includes `triageStatus = 'Done'` so active recurring
        // templates (also `seriesId IS NULL` + `recurrence`) are not indexed;
        // normally empty once reconciled, so the sweep is a cheap index lookup.
        {
          name: 'idx_tasks_done_recurrence_legacy',
          definition: `"tasks"("id") WHERE ${LEGACY_DONE_RECURRENCE_INDEX_PREDICATE}`,
        },
      ],
      LARGE_TABLE_INDEX_ADVISORY_LOCK,
    );
  }

  async testConnection(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('SELECT 1');
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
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
    const params: (string | number | boolean | null | string[])[] = [];
    let paramIndex = 1;

    if (userId) {
      conditions.push(`"userId" = $${paramIndex++}`);
      params.push(userId);
    }

    if (options?.unassigned) {
      conditions.push('"userId" IS NULL');
    }

    if (options?.userIds && options.userIds.length > 0) {
      // Match any of the id/username spellings a task may be stored under, in a
      // single query. One `= ANY` parameter keeps the statement size flat.
      conditions.push(`"userId" = ANY($${paramIndex++}::text[])`);
      params.push(Array.from(new Set(options.userIds)));
    }

    if (options?.parentId) {
      conditions.push(`"parentId" = $${paramIndex++}`);
      params.push(options.parentId);
    }

    if (options?.legacyDoneRecurrence) {
      // Literal predicate matching `idx_tasks_done_recurrence_legacy` (a bound
      // parameter would not let the planner prove the partial-index predicate)
      // so the periodic legacy-row probe is an index scan, not a table scan.
      conditions.push(LEGACY_DONE_RECURRENCE_PREDICATE);
    }

    if (options?.afterId !== undefined) {
      // Keyset cursor for batch loops that mutate the filtered rows.
      conditions.push(`"id" > $${paramIndex++}`);
      params.push(options.afterId);
    }

    if (excludeStatuses && excludeStatuses.length > 0) {
      const placeholders = excludeStatuses.map(() => `$${paramIndex++}`).join(', ');
      conditions.push(`"triageStatus" NOT IN (${placeholders})`);
      params.push(...excludeStatuses);
    }

    if (triageStatuses && triageStatuses.length > 0) {
      const placeholders = triageStatuses.map(() => `$${paramIndex++}`).join(', ');
      conditions.push(`"triageStatus" IN (${placeholders})`);
      params.push(...triageStatuses);
    }

    if (options?.active) {
      conditions.push(`"triageStatus" IN ('WIP', 'Ready', 'Blocked')`);
    }

    if (options?.search) {
      conditions.push(`"title" ILIKE $${paramIndex++}`);
      params.push(`%${options.search}%`);
    }

    if (includeSubtasks === false) {
      conditions.push(`"parentId" IS NULL`);
    }

    if (options?.scopeIds && options.scopeIds.length > 0) {
      // Bind the whole scope set as one array parameter: an IN-list with one
      // `$n` per readable circle made the statement grow with circle count for
      // an un-scoped list request. `= ANY` still uses the COALESCE expression
      // index, unlike a rewrite that scans.
      conditions.push(`COALESCE("scopeCircleId", 'root') = ANY($${paramIndex++}::text[])`);
      params.push(Array.from(new Set(options.scopeIds)));
    }

    // Soft-deleted tombstone rows stay in the table so recurrence expansion can
    // suppress deleted occurrences. Callers that render tasks must opt in to
    // receive them; MCP listings and audits use the default and exclude them.
    if (!options?.includeDeleted) {
      conditions.push(`"deletedAt" IS NULL`);
    }

    const whereClause = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';

    // Skipping the count avoids a second full scan for callers that only read the
    // rows (e.g. the person-metrics projection). Without pagination the total is
    // just the returned row count, so it is filled after the data query.
    let total = 0;
    if (!options?.skipCount) {
      const countSql = `SELECT COUNT(*) as count FROM "tasks"${whereClause}`;
      const countResult = await this.pool.query(countSql, params);
      total = parseInt(countResult.rows[0].count);
    }

    let sql = `SELECT * FROM "tasks"${whereClause}`;
    // Priority is ascending (1 = highest). Unprioritized tasks sort last so a
    // default listing starts with actionable work instead of archived/legacy
    // low-value rows. A keyset cursor needs a stable id order instead.
    sql += options?.afterId !== undefined
      ? ' ORDER BY "id" ASC'
      : ' ORDER BY "priority" ASC NULLS LAST, "createdAt" ASC';

    if (pagination?.limit !== undefined) {
      sql += ` LIMIT $${paramIndex++}`;
      params.push(pagination.limit);
    }
    if (pagination?.offset !== undefined) {
      sql += ` OFFSET $${paramIndex++}`;
      params.push(pagination.offset);
    }

    const result = await this.pool.query(sql, params);
    const data = result.rows.map(row => this.mapTaskDbRowToEntity(row));
    if (options?.skipCount) total = data.length;

    return { data, total };
  }

  async getTaskById(id: string): Promise<TaskEntity | null> {
    const result = await this.pool.query('SELECT * FROM "tasks" WHERE "id" = $1', [id]);
    if (result.rows.length === 0) return null;

    return this.mapTaskDbRowToEntity(result.rows[0]);
  }

  async getTasksByIds(ids: string[]): Promise<TaskEntity[]> {
    if (ids.length === 0) return [];
    // `= ANY` loads a bulk-authorization batch in one round-trip instead of one
    // SELECT per requested id. Soft-deleted tombstones are included so a bulk
    // delete/reorder still authorizes against the row it will act on.
    const result = await this.pool.query(
      'SELECT * FROM "tasks" WHERE "id" = ANY($1::text[])',
      [Array.from(new Set(ids))],
    );
    return result.rows.map(row => this.mapTaskDbRowToEntity(row));
  }

  async getSeriesOccurrences(seriesIds: string[]): Promise<SeriesOccurrenceRow[]> {
    if (seriesIds.length === 0) return [];
    const result = await this.pool.query(
      `SELECT "id", "seriesId", "occurrenceDate", "triageStatus", "recurrence", "createdAt"
       FROM (
         SELECT "id", "seriesId", "occurrenceDate", "triageStatus", "recurrence", "createdAt",
                ROW_NUMBER() OVER (PARTITION BY "seriesId" ORDER BY "id") AS rn
         FROM "tasks"
         WHERE "seriesId" = ANY($1::text[])
       ) ranked
       WHERE rn <= 2`,
      [Array.from(new Set(seriesIds))],
    );
    return result.rows
      .filter((row) => typeof row.seriesId === 'string' && row.seriesId.length > 0)
      .map((row) => ({
        id: row.id as string,
        seriesId: row.seriesId as string,
        occurrenceDate: (row.occurrenceDate as string | null) ?? null,
        triageStatus: row.triageStatus as string,
        recurrence: (row.recurrence as string | null) ?? null,
        createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
      }));
  }

  async markDoneRecurrenceReconciled(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.pool.query(
      'UPDATE "tasks" SET "doneRecurrenceReconciledAt" = NOW() WHERE "id" = ANY($1::text[])',
      [Array.from(new Set(ids))],
    );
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

    await this.pool.query(`
      INSERT INTO "tasks" ("id", "parentId", "title", "createdAt", "updatedAt", "triageStatus", "urgent", "impact", "majorIncident", "sprintTarget",
                         "difficulty", "timer", "category", "terminationDate", "dueDate", "dueTime", "completedAt", "comment", "durationInMinutes", "priority", "userId", "linkedVoteIds", "blockedSince",
                         "plannedDate", "plannedTime", "plannedPosition", "color", "recurrence", "seriesId", "occurrenceDate", "deletedAt", "roleId", "scopeCircleId")
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33)
    `, [
      newTask.id,
      newTask.parentId,
      newTask.title,
      newTask.createdAt,
      newTask.updatedAt ?? null,
      newTask.triageStatus,
      newTask.urgent,
      newTask.impact,
      newTask.majorIncident,
      newTask.sprintTarget,
      newTask.difficulty,
      JSON.stringify(newTask.timer),
      newTask.category,
      newTask.terminationDate,
      newTask.dueDate ?? null,
      newTask.dueTime ?? null,
      newTask.completedAt ?? null,
      newTask.comment,
      newTask.durationInMinutes,
      newTask.priority,
      newTask.userId,
      newTask.linkedVoteIds || null,
      newTask.blockedSince,
      newTask.plannedDate ?? null,
      newTask.plannedTime ?? null,
      newTask.plannedPosition ?? null,
      newTask.color ?? 'none',
      newTask.recurrence ?? null,
      newTask.seriesId ?? null,
      newTask.occurrenceDate ?? null,
      newTask.deletedAt ?? null,
      newTask.roleId ?? null,
      newTask.scopeCircleId ?? 'root',
    ]);

    return newTask;
  }

  async updateTask(id: string, patch: Partial<TaskEntity>): Promise<TaskEntity | null> {
    const currentTask = await this.getTaskById(id);
    if (!currentTask) {
      return null;
    }

    const updatedTask = applyTaskTemporalMirror({ ...currentTask, ...patch }, patch, currentTask.triageStatus) as TaskEntity;

    const params = [
      updatedTask.parentId,
      updatedTask.title,
      updatedTask.updatedAt ?? null,
      updatedTask.triageStatus,
      updatedTask.urgent,
      updatedTask.impact,
      updatedTask.majorIncident,
      updatedTask.sprintTarget,
      updatedTask.difficulty,
      JSON.stringify(updatedTask.timer),
      updatedTask.category,
      updatedTask.terminationDate,
      updatedTask.dueDate ?? null,
      updatedTask.dueTime ?? null,
      updatedTask.completedAt ?? null,
      updatedTask.comment,
      updatedTask.durationInMinutes,
      updatedTask.priority,
      updatedTask.userId,
      updatedTask.linkedVoteIds ? JSON.stringify(updatedTask.linkedVoteIds) : null,
      updatedTask.blockedSince ?? null,
      updatedTask.plannedDate ?? null,
      updatedTask.plannedTime ?? null,
      updatedTask.plannedPosition ?? null,
      updatedTask.color ?? 'none',
      updatedTask.recurrence ?? null,
      updatedTask.seriesId ?? null,
      updatedTask.occurrenceDate ?? null,
      updatedTask.deletedAt ?? null,
      updatedTask.roleId ?? null,
      updatedTask.scopeCircleId ?? 'root',
      id
    ];

    await this.pool.query(`
      UPDATE "tasks"
      SET "parentId" = $1, "title" = $2, "updatedAt" = $3, "triageStatus" = $4, "urgent" = $5,
          "impact" = $6, "majorIncident" = $7, "sprintTarget" = $8, "difficulty" = $9, "timer" = $10,
          "category" = $11, "terminationDate" = $12, "dueDate" = $13, "dueTime" = $14, "completedAt" = $15, "comment" = $16,
          "durationInMinutes" = $17, "priority" = $18, "userId" = $19, "linkedVoteIds" = $20, "blockedSince" = $21,
          "plannedDate" = $22, "plannedTime" = $23, "plannedPosition" = $24, "color" = $25,
          "recurrence" = $26, "seriesId" = $27, "occurrenceDate" = $28, "deletedAt" = $29,
          "roleId" = $30, "scopeCircleId" = $31
      WHERE "id" = $32
    `, params);

    return updatedTask;
  }

  async deleteTask(id: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Delete recursive tasks (Cascade)
      await client.query(`
        WITH RECURSIVE descendants AS (
            SELECT id FROM "tasks" WHERE "id" = $1
            UNION
            SELECT t.id FROM "tasks" t
            INNER JOIN descendants d ON t."parentId" = d.id
        )
        DELETE FROM "tasks"
        WHERE "id" IN (SELECT id FROM descendants)
      `, [id]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async bulkUpdateTaskPriorities(items: { id: string; priority: number | undefined }[]): Promise<void> {
    // Use a transaction to update all priorities at once
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');

      for (const { id, priority } of items) {
        await client.query(
          'UPDATE "tasks" SET "priority" = $1 WHERE "id" = $2',
          [priority, id]
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async bulkUpdateSprintTargets(items: { id: string; sprintTarget: boolean }[]): Promise<void> {
    if (items.length === 0) return;
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');

      await client.query(
        `UPDATE "tasks" AS t
         SET "sprintTarget" = v."sprintTarget"
         FROM unnest($1::text[], $2::boolean[]) AS v("id", "sprintTarget")
         WHERE t."id" = v."id"`,
        [items.map((item) => item.id), items.map((item) => item.sprintTarget)],
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async clearAllTasks(): Promise<void> {
    await this.pool.query('DELETE FROM "tasks"');
  }

  async importTasks(tasks: TaskEntity[]): Promise<void> {
    // Use a transaction to import all tasks at once
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET CONSTRAINTS ALL DEFERRED');

      for (const task of tasks) {
        applyTaskTemporalMirror(task, task, task.triageStatus);
        await client.query(`
          INSERT INTO "tasks" ("id", "parentId", "title", "createdAt", "updatedAt", "triageStatus", "urgent", "impact", "majorIncident", "sprintTarget",
                             "difficulty", "timer", "category", "terminationDate", "dueDate", "dueTime", "completedAt", "comment", "durationInMinutes", "priority", "userId", "linkedVoteIds", "blockedSince",
                             "plannedDate", "plannedTime", "plannedPosition", "color", "recurrence", "seriesId", "occurrenceDate", "deletedAt", "roleId", "scopeCircleId")
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33)
          ON CONFLICT ("id") DO UPDATE SET
            "parentId" = EXCLUDED."parentId",
            "title" = EXCLUDED."title",
            "updatedAt" = EXCLUDED."updatedAt",
            "triageStatus" = EXCLUDED."triageStatus",
            "urgent" = EXCLUDED."urgent",
            "impact" = EXCLUDED."impact",
            "majorIncident" = EXCLUDED."majorIncident",
            "sprintTarget" = EXCLUDED."sprintTarget",
            "difficulty" = EXCLUDED."difficulty",
            "timer" = EXCLUDED."timer",
            "category" = EXCLUDED."category",
            "terminationDate" = EXCLUDED."terminationDate",
            "dueDate" = EXCLUDED."dueDate",
            "dueTime" = EXCLUDED."dueTime",
            "completedAt" = EXCLUDED."completedAt",
            "comment" = EXCLUDED."comment",
            "durationInMinutes" = EXCLUDED."durationInMinutes",
            "priority" = EXCLUDED."priority",
            "userId" = EXCLUDED."userId",
            "linkedVoteIds" = EXCLUDED."linkedVoteIds",
            "blockedSince" = EXCLUDED."blockedSince",
            "plannedDate" = EXCLUDED."plannedDate",
            "plannedTime" = EXCLUDED."plannedTime",
            "plannedPosition" = EXCLUDED."plannedPosition",
            "color" = EXCLUDED."color",
            "recurrence" = EXCLUDED."recurrence",
            "seriesId" = EXCLUDED."seriesId",
            "occurrenceDate" = EXCLUDED."occurrenceDate",
            "deletedAt" = EXCLUDED."deletedAt",
            "roleId" = EXCLUDED."roleId",
            "scopeCircleId" = EXCLUDED."scopeCircleId"
        `, [
          task.id,
          task.parentId,
          task.title,
          task.createdAt,
          task.updatedAt ?? null,
          task.triageStatus,
          task.urgent,
          task.impact,
          task.majorIncident,
          task.sprintTarget,
          task.difficulty,
          JSON.stringify(task.timer),
          task.category,
          task.terminationDate,
          task.dueDate ?? null,
          task.dueTime ?? null,
          task.completedAt ?? null,
          task.comment,
          task.durationInMinutes,
          task.priority,
          task.userId,
          task.linkedVoteIds ? JSON.stringify(task.linkedVoteIds) : null,
          task.blockedSince ?? null,
          task.plannedDate ?? null,
          task.plannedTime ?? null,
          task.plannedPosition ?? null,
          task.color ?? 'none',
          task.recurrence ?? null,
          task.seriesId ?? null,
          task.occurrenceDate ?? null,
          task.deletedAt ?? null,
          task.roleId ?? null,
          task.scopeCircleId ?? 'root',
        ]);
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  // User settings
  async getUserSettings(userId: string): Promise<UserSettingsEntity | null> {
    const result = await this.pool.query('SELECT * FROM "userSettings" WHERE "userId" = $1', [userId]);
    if (result.rows.length > 0) {
      return this.mapUserSettingsDbRowToEntity(result.rows[0]);
    }
    return null;
  }

  async updateUserSettings(userId: string, data: Partial<UserSettingsEntity>): Promise<UserSettingsEntity> {
    const current = await this.getUserSettings(userId) || { ...DEFAULT_USER_SETTINGS, userId };
    const updated = { ...current, ...data, userId };

    await this.pool.query(`
      INSERT INTO "userSettings" ("userId", "username", "logo", "hasCompletedOnboarding", "workload", "splitTime", "monthlyBalances", "timezone", "cardCompactness", "weekStartDay", "defaultPlanView", "plannerDefault", "preferredWorkingDays", "trigram", "pomodoroConfig", "focusModeConfig", "travelerConfig", "nonActionPeriodHours", "drivingMetricsReports", "archived", "hasSeenProductTour", "productTourVersion", "oidcSub", "oidcIssuer", "email", "emailVerified")
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26)
      ON CONFLICT ("userId") DO UPDATE SET
        "username" = EXCLUDED."username",
        "logo" = EXCLUDED."logo",
        "hasCompletedOnboarding" = EXCLUDED."hasCompletedOnboarding",
        "workload" = EXCLUDED."workload",
        "splitTime" = EXCLUDED."splitTime",
        "monthlyBalances" = EXCLUDED."monthlyBalances",
        "timezone" = EXCLUDED."timezone",
        "cardCompactness" = EXCLUDED."cardCompactness",
        "weekStartDay" = EXCLUDED."weekStartDay",
        "defaultPlanView" = EXCLUDED."defaultPlanView",
        "plannerDefault" = EXCLUDED."plannerDefault",
        "preferredWorkingDays" = EXCLUDED."preferredWorkingDays",
        "trigram" = EXCLUDED."trigram",
        "pomodoroConfig" = EXCLUDED."pomodoroConfig",
        "focusModeConfig" = EXCLUDED."focusModeConfig",
        "travelerConfig" = EXCLUDED."travelerConfig",
        "nonActionPeriodHours" = EXCLUDED."nonActionPeriodHours",
        "drivingMetricsReports" = EXCLUDED."drivingMetricsReports",
        "archived" = EXCLUDED."archived",
        "hasSeenProductTour" = EXCLUDED."hasSeenProductTour",
        "productTourVersion" = EXCLUDED."productTourVersion",
        "oidcSub" = EXCLUDED."oidcSub",
        "oidcIssuer" = EXCLUDED."oidcIssuer",
        "email" = EXCLUDED."email",
        "emailVerified" = EXCLUDED."emailVerified"
    `, [
      updated.userId,
      updated.username,
      updated.logo,
      updated.hasCompletedOnboarding,
      updated.workload,
      updated.splitTime,
      JSON.stringify(updated.monthlyBalances),
      updated.timezone,
      updated.cardCompactness,
      updated.weekStartDay ?? null,
      updated.defaultPlanView ?? null,
      updated.plannerDefault ?? false,
      updated.preferredWorkingDays ? JSON.stringify(updated.preferredWorkingDays) : null,
      updated.trigram ?? null,
      updated.pomodoroConfig ? JSON.stringify(updated.pomodoroConfig) : null,
      updated.focusModeConfig ? JSON.stringify(updated.focusModeConfig) : null,
      updated.travelerConfig ? JSON.stringify(updated.travelerConfig) : null,
      updated.nonActionPeriodHours ?? null,
      updated.drivingMetricsReports ? JSON.stringify(updated.drivingMetricsReports) : null,
      updated.archived ?? false,
      updated.hasSeenProductTour ?? false,
      updated.productTourVersion ?? 0,
      updated.oidcSub ?? null,
      updated.oidcIssuer ?? null,
      updated.email ?? null,
      updated.emailVerified ?? false,
    ]);

    return updated;
  }

  async listUsers(): Promise<UserSettingsEntity[]> {
    const result = await this.pool.query('SELECT * FROM "userSettings"');
    return result.rows.map(row => this.mapUserSettingsDbRowToEntity(row));
  }

  async listUserWorkloads(): Promise<UserWorkloadRow[]> {
    const result = await this.pool.query('SELECT "userId", "workload", "archived" FROM "userSettings"');
    return result.rows.map(row => ({
      userId: row.userId as string,
      workload: (row.workload as number | null) ?? undefined,
      archived: Boolean(row.archived),
    }));
  }

  async getUserProfiles(userIds: string[]): Promise<UserProfileRow[]> {
    if (userIds.length === 0) return [];
    const result = await this.pool.query(
      'SELECT "userId", "trigram", "username" FROM "userSettings" WHERE "userId" = ANY($1)',
      [userIds],
    );
    return result.rows.map((row) => ({
      userId: row.userId as string,
      trigram: (row.trigram as string | null) ?? undefined,
      username: (row.username as string | null) ?? undefined,
    }));
  }

  async migrateUser(oldUserId: string, newUserId: string): Promise<void> {
    // 1. Delete old user's tasks (target UUID's tasks are the source of truth)
    await this.pool.query('DELETE FROM "tasks" WHERE "userId" = $1', [oldUserId]);

    // 2. Delete old user settings (target UUID's settings prevail)
    await this.pool.query('DELETE FROM "userSettings" WHERE "userId" = $1', [oldUserId]);

    // 3. Delete old user's attributed retro notes so they do not linger as
    // unknown-author entries after the id migration.
    await this.pool.query('DELETE FROM "sprintRetroContribution" WHERE "userId" = $1', [oldUserId]);

    console.log(`PostgreSQL: Switched from ${oldUserId} to ${newUserId} (old user data discarded)`);
  }

  async deleteUser(userId: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM "qolSurvey" WHERE "userId" = $1', [userId]);
      // Personal attributed retro notes are keyed by userId and would otherwise
      // survive account deletion, still shown in closed-sprint reports under an
      // unknown author; purge them alongside the rest of the user's data.
      await client.query('DELETE FROM "sprintRetroContribution" WHERE "userId" = $1', [userId]);
      await client.query('DELETE FROM "userSettings" WHERE "userId" = $1', [userId]);
      // A deleted account must not keep authenticating or authorizing: remove
      // its live sessions and access grants in the same transaction, otherwise
      // an existing cookie stays valid until the session TTL and the orphaned
      // grants keep granting access (and can leave a ghost owner grant).
      await client.query('DELETE FROM "sessions" WHERE "userId" = $1', [userId]);
      await client.query('DELETE FROM "accessGrants" WHERE "userId" = $1', [userId]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async clearAllUsers(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM "qolSurvey"');
      await client.query('DELETE FROM "sprintRetroContribution"');
      await client.query('DELETE FROM "userSettings"');
      // Clearing every user also invalidates every session and revokes the
      // now-orphaned grants; the next sign-in re-provisions ownership so a
      // wiped workspace is not left owned by a ghost grant.
      await client.query('DELETE FROM "sessions"');
      await client.query('DELETE FROM "accessGrants"');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // App settings
  async getAppSettings(): Promise<AppSettingsEntity> {
    const result = await this.pool.query('SELECT * FROM "appSettings" WHERE "id" = 1');
    if (result.rows.length > 0) {
      const row = result.rows[0];
      return {
        ...row,
        hoursToBeDoneByDay: row.hoursToBeDoneByDay ?? 8,
        vacationLimitMultiplier: row.vacationLimitMultiplier ?? 1.5,
        hourlyBalanceLimitUpper: row.hourlyBalanceLimitUpper ?? 0.5,
        hourlyBalanceLimitLower: row.hourlyBalanceLimitLower ?? -0.5,
        cardAgingBaseDays: row.cardAgingBaseDays ?? 30,
        timezone: row.timezone ?? 'Europe/Zurich',
        country: row.country ?? 'CH',
        region: row.region ?? 'BE',
        disabledModules: typeof row.disabledModules === 'string' ? JSON.parse(row.disabledModules) : (row.disabledModules ?? []),
        categories: row.categories == null
          ? [...DEFAULT_CATEGORIES]
          : sanitizeCategories(typeof row.categories === 'string' ? JSON.parse(row.categories) : row.categories),
        colorLabels: row.colorLabels == null
          ? {}
          : sanitizeColorLabels(typeof row.colorLabels === 'string' ? JSON.parse(row.colorLabels) : row.colorLabels),
        pomodoroConfig: typeof row.pomodoroConfig === 'string' ? JSON.parse(row.pomodoroConfig) : (row.pomodoroConfig ?? DEFAULT_APP_SETTINGS.pomodoroConfig),
        focusModeConfig: typeof row.focusModeConfig === 'string' ? JSON.parse(row.focusModeConfig) : (row.focusModeConfig ?? DEFAULT_APP_SETTINGS.focusModeConfig),
        travelerConfig: typeof row.travelerConfig === 'string' ? JSON.parse(row.travelerConfig) : (row.travelerConfig ?? DEFAULT_APP_SETTINGS.travelerConfig),
        wipLimitPerUser: row.wipLimitPerUser ?? DEFAULT_APP_SETTINGS.wipLimitPerUser,
      };
    }
    return DEFAULT_APP_SETTINGS;
  }

  async updateAppSettings(data: Partial<AppSettingsEntity>): Promise<AppSettingsEntity> {
    const current = await this.getAppSettings();
    const updated = { ...current, ...sanitizeAppSettingsTaxonomy(data) };

    await this.pool.query(`
      INSERT INTO "appSettings" ("id", "splitTime", "userWorkloadPercentage", "weeksComputation", 
                                "highImpactTaskGoal", "failureRateGoal", "qliGoal", "newCapabilitiesGoal",
                                "hoursToBeDoneByDay", "vacationLimitMultiplier", "hourlyBalanceLimitUpper",
                                "hourlyBalanceLimitLower", "cardAgingBaseDays", "timezone", "country", "region", "disabledModules", "pomodoroConfig", "focusModeConfig", "travelerConfig", "categories", "colorLabels", "wipLimitPerUser")
      VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
      ON CONFLICT ("id") DO UPDATE SET
        "splitTime" = EXCLUDED."splitTime",
        "userWorkloadPercentage" = EXCLUDED."userWorkloadPercentage",
        "weeksComputation" = EXCLUDED."weeksComputation",
        "highImpactTaskGoal" = EXCLUDED."highImpactTaskGoal",
        "failureRateGoal" = EXCLUDED."failureRateGoal",
        "qliGoal" = EXCLUDED."qliGoal",
        "newCapabilitiesGoal" = EXCLUDED."newCapabilitiesGoal",
        "hoursToBeDoneByDay" = EXCLUDED."hoursToBeDoneByDay",
        "vacationLimitMultiplier" = EXCLUDED."vacationLimitMultiplier",
        "hourlyBalanceLimitUpper" = EXCLUDED."hourlyBalanceLimitUpper",
        "hourlyBalanceLimitLower" = EXCLUDED."hourlyBalanceLimitLower",
        "cardAgingBaseDays" = EXCLUDED."cardAgingBaseDays",
        "timezone" = EXCLUDED."timezone",
        "country" = EXCLUDED."country",
        "region" = EXCLUDED."region",
        "disabledModules" = EXCLUDED."disabledModules",
        "pomodoroConfig" = EXCLUDED."pomodoroConfig",
        "focusModeConfig" = EXCLUDED."focusModeConfig",
        "travelerConfig" = EXCLUDED."travelerConfig",
        "categories" = EXCLUDED."categories",
        "colorLabels" = EXCLUDED."colorLabels",
        "wipLimitPerUser" = EXCLUDED."wipLimitPerUser"
    `, [
      updated.splitTime,
      updated.userWorkloadPercentage,
      updated.weeksComputation,
      updated.highImpactTaskGoal,
      updated.failureRateGoal,
      updated.qliGoal,
      updated.newCapabilitiesGoal,
      updated.hoursToBeDoneByDay,
      updated.vacationLimitMultiplier,
      updated.hourlyBalanceLimitUpper,
      updated.hourlyBalanceLimitLower,
      updated.cardAgingBaseDays,
      updated.timezone,
      updated.country,
      updated.region,
      JSON.stringify(updated.disabledModules ?? []),
      JSON.stringify(updated.pomodoroConfig ?? DEFAULT_APP_SETTINGS.pomodoroConfig),
      JSON.stringify(updated.focusModeConfig ?? DEFAULT_APP_SETTINGS.focusModeConfig),
      JSON.stringify(updated.travelerConfig ?? DEFAULT_APP_SETTINGS.travelerConfig),
      JSON.stringify(updated.categories ?? DEFAULT_APP_SETTINGS.categories ?? []),
      JSON.stringify(updated.colorLabels ?? {}),
      updated.wipLimitPerUser ?? DEFAULT_APP_SETTINGS.wipLimitPerUser,
    ]);

    return updated;
  }

  // QoL survey
  async getQolSurveyResponse(userId: string): Promise<QolSurveyResponseEntity | null> {
    const result = await this.pool.query('SELECT "responses" FROM "qolSurvey" WHERE "userId" = $1', [userId]);
    if (result.rows.length > 0 && result.rows[0].responses) {
      return result.rows[0].responses;
    }
    return null;
  }

  async saveQolSurveyResponse(userId: string, data: QolSurveyResponseEntity): Promise<void> {
    await this.pool.query(`
      INSERT INTO "qolSurvey" ("userId", "responses")
      VALUES ($1, $2)
      ON CONFLICT ("userId") DO UPDATE SET "responses" = EXCLUDED."responses"
    `, [userId, JSON.stringify(data)]);
  }

  async getAllQolSurveyResponses(): Promise<Record<string, QolSurveyResponseEntity>> {
    const result = await this.pool.query('SELECT "userId", "responses" FROM "qolSurvey"');
    const responses: Record<string, QolSurveyResponseEntity> = {};
    for (const row of result.rows) {
      if (row.responses) {
        responses[row.userId] = row.responses;
      }
    }
    return responses;
  }

  // Filters
  async getFilters(): Promise<FilterStateEntity | null> {
    const result = await this.pool.query('SELECT "data" FROM "filters" WHERE "id" = 1');
    if (result.rows.length > 0 && result.rows[0].data) {
      return result.rows[0].data;
    }
    return null;
  }

  async saveFilters(data: FilterStateEntity): Promise<void> {
    await this.pool.query(`
      INSERT INTO "filters" ("id", "data")
      VALUES (1, $1)
      ON CONFLICT ("id") DO UPDATE SET "data" = EXCLUDED."data"
    `, [JSON.stringify(data)]);
  }

  async clearFilters(): Promise<void> {
    await this.pool.query('DELETE FROM "filters" WHERE "id" = 1');
  }

  async hasPendingLegacyScopes(rootScopeId: string): Promise<boolean> {
    if (rootScopeId === 'root') return false;
    const pendingParams = [rootScopeId, rootScopeId, rootScopeId, rootScopeId, rootScopeId, rootScopeId];
    const pending = await this.pool.query(LEGACY_SCOPES_PENDING_SQL, pendingParams);
    return pending.rows.length > 0;
  }

  async findStrandedLegacyScopes(rootScopeId: string): Promise<string[]> {
    if (rootScopeId === 'root') return [];
    const stranded: string[] = [];
    // One-row-per-scope tables: the admin migration preserves a legacy 'root'
    // row when a real-root row already exists (rollback safety), so it can no
    // longer be renamed and must be reconciled by hand.
    for (const table of LEGACY_ONE_ROW_TABLES) {
      const row = await this.pool.query(
        `SELECT 1 FROM "${table}" WHERE "scopeCircleId" = 'root' AND EXISTS (SELECT 1 FROM "${table}" WHERE "scopeCircleId" = $1)`,
        [rootScopeId],
      );
      if (row.rows.length > 0) stranded.push(table);
    }
    // The legacy single-row `sprintState` is preserved after a successful copy
    // so a rolled-back pre-upgrade replica still reads sprint ceremony state.
    // The `legacyScopeMigrations` marker distinguishes that completed copy from a
    // skipped one (a scoped sprint write created a real-root row first, so the
    // historical state was shadowed and must be reconciled by hand).
    const legacySprint = await this.pool.query(
      `SELECT 1 FROM "sprintState"
         WHERE "id" = 1 AND "data" IS NOT NULL
           AND EXISTS (SELECT 1 FROM "sprintStateScoped" WHERE "scopeCircleId" = $1)
           AND NOT EXISTS (SELECT 1 FROM "legacyScopeMigrations" WHERE "name" = 'sprintState')`,
      [rootScopeId],
    );
    if (legacySprint.rows.length > 0) stranded.push('sprintState');
    // Pre-scope well-being rows keyed by (sprintId, userId) cannot move under a
    // real-root row for the same sprint and user without violating the key, so
    // those conflicts are preserved for manual reconciliation.
    const shadowedWellbeing = await this.pool.query(
      buildWellbeingStrandedSql((index) => `$${index}`),
      [rootScopeId],
    );
    if (shadowedWellbeing.rows.length > 0) stranded.push('sprintWellbeing');
    return stranded;
  }

  /**
   * Finalize the scoped `sprintWellbeing` primary key. Boot only adds the scope
   * column and the scoped unique index so a rolling deploy keeps pre-upgrade
   * replicas working; this operator-triggered step drops the legacy
   * (sprintId, userId) key and installs the scoped primary key once every
   * replica runs the new version.
   */
  private async finalizeSprintWellbeingKey(): Promise<void> {
    const columns = await this.pool.query(
      `SELECT "column_name" FROM "information_schema"."columns"
       WHERE "table_schema" = current_schema() AND "table_name" = 'sprintWellbeing'`,
    );
    if (columns.rowCount === 0) return;
    const pk = await this.pool.query(
      `SELECT a."attname" AS "column" FROM pg_constraint con
       JOIN pg_attribute a ON a."attrelid" = con."conrelid" AND a."attnum" = ANY(con."conkey")
       WHERE con."conrelid" = '"sprintWellbeing"'::regclass AND con."contype" = 'p'`,
    );
    if (isScopedWellbeingKey(pk.rows.map((row) => row.column as string))) return;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `ALTER TABLE "sprintWellbeing" ADD COLUMN IF NOT EXISTS "scopeCircleId" TEXT NOT NULL DEFAULT 'root'`,
      );
      // Existing legacy rows keep the backfilled 'root' value, but new rows
      // must supply the scope explicitly: fresh databases and SQLite define the
      // column without a default, so drop it to keep migrated schemas aligned.
      await client.query(
        `ALTER TABLE "sprintWellbeing" ALTER COLUMN "scopeCircleId" DROP DEFAULT`,
      );
      const currentPkResult = await client.query(
        `SELECT quote_ident(con."conname") AS "quoted_name",
                array_agg(a."attname" ORDER BY a."attnum") AS "columns"
         FROM pg_constraint con
         JOIN pg_attribute a ON a."attrelid" = con."conrelid" AND a."attnum" = ANY(con."conkey")
         WHERE con."conrelid" = '"sprintWellbeing"'::regclass AND con."contype" = 'p'
         GROUP BY con."conname"
         LIMIT 1`,
      );
      const currentPk = currentPkResult.rows[0] as
        | { quoted_name: string; columns: string[] }
        | undefined;
      if (!currentPk || !isScopedWellbeingKey(currentPk.columns)) {
        if (currentPk) {
          await client.query(
            `ALTER TABLE "sprintWellbeing" DROP CONSTRAINT ${currentPk.quoted_name}`,
          );
        }
        await client.query(
          `ALTER TABLE "sprintWellbeing" ADD PRIMARY KEY ("scopeCircleId", "sprintId", "userId")`,
        );
      }
      // The scoped primary key's index now covers the same columns as the
      // temporary unique index created at boot; drop the duplicate.
      await client.query(`DROP INDEX IF EXISTS "idx_sprintWellbeing_scoped_key"`);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async migrateLegacyScopes(rootScopeId: string): Promise<void> {
    // Finalize the scoped key before any early return: the additive boot
    // migration defers this destructive swap until the operator runs it.
    await this.finalizeSprintWellbeingKey();
    if (rootScopeId === 'root') return;
    // Cheap idempotency guard: after the first successful migration there is
    // nothing left under 'root' (or NULL for tasks), so skip the full-table
    // UPDATEs and the per-role placement on every subsequent boot.
    const pendingParams = [rootScopeId, rootScopeId, rootScopeId, rootScopeId, rootScopeId, rootScopeId];
    const pending = await this.pool.query(LEGACY_SCOPES_PENDING_SQL, pendingParams);
    if (pending.rows.length === 0) return;
    // Do NOT wrap the whole rewrite in one BEGIN/COMMIT: after the DEFAULT
    // 'root' backfill every pre-upgrade row matches, so these UPDATEs rewrite
    // the entire tasks/votes/frameworks/boardSnapshots tables. One transaction
    // held every touched row lock until commit and rolled the whole migration
    // back on any failure. Each phase is idempotent, so split it into short
    // per-phase transactions (mirroring the chunked SQLite migration); an
    // interrupted run safely resumes on the next call.
    const runInTransaction = async <T>(
      fn: (client: PoolClient) => Promise<T>,
    ): Promise<T> => {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    };

    // Phase 1: copy the legacy single-row sprint state into the scoped table.
    // Only when no root-scoped destination row already exists. Preserve the
    // legacy source row so a rolled-back pre-upgrade replica still reads sprint
    // ceremony state; record completion in `legacyScopeMigrations` so a skipped
    // copy (destination pre-existed) is still distinguishable from a successful
    // one in findStrandedLegacyScopes.
    await runInTransaction(async (client) => {
      const copied = await client.query(
        `INSERT INTO "sprintStateScoped"("scopeCircleId", "data")
         SELECT 'root', "data" FROM "sprintState"
         WHERE "id" = 1 AND "data" IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM "sprintStateScoped" WHERE "scopeCircleId" IN ('root', $1))
         ON CONFLICT ("scopeCircleId") DO NOTHING`,
        [rootScopeId],
      );
      if ((copied.rowCount ?? 0) > 0) {
        await client.query(
          `INSERT INTO "legacyScopeMigrations"("name", "completedAt")
           VALUES ('sprintState', $1)
           ON CONFLICT ("name") DO UPDATE SET "completedAt" = EXCLUDED."completedAt"`,
          [new Date().toISOString()],
        );
      }
    });

    // Phase 2: place legacy role-linked tasks in the role's enclosing circle.
    // Commit per role so a workspace with many role-linked tasks does not hold
    // every touched row lock until the whole loop finishes; each UPDATE is
    // idempotent and the phase resumes safely after an interruption.
    const circles = (await this.pool.query('SELECT "id", "parentId", "nodeType" FROM "circles"')).rows as Array<{ id: string; parentId: string | null; nodeType: string }>;
    const roleRows = (await this.pool.query('SELECT DISTINCT "roleId" FROM "tasks" WHERE "roleId" IS NOT NULL')).rows as Array<{ roleId: string }>;
    for (const { roleId } of roleRows) {
      const scopeId = nearestScopeId(circles, roleId);
      if (!scopeId) continue;
      await runInTransaction(async (client) => {
        // Only the legacy sentinel/NULL is unmigrated. Including the real
        // root scope id here would re-run the placement on every startup and
        // silently pull a deliberately root-scoped role task into the role's
        // circle each boot.
        await client.query('UPDATE "tasks" SET "scopeCircleId" = $1 WHERE "roleId" = $2 AND ("scopeCircleId" IS NULL OR "scopeCircleId" = \'root\')', [scopeId, roleId]);
      });
    }

    // Phase 3: rewrite each legacy-scoped table in bounded batches. Each batch
    // commits separately so a large table does not hold every row lock until
    // the whole table is rewritten; the phase is idempotent and resumes safely.
    for (const table of LEGACY_SCOPED_TABLES) {
      for (;;) {
        const updated = await runInTransaction(async (client) => {
          const result = await client.query(
            `UPDATE "${table}" SET "scopeCircleId" = $1
             WHERE "id" IN (SELECT "id" FROM "${table}" WHERE "scopeCircleId" = 'root' OR "scopeCircleId" IS NULL LIMIT $2)`,
            [rootScopeId, LEGACY_MIGRATION_BATCH_SIZE],
          );
          return result.rowCount ?? 0;
        });
        if (updated === 0) break;
      }
    }

    // Phase 4: rename the one-row-per-scope tables when no destination exists.
    await runInTransaction(async (client) => {
      const sprintTarget = await client.query('SELECT 1 FROM "sprintStateScoped" WHERE "scopeCircleId" = $1', [rootScopeId]);
      // If a destination row already exists, keep the legacy 'root' row instead
      // of deleting it. Deleting silently discarded state that a mixed-version
      // rollout could still write under 'root', and made rollback unsafe.
      if (sprintTarget.rows.length === 0) {
        await client.query(`UPDATE "sprintStateScoped" SET "scopeCircleId" = $1 WHERE "scopeCircleId" = 'root'`, [rootScopeId]);
      }
      for (const table of LEGACY_BOARD_TABLES) {
        const target = await client.query(`SELECT 1 FROM "${table}" WHERE "scopeCircleId" = $1`, [rootScopeId]);
        // Preserve the legacy 'root' row when a destination row exists (see
        // sprint state note above).
        if (target.rows.length === 0) {
          await client.query(`UPDATE "${table}" SET "scopeCircleId" = $1 WHERE "scopeCircleId" = 'root'`, [rootScopeId]);
        }
      }
    });

    // Phase 5: move pre-scope well-being rows to the real root scope in bounded
    // batches, matching Phase 3 so a large table does not hold every row lock
    // until the whole rewrite finishes. Skip a row that already has a real-root
    // counterpart so the composite primary key is never violated and no response
    // is discarded; findStrandedLegacyScopes reports those conflicts for manual
    // reconciliation.
    for (;;) {
      const updated = await runInTransaction(async (client) => {
        const result = await client.query(
          buildWellbeingMoveSql((index) => `$${index}`),
          [rootScopeId, rootScopeId, rootScopeId, LEGACY_MIGRATION_BATCH_SIZE],
        );
        return result.rowCount ?? 0;
      });
      if (updated === 0) break;
    }
  }

  // Fertilization Board
  async getFertilizationBoardState(scopeCircleId = 'root'): Promise<FertilizationBoardEntity | null> {
    const result = await this.pool.query('SELECT "data" FROM "fertilizationBoard" WHERE "scopeCircleId" = $1', [scopeCircleId]);
    if (result.rows.length > 0 && result.rows[0].data) {
      return { ...result.rows[0].data, scopeCircleId };
    }
    return null;
  }

  async getFertilizationBoardColumnOrder(scopeCircleId = 'root'): Promise<string[] | undefined> {
    const result = await this.pool.query(
      `SELECT "data"->'columnOrder' AS "columnOrder" FROM "fertilizationBoard" WHERE "scopeCircleId" = $1`,
      [scopeCircleId],
    );
    return parseStoredColumnOrder(result.rows[0]?.columnOrder);
  }

  async updateFertilizationBoardState(state: FertilizationBoardEntity, scopeCircleId = 'root'): Promise<void> {
    await this.pool.query(`
      INSERT INTO "fertilizationBoard" ("scopeCircleId", "data")
      VALUES ($1, $2)
      ON CONFLICT ("scopeCircleId") DO UPDATE SET "data" = EXCLUDED."data"
    `, [scopeCircleId, JSON.stringify({ ...state, scopeCircleId })]);
  }

  // Dream Board (Now implemented for Postgres consistent with SQLite)
  async getDreamBoardState(scopeCircleId = 'root'): Promise<DreamBoardEntity | null> {
    const result = await this.pool.query('SELECT "data" FROM "dreamBoard" WHERE "scopeCircleId" = $1', [scopeCircleId]);
    if (result.rows.length > 0 && result.rows[0].data) {
      return { ...result.rows[0].data, scopeCircleId };
    }
    return null;
  }

  async getDreamBoardColumnOrder(scopeCircleId = 'root'): Promise<string[] | undefined> {
    const result = await this.pool.query(
      `SELECT "data"->'columnOrder' AS "columnOrder" FROM "dreamBoard" WHERE "scopeCircleId" = $1`,
      [scopeCircleId],
    );
    return parseStoredColumnOrder(result.rows[0]?.columnOrder);
  }

  async updateDreamBoardState(state: DreamBoardEntity, scopeCircleId = 'root'): Promise<void> {
    await this.pool.query(`
        INSERT INTO "dreamBoard" ("scopeCircleId", "data")
      VALUES ($1, $2)
      ON CONFLICT ("scopeCircleId") DO UPDATE SET "data" = EXCLUDED."data"
    `, [scopeCircleId, JSON.stringify({ ...state, scopeCircleId })]);
  }

  // Board snapshots
  private async queryBoardSnapshots(
    boardType: BoardSnapshotType,
    scopeCircleId: string,
    includeContent: boolean,
  ): Promise<Record<string, unknown>[]> {
    const columns = includeContent
      ? `${BOARD_SNAPSHOT_SELECT_COLUMNS}, "data"`
      : BOARD_SNAPSHOT_SELECT_COLUMNS;
    const result = await this.pool.query(
      `SELECT ${columns}
       FROM "boardSnapshots"
       WHERE "boardType" = $1 AND COALESCE("scopeCircleId", 'root') = $2
       ORDER BY "createdAt" DESC, "id" DESC`,
      [boardType, scopeCircleId],
    );
    return result.rows as Record<string, unknown>[];
  }

  async listBoardSnapshots(boardType: BoardSnapshotType, scopeCircleId = 'root'): Promise<BoardSnapshotSummary[]> {
    const rows = await this.queryBoardSnapshots(boardType, scopeCircleId, false);
    return rows.map(row => snapshotRowToSummary(row));
  }

  async listBoardSnapshotsWithContent(
    boardType: BoardSnapshotType,
    scopeCircleId = 'root',
  ): Promise<BoardSnapshot[]> {
    const rows = await this.queryBoardSnapshots(boardType, scopeCircleId, true);
    return rows.map(row => snapshotRowToSnapshot(row, row.data as BoardSnapshot['content']));
  }

  async getBoardSnapshot(id: string): Promise<BoardSnapshot | null> {
    const result = await this.pool.query('SELECT * FROM "boardSnapshots" WHERE "id" = $1', [id]);
    if (result.rows.length === 0) return null;
    const row = result.rows[0];
    return snapshotRowToSnapshot(row, row.data as BoardSnapshot['content']);
  }

  private async pruneBoardSnapshots(
    executor: Pick<PoolClient, 'query'> | Pick<Pool, 'query'>,
    boardType: BoardSnapshotType,
    scopeCircleId = 'root',
  ): Promise<void> {
    await executor.query(
      `DELETE FROM "boardSnapshots"
       WHERE "boardType" = $1 AND COALESCE("scopeCircleId", 'root') = $2 AND "id" NOT IN (
         SELECT "id" FROM "boardSnapshots"
         WHERE "boardType" = $3 AND COALESCE("scopeCircleId", 'root') = $4
         ORDER BY "createdAt" DESC, "id" DESC
         LIMIT $5
       )`,
      [boardType, scopeCircleId, boardType, scopeCircleId, MAX_SNAPSHOTS_PER_BOARD],
    );
  }

  private async insertBoardSnapshot(
    executor: Pick<PoolClient, 'query'> | Pick<Pool, 'query'>,
    snapshot: BoardSnapshot,
  ): Promise<void> {
    await executor.query(
      `INSERT INTO "boardSnapshots"
         ("id", "boardType", "scopeCircleId", "title", "createdAt", "createdBy", "createdByLabel", "trigger",
          "schemaVersion", "cardCount", "groupCount", "sizeBytes", "data")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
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
      ],
    );
  }

  async createBoardSnapshot(input: CreateBoardSnapshotInput): Promise<BoardSnapshotSummary> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Assign createdAt strictly greater than the newest stored snapshot so the
      // new row cannot be pruned as a tie-break loser (same-millisecond saves) or
      // below a future-dated imported snapshot, which would delete it while the
      // caller still reports success.
      const latestResult = await client.query(
        'SELECT MAX("createdAt") AS "latest" FROM "boardSnapshots" WHERE "boardType" = $1',
        [input.boardType],
      );
      const latestValue = latestResult.rows[0]?.latest as string | null | undefined;
      const latestMs = latestValue ? Date.parse(latestValue) || 0 : 0;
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

      await this.insertBoardSnapshot(client, snapshot);
      await this.pruneBoardSnapshots(client, input.boardType, input.scopeCircleId ?? 'root');
      const summary = snapshotRowToSummary(snapshot as unknown as Record<string, unknown>);
      await client.query('COMMIT');
      return summary;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async renameBoardSnapshot(id: string, title: string): Promise<void> {
    const result = await this.pool.query(
      'UPDATE "boardSnapshots" SET "title" = $1 WHERE "id" = $2',
      [title, id],
    );
    if (result.rowCount === 0) {
      throw new BoardSnapshotNotFoundError();
    }
  }

  async deleteBoardSnapshot(id: string): Promise<void> {
    const result = await this.pool.query('DELETE FROM "boardSnapshots" WHERE "id" = $1', [id]);
    if (result.rowCount === 0) {
      throw new BoardSnapshotNotFoundError();
    }
  }

  private async applyBoardSnapshotImportRows(
    executor: Pick<PoolClient, 'query'>,
    boardType: BoardSnapshotType,
    snapshots: BoardSnapshot[],
    replaceScopes?: string[],
  ): Promise<void> {
    const { replaceScopes: scopes, pruneScopes } = resolveSnapshotImportScopes(snapshots, replaceScopes);
    for (const scope of scopes) {
      await executor.query('DELETE FROM "boardSnapshots" WHERE "boardType" = $1 AND COALESCE("scopeCircleId", \'root\') = $2', [boardType, scope]);
    }
    for (const snapshot of snapshots) {
      if (snapshot.boardType !== boardType) continue;
      await this.insertBoardSnapshot(executor, withSnapshotMetrics(snapshot));
    }
    for (const scope of pruneScopes) {
      await this.pruneBoardSnapshots(executor, boardType, scope);
    }
  }

  async importBoardSnapshots(
    boardType: BoardSnapshotType,
    snapshots: BoardSnapshot[],
    replaceScopes?: string[],
  ): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await this.applyBoardSnapshotImportRows(client, boardType, snapshots, replaceScopes);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async createBoardSnapshotImportSession(sessionId: string, userId: string, now = Date.now()): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const cutoff = now - SNAPSHOT_IMPORT_SESSION_TTL_MS;
      await client.query(
        'DELETE FROM "boardSnapshotImportBatches" WHERE "sessionId" IN (SELECT "id" FROM "boardSnapshotImportSessions" WHERE "createdAt" < $1)',
        [cutoff],
      );
      await client.query('DELETE FROM "boardSnapshotImportSessions" WHERE "createdAt" < $1', [cutoff]);
      await client.query(
        'INSERT INTO "boardSnapshotImportSessions" ("id", "userId", "createdAt", "totalBytes", "scopes") VALUES ($1, $2, $3, 0, $4)',
        [sessionId, userId, now, '[]'],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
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
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const sessionResult = await client.query(
        'SELECT "userId", "createdAt", "totalBytes", "scopes" FROM "boardSnapshotImportSessions" WHERE "id" = $1 FOR UPDATE',
        [sessionId],
      );
      const session = sessionResult.rows[0] as
        | { userId: string; createdAt: string; totalBytes: string; scopes: unknown }
        | undefined;
      if (!isSnapshotImportSessionActive(session, userId, now)) {
        throw new SnapshotImportSessionNotFoundError();
      }
      const countResult = await client.query(
        'SELECT COUNT(*)::int AS "count" FROM "boardSnapshotImportBatches" WHERE "sessionId" = $1',
        [sessionId],
      );
      const nextTotalBytes = assertSnapshotImportBatchWithinLimits(
        Number(countResult.rows[0]?.count ?? 0),
        Number(session.totalBytes),
        payloadBytes,
      );
      const seqResult = await client.query(
        'SELECT COALESCE(MAX("seq"), -1) + 1 AS "next" FROM "boardSnapshotImportBatches" WHERE "sessionId" = $1',
        [sessionId],
      );
      const nextSeq = Number(seqResult.rows[0]?.next ?? 0);
      await client.query(
        'INSERT INTO "boardSnapshotImportBatches" ("sessionId", "seq", "boardType", "payload") VALUES ($1, $2, $3, $4)',
        [sessionId, nextSeq, boardType, payload],
      );
      const scopes = accumulateSnapshotImportScopes(
        parseSnapshotImportSessionScopes(session.scopes),
        snapshots,
        replaceScopes,
      );
      await client.query(
        'UPDATE "boardSnapshotImportSessions" SET "totalBytes" = $1, "scopes" = $2 WHERE "id" = $3',
        [nextTotalBytes, JSON.stringify(scopes), sessionId],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async getBoardSnapshotImportSession(
    sessionId: string,
    userId: string,
    now = Date.now(),
  ): Promise<{ scopes: string[] } | null> {
    const result = await this.pool.query(
      'SELECT "userId", "createdAt", "scopes" FROM "boardSnapshotImportSessions" WHERE "id" = $1',
      [sessionId],
    );
    const session = result.rows[0] as { userId: string; createdAt: string; scopes: unknown } | undefined;
    if (!isSnapshotImportSessionActive(session, userId, now)) {
      return null;
    }
    return { scopes: parseSnapshotImportSessionScopes(session.scopes) };
  }

  async commitBoardSnapshotImportSession(sessionId: string, userId: string, now = Date.now()): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const sessionResult = await client.query(
        'SELECT "userId", "createdAt" FROM "boardSnapshotImportSessions" WHERE "id" = $1 FOR UPDATE',
        [sessionId],
      );
      const session = sessionResult.rows[0] as { userId: string; createdAt: string } | undefined;
      if (!isSnapshotImportSessionActive(session, userId, now)) {
        throw new SnapshotImportSessionNotFoundError();
      }
      const batchResult = await client.query(
        'SELECT "boardType", "payload" FROM "boardSnapshotImportBatches" WHERE "sessionId" = $1 ORDER BY "seq" ASC',
        [sessionId],
      );
      const byBoard = mergeSnapshotImportBatches(
        batchResult.rows as Array<{ boardType: BoardSnapshotType; payload: unknown }>,
      );
      for (const [boardType, entry] of byBoard) {
        await this.applyBoardSnapshotImportRows(client, boardType, entry.snapshots, [...entry.replaceScopes]);
      }
      await client.query('DELETE FROM "boardSnapshotImportBatches" WHERE "sessionId" = $1', [sessionId]);
      await client.query('DELETE FROM "boardSnapshotImportSessions" WHERE "id" = $1', [sessionId]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async abortBoardSnapshotImportSession(sessionId: string, userId: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'DELETE FROM "boardSnapshotImportBatches" WHERE "sessionId" IN (SELECT "id" FROM "boardSnapshotImportSessions" WHERE "id" = $1 AND "userId" = $2)',
        [sessionId, userId],
      );
      await client.query('DELETE FROM "boardSnapshotImportSessions" WHERE "id" = $1 AND "userId" = $2', [sessionId, userId]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // Salary Board
  async getSalaryBoardState(scopeCircleId = 'root'): Promise<SalaryBoardEntity | null> {
    const result = await this.pool.query('SELECT "data" FROM "salaryBoard" WHERE "scopeCircleId" = $1', [scopeCircleId]);
    if (result.rows.length > 0 && result.rows[0].data) {
      return { ...result.rows[0].data, scopeCircleId };
    }
    return null;
  }

  async updateSalaryBoardState(state: SalaryBoardEntity, scopeCircleId = 'root'): Promise<void> {
    await this.pool.query(`
        INSERT INTO "salaryBoard" ("scopeCircleId", "data")
      VALUES ($1, $2)
      ON CONFLICT ("scopeCircleId") DO UPDATE SET "data" = EXCLUDED."data"
    `, [scopeCircleId, JSON.stringify({ ...state, scopeCircleId })]);
  }

  // Sprint ceremony
  async getSprintState(scopeCircleId = 'root'): Promise<SprintStateEntity | null> {
    const result = await this.pool.query(
      'SELECT "data", "serverArtifacts" FROM "sprintStateScoped" WHERE "scopeCircleId" = $1',
      [scopeCircleId],
    );
    if (result.rows.length > 0 && result.rows[0].data) {
      return applyStoredSprintArtifacts(
        { ...result.rows[0].data, scopeCircleId },
        parseSprintArtifacts(result.rows[0].serverArtifacts),
      );
    }
    return null;
  }

  async getAllSprintStates(): Promise<SprintStateEntity[]> {
    const result = await this.pool.query(
      'SELECT "scopeCircleId", "data", "serverArtifacts" FROM "sprintStateScoped"',
    );
    return result.rows
      .filter((row) => row.data)
      .map((row) =>
        applyStoredSprintArtifacts(
          { ...row.data, scopeCircleId: row.scopeCircleId as string },
          parseSprintArtifacts(row.serverArtifacts),
        ),
      );
  }

  async updateSprintState(
    state: SprintStateEntity,
    scopeCircleId = 'root',
    options: { mergeServerArtifacts?: boolean } = {},
  ): Promise<void> {
    if (options.mergeServerArtifacts === false) {
      // Deliberate full-state import: overwrite verbatim, no artifact merge.
      await this.pool.query(`
        INSERT INTO "sprintStateScoped" ("scopeCircleId", "data", "serverArtifacts")
        VALUES ($1, $2, $3)
        ON CONFLICT ("scopeCircleId") DO UPDATE SET
          "data" = EXCLUDED."data",
          "serverArtifacts" = EXCLUDED."serverArtifacts"
      `, [
        scopeCircleId,
        JSON.stringify({ ...state, scopeCircleId }),
        JSON.stringify(collectSprintArtifacts(state)),
      ]);
      return;
    }

    // The artifact read, merge and upsert must be atomic. A separate read
    // followed by the upsert (the old shape) let a concurrent close on another
    // replica commit between the two, after which this write overwrote the
    // closed sprint and erased its server-owned drivingMetrics/snapshot. Lock
    // the row `FOR UPDATE` inside the same transaction so the merge always sees
    // the latest committed close and the upsert cannot interleave with another
    // writer. This mirrors SQLite's `BEGIN IMMEDIATE` read-merge-write.
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query(
        'SELECT "data", "serverArtifacts" FROM "sprintStateScoped" WHERE "scopeCircleId" = $1 FOR UPDATE',
        [scopeCircleId],
      );
      const stored =
        locked.rows.length > 0 && locked.rows[0].data
          ? applyStoredSprintArtifacts(
              { ...locked.rows[0].data, scopeCircleId },
              parseSprintArtifacts(locked.rows[0].serverArtifacts),
            )
          : null;
      const next = mergeServerOwnedSprintArtifacts(state, stored);
      await client.query(`
        INSERT INTO "sprintStateScoped" ("scopeCircleId", "data", "serverArtifacts")
        VALUES ($1, $2, $3)
        ON CONFLICT ("scopeCircleId") DO UPDATE SET
          "data" = EXCLUDED."data",
          "serverArtifacts" = EXCLUDED."serverArtifacts"
      `, [
        scopeCircleId,
        JSON.stringify({ ...next, scopeCircleId }),
        JSON.stringify(collectSprintArtifacts(next)),
      ]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async compareAndUpdateSprintState(
    state: SprintStateEntity,
    expectedUpdatedAt: string | null,
    scopeCircleId = 'root',
  ): Promise<boolean> {
    const artifacts = JSON.stringify(collectSprintArtifacts(state));
    if (expectedUpdatedAt === null) {
      const result = await this.pool.query(
        `INSERT INTO "sprintStateScoped" ("scopeCircleId", "data", "serverArtifacts")
         VALUES ($1, $2, $3)
         ON CONFLICT ("scopeCircleId") DO UPDATE SET
           "data" = EXCLUDED."data",
           "serverArtifacts" = EXCLUDED."serverArtifacts"
         WHERE ("sprintStateScoped"."data"->>'updatedAt') IS NULL`,
        [scopeCircleId, JSON.stringify({ ...state, scopeCircleId }), artifacts],
      );
      return (result.rowCount ?? 0) > 0;
    }

    const result = await this.pool.query(
      `UPDATE "sprintStateScoped"
       SET "data" = $2, "serverArtifacts" = $3
       WHERE "scopeCircleId" = $1 AND ("data"->>'updatedAt') = $4`,
      [scopeCircleId, JSON.stringify({ ...state, scopeCircleId }), artifacts, expectedUpdatedAt],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async getSprintWellbeing(scopeCircleId: string, sprintId: string): Promise<SprintWellbeingRecord[]> {
    const result = await this.pool.query(
      'SELECT "userId", "answers", "submittedAt" FROM "sprintWellbeing" WHERE "scopeCircleId" = $1 AND "sprintId" = $2',
      [scopeCircleId, sprintId],
    );
    return result.rows.map((row) => ({
      userId: row.userId,
      answers: row.answers as number[],
      submittedAt: row.submittedAt?.toISOString?.() ?? String(row.submittedAt),
    }));
  }

  async hasSprintWellbeing(
    scopeCircleId: string,
    sprintId: string,
    userId: string,
  ): Promise<boolean> {
    const result = await this.pool.query(
      'SELECT 1 FROM "sprintWellbeing" WHERE "scopeCircleId" = $1 AND "sprintId" = $2 AND "userId" = $3 LIMIT 1',
      [scopeCircleId, sprintId, userId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async submitSprintWellbeing(
    scopeCircleId: string,
    sprintId: string,
    userId: string,
    answers: number[],
  ): Promise<void> {
    await this.pool.query(`
        INSERT INTO "sprintWellbeing" ("scopeCircleId", "sprintId", "userId", "answers")
        VALUES ($1, $2, $3, $4)
        ON CONFLICT ("scopeCircleId", "sprintId", "userId") DO UPDATE SET
          "answers" = EXCLUDED."answers",
          "submittedAt" = NOW()
      `, [scopeCircleId, sprintId, userId, JSON.stringify(answers)]);
  }

  async getSprintRetroContributions(
    scopeCircleId: string,
    sprintId: string,
    userId?: string,
  ): Promise<SprintRetroContributionRecord[]> {
    // Before the sprint closes only the caller's own row is exposed, so filter
    // it out in SQL rather than transferring every contributor's text just to
    // discard it in `buildSprintRetroStatus`.
    const params: string[] = [scopeCircleId, sprintId];
    let sql =
      'SELECT "userId", "fields", "updatedAt" FROM "sprintRetroContribution" WHERE "scopeCircleId" = $1 AND "sprintId" = $2';
    if (userId) {
      params.push(userId);
      sql += ' AND "userId" = $3';
    }
    sql += ' ORDER BY "updatedAt" ASC';
    const result = await this.pool.query(sql, params);
    return result.rows.map((row) => ({
      userId: row.userId,
      fields: (row.fields ?? {}) as Record<string, string>,
      updatedAt: row.updatedAt?.toISOString?.() ?? String(row.updatedAt),
    }));
  }

  async upsertSprintRetroContribution(
    scopeCircleId: string,
    sprintId: string,
    userId: string,
    fields: Record<string, string>,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO "sprintRetroContribution" ("scopeCircleId", "sprintId", "userId", "fields")
       VALUES ($1, $2, $3, $4)
       ON CONFLICT ("scopeCircleId", "sprintId", "userId")
       DO UPDATE SET "fields" = EXCLUDED."fields", "updatedAt" = NOW()`,
      [scopeCircleId, sprintId, userId, JSON.stringify(fields)],
    );
  }

  async getAllSprintRetroContributions(
    scopeCircleId: string,
  ): Promise<SprintRetroContributionExport[]> {
    const result = await this.pool.query(
      'SELECT "sprintId", "userId", "fields", "updatedAt" FROM "sprintRetroContribution" WHERE "scopeCircleId" = $1 ORDER BY "sprintId" ASC, "updatedAt" ASC',
      [scopeCircleId],
    );
    return result.rows.map((row) => ({
      sprintId: row.sprintId as string,
      userId: row.userId as string,
      fields: (row.fields ?? {}) as SprintRetroContributionExport['fields'],
      updatedAt: row.updatedAt?.toISOString?.() ?? String(row.updatedAt),
    }));
  }

  async importSprintRetroContributions(
    scopeCircleId: string,
    records: readonly SprintRetroContributionExport[],
  ): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'DELETE FROM "sprintRetroContribution" WHERE "scopeCircleId" = $1',
        [scopeCircleId],
      );
      // Insert in bounded chunks so a restore issues one round-trip per chunk
      // instead of one per row. 500 rows × 4 params (+ shared scope) stays well
      // under PostgreSQL's 65,535-parameter limit, and a restore of even a large
      // backup no longer holds the destructive replace transaction open for
      // thousands of serial round-trips.
      const CHUNK_SIZE = 500;
      for (let offset = 0; offset < records.length; offset += CHUNK_SIZE) {
        const chunk = records.slice(offset, offset + CHUNK_SIZE);
        const params: unknown[] = [scopeCircleId];
        const tuples = chunk.map((record, index) => {
          const base = 2 + index * 4;
          params.push(
            record.sprintId,
            record.userId,
            JSON.stringify(record.fields ?? {}),
            record.updatedAt,
          );
          return `($1, $${base}, $${base + 1}, $${base + 2}, $${base + 3})`;
        });
        await client.query(
          `INSERT INTO "sprintRetroContribution" ("scopeCircleId", "sprintId", "userId", "fields", "updatedAt")
           VALUES ${tuples.join(', ')}`,
          params,
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // Circles (EasyCIRCLE)
  // Auth sessions
  async createSession(session: SessionRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO "sessions"("idHash", "userId", "csrfSecret", "claims", "createdAt", "expiresAt", "lastSeenAt", "revokedAt")
       VALUES($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        session.idHash,
        session.userId,
        session.csrfSecret,
        JSON.stringify(session.claims),
        session.createdAt,
        session.expiresAt,
        session.lastSeenAt,
        session.revokedAt,
      ],
    );
  }

  async getSession(idHash: string): Promise<SessionRecord | null> {
    const result = await this.pool.query<{
      idHash: string;
      userId: string;
      csrfSecret: string;
      claims: Record<string, unknown>;
      createdAt: string;
      expiresAt: string;
      lastSeenAt: string;
      revokedAt: string | null;
    }>('SELECT * FROM "sessions" WHERE "idHash" = $1', [idHash]);
    const row = result.rows[0];
    if (!row) return null;
    return {
      idHash: row.idHash,
      userId: row.userId,
      csrfSecret: row.csrfSecret,
      claims: row.claims ?? {},
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      lastSeenAt: row.lastSeenAt,
      revokedAt: row.revokedAt ?? null,
    };
  }

  async touchSession(idHash: string, lastSeenAt: string): Promise<void> {
    await this.pool.query('UPDATE "sessions" SET "lastSeenAt" = $1 WHERE "idHash" = $2', [lastSeenAt, idHash]);
  }

  async revokeSession(idHash: string): Promise<void> {
    await this.pool.query('UPDATE "sessions" SET "revokedAt" = $1 WHERE "idHash" = $2', [new Date().toISOString(), idHash]);
  }

  async deleteExpiredSessions(now: string): Promise<void> {
    await this.pool.query('DELETE FROM "sessions" WHERE "expiresAt" < $1', [now]);
  }

  // Access control
  private mapAccessRoleRow(row: AccessRoleDbRow): AccessRoleEntity {
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? undefined,
      permissions: row.permissions,
      parentRoleIds: row.parentRoleIds ?? [],
      features: row.features ?? {},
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
    const result = await this.pool.query<AccessRoleDbRow>(
      'SELECT * FROM "accessRoles" ORDER BY "system" DESC, "name" ASC',
    );
    return result.rows.map((row) => this.mapAccessRoleRow(row));
  }

  async upsertAccessRole(role: AccessRoleEntity): Promise<AccessRoleEntity> {
    const now = new Date().toISOString();
    const entity: AccessRoleEntity = {
      ...role,
      createdAt: role.createdAt || now,
      updatedAt: now,
    };
    await this.pool.query(
      `INSERT INTO "accessRoles"("id", "name", "description", "permissions", "parentRoleIds", "features", "system", "createdAt", "updatedAt")
       VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT("id") DO UPDATE SET
         "name" = EXCLUDED."name",
         "description" = EXCLUDED."description",
         "permissions" = EXCLUDED."permissions",
         "parentRoleIds" = EXCLUDED."parentRoleIds",
         "features" = EXCLUDED."features",
         "system" = EXCLUDED."system",
         "updatedAt" = EXCLUDED."updatedAt"`,
      [
        entity.id,
        entity.name,
        entity.description ?? null,
        JSON.stringify(entity.permissions),
        JSON.stringify(entity.parentRoleIds),
        JSON.stringify(entity.features),
        entity.system,
        entity.createdAt,
        entity.updatedAt,
      ],
    );
    return entity;
  }

  async deleteAccessRole(roleId: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM "accessGrants" WHERE "roleId" = $1', [roleId]);
      await client.query('DELETE FROM "accessRoles" WHERE "id" = $1', [roleId]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async importAccessRoles(roles: AccessRoleEntity[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const role of roles) {
        await client.query(
          `INSERT INTO "accessRoles"("id", "name", "description", "permissions", "parentRoleIds", "features", "system", "createdAt", "updatedAt")
           VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT("id") DO UPDATE SET
             "name" = EXCLUDED."name",
             "description" = EXCLUDED."description",
             "permissions" = EXCLUDED."permissions",
             "parentRoleIds" = EXCLUDED."parentRoleIds",
             "features" = EXCLUDED."features",
             "system" = EXCLUDED."system",
             "updatedAt" = EXCLUDED."updatedAt"`,
          [
            role.id,
            role.name,
            role.description ?? null,
            JSON.stringify(role.permissions),
            JSON.stringify(role.parentRoleIds),
            JSON.stringify(role.features),
            role.system,
            role.createdAt,
            role.updatedAt,
          ],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async listAccessGrants(userId?: string): Promise<AccessGrantEntity[]> {
    const result = userId
      ? await this.pool.query<AccessGrantDbRow>('SELECT * FROM "accessGrants" WHERE "userId" = $1 ORDER BY "createdAt" ASC', [userId])
      : await this.pool.query<AccessGrantDbRow>('SELECT * FROM "accessGrants" ORDER BY "createdAt" ASC');
    return result.rows.map((row) => this.mapAccessGrantRow(row));
  }

  async hasOwnerAccessGrant(rootScopeId: string): Promise<boolean> {
    // Bounded existence check mirroring `hasOwnerGrant`: an allow Owner grant at
    // the workspace root, including the legacy `'root'`/empty sentinels. LIMIT 1
    // lets the database short-circuit instead of loading every Owner grant row.
    const result = await this.pool.query(
      `SELECT 1 FROM "accessGrants"
       WHERE ${accessGrantRootAllowPredicate('$1', '$2')}
       LIMIT 1`,
      [OWNER_ROLE_ID, rootScopeId],
    );
    return result.rows.length > 0;
  }

  async countAutoProvisionedRootMemberGrants(rootScopeId: string): Promise<number> {
    const result = await this.pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS "count" FROM "accessGrants"
       WHERE ${accessGrantRootAllowPredicate('$1', '$2')}
         AND "createdBy" = 'system'`,
      [MEMBER_ROLE_ID, rootScopeId],
    );
    return result.rows[0]?.count ?? 0;
  }

  async upsertAccessGrant(grant: AccessGrantEntity): Promise<AccessGrantEntity> {
    const now = new Date().toISOString();
    const entity: AccessGrantEntity = {
      ...grant,
      createdAt: grant.createdAt || now,
      updatedAt: now,
    };
    await this.pool.query(
      `INSERT INTO "accessGrants"("id", "userId", "roleId", "scopeCircleId", "effect", "includeDescendants", "createdBy", "createdAt", "updatedAt")
       VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT("id") DO UPDATE SET
         "userId" = EXCLUDED."userId",
         "roleId" = EXCLUDED."roleId",
         "scopeCircleId" = EXCLUDED."scopeCircleId",
         "effect" = EXCLUDED."effect",
         "includeDescendants" = EXCLUDED."includeDescendants",
         "createdBy" = EXCLUDED."createdBy",
         "updatedAt" = EXCLUDED."updatedAt"`,
      [
        entity.id,
        entity.userId,
        entity.roleId,
        entity.scopeCircleId,
        entity.effect,
        entity.includeDescendants,
        entity.createdBy ?? null,
        entity.createdAt,
        entity.updatedAt,
      ],
    );
    return entity;
  }

  async deleteAccessGrant(grantId: string): Promise<void> {
    await this.pool.query('DELETE FROM "accessGrants" WHERE "id" = $1', [grantId]);
  }

  async importAccessGrants(grants: AccessGrantEntity[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const grant of grants) {
        await client.query(
          `INSERT INTO "accessGrants"("id", "userId", "roleId", "scopeCircleId", "effect", "includeDescendants", "createdBy", "createdAt", "updatedAt")
           VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT("id") DO UPDATE SET
             "userId" = EXCLUDED."userId",
             "roleId" = EXCLUDED."roleId",
             "scopeCircleId" = EXCLUDED."scopeCircleId",
             "effect" = EXCLUDED."effect",
             "includeDescendants" = EXCLUDED."includeDescendants",
             "createdBy" = EXCLUDED."createdBy",
             "updatedAt" = EXCLUDED."updatedAt"`,
          [
            grant.id,
            grant.userId,
            grant.roleId,
            grant.scopeCircleId,
            grant.effect,
            grant.includeDescendants,
            grant.createdBy ?? null,
            grant.createdAt,
            grant.updatedAt,
          ],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async getCircles(): Promise<CircleEntity[]> {
    const result = await this.pool.query('SELECT * FROM "circles" ORDER BY "order" ASC NULLS LAST, "createdAt" ASC');
    return result.rows.map(row => this.mapCircleDbRowToEntity(row));
  }

  async getCircleById(id: string): Promise<CircleEntity | null> {
    const result = await this.pool.query('SELECT * FROM "circles" WHERE "id" = $1', [id]);
    if (result.rows.length === 0) return null;

    return this.mapCircleDbRowToEntity(result.rows[0]);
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

    await this.pool.query(`
      INSERT INTO "circles" ("id", "name", "parentId", "nodeType", "modifier", "color", "size", "purpose", "missions", "authorityScope", "order", "assignments", "createdAt", "updatedAt")
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
    `, [
      newCircle.id,
      newCircle.name,
      newCircle.parentId,
      newCircle.nodeType,
      newCircle.modifier ?? null,
      newCircle.color ?? null,
      newCircle.size ?? null,
      newCircle.purpose ?? null,
      newCircle.missions ?? null,
      newCircle.authorityScope ?? null,
      newCircle.order ?? null,
      newCircle.assignments ? JSON.stringify(newCircle.assignments) : null,
      newCircle.createdAt,
      newCircle.updatedAt,
    ]);

    return newCircle;
  }

  async updateCircle(id: string, patch: Partial<CircleEntity>): Promise<CircleEntity | null> {
    const current = await this.getCircleById(id);
    if (!current) {
      return null;
    }

    const updated = { ...current, ...patch, updatedAt: new Date().toISOString() };

    await this.pool.query(`
      UPDATE "circles"
      SET "name" = $1, "parentId" = $2, "nodeType" = $3, "modifier" = $4,
          "color" = $5, "size" = $6, "purpose" = $7, "missions" = $8,
          "authorityScope" = $9, "order" = $10, "assignments" = $11, "updatedAt" = $12
      WHERE "id" = $13
    `, [
      updated.name,
      updated.parentId,
      updated.nodeType,
      updated.modifier ?? null,
      updated.color ?? null,
      updated.size ?? null,
      updated.purpose ?? null,
      updated.missions ?? null,
      updated.authorityScope ?? null,
      updated.order ?? null,
      updated.assignments ? JSON.stringify(updated.assignments) : null,
      updated.updatedAt,
      id
    ]);

    return updated;
  }

  async deleteCircle(id: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Delete recursive circles (Cascade)
      await client.query(`
        WITH RECURSIVE descendants AS (
            SELECT id FROM "circles" WHERE "id" = $1
            UNION
            SELECT c.id FROM "circles" c
            INNER JOIN descendants d ON c."parentId" = d.id
        )
        DELETE FROM "circles"
        WHERE "id" IN (SELECT id FROM descendants)
      `, [id]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async clearAllCircles(): Promise<void> {
    await this.pool.query('DELETE FROM "circles"');
  }

  async importCircles(circles: CircleEntity[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET CONSTRAINTS ALL DEFERRED');

      for (const circle of circles) {
        await client.query(`
          INSERT INTO "circles"("id", "name", "parentId", "nodeType", "modifier", "color", "size", "purpose", "missions", "authorityScope", "order", "assignments", "createdAt", "updatedAt")
          VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
          ON CONFLICT ("id") DO UPDATE SET
            "name" = EXCLUDED."name",
            "parentId" = EXCLUDED."parentId",
            "nodeType" = EXCLUDED."nodeType",
            "modifier" = EXCLUDED."modifier",
            "color" = EXCLUDED."color",
            "size" = EXCLUDED."size",
            "purpose" = EXCLUDED."purpose",
            "missions" = EXCLUDED."missions",
            "authorityScope" = EXCLUDED."authorityScope",
            "order" = EXCLUDED."order",
            "assignments" = EXCLUDED."assignments",
            "createdAt" = EXCLUDED."createdAt",
            "updatedAt" = EXCLUDED."updatedAt"
        `, [
          circle.id,
          circle.name,
          circle.parentId,
          circle.nodeType,
          circle.modifier ?? null,
          circle.color ?? null,
          circle.size ?? null,
          circle.purpose ?? null,
          circle.missions ?? null,
          circle.authorityScope ?? null,
          circle.order ?? null,
          circle.assignments ? JSON.stringify(circle.assignments) : null,
          circle.createdAt,
          circle.updatedAt,
        ]);
      }

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // Reminders
  async listReminders(userId?: string): Promise<ReminderEntity[]> {
    let sql = 'SELECT * FROM "reminders"';
    const params: (string | number)[] = [];
    
    if (userId) {
      sql += ' WHERE "userId" = $1';
      params.push(userId);
    }
    
    sql += ' ORDER BY "createdAt" DESC';
    
    const result = await this.pool.query(sql, params);
    return result.rows.map(row => this.mapReminderRowToEntity(row));
  }

  async getReminderById(id: string): Promise<ReminderEntity | null> {
    const result = await this.pool.query('SELECT * FROM "reminders" WHERE "id" = $1', [id]);
    if (result.rows.length === 0) return null;
    return this.mapReminderRowToEntity(result.rows[0]);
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
    const insert = () => this.pool.query(`
      INSERT INTO "reminders"("id", "userId", "taskId", "title", "description", "titleKey", "titleParams",
        "descriptionKey", "descriptionParams", "read", "persistent",
        "triggerDate", "offsetMinutes", "snoozeDurationMinutes", "originalTriggerDate", "state", "createdAt", "updatedAt")
      VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
    `, [
      reminder.id,
      reminder.userId,
      reminder.taskId ?? null,
      reminder.title,
      reminder.description ?? null,
      reminder.titleKey ?? null,
      reminder.titleParams ?? null,
      reminder.descriptionKey ?? null,
      reminder.descriptionParams ?? null,
      reminder.read,
      reminder.persistent,
      reminder.triggerDate ?? null,
      reminder.offsetMinutes ?? null,
      reminder.snoozeDurationMinutes ?? null,
      reminder.originalTriggerDate ?? null,
      reminder.state,
      reminder.createdAt,
      reminder.updatedAt,
    ]);

    // A reminder may reference a task that no longer exists (deleted on another
    // client or a stale import). Keep the reminder and drop the dangling link.
    await withReminderTaskLinkFallback(reminder, insert, isPostgresForeignKeyViolation, 'Postgres');

    return reminder;
  }

  async updateReminder(id: string, patch: Partial<ReminderEntity>): Promise<ReminderEntity> {
    const current = await this.getReminderById(id);
    if (!current) {
      throw new Error(`Reminder with id ${id} not found`);
    }

    const updated = { ...current, ...patch, updatedAt: new Date().toISOString() };

    await this.pool.query(`
      UPDATE "reminders" SET
        "title" = $1,
        "description" = $2,
        "titleKey" = $3,
        "titleParams" = $4,
        "descriptionKey" = $5,
        "descriptionParams" = $6,
        "read" = $7,
        "persistent" = $8,
        "triggerDate" = $9,
        "offsetMinutes" = $10,
        "snoozeDurationMinutes" = $11,
        "originalTriggerDate" = $12,
        "state" = $13,
        "updatedAt" = $14
      WHERE "id" = $15
    `, [
      updated.title,
      updated.description ?? null,
      updated.titleKey ?? null,
      updated.titleParams ?? null,
      updated.descriptionKey ?? null,
      updated.descriptionParams ?? null,
      updated.read,
      updated.persistent,
      updated.triggerDate ?? null,
      updated.offsetMinutes ?? null,
      updated.snoozeDurationMinutes ?? null,
      updated.originalTriggerDate ?? null,
      updated.state,
      updated.updatedAt,
      updated.id,
    ]);

    return updated;
  }

  async deleteReminder(id: string): Promise<void> {
    await this.pool.query('DELETE FROM "reminders" WHERE "id" = $1', [id]);
  }

  async deleteRemindersByTaskId(taskId: string, userId?: string): Promise<void> {
    if (userId) {
      await this.pool.query('DELETE FROM "reminders" WHERE "taskId" = $1 AND "userId" = $2', [taskId, userId]);
      return;
    }
    await this.pool.query('DELETE FROM "reminders" WHERE "taskId" = $1', [taskId]);
  }

  async clearAllReminders(userId?: string): Promise<void> {
    if (userId) {
      await this.pool.query('DELETE FROM "reminders" WHERE "userId" = $1', [userId]);
      return;
    }
    await this.pool.query('DELETE FROM "reminders"');
  }

  async importReminders(reminders: ReminderEntity[]): Promise<{ droppedReminderTaskLinks: number }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // One existence query for every distinct task id beats a per-reminder
      // round-trip (a restore can carry thousands of reminders and each insert
      // already costs one query).
      const { effectiveTaskIds, droppedReminderTaskLinkCount } = await resolveReminderTaskLinks(
        reminders,
        async (candidateTaskIds) => {
          const found = await client.query(
            'SELECT "id" FROM "tasks" WHERE "id" = ANY($1::text[])',
            [candidateTaskIds],
          );
          return new Set((found.rows as Array<{ id: string }>).map((row) => row.id));
        },
        'Postgres',
      );

      for (let index = 0; index < reminders.length; index++) {
        const reminder = reminders[index];
        await client.query(`
          INSERT INTO "reminders"("id", "userId", "taskId", "title", "description", "titleKey", "titleParams",
            "descriptionKey", "descriptionParams", "read", "persistent",
            "triggerDate", "offsetMinutes", "snoozeDurationMinutes", "originalTriggerDate", "state", "createdAt", "updatedAt")
          VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
          ON CONFLICT ("id") DO UPDATE SET
            "userId" = EXCLUDED."userId",
            "taskId" = EXCLUDED."taskId",
            "title" = EXCLUDED."title",
            "description" = EXCLUDED."description",
            "titleKey" = EXCLUDED."titleKey",
            "titleParams" = EXCLUDED."titleParams",
            "descriptionKey" = EXCLUDED."descriptionKey",
            "descriptionParams" = EXCLUDED."descriptionParams",
            "read" = EXCLUDED."read",
            "persistent" = EXCLUDED."persistent",
            "triggerDate" = EXCLUDED."triggerDate",
            "offsetMinutes" = EXCLUDED."offsetMinutes",
            "snoozeDurationMinutes" = EXCLUDED."snoozeDurationMinutes",
            "originalTriggerDate" = EXCLUDED."originalTriggerDate",
            "state" = EXCLUDED."state",
            "updatedAt" = EXCLUDED."updatedAt"
          WHERE "reminders"."userId" = EXCLUDED."userId"
        `, [
          reminder.id,
          reminder.userId,
          effectiveTaskIds[index],
          reminder.title,
          reminder.description ?? null,
          reminder.titleKey ?? null,
          reminder.titleParams ?? null,
          reminder.descriptionKey ?? null,
          reminder.descriptionParams ?? null,
          reminder.read,
          reminder.persistent,
          reminder.triggerDate ?? null,
          reminder.offsetMinutes ?? null,
          reminder.snoozeDurationMinutes ?? null,
          reminder.originalTriggerDate ?? null,
          reminder.state,
          reminder.createdAt,
          reminder.updatedAt,
        ]);
      }

      await client.query('COMMIT');
      return { droppedReminderTaskLinks: droppedReminderTaskLinkCount };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // Frameworks
  async getFrameworks(frameworkType?: string, scopeCircleIds?: string[]): Promise<FrameworkEntity[]> {
    let sql = 'SELECT * FROM "frameworks"';
    const params: (string | string[])[] = [];
    const conditions: string[] = [];
    if (frameworkType) {
      conditions.push(`"frameworkType" = $${params.length + 1}`);
      params.push(frameworkType);
    }
    if (scopeCircleIds && scopeCircleIds.length > 0) {
      conditions.push(`COALESCE("scopeCircleId", 'root') = ANY($${params.length + 1}::text[])`);
      params.push(Array.from(new Set(scopeCircleIds)));
    }
    if (conditions.length > 0) sql += ` WHERE ${conditions.join(' AND ')}`;
    sql += ' ORDER BY "createdAt" ASC';
    const result = await this.pool.query(sql, params);
    return result.rows.map((row: FrameworkDbRow) => this.mapFrameworkDbRowToEntity(row));
  }

  async getFrameworkById(id: string): Promise<FrameworkEntity | null> {
    const result = await this.pool.query('SELECT * FROM "frameworks" WHERE "id" = $1', [id]);
    if (result.rows.length === 0) return null;
    return this.mapFrameworkDbRowToEntity(result.rows[0]);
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

    await this.pool.query(`
      INSERT INTO "frameworks"("id", "name", "scopeCircleId", "frameworkType", "parentId", "categories", "createdAt", "updatedAt")
      VALUES($1, $2, $3, $4, $5, $6, $7, $8)
    `, [
      newFramework.id,
      newFramework.name,
      newFramework.scopeCircleId ?? 'root',
      newFramework.frameworkType,
      newFramework.parentId,
      JSON.stringify(newFramework.categories),
      newFramework.createdAt,
      newFramework.updatedAt,
    ]);

    return newFramework;
  }

  async updateFramework(id: string, patch: Partial<FrameworkEntity>): Promise<FrameworkEntity | null> {
    const current = await this.getFrameworkById(id);
    if (!current) return null;

    const updated = { ...current, ...patch, updatedAt: new Date().toISOString() };

    await this.pool.query(`
      UPDATE "frameworks" SET
        "name" = $1, "frameworkType" = $2, "parentId" = $3, "categories" = $4, "updatedAt" = $5
      WHERE "id" = $6
    `, [
      updated.name,
      updated.frameworkType,
      updated.parentId,
      JSON.stringify(updated.categories),
      updated.updatedAt,
      updated.id,
    ]);

    return updated;
  }

  async deleteFramework(id: string): Promise<void> {
    await this.pool.query('DELETE FROM "frameworks" WHERE "id" = $1', [id]);
  }

  async importFrameworks(frameworks: FrameworkEntity[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      for (const framework of frameworks) {
        await client.query(`
          INSERT INTO "frameworks"("id", "name", "scopeCircleId", "frameworkType", "parentId", "categories", "createdAt", "updatedAt")
          VALUES($1, $2, $3, $4, $5, $6, $7, $8)
          ON CONFLICT ("id") DO UPDATE SET
            "name" = EXCLUDED."name",
            "scopeCircleId" = EXCLUDED."scopeCircleId",
            "frameworkType" = EXCLUDED."frameworkType",
            "parentId" = EXCLUDED."parentId",
            "categories" = EXCLUDED."categories",
            "updatedAt" = EXCLUDED."updatedAt"
        `, [
          framework.id,
          framework.name,
          framework.scopeCircleId ?? 'root',
          framework.frameworkType,
          framework.parentId,
          JSON.stringify(framework.categories),
          framework.createdAt,
          framework.updatedAt,
        ]);
      }

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private mapFrameworkDbRowToEntity(row: FrameworkDbRow): FrameworkEntity {
    return {
      id: row.id,
      name: row.name,
      scopeCircleId: row.scopeCircleId ?? 'root',
      frameworkType: row.frameworkType as FrameworkType,
      parentId: row.parentId,
      categories: typeof row.categories === 'string' ? JSON.parse(row.categories) : (row.categories || []),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  // Votes
  async getVotes(opts?: { linkedTaskId?: string; ownerId?: string; kind?: VoteKind; scopeCircleIds?: string[] }): Promise<VoteEntity[]> {
    const conditions: string[] = [];
    const params: (string | string[] | null)[] = [];
    let paramIdx = 1;

    if (opts?.linkedTaskId) {
      conditions.push(`"linkedTaskId" = $${paramIdx++}`);
      params.push(opts.linkedTaskId);
    }
    if (opts?.ownerId) {
      conditions.push(`"ownerId" = $${paramIdx++}`);
      params.push(opts.ownerId);
    }
    if (opts?.kind) {
      conditions.push(`"config"->>'kind' = $${paramIdx++}`);
      params.push(opts.kind);
    }
    if (opts?.scopeCircleIds && opts.scopeCircleIds.length > 0) {
      conditions.push(`COALESCE("scopeCircleId", 'root') = ANY($${paramIdx++}::text[])`);
      params.push(Array.from(new Set(opts.scopeCircleIds)));
    }

    const whereClause = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
    const result = await this.pool.query(`SELECT * FROM "votes"${whereClause} ORDER BY "createdAt" DESC`, params);
    return result.rows.map((row: VoteDbRow) => this.mapVoteDbRowToEntity(row));
  }

  async getVotesByIds(ids: string[]): Promise<VoteEntity[]> {
    if (ids.length === 0) return [];
    // `= ANY` keeps this one query regardless of payload size, so an import
    // costs work proportional to the ids it names instead of a full scan.
    const result = await this.pool.query(
      'SELECT * FROM "votes" WHERE "id" = ANY($1::text[])',
      [Array.from(new Set(ids))],
    );
    return result.rows.map((row: VoteDbRow) => this.mapVoteDbRowToEntity(row));
  }

  async getPokerVotesAwaitingReveal(): Promise<VoteEntity[]> {
    const result = await this.pool.query(`
      SELECT * FROM "votes"
      WHERE "config"->>'mode' = 'POKER_PLANNING'
        AND "config"->>'phase' = 'OPEN'
        AND "config"->'poker'->>'revealAt' IS NOT NULL
        AND "config"->'poker'->>'revealedAt' IS NULL
    `);
    return result.rows.map((row: VoteDbRow) => this.mapVoteDbRowToEntity(row));
  }

  async getUnrevealedPokerVoteStates(): Promise<Array<Pick<VoteEntity, 'id' | 'config'>>> {
    // Only votes that still carry a response can leak an estimate into the
    // shared document, so the warm set is bounded to those instead of every
    // hidden poker vote ever created. The partial `idx_votes_poker_unrevealed`
    // index serves the predicate; the EXISTS probe uses idx_voteResponses_voteId.
    // Open rounds can still receive estimates, so they are always warmed.
    // Closed/finalized rounds only need the scrub as defense in depth for
    // clients that reconnect after a restart; bounding them to a recent window
    // keeps the startup scan from growing with the entire vote history.
    const result = await this.pool.query(
      `
      SELECT v."id", v."config" FROM "votes" v
      WHERE jsonb_typeof(v."config"->'poker') = 'object'
        AND v."config"->'poker'->>'revealedAt' IS NULL
        AND EXISTS (SELECT 1 FROM "voteResponses" r WHERE r."voteId" = v."id")
        AND (
          v."config"->>'phase' = 'OPEN'
          OR v."updatedAt" >= NOW() - make_interval(days => $1::int)
        )
    `,
      [POKER_BLIND_WARMUP_DAYS],
    );
    return result.rows.map((row: { id: string; config: unknown }) => ({
      id: row.id,
      config:
        typeof row.config === 'string' ? JSON.parse(row.config) : row.config,
    })) as Array<Pick<VoteEntity, 'id' | 'config'>>;
  }

  async getVoteById(id: string): Promise<VoteEntity | null> {
    const result = await this.pool.query('SELECT * FROM "votes" WHERE "id" = $1', [id]);
    if (result.rows.length === 0) return null;
    return this.mapVoteDbRowToEntity(result.rows[0]);
  }

  async getVoteBySlug(slug: string): Promise<VoteEntity | null> {
    const result = await this.pool.query('SELECT * FROM "votes" WHERE "slug" = $1', [slug]);
    if (result.rows.length === 0) return null;
    return this.mapVoteDbRowToEntity(result.rows[0]);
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

    await this.pool.query(`
      INSERT INTO "votes"("id", "slug", "title", "description", "ownerId", "proposals", "config", "outcome", "linkedTaskId", "scopeCircleId", "createdAt", "updatedAt")
      VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
    `, [
      newVote.id,
      newVote.slug,
      newVote.title,
      newVote.description ?? null,
      newVote.ownerId,
      JSON.stringify(newVote.proposals),
      JSON.stringify(newVote.config),
      newVote.outcome ? JSON.stringify(newVote.outcome) : null,
      newVote.linkedTaskId ?? null,
      newVote.scopeCircleId ?? 'root',
      newVote.createdAt,
      newVote.updatedAt,
    ]);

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

    await this.pool.query(`
      UPDATE "votes" SET
        "title" = $1, "description" = $2, "ownerId" = $3, "proposals" = $4,
        "config" = $5, "outcome" = $6, "linkedTaskId" = $7, "scopeCircleId" = $8, "updatedAt" = $9
      WHERE "id" = $10
    `, [
      updated.title,
      updated.description ?? null,
      updated.ownerId,
      JSON.stringify(updated.proposals),
      JSON.stringify(updated.config),
      updated.outcome ? JSON.stringify(updated.outcome) : null,
      updated.linkedTaskId ?? null,
      updated.scopeCircleId ?? 'root',
      updated.updatedAt,
      updated.id,
    ]);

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
    // round). Lock and re-check the row inside the transaction, then merge only
    // the poker fields so `phase` and every other key stay authoritative.
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query(
        'SELECT "config" FROM "votes" WHERE "id" = $1 FOR UPDATE',
        [id],
      );
      if (locked.rows.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }
      const rowConfig = locked.rows[0].config;
      const current =
        typeof rowConfig === 'string' ? JSON.parse(rowConfig) : rowConfig;
      if (!votePokerWriteGuardMatches(current, guard)) {
        await client.query('ROLLBACK');
        return null;
      }
      const nextConfig = {
        ...current,
        poker: { ...(current?.poker ?? {}), ...patch },
      };
      const result = await client.query(
        `UPDATE "votes" SET "config" = $1, "updatedAt" = $2 WHERE "id" = $3 RETURNING *`,
        [JSON.stringify(nextConfig), new Date().toISOString(), id],
      );
      if (result.rows.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }
      await client.query('COMMIT');
      return this.mapVoteDbRowToEntity(result.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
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

    await this.pool.query(`
      UPDATE "votes" SET "config" = $1, "outcome" = $2, "updatedAt" = $3 WHERE "id" = $4
    `, [
      JSON.stringify(updated.config),
      JSON.stringify(updated.outcome),
      updated.updatedAt,
      updated.id,
    ]);

    return updated;
  }

  async deleteVote(id: string): Promise<void> {
    await this.pool.query('DELETE FROM "votes" WHERE "id" = $1', [id]);
  }

  async resetVote(id: string): Promise<VoteEntity | null> {
    // Delegate so the child-table list and outcome reset live in one place; a
    // table added to resetVoteWithConfig is cleared here automatically. The
    // patch is applied inside the transaction, so this does not need a config
    // snapshot read here that a concurrent update could make stale.
    return this.resetVoteWithConfig(id, { phase: 'IDLE' });
  }

  async resetVoteWithConfig(
    id: string,
    configPatch: Partial<VoteEntity['config']>,
    guard?: VoteResetGuard,
  ): Promise<VoteEntity | null> {
    // The destructive reset and the config change share one transaction so a
    // poker round rollover cannot delete the responses and then fail to advance
    // the round (which would strand the vote with no way to retry).
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Always lock and re-read the row: the patch is merged onto the current
      // config inside the transaction, so an update to an unrelated key (or a
      // competing reset/rollover) that landed since the caller read the vote is
      // preserved instead of being reverted by a stale full-config snapshot.
      const locked = await client.query(
        'SELECT "config" FROM "votes" WHERE "id" = $1 FOR UPDATE',
        [id],
      );
      if (locked.rows.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }
      const rowConfig = locked.rows[0].config;
      const current =
        typeof rowConfig === 'string' ? JSON.parse(rowConfig) : rowConfig;
      if (guard && !voteResetGuardMatches(current, guard)) {
        // Re-check inside the lock: without this, two concurrent rollovers of
        // the same revealed round both pass their pre-read check, and the
        // second deletes the estimates already submitted for the new round.
        await client.query('ROLLBACK');
        return null;
      }
      const nextConfig = { ...(current ?? {}), ...configPatch };
      await client.query('DELETE FROM "voteResponses" WHERE "voteId" = $1', [id]);
      await client.query('DELETE FROM "voteRankingSubmissions" WHERE "voteId" = $1', [id]);
      await client.query('DELETE FROM "voteLoops" WHERE "voteId" = $1', [id]);
      const result = await client.query(
        `UPDATE "votes" SET "config" = $1, "outcome" = NULL, "updatedAt" = $2 WHERE "id" = $3 RETURNING *`,
        [JSON.stringify(nextConfig), new Date().toISOString(), id],
      );
      if (result.rows.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }
      await client.query('COMMIT');
      return this.mapVoteDbRowToEntity(result.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async importVotes(items: VoteEntity[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      for (const vote of items) {
        await client.query(`
          INSERT INTO "votes"("id", "slug", "title", "description", "ownerId", "proposals", "config", "outcome", "linkedTaskId", "scopeCircleId", "createdAt", "updatedAt")
          VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
          ON CONFLICT ("id") DO UPDATE SET
            "slug" = EXCLUDED."slug",
            "title" = EXCLUDED."title",
            "description" = EXCLUDED."description",
            "ownerId" = EXCLUDED."ownerId",
            "proposals" = EXCLUDED."proposals",
            "config" = EXCLUDED."config",
            "outcome" = EXCLUDED."outcome",
            "linkedTaskId" = EXCLUDED."linkedTaskId",
            "scopeCircleId" = EXCLUDED."scopeCircleId",
            "updatedAt" = EXCLUDED."updatedAt"
        `, [
          vote.id,
          vote.slug,
          vote.title,
          vote.description ?? null,
          vote.ownerId,
          JSON.stringify(vote.proposals),
          JSON.stringify(vote.config),
          vote.outcome ? JSON.stringify(vote.outcome) : null,
          vote.linkedTaskId ?? null,
          vote.scopeCircleId ?? 'root',
          vote.createdAt,
          vote.updatedAt,
        ]);
      }

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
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
      proposals: typeof row.proposals === 'string' ? JSON.parse(row.proposals) : (row.proposals || []),
      config: typeof row.config === 'string' ? JSON.parse(row.config) : (row.config || {}),
      outcome: row.outcome ? (typeof row.outcome === 'string' ? JSON.parse(row.outcome) : row.outcome) : undefined,
      linkedTaskId: row.linkedTaskId ?? undefined,
      scopeCircleId: row.scopeCircleId ?? 'root',
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  // Vote responses
  private mapVoteResponseRow(row: Record<string, unknown>): VoteResponseEntity {
    return {
      id: row.id as string,
      voteId: row.voteId as string,
      proposalId: row.proposalId as string | null,
      loopId: (row.loopId as string | null) ?? undefined,
      userId: row.userId as string | null,
      voterToken: row.voterToken as string,
      value: row.value as number,
      comment: (row.comment as string | null) ?? undefined,
      // `pg` parses TIMESTAMPTZ into a `Date`. Rows from this mapper feed the
      // shared Yjs map, where lib0 encodes a `Date` as `{}`, so they must carry
      // an ISO string exactly like `createVoteResponse` does.
      submittedAt: this.toIsoString(row.submittedAt) ?? '',
      attendeeData: this.parseJsonb(row.attendeeData),
    };
  }

  async getVoteResponses(voteId: string): Promise<VoteResponseEntity[]> {
    const result = await this.pool.query('SELECT * FROM "voteResponses" WHERE "voteId" = $1 ORDER BY "submittedAt" ASC', [voteId]);
    return result.rows.map((row: Record<string, unknown>) => this.mapVoteResponseRow(row));
  }

  async getVoteParticipantCoverage(
    voteId: string,
  ): Promise<Array<{ voterToken: string; proposalId: string | null }>> {
    const result = await this.pool.query(
      'SELECT "voterToken", "proposalId" FROM "voteResponses" WHERE "voteId" = $1',
      [voteId],
    );
    return result.rows.map((row: Record<string, unknown>) => ({
      voterToken: row.voterToken as string,
      proposalId: (row.proposalId as string | null) ?? null,
    }));
  }

  async getVoteResponsesForVoter(
    voteId: string,
    voterToken: string,
  ): Promise<VoteResponseEntity[]> {
    const result = await this.pool.query(
      'SELECT * FROM "voteResponses" WHERE "voteId" = $1 AND "voterToken" = $2 ORDER BY "submittedAt" ASC',
      [voteId, voterToken],
    );
    return result.rows.map((row: Record<string, unknown>) => this.mapVoteResponseRow(row));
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
    const result = await this.pool.query(`
      INSERT INTO "voteResponses"("id", "voteId", "proposalId", "loopId", "userId", "voterToken", "value", "comment", "submittedAt", "attendeeData")
      VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT ("voteId", "voterToken", (COALESCE("proposalId", '')), (COALESCE("loopId", '')))
        DO UPDATE SET
          "proposalId" = EXCLUDED."proposalId",
          "loopId" = EXCLUDED."loopId",
          "userId" = EXCLUDED."userId",
          "value" = EXCLUDED."value",
          "comment" = EXCLUDED."comment",
          "submittedAt" = EXCLUDED."submittedAt",
          "attendeeData" = EXCLUDED."attendeeData"
      RETURNING *
    `, [
      newResponse.id,
      newResponse.voteId,
      newResponse.proposalId,
      newResponse.loopId ?? null,
      newResponse.userId,
      newResponse.voterToken,
      newResponse.value,
      newResponse.comment ?? null,
      newResponse.submittedAt,
      newResponse.attendeeData ? JSON.stringify(newResponse.attendeeData) : null,
    ]);

    const row = result.rows[0] as Record<string, unknown> | undefined;
    if (!row) return newResponse;
    return {
      id: row.id as string,
      voteId: row.voteId as string,
      proposalId: row.proposalId as string | null,
      loopId: (row.loopId as string | null) ?? undefined,
      userId: row.userId as string | null,
      voterToken: row.voterToken as string,
      value: row.value as number,
      comment: (row.comment as string | null) ?? undefined,
      // `pg` parses TIMESTAMPTZ into a `Date`. This entity is written straight
      // into the shared Yjs map, where lib0 encodes a `Date` as `{}`, so it must
      // stay an ISO string here (same rule as the other vote mappings).
      submittedAt: this.toIsoString(row.submittedAt) ?? newResponse.submittedAt,
      attendeeData: this.parseJsonb(row.attendeeData),
    };
  }

  async deleteVoteResponsesForVoter(
    voteId: string,
    voterToken: string,
  ): Promise<string[]> {
    const result = await this.pool.query(
      `DELETE FROM "voteResponses"
       WHERE "voteId" = $1 AND "voterToken" = $2
       RETURNING "id"`,
      [voteId, voterToken],
    );
    return (result.rows as Array<{ id: string }>).map((row) => row.id);
  }

  async deleteVoteResponse(
    voteId: string,
    voterToken: string,
    proposalId: string | null,
    loopId: string | null = null,
  ): Promise<string[]> {
    const result = await this.pool.query(
      `DELETE FROM "voteResponses"
       WHERE "voteId" = $1
         AND "voterToken" = $2
         AND COALESCE("proposalId", '') = COALESCE($3, '')
         AND COALESCE("loopId", '') = COALESCE($4, '')
       RETURNING "id"`,
      [voteId, voterToken, proposalId, loopId],
    );
    return (result.rows as Array<{ id: string }>).map((row) => row.id);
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
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Serialize this voter's replacements across app instances. The
      // process-local write lock only covers one process; a rolling deploy or
      // two tabs landing on different instances would otherwise interleave a
      // read-modify-write of the same matrix. The lock releases at COMMIT/ROLLBACK.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [
        `voteResponse:${voteId}:${voterToken}`,
      ]);
      if (options?.rejectIfExisting && scopeProposalIds.length > 0) {
        // The lock is evaluated under the same advisory lock as the write, so
        // two concurrent first submissions cannot both pass a pre-read and
        // overwrite one another on a ballot that is supposed to be final.
        const existing = await client.query(
          `SELECT 1 FROM "voteResponses"
           WHERE "voteId" = $1
             AND "voterToken" = $2
             AND "proposalId" = ANY($3::text[])
           LIMIT 1`,
          [voteId, voterToken, scopeProposalIds],
        );
        if (existing.rows.length > 0) {
          await client.query('ROLLBACK');
          return { responses: [], removedIds: [], rejected: 'locked' };
        }
      }
      const submittedAt = new Date().toISOString();
      const responses: VoteResponseEntity[] = [];
      if (upserts.length > 0) {
        // One multi-row upsert instead of one INSERT per selected slot: a
        // 500-slot batch must not cost 500 sequential round trips while the
        // write lock is held. `RETURNING *` still yields the persisted ids so
        // an upsert replaces the voter's live Yjs entry rather than duplicating it.
        const inserted = await client.query(
          `INSERT INTO "voteResponses"("id", "voteId", "proposalId", "loopId", "userId", "voterToken", "value", "comment", "submittedAt", "attendeeData")
           SELECT entry."id", $1, entry."proposalId", NULL, entry."userId", $2, entry."value", entry."comment", entry."submittedAt"::timestamptz, entry."attendeeData"
           FROM unnest($3::text[], $4::text[], $5::int[], $6::text[], $7::text[], $8::text[], $9::jsonb[])
             AS entry("id", "proposalId", "value", "userId", "comment", "submittedAt", "attendeeData")
           ON CONFLICT ("voteId", "voterToken", (COALESCE("proposalId", '')), (COALESCE("loopId", '')))
             DO UPDATE SET
               "userId" = EXCLUDED."userId",
               "value" = EXCLUDED."value",
               "comment" = EXCLUDED."comment",
               "submittedAt" = EXCLUDED."submittedAt",
               "attendeeData" = EXCLUDED."attendeeData"
           RETURNING *`,
          [
            voteId,
            voterToken,
            upserts.map(() => crypto.randomUUID()),
            upserts.map((upsert) => upsert.proposalId),
            upserts.map((upsert) => upsert.value),
            upserts.map(() => null),
            upserts.map((upsert) => upsert.comment ?? null),
            upserts.map(() => submittedAt),
            upserts.map((upsert) =>
              upsert.attendeeData ? JSON.stringify(upsert.attendeeData) : null,
            ),
          ],
        );
        for (const row of inserted.rows as Array<Record<string, unknown>>) {
          responses.push(this.mapVoteResponseRow(row));
        }
      }
      let removedIds: string[] = [];
      if (scopeProposalIds.length > 0) {
        // Derive the delete set inside the transaction from the same snapshot
        // that holds the upserts: every in-scope row for this voter that is not
        // a canonical (loopId = null) row for a kept slot. The old code derived
        // it from a pre-BEGIN read, which let a concurrent request re-insert a
        // slot this one had cleared.
        const deleted = await client.query(
          `DELETE FROM "voteResponses"
           WHERE "voteId" = $1
             AND "voterToken" = $2
             AND "proposalId" = ANY($3::text[])
             AND NOT ("loopId" IS NULL AND "proposalId" = ANY($4::text[]))
           RETURNING "id"`,
          [voteId, voterToken, scopeProposalIds, upserts.map((upsert) => upsert.proposalId)],
        );
        removedIds = (deleted.rows as Array<{ id: string }>).map((row) => row.id);
      }
      await client.query('COMMIT');
      return { responses, removedIds };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async updateVoteResponsesComment(
    voteId: string,
    voterToken: string,
    comment: string | null,
  ): Promise<VoteResponseEntity[]> {
    const result = await this.pool.query(
      `UPDATE "voteResponses"
       SET "comment" = $1
       WHERE "voteId" = $2 AND "voterToken" = $3
       RETURNING *`,
      [comment, voteId, voterToken],
    );
    return result.rows.map((row: Record<string, unknown>) => this.mapVoteResponseRow(row));
  }

  async renameVoteResponsesForVoter(
    voteId: string,
    voterToken: string,
    displayName: string,
    options: { proposalId: string | null; visibility: 'hidden' | 'auto' },
  ): Promise<VoteResponseEntity[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Same per-voter lock as `replaceVoteResponsesForVoter`: the row set is
      // read under the lock, so an availability batch cannot delete a slot
      // between this read and the update, and the stale row cannot be re-added.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [
        `voteResponse:${voteId}:${voterToken}`,
      ]);
      // Loop-scoped rows are included: a CONSENT_LOOP participant's identity is
      // per voter across rounds, so filtering on `loopId IS NULL` made a rename
      // silently match nothing and return success.
      const selected = await client.query(
        `SELECT * FROM "voteResponses"
         WHERE "voteId" = $1
           AND "voterToken" = $2
           AND "proposalId" IS NOT NULL
           AND ($3::text IS NULL OR "proposalId" = $3)
         ORDER BY "submittedAt" ASC`,
        [voteId, voterToken, options.proposalId],
      );
      // Merge the new name into each row's stored attendeeData in memory, then
      // write every row with one UPDATE instead of one round trip per row: a
      // scheduling voter can own up to `maxSlots` (1000) slot rows, and this
      // runs inside the per-voter advisory lock and a pooled connection.
      const rowsToUpdate = (
        selected.rows as Array<Record<string, unknown>>
      ).map((raw) => {
        const row = this.mapVoteResponseRow(raw);
        const attendeeData = mergeAttendeeDisplayName(
          row.attendeeData,
          displayName,
          options.visibility,
        );
        return { id: row.id, attendeeData: JSON.stringify(attendeeData) };
      });
      const updated: VoteResponseEntity[] = [];
      if (rowsToUpdate.length > 0) {
        const persisted = await client.query(
          `UPDATE "voteResponses" AS r
           SET "attendeeData" = update_row."attendeeData"::jsonb
           FROM unnest($1::text[], $2::text[])
             AS update_row("id", "attendeeData")
           WHERE r."id" = update_row."id"
           RETURNING r.*`,
          [
            rowsToUpdate.map((row) => row.id),
            rowsToUpdate.map((row) => row.attendeeData),
          ],
        );
        for (const raw of persisted.rows as Array<Record<string, unknown>>) {
          updated.push(this.mapVoteResponseRow(raw));
        }
      }
      await client.query('COMMIT');
      return updated;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async importVoteResponses(items: VoteResponseEntity[]): Promise<void> {
    const restored = restoreVoteResponseTokens(items);
    const voteIds = Array.from(new Set(restored.map((item) => item.voteId)));
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // A backup is a full snapshot for the votes it contains. Replace their
      // existing responses so a re-import does not duplicate restored rows.
      if (voteIds.length > 0) {
        await client.query(
          'DELETE FROM "voteResponses" WHERE "voteId" = ANY($1)',
          [voteIds],
        );
      }
      for (const item of restored) {
        await client.query(`
          INSERT INTO "voteResponses"("id", "voteId", "proposalId", "loopId", "userId", "voterToken", "value", "comment", "submittedAt", "attendeeData")
          VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          ON CONFLICT ("voteId", "voterToken", (COALESCE("proposalId", '')), (COALESCE("loopId", '')))
            DO UPDATE SET
              "proposalId" = EXCLUDED."proposalId",
              "value" = EXCLUDED."value",
              "comment" = EXCLUDED."comment",
              "submittedAt" = EXCLUDED."submittedAt",
              "attendeeData" = EXCLUDED."attendeeData"
        `, [item.id, item.voteId, item.proposalId, item.loopId ?? null, item.userId, item.voterToken, item.value, item.comment ?? null, item.submittedAt, item.attendeeData ? JSON.stringify(item.attendeeData) : null]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private toIsoString(value: unknown): string | null {
    if (!value) return null;
    if (value instanceof Date) return value.toISOString();
    return String(value);
  }

  private parseJsonb(value: unknown): VoteResponseEntity['attendeeData'] {
    if (!value) return undefined;
    if (typeof value === 'string') {
      try {
        return JSON.parse(value) as VoteResponseEntity['attendeeData'];
      } catch {
        return undefined;
      }
    }
    return value as VoteResponseEntity['attendeeData'];
  }

  // Comparative prioritization ballots
  private mapVoteRankingSubmissionRow(
    row: Record<string, unknown>,
  ): VoteRankingSubmission {
    return {
      id: row.id as string,
      voteId: row.voteId as string,
      voterToken: row.voterToken as string,
      userId: (row.userId as string | null) ?? null,
      displayName: (row.displayName as string | null) ?? null,
      draft: (row.draftPayload as VoteRankingSubmission['draft']) ?? null,
      submitted: (row.submittedPayload as VoteRankingSubmission['submitted']) ?? null,
      draftUpdatedAt: this.toIsoString(row.draftUpdatedAt),
      submittedAt: this.toIsoString(row.submittedAt),
      lastSeenAt: this.toIsoString(row.lastSeenAt) ?? new Date().toISOString(),
    };
  }

  async getVoteRankingSubmissions(voteId: string): Promise<VoteRankingSubmission[]> {
    const result = await this.pool.query(
      'SELECT * FROM "voteRankingSubmissions" WHERE "voteId" = $1 ORDER BY "lastSeenAt" DESC',
      [voteId],
    );
    return result.rows.map((row: Record<string, unknown>) =>
      this.mapVoteRankingSubmissionRow(row),
    );
  }

  async getVoteRankingSubmission(voteId: string, voterToken: string): Promise<VoteRankingSubmission | null> {
    const result = await this.pool.query(
      'SELECT * FROM "voteRankingSubmissions" WHERE "voteId" = $1 AND "voterToken" = $2',
      [voteId, voterToken],
    );
    if (result.rows.length === 0) return null;
    return this.mapVoteRankingSubmissionRow(result.rows[0] as Record<string, unknown>);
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
    // Write only the fields the patch actually carries. A read-then-write-all
    // merge is not safe with concurrent writers: an `in_progress` autosave that
    // read the row before a concurrent submit committed would rewrite
    // `submittedPayload` back to null, silently erasing the ballot. It also
    // forced every draft autosave to re-read and re-serialize the (potentially
    // huge) submitted payload. A single atomic upsert that only touches present
    // fields fixes both and `RETURNING *` gives the merged row back.
    const now = new Date().toISOString();
    const setClauses: string[] = [];
    if (patch.userId !== undefined) setClauses.push('"userId" = EXCLUDED."userId"');
    if (patch.displayName !== undefined) setClauses.push('"displayName" = EXCLUDED."displayName"');
    if (patch.draft !== undefined) setClauses.push('"draftPayload" = EXCLUDED."draftPayload"');
    if (patch.submitted !== undefined) setClauses.push('"submittedPayload" = EXCLUDED."submittedPayload"');
    if (patch.draftUpdatedAt !== undefined) setClauses.push('"draftUpdatedAt" = EXCLUDED."draftUpdatedAt"');
    if (patch.submittedAt !== undefined) setClauses.push('"submittedAt" = EXCLUDED."submittedAt"');
    setClauses.push('"lastSeenAt" = EXCLUDED."lastSeenAt"');

    const result = await this.pool.query(`
      INSERT INTO "voteRankingSubmissions"(
        "id", "voteId", "voterToken", "userId", "displayName",
        "draftPayload", "submittedPayload", "draftUpdatedAt", "submittedAt", "lastSeenAt"
      ) VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT("voteId", "voterToken") DO UPDATE SET ${setClauses.join(', ')}
      RETURNING *
    `, [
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
    ]);
    return this.mapVoteRankingSubmissionRow(result.rows[0] as Record<string, unknown>);
  }

  async deleteVoteRankingSubmission(voteId: string, voterToken: string): Promise<void> {
    await this.pool.query(
      'DELETE FROM "voteRankingSubmissions" WHERE "voteId" = $1 AND "voterToken" = $2',
      [voteId, voterToken],
    );
  }

  async renameVoteRankingSubmissionForVoter(
    voteId: string,
    voterToken: string,
    displayName: string,
  ): Promise<boolean> {
    // One column, one row: no need to read/re-serialize the (potentially huge)
    // ballot payloads just to rename the participant.
    const result = await this.pool.query(
      'UPDATE "voteRankingSubmissions" SET "displayName" = $1 WHERE "voteId" = $2 AND "voterToken" = $3',
      [displayName, voteId, voterToken],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async getVoteRankingSubmittedBallots(voteId: string): Promise<VoteRankingSubmission[]> {
    const result = await this.pool.query(`
      SELECT "id", "voteId", "voterToken", "userId", "displayName",
             "submittedPayload", "draftUpdatedAt", "submittedAt", "lastSeenAt"
      FROM "voteRankingSubmissions"
      WHERE "voteId" = $1 AND "submittedPayload" IS NOT NULL
      ORDER BY "lastSeenAt" DESC
    `, [voteId]);
    return result.rows.map((row: Record<string, unknown>) =>
      this.mapVoteRankingSubmissionRow({ ...row, draftPayload: null }),
    );
  }

  async countVoteRankingSubmittedBallots(voteId: string): Promise<number> {
    const result = await this.pool.query(
      'SELECT COUNT(*)::int AS "count" FROM "voteRankingSubmissions" WHERE "voteId" = $1 AND "submittedPayload" IS NOT NULL',
      [voteId],
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  async countVoteRankingParticipants(voteId: string): Promise<number> {
    const result = await this.pool.query(
      'SELECT COUNT(*)::int AS "count" FROM "voteRankingSubmissions" WHERE "voteId" = $1',
      [voteId],
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  async getVoteRankingParticipationStats(voteId: string): Promise<BallotParticipationStat[]> {
    const result = await this.pool.query(`
      SELECT
        "voterToken",
        "displayName",
        CASE WHEN "draftPayload" IS NULL THEN false ELSE true END AS "hasDraft",
        CASE WHEN "submittedPayload" IS NULL THEN false ELSE true END AS "hasSubmitted",
        -- Guard every numeric cast with jsonb_typeof: a malformed historical row
        -- (stored before import validation existed) must degrade to null instead
        -- of failing the whole participation poll with a cast error.
        CASE WHEN jsonb_typeof("draftPayload" -> 'coverage' -> 'percent') = 'number'
          THEN ("draftPayload" -> 'coverage' ->> 'percent')::double precision END AS "draftCoveragePercent",
        CASE WHEN jsonb_typeof("draftPayload" -> 'confidencePercent') = 'number'
          THEN ("draftPayload" ->> 'confidencePercent')::double precision END AS "draftConfidencePercent",
        CASE WHEN jsonb_typeof("submittedPayload" -> 'coverage' -> 'percent') = 'number'
          THEN ("submittedPayload" -> 'coverage' ->> 'percent')::double precision END AS "submittedCoveragePercent",
        CASE WHEN jsonb_typeof("submittedPayload" -> 'confidencePercent') = 'number'
          THEN ("submittedPayload" ->> 'confidencePercent')::double precision END AS "submittedConfidencePercent",
        "draftUpdatedAt",
        "submittedAt",
        "lastSeenAt"
      FROM "voteRankingSubmissions"
      WHERE "voteId" = $1
      ORDER BY "lastSeenAt" DESC
    `, [voteId]);
    return result.rows.map((row: Record<string, unknown>) => ({
      voterToken: row.voterToken as string,
      displayName: (row.displayName as string | null) ?? null,
      hasDraft: Boolean(row.hasDraft),
      hasSubmitted: Boolean(row.hasSubmitted),
      draftCoveragePercent: typeof row.draftCoveragePercent === 'number' ? row.draftCoveragePercent : null,
      draftConfidencePercent: typeof row.draftConfidencePercent === 'number' ? row.draftConfidencePercent : null,
      submittedCoveragePercent: typeof row.submittedCoveragePercent === 'number' ? row.submittedCoveragePercent : null,
      submittedConfidencePercent: typeof row.submittedConfidencePercent === 'number' ? row.submittedConfidencePercent : null,
      draftUpdatedAt: this.toIsoString(row.draftUpdatedAt),
      submittedAt: this.toIsoString(row.submittedAt),
      lastSeenAt: this.toIsoString(row.lastSeenAt) ?? new Date().toISOString(),
    }));
  }

  async hasVoteRankingSubmissionIdentities(voteId: string): Promise<boolean> {
    const result = await this.pool.query(`
      SELECT EXISTS (
        SELECT 1 FROM "voteRankingSubmissions"
        WHERE "voteId" = $1 AND ("userId" IS NOT NULL OR "displayName" IS NOT NULL)
      ) AS "present"
    `, [voteId]);
    return Boolean(result.rows[0]?.present);
  }

  async scrubVoteRankingSubmissionIdentities(voteId: string): Promise<void> {
    await this.pool.query(`
      UPDATE "voteRankingSubmissions"
      SET "userId" = NULL, "displayName" = NULL
      WHERE "voteId" = $1 AND ("userId" IS NOT NULL OR "displayName" IS NOT NULL)
    `, [voteId]);
  }

  async importVoteRankingSubmissions(
    items: VoteRankingSubmission[],
    replaceVoteIds?: string[],
  ): Promise<void> {
    // Column list and conflict handling are shared by the sequential and batched
    // branches below so the two cannot drift apart.
    const columns = `"id", "voteId", "voterToken", "userId", "displayName",
              "draftPayload", "submittedPayload", "draftUpdatedAt", "submittedAt", "lastSeenAt"`;
    const conflictClause = `ON CONFLICT ("id") DO UPDATE SET
              "userId" = EXCLUDED."userId",
              "displayName" = EXCLUDED."displayName",
              -- Backups never carry in-progress drafts (they are live
              -- participation data), so a restore must not clear a stored draft
              -- it could not contain.
              "draftPayload" = COALESCE(EXCLUDED."draftPayload", "voteRankingSubmissions"."draftPayload"),
              "submittedPayload" = EXCLUDED."submittedPayload",
              -- Keep the preserved draft and its timestamp paired. The backup
              -- withholds the draft payload but still carries its draftUpdatedAt
              -- column; overwriting the timestamp would make a newer local draft
              -- look older than the restored submission and flip the participant
              -- back to "submitted".
              "draftUpdatedAt" = CASE
                WHEN EXCLUDED."draftPayload" IS NULL THEN "voteRankingSubmissions"."draftUpdatedAt"
                ELSE EXCLUDED."draftUpdatedAt"
              END,
              "submittedAt" = EXCLUDED."submittedAt",
              "lastSeenAt" = EXCLUDED."lastSeenAt"
            -- A preserved id must never overwrite a row that belongs to another vote.
            WHERE "voteRankingSubmissions"."voteId" = EXCLUDED."voteId"`;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Restores must replace, not merge: rows absent from the backup must stop
      // feeding aggregation. Rows that only hold an in-progress draft are kept,
      // because the redacted backup cannot carry drafts and deleting them would
      // be unrecoverable data loss; their submitted payload is cleared instead
      // (a restored row re-adds it) and the draft columns survive the upsert via
      // COALESCE. A non-empty id list scopes the change; an empty list is a
      // no-op so a stray empty payload can never wipe ballots for unrelated votes.
      if (replaceVoteIds && replaceVoteIds.length > 0) {
        await client.query(
          `UPDATE "voteRankingSubmissions"
           SET "submittedPayload" = NULL, "submittedAt" = NULL
           WHERE "voteId" = ANY($1::text[]) AND "draftPayload" IS NOT NULL`,
          [replaceVoteIds],
        );
        await client.query(
          'DELETE FROM "voteRankingSubmissions" WHERE "voteId" = ANY($1::text[]) AND "draftPayload" IS NULL',
          [replaceVoteIds],
        );
      }
      const hasParticipantTokens = items.some((item) => Boolean(item.voterToken));
      if (hasParticipantTokens) {
        // Rows that carry a participant credential need the existing
        // delete-then-insert last-wins semantics, so keep them sequential.
        for (const item of items) {
          const voterToken = item.voterToken || crypto.randomUUID();
          // A preserved `id` can collide with the primary key on re-import
          // (exports redact voterToken, so the composite conflict target no
          // longer matches). Drop a row that already holds the same participant
          // token under another id so the insert cannot violate the unique key.
          if (item.voterToken) {
            await client.query(
              'DELETE FROM "voteRankingSubmissions" WHERE "voteId" = $1 AND "voterToken" = $2 AND "id" <> $3',
              [item.voteId, item.voterToken, item.id],
            );
          }
          await client.query(`
            INSERT INTO "voteRankingSubmissions"(${columns})
            VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            ${conflictClause}
          `, [
            item.id,
            item.voteId,
            voterToken,
            item.userId,
            item.displayName,
            item.draft ? JSON.stringify(item.draft) : null,
            item.submitted ? JSON.stringify(item.submitted) : null,
            item.draftUpdatedAt,
            item.submittedAt,
            item.lastSeenAt,
          ]);
        }
      } else {
        // Export/restore path: the participant credential is redacted, so every
        // row gets a fresh random token and no unique-key conflicts are
        // possible. Batch the inserts instead of one round trip per ballot.
        const chunkSize = 500;
        for (let start = 0; start < items.length; start += chunkSize) {
          const chunk = items.slice(start, start + chunkSize);
          const params: unknown[] = [];
          const tuples: string[] = [];
          for (const item of chunk) {
            const offset = params.length;
            tuples.push(
              `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, ` +
              `$${offset + 6}, $${offset + 7}, $${offset + 8}, $${offset + 9}, $${offset + 10})`,
            );
            params.push(
              item.id,
              item.voteId,
              // Exports redact the participant credential; reissue one on restore.
              crypto.randomUUID(),
              item.userId,
              item.displayName,
              item.draft ? JSON.stringify(item.draft) : null,
              item.submitted ? JSON.stringify(item.submitted) : null,
              item.draftUpdatedAt,
              item.submittedAt,
              item.lastSeenAt,
            );
          }
          await client.query(`
            INSERT INTO "voteRankingSubmissions"(${columns})
            VALUES ${tuples.join(', ')}
            ${conflictClause}
          `, params);
        }
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // Vote loops (CONSENT_LOOP)
  async getVoteLoops(voteId: string): Promise<VoteLoop[]> {
    const result = await this.pool.query('SELECT * FROM "voteLoops" WHERE "voteId" = $1 ORDER BY "proposalId" ASC, "roundNumber" ASC', [voteId]);
    return result.rows.map((row: Record<string, unknown>) => ({
      id: row.id as string,
      voteId: row.voteId as string,
      proposalId: row.proposalId as string,
      roundNumber: row.roundNumber as number,
      proposalContent: row.proposalContent as string,
      openedAt: row.openedAt as string,
      closedAt: (row.closedAt as string | null) ?? undefined,
      openedByUserId: row.openedByUserId as string,
    }));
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

    await this.pool.query(`
      INSERT INTO "voteLoops"("id", "voteId", "proposalId", "roundNumber", "proposalContent", "openedAt", "closedAt", "openedByUserId")
      VALUES($1, $2, $3, $4, $5, $6, $7, $8)
    `, [newLoop.id, newLoop.voteId, newLoop.proposalId, newLoop.roundNumber, newLoop.proposalContent, newLoop.openedAt, newLoop.closedAt ?? null, newLoop.openedByUserId]);

    return newLoop;
  }

  async updateVoteLoop(loopId: string, patch: Partial<VoteLoop>): Promise<VoteLoop | null> {
    const result = await this.pool.query('SELECT * FROM "voteLoops" WHERE "id" = $1', [loopId]);
    if (result.rows.length === 0) return null;
    const current = result.rows[0];

    const updated = { ...current, ...patch };
    await this.pool.query(`
      UPDATE "voteLoops" SET "proposalContent" = $1, "closedAt" = $2 WHERE "id" = $3
    `, [updated.proposalContent, updated.closedAt ?? null, loopId]);

    return updated;
  }

  async closeVoteLoop(loopId: string): Promise<VoteLoop | null> {
    const result = await this.pool.query('SELECT * FROM "voteLoops" WHERE "id" = $1', [loopId]);
    if (result.rows.length === 0) return null;

    const closedAt = new Date().toISOString();
    await this.pool.query(`
      UPDATE "voteLoops" SET "closedAt" = $1 WHERE "id" = $2
    `, [closedAt, loopId]);

    const updatedResult = await this.pool.query('SELECT * FROM "voteLoops" WHERE "id" = $1', [loopId]);
    return updatedResult.rows[0];
  }

  async importVoteLoops(items: VoteLoop[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const item of items) {
        await client.query(`
          INSERT INTO "voteLoops"("id", "voteId", "proposalId", "roundNumber", "proposalContent", "openedAt", "closedAt", "openedByUserId")
          VALUES($1, $2, $3, $4, $5, $6, $7, $8)
          ON CONFLICT ("voteId", "proposalId", "roundNumber") DO UPDATE SET
            "proposalContent" = EXCLUDED."proposalContent",
            "closedAt" = EXCLUDED."closedAt"
        `, [item.id, item.voteId, item.proposalId, item.roundNumber, item.proposalContent, item.openedAt, item.closedAt ?? null, item.openedByUserId]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // Vote moderators
  async getVoteModerators(voteId: string): Promise<VoteModerator[]> {
    const result = await this.pool.query('SELECT * FROM "voteModerators" WHERE "voteId" = $1 AND "active" = TRUE ORDER BY "addedAt" ASC', [voteId]);
    return result.rows.map((row: Record<string, unknown>) => ({
      id: row.id as string,
      voteId: row.voteId as string,
      userId: (row.userId as string | null) ?? undefined,
      displayName: row.displayName as string,
      email: (row.email as string | null) ?? undefined,
      token: row.token as string,
      addedByUserId: row.addedByUserId as string,
      addedAt: row.addedAt as string,
      active: row.active as boolean,
      lastSeenAt: (row.lastSeenAt as string | null) ?? undefined,
    }));
  }

  async addVoteModerator(voteId: string, input: { displayName: string; email?: string; addedByUserId: string }): Promise<VoteModerator> {
    const token = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    await this.pool.query(`
      INSERT INTO "voteModerators"("id", "voteId", "userId", "displayName", "email", "token", "addedByUserId", "addedAt", "active")
      VALUES($1, $2, $3, $4, $5, $6, $7, $8, TRUE)
    `, [id, voteId, null, input.displayName, input.email ?? null, token, input.addedByUserId, now]);

    return {
      id,
      voteId,
      displayName: input.displayName,
      email: input.email,
      token,
      addedByUserId: input.addedByUserId,
      addedAt: now,
      active: true,
    };
  }

  async revokeVoteModerator(moderatorId: string): Promise<void> {
    await this.pool.query('UPDATE "voteModerators" SET "active" = FALSE WHERE "id" = $1', [moderatorId]);
  }

  async verifyVoteModeratorToken(token: string): Promise<{ vote: VoteEntity; moderator: VoteModerator } | null> {
    const result = await this.pool.query('SELECT * FROM "voteModerators" WHERE "token" = $1 AND "active" = TRUE', [token]);
    if (result.rows.length === 0) return null;

    const row = result.rows[0];
    const moderator: VoteModerator = {
      id: row.id,
      voteId: row.voteId,
      userId: row.userId ?? undefined,
      displayName: row.displayName,
      email: row.email ?? undefined,
      token: row.token,
      addedByUserId: row.addedByUserId,
      addedAt: row.addedAt,
      active: row.active,
      lastSeenAt: row.lastSeenAt ?? undefined,
    };

    const vote = await this.getVoteById(moderator.voteId);
    if (!vote) return null;
    return { vote, moderator };
  }

  async resolveVoteModeratorToken(token: string): Promise<{ vote: VoteEntity; moderator: VoteModerator } | null> {
    const resolved = await this.verifyVoteModeratorToken(token);
    if (!resolved) return null;
    await this.pool.query('UPDATE "voteModerators" SET "lastSeenAt" = $1 WHERE "id" = $2', [new Date().toISOString(), resolved.moderator.id]);
    return resolved;
  }

  async importVoteModerators(items: VoteModerator[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const item of items) {
        await client.query(`
          INSERT INTO "voteModerators"("id", "voteId", "userId", "displayName", "email", "token", "addedByUserId", "addedAt", "active", "lastSeenAt")
          VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          ON CONFLICT ("token") DO UPDATE SET
            "displayName" = EXCLUDED."displayName",
            "active" = EXCLUDED."active"
        `, [item.id, item.voteId, item.userId ?? null, item.displayName, item.email ?? null, item.token, item.addedByUserId, item.addedAt, item.active, item.lastSeenAt ?? null]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private mapTaskDbRowToEntity(row: TaskDbRow): TaskEntity {
    return {
      ...row,
      timer: row.timer ? [row.timer as unknown as { startTime: number; endTime: number }] : [],
      children: [],
      updatedAt: row.updatedAt ?? undefined,
    };
  }

  private mapUserSettingsDbRowToEntity(row: UserSettingsDbRow): UserSettingsEntity {
    return {
      ...row,
      monthlyBalances: row.monthlyBalances as unknown as Record<string, MonthlyBalanceData> | undefined,
      weekStartDay: row.weekStartDay as 0 | 1 | undefined,
      defaultPlanView: row.defaultPlanView as 'week' | 'month' | undefined,
      plannerDefault: Boolean(row.plannerDefault),
      preferredWorkingDays: row.preferredWorkingDays || undefined,
      trigram: row.trigram || undefined,
      pomodoroConfig: row.pomodoroConfig ? (typeof row.pomodoroConfig === 'string' ? JSON.parse(row.pomodoroConfig) : row.pomodoroConfig) : undefined,
      focusModeConfig: row.focusModeConfig ? (typeof row.focusModeConfig === 'string' ? JSON.parse(row.focusModeConfig) : row.focusModeConfig) : undefined,
      travelerConfig: row.travelerConfig ? (typeof row.travelerConfig === 'string' ? JSON.parse(row.travelerConfig) : row.travelerConfig) : undefined,
      nonActionPeriodHours: row.nonActionPeriodHours ?? undefined,
      drivingMetricsReports: row.drivingMetricsReports
        ? (typeof row.drivingMetricsReports === 'string'
            ? JSON.parse(row.drivingMetricsReports)
            : row.drivingMetricsReports)
        : [],
      archived: Boolean(row.archived),
      hasSeenProductTour: Boolean(row.hasSeenProductTour),
      productTourVersion: row.productTourVersion ?? 0,
      oidcSub: row.oidcSub ?? null,
      oidcIssuer: row.oidcIssuer ?? null,
      email: row.email ?? null,
      emailVerified: Boolean(row.emailVerified),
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
      assignments: row.assignments ? (typeof row.assignments === 'string' ? JSON.parse(row.assignments) : row.assignments) : undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapReminderRowToEntity(row: ReminderDbRow): ReminderEntity {
    return {
      id: row.id,
      userId: row.userId,
      taskId: row.taskId ?? undefined,
      title: row.title,
      description: row.description ?? undefined,
      titleKey: row.titleKey ?? undefined,
      titleParams: row.titleParams ?? undefined,
      descriptionKey: row.descriptionKey ?? undefined,
      descriptionParams: row.descriptionParams ?? undefined,
      read: row.read,
      persistent: row.persistent,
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
    let paramIndex = 1;

    if (userId) {
      conditions.push(`"userId" = $${paramIndex++}`);
      params.push(userId);
    }
    if (since) {
      conditions.push(`"startTime" >= $${paramIndex++}`);
      params.push(since);
    }

    const whereClause = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
    const result = await this.pool.query(`SELECT * FROM "pomodoroSessions"${whereClause} ORDER BY "startTime" DESC`, params);

    return result.rows.map(row => ({
      id: row.id,
      taskId: row.taskId ?? undefined,
      userId: row.userId,
      startTime: Number(row.startTime),
      endTime: Number(row.endTime),
      phase: row.phase,
      duration: Number(row.duration),
      completed: row.completed === true || row.completed === 1,
      ...(row.multiplier != null && Number(row.multiplier) > 1 ? { multiplier: Number(row.multiplier) as 2 | 3 } : {}),
    }));
  }

  async createPomodoroSession(session: PomodoroSession): Promise<PomodoroSession & { warnings?: string[] }> {
    let taskId = session.taskId ?? null;
    const warnings: string[] = [];
    if (taskId !== null) {
      const res = await this.pool.query('SELECT "id" FROM "tasks" WHERE "id" = $1', [taskId]);
      if (res.rowCount === 0) {
        taskId = null;
        warnings.push(`taskId "${session.taskId}" does not exist; session saved without task link`);
      }
    }
    await this.pool.query(`
      INSERT INTO "pomodoroSessions" ("id", "taskId", "userId", "startTime", "endTime", "phase", "duration", "completed", "multiplier")
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT ("id") DO UPDATE SET
        "taskId" = EXCLUDED."taskId",
        "userId" = EXCLUDED."userId",
        "startTime" = EXCLUDED."startTime",
        "endTime" = EXCLUDED."endTime",
        "phase" = EXCLUDED."phase",
        "duration" = EXCLUDED."duration",
        "completed" = EXCLUDED."completed",
        "multiplier" = EXCLUDED."multiplier"
      WHERE "pomodoroSessions"."userId" = EXCLUDED."userId"
    `, [
      session.id,
      taskId,
      session.userId,
      session.startTime,
      session.endTime,
      session.phase,
      session.duration,
      session.completed,
      session.multiplier ?? 1,
    ]);
    const result: PomodoroSession & { warnings?: string[] } = { ...session, taskId: taskId ?? undefined };
    if (warnings.length > 0) result.warnings = warnings;
    return result;
  }

  async deletePomodoroSession(id: string, userId?: string): Promise<number> {
    // When a userId is supplied the delete is scoped to that owner, so a
    // non-manager route can enforce ownership with one statement instead of
    // reading the caller's whole history. The affected-row count is returned as
    // the authorization result.
    const result = userId
      ? await this.pool.query('DELETE FROM "pomodoroSessions" WHERE "id" = $1 AND "userId" = $2', [id, userId])
      : await this.pool.query('DELETE FROM "pomodoroSessions" WHERE "id" = $1', [id]);
    return result.rowCount ?? 0;
  }

  async importPomodoroSessions(sessions: PomodoroSession[]): Promise<void> {
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const session of sessions) {
        await client.query(`
          INSERT INTO "pomodoroSessions" ("id", "taskId", "userId", "startTime", "endTime", "phase", "duration", "completed", "multiplier")
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          ON CONFLICT ("id") DO UPDATE SET
            "taskId" = EXCLUDED."taskId",
            "userId" = EXCLUDED."userId",
            "startTime" = EXCLUDED."startTime",
            "endTime" = EXCLUDED."endTime",
            "phase" = EXCLUDED."phase",
            "duration" = EXCLUDED."duration",
            "completed" = EXCLUDED."completed",
            "multiplier" = EXCLUDED."multiplier"
          WHERE "pomodoroSessions"."userId" = EXCLUDED."userId"
        `, [
          session.id,
          session.taskId ?? null,
          session.userId,
          session.startTime,
          session.endTime,
          session.phase,
          session.duration,
          session.completed,
          session.multiplier ?? 1,
        ]);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async clearAllPomodoroSessions(): Promise<void> {
    await this.pool.query('DELETE FROM "pomodoroSessions"');
  }

  async deletePomodoroSessionsByUser(userId: string): Promise<void> {
    await this.pool.query('DELETE FROM "pomodoroSessions" WHERE "userId" = $1', [userId]);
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
      const result = await this.pool.query(`SELECT 1 FROM "${table}" LIMIT 1`);
      if ((result.rowCount ?? 0) > 0) return true;
    }
    return false;
  }

  async clearAllData(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Drop all tables for full schema reset
      await client.query('DROP TABLE IF EXISTS "tasks" CASCADE');
      await client.query('DROP TABLE IF EXISTS "userSettings" CASCADE');
      await client.query('DROP TABLE IF EXISTS "appSettings" CASCADE');
      await client.query('DROP TABLE IF EXISTS "qolSurvey" CASCADE');
      await client.query('DROP TABLE IF EXISTS "filters" CASCADE');
      await client.query('DROP TABLE IF EXISTS "fertilizationBoard" CASCADE');
      await client.query('DROP TABLE IF EXISTS "dreamBoard" CASCADE');
      await client.query('DROP TABLE IF EXISTS "boardSnapshots" CASCADE');
      await client.query('DROP TABLE IF EXISTS "salaryBoard" CASCADE');
      await client.query('DROP TABLE IF EXISTS "sprintState" CASCADE');
      await client.query('DROP TABLE IF EXISTS "sprintStateScoped" CASCADE');
      await client.query('DROP TABLE IF EXISTS "legacyScopeMigrations" CASCADE');
      await client.query('DROP TABLE IF EXISTS "sprintWellbeing" CASCADE');
      await client.query('DROP TABLE IF EXISTS "sprintRetroContribution" CASCADE');
      await client.query('DROP TABLE IF EXISTS "circles" CASCADE');
      await client.query('DROP TABLE IF EXISTS "reminders" CASCADE');
      await client.query('DROP TABLE IF EXISTS "frameworks" CASCADE');
      await client.query('DROP TABLE IF EXISTS "votes" CASCADE');
      await client.query('DROP TABLE IF EXISTS "voteResponses" CASCADE');
      await client.query('DROP TABLE IF EXISTS "voteRankingSubmissions" CASCADE');
      await client.query('DROP TABLE IF EXISTS "voteLoops" CASCADE');
      await client.query('DROP TABLE IF EXISTS "voteModerators" CASCADE');
await client.query('DROP TABLE IF EXISTS "pomodoroSessions" CASCADE');
      await client.query('DROP TABLE IF EXISTS "accessGrants" CASCADE');
      await client.query('DROP TABLE IF EXISTS "sessions" CASCADE');
      await client.query('DROP TABLE IF EXISTS "accessRoles" CASCADE');

      // Drop legacy tables if they exist
      await client.query('DROP TABLE IF EXISTS tasks CASCADE');
      await client.query('DROP TABLE IF EXISTS user_settings CASCADE');
      await client.query('DROP TABLE IF EXISTS app_settings CASCADE');
      await client.query('DROP TABLE IF EXISTS qol_survey CASCADE');
      await client.query('DROP TABLE IF EXISTS filters CASCADE');
      await client.query('DROP TABLE IF EXISTS fertilization_board CASCADE');
      await client.query('DROP TABLE IF EXISTS dream_board CASCADE');
      await client.query('DROP TABLE IF EXISTS celebration_board CASCADE');

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    // Re-initialize OUTSIDE the transaction to avoid auto-commit conflicts
    // (this will recreate tables with the new schema and run migrations)
    await this.initialize();
  }
}