import type {
  BoardSnapshot,
  BoardSnapshotSummary,
  BoardSnapshotTrigger,
  BoardSnapshotType,
  CardGroup,
  DreamBoardEntity,
  DreamSnapshotContent,
  FertilizationBoardEntity,
  FertilizationSnapshotContent,
  FertilizationCard,
} from './persistence-types';
import { migrateOfflineVotes } from './board-migrations.js';
import { maskAnonymousComments } from './card-comments.js';
import { isCardAnonymous } from './board-cards.js';
import { resolveColumnOrder } from './column-order.js';
import { CURRENT_SCHEMA_VERSION } from './schema-version.js';

export const MAX_SNAPSHOTS_PER_BOARD = 25;
export const MAX_SNAPSHOT_TITLE_LENGTH = 120;
export const MAX_SNAPSHOT_PAYLOAD_BYTES = 5 * 1024 * 1024; // server reject
export const MAX_SNAPSHOT_TOTAL_BYTES = 3 * 1024 * 1024; // browser budget
// Snapshot import request limits shared by the server schema/body parser and
// the client batcher so tightening one side cannot let the other send an
// oversized request mid-restore.
export const MAX_SNAPSHOTS_PER_IMPORT = 1000;
export const MAX_SCOPES_PER_IMPORT = 1000;
export const MAX_SNAPSHOT_IMPORT_BODY_BYTES = 10 * 1024 * 1024;
// Upper bound for the single-response `includeContent` snapshot listing. Above
// this the route returns summaries and the client fetches content lazily, so a
// scope's whole history can never be serialized into one blocking response.
export const MAX_SNAPSHOT_INLINE_CONTENT_BYTES = 16 * 1024 * 1024;
// Staged restore sessions make a multi-request snapshot restore atomic: batches
// are accumulated without touching live history, then applied in one DB
// transaction. Bound their lifetime and size so abandoned sessions cannot grow
// without limit.
export const SNAPSHOT_IMPORT_SESSION_TTL_MS = 60 * 60 * 1000;
export const MAX_SNAPSHOT_IMPORT_SESSION_BYTES = 256 * 1024 * 1024;
export const MAX_SNAPSHOT_IMPORT_SESSION_BATCHES = 1000;

export const BOARD_SNAPSHOT_TYPES = ['dream', 'fertilization'] as const satisfies readonly BoardSnapshotType[];

/** Raised when a staged snapshot import session is missing, expired or owned by another user. */
export class SnapshotImportSessionNotFoundError extends Error {
  constructor() {
    super('Board snapshot import session not found or expired.');
    this.name = 'SnapshotImportSessionNotFoundError';
  }
}

/** Raised when a staged snapshot import session exceeds its batch or byte cap. */
export class SnapshotImportSessionLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotImportSessionLimitError';
  }
}

export type BoardSnapshotContent = DreamSnapshotContent | FertilizationSnapshotContent;
export type AnyBoardEntity = DreamBoardEntity | FertilizationBoardEntity;

/**
 * Resolve which scopes a snapshot import deletes and which scopes must be
 * re-pruned after inserting the payload. Shared by the SQLite, Postgres and
 * browser adapters so the destructive replacement rule cannot drift between
 * backends. An explicit empty `replaceScopes` list appends without deleting.
 */
export function resolveSnapshotImportScopes(
  snapshots: readonly BoardSnapshot[],
  replaceScopes?: readonly string[],
): { replaceScopes: Set<string>; pruneScopes: Set<string> } {
  const snapshotScopes = snapshots.map(snapshot => snapshot.scopeCircleId ?? 'root');
  const scopesToReplace = new Set(replaceScopes ?? snapshotScopes);
  return {
    replaceScopes: scopesToReplace,
    pruneScopes: new Set([...scopesToReplace, ...snapshotScopes]),
  };
}

/** Parse the persisted `scopes` column of an import session (array or JSON string). */
export function parseSnapshotImportSessionScopes(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((scope): scope is string => typeof scope === 'string');
  }
  if (typeof raw !== 'string' || raw.length === 0) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((scope): scope is string => typeof scope === 'string')
      : [];
  } catch {
    return [];
  }
}

/**
 * A staged import session is usable only by its owner and within the TTL.
 * Shared by the Postgres and SQLite adapters so the policy cannot drift.
 */
