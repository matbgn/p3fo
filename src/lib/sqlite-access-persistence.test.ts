import { describe, expect, it } from 'vitest';
import { createSqliteClient } from '../../server/db/sqlite';
import { createDefaultAccessRoles, MEMBER_ROLE_ID } from './access/defaults';
import type { AccessGrantEntity } from './persistence-types';

describe('SqliteClient access persistence', () => {
  it('round-trips roles and grants and removes grants with their role', async () => {
    const db = await createSqliteClient(':memory:');
    await db.initialize();

    const roles = createDefaultAccessRoles('2025-01-01T00:00:00.000Z');
    await db.importAccessRoles(roles);
    const storedRoles = await db.listAccessRoles();
    expect(storedRoles.map((role) => role.id)).toContain(MEMBER_ROLE_ID);
    expect(storedRoles.find((role) => role.id === MEMBER_ROLE_ID)?.permissions.manage).toContain('tasks');

    const grant: AccessGrantEntity = {
      id: 'grant-1',
      userId: 'user-1',
      roleId: MEMBER_ROLE_ID,
      scopeCircleId: 'root',
      effect: 'allow',
      includeDescendants: true,
      createdBy: 'owner',
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z',
    };
    await db.upsertAccessGrant(grant);

    const storedGrants = await db.listAccessGrants('user-1');
    expect(storedGrants).toEqual([expect.objectContaining({
      id: grant.id,
      userId: grant.userId,
      roleId: grant.roleId,
      scopeCircleId: grant.scopeCircleId,
      effect: grant.effect,
      includeDescendants: grant.includeDescendants,
    })]);
    expect(await db.listAccessGrants()).toHaveLength(1);

    await db.deleteAccessRole(MEMBER_ROLE_ID);
    expect(await db.listAccessGrants()).toHaveLength(0);
  });
});
