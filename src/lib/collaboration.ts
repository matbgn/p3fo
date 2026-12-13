import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import type { AccessLevel, AccessResource } from './access';
import { PERSISTENCE_CONFIG } from './persistence-config';
import { instrumentYjsProvider, instrumentYMap, instrumentDocTransactions, type InstrumentedYMap } from './yjs-telemetry';
import { getActiveScopeId, isScopeReady } from './scope-state';
import { isPublicVoteRoute } from './public-vote-route';
import {
  COLLAB_RESOURCE_KEYS,
  COLLAB_RESOURCE_ROOMS,
  presenceRoomName,
  publicVoteRoomName,
  resourceRoomName,
  rowScopeKey,
  type CollabResourceKey,
} from './collaboration-rooms';

/**
 * Collaboration documents.
 *
 * Rooms are per `(scope, resource)` (`p3fo-<scope>:<resource>`) and the server
 * authorises each room on that resource's read permission for that scope. Rows
 * are routed to the room of their own scope, so a member never receives a row
 * for a scope they cannot read.
 *
 * Three resources carry rows from many scopes at once (tasks, circles, votes).
 * A parent-scope viewer must see the readable subtree live, so those resources
 * are aggregated from one `Y.Doc` per readable scope room. The exported maps
 * (`yTasks`, `yCircles`, `yVote*`) are aggregate views over those docs: reads
 * union every connected room, and writes are routed to the row's own scope room
 * (or to a local-only fallback doc when the row's scope is not connected, so the
 * row is still readable locally without ever being broadcast to a room the user
 * cannot read).
 *
 * Board state, workspace config and the global control channel are scoped to a
 * single room (the active scope, or the workspace root) and use one doc each.
 */

/**
 * The presence document. Carries awareness. Circle rich-text fragments live in
 * the circle's own `:circles` room (see `getCircleRichTextBinding`); only an
 * unrecognized collaborative key falls back to this document.
 */
export const doc = new Y.Doc();
instrumentDocTransactions(doc);

type MapObserver = (event: Y.YMapEvent<unknown>, transaction: Y.Transaction) => void;

interface PendingOp {
  mapName: string;
  key: string;
  op: 'set' | 'delete';
  value?: unknown;
}

/**
 * One aggregate map view over every connected scope doc for a resource.
 *
 * Implements the subset of `Y.Map` the app uses so consumers (hooks,
 * components) do not need to know that the data is spread over several rooms.
 */
class AggregateYMap<T = unknown> implements InstrumentedYMap<T> {
  /** Underlying per-scope maps this view aggregates. */
  private sources = new Map<Y.Map<T>, true>();
  /** The observer attached per source, so it can be removed on teardown. */
  private sourceHandlers = new Map<Y.Map<T>, MapObserver>();
  private handlers = new Set<MapObserver>();
  /**
   * Which source currently owns each key. Rows are routed to exactly one doc,
   * so this turns the old "scan every connected scope" `get` into O(1) and
   * keeps per-row lookups (task observers, circle sync) linear instead of
   * quadratic in the number of subscribed scopes.
   */
  private keyOwner = new Map<string, Y.Map<T>>();
  /**
   * How many connected sources currently hold each key. Rows are single-owner
   * in the common case, so this lets a delete skip the "scan every other room
   * for a surviving copy" fallback entirely (the fallback previously ran for
   * every deleted key, making a bulk delete O(changedKeys x rooms)).
   */
  private keyCopies = new Map<string, number>();

  constructor(
    private readonly manager: AggregateResource,
    readonly mapName: string,
  ) {}

  /** True for the local-only fallback doc, which is never a room replacement. */
  private isFallbackSource(map: Y.Map<T>): boolean {
    return map.doc === this.manager.localDoc();
  }

  /** Called by the manager whenever a new scope doc is connected. */
  attachSource(map: Y.Map<T>): void {
    if (this.sources.has(map)) return;
    this.sources.set(map, true);
    // Seed the index from data the doc already holds (e.g. a reconnected room).
    // Only connected rooms are counted; the local fallback is not a replacement
    // candidate, so counting it would re-enable the per-key room scan.
    const countsFallback = !this.isFallbackSource(map);
    for (const key of map.keys()) {
      if (countsFallback) this.keyCopies.set(key, (this.keyCopies.get(key) ?? 0) + 1);
      if (!this.keyOwner.has(key)) this.keyOwner.set(key, map);
    }
    const sourceHandler: MapObserver = (event, transaction) => {
      const changes = event.changes.keys;
      for (const key of event.keysChanged) {
        const action = changes.get(key)?.action;
        if (countsFallback) {
          if (action === 'add') {
            this.keyCopies.set(key, (this.keyCopies.get(key) ?? 0) + 1);
          } else if (action === 'delete') {
            const copies = (this.keyCopies.get(key) ?? 1) - 1;
            if (copies > 0) this.keyCopies.set(key, copies);
            else this.keyCopies.delete(key);
          }
        }
        if (map.has(key)) {
          this.keyOwner.set(key, map);
        } else if (this.keyOwner.get(key) === map) {
          // The owner lost the key; fall back to another live room that still
          // has a copy. Never fall back to the local-only doc: it can hold a
          // pre-connection copy that would resurrect a remote delete. Only scan
          // when another room actually still holds a copy.
          const next =
            (this.keyCopies.get(key) ?? 0) > 0
              ? this.replacementSource(map, key)
              : undefined;
          if (next) this.keyOwner.set(key, next);
          else this.keyOwner.delete(key);
        }
      }
      for (const handler of this.handlers) handler(event as Y.YMapEvent<unknown>, transaction);
    };
    map.observe(sourceHandler as (event: Y.YMapEvent<T>, transaction: Y.Transaction) => void);
    this.sourceHandlers.set(map, sourceHandler);
  }

