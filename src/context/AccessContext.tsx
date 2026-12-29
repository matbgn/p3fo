import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { getPersistenceAdapter } from '@/lib/persistence-factory';
import type { CircleEntity } from '@/lib/persistence-types';
import {
  DEFAULT_ROOT_SCOPE_ID,
  OWNER_ROLE_ID,
  createAccessEvaluator,
  hasEffectiveOwner,
  hasOwnerGrant,
  mergeSystemRole,
  type AccessGrantEntity,
  type AccessLevel,
  type AccessResource,
  type AccessRoleEntity,
} from '@/lib/access';
import { UserContext } from './UserContextDefinition';
import { AccessContext, type AccessContextValue } from './AccessContextDefinition';
import { resolveScopeSnapshot } from '@/lib/scope-tree';
import { isPublicVoteRoute } from '@/lib/public-vote-route';
import { eventBus } from '@/lib/events';

const nowIso = () => new Date().toISOString();

/**
 * Resolve the workspace root and derive the scope→parent map from a circle
 * snapshot. Shared by `load` and `refreshCircles` so the root-resolution rule
 * (which the server, WS gate, scheduler and Yjs room namespace all depend on)
 * cannot drift between the initial load and the incremental refresh. Delegates
 * to the same helper the server's `loadAccessState` uses so the two cannot
 * disagree on the root or a missing parent entry.
 */
const deriveScopeSnapshot = (
  circles: readonly CircleEntity[],
): { rootScopeId: string; scopeParents: Record<string, string | null> } =>
  resolveScopeSnapshot(circles, DEFAULT_ROOT_SCOPE_ID);


const makeGrant = (
  userId: string,
  roleId: string,
  scopeCircleId: string,
): AccessGrantEntity => ({
  id: crypto.randomUUID(),
  userId,
  roleId,
  scopeCircleId,
  effect: 'allow',
  includeDescendants: true,
  createdBy: 'system',
  createdAt: nowIso(),
  updatedAt: nowIso(),
});

