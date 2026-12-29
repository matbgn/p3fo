/**
 * Scope-related table metadata shared by the Postgres and SQLite clients.
 *
 * Both backends create the same scope columns and indexes, so keeping the
 * lists in one module stops the clients from drifting on which tables carry
 * `scopeCircleId` or receive scope indexes.
 */

/** Tables whose rows carry `scopeCircleId` and receive plain/coalesced scope indexes. */
export const SCOPED_TABLES = ['tasks', 'votes', 'frameworks', 'boardSnapshots'] as const;

/** Tables that carry `scopeCircleId` without a scope index of their own. */
export const SCOPE_COLUMN_ONLY_TABLES = ['reminders', 'pomodoroSessions'] as const;

/** One-row-per-scope board tables whose unique scope index is needed by ON CONFLICT. */
export const BOARD_SCOPE_TABLES = ['fertilizationBoard', 'dreamBoard', 'salaryBoard'] as const;

/**
 * Tables whose `scopeCircleId` column receives the legacy `'root'` default when
 * added to an existing table. Both backends consume this group so the column
 * defaults cannot drift between Postgres and SQLite.
 */
export const DEFAULTED_SCOPE_TABLES = [
  ...SCOPED_TABLES,
  ...BOARD_SCOPE_TABLES,
] as const;
