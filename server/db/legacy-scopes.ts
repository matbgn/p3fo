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
 * Build the idempotency probe shared by both clients: it returns at least one row
 * while any legacy `'root'`/NULL scope is still pending. The table set is derived
 * from the shared lists above so a newly scoped table cannot be added to the
 * migration without also being checked here. `placeholder(index)` supplies the
 * backend's bind syntax (`$1`/`?`); the five params are, in order, the root id for
 * the sprint, sprintState and the three one-row board tables.
 */
export function buildLegacyScopesPendingSql(placeholder: (index: number) => string): string {
  const parts: string[] = [];
  for (const table of LEGACY_SCOPED_TABLES) {
    // A pre-default write could leave NULL; both NULL and the sentinel are
    // legacy and are normalized by the admin migration.
    parts.push(
      `SELECT 1 FROM "${table}" WHERE "scopeCircleId" IS NULL OR "scopeCircleId" = 'root'`,
    );
  }
  let index = 1;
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