  /**
   * Find another live *room* source that still holds `key` after `exclude`
   * loses it. The local-only fallback is deliberately skipped: it holds rows
   * for scopes that were never connected (or stale pre-connection copies), so
   * treating it as a replacement would keep a row visible after an access
   * shrink and would undo a remote delete the room just applied.
   */
  private replacementSource(exclude: Y.Map<T>, key: string): Y.Map<T> | undefined {
    const fallback = this.manager.localDoc();
    for (const other of this.sources.keys()) {
      if (other === exclude) continue;
      if (other.doc === fallback) continue;
      if (other.has(key)) return other;
    }
    return undefined;
  }

  /**
   * Remove a disconnected scope's map from the aggregate. Unobserves the source
   * and re-points every key it owned to another connected copy (or drops the
   * key when no other source still has it), so a shrunk access set neither keeps
   * a stale row visible nor leaves the old map observed.
   */
  detachSource(map: Y.Map<T>): void {
    const handler = this.sourceHandlers.get(map);
    if (handler) {
      map.unobserve(handler as (event: Y.YMapEvent<T>, transaction: Y.Transaction) => void);
      this.sourceHandlers.delete(map);
    }
    if (!this.sources.has(map)) return;
    const countsFallback = !this.isFallbackSource(map);
    this.sources.delete(map);
    // Only the detached map's own keys can change owner, so walk those instead
    // of scanning every key in the aggregate. Scanning the whole index made a
    // shrink of S scopes O(S x totalRows) when several rooms dropped at once.
    for (const key of map.keys()) {
      if (countsFallback) {
        const copies = (this.keyCopies.get(key) ?? 1) - 1;
        if (copies > 0) this.keyCopies.set(key, copies);
        else this.keyCopies.delete(key);
      }
      if (this.keyOwner.get(key) !== map) continue;
      const next =
        (this.keyCopies.get(key) ?? 0) > 0
          ? this.replacementSource(map, key)
          : undefined;
      if (next) this.keyOwner.set(key, next);
      else this.keyOwner.delete(key);
    }
  }

  private underlying(): Y.Map<T>[] {
    return [...this.sources.keys()];
  }

  /** The doc currently holding `key`, if any (used to route a move/delete). */
  ownerDoc(key: string): Y.Doc | undefined {
    return this.keyOwner.get(key)?.doc ?? undefined;
  }

  get(key: string): T | undefined {
    return this.keyOwner.get(key)?.get(key);
  }

  set(key: string, value: T): void {
    this.manager.apply({ mapName: this.mapName, key, op: 'set', value });
  }

  delete(key: string): void {
    this.manager.apply({ mapName: this.mapName, key, op: 'delete' });
  }

  has(key: string): boolean {
    const owner = this.keyOwner.get(key);
    return owner ? owner.has(key) : false;
  }

  clear(): void {
    this.manager.clearMap(this.mapName);
  }

  observe(handler: (event: Y.YMapEvent<T>, transaction: Y.Transaction) => void): void {
    this.handlers.add(handler as MapObserver);
  }

  unobserve(handler: (event: Y.YMapEvent<T>, transaction: Y.Transaction) => void): void {
    this.handlers.delete(handler as MapObserver);
  }

  *keys(): IterableIterator<string> {
    // Resolve through `keyOwner` so every iteration path agrees with `get`/
    // `size`/`has`. Iterating the source maps directly and deduping by first
    // occurrence let a stale local-fallback copy (attached first) shadow the
    // fresh room copy, so `values()` and `get()` could disagree and the hooks
    // rebuilding module state from `values()` overwrote remote updates.
    yield* this.keyOwner.keys();
  }

  *values(): IterableIterator<T> {
    for (const [key, owner] of this.keyOwner) {
      const value = owner.get(key);
      if (value !== undefined) yield value;
    }
  }

  forEach(callback: (value: T, key: string, map: Y.Map<T>) => void): void {
    for (const [key, owner] of this.keyOwner) {
      const value = owner.get(key);
      if (value !== undefined) callback(value, key, owner);
    }
  }

  get size(): number {
    // `keyOwner` holds exactly one entry per unique key across every connected
    // source (it is seeded on attach and maintained by the observers), so this
    // stays O(1). Iterating `keys()` here made every `size` read O(total rows),
    // which `useHasTasks` calls on every `tasksChanged` event.
    return this.keyOwner.size;
  }

