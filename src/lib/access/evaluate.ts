import { normalizeRootScopeId } from '../scope-tree.js';
import { OWNER_ROLE_ID } from './defaults.js';
import { ACCESS_RESOURCE_META, type AccessResource } from './resources.js';
import {
  ACCESS_LEVEL_RANK,
  DEFAULT_ROOT_SCOPE_ID,
  SELF_SCOPE_PREFIX,
  selfScopeId,
  type AccessContextEntities,
  type AccessDecision,
  type AccessEvaluator,
  type AccessGrantEntity,
  type AccessLevel,
  type AccessRoleEntity,
  type EffectiveAccessRole,
} from './types.js';

const MAX_INHERITANCE_DEPTH = 16;

const emptyEffective = (role: AccessRoleEntity): EffectiveAccessRole => ({
  role,
  read: new Set(),
  write: new Set(),
  manage: new Set(),
  forbidden: new Set(),
  features: {},
});

export function expandAccessRoles(
  roles: readonly AccessRoleEntity[],
): Map<string, EffectiveAccessRole> {
  const byId = new Map(roles.map((role) => [role.id, role]));
  const expanded = new Map<string, EffectiveAccessRole>();
  const visiting = new Set<string>();

  const visit = (roleId: string, depth = 0): EffectiveAccessRole | null => {
    const cached = expanded.get(roleId);
    if (cached) return cached;
    const role = byId.get(roleId);
    if (!role) return null;
    if (depth > MAX_INHERITANCE_DEPTH) return null;

    const own = emptyEffective(role);
    const result = emptyEffective(role);

    if (!visiting.has(roleId)) {
      visiting.add(roleId);
      for (const parentId of role.parentRoleIds) {
        const parent = visit(parentId, depth + 1);
        if (!parent) continue;
        for (const resource of parent.read) result.read.add(resource);
        for (const resource of parent.write) result.write.add(resource);
        for (const resource of parent.manage) result.manage.add(resource);
        for (const resource of parent.forbidden) result.forbidden.add(resource);
        Object.assign(result.features, parent.features);
      }
      visiting.delete(roleId);
    }

    for (const resource of role.permissions.read) own.read.add(resource);
    for (const resource of role.permissions.write) own.write.add(resource);
    for (const resource of role.permissions.manage) own.manage.add(resource);
    for (const resource of role.permissions.forbidden) own.forbidden.add(resource);

    for (const resource of own.read) result.read.add(resource);
    for (const resource of own.write) result.write.add(resource);
    for (const resource of own.manage) result.manage.add(resource);
    for (const resource of own.forbidden) result.forbidden.add(resource);
    Object.assign(result.features, role.features);

    for (const resource of result.forbidden) {
      result.read.delete(resource);
      result.write.delete(resource);
      result.manage.delete(resource);
    }

    expanded.set(roleId, result);
    return result;
  };

  for (const role of roles) visit(role.id);
  return expanded;
}

export function effectiveAccessLevel(
  role: EffectiveAccessRole | null | undefined,
  resource: AccessResource,
): number {
  if (!role) return 0;
  if (role.forbidden.has(resource)) return 0;
  if (role.manage.has(resource)) return ACCESS_LEVEL_RANK.manage;
  if (role.write.has(resource)) return ACCESS_LEVEL_RANK.write;
  if (role.read.has(resource)) return ACCESS_LEVEL_RANK.read;
  return 0;
}

/**
 * The workspace-owner rule shared by the evaluator, the server's last-owner
 * guards and the client access context: an allow grant of the owner role at the
 * workspace root. One copy keeps the four call sites from drifting apart.
 */
