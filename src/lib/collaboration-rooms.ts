/**
 * Single source of truth for Yjs room names and the resource each room carries.
 *
 * The old design put every resource map (tasks, salary, dream, boards, votes,
 * frameworks, user settings) into one per-scope room. That meant any client that
 * could read *one* resource received live data for *all* of them. Rooms are now
 * split per resource and the server gates each room on that resource's read
 * permission, so a client only ever receives the maps it is allowed to read.
 *
 * This module is imported by both the browser (`@/lib/collaboration-rooms`) and
 * the server (`../src/lib/collaboration-rooms.js`); keep it free of runtime
 * dependencies beyond type imports and zero-dependency constant modules so both
 * builds can use it.
 */

import { VOTE_SCOPED_YJS_MAPS } from './vote-yjs-maps.js';

export type CollabResourceKey =
  | 'tasks'
  | 'circles'
  | 'dream'
  | 'fertilization'
  | 'votes'
  | 'salary'
  | 'frameworks'
  | 'userSettings'
  | 'workspace'
  | 'system';

export type CollabAccessLevel = 'read' | 'write' | 'manage';

export interface CollabResourceRoom {
  /** Access resource the caller must be able to read to join the room. */
  resource: string;
  /** `root` resources are checked against the workspace root scope, not the room scope. */
  scope: 'circle' | 'root';
  /** Yjs map names carried by this room. Kept in sync with the client bindings. */
  maps: readonly string[];
  /**
   * Root rooms that every authenticated user may read (workspace config and the
   * global control channel). Reads are gated on authentication only; writes use
   * `write` below. Without this, workspace-global commands like CLEAR_ALL could
   * not reach non-admin clients, and a writable presence room would let any
   * circle editor inject them.
   */
  readAuthenticated?: boolean;
  /**
   * Permission level required to *read* this room. Defaults to `read`. A room
   * that carries every user's private settings must use `manage` because a
   * shared Yjs map cannot scope a row to the connecting user; see
   * `userSettings` below.
   */
  readLevel?: CollabAccessLevel;
  /** Permission required to write to this room. Defaults to `resource`/`write`. */
  write?: { resource: string; level: CollabAccessLevel };
  /**
   * True when each row in this room's maps carries its own `scopeCircleId` (or
   * is keyed by a scope-bearing id). The server room sanitizer and the row
   * router both read this flag, so a new row-scoped resource cannot be added to
   * one path and forgotten by the other.
   */
  rowScoped?: boolean;
}

export const COLLAB_RESOURCE_ROOMS: Record<CollabResourceKey, CollabResourceRoom> = {
  tasks: { resource: 'tasks', scope: 'circle', maps: ['tasks'], rowScoped: true },
  circles: { resource: 'circles', scope: 'circle', maps: ['circles'], rowScoped: true },
  dream: {
    resource: 'boards.dream',
    scope: 'circle',
    maps: ['dreamState', 'dreamCards', 'dreamColumns'],
  },
  fertilization: {
    resource: 'boards.fertilization',
    scope: 'circle',
    maps: ['fertilizationState', 'fertilizationCards', 'fertilizationColumns'],
  },
  votes: {
    resource: 'votes',
    scope: 'circle',
    // Derive the vote-scoped maps from the reset/clear registry so a new map
    // cannot be cleared in one place and left live in another.
    maps: ['voteProposals', ...VOTE_SCOPED_YJS_MAPS],
    rowScoped: true,
  },
  salary: { resource: 'salary', scope: 'circle', maps: ['salaryState'] },
  frameworks: { resource: 'frameworks', scope: 'circle', maps: ['frameworks'], rowScoped: true },
  // The room carries every user's settings row, so it cannot be gated on the
  // `users:read` REST list. REST serves another user's settings only to a
  // `users:manage` holder (a user always sees their own through self routes),
  // so the live room matches that rule. A shared Yjs map cannot filter rows per
  // connection, hence `manage` rather than read-or-self.
  userSettings: { resource: 'users', scope: 'root', maps: ['userSettings'], readLevel: 'manage' },
  // Workspace config is read by every signed-in client (GET /api/settings only
  // requires authentication) but written only by workspace.settings managers.
  workspace: {
    resource: 'workspace.settings',
    scope: 'root',
    maps: ['appSettings'],
    readAuthenticated: true,
    write: { resource: 'workspace.settings', level: 'manage' },
  },
  // The global control channel (CLEAR_ALL). Every signed-in client must receive
  // it so stale local persistence cannot resurrect cleared data, but only
  // data.clear managers may publish it.
  system: {
    resource: 'data.clear',
    scope: 'root',
    maps: ['systemState'],
    readAuthenticated: true,
    write: { resource: 'data.clear', level: 'manage' },
  },
};

