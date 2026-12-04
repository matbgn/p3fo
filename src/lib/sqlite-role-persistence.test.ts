import { describe, expect, it } from 'vitest';
import { createSqliteClient } from '../../server/db/sqlite';

describe('SqliteClient role link', () => {
  it('round-trips roleId through create, update, and import', async () => {
    const db = await createSqliteClient(':memory:');
    await db.initialize();

    const created = await db.createTask({ title: 'Role task', roleId: 'role-a' });
    expect((await db.getTaskById(created.id))?.roleId).toBe('role-a');

    await db.updateTask(created.id, { roleId: 'role-b' });
    expect((await db.getTaskById(created.id))?.roleId).toBe('role-b');

    await db.importTasks([{ ...created, id: 'imported', roleId: 'role-c' }]);
    expect((await db.getTaskById('imported'))?.roleId).toBe('role-c');
  });
});
