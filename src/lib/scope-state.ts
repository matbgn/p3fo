import { normalizeRootScopeId } from './scope-tree';

let activeScopeId: string | null = null;
let activeRootScopeId: string | null = null;
let activeScopeReady = false;
let activeSubtreeIds: Set<string> | null = null;
let scopeRevision = 0;

export const setActiveScopeId = (scopeId: string): void => {
  activeScopeId = scopeId;
};

/**
 * The resolved workspace root scope id. Persistence and sprint membership need
 * it to normalize the legacy `'root'`/null sentinel the same way the server does
 * (see `normalizeScopeSentinel`), and to decide which scope owns the pre-upgrade
 * global browser state.
 */
export const setActiveRootScopeId = (scopeId: string | null): void => {
  activeRootScopeId = scopeId;
};

export const getActiveRootScopeId = (): string | null => activeRootScopeId;

/** Normalize a `'root'`/null legacy scope to the real workspace root id. */
export const normalizeActiveScopeId = (scopeId?: string | null): string => {
  const root = activeRootScopeId ?? 'root';
  return normalizeRootScopeId(scopeId, root);
};

export const setActiveScopeReady = (ready: boolean): void => {
  activeScopeReady = ready;
};

export const setActiveScopeSubtree = (scopeIds: readonly string[]): void => {
  const next = new Set(scopeIds);
  const current = activeSubtreeIds;
  const unchanged =
    current !== null &&
    current.size === next.size &&
    [...next].every((id) => current.has(id));
  if (unchanged) return;
  activeSubtreeIds = next;
  scopeRevision += 1;
};

export const getScopeRevision = (): number => scopeRevision;

export const isScopeReady = (): boolean => activeScopeReady;

let cachedSearch: string | null = null;
let cachedRequestedScope: string | null = null;

/**
 * The `?scope=` value, re-parsed only when the raw query string changes.
 * `getActiveScopeId` runs per row (task/sprint filters) and per created task,
 * so re-parsing `URLSearchParams` on every call was measurable on large lists.
 */
const requestedScopeFromUrl = (): string | null => {
  if (typeof window === 'undefined') return null;
  const search = window.location.search;
  if (search !== cachedSearch) {
    cachedSearch = search;
    cachedRequestedScope = new URLSearchParams(search).get('scope');
  }
  return cachedRequestedScope;
};

export const getActiveScopeId = (): string => {
  const requested = requestedScopeFromUrl();
  if (requested) return requested;
  return activeScopeId ?? 'root';
};

export const isScopeInActiveSubtree = (scopeId?: string | null): boolean => {
  if (!scopeId) return true;
  if (!activeSubtreeIds || activeSubtreeIds.size === 0) return true;
  return activeSubtreeIds.has(scopeId);
};

/**
 * Whether a row belongs to the active scope itself (not its subtree).
 *
 * Sprint state is persisted per circle and the server evaluates a sprint's
 * membership, capacity and auto-close over exactly `scopeCircleId = scopeId`
 * (see the sprint start/close routes and `sprint-scheduler`). The client must
 * use the same definition, otherwise a parent scope would count descendant
 * tasks that the server never stores, and the two would disagree.
 */
export const isScopeInActiveScope = (scopeId?: string | null): boolean => {
  const activeScope = normalizeActiveScopeId(getActiveScopeId());
  // Mirror the server's `COALESCE("scopeCircleId", 'root') = scopeId` filter
  // exactly: a null/legacy-'root' row belongs to the literal 'root' scope, not
  // to the real root id the admin migration has not rewritten yet. Normalizing
  // the row scope to the real root would make the client count legacy rows the
  // server excludes.
  const rowScope = scopeId && scopeId !== 'root' ? scopeId : 'root';
  return rowScope === activeScope;
};
