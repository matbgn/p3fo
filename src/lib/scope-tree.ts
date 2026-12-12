/**
 * Shared scope-tree helpers.
 *
 * The server (`startServer`, `loadAccessState`, the sprint scheduler), the
 * browser access model (`AccessContext`) and the browser scope context all need
 * the same two rules:
 *
 *   1. Which circle is the workspace root. Two instances starting against the
 *      same DB during a rolling deploy can both create an organization root, so
 *      the choice must be deterministic (smallest id) or REST, the WS gate, the
 *      scheduler and the client can disagree about the root scope and the Yjs
 *      room names.
 *   2. Which scopes are in the structural subtree of a scope, including the
 *      legacy `'root'` sentinel that pre-upgrade rows still carry.
 *
 * Keeping both in one module prevents a client/server or scheduler/REST drift.
 * This file is imported by the server build too, so it must stay dependency-free
 * beyond type imports.
 */

export interface ScopeTreeNode {
  id: string;
  parentId?: string | null;
  nodeType?: string;
}

/**
 * Normalize the legacy `'root'` sentinel, an empty string, or `null`/`undefined`
 * to the real workspace root id.
 *
 * Pre-upgrade rows still carry the sentinel (and tasks could carry NULL) while
 * the server no longer backfills at startup; REST authorization, the WS room
 * gate and the browser scope context must agree on that mapping or a root
 * grant would not authorize a legacy row. One copy keeps the three from
 * drifting on edge cases such as an empty string.
 */
export function normalizeRootScopeId(
  scopeId: string | null | undefined,
  rootScopeId: string,
): string {
  return scopeId && scopeId !== 'root' ? scopeId : rootScopeId;
}

/**
 * Deterministic workspace root id.
 *
 * Prefers the smallest organization-root id (the server rule). Falls back to the
 * smallest parentless circle, then to `fallback`. The parentless fallback keeps
 * the browser usable before the server has created an organization root.
 */
export function resolveRootScopeId(
  circles: readonly ScopeTreeNode[],
  fallback = 'root',
): string {
  const organizationRoot = pickOrganizationRootId(circles);
  if (organizationRoot) return organizationRoot;

  const parentless = circles
    .filter((circle) => !circle.parentId)
    .sort((a, b) => a.id.localeCompare(b.id));
  return parentless[0]?.id ?? fallback;
}

/**
 * Smallest organization-root id, or `null` when the workspace has none yet.
 * `startServer` uses this to decide whether it must create the bootstrap root.
 */
export function pickOrganizationRootId(
  circles: readonly ScopeTreeNode[],
): string | null {
  const organizationRoots = circles
    .filter((circle) => circle.nodeType === 'organization' && !circle.parentId)
    .sort((a, b) => a.id.localeCompare(b.id));
  return organizationRoots[0]?.id ?? null;
}

/** Build the scope→parent map the access evaluator walks for inheritance. */
export function buildScopeParentMap(
  scopes: readonly ScopeTreeNode[],
): Record<string, string | null> {
  return Object.fromEntries(scopes.map((scope) => [scope.id, scope.parentId ?? null]));
}

/**
 * Resolve the workspace root and build its scope→parent map in one step,
 * inserting the root sentinel entry when no circle row carries it yet.
 *
 * The server (`loadAccessState`) and the browser (`AccessContext`) must derive
 * the identical snapshot: a root/parents disagreement breaks grant evaluation,
 * the scope navigator and Yjs room names, which is why this composition lives
 * beside `resolveRootScopeId` and `buildScopeParentMap` instead of being copied
 * into each caller.
 */
export function resolveScopeSnapshot(
  circles: readonly ScopeTreeNode[],
  fallbackRoot: string,
): { rootScopeId: string; scopeParents: Record<string, string | null> } {
  const rootScopeId = resolveRootScopeId(circles, fallbackRoot);
  const scopeParents = buildScopeParentMap(circles);
  if (!(rootScopeId in scopeParents)) scopeParents[rootScopeId] = null;
  return { rootScopeId, scopeParents };
}

/**
 * The nearest non-role scope for a role node: the role itself when it is a
 * scope-bearing node, otherwise the closest ancestor that is. Returns `null`
 * when the role id is unknown or the chain has no scope-bearing node.
 *
 * A role-linked task belongs to the circle that encloses its role, and both the
 * access migration and the live REST routing must resolve that identically.
 */
export function nearestScopeId(
  circles: readonly ScopeTreeNode[],
  roleId: string | null | undefined,
): string | null {
  if (!roleId) return null;
  const byId = new Map(circles.map((circle) => [circle.id, circle]));
  let current = byId.get(roleId);
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.nodeType !== 'role') return current.id;
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return null;
}

/**
 * The structural subtree rooted at `start`, including `start` itself.
 *
 * When `start` is the workspace root, the legacy `'root'` scope sentinel is
 * added: rows written before the real root circle id existed still carry it, and
 * a root reader owns that data until it is migrated.
 */
export function subtreeScopeIds(
  circles: readonly ScopeTreeNode[],
  rootScopeId: string,
  start: string,
): string[] {
  const childrenByParent = new Map<string, string[]>();
  for (const circle of circles) {
    if (!circle.parentId) continue;
    const bucket = childrenByParent.get(circle.parentId) ?? [];
    bucket.push(circle.id);
    childrenByParent.set(circle.parentId, bucket);
  }
  const seen = new Set<string>([start]);
  if (start === rootScopeId) seen.add('root');
  const queue = [start];
  // Use an index cursor, not `queue.shift()`: `shift` is O(n) and made
  // enumerating an S-node subtree O(S^2).
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head];
    for (const child of childrenByParent.get(current) ?? []) {
      if (!seen.has(child)) {
        seen.add(child);
        queue.push(child);
      }
    }
  }
  return [...seen];
}

/**
 * IDs of every circle that carries per-scope data (roles excluded), plus the
 * workspace root id.
 *
 * REST authorization and the server-side sprint scheduler must agree on which
 * scopes exist, or a sprint can auto-close under a different scope set than the
 * routes serve. One copy keeps them from drifting.
 */
export function scopeBearingIds(
  circles: readonly ScopeTreeNode[],
  rootScopeId: string,
): string[] {
  const ids = circles
    .filter((circle) => circle.nodeType !== 'role')
    .map((circle) => circle.id);
  if (!ids.includes(rootScopeId)) ids.push(rootScopeId);
  return ids;
}

/**
 * IDs of every circle the caller can read plus every ancestor needed to render
 * that circle's path. `canRead` decides readability for a circle id.
 *
 * The server's REST visibility filter (`visibleCircles`) and the browser scope
 * navigator (`ScopeContext.visibleScopes`) must agree on which circles a user
 * can see, otherwise a scope can be navigable but not routable (or vice versa).
 * `nodeType` filtering, if any, is left to the caller.
 */
export function visibleScopeIds(
  circles: readonly ScopeTreeNode[],
  canRead: (id: string) => boolean,
): Set<string> {
  const byId = new Map(circles.map((circle) => [circle.id, circle]));
  const ids = new Set<string>();
  for (const circle of circles) {
    if (!canRead(circle.id)) continue;
    ids.add(circle.id);
    let current = circle;
    const seen = new Set<string>();
    while (current.parentId && !seen.has(current.id)) {
      seen.add(current.id);
      const parent = byId.get(current.parentId);
      if (!parent) break;
      ids.add(parent.id);
      current = parent;
    }
  }
  return ids;
}

