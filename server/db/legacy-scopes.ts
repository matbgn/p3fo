/**
 * Legacy-scope migration table sets, shared by the Postgres and SQLite clients.
 *
 * Both migrations rewrite the same tables from the legacy `'root'` sentinel to
 * the real workspace root id. Keeping the table lists (and the batch size) in
 * one module stops the two clients from drifting on which tables a migration
 * touches — a drift that would silently leave one backend with un-migrated rows.
 */

/** Tables whose rows are rewritten from `'root'` to the real root id. */
export const LEGACY_SCOPED_TABLES = ['tasks', 'votes', 'frameworks', 'boardSnapshots'] as const;

/** One-row-per-scope tables checked for a stranded legacy `'root'` row. */
export const LEGACY_ONE_ROW_TABLES = [
  'sprintStateScoped',
  'fertilizationBoard',
  'dreamBoard',
  'salaryBoard',
] as const;

/** One-row-per-scope board tables renamed from `'root'` when the destination is free. */
export const LEGACY_BOARD_TABLES = [
  'fertilizationBoard',
  'dreamBoard',
  'salaryBoard',
] as const;

/**
 * Rows rewritten per transaction while migrating a large table, so one UPDATE
 * does not hold every row lock (Postgres) or block the event loop for the whole
 * table (SQLite).
 */
export const LEGACY_MIGRATION_BATCH_SIZE = 5000;

/**
 * Predicate matching a legacy `'root'` `sprintWellbeing` row that is shadowed by
 * a real-root row for the same (sprintId, userId). Such a row cannot move to the
 * real root without violating the composite primary key, so the pending probe
 * skips it while findStrandedLegacyScopes reports it for manual reconciliation.
 * Kept here so the pending probe, stranded check and Phase 5 move cannot drift.
 */
export function buildWellbeingShadowedPredicate(
  rootPlaceholder: string,
  alias = 'legacy',
): string {
  return `EXISTS (
    SELECT 1 FROM "sprintWellbeing" scoped
    WHERE scoped."scopeCircleId" = ${rootPlaceholder}
      AND scoped."sprintId" = ${alias}."sprintId"
      AND scoped."userId" = ${alias}."userId"
  )`;
}

/** Probe for shadowed legacy `'root'` well-being rows that cannot be auto-moved. */
export function buildWellbeingStrandedSql(placeholder: (index: number) => string): string {
  return `SELECT 1 FROM "sprintWellbeing" legacy
    WHERE legacy."scopeCircleId" = 'root'
      AND ${buildWellbeingShadowedPredicate(placeholder(1))}`;
}

/**
 * Columns of the scoped `sprintWellbeing` primary key. Shared so the Postgres
 * and SQLite clients apply the same strict exact-set shape check before
 * deciding whether the table needs the scoped key migration.
 */
export const SPRINT_WELLBEING_KEY_COLUMNS = [
  'scopeCircleId',
  'sprintId',
  'userId',
] as const;

/** True when `columns` is exactly the scoped `sprintWellbeing` primary key. */
export function isScopedWellbeingKey(columns: readonly string[]): boolean {
  return (
    columns.length === SPRINT_WELLBEING_KEY_COLUMNS.length &&
    SPRINT_WELLBEING_KEY_COLUMNS.every((column) => columns.includes(column))
  );
}

/**
 * Move legacy `'root'` well-being rows to the real root scope in a bounded
 * batch, skipping rows shadowed by a real-root counterpart so the composite
 * primary key is never violated. The root id is bound three times (SET target,
 * outer shadow probe, batch-selection shadow probe) and a fourth param supplies
 * the batch limit, matching Phase 3's bounded per-transaction rewrite.
 */
export function buildWellbeingMoveSql(placeholder: (index: number) => string): string {
  return `UPDATE "sprintWellbeing" AS legacy SET "scopeCircleId" = ${placeholder(1)}
    WHERE legacy."scopeCircleId" = 'root'
      AND NOT ${buildWellbeingShadowedPredicate(placeholder(2), 'legacy')}
      AND (legacy."scopeCircleId", legacy."sprintId", legacy."userId") IN (
        SELECT batch."scopeCircleId", batch."sprintId", batch."userId"
        FROM "sprintWellbeing" batch
        WHERE batch."scopeCircleId" = 'root'
          AND NOT ${buildWellbeingShadowedPredicate(placeholder(3), 'batch')}
        LIMIT ${placeholder(4)}
      )`;
}

/**
 * Build the idempotency probe shared by both clients: it returns at least one row
 * while any legacy `'root'`/NULL scope is still pending. The table set is derived
 * from the shared lists above so a newly scoped table cannot be added to the
 * migration without also being checked here. `placeholder(index)` supplies the
 * backend's bind syntax (`$1`/`?`); the six params are, in order, the root id for
 * well-being, sprintStateScoped, sprintState and the three one-row board tables.
 */
export function buildLegacyScopesPendingSql(placeholder: (index: number) => string): string {
  const parts: string[] = [];
  let index = 1;
  for (const table of LEGACY_SCOPED_TABLES) {
    // A pre-default write could leave NULL; both NULL and the sentinel are
    // legacy and are normalized by the admin migration.
    parts.push(
      `SELECT 1 FROM "${table}" WHERE "scopeCircleId" IS NULL OR "scopeCircleId" = 'root'`,
    );
  }
  // Pre-scope well-being responses carry the legacy 'root' sentinel; they have
  // no `id` column so they cannot join LEGACY_SCOPED_TABLES. A row shadowed by a
  // real-root row for the same (sprintId, userId) is never moved (it would
  // violate the composite primary key) and is reported by
  // findStrandedLegacyScopes, so it must not keep the migration pending forever.
  parts.push(
    `SELECT 1 FROM "sprintWellbeing" legacy
      WHERE legacy."scopeCircleId" = 'root'
        AND NOT ${buildWellbeingShadowedPredicate(placeholder(index++))}`,
  );
  parts.push(
    `SELECT 1 FROM "sprintStateScoped"
      WHERE "scopeCircleId" = 'root'
        AND NOT EXISTS (SELECT 1 FROM "sprintStateScoped" WHERE "scopeCircleId" = ${placeholder(index++)})`,
  );
  parts.push(
    `SELECT 1 FROM "sprintState"
      WHERE "id" = 1 AND "data" IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM "sprintStateScoped" WHERE "scopeCircleId" IN ('root', ${placeholder(index++)}))`,
  );
  for (const table of LEGACY_BOARD_TABLES) {
    parts.push(
      `SELECT 1 FROM "${table}"
        WHERE "scopeCircleId" = 'root'
          AND NOT EXISTS (SELECT 1 FROM "${table}" WHERE "scopeCircleId" = ${placeholder(index++)})`,
    );
  }
  return `${parts.join('\n  UNION ALL ')}\n  LIMIT 1`;
}