export function hasOwnerGrant(
  grants: readonly Pick<AccessGrantEntity, 'effect' | 'roleId' | 'scopeCircleId'>[],
  rootScopeId: string,
): boolean {
  return grants.some(
    (grant) =>
      grant.effect === 'allow' &&
      grant.roleId === OWNER_ROLE_ID &&
      // Treat the pre-upgrade `'root'` sentinel as the real root so a bootstrap
      // owner grant written before the first circle existed still counts once
      // the workspace root resolves to a concrete circle id.
      normalizeRootScopeId(grant.scopeCircleId, rootScopeId) === rootScopeId,
  );
}

/**
 * True when at least one user still holds an *effective* workspace-owner grant:
 * an allow grant of the owner role at the root that is not neutralized by a
 * deny grant for the same user at the root.
 *
 * `hasOwnerGrant` only checks for the allow row, but the evaluator gives a
 * same-depth deny precedence over an allow. A delegated `access:manage` user can
 * therefore add a root deny grant for the current owner (with the owner role or
 * any role that mentions a resource) while the allow row still exists, passing
 * the allow-only check but leaving nobody able to manage access. The last-owner
 * guards (grant save/delete, import, user deletion) use this stronger rule so
 * the deny-precedence bypass cannot lock the workspace out. A deny anywhere at
 * the root is treated as neutralizing the user there: its role may mention any
 * owner resource, so proving a particular deny is harmless is not worth the
 * risk in a lockout guard.
 *
 * "Deny" is wider than `effect: 'deny'`: the evaluator also treats a role whose
 * `forbidden` set contains a resource as a same-depth deny for that resource
 * (`evaluateGrants`). So an `effect: 'allow'` grant of a role that forbids
 * `access` neutralizes the grantee's ability to manage access even though the
 * row says allow. `rolePermissionsExceedCaller` does not reject such a role (a
 * forbidden-only resource yields role level 0, which it skips), so a delegated
 * access manager could otherwise add it to the owner and satisfy this
 * allow-only guard while the evaluator denies the owner. `roles` must be passed
 * so the guard reads the same expanded forbidden sets the evaluator does.
 */
export function hasEffectiveOwner(
  grants: readonly Pick<AccessGrantEntity, 'userId' | 'effect' | 'roleId' | 'scopeCircleId'>[],
  rootScopeId: string,
  roles: readonly AccessRoleEntity[],
): boolean {
  const expanded = expandAccessRoles(roles);
  const owners = new Set<string>();
  const denied = new Set<string>();
  for (const grant of grants) {
    if (normalizeRootScopeId(grant.scopeCircleId, rootScopeId) !== rootScopeId) continue;
    if (grant.effect === 'deny') {
      denied.add(grant.userId);
      continue;
    }
    // An allow grant of a role that forbids `access` is a deny for
    // access-management at the root; count it as neutralizing the owner.
    if (expanded.get(grant.roleId)?.forbidden.has('access')) {
      denied.add(grant.userId);
      continue;
    }
    if (grant.roleId === OWNER_ROLE_ID) owners.add(grant.userId);
  }
  for (const owner of owners) {
    if (!denied.has(owner)) return true;
  }
  return false;
}

export { buildScopeParentMap } from '../scope-tree.js';

function scopePath(
  scopeId: string,
  scopeParents: Readonly<Record<string, string | null>>,
): string[] {
  const path: string[] = [];
  const seen = new Set<string>();
  let current: string | null = scopeId;
  while (current && !seen.has(current)) {
    path.push(current);
    seen.add(current);
    current = scopeParents[current] ?? null;
  }
  return path;
}

const selfScopeMatches = (userId: string, scopeId: string): boolean =>
  scopeId === selfScopeId(userId) || scopeId === userId || scopeId === `${SELF_SCOPE_PREFIX}${userId}`;