export function isSnapshotImportSessionActive<T extends { userId: string; createdAt: unknown }>(
  session: T | undefined,
  userId: string,
  now: number,
): session is T {
  return Boolean(session) &&
    session!.userId === userId &&
    now - Number(session!.createdAt) <= SNAPSHOT_IMPORT_SESSION_TTL_MS;
}

/**
 * Validate a staged batch against the session's batch-count and byte caps and
 * return the new accumulated byte total. Shared across adapters.
 */
export function assertSnapshotImportBatchWithinLimits(
  batchCount: number,
  totalBytes: number,
  payloadBytes: number,
): number {
  if (batchCount >= MAX_SNAPSHOT_IMPORT_SESSION_BATCHES) {
    throw new SnapshotImportSessionLimitError(
      `Snapshot import session exceeded the maximum of ${MAX_SNAPSHOT_IMPORT_SESSION_BATCHES} batches.`,
    );
  }
  if (totalBytes + payloadBytes > MAX_SNAPSHOT_IMPORT_SESSION_BYTES) {
    throw new SnapshotImportSessionLimitError(
      'Staged board snapshot import exceeds the session size limit; restore it in smaller backups.',
    );
  }
  return totalBytes + payloadBytes;
}

/** Accumulate the scopes touched by a staged import batch. */
export function accumulateSnapshotImportScopes(
  storedScopes: readonly string[],
  snapshots: readonly BoardSnapshot[],
  replaceScopes?: readonly string[],
): string[] {
  const scopes = new Set<string>(storedScopes);
  for (const snapshot of snapshots) scopes.add(snapshot.scopeCircleId ?? 'root');
  for (const scope of replaceScopes ?? []) scopes.add(scope);
  return [...scopes];
}

export interface SnapshotImportBatchRow {
  boardType: BoardSnapshotType;
  payload: unknown;
}

/**
 * Merge every staged batch of a session into one entry per board type,
 * collecting the scopes that must be replaced. Shared by both SQL adapters.
 */
export function mergeSnapshotImportBatches(
  rows: readonly SnapshotImportBatchRow[],
): Map<BoardSnapshotType, { snapshots: BoardSnapshot[]; replaceScopes: Set<string> }> {
  const byBoard = new Map<BoardSnapshotType, { snapshots: BoardSnapshot[]; replaceScopes: Set<string> }>();
  for (const row of rows) {
    const parsed = (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload) as {
      snapshots: BoardSnapshot[];
      replaceScopes?: string[];
    };
    const entry = byBoard.get(row.boardType) ?? { snapshots: [], replaceScopes: new Set<string>() };
    entry.snapshots.push(...parsed.snapshots);
    for (const scope of resolveSnapshotImportScopes(parsed.snapshots, parsed.replaceScopes).replaceScopes) {
      entry.replaceScopes.add(scope);
    }
    byBoard.set(row.boardType, entry);
  }
  return byBoard;
}

/** Raised when a snapshot was written by a newer app schema than we support. */
export class SnapshotSchemaVersionError extends Error {
  readonly schemaVersion: number;

  constructor(schemaVersion: number) {
    super(`Snapshot schema version ${schemaVersion} is newer than supported ${CURRENT_SCHEMA_VERSION}`);
    this.name = 'SnapshotSchemaVersionError';
    this.schemaVersion = schemaVersion;
  }
}

/**
 * Raised when a snapshot id does not exist in the active storage backend.
 * Typed so HTTP routes can map it to 404 without matching a message string
 * that is duplicated across the browser, postgres and sqlite adapters.
 */
export class BoardSnapshotNotFoundError extends Error {
  constructor() {
    super('Board snapshot not found.');
    this.name = 'BoardSnapshotNotFoundError';
  }
}

/**
 * Format a snapshot ISO timestamp for display. Falls back to the raw value when
 * the timestamp cannot be parsed (e.g. a malformed value from an imported
 * backup) so rendering history never throws on an invalid date.
 */
export function formatSnapshotTimestamp(iso: string, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function cloneContent<T>(content: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(content);
  }
  return JSON.parse(JSON.stringify(content)) as T;
}

