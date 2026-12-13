import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useAccess } from '@/hooks/useAccess';
import {
  setActiveRootScopeId,
  setActiveScopeId,
  setActiveScopeReady,
  setActiveScopeSubtree,
} from '@/lib/scope-state';
import { configureCollaboration, initializeCollaboration } from '@/lib/collaboration';
import { subtreeScopeIds } from '@/lib/scope-tree';
import { eventBus } from '@/lib/events';
import { AccessContext } from './AccessContextDefinition';
import { ScopeContext, type ScopeContextValue } from './ScopeContextDefinition';

const isScopeBearing = (nodeType: string): boolean => nodeType !== 'role';

export const ScopeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const access = useContext(AccessContext);
  const { can } = useAccess();
  const circles = useMemo(() => access?.circles ?? [], [access?.circles]);
  const rootScopeId = access?.rootScopeId ?? 'root';
  const accessReady = Boolean(access && !access.loading && !access.error);

  const allowedScopes = useMemo(
    () =>
      circles.filter(
        (circle) => isScopeBearing(circle.nodeType) && can('circles', 'read', circle.id),
      ),
    [circles, can],
  );

  const defaultScopeId = useMemo(() => {
    if (allowedScopes.some((circle) => circle.id === rootScopeId)) return rootScopeId;
    return allowedScopes[0]?.id ?? rootScopeId;
  }, [allowedScopes, rootScopeId]);

  const requestedScopeId = useMemo(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('scope');
  }, []);

  const [scopeId, setScopeIdState] = useState(requestedScopeId ?? defaultScopeId);
  const byId = useMemo(() => new Map(circles.map((circle) => [circle.id, circle])), [circles]);
  const scopeAllowed =
    accessReady &&
    (allowedScopes.some((circle) => circle.id === scopeId) ||
      (circles.length === 0 && scopeId === rootScopeId));

  const subtreeIds = useMemo(
    () => subtreeScopeIds(circles, rootScopeId, scopeId),
    [circles, scopeId, rootScopeId],
  );

  setActiveScopeId(scopeId);
  setActiveRootScopeId(rootScopeId);
  setActiveScopeReady(scopeAllowed);
  setActiveScopeSubtree(scopeAllowed ? subtreeIds : []);

  useEffect(() => {
    if (!scopeAllowed) return;
    // Tell collaboration which resource rooms this user may join; the server
    // independently authorises each room, so this only avoids needless 403s.
    // `subtreeScopeIds` lets a parent-scope viewer subscribe to and aggregate
    // the readable subtree's per-(scope, resource) rooms.
    const accessConfig = { scopeId, rootScopeId, can, subtreeScopeIds: subtreeIds, circles };
    configureCollaboration(accessConfig);
    initializeCollaboration(accessConfig);
  }, [scopeId, scopeAllowed, rootScopeId, can, subtreeIds, circles]);

  const subtreeKey = subtreeIds.join('|');
  useEffect(() => {
    eventBus.publish("tasksChanged");
  }, [scopeId, scopeAllowed, subtreeKey]);

  useEffect(() => {
    if (!scopeAllowed) return;
    // Hooks that load at module import (frameworks) run before this provider has
    // resolved/defaulted the scope, and in browser-only mode there is no
    // collaboration-ready callback to correct them. Announce the resolved scope
    // so they can re-read against the real workspace root instead of the raw
    // `'root'` sentinel.
    eventBus.publish("scopeResolved", { scopeId, rootScopeId });
  }, [scopeId, scopeAllowed, rootScopeId]);

  useEffect(() => {
    if (!accessReady) return;
    if (allowedScopes.some((circle) => circle.id === scopeId)) return;
    setScopeIdState(defaultScopeId);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (defaultScopeId === rootScopeId) url.searchParams.delete('scope');
      else url.searchParams.set('scope', defaultScopeId);
      window.history.replaceState({}, document.title, url.toString());
    }
  }, [accessReady, allowedScopes, defaultScopeId, rootScopeId, scopeId]);

  const setScope = useCallback((nextScopeId: string) => {
    if (nextScopeId === scopeId || typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (nextScopeId === rootScopeId) url.searchParams.delete('scope');
    else url.searchParams.set('scope', nextScopeId);
    window.location.assign(url.toString());
  }, [rootScopeId, scopeId]);

  const scopePath = useMemo(() => {
    const path = [];
    const seen = new Set<string>();
    let current = byId.get(scopeId) ?? null;
    while (current && !seen.has(current.id)) {
      path.push(current);
      seen.add(current.id);
      current = current.parentId ? (byId.get(current.parentId) ?? null) : null;
    }
    return path;
  }, [byId, scopeId]);

  const visibleScopes = useMemo(() => {
    // Only circles the caller can actually read are selectable. `visibleScopeIds`
    // also returns unreadable ancestors (needed to draw a readable circle's
    // path), but offering those as scope buttons produces a dead end: selecting
    // one fails `scopeAllowed` and snaps back to the default scope.
    return allowedScopes;
  }, [allowedScopes]);

  const value = useMemo<ScopeContextValue>(() => ({
    scopeId,
    rootScopeId,
    scope: byId.get(scopeId) ?? null,
    scopePath,
    visibleScopes,
    setScope,
    ready: scopeAllowed,
  }), [scopeId, rootScopeId, byId, scopePath, visibleScopes, setScope, scopeAllowed]);

  return <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>;
};