export function createAccessEvaluator(context: AccessContextEntities): AccessEvaluator {
  const expanded = expandAccessRoles(context.roles);
  const rootScopeId = context.rootScopeId ?? DEFAULT_ROOT_SCOPE_ID;
  const userGrants = context.grants.filter((grant) => grant.userId === context.userId);
  const grantsByScope = new Map<string, AccessGrantEntity[]>();
  for (const grant of userGrants) {
    // Key by the normalized scope. A grant persisted under the legacy `'root'`
    // sentinel (e.g. the browser bootstrap before the first circle existed)
    // must resolve to the real workspace root, otherwise it disappears from
    // every lookup once the root becomes a concrete circle id.
    const scopeKey = normalizeRootScopeId(grant.scopeCircleId, rootScopeId);
    const bucket = grantsByScope.get(scopeKey) ?? [];
    bucket.push(grant);
    grantsByScope.set(scopeKey, bucket);
  }

  const isOwner = hasOwnerGrant(userGrants, rootScopeId);

  /** Memoized `allowedScopes` results; the evaluator is immutable per snapshot. */
  const allowedScopesCache = new Map<string, Set<string>>();

  const evaluate = (
    resource: AccessResource,
    level: AccessLevel,
    targetScopeId: string,
  ): AccessDecision => {
    const meta = ACCESS_RESOURCE_META[resource];
    if (!meta) {
      return {
        allowed: false,
        resource,
        level,
        scopeId: targetScopeId,
        reason: 'unknown-resource',
      };
    }

    // Normalize the pre-upgrade `'root'` sentinel to the workspace's real root
    // id. Rows written before the root circle existed still carry it, and a root
    // grant must authorize them in REST and the WS room gate alike. A no-op when
    // the workspace root is literally `'root'`.
    const scopeId = normalizeRootScopeId(targetScopeId, rootScopeId);

    if (meta.scope === 'self') {
      const allowed = selfScopeMatches(context.userId, scopeId);
      return {
        allowed,
        resource,
        level,
        scopeId,
        reason: allowed ? 'self' : 'no-grant',
      };
    }

    if (meta.scope === 'root') {
      if (scopeId !== rootScopeId) {
        return {
          allowed: false,
          resource,
          level,
          scopeId,
          reason: 'root-scope-required',
        };
      }
      const rootGrants = grantsByScope.get(rootScopeId) ?? [];
      return evaluateGrants(rootGrants, resource, level, scopeId, expanded, {
        rootScopeId,
        exactOnly: (grant) => normalizeRootScopeId(grant.scopeCircleId, rootScopeId) === rootScopeId,
      });
    }

    const path = scopePath(scopeId, context.scopeParents);
    const depthByScope = new Map(path.map((pathScopeId, index) => [pathScopeId, index]));
    const applicable: AccessGrantEntity[] = [];
    for (const pathScopeId of path) {
      for (const grant of grantsByScope.get(pathScopeId) ?? []) {
        // Compare the *normalized* grant scope: a legacy `'root'` grant with
        // `includeDescendants=false` must still cover the real workspace root
        // (it is bucketed under that scope above), so comparing the raw sentinel
        // would silently drop the exact scope the grant is meant to authorize.
        if (
          !grant.includeDescendants &&
          normalizeRootScopeId(grant.scopeCircleId, rootScopeId) !== scopeId
        ) {
          continue;
        }
        applicable.push(grant);
      }
    }

    return evaluateGrants(applicable, resource, level, scopeId, expanded, {
      depthByScope,
      rootScopeId,
      exactOnly: (grant) => grant.scopeCircleId === scopeId,
    });
  };

  const can = (resource: AccessResource, level: AccessLevel, scopeId: string): boolean =>
    evaluate(resource, level, scopeId).allowed;

  const allowedScopes = (
    resource: AccessResource,
    level: AccessLevel,
    scopeIds: readonly string[],
  ): Set<string> => {
    const meta = ACCESS_RESOURCE_META[resource];
    if (meta.scope === 'self') {
      return scopeIds.some((scopeId) => selfScopeMatches(context.userId, scopeId))
        ? new Set([selfScopeId(context.userId)])
        : new Set();
    }
    if (meta.scope === 'root') {
      return can(resource, level, rootScopeId) ? new Set([rootScopeId]) : new Set();
    }
    // The unscoped list endpoints call this with every scope-bearing circle on
    // each request. Evaluating `can` per scope allocates a path + depth map and
    // walks grants, so memoize on the evaluator (which is rebuilt whenever the
    // access snapshot changes). A stable `scopeIds` list makes the key cheap and
    // the cache is naturally bounded to the resource×level combinations.
    const cacheKey = `${resource}\u0000${level}\u0000${scopeIds.join('\u0001')}`;
    const cached = allowedScopesCache.get(cacheKey);
    if (cached) return cached;
    const result = new Set(scopeIds.filter((scopeId) => can(resource, level, scopeId)));
    allowedScopesCache.set(cacheKey, result);
    return result;
  };

  return {
    can,
    evaluate,
    allowedScopes,
    isOwner,
  };
}