export function extractBoardSnapshotContent(
  boardType: 'dream',
  board: DreamBoardEntity,
): DreamSnapshotContent;
export function extractBoardSnapshotContent(
  boardType: 'fertilization',
  board: FertilizationBoardEntity,
): FertilizationSnapshotContent;
export function extractBoardSnapshotContent(
  boardType: BoardSnapshotType,
  board: AnyBoardEntity,
): BoardSnapshotContent;
export function extractBoardSnapshotContent(
  boardType: BoardSnapshotType,
  board: AnyBoardEntity,
): BoardSnapshotContent {
  if (boardType === 'dream') {
    const dream = board as DreamBoardEntity;
    return {
      columns: dream.columns ?? [],
      columnOrder: dream.columnOrder,
      cards: dream.cards ?? [],
      groups: dream.groups ?? [],
      hiddenEdition: dream.hiddenEdition ?? false,
      votingMode: dream.votingMode ?? 'THUMBS_UP',
      votingPhase: dream.votingPhase ?? 'IDLE',
      ...(dream.maxPointsPerUser !== undefined ? { maxPointsPerUser: dream.maxPointsPerUser } : {}),
      isTimelineExpanded: dream.isTimelineExpanded ?? false,
      timeSortDirection: dream.timeSortDirection ?? 'nearest',
      ...(dream.showAllLinks !== undefined ? { showAllLinks: dream.showAllLinks } : {}),
      ...(dream.showOfflineVotesPanel !== undefined
        ? { showOfflineVotesPanel: dream.showOfflineVotesPanel }
        : {}),
      ...(dream.mjLabels !== undefined ? { mjLabels: dream.mjLabels } : {}),
    };
  }

  const fertilization = board as FertilizationBoardEntity;
  return {
    columns: fertilization.columns ?? [],
    columnOrder: fertilization.columnOrder,
    cards: fertilization.cards ?? [],
    groups: fertilization.groups ?? [],
    hiddenEdition: fertilization.hiddenEdition ?? false,
    votingMode: fertilization.votingMode ?? 'THUMBS_UP',
    votingPhase: fertilization.votingPhase ?? 'IDLE',
    ...(fertilization.maxPointsPerUser !== undefined
      ? { maxPointsPerUser: fertilization.maxPointsPerUser }
      : {}),
    ...(fertilization.showAllLinks !== undefined ? { showAllLinks: fertilization.showAllLinks } : {}),
    ...(fertilization.showOfflineVotesPanel !== undefined
      ? { showOfflineVotesPanel: fertilization.showOfflineVotesPanel }
      : {}),
    ...(fertilization.mjLabels !== undefined ? { mjLabels: fertilization.mjLabels } : {}),
  };
}

/**
 * Merge captured content into a live board. Content fields are replaced while
 * the live identity/session fields (`moderatorId`, `isSessionActive`,
 * `areCursorsVisible`) and the timer reset are preserved.
 */
export function mergeSnapshotContentIntoBoard(
  boardType: 'dream',
  current: DreamBoardEntity,
  content: DreamSnapshotContent,
): DreamBoardEntity;
export function mergeSnapshotContentIntoBoard(
  boardType: 'fertilization',
  current: FertilizationBoardEntity,
  content: FertilizationSnapshotContent,
): FertilizationBoardEntity;
export function mergeSnapshotContentIntoBoard(
  boardType: BoardSnapshotType,
  current: AnyBoardEntity,
  content: BoardSnapshotContent,
): AnyBoardEntity;
export function mergeSnapshotContentIntoBoard(
  boardType: BoardSnapshotType,
  current: AnyBoardEntity,
  content: BoardSnapshotContent,
): AnyBoardEntity {
  if (boardType === 'dream') {
    const dreamContent = content as DreamSnapshotContent;
    return {
      ...dreamContent,
      columnOrder: resolveColumnOrder(dreamContent.columns, dreamContent.columnOrder),
      groups: dreamContent.groups ?? [],
      moderatorId: current.moderatorId,
      isSessionActive: current.isSessionActive,
      areCursorsVisible: current.areCursorsVisible,
      timer: null,
    } as DreamBoardEntity;
  }

  const fertilizationContent = content as FertilizationSnapshotContent;
  return {
    ...fertilizationContent,
    columnOrder: resolveColumnOrder(fertilizationContent.columns, fertilizationContent.columnOrder),
    groups: fertilizationContent.groups ?? [],
    moderatorId: current.moderatorId,
    isSessionActive: current.isSessionActive,
    areCursorsVisible: current.areCursorsVisible,
    timer: null,
  } as FertilizationBoardEntity;
}

const TRIGGER_FALLBACK_LABELS: Record<BoardSnapshotTrigger, string> = {
  manual: 'Manual snapshot',
  'before-restart': 'Before restart',
  'before-restore': 'Before restore',
};

export function snapshotTriggerLabelKey(trigger: BoardSnapshotTrigger): string {
  return `boardHistory.trigger.${trigger}`;
}

