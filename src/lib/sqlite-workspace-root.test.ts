import { describe, expect, it } from 'vitest';
import { createSqliteClient } from '../../server/db/sqlite';
import { ensureWorkspaceRoot } from '../../server/workspace-root';

const organizationRoots = async (db: Awaited<ReturnType<typeof createSqliteClient>>) =>
  (await db.getCircles()).filter(
    (circle) => circle.nodeType === 'organization' && !circle.parentId,
  );

describe('ensureWorkspaceRoot', () => {
  it('creates one organization root and is idempotent', async () => {
    const db = await createSqliteClient(':memory:');
    await db.initialize();

    const first = await ensureWorkspaceRoot(db);
    expect(first.nodeType).toBe('organization');
    expect(first.parentId).toBeNull();

    const second = await ensureWorkspaceRoot(db);
    expect(second.id).toBe(first.id);
    expect(await organizationRoots(db)).toHaveLength(1);
  });

  it('recreates the root after a workspace reset', async () => {
    const db = await createSqliteClient(':memory:');
    await db.initialize();
    await ensureWorkspaceRoot(db);

    await db.clearAllData();
    expect(await db.getCircles()).toHaveLength(0);

    const root = await ensureWorkspaceRoot(db);
    expect(root.nodeType).toBe('organization');
    expect(root.parentId).toBeNull();
    expect(await organizationRoots(db)).toHaveLength(1);
  });

  it('distinguishes structural rows from user content', async () => {
    const db = await createSqliteClient(':memory:');
    await db.initialize();
    await ensureWorkspaceRoot(db);

    // Circle/root bootstrap is structural, not content.
    expect(await db.hasWorkspaceContent()).toBe(false);

    await db.createTask({ title: 'Imported task' });
    expect(await db.hasWorkspaceContent()).toBe(true);
  });
});