export const COLLAB_RESOURCE_KEYS = Object.keys(
  COLLAB_RESOURCE_ROOMS,
) as CollabResourceKey[];

/**
 * Resource keys whose rows carry a per-row scope, derived from the registry.
 * The server room sanitizer reads this instead of a hand-maintained list so a
 * new row-scoped resource is sanitized on the same commit that routes it.
 */
export const ROW_SCOPED_RESOURCE_KEYS: ReadonlySet<string> = new Set(
  COLLAB_RESOURCE_KEYS.filter((key) => COLLAB_RESOURCE_ROOMS[key].rowScoped === true),
);

/** The awareness / rich-text room. Carries no resource data maps. */
export const presenceRoomName = (scopeId: string | null | undefined): string =>
  `p3fo-${scopeId || 'root'}`;

/**
 * The scope key a row belongs to inside a per-(scope, resource) room.
 *
 * Shared by the browser router (which decides which room a write is sent to)
 * and the server room-scope sanitizer (which deletes rows whose own scope does
 * not match the room). Keeping one definition is what stops a legitimately
 * written row from being routed to one room and then deleted by the server as a
 * mismatch. Returns `null` for maps without a per-row scope, or for a removed
 * key.
 */
export function rowScopeKey(
  resource: string,
  mapName: string,
  key: string,
  value: { scopeCircleId?: unknown } | null,
): string | null {
  if (resource === 'tasks' || resource === 'frameworks') {
    if (!value) return null; // removed key, nothing to compare
    return typeof value.scopeCircleId === 'string' ? value.scopeCircleId : 'root';
  }
  if (resource === 'circles') {
    // The map key is the circle id, which is the row's own scope.
    return value ? key : null;
  }
  if (resource === 'votes') {
    // Only the proposal row carries an explicit scope; the derived vote maps are
    // keyed by vote id and inherit whichever room they live in.
    if (mapName !== 'voteProposals' || !value) return null;
    return typeof value.scopeCircleId === 'string' ? value.scopeCircleId : 'root';
  }
  return null;
}

/** A per-resource data room, e.g. `p3fo-<scope>:salary`. */
export const resourceRoomName = (
  scopeId: string | null | undefined,
  resource: CollabResourceKey,
): string => `${presenceRoomName(scopeId)}:${resource}`;

/**
 * The unauthenticated room a public vote page joins.
 *
 * Scope rooms are always named `p3fo-<scope>` / `p3fo-<scope>:<resource>` (the
 * literal `p3fo-` prefix). A scope id is caller-supplied and could therefore
 * begin with `vote-`, so a `p3fo-vote-*` public namespace was indistinguishable
 * from the presence/resource rooms of a circle whose id starts with `vote-`.
 * That made such a scope's authenticated rooms parse as unauthenticated public
 * vote rooms. Using `p3fo:vote:` (colon, not hyphen) is disjoint from every
 * scope room, because the scope templates can only ever emit `p3fo-`.
 */
const PUBLIC_VOTE_ROOM_PREFIX = 'p3fo:vote:';

export const publicVoteRoomName = (slug: string): string =>
  `${PUBLIC_VOTE_ROOM_PREFIX}${slug}`;

export type ParsedRoom =
  | { kind: 'public-vote'; slug: string }
  | { kind: 'presence'; scopeId: string }
  | { kind: 'resource'; scopeId: string; resource: string; meta: CollabResourceRoom };

/**
 * Parse a normalized room name (the `ws/` prefix is already stripped).
 * Returns `null` for names this server does not handle.
 */
export const parseRoomName = (docName: string): ParsedRoom | null => {
  // Backward-compatible grace path for tabs still running the pre-split bundle
  // (and old replicas) that connect to the single `p3fo-room`. Map it to the
  // root presence room so those clients keep awareness/rich-text instead of
  // being rejected with a 403 during a rolling deploy. Resource maps are not
  // served there, so REST remains the source of truth for their data.
  if (docName === 'p3fo-room') return { kind: 'presence', scopeId: 'root' };
  if (docName.startsWith(PUBLIC_VOTE_ROOM_PREFIX)) {
    return { kind: 'public-vote', slug: docName.slice(PUBLIC_VOTE_ROOM_PREFIX.length) };
  }
  if (!docName.startsWith('p3fo-')) return null;
  const rest = docName.slice('p3fo-'.length);
  const colon = rest.indexOf(':');
  const rawScope = colon === -1 ? rest : rest.slice(0, colon);
  const scopeId = rawScope || 'root';
  if (colon === -1) return { kind: 'presence', scopeId };
  const resource = rest.slice(colon + 1);
  const meta = COLLAB_RESOURCE_ROOMS[resource as CollabResourceKey];
  if (!meta) return null;
  return { kind: 'resource', scopeId, resource, meta };
};
