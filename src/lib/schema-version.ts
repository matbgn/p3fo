/**
 * Current workspace/board schema version.
 *
 * Kept in its own module so lightweight helpers (board snapshots, migrations)
 * can read it without importing the heavy `apply-imported-data` module (and its
 * Yjs/persistence dependencies).
 */
export const CURRENT_SCHEMA_VERSION = 6;

/**
 * Version of the backup file envelope only. Bumped independently from
 * `CURRENT_SCHEMA_VERSION` when the backup format changes (e.g. multi-scope
 * `scopedData`) without a snapshot-content schema change, so snapshots written
 * after deploy remain readable if the app is rolled back to the previous
 * release.
 */
export const CURRENT_BACKUP_SCHEMA_VERSION = 7;
