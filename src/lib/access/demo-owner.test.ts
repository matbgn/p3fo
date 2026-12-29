import { describe, expect, it } from 'vitest';
import { buildDemoOwnerGrant, hasEffectiveOwnerConsideringDemo, withDemoOwnerGrant } from './demo-owner';
import { OWNER_ROLE_ID, createDefaultAccessRoles } from './defaults';

describe('demo virtual open-owner grant', () => {
  it('adds a virtual root Owner grant without mutating the persisted list', () => {
    const persisted: never[] = [];
    const grants = withDemoOwnerGrant('visitor-1', 'root-circle', persisted);

    expect(persisted).toEqual([]);
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({
      id: 'demo-open-owner:visitor-1',
      userId: 'visitor-1',
      roleId: OWNER_ROLE_ID,
      scopeCircleId: 'root-circle',
      effect: 'allow',
      includeDescendants: true,
      createdBy: 'system',
    });
    expect(buildDemoOwnerGrant('visitor-1', 'root-circle')).toMatchObject({
      id: grants[0].id,
      userId: grants[0].userId,
      roleId: grants[0].roleId,
      scopeCircleId: grants[0].scopeCircleId,
      effect: grants[0].effect,
      includeDescendants: grants[0].includeDescendants,
      createdBy: grants[0].createdBy,
    });
  });

  it('keeps an existing persisted Owner grant instead of duplicating it', () => {
    const existing = buildDemoOwnerGrant('owner-1', 'root-circle');
    const grants = withDemoOwnerGrant('owner-1', 'root-circle', [existing]);
    expect(grants).toEqual([existing]);
    expect(grants).toHaveLength(1);
  });

  it('counts the virtual Owner in last-owner guards only in demo mode', () => {
    const roles = createDefaultAccessRoles();
    expect(hasEffectiveOwnerConsideringDemo([], 'root-circle', roles, 'visitor-1', false)).toBe(false);
    expect(hasEffectiveOwnerConsideringDemo([], 'root-circle', roles, 'visitor-1', true)).toBe(true);

    const stripped = roles.map((role) =>
      role.id === OWNER_ROLE_ID
        ? { ...role, permissions: { ...role.permissions, forbidden: ['access' as const] } }
        : role,
    );
    expect(hasEffectiveOwnerConsideringDemo([], 'root-circle', stripped, 'visitor-1', true)).toBe(false);
  });
});
