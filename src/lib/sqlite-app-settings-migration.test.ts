import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSqliteClient } from '../../server/db/sqlite';

describe('SqliteClient app settings legacy column reconciliation', () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      rmSync(dirs.pop() as string, { recursive: true, force: true });
    }
  });

  it('drops a stale appSettings.drivingMetricsReports column and still updates settings', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'p3fo-settings-'));
    dirs.push(dir);
    const file = join(dir, 'p3fo.db');

    // Start from the current schema, then add the stale column a previous
    // build left on appSettings. A second initialize() must reconcile it away
    // instead of letting it leak into the settings write's named parameters.
    const db = await createSqliteClient(file);
    await db.initialize();

    const legacy = new DatabaseSync(file);
    legacy.exec('ALTER TABLE "appSettings" ADD COLUMN "drivingMetricsReports" TEXT');
    legacy.close();

    await db.initialize();

    expect(await db.getAppSettings()).not.toHaveProperty('drivingMetricsReports');
    await expect(
      db.updateAppSettings({ timezone: 'Europe/Zurich' }),
    ).resolves.toMatchObject({ timezone: 'Europe/Zurich' });

    const inspect = new DatabaseSync(file);
    const stale = inspect
      .prepare("SELECT name FROM pragma_table_info('appSettings') WHERE name = 'drivingMetricsReports'")
      .all();
    inspect.close();
    expect(stale).toHaveLength(0);
  });
});