  toJSON(): Record<string, T> {
    const out: Record<string, T> = {};
    for (const [key, owner] of this.keyOwner) {
      const value = owner.get(key);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }

  /** Raw map for advanced usage; the first connected source, else the fallback. */
  get _raw(): Y.Map<T> {
    return this.underlying()[0] ?? (this.manager.localDoc().getMap(this.mapName) as Y.Map<T>);
  }
}

/**
 * Owns the per-scope docs for an aggregated resource and routes writes to the
 * doc of the row's scope. Also holds a local-only fallback doc for rows whose
 * scope is not connected (no provider, so nothing is broadcast).
 */
class AggregateResource {
  readonly docs = new Map<string, Y.Doc>(); // scopeKey -> connected doc
  readonly providers = new Map<string, WebsocketProvider>();
  private readonly maps = new Map<string, AggregateYMap>();
  private fallback: Y.Doc | null = null;
  private batch: PendingOp[] | null = null;

  constructor(
    readonly resource: CollabResourceKey,
    private readonly resolveScope: (mapName: string, key: string, value: unknown) => string | null,
  ) {
    for (const mapName of COLLAB_RESOURCE_ROOMS[resource].maps) {
      this.maps.set(mapName, new AggregateYMap(this, mapName));
    }
    this.attachDoc(this.localDoc());
  }

  getMap(mapName: string): AggregateYMap {
    let map = this.maps.get(mapName);
    if (!map) {
      map = new AggregateYMap(this, mapName);
      this.maps.set(mapName, map);
      for (const d of this.allDocs()) map.attachSource(d.getMap(mapName));
    }
    return map;
  }

  /** The local-only doc used for rows whose scope has no connected room. */
  localDoc(): Y.Doc {
    if (!this.fallback) {
      this.fallback = new Y.Doc();
      instrumentDocTransactions(this.fallback);
    }
    return this.fallback;
  }

  /** Replace the local fallback doc (public vote page routes to the public room). */
  setFallback(doc: Y.Doc): void {
    this.fallback = doc;
  }

  private allDocs(): Y.Doc[] {
    return [...this.docs.values(), this.localDoc()];
  }

  private docForScope(scopeKey: string): Y.Doc {
    return this.docs.get(scopeKey) ?? this.localDoc();
  }

  private attachDoc(doc: Y.Doc): void {
    for (const map of this.maps.values()) {
      map.attachSource(doc.getMap(map.mapName));
    }
  }

  addScope(scopeKey: string, doc: Y.Doc, provider: WebsocketProvider): void {
    this.docs.set(scopeKey, doc);
    this.providers.set(scopeKey, provider);
    this.attachDoc(doc);
  }

  /**
   * Disconnect a scope room this client may no longer read. Destroys the
   * provider (stopping y-websocket's reconnect loop) and the doc, and detaches
   * the scope's maps from the aggregate views so stale rows disappear.
   */
  removeScope(scopeKey: string): boolean {
    const doc = this.docs.get(scopeKey);
    const provider = this.providers.get(scopeKey);
    if (!doc && !provider) return false;
    this.docs.delete(scopeKey);
    this.providers.delete(scopeKey);
    if (doc) {
      for (const map of this.maps.values()) {
        map.detachSource(doc.getMap(map.mapName));
      }
    }
    try {
      provider?.destroy();
    } catch (error) {
      console.error(`Collaboration: Failed to close resource room ${scopeKey}`, error);
    }
    try {
      doc?.destroy();
    } catch {
      // A doc already destroyed by its provider is harmless.
    }
    return true;
  }

  apply(op: PendingOp): void {
    if (this.batch) {
      this.batch.push(op);
      return;
    }
    this.flush([op]);
  }

  transact<T>(fn: () => T): T {
    if (this.batch) return fn();
    this.batch = [];
    try {
      const result = fn();
      const ops = this.batch;
      this.batch = null;
      this.flush(ops);
      return result;
    } finally {
      if (this.batch) this.batch = null;
    }
  }

