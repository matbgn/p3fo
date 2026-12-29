import { describe, expect, it } from 'vitest';
import { createSqliteClient } from '../../server/db/sqlite';
import { createDefaultAccessRoles, MEMBER_ROLE_ID, OWNER_ROLE_ID } from './access/defaults';
import { hasOwnerGrant } from './access/evaluate';
import type { AccessGrantEntity } from './persistence-types';

function makeGrant(overrides: Partial<AccessGrantEntity> & Pick<AccessGrantEntity, 'id'>): AccessGrantEntity {
  return {
    userId: 'user-1',
    roleId: OWNER_ROLE_ID,
    scopeCircleId: 'root',
    effect: 'allow',
    includeDescendants: true,
    createdBy: 'system',
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    ...overrides,
  };
}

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

  it('detects only allow Owner grants at the workspace root', async () => {
    const db = await createSqliteClient(':memory:');
    await db.initialize();

    // Non-owner, non-allow and non-root grants must not count as an owner.
    await db.upsertAccessGrant(makeGrant({ id: 'g-member', roleId: MEMBER_ROLE_ID, scopeCircleId: 'root' }));
    await db.upsertAccessGrant(makeGrant({ id: 'g-deny', effect: 'deny', scopeCircleId: 'root' }));
    await db.upsertAccessGrant(makeGrant({ id: 'g-child', scopeCircleId: 'circle-1' }));
    expect(await db.hasOwnerAccessGrant('root-1')).toBe(false);

    // Legacy 'root' sentinel and an explicit root id both count.
    await db.upsertAccessGrant(makeGrant({ id: 'g-owner-sentinel', scopeCircleId: 'root' }));
    expect(await db.hasOwnerAccessGrant('root-1')).toBe(true);

    await db.deleteAccessGrant('g-owner-sentinel');
    await db.upsertAccessGrant(makeGrant({ id: 'g-owner-explicit', scopeCircleId: 'root-1' }));
    expect(await db.hasOwnerAccessGrant('root-1')).toBe(true);
  });

  it('counts only system-created allow Member grants at the workspace root', async () => {
    const db = await createSqliteClient(':memory:');
    await db.initialize();

    await db.upsertAccessGrant(
      makeGrant({ id: 'g-admin-member', roleId: MEMBER_ROLE_ID, scopeCircleId: 'root', createdBy: 'admin-1' }),
    );
    await db.upsertAccessGrant(
      makeGrant({ id: 'g-member-deny', roleId: MEMBER_ROLE_ID, effect: 'deny', createdBy: 'system' }),
    );
    await db.upsertAccessGrant(
      makeGrant({ id: 'g-member-owner', roleId: OWNER_ROLE_ID, scopeCircleId: 'root', createdBy: 'system' }),
    );
    await db.upsertAccessGrant(
      makeGrant({ id: 'g-member-child', roleId: MEMBER_ROLE_ID, scopeCircleId: 'circle-1', createdBy: 'system' }),
    );
    expect(await db.countAutoProvisionedRootMemberGrants('root-1')).toBe(0);

    await db.upsertAccessGrant(
      makeGrant({ id: 'g-member-sentinel', roleId: MEMBER_ROLE_ID, scopeCircleId: 'root', createdBy: 'system' }),
    );
    await db.upsertAccessGrant(
      makeGrant({ id: 'g-member-explicit', roleId: MEMBER_ROLE_ID, scopeCircleId: 'root-1', createdBy: 'system' }),
    );
    expect(await db.countAutoProvisionedRootMemberGrants('root-1')).toBe(2);
  });

  it('keeps hasOwnerAccessGrant in parity with hasOwnerGrant across edge cases', async () => {
    const rootScopeId = 'root-1';
    const cases: AccessGrantEntity[][] = [
      [],
      [makeGrant({ id: 'owner-explicit', scopeCircleId: rootScopeId })],
      [makeGrant({ id: 'owner-sentinel', scopeCircleId: 'root' })],
      [makeGrant({ id: 'owner-empty', scopeCircleId: '' })],
      [makeGrant({ id: 'owner-child', scopeCircleId: 'circle-1' })],
      [makeGrant({ id: 'owner-other-root', scopeCircleId: 'root-2' })],
      [makeGrant({ id: 'member-root', roleId: MEMBER_ROLE_ID, scopeCircleId: rootScopeId })],
      [makeGrant({ id: 'owner-deny', effect: 'deny', scopeCircleId: rootScopeId })],
      [
        makeGrant({ id: 'member-root-2', roleId: MEMBER_ROLE_ID, scopeCircleId: 'root' }),
        makeGrant({ id: 'owner-other-root-2', scopeCircleId: 'root-2' }),
      ],
    ];
    const db = await createSqliteClient(':memory:');
    await db.initialize();

    for (const [index, grants] of cases.entries()) {
      for (const existing of await db.listAccessGrants()) await db.deleteAccessGrant(existing.id);
      for (const grant of grants) await db.upsertAccessGrant(grant);
      const stored = await db.listAccessGrants();
      expect(await db.hasOwnerAccessGrant(rootScopeId), `case ${index}`).toBe(
        hasOwnerGrant(stored, rootScopeId),
      );
    }
  });
});
