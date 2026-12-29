import { OWNER_ROLE_ID } from './defaults.js';
import { hasEffectiveOwner, hasOwnerGrant } from './evaluate.js';
import type { AccessGrantEntity, AccessRoleEntity } from './types.js';

/**
 * Virtual root Owner grant for trusted `P3FO_AUTH_MODE=none` demo/kiosk
 * deployments. Never persisted: every request identity is evaluated as Owner
 * without writing an `accessGrants` row per visitor.
 */
export function buildDemoOwnerGrant(userId: string, rootScopeId: string): AccessGrantEntity {
  const now = new Date().toISOString();
  return {
    id: `demo-open-owner:${userId}`,
    userId,
    roleId: OWNER_ROLE_ID,
    scopeCircleId: rootScopeId,
    effect: 'allow',
    includeDescendants: true,
    createdBy: 'system',
    createdAt: now,
    updatedAt: now,
  };
}

export function withDemoOwnerGrant(
  userId: string,
  rootScopeId: string,
  userGrants: AccessGrantEntity[],
): AccessGrantEntity[] {
  if (hasOwnerGrant(userGrants, rootScopeId)) return userGrants;
  return [...userGrants, buildDemoOwnerGrant(userId, rootScopeId)];
}

/**
 * Last-owner invariant check that accounts for the virtual demo Owner grant.
 *
 * Access-management mutations inspect persisted grants only, but in demo mode
 * the requesting identity holds a virtual Owner grant that is never written to
 * `accessGrants`. Without counting it, a fresh demo workspace has no persisted
 * owner and every role import or grant save/delete is rejected as if it would
 * remove the last owner.
 */
export function hasEffectiveOwnerConsideringDemo(
  grants: readonly AccessGrantEntity[],
  rootScopeId: string,
  roles: readonly AccessRoleEntity[],
  userId: string,
  demoOpenOwner: boolean,
): boolean {
  if (hasEffectiveOwner(grants, rootScopeId, roles)) return true;
  if (!demoOpenOwner) return false;
  return hasEffectiveOwner(
    [...grants, buildDemoOwnerGrant(userId, rootScopeId)],
    rootScopeId,
    roles,
  );
}