export const AccessProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const user = useContext(UserContext);
  const userId = user?.userId ?? null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [roles, setRoles] = useState<AccessRoleEntity[]>([]);
  const [grants, setGrants] = useState<AccessGrantEntity[]>([]);
  const [myGrants, setMyGrants] = useState<AccessGrantEntity[]>([]);
  const [circles, setCircles] = useState<CircleEntity[]>([]);
  const [rootScopeId, setRootScopeId] = useState<string>(DEFAULT_ROOT_SCOPE_ID);
  const [scopeParents, setScopeParents] = useState<Record<string, string | null>>({
    [DEFAULT_ROOT_SCOPE_ID]: null,
  });

  const load = useCallback(async () => {
    if (!userId) {
      setLoading(true);
      return;
    }

    setLoading(true);
    setError(null);
    if (isPublicVoteRoute()) {
      // Anonymous public vote/moderation pages have no workspace access to load
      // and must not call the authenticated access endpoints (the adapter would
      // redirect to /auth/login on the 401).
      setLoading(false);
      return;
    }
    try {
      const adapter = await getPersistenceAdapter();
      const [loadedRoles, loadedCircles] = await Promise.all([
        adapter.listAccessRoles(),
        adapter.listCircles(),
      ]);

      // Resolve the root deterministically with the same rule the server, the
      // WS gate and the scheduler use (`resolveRootScopeId`). A rolling deploy
      // can leave two organization roots; any divergence would split the active
      // scope and the Yjs room namespace.
      const { rootScopeId: nextRootScopeId, scopeParents: nextScopeParents } =
        deriveScopeSnapshot(loadedCircles);
      // Legacy scopes were migrated before this version; the browser has no
      // migration step to run on reload.

      let nextMyGrants = await adapter.listAccessGrants(userId);
      // The server provisions new accounts at the OIDC callback and treats a
      // zero-grant account as revoked. Re-implementing that here would duplicate
      // the rule and let a revoked account re-grant itself. Only the local-only
      // browser workspace still bootstraps its first owner.
      if (nextMyGrants.length === 0 && adapter.mode === 'browser') {
        const nextAllGrants = await adapter.listAccessGrants();
        const hasOwner = hasOwnerGrant(nextAllGrants, nextRootScopeId);
        if (!hasOwner) {
          const grant = makeGrant(userId, OWNER_ROLE_ID, nextRootScopeId);
          await adapter.upsertAccessGrant(grant);
          nextMyGrants = [grant];
        }
      }

      const evaluator = createAccessEvaluator({
        userId,
        roles: loadedRoles,
        grants: nextMyGrants,
        scopeParents: nextScopeParents,
        rootScopeId: nextRootScopeId,
      });

      const canReadAccess = evaluator.can('access', 'read', nextRootScopeId);
      const visibleGrants = canReadAccess
        ? await adapter.listAccessGrants()
        : nextMyGrants;

      setRoles(loadedRoles);
      setCircles(loadedCircles);
      setRootScopeId(nextRootScopeId);
      setScopeParents(nextScopeParents);
      setMyGrants(nextMyGrants);
      setGrants(visibleGrants);
    } catch (loadError) {
      console.error('Failed to load access state:', loadError);
      setError(loadError instanceof Error ? loadError.message : 'Failed to load access state');
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Circle creation/edit/delete flows through `useCircles` (the live, collab-
  // synced store) and only publishes `circlesChanged`; this provider keeps its
  // own snapshot for access evaluation. Refresh that snapshot when the live
  // store changes so permissions, `scopeParents` and the scope navigator do not
  // stay stale until a full page reload. This deliberately does not toggle
  // `loading` (which would tear down collaboration on every circle edit).
  // Circle edits publish `circlesChanged` synchronously and several components
  // (each `useCircles` observer) can publish it for one transaction. Without
  // coalescing, every publish starts a full `listCircles` fetch, so one edit
  // fans out into many concurrent REST reads. Run at most one refresh at a time
  // and queue a single trailing refresh for any burst that arrives meanwhile.
  const refreshInFlight = React.useRef(false);
  const refreshQueued = React.useRef(false);
  const refreshCircles = useCallback(async () => {
    if (!userId || isPublicVoteRoute()) return;
    if (refreshInFlight.current) {
      refreshQueued.current = true;
      return;
    }
    refreshInFlight.current = true;
    try {
      do {
        refreshQueued.current = false;
        const adapter = await getPersistenceAdapter();
        const loadedCircles = await adapter.listCircles();
        const { rootScopeId: nextRootScopeId, scopeParents: nextScopeParents } =
          deriveScopeSnapshot(loadedCircles);
        setCircles(loadedCircles);
        setRootScopeId(nextRootScopeId);
        setScopeParents(nextScopeParents);
      } while (refreshQueued.current);
    } catch (refreshError) {
      console.error('Failed to refresh circles for access:', refreshError);
    } finally {
      refreshInFlight.current = false;
    }
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    const handler = () => {
      void refreshCircles();
    };
    eventBus.subscribe('circlesChanged', handler);
    return () => eventBus.unsubscribe('circlesChanged', handler);
  }, [userId, refreshCircles]);

  const evaluator = useMemo(
    () =>
      userId
        ? createAccessEvaluator({
            userId,
            roles,
            grants: myGrants,
            scopeParents,
            rootScopeId,
          })
        : null,
    [userId, roles, myGrants, scopeParents, rootScopeId],
  );

  const can = useCallback(
    (resource: AccessResource, level: AccessLevel, scopeId?: string): boolean =>
      evaluator?.can(resource, level, scopeId ?? rootScopeId) ?? false,
    [evaluator, rootScopeId],
  );

  // The caller's own grants may include a virtual (unpersisted) demo Owner
  // grant that the management table does not contain. Count it in the
  // last-owner guards so they match the server's demo-aware invariant.
  const guardGrants = useMemo(() => {
    const byId = new Map(grants.map((grant) => [grant.id, grant]));
    for (const grant of myGrants) {
      if (!byId.has(grant.id)) byId.set(grant.id, grant);
    }
    return [...byId.values()];
  }, [grants, myGrants]);

  const saveRole = useCallback(async (role: AccessRoleEntity) => {
    if (role.system) {
      const existing = roles.find((entry) => entry.id === role.id);
      if (!existing) throw new Error('Cannot create a system role');
      // Mirror the server rule: a system role's permissions, parents, features
      // and description are immutable, not just its name. Shared with the HTTP
      // route so adding a protected field cannot desync browser and HTTP mode.
      role = mergeSystemRole(existing, role);
    }
    // Mirror the server's last-owner invariant: editing a role can neutralize
    // the owner it is granted to (a role that forbids `access` denies its
    // holders), so reject a change that would leave no effective owner.
    const prospective = roles.filter((entry) => entry.id !== role.id).concat(role);
    if (
      hasEffectiveOwner(guardGrants, rootScopeId, roles) &&
      !hasEffectiveOwner(guardGrants, rootScopeId, prospective)
    ) {
      throw new Error('At least one effective owner must remain');
    }
    const adapter = await getPersistenceAdapter();
    await adapter.upsertAccessRole(role);
    await load();
  }, [guardGrants, load, roles, rootScopeId]);

  const deleteRole = useCallback(async (roleId: string) => {
    const role = roles.find((entry) => entry.id === roleId);
    if (role?.system) throw new Error('System roles cannot be deleted');
    const adapter = await getPersistenceAdapter();
    await adapter.deleteAccessRole(roleId);
    await load();
  }, [load, roles]);

  const saveGrant = useCallback(async (grant: AccessGrantEntity) => {
    if (grant.roleId === OWNER_ROLE_ID && grant.scopeCircleId !== rootScopeId) {
      throw new Error('The owner role is only valid at the root scope');
    }
    // Mirror the server's deny-aware last-owner guard exactly. A deny grant (or
    // an allow grant of a role that forbids `access`) neutralizes an owner while
    // its allow row still exists, so saving one for the sole owner would lock the
    // browser-only workspace out of access management. `saveRole` and the HTTP
    // grant routes enforce this; browser mode must not be the weaker path.
    const prospective = guardGrants.filter((entry) => entry.id !== grant.id).concat(grant);
    if (
      hasEffectiveOwner(guardGrants, rootScopeId, roles) &&
      !hasEffectiveOwner(prospective, rootScopeId, roles)
    ) {
      throw new Error('At least one owner grant must remain');
    }
    const adapter = await getPersistenceAdapter();
    await adapter.upsertAccessGrant(grant);
    await load();
  }, [guardGrants, load, roles, rootScopeId]);

  const deleteGrant = useCallback(async (grantId: string) => {
    // Mirror the server's deny-aware last-owner guard exactly. The server blocks
    // any deletion that would leave no *effective* owner (an allow owner grant
    // can be neutralized by a same-scope deny). Checking only for a remaining
    // allow row here would let browser mode delete the last effective owner that
    // the HTTP path rejects.
    const remaining = guardGrants.filter((entry) => entry.id !== grantId);
    if (!hasEffectiveOwner(remaining, rootScopeId, roles)) {
      throw new Error('At least one owner grant must remain');
    }
    const adapter = await getPersistenceAdapter();
    await adapter.deleteAccessGrant(grantId);
    await load();
  }, [guardGrants, load, roles, rootScopeId]);

  const value = useMemo<AccessContextValue>(() => ({
    loading,
    error,
    roles,
    grants,
    circles,
    rootScopeId,
    can,
    saveRole,
    deleteRole,
    saveGrant,
    deleteGrant,
  }), [
    loading,
    error,
    roles,
    grants,
    circles,
    rootScopeId,
    can,
    saveRole,
    deleteRole,
    saveGrant,
    deleteGrant,
  ]);

  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>;
};