/**
 * Default editable title, e.g. `Before restart · 07.12.2026, 16:40`.
 * `triggerLabel` lets callers pass a localized trigger name.
 */
export function defaultSnapshotTitle(
  trigger: BoardSnapshotTrigger,
  now: Date = new Date(),
  locale?: string,
  triggerLabel?: string,
): string {
  const label = triggerLabel || TRIGGER_FALLBACK_LABELS[trigger];
  let timestamp: string;
  try {
    timestamp = new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(now);
  } catch {
    timestamp = now.toISOString();
  }
  return `${label} · ${timestamp}`;
}

/**
 * Single source of truth for the hidden-edition visibility rule. Used by the
 * live card renderer and the snapshot masking so the two cannot drift and leak
 * (or over-mask) hidden content.
 */
export function isCardHiddenFromViewer(
  hiddenEdition: boolean,
  card: Pick<FertilizationCard, 'authorId' | 'isRevealed' | 'ownerId'>,
  viewerId: string | null,
): boolean {
  if (!hiddenEdition || card.isRevealed) return false;
  const ownerId = card.authorId ?? card.ownerId ?? null;
  if (ownerId == null) return true;
  return ownerId !== viewerId;
}

/**
 * A snapshot must stay masked whenever either the snapshot or the live board
 * is in hidden mode, so an older visible snapshot cannot leak content the
 * current board hides.
 */
export function snapshotHiddenMode(
  snapshotContent: Pick<BoardSnapshotContent, 'hiddenEdition'>,
  currentBoard: Pick<AnyBoardEntity, 'hiddenEdition'>,
): boolean {
  return Boolean(snapshotContent.hiddenEdition) || Boolean(currentBoard.hiddenEdition);
}

/**
 * Whether `viewerId` is the board's currently assigned moderator.
 *
 * This is the single source of truth for the hidden-edition history masking
 * exemption. It is derived from the live board assignment, never from a
 * page-level "moderator" flag: `DreamView` treats an unassigned board
 * (`moderatorId === null`) as an admin board and expands `isModerator` to every
 * viewer, which must not leak hidden-edition history. Only the assigned
 * moderator may view unmasked hidden-edition history.
 */
export function isSnapshotModerator(
  currentBoard: Pick<AnyBoardEntity, 'moderatorId'>,
  viewerId: string | null,
): boolean {
  return currentBoard.moderatorId != null && currentBoard.moderatorId === viewerId;
}

/**
 * Return a deep-cloned content where cards hidden from `viewerId` keep only
 * their structure (id, columnId, isRevealed); sensitive fields are stripped.
 *
 * Only the board's assigned moderator (see {@link isSnapshotModerator}) receives
 * the content unchanged. The exemption is read from `currentBoard.moderatorId`,
 * so an unassigned board (`moderatorId === null`) masks for everyone.
 */
export function maskSnapshotContentForViewer(
  content: BoardSnapshotContent,
  currentBoard: Pick<AnyBoardEntity, 'hiddenEdition' | 'moderatorId'>,
  viewerId: string | null,
): BoardSnapshotContent {
  const cloned = cloneContent(content) as BoardSnapshotContent;
  const maskVisibleCard = (card: FertilizationCard): FertilizationCard => {
    const withMaskedComments = card.comments?.length
      ? { ...card, comments: maskAnonymousComments(card.comments) }
      : card;
    if (isCardAnonymous(withMaskedComments)) {
      // Anonymous cards keep internal ownership in shared/raw board data for
      // editing; masked preview/export content hides it for display.
      return { ...withMaskedComments, authorId: null, ownerId: null, isAnonymous: true };
    }
    return withMaskedComments;
  };

  // Moderators and visible-mode snapshots only need anonymous ownership hidden.
  const hiddenMode =
    !isSnapshotModerator(currentBoard, viewerId) && snapshotHiddenMode(cloned, currentBoard);
  const cards = cloned.cards as FertilizationCard[];
  if (!hiddenMode) {
    return {
      ...cloned,
      cards: cards.map(maskVisibleCard),
    } as BoardSnapshotContent;
  }

  const maskedCards = cards.map(card => {
    if (isCardHiddenFromViewer(hiddenMode, card, viewerId)) {
      return {
        ...card,
        content: '',
        authorId: null,
        ownerId: null,
        isAnonymous: true,
        votes: {},
        offlineVotes: {},
        linkedCardIds: [],
        promotedTaskId: null,
        factTag: undefined,
        comments: [],
      };
    }
    return maskVisibleCard(card);
  });
  return { ...cloned, cards: maskedCards } as BoardSnapshotContent;
}