  /** Coalesce a burst of writes into one transaction per target doc. */
  private flush(ops: PendingOp[]): void {
    if (ops.length === 0) return;
    type Mutation = { deleted: boolean; value?: unknown };
    const byDoc = new Map<Y.Doc, Map<string, Map<string, Mutation>>>();

    const record = (doc: Y.Doc, mapName: string, key: string, mutation: Mutation) => {
      let mapByKey = byDoc.get(doc);
      if (!mapByKey) {
        mapByKey = new Map();
        byDoc.set(doc, mapByKey);
      }
      let keys = mapByKey.get(mapName);
      if (!keys) {
        keys = new Map();
        mapByKey.set(mapName, keys);
      }
      keys.set(key, mutation);
    };

    // Track owners moved earlier in this same batch so two writes to one key in
    // one transaction cannot leave a copy behind in the first target.
    const pendingOwner = new Map<string, Y.Doc | undefined>();
    const ownerKey = (mapName: string, key: string) => `${mapName}\u0000${key}`;

    for (const op of ops) {
      const slot = ownerKey(op.mapName, op.key);
      if (op.op === 'delete') {
        // A row lives in exactly one doc, so remove it from the doc that owns it
        // instead of every connected doc. Scanning all docs per delete made a
        // batch of D deletes O(D x connectedScopes); the owner index makes it
        // O(D). Only sweep when the owner is unknown (e.g. a delete for a key
        // this aggregate has not indexed yet).
        const owner = pendingOwner.has(slot)
          ? pendingOwner.get(slot)
          : this.maps.get(op.mapName)?.ownerDoc(op.key);
        if (owner) {
          record(owner, op.mapName, op.key, { deleted: true });
        } else {
          for (const doc of this.allDocs()) record(doc, op.mapName, op.key, { deleted: true });
        }
        pendingOwner.set(slot, undefined);
        continue;
      }
      const scopeKey = this.resolveScope(op.mapName, op.key, op.value) ?? 'local';
      const target = scopeKey === 'local' ? this.localDoc() : this.docForScope(scopeKey);
      // A row lives in exactly one doc, so clear it only from the doc that
      // currently owns it. Scanning every other doc per write made a batch of
      // T writes O(T x connectedScopes); the owner index makes it O(T).
      const previousOwner = pendingOwner.has(slot)
        ? pendingOwner.get(slot)
        : this.maps.get(op.mapName)?.ownerDoc(op.key);
      if (previousOwner && previousOwner !== target) {
        record(previousOwner, op.mapName, op.key, { deleted: true });
      }
      record(target, op.mapName, op.key, { deleted: false, value: op.value });
      pendingOwner.set(slot, target);
    }

    for (const [doc, mapByKey] of byDoc) {
      doc.transact(() => {
        for (const [mapName, keys] of mapByKey) {
          const map = doc.getMap(mapName);
          for (const [key, mutation] of keys) {
            if (mutation.deleted) {
              if (map.has(key)) map.delete(key);
            } else {
              map.set(key, mutation.value);
            }
          }
        }
      });
    }
  }

  clearMap(mapName: string): void {
    for (const doc of this.allDocs()) {
      doc.transact(() => doc.getMap(mapName).clear());
    }
  }

