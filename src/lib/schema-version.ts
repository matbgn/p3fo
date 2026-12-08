/**
 * Current workspace/board schema version.
 *
 * Kept in its own module so lightweight helpers (board snapshots, migrations)
 * can read it without importing the heavy `apply-imported-data` module (and its
 * Yjs/persistence dependencies). `apply-imported-data` re-exports it for
 * existing callers.
 */
export const CURRENT_SCHEMA_VERSION = 6;