export function countSnapshotCards(content: BoardSnapshotContent): {
  cardCount: number;
  groupCount: number;
} {
  return {
    cardCount: content.cards?.length ?? 0,
    groupCount: content.groups?.length ?? 0,
  };
}

export function snapshotByteSize(content: BoardSnapshotContent): number {
  return new TextEncoder().encode(JSON.stringify(content)).length;
}

/**
 * Next snapshot `createdAt`, strictly greater than the newest stored snapshot
 * so a rapid/identical-millisecond save cannot be pruned as a tie-break loser,
 * nor sort below a future-dated imported snapshot and be pruned while the
 * caller still reports success. Shared so the ordering/pruning rule cannot
 * drift between storage backends.
 */
export function nextSnapshotCreatedAt(
  latestCreatedAtMs: number,
  nowMs: number = Date.now(),
): string {
  return new Date(Math.max(nowMs, latestCreatedAtMs + 1)).toISOString();
}

/**
 * Attach the derived metrics a stored snapshot carries (card/group counts and
 * serialized size). Single source of truth for the DB clients and the browser
 * adapter so the numbers cannot drift between storage backends.
 */
export function withSnapshotMetrics<T extends { content: BoardSnapshotContent }>(
  snapshot: T,
): T & { cardCount: number; groupCount: number; sizeBytes: number } {
  const { cardCount, groupCount } = countSnapshotCards(snapshot.content);
  return {
    ...snapshot,
    cardCount,
    groupCount,
    sizeBytes: snapshotByteSize(snapshot.content),
  };
}

/**
 * Column list shared by every board-snapshot summary/full query so a schema
 * change cannot drift between list, detail and content reads across adapters.
 */
export const BOARD_SNAPSHOT_SELECT_COLUMNS =
  '"id", "boardType", "scopeCircleId", "title", "createdAt", "createdBy", "createdByLabel", "trigger", ' +
  '"schemaVersion", "cardCount", "groupCount", "sizeBytes"';

/** Map a raw DB row (camelCase columns) to a snapshot summary. */
export function snapshotRowToSummary(row: Record<string, unknown>): BoardSnapshotSummary {
  return {
    id: String(row.id),
    boardType: row.boardType as BoardSnapshotType,
    title: String(row.title),
    createdAt: String(row.createdAt),
    createdBy: (row.createdBy as string | null) ?? null,
    createdByLabel: (row.createdByLabel as string | null) ?? null,
    trigger: row.trigger as BoardSnapshotSummary['trigger'],
    schemaVersion: Number(row.schemaVersion),
    cardCount: Number(row.cardCount),
    groupCount: Number(row.groupCount),
    sizeBytes: Number(row.sizeBytes),
    scopeCircleId: typeof row.scopeCircleId === 'string' ? row.scopeCircleId : 'root',
  };
}

/** Map a raw DB row and its already-parsed content to a full snapshot. */
export function snapshotRowToSnapshot(
  row: Record<string, unknown>,
  content: BoardSnapshot['content'],
): BoardSnapshot {
  return {
    ...snapshotRowToSummary(row),
    boardType: row.boardType as BoardSnapshotType,
    content,
  } as BoardSnapshot;
}

/**
 * Single migration entry point for snapshot content. Rejects snapshots written
 * by a newer schema, otherwise normalizes legacy card shapes.
 */
export function migrateBoardSnapshotContent(
  boardType: BoardSnapshotType,
  content: BoardSnapshotContent,
  snapshotSchemaVersion: number,
): BoardSnapshotContent {
  if (snapshotSchemaVersion > CURRENT_SCHEMA_VERSION) {
    throw new SnapshotSchemaVersionError(snapshotSchemaVersion);
  }
  void boardType;

  const cloned = cloneContent(content) as BoardSnapshotContent;
  return {
    ...cloned,
    groups: cloned.groups ?? ([] as CardGroup[]),
    cards: migrateOfflineVotes(cloned.cards as FertilizationCard[]),
  } as unknown as BoardSnapshotContent;
}

/** Whether restoring the content would change nothing visible. */
export function snapshotContentIsEmpty(content: BoardSnapshotContent): boolean {
  return (content.cards?.length ?? 0) === 0 && (content.groups?.length ?? 0) === 0;
}