  clear(): void {
    for (const mapName of COLLAB_RESOURCE_ROOMS[this.resource].maps) this.clearMap(mapName);
  }
}

export interface CollaborationAccess {
  scopeId: string;
  rootScopeId: string;
  can: (resource: AccessResource, level: AccessLevel, scopeId?: string) => boolean;
  /** Structural subtree of `scopeId`; room subscriptions are drawn from it. */
  subtreeScopeIds?: readonly string[];
  circles?: ReadonlyArray<{ id: string; parentId?: string | null; nodeType?: string }>;
}

function voteScopeForVote(manager: AggregateResource, voteId: string | undefined): string | null {
  if (!voteId) return null;
  const proposal = manager.getMap('voteProposals').get(voteId) as
    | { scopeCircleId?: string | null }
    | undefined;
  if (!proposal) return null;
  // A legacy vote with a null/missing scope lives in the root room, matching
  // `rowScopeKey`/the server sanitizer (which treats a non-string as the `'root'`
  // sentinel). Returning null here routed the derived maps to the local fallback
  // while the proposal row went to the root room, so peers never saw their live
  // updates or deletions.
  return typeof proposal.scopeCircleId === 'string' ? proposal.scopeCircleId : 'root';
}

function createVotesManager(): AggregateResource {
  return new AggregateResource('votes', (mapName, key, value) => {
    const record = value as { scopeCircleId?: string | null; voteId?: string } | undefined;
    if (mapName === 'voteProposals') {
      // Same derivation as the server room-scope sanitizer.
      return rowScopeKey('votes', mapName, key, record ?? null) ?? 'root';
    }
    // Loops, responses, ranking and revision signals all carry a vote id; the
    // vote's scope decides which room owns the row.
    return voteScopeForVote(votesManager, record?.voteId);
  });
}

const tasksManager = new AggregateResource('tasks', (mapName, key, value) => {
  // Same derivation as the server's room-scope sanitizer: a null/missing scope
  // is the legacy root sentinel.
  return rowScopeKey('tasks', mapName, key, (value as { scopeCircleId?: unknown } | undefined) ?? null) ?? 'root';
});
const circlesManager = new AggregateResource('circles', (mapName, key, value) => {
  return rowScopeKey('circles', mapName, key, (value as Record<string, unknown> | undefined) ?? null);
});
const votesManager = createVotesManager();

const AGGREGATE_MANAGERS: Partial<Record<CollabResourceKey, AggregateResource>> = {
  tasks: tasksManager,
  circles: circlesManager,
  votes: votesManager,
};

/** Derived from the manager registry so the two lists cannot drift. */
const AGGREGATE_RESOURCES = new Set<CollabResourceKey>(
  Object.keys(AGGREGATE_MANAGERS) as CollabResourceKey[],
);

/** One doc per single-room resource (active scope, or workspace root). */
const singleDocs = {} as Record<CollabResourceKey, Y.Doc>;
const singleProviders = new Map<CollabResourceKey, WebsocketProvider>();
/** Room each single provider is currently bound to, so a scope change rebinds it. */
const singleProviderRooms = new Map<CollabResourceKey, string>();
for (const key of COLLAB_RESOURCE_KEYS) {
  if (AGGREGATE_RESOURCES.has(key)) continue;
  const singleDoc = new Y.Doc();
  instrumentDocTransactions(singleDoc);
  singleDocs[key] = singleDoc;
}

const boundSingleMaps: Record<string, InstrumentedYMap<unknown>> = {};
for (const key of COLLAB_RESOURCE_KEYS) {
  if (AGGREGATE_RESOURCES.has(key)) continue;
  for (const mapName of COLLAB_RESOURCE_ROOMS[key].maps) {
    boundSingleMaps[mapName] = instrumentYMap(singleDocs[key].getMap(mapName), mapName);
  }
}

/** The Y.Doc that owns a single-room resource's maps. */
const singleDocFor = (resource: CollabResourceKey): Y.Doc => singleDocs[resource];

/**
 * Run `fn` inside a transaction on the document(s) that own `resource`.
 */
export const transactResource = <T,>(resource: CollabResourceKey, fn: () => T): T => {
  const manager = AGGREGATE_MANAGERS[resource];
  if (manager) return manager.transact(fn);
  return singleDocFor(resource).transact(fn);
};

/** Aggregate maps for tasks/circles/votes. */
export const yTasks = tasksManager.getMap('tasks') as unknown as InstrumentedYMap<unknown>;
export const yCircles = circlesManager.getMap('circles') as unknown as InstrumentedYMap<unknown>;

/** Frameworks (single active-scope room, with rich-text fragments). */
export const frameworksDoc = singleDocFor('frameworks');
export const yFrameworks = boundSingleMaps.frameworks as InstrumentedYMap<unknown>;

/**
 * Collaborative rich-text fragment keys created on the frameworks doc.
 *
 * Y.Map.clear() does not touch XML fragments, so a scope rebind (or a read
 * revocation) that only cleared the maps would leave the previous scope's
 * framework text in the doc and upload it into the next room the doc connects
 * to. Tracking the keys lets the rebind path clear them in place without
 * swapping the doc (live editors hold fragment references).
 */
const frameworkFragmentKeys = new Set<string>();

export function getFrameworkFragment(key: string): Y.XmlFragment {
  frameworkFragmentKeys.add(key);
  return frameworksDoc.getXmlFragment(key);
}

function clearFrameworkFragments(doc: Y.Doc): void {
  if (frameworkFragmentKeys.size === 0) return;
  doc.transact(() => {
    for (const key of frameworkFragmentKeys) {
      const fragment = doc.getXmlFragment(key);
      if (fragment.length > 0) fragment.delete(0, fragment.length);
    }
  });
}


// Transparent salary board.
export const ySalaryState = boundSingleMaps.salaryState as InstrumentedYMap<unknown>;

// Dream board.
export const yDreamState = boundSingleMaps.dreamState as InstrumentedYMap<unknown>;
export const yDreamCards = boundSingleMaps.dreamCards as InstrumentedYMap<unknown>;
export const yDreamColumns = boundSingleMaps.dreamColumns as InstrumentedYMap<unknown>;

// Fertilization board.
export const yFertilizationState = boundSingleMaps.fertilizationState as InstrumentedYMap<unknown>;
export const yFertilizationCards = boundSingleMaps.fertilizationCards as InstrumentedYMap<unknown>;
export const yFertilizationColumns = boundSingleMaps.fertilizationColumns as InstrumentedYMap<unknown>;

// Cross-client user settings (root `users` read permission).
export const yUserSettings = boundSingleMaps.userSettings as InstrumentedYMap<unknown>;

// Workspace config + global control channel.
export const yAppSettings = boundSingleMaps.appSettings as InstrumentedYMap<unknown>;
export const ySystemState = boundSingleMaps.systemState as InstrumentedYMap<unknown>;

// Votes (aggregated across the readable subtree's vote rooms).
export const yVoteProposals = votesManager.getMap('voteProposals') as unknown as InstrumentedYMap<unknown>;
export const yVoteLoops = votesManager.getMap('voteLoops') as unknown as InstrumentedYMap<unknown>;
export const yVoteResponses = votesManager.getMap('voteResponses') as unknown as InstrumentedYMap<unknown>;
export const yVoteDraftRevisions = votesManager.getMap('voteDraftRevisions') as unknown as InstrumentedYMap<unknown>;
export const yVotePresenceRevisions = votesManager.getMap('votePresenceRevisions') as unknown as InstrumentedYMap<unknown>;
export const yVoteRankingState = votesManager.getMap('voteRankingState') as unknown as InstrumentedYMap<unknown>;

/**
 * Document-level view of the votes maps for code that uses `votesYDoc.transact`
 * and `votesYDoc.getMap(name)`. The maps themselves are the aggregate views.
 */
export const votesYDoc = {
  transact<T>(fn: () => T): T {
    return votesManager.transact(fn);
  },
  getMap(mapName: string): AggregateYMap {
    return votesManager.getMap(mapName);
  },
};

/**
 * The Y.Doc + provider a circle's rich-text fragments should live in.
 *
 * Fragments are stored inside the circle's own `p3fo-<circle>:circles` room, so
 * the server authorizes them on that circle's `circles` read/write permission.
 * When the circle's room is not connected (the user cannot read it, or it is a
 * newly created circle whose room has not opened yet) we fall back to the
 * circles local-only doc with no provider, so an edit is kept locally but never
 * broadcast to a room the caller was not authorized to join.
 */
export interface CircleRichTextBinding {
  doc: Y.Doc;
  provider: WebsocketProvider | null;
}

export function getCircleRichTextBinding(circleId: string): CircleRichTextBinding {
  const scopeDoc = circlesManager.docs.get(circleId);
  if (scopeDoc) {
    return { doc: scopeDoc, provider: circlesManager.providers.get(circleId) ?? null };
  }
  return { doc: circlesManager.localDoc(), provider: null };
}

// Presence provider and awareness are nullable - only initialized when NOT in
// browser-only mode.
export let provider: WebsocketProvider | null = null;// eslint-disable-next-line @typescript-eslint/no-explicit-any
export let awareness: any = null;

let presenceInitialized = false;
let collabAccess: CollaborationAccess | null = null;

/**
 * Resource seeding must run after the scope is known and the rooms exist: a
 * module-level `loadTasks()`/`loadCircles()`/`loadFrameworks()` usually resolves
 * before the access model loads, when collaboration is still disabled, and is
 * not re-run. Hooks register a reconcile here and it fires once the presence
 * provider and resource rooms are connected, so the shared maps are seeded from
 * the REST-loaded rows instead of starting empty.
 */
type CollaborationReadyListener = () => void;
const collaborationReadyListeners = new Set<CollaborationReadyListener>();

export function onCollaborationReady(listener: CollaborationReadyListener): () => void {
    collaborationReadyListeners.add(listener);
    if (isCollaborationEnabled() && !isPublicVoteRoute()) {
        try {
            listener();
        } catch (error) {
            console.error('Collaboration: ready listener failed', error);
        }
    }
    return () => {
        collaborationReadyListeners.delete(listener);
    };
}

function notifyCollaborationReady(): void {
    if (isPublicVoteRoute()) return;
    for (const listener of collaborationReadyListeners) {
        try {
            listener();
        } catch (error) {
            console.error('Collaboration: ready listener failed', error);
        }
    }
}

/**
 * The provider for a single-room resource (e.g. frameworks rich text).
 *
 * Aggregated resources (tasks/circles/votes) are never single-room, so they do
 * not have a provider here; callers use the aggregate manager instead.
 */
export const getResourceProvider = (resource: CollabResourceKey): WebsocketProvider | null => {
  return singleProviders.get(resource) ?? null;
};

const wsUrlForHost = (): string => {    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}/ws`;
};

const pendingManualScopes = new Set<string>();
let lastAccessCirclesRef: readonly unknown[] | null = null;

/**
 * Configure which resource rooms this client may join. Called by the scope
 * provider once the access model has loaded and again when the readable scope
 * set changes. Safe to call before or after `initializeCollaboration`.
 */
export function configureCollaboration(access: CollaborationAccess | null): void {
    // A new access snapshot may reclassify circles (a grant was revoked or a
    // circle deleted), so stop exempting manually-connected rooms from teardown.
    const nextCircles = access?.circles ?? null;
    if (nextCircles !== lastAccessCirclesRef) {
        lastAccessCirclesRef = nextCircles;
        pendingManualScopes.clear();
    }
    collabAccess = access;
    connectResourceRooms();
}

/**
 * Recompute and connect the rooms this client may join. Idempotent: it opens
 * missing rooms and, when the readable scope set has shrunk, disconnects rooms
 * the client may no longer read so y-websocket does not keep reconnecting them.
 * Single-room resources are guarded by `singleProviders`, aggregated rooms by
 * `manager.docs`.
 */
function connectResourceRooms(): void {
    if (!collabAccess) return;
    if (PERSISTENCE_CONFIG.FORCE_BROWSER || isPublicVoteRoute() || !isScopeReady()) return;
    const { scopeId, rootScopeId, can } = collabAccess;
    const subtree = collabAccess.subtreeScopeIds ?? [scopeId];
    const circleList = collabAccess.circles ?? [];
    const roleIds = new Set(circleList.filter((circle) => circle.nodeType === 'role').map((c) => c.id));

    for (const key of COLLAB_RESOURCE_KEYS) {
        const meta = COLLAB_RESOURCE_ROOMS[key];
        const manager = AGGREGATE_MANAGERS[key];
        if (manager) {
            const scopes = aggregateScopesFor(key, scopeId, rootScopeId, subtree, roleIds, can);
            const desired = new Set(scopes);
            for (const scope of scopes) {
                connectAggregateRoom(manager, scope);
            }
            for (const existing of [...manager.docs.keys()]) {
                if (desired.has(existing)) continue;
                // The public vote room shares the presence provider and fallback
                // doc; never tear it down through the access reconcile path.
                if (existing.startsWith('public:')) continue;
                // A just-created circle's room is connected before the access
                // snapshot can authorize it; keep it until the next snapshot.
                if (pendingManualScopes.has(`${key}\u0000${existing}`)) continue;
                manager.removeScope(existing);
            }
            continue;
        }
        // Single room per resource, scoped to the active scope or the root.
        const permissionScope = meta.scope === 'root' ? rootScopeId : scopeId;
        const readLevel = meta.readLevel ?? 'read';
        const allowed = meta.readAuthenticated || can(meta.resource as AccessResource, readLevel, permissionScope);
        if (!allowed) {
            const existing = singleProviders.get(key);
            if (existing) {
                try {
                    existing.destroy();
                } catch {
                    // Provider already torn down.
                }
                singleProviders.delete(key);
                singleProviderRooms.delete(key);
            }
            // Revoked read access must also drop the rows already synced into
            // the single doc. Destroying the provider stops new updates but
            // leaves its maps in memory, so components would keep reading stale
            // protected board/settings data.
            const revokedDoc = singleDocs[key];
            revokedDoc.transact(() => {
                for (const mapName of COLLAB_RESOURCE_ROOMS[key].maps) {
                    revokedDoc.getMap(mapName).clear();
                }
            });
            // Rich-text fragments are outside the maps; leaving them would
            // upload the revoked scope's text into the next room this doc joins.
            if (key === 'frameworks') clearFrameworkFragments(revokedDoc);
            continue;
        }
        const room = resourceRoomName(permissionScope, key);
        const existingProvider = singleProviders.get(key);
        if (existingProvider) {
            // The active scope (or workspace root) moved without a reload. The
            // provider must follow the new room, otherwise boards/frameworks/
            // settings keep broadcasting to the previous scope while REST reads
            // and writes the new one. Clear the doc first so its previous-room
            // rows are not pushed into the new room; the client repopulates from
            // REST (authoritative) on the scope event.
            if (singleProviderRooms.get(key) === room) continue;
            try {
                existingProvider.destroy();
            } catch {
                // Provider already torn down.
            }
            singleProviders.delete(key);
            singleProviderRooms.delete(key);
            const scopeDoc = singleDocs[key];
            scopeDoc.transact(() => {
                for (const mapName of COLLAB_RESOURCE_ROOMS[key].maps) {
                    scopeDoc.getMap(mapName).clear();
                }
            });
            // The previous room's framework rich text lives outside the maps, so
            // clear it too or it would sync into the new scope's room.
            if (key === 'frameworks') clearFrameworkFragments(scopeDoc);
        }
        try {
            const resourceProvider = new WebsocketProvider(wsUrlForHost(), room, singleDocs[key]);
            instrumentYjsProvider(resourceProvider, room);
            singleProviders.set(key, resourceProvider);
            singleProviderRooms.set(key, room);
        } catch (error) {
            console.error(`Collaboration: Failed to initialize resource room ${room}`, error);
        }
    }
}

/**
 * Connect the circles room for circles that appeared after the initial room set
 * was computed (createCircle). The caller must invoke this before writing the
 * circle so the write routes into the room instead of the local-only fallback.
 *
 * Readability is intentionally not checked here: the access model is a snapshot
 * taken before the new circle existed, so it cannot yet authorize the new id
 * (its parent chain is missing). The server independently authorizes the room on
 * that circle's read permission, so an unauthorized upgrade is simply rejected.
 */
export function ensureCircleScopeRooms(
    circles: ReadonlyArray<{ id: string; nodeType?: string }>,
): void {
    if (!collabAccess) return;
    if (PERSISTENCE_CONFIG.FORCE_BROWSER || isPublicVoteRoute() || !isScopeReady()) return;
    if (!presenceInitialized) return;
    for (const circle of circles) {
        if (circle.nodeType === 'role') continue;
        if (connectAggregateRoom(circlesManager, circle.id)) {
            pendingManualScopes.add(`circles\u0000${circle.id}`);
        }
    }
}

/**
 * Which scope rooms an aggregated resource subscribes to for the active view.
 *
 * Tasks, votes and circles all follow the active scope's readable subtree.
 * Ancestors needed only for the path, and circles in sibling branches, are left
 * local-only / REST-backed and re-subscribe when the user navigates there.
 */
function aggregateScopesFor(
    resource: CollabResourceKey,
    scopeId: string,
    rootScopeId: string,
    subtree: readonly string[],
    roleIds: ReadonlySet<string>,
    can: CollaborationAccess['can'],
): string[] {
    if (resource === 'circles') {
        // Only the active scope's readable subtree needs live circle rooms. A
        // root/mid-level viewer previously opened one WebSocket + Y.Doc per
        // *readable* circle (the whole workspace for a root viewer); the other
        // branches are rendered from the REST-loaded list and re-subscribe when
        // the user navigates to them.
        const scopes = new Set<string>();
        for (const id of subtree) {
            if (id === 'root') continue; // sentinel, not a circle row
            if (roleIds.has(id)) continue;
            if (can('circles', 'read', id)) scopes.add(id);
        }
        return [...scopes];
    }
    const scopes = new Set<string>();
    for (const scope of subtree) {
        if (roleIds.has(scope)) continue;
        // The legacy root sentinel is served by a root viewer's own room.
        if (scope === 'root') {
            if (scopeId === rootScopeId) scopes.add('root');
            continue;
        }
        if (can(resource as AccessResource, 'read', scope)) scopes.add(scope);
    }
    return [...scopes];
}

function connectAggregateRoom(manager: AggregateResource, scopeKey: string): boolean {
    if (manager.docs.has(scopeKey)) return false;
    const room = resourceRoomName(scopeKey, manager.resource);
    try {
        const scopeDoc = new Y.Doc();
        instrumentDocTransactions(scopeDoc);
        const resourceProvider = new WebsocketProvider(wsUrlForHost(), room, scopeDoc);
        instrumentYjsProvider(resourceProvider, room);
        manager.addScope(scopeKey, scopeDoc, resourceProvider);
        return true;
    } catch (error) {
        console.error(`Collaboration: Failed to initialize resource room ${room}`, error);
        return false;
    }
}

/**
 * Initialize collaboration features (presence provider and awareness).
 */
export function initializeCollaboration(access?: CollaborationAccess): void {
    if (access) collabAccess = access;
    if (PERSISTENCE_CONFIG.FORCE_BROWSER) {
        console.log('Collaboration: Disabled (browser-only mode)');
        return;
    }
    if (isPublicVoteRoute()) {
        return;
    }
    if (!isScopeReady()) {
        return;
    }
    if (presenceInitialized) {
        connectResourceRooms();
        return;
    }

    try {
        const room = presenceRoomName(getActiveScopeId());
        provider = new WebsocketProvider(wsUrlForHost(), room, doc);
        awareness = provider.awareness;
        instrumentYjsProvider(provider, room);
        presenceInitialized = true;
        console.log(`Collaboration: Initialized presence room ${room}`);
        connectResourceRooms();
        // Seed the REST-loaded rows into the now-connected resource rooms.
        notifyCollaborationReady();
    } catch (error) {
        console.error('Collaboration: Failed to initialize WebSocket provider', error);
    }
}

export function initializeVoteCollaboration(slug: string): void {
    if (PERSISTENCE_CONFIG.FORCE_BROWSER || !slug || presenceInitialized) return;
    try {
        const room = publicVoteRoomName(slug);
        const publicDoc = new Y.Doc();
        instrumentDocTransactions(publicDoc);
        provider = new WebsocketProvider(wsUrlForHost(), room, publicDoc);
        awareness = provider.awareness;
        instrumentYjsProvider(provider, room);
        // The public room is unauthenticated and carries one vote's live rows.
        // Route its writes to the public doc instead of a scope room the visitor
        // cannot join, and include it in the votes aggregate for reads.
        votesManager.setFallback(publicDoc);
        votesManager.addScope(`public:${slug}`, publicDoc, provider);
        presenceInitialized = true;
        console.log(`Collaboration: Initialized vote room ${room}`);
    } catch (error) {
        console.error('Collaboration: Failed to initialize vote WebSocket provider', error);
    }
}

/**
 * Check if collaboration features are available.
 */
export function isCollaborationEnabled(): boolean {
    return !PERSISTENCE_CONFIG.FORCE_BROWSER && presenceInitialized;
}

/**
 * Check if the collaboration provider is actually connected and has completed
 * its initial sync.
 */
export function isCollaborationConnected(): boolean {
    return isCollaborationEnabled() && provider !== null && provider.wsconnected && provider.synced;
}

/**
 * Clear every data resource map across its owning document(s). Used by the
 * global CLEAR_ALL path and the reset action. Derived from the room registry so
 * a newly added circle-scoped resource cannot be forgotten.
 */
export function clearCollaborationDocuments(): void {
    for (const resource of COLLAB_RESOURCE_KEYS) {
        const meta = COLLAB_RESOURCE_ROOMS[resource];
        // Board/salary/framework resources live in circle-scoped rooms, so every
        // connected scope room must be cleared. The root user-settings room also
        // holds per-user data that CLEAR_ALL wipes from the database; leaving it
        // in the server's Yjs doc would let reconnecting clients reload stale
        // settings after a wipe. Workspace config and the control channel are
        // deliberately left intact.
        const shouldClear = meta.scope === 'circle' || resource === 'userSettings';
        if (!shouldClear) continue;
        const manager = AGGREGATE_MANAGERS[resource];
        if (manager) {
            manager.clear();
            continue;
        }
        transactResource(resource, () => {
            for (const mapName of meta.maps) {
                singleDocs[resource].getMap(mapName).clear();
            }
        });
    }
}