interface GrantOptions {
  depthByScope?: Map<string, number>;
  rootScopeId: string;
  exactOnly: (grant: AccessGrantEntity) => boolean;
}

function evaluateGrants(
  grants: readonly AccessGrantEntity[],
  resource: AccessResource,
  level: AccessLevel,
  targetScopeId: string,
  expanded: Map<string, EffectiveAccessRole>,
  options: GrantOptions,
): AccessDecision {
  let deepest = Number.POSITIVE_INFINITY;
  const mentions: {
    grant: AccessGrantEntity;
    role: EffectiveAccessRole | null;
    depth: number;
    deny: boolean;
    roleLevel: number;
  }[] = [];

  for (const grant of grants) {
    const role = expanded.get(grant.roleId) ?? null;
    if (!role) continue;
    const roleLevel = effectiveAccessLevel(role, resource);
    const forbidden = role.forbidden.has(resource);
    const mentioned = roleLevel > 0 || forbidden;
    if (!mentioned) continue;

    // Look the depth up by the *normalized* scope key, matching how grants are
    // bucketed. A legacy `'root'` grant is stored under the sentinel but bucketed
    // under the real workspace root; looking it up by the raw sentinel would miss
    // the map and default it to depth 0 (the most specific scope), letting a
    // stale root allow outrank a more specific ancestor deny.
    const depth = options.depthByScope?.get(
      normalizeRootScopeId(grant.scopeCircleId, options.rootScopeId),
    ) ?? 0;
    if (!options.depthByScope && !options.exactOnly(grant)) continue;
    if (depth < deepest) deepest = depth;
    mentions.push({
      grant,
      role,
      depth,
      deny: grant.effect === 'deny' || forbidden,
      roleLevel,
    });
  }

  if (mentions.length === 0) {
    return {
      allowed: false,
      resource,
      level,
      scopeId: targetScopeId,
      reason: 'no-grant',
    };
  }

  const atDeepest = mentions.filter((mention) => mention.depth === deepest);
  const deny = atDeepest.find((mention) => mention.deny);
  if (deny) {
    return {
      allowed: false,
      resource,
      level,
      scopeId: targetScopeId,
      reason: deny.role?.forbidden.has(resource) ? 'role-forbidden' : 'grant-deny',
      roleId: deny.grant.roleId,
      grantId: deny.grant.id,
      depth: deny.depth,
    };
  }

  const best = atDeepest.reduce((winner, mention) =>
    mention.roleLevel > winner.roleLevel ? mention : winner,
  );
  const required = ACCESS_LEVEL_RANK[level];
  if (best.roleLevel < required) {
    return {
      allowed: false,
      resource,
      level,
      scopeId: targetScopeId,
      reason: 'insufficient-level',
      roleId: best.grant.roleId,
      grantId: best.grant.id,
      depth: best.depth,
    };
  }

  return {
    allowed: true,
    resource,
    level,
    scopeId: targetScopeId,
    reason: 'grant-allow',
    roleId: best.grant.roleId,
    grantId: best.grant.id,
    depth: best.depth,
  };
}
