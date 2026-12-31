import { setupTelemetryErrorHandler, flushTelemetry } from './telemetry.js';
import express, { Request, Response, NextFunction } from 'express';
import compression from 'compression';
import cors from 'cors';
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { createDbClient } from './db/index.js';
import { DbClient } from './db/index.js';
import {
  planDoneRecurrenceSubtasks,
  prepareDoneRecurrenceSubtaskSplit,
  rollbackDoneRecurrenceSplitAttempt,
  writeDoneRecurrenceSubtaskChanges,
} from './db/done-recurrence-backfill.js';
import { ensureWorkspaceRoot } from './workspace-root.js';
import { APP_VERSION } from './version.js';
import type { UserWorkloadRow } from './db/index.js';
import { pokerRevealedProposalIdsSignature } from './db/index.js';
import { mergeServerOwnedSprintArtifacts } from './db/sprint-artifact-merge.js';
import { VoteKind, VoteLoop, VoteModerator, VoteResponseEntity, VoteRankingSubmission, PomodoroSession } from '../src/lib/persistence-types.js';
import { normalizeCardOwnerFields } from '../src/lib/board-cards.js';
import { parseSingleClientAwarenessFrame } from '../src/lib/awareness-guard.js';
import type { TaskEntity, VoteRankingBallot, VoteEntity, VoteRankingResult, BoardSnapshot, CreateBoardSnapshotInput, AccessGrantEntity, AccessRoleEntity, CircleEntity, ReminderEntity, UserSettingsEntity } from '../src/lib/persistence-types.js';
import { createDefaultAccessRoles, mergeDefaultAccessRoles, mergeSystemRole, systemRoleDefinitionChanged, OWNER_ROLE_ID, MEMBER_ROLE_ID } from '../src/lib/access/defaults.js';
import { createAccessEvaluator, effectiveAccessLevel, expandAccessRoles, hasEffectiveOwner, hasOwnerGrant } from '../src/lib/access/evaluate.js';
import { decideAccessProvisioning } from '../src/lib/access/provisioning.js';
import { hasEffectiveOwnerConsideringDemo, withDemoOwnerGrant } from '../src/lib/access/demo-owner.js';
import { ACCESS_RESOURCE_META, ACCESS_RESOURCES, uniqueResources, type AccessResource } from '../src/lib/access/resources.js';
import { ACCESS_LEVEL_RANK, DEFAULT_ROOT_SCOPE_ID } from '../src/lib/access/types.js';
import type { AccessLevel } from '../src/lib/access/types.js';
import { computeIndividualMetrics, findMetricUser, resolveUserTaskRefs } from '../src/lib/individual-metrics.js';
import {
  nearestScopeId,
  normalizeRootScopeId as normalizeScopeSentinel,
  pickOrganizationRootId,
  resolveRootScopeId,
  resolveScopeSnapshot,
  scopeBearingIds as sharedScopeBearingIds,
  visibleScopeIds,
} from '../src/lib/scope-tree.js';
import {
  COLLAB_RESOURCE_ROOMS,
  ROW_SCOPED_RESOURCE_KEYS,
  parseRoomName,
  publicVoteRoomName,
  resourceRoomName,
  rowScopeKey,
} from '../src/lib/collaboration-rooms.js';
import {
  assertAuthConfiguration,
  authMode,
  buildClearSessionCookie,
  buildOidcStateCookie,
  buildSessionCookie,
  clearSessionLookupCache,
  createSession,
  devUserId,
  isSecureRequest,
  readOidcStateCookie,
  resolveAuth,
  resolveAuthFromCookieHeader,
  revokeSessionFromRequest,
} from './auth/session.js';
import {
  buildLoginRedirect,
  completeLogin,
  isOidcConfigured,
  safeReturnTo,
} from './auth/oidc.js';
import { resolveMcpAuth, type McpAuthResult } from './auth/mcp.js';
import { CURRENT_SCHEMA_VERSION } from '../src/lib/schema-version.js';
import { computeQliAggregate } from '../src/lib/qol-scoring.js';
import {
  BOARD_SNAPSHOT_TYPES,
  BoardSnapshotNotFoundError,
  MAX_SCOPES_PER_IMPORT,
  MAX_SNAPSHOTS_PER_IMPORT,
  MAX_SNAPSHOT_IMPORT_BODY_BYTES,
  MAX_SNAPSHOT_INLINE_CONTENT_BYTES,
  MAX_SNAPSHOT_PAYLOAD_BYTES,
  MAX_SNAPSHOT_TITLE_LENGTH,
  SnapshotImportSessionLimitError,
  SnapshotImportSessionNotFoundError,
} from '../src/lib/board-snapshots.js';
import type { SprintStateEntity } from '../src/lib/sprint-types.js';
import {
  hasPrivateAttendeeFields,
  hidePokerValueForVote,
  isVoteAnonymous,
  pokerProposalIdIsRevealed,
  pokerProposalIsRevealed,
  pokerValuesAreHidden,
  redactRankingSubmissionForBackup,
  redactVoteResponseForVote,
  redactVoteResponsesForVote,
  shareVoteResponse,
  stripPokerValue,
  voterAlias,
  voteResponseCarriesDisplayName,
} from '../src/lib/vote-ranking.js';
import {
  WHO5_QUESTIONS,
  applyClose,
  applyReopen,
  buildScopeSnapshot,
  buildSprintRetroStatus,
  buildWellbeingAggregate,
  buildWellbeingStatus,
  canEditWellbeingResponse,
  createEmptySprintState,
  isRetroRevealed,
  isTerminalTask,
  normalizeRetroContribution,
  previousClosedTargetPoints,
  reopenBlockedReason,
  scopeSprintTargetUpdates,
  startSprint,
  type SprintEntity,
  type SprintRetroAuthor,
  type SprintRetroContributionExport,
  type SprintRetroStatus,
} from '../src/lib/sprint-types.js';
import { captureSprintDrivingMetrics, who5CaptureFields } from '../src/lib/driving-metrics.js';
import { toMetricTasks, toTimeMs } from '../src/lib/metrics.js';
import {
  collectLiveDescendantsMany,
  doneRecurrenceSplit,
  hasRecurrenceRule,
  isDoneRecurrenceSplitCandidate,
  isOwnedOccurrence,
  isSeriesStopTransition,
  isSplitExceptionFor,
  occurrenceId,
  resolveDoneRecurrenceAnchor,
  resolveDoneRecurrenceCompletion,
  type DoneRecurrenceSource,
} from '../src/lib/recurrence/done-series.js';
import { fetchTaskDescendantsByRoots } from './db/task-descendants.js';
import { startSprintScheduler, toSprintTasks } from './sprint-scheduler.js';
import { resolveCloseAnalytics, resolveSprintWho5 } from './sprint-analytics.js';
import { withSprintStateLock } from './sprint-state-lock.js';
import { z } from 'zod';
import QRCode from 'qrcode';
import { WebSocketServer } from 'ws';
import { setupWSConnection, getYDoc, docs as collabDocs } from 'y-websocket/bin/utils';
import * as Y from 'yjs';

import {
  activeProposalIds,
  areRankingResultsVisible,
  buildVoteRankingResult,
  computeBallotCoverage,
  DEFAULT_RANKING_ENGINE,
  deriveBallotParticipationFromStats,
  isDraftNewer,
  MAX_RANKED_ITEMS,
  resolveFinalizedWinner,
  voteAllowsTies,
} from '../src/lib/vote-ranking.js';
import { VOTE_SCOPED_YJS_MAPS } from '../src/lib/vote-yjs-maps.js';
import { clearVoteDrafts, deleteVoteDraft, listVoteDrafts, sweepExpiredVoteDrafts, upsertVoteDraft } from '../src/lib/vote-drafts.js';
import { clearVotePresence, listVotePresence, sweepExpiredVotePresence, touchVotePresence } from '../src/lib/vote-presence.js';
import {
  clearPokerReady,
  clearPokerReadyForParticipant,
  listPokerReady,
  markPokerReady,
  sweepExpiredPokerReady,
} from '../src/lib/poker-ready.js';
import {
  normalizePokerConfig,
  normalizeRevealedProposalIds,
  pokerBallotCoversEveryProposal,
  type PokerConfig,
  type PokerState,
} from '../src/lib/poker.js';
import { isVoteMode, validateVoteResponseValue } from '../src/lib/vote-validation.js';
import {
  applyResolvedBudgetConfig,
  budgetTotal,
  clearBudgetConfig,
  normalizeBudgetConfig,
  parseBudgetSubmission,
  resolveBudgetConfig,
  validateBudgetDraftValues,
} from '../src/lib/budget.js';
import {
  MAX_SCHEDULING_SLOTS,
  activeSchedulingSlots,
  findActiveSchedulingSlot,
  normalizeSchedulingConfig,
  schedulingRunHasAvailability,
  tallyScheduling,
  validateSchedulingConfig,
} from '../src/lib/scheduling.js';
import { EVENT_RSVP_PROPOSAL_ID } from '../src/lib/vote-tally.js';
import { MAX_DISPLAY_NAME_LENGTH, attendanceCapacityError, sanitizeAttendanceData, validateAttendanceAnswers } from '../src/lib/attendance.js';

/**
 * Task live state belongs to the tasks resource room for the task's circle, so
 * a client subscribed only to (say) salary never receives task data.
 */
const tasksRoom = (scopeId: string | null | undefined): string =>
  resourceRoomName(scopeId, 'tasks');
// A vote's live state must reach both the votes resource room for its circle and
// the public vote room. They are separate rooms now, not the shared scope room.
const voteRooms = (vote: { slug?: string | null; scopeCircleId?: string | null }): string[] => {
  const rooms = new Set<string>([resourceRoomName(vote.scopeCircleId, 'votes')]);
  if (vote.slug) rooms.add(publicVoteRoomName(vote.slug));
  return [...rooms];
};

function entityToClientTask(entity: TaskEntity): Record<string, unknown> {
  const toMillis = (value: unknown): number | undefined => {
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number') return value;
    if (typeof value === 'string') {
      const parsed = Date.parse(value);
      return Number.isNaN(parsed) ? undefined : parsed;
    }
    return undefined;
  };
  const blockedSince = (entity as TaskEntity & { blockedSince?: string | null }).blockedSince;
  const terminationDate = toMillis(entity.terminationDate);
  const triageStatus = entity.triageStatus;
  return {
    ...entity,
    createdAt: toMillis(entity.createdAt) ?? Date.now(),
    updatedAt: toMillis(entity.updatedAt) ?? Date.now(),
    terminationDate,
    // Legacy rows stored the deadline for active tasks and the completion time
    // for Done tasks in terminationDate only; mirror convertEntitiesToTasks so
    // a live Yjs broadcast does not clear the derived value.
    dueDate: toMillis(entity.dueDate)
      ?? (triageStatus !== 'Done' ? terminationDate : undefined),
    completedAt: toMillis(entity.completedAt)
      ?? (triageStatus === 'Done' ? terminationDate : undefined),
    deletedAt: toMillis(entity.deletedAt),
    blockedSince: toMillis(blockedSince),
    children: [],
  };
}

// Push a task update into the Yjs doc so connected clients receive it
// in real-time via WebSocket, without needing to reload the browser.
function broadcastTaskToYjs(task: unknown) {
  // Delegate so the single-task and batched broadcast paths share entity
  // mapping, room derivation and the Yjs map upsert.
  broadcastTasksToYjs([task]);
}

// Upsert many task rows in one Yjs transaction per scope. A Done-task split
// can rewrite a whole subtask tree, so per-row map.set would emit one Yjs
// update per row to every connected client.
function broadcastTasksToYjs(tasks: unknown[]) {
  if (tasks.length === 0) return;
  const byRoom = new Map<string, Record<string, unknown>[]>();
  for (const task of tasks) {
    try {
      const clientTask = entityToClientTask(task as TaskEntity);
      const room = tasksRoom((clientTask.scopeCircleId as string | null | undefined) ?? 'root');
      const rows = byRoom.get(room);
      if (rows) rows.push(clientTask);
      else byRoom.set(room, [clientTask]);
    } catch {
      // Skip malformed rows rather than dropping the whole batch
    }
  }
  for (const [room, rows] of byRoom) {
    try {
      const doc = getYDoc(room) as Y.Doc;
      const yTasks = doc.getMap('tasks');
      doc.transact(() => {
        for (const row of rows) yTasks.set(row.id as string, row);
      });
    } catch {
      // Yjs doc may not exist yet (no connected clients) — safe to skip
    }
  }
}

// Re-read reparented/created rows before broadcasting them: the split only
// patches structural parent fields on reparented subtasks, so broadcasting the
// pre-write snapshot could revert a concurrent edit on connected clients.
async function reloadTaskRowsForBroadcast(rows: TaskEntity[]): Promise<TaskEntity[]> {
  if (rows.length === 0) return rows;
  try {
    return await db.getTasksByIds(rows.map((row) => row.id));
  } catch {
    return rows;
  }
}

// Notify connected clients that a task was deleted.
function broadcastTaskDeletionToYjs(taskId: string, scopeId: string | null | undefined = 'root') {
  try {
    const doc = getYDoc(tasksRoom(scopeId)) as Y.Doc;
    const yTasks = doc.getMap('tasks');
    yTasks.delete(taskId);
  } catch {
    // Yjs doc may not exist yet — safe to skip
  }
}

/** Read a value stored in a shared Y.Map as a plain object. */
function yjsValueToRecord<T>(value: unknown): T | null {
  if (!value) return null;
  if (typeof value === 'object' && 'toJSON' in (value as object)) {
    try {
      return (value as { toJSON: () => T }).toJSON();
    } catch {
      return null;
    }
  }
  return value as T;
}

/**
 * Unforgeable store key for the ephemeral draft/presence channels.
 *
 * The public `voterAlias` is a short label derived from a 32-bit hash, published
 * in the shared document so it can collide (accidentally, or deliberately by a
 * participant brute-forcing a token that hashes to someone else's alias). Keying
 * a store on it would let one participant overwrite another's draft or presence.
 * A server-side SHA-256 of the token is stable across requests and infeasible to
 * collide, and it never leaves the process.
 */
function voteParticipantKey(voteId: string, voterToken: string): string {
  return crypto.createHash('sha256').update(`${voteId}:${voterToken}`).digest('hex');
}

/**
 * Upsert one response into the live map. Used on create. Delegates to the batch
 * path so the anonymity/alias redaction lives in exactly one place and the two
 * submission paths cannot diverge on what reaches the shared document.
 */
function broadcastVoteResponseToYjs(vote: VoteEntity, response: VoteResponseEntity) {
  broadcastVoteResponsesToYjs(vote, [response]);
}

/**
 * Upsert many responses in a single Yjs transaction. A batch availability
 * submission can touch every active slot, so per-row `map.set` would emit one
 * update per slot to every connected client.
 */
function broadcastVoteResponsesToYjs(vote: VoteEntity, responses: VoteResponseEntity[]) {
  if (responses.length === 0) return;
  try {
    rememberVoteRowScope(vote);
    for (const room of voteRooms(vote)) {
      const doc = getYDoc(room) as Y.Doc;
      const map = doc.getMap('voteResponses');
      doc.transact(() => {
        for (const response of responses) {
          const safeResponse = shareVoteResponse(
            vote.id,
            hidePokerValueForVote(vote, redactVoteResponseForVote(vote, response)),
          );
          map.set(safeResponse.id, safeResponse);
        }
      });
    }
  } catch {
    // Yjs doc may not exist yet — safe to skip
  }
}

function timingSafeTokenEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Normalize a claimed display name. One rule for scheduling availability
 * submissions and the rename endpoint, so the length cap cannot drift and a
 * name cannot be accepted longer on one path than the other.
 */
function normalizeVoterDisplayName(raw: unknown): string {
  return typeof raw === 'string'
    ? raw.trim().slice(0, MAX_DISPLAY_NAME_LENGTH)
    : '';
}

/**
 * The participant credential is a client-generated UUID. Cap it well above that
 * so a public submission cannot persist an arbitrarily large value. The cap
 * matters most on the batch route, which writes the same token into one row per
 * active slot and would otherwise amplify a multi-megabyte body into gigabytes
 * of stored text.
 */
const MAX_VOTER_TOKEN_LENGTH = 256;

function isValidVoterToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_VOTER_TOKEN_LENGTH
  );
}

/**
 * Build the hidden display name for a scheduling response. One rule for the
 * single- and batch-submission paths, so the length cap and visibility cannot
 * drift and leak a name into the public projection.
 */
function schedulingAttendeeDisplayName(
  vote: VoteEntity,
  body: unknown,
): VoteResponseEntity['attendeeData'] {
  if (isVoteAnonymous(vote.config)) return undefined;
  const rawAttendeeData =
    body && typeof body === 'object'
      ? (body as { attendeeData?: unknown }).attendeeData
      : undefined;
  const rawName =
    rawAttendeeData && typeof rawAttendeeData === 'object'
      ? (rawAttendeeData as { displayName?: unknown }).displayName
      : undefined;
  const displayName = normalizeVoterDisplayName(rawName);
  return displayName ? { displayName, visibility: 'hidden' } : undefined;
}

/**
 * Attendance capacity is checked against the current RSVPs and then written in
 * a second statement. Serialize those two steps per vote inside this process so
 * two concurrent "going" submissions cannot both observe spare capacity and
 * overbook. A multi-instance deployment still needs a DB-level guard (e.g. an
 * advisory lock), which is tracked as a manual deployment step.
 */
const attendanceWriteQueues = new Map<string, Promise<void>>();

async function withVoteWriteLock<T>(voteId: string, task: () => Promise<T>): Promise<T> {
  const previous = attendanceWriteQueues.get(voteId) ?? Promise.resolve();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = previous.then(() => gate);
  attendanceWriteQueues.set(voteId, queued);
  await previous;
  try {
    return await task();
  } finally {
    release();
    if (attendanceWriteQueues.get(voteId) === queued) {
      attendanceWriteQueues.delete(voteId);
    }
  }
}

/**
 * Evict exactly the rows a withdrawal removed. The database layer returns the
 * deleted ids, so this never re-reads or re-broadcasts the rest of the vote's
 * responses (a Y.Map.set creates a new item even for an unchanged value).
 */
function broadcastVoteResponsesRemovedFromYjs(
  vote: Pick<VoteEntity, 'id' | 'scopeCircleId' | 'slug'>,
  responseIds: string[],
) {
  if (responseIds.length === 0) return;
  try {
    for (const room of voteRooms(vote)) {
      const doc = getYDoc(room) as Y.Doc;
      const map = doc.getMap('voteResponses');
      doc.transact(() => {
        for (const id of responseIds) map.delete(id);
      });
    }
  } catch {
    // Yjs doc may not exist yet — safe to skip
  }
}

/**
 * Persisted poker config per blind vote. Membership marks a vote whose round is
 * still blind; the stored config decides which proposals a moderator revealed.
 *
 * The shared Yjs document is unauthenticated: any connected peer can write both
 * `voteProposals` (where the browser reads `config.poker.revealedAt`) and
 * `voteResponses`. Deriving the blind-reveal rule from that projection therefore
 * lets a peer claim a round is revealed and make an authorized client publish
 * every estimate. This map is derived only from the persisted vote, refreshed on
 * every server write and warmed at startup, so the response scrub below can strip
 * a value without trusting anything a client authored.
 *
 * A moderator can reveal one proposition before the round-wide `revealedAt`.
 * The shared-document scrub must publish that proposal's estimates while still
 * stripping every other proposal, so this map carries the persisted config.
 * Storing the config (not a pre-computed allow-list) lets the scrub evaluate the
 * same `pokerProposalIdIsRevealed` rule as the results projection, so a reveal
 * exception added there cannot drift here.
 */
const pokerHiddenConfigByVote = new Map<
  string,
  NonNullable<VoteEntity['config']['poker']>
>();

function trackPokerValueVisibility(
  vote: Pick<VoteEntity, 'id' | 'config'> | null | undefined,
): void {
  if (!vote) return;
  const hidden = pokerValuesAreHidden(vote);
  const poker = vote.config.poker;
  if (hidden && poker) {
    pokerHiddenConfigByVote.set(vote.id, {
      ...poker,
      revealedProposalIds: poker.revealedProposalIds
        ? [...poker.revealedProposalIds]
        : [],
    });
  } else {
    pokerHiddenConfigByVote.delete(vote.id);
  }
}

/**
 * Whether a shared-document row for this vote must lose its value. A vote that
 * is not blind reveals everything; a blind vote reveals only the proposals its
 * cached config marks revealed. No proposal id on a blind vote cannot be
 * matched against the allow-list, so it stays hidden.
 */
function isPokerValueHiddenForSharedRow(
  voteId: unknown,
  proposalId: unknown,
): boolean {
  if (typeof voteId !== 'string') return false;
  const poker = pokerHiddenConfigByVote.get(voteId);
  if (!poker) return false;
  if (typeof proposalId !== 'string' || proposalId.length === 0) return true;
  return !pokerProposalIdIsRevealed(poker, proposalId);
}

/**
 * Once the round-wide reveal stamps `revealedAt`, every estimate is public and
 * the round is frozen for response changes. Both the create and withdraw
 * response routes gate on this, so it lives in one place to keep the two
 * endpoints from disagreeing about when an estimate may still change.
 */
function pokerEstimateChangesAreFrozen(
  vote: Pick<VoteEntity, 'config'>,
): boolean {
  return (
    vote.config.mode === 'POKER_PLANNING' &&
    Boolean(vote.config.poker?.revealedAt)
  );
}

/**
 * Older clients published responses verbatim into the shared document, and a
 * stale bundle can keep doing so during a rollout. The server now normalises the
 * `/ws/<room>` name, so those clients join the same room as the redacting
 * writers. Rewrite any response that still carries a raw `voterToken` or a
 * private RSVP field (email, custom answers, removal token) as soon as it enters
 * the room, so a credential or organizer-only datum is removed from the server
 * copy and from every client that syncs after the scrub, regardless of which
 * client version produced it. A moderator client that fetched the organizer
 * projection and re-published it through `syncResponsesToYjs` is the path this
 * guards against.
 *
 * It also strips a poker estimate for any vote whose persisted round is still
 * blind, unless a moderator force-revealed that exact proposal. Both sets are
 * derived from persisted state, so a forged
 * `voteProposals.config.poker.revealedAt` cannot make a value-bearing row
 * survive the rewrite.
 */
function scrubVoteResponseTokensInRoom(room: string) {
  try {
    const doc = getYDoc(room) as Y.Doc;
    const map = doc.getMap('voteResponses');
    const scrubKeys = (keys: Iterable<string>) => {
      const stale: Array<[string, VoteResponseEntity]> = [];
      for (const key of keys) {
        const parsed = yjsValueToRecord<VoteResponseEntity>(map.get(key));
        if (!parsed) continue;
        const hasRawToken =
          typeof parsed.voterToken === 'string' && parsed.voterToken.length > 0;
        const leaksPokerValue =
          typeof parsed.value === 'number' &&
          isPokerValueHiddenForSharedRow(parsed.voteId, parsed.proposalId);
        if (
          hasRawToken ||
          hasPrivateAttendeeFields(parsed.attendeeData) ||
          leaksPokerValue
        ) {
          stale.push([key, parsed]);
        }
      }
      if (stale.length === 0) return;
      doc.transact(() => {
        for (const [key, parsed] of stale) {
          const projected = isPokerValueHiddenForSharedRow(
            parsed.voteId,
            parsed.proposalId,
          )
            ? stripPokerValue(parsed)
            : parsed;
          map.set(key, shareVoteResponse(projected.voteId, projected));
        }
      });
    };
    // A process that restarts in place may already hold rows; scan them once,
    // then only the keys each incoming update touches. The rewrite strips the
    // token and private fields, so the scrub is idempotent and cannot loop.
    scrubKeys(Array.from(map.keys()));
    map.observe((event) => scrubKeys(event.keysChanged));
  } catch {
    // Yjs doc may not exist yet — safe to skip
  }
}

/**
 * In-progress selections and presence used to live in the shared document.
 * They now travel through moderator-authenticated channels, so purge any rows
 * an earlier version left behind (the draft rows could still carry a raw voter
 * token; the presence rows expose who joined when).
 */
function purgeLegacyVoteLiveMapsInRoom(room: string) {
  try {
    const doc = getYDoc(room) as Y.Doc;
    for (const mapName of ['voteResponseDrafts', 'voteParticipation']) {
      const legacy = doc.getMap(mapName);
      const purge = () => {
        if (legacy.size === 0) return;
        doc.transact(() => legacy.clear());
      };
      // The document is empty at startup, before any client connects, so a
      // one-shot purge cannot see rows an older bundle writes later. Observe as
      // well; clearing re-enters with size 0 and is therefore idempotent.
      legacy.observe(purge);
      purge();
    }
  } catch {
    // Yjs doc may not exist yet — safe to skip
  }
}

const sanitizedVoteRooms = new Set<string>();
/**
 * Attach the vote-room scrubs to a votes room exactly once. With per-resource
 * rooms, a vote's data lives in its circle's votes room (and the public vote
 * room), so the legacy-token/poker scrub and the legacy live-map purge must run
 * for every such room, not only the old global root room.
 */
function ensureVoteRoomSanitizers(room: string): void {
  if (sanitizedVoteRooms.has(room)) return;
  sanitizedVoteRooms.add(room);
  scrubVoteResponseTokensInRoom(room);
  purgeLegacyVoteLiveMapsInRoom(room);
}

const sanitizedUserSettingsRooms = new Set<string>();
/**
 * The cross-client user-settings map must never carry identity secrets. Even
 * though the room is gated on `users:manage`, stripping email and OIDC
 * identifiers here guarantees a record written by any client (including a stale
 * or buggy one) cannot fan them out to the room.
 */
function ensureUserSettingsSanitizer(room: string): void {
  if (sanitizedUserSettingsRooms.has(room)) return;
  sanitizedUserSettingsRooms.add(room);
  const doc = getYDoc(room) as Y.Doc;
  const map = doc.getMap('userSettings');
  const scrubKeys = (keys: Iterable<string>) => {
    const updates: Array<[string, Record<string, unknown>]> = [];
    for (const key of keys) {
      const record = yjsValueToRecord<Record<string, unknown>>(map.get(key));
      if (!record) continue;
      if ('email' in record || 'oidcSub' in record || 'oidcIssuer' in record) {
        const { email: _email, oidcSub: _oidcSub, oidcIssuer: _oidcIssuer, ...rest } = record;
        updates.push([key, rest]);
      }
    }
    if (updates.length === 0) return;
    doc.transact(() => {
      for (const [key, value] of updates) map.set(key, value);
    });
  };
  scrubKeys(Array.from(map.keys()));
  map.observe((event) => scrubKeys(event.keysChanged));
}

const sanitizedScopeRooms = new Set<string>();

/** Room keys whose rows carry a per-row scope we can validate server-side. */
const SCOPED_ROOM_RESOURCES = ROW_SCOPED_RESOURCE_KEYS as ReadonlySet<string>;

/**
 * The scope a room-map entry claims to belong to, or null when the resource
 * carries no per-row scope for this map (the whole room is one board/state
 * document) or the key was just removed.
 *
 * A row whose `scopeCircleId` is missing or non-string is a legacy root row, so
 * it is reported as the `'root'` sentinel — never as null. Null is reserved for
 * "no per-row scope": treating a missing scope as null let a writable member
 * smuggle a row past the sanitizer (and into another scope's readers) simply by
 * omitting the field instead of relabelling it.
 */
function mapEntryScope(
  resource: string,
  mapName: string,
  key: string,
  entry: Record<string, unknown> | null,
): string | null {
  return rowScopeKey(resource, mapName, key, entry);
}

/**
 * Drop rows a client wrote into a per-(scope, resource) room whose own scope
 * does not match the room. Without this, a collaborator who can write scope X
 * could relabel a row as scope Y and have the X room broadcast Y's data to
 * members who cannot read Y. Mirrors the other room sanitizers: scan the rows
 * already in the room once, then only the keys each incoming update touches.
 */
function ensureRoomScopeSanitizer(
  room: string,
  roomScopeId: string,
  rootScopeId: string,
  resource: string,
): void {
  if (!SCOPED_ROOM_RESOURCES.has(resource)) return;
  if (sanitizedScopeRooms.has(room)) return;
  sanitizedScopeRooms.add(room);
  try {
    const doc = getYDoc(room) as Y.Doc;
    const meta = COLLAB_RESOURCE_ROOMS[resource as keyof typeof COLLAB_RESOURCE_ROOMS];
    if (!meta) return;
    const expected = normalizeScopeSentinel(roomScopeId, rootScopeId);
    for (const mapName of meta.maps) {
      const map = doc.getMap(mapName);
      const scrubKeys = (keys: Iterable<string>) => {
        const toDelete: string[] = [];
        for (const key of keys) {
          const entry = yjsValueToRecord<Record<string, unknown>>(map.get(key));
          const entryScope = mapEntryScope(resource, mapName, key, entry);
          if (entryScope === null) continue;
          if (normalizeScopeSentinel(entryScope, rootScopeId) !== expected) {
            toDelete.push(key);
          }
        }
        if (toDelete.length === 0) return;
        doc.transact(() => {
          for (const key of toDelete) map.delete(key);
        });
      };
      scrubKeys(Array.from(map.keys()));
      map.observe((event) => scrubKeys(event.keysChanged));
    }
  } catch {
    // Yjs doc may not exist yet — safe to skip
  }
}

/**
 * DB-backed scope check for the vote-derived maps.
 *
 * `voteResponses`/`voteLoops`/`voteRankingState`/revision rows are keyed by row
 * id and carry only a `voteId`; the owning scope lives on the persisted vote.
 * `rowScopeKey` therefore returns null for them and the generic room sanitizer
 * cannot validate them, which would let a writable member of one scope forward
 * another scope's vote data through this room. Resolve each vote id once
 * (batched and cached) and drop rows whose vote belongs to another scope.
 */
const voteRowScopeCache = new Map<string, string | null>(); // voteId -> persisted scope; null = unknown vote
// Bound the vote-scope cache. It is populated from every vote row ever written
// into a votes room, including forged/unknown `voteId`s (stored as `null` when
// the DB does not know them), so a writable member could otherwise grow it for
// the process lifetime. Evicting the oldest entries is safe: a re-seen id is
// re-resolved from the DB on its next row update.
const VOTE_ROW_SCOPE_CACHE_MAX = 5000;
function setVoteRowScope(voteId: string, scope: string | null): void {
  // Delete first so a re-set entry moves to the newest position.
  voteRowScopeCache.delete(voteId);
  voteRowScopeCache.set(voteId, scope);
  if (voteRowScopeCache.size <= VOTE_ROW_SCOPE_CACHE_MAX) return;
  const excess = voteRowScopeCache.size - VOTE_ROW_SCOPE_CACHE_MAX;
  let removed = 0;
  for (const key of voteRowScopeCache.keys()) {
    if (removed >= excess) break;
    voteRowScopeCache.delete(key);
    removed += 1;
  }
}
const voteRoomSubMapScrubbers = new Map<string, () => void>();
const pendingVoteRowScopeIds = new Set<string>();
let voteRowScopeTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Seed the vote-scope cache from a server broadcast so the rows the server just
 * wrote are not re-resolved over the DB, and so a stale or reconnecting client
 * cannot shadow a known vote with a different scope.
 */
function rememberVoteRowScope(vote: { id: string; scopeCircleId?: string | null }): void {
  setVoteRowScope(vote.id, vote.scopeCircleId ?? 'root');
}

function scheduleVoteRowScopeCheck(): void {
  if (voteRowScopeTimer) return;
  voteRowScopeTimer = setTimeout(() => {
    voteRowScopeTimer = null;
    void resolvePendingVoteRowScopes();
  }, 150);
}

async function resolvePendingVoteRowScopes(): Promise<void> {
  const ids = [...pendingVoteRowScopeIds];
  pendingVoteRowScopeIds.clear();
  if (ids.length === 0) return;
  try {
    const votes = await db.getVotesByIds(ids);
    const found = new Set<string>();
    for (const vote of votes) {
      setVoteRowScope(vote.id, vote.scopeCircleId ?? 'root');
      found.add(vote.id);
    }
    for (const id of ids) if (!found.has(id)) setVoteRowScope(id, null);
  } catch {
    // The rows are quarantined (off the shared doc), so a DB error cannot leak
    // them; retry the scope resolution so a legitimate row is restored once the
    // database answers instead of staying hidden until an unrelated update.
    for (const id of ids) pendingVoteRowScopeIds.add(id);
    scheduleVoteRowScopeCheck();
    return;
  }
  for (const recheck of voteRoomSubMapScrubbers.values()) recheck();
}

function ensureVoteSubMapScopeSanitizer(
  room: string,
  roomScopeId: string,
  rootScopeId: string,
): void {
  if (voteRoomSubMapScrubbers.has(room)) return;
  try {
    const doc = getYDoc(room) as Y.Doc;
    const expected = normalizeScopeSentinel(roomScopeId, rootScopeId);
    // The proposal row carries its own scopeCircleId and is handled by the
    // generic sanitizer; every other vote map is vote-scoped.
    const mapNames = COLLAB_RESOURCE_ROOMS.votes.maps.filter((name) => name !== 'voteProposals');
    const maps = mapNames.map((name) => doc.getMap(name));
    // Rows whose owning vote scope is not known yet are quarantined *off* the
    // shared document until the DB resolves them, then re-added only when the
    // scope matches this room. Holding them in place (the previous behaviour)
    // meant a forged cross-scope row written by any room reader was applied and
    // broadcast to every subscriber for at least one async round-trip, and
    // indefinitely whenever that recheck errored. Server-authored rows are
    // always pre-seeded via `rememberVoteRowScope`, so a legitimate row that
    // arrives here unseeded is reconciled by the deferred DB lookup below.
    interface QuarantinedRow {
      mapIndex: number;
      key: string;
      value: unknown;
    }
    const quarantined = new Map<string, QuarantinedRow>();

    const check = (mapIndex: number, keys: Iterable<string>): void => {
      const map = maps[mapIndex];
      const toDelete: string[] = [];
      for (const key of keys) {
        const value = map.get(key);
        const record = yjsValueToRecord<{ voteId?: unknown }>(value);
        const voteId = typeof record?.voteId === 'string' ? record.voteId : null;
        if (!voteId) continue; // removed key or a row without a vote id
        if (!voteRowScopeCache.has(voteId)) {
          // Pull the unverified row out of the doc now and remember its value
          // so it can be restored after the DB confirms it belongs to a room
          // the caller can read.
          quarantined.set(`${mapNames[mapIndex]}\u0000${key}`, { mapIndex, key, value });
          pendingVoteRowScopeIds.add(voteId);
          scheduleVoteRowScopeCheck();
          toDelete.push(key);
          continue;
        }
        const scope = voteRowScopeCache.get(voteId);
        if (scope === null || normalizeScopeSentinel(scope, rootScopeId) !== expected) {
          toDelete.push(key);
        }
      }
      if (toDelete.length > 0) {
        doc.transact(() => {
          for (const key of toDelete) map.delete(key);
        });
      }
    };

    for (let i = 0; i < maps.length; i += 1) {
      check(i, Array.from(maps[i].keys()));
      maps[i].observe((event) => check(i, event.keysChanged));
    }

    voteRoomSubMapScrubbers.set(room, () => {
      const entries = [...quarantined.values()];
      quarantined.clear();
      const toRestore: QuarantinedRow[] = [];
      for (const entry of entries) {
        const record = yjsValueToRecord<{ voteId?: unknown }>(entry.value);
        const voteId = typeof record?.voteId === 'string' ? record.voteId : null;
        if (!voteId) continue;
        const scope = voteRowScopeCache.get(voteId);
        if (!scope || normalizeScopeSentinel(scope, rootScopeId) !== expected) {
          continue; // unknown or other-scope vote: leave it dropped
        }
        // A newer write may already have re-populated the key; never clobber it.
        if (!maps[entry.mapIndex].has(entry.key)) toRestore.push(entry);
      }
      if (toRestore.length > 0) {
        doc.transact(() => {
          for (const entry of toRestore) maps[entry.mapIndex].set(entry.key, entry.value);
        });
      }
    });
  } catch {
    // Yjs doc may not exist yet — safe to skip
  }
}

/**
 * Reclaim idle room documents.
 *
 * The server never configures y-websocket persistence, so y-websocket's
 * `closeConn` intentionally keeps a doc after its last client leaves. Broadcast
 * helpers call `getYDoc` for every target room (including one public room per
 * vote) on each write, so without a sweep the doc map grows for the process
 * lifetime. Destroying a doc only when it has zero connections is safe because
 * REST is authoritative: the next client that joins syncs a fresh doc and then
 * loads its state from REST. Each per-room sanitizer is registered by name in a
 * set/map; the entry must be cleared here so a recreated room is sanitized
 * again instead of being silently skipped.
 */
function sweepIdleCollabDocs(): void {
  for (const [room, doc] of collabDocs) {
    const conns = (doc as { conns?: Map<unknown, unknown> }).conns;
    if (conns && conns.size > 0) continue;
    sanitizedVoteRooms.delete(room);
    sanitizedUserSettingsRooms.delete(room);
    sanitizedScopeRooms.delete(room);
    voteRoomSubMapScrubbers.delete(room);
    try {
      doc.destroy();
    } catch {
      // Already destroyed; just drop the registry entry.
    }
    collabDocs.delete(room);
  }
}

const draftRevisionCounters = new Map<string, number>();
const presenceRevisionCounters = new Map<string, number>();

type VoteLiveTarget = Pick<VoteEntity, 'id' | 'scopeCircleId' | 'slug'>;

function bumpVoteLiveRevision(
  mapName: 'voteDraftRevisions' | 'votePresenceRevisions',
  counters: Map<string, number>,
  vote: VoteLiveTarget,
) {
  try {
    const voteId = vote.id;
    rememberVoteRowScope(vote);
    const next = (counters.get(voteId) ?? 0) + 1;
    counters.set(voteId, next);
    // The revision signal is vote-scoped: it must reach the vote's circle room
    // and the public vote room, not a single global room.
    for (const room of voteRooms(vote)) {
      const doc = getYDoc(room) as Y.Doc;
      doc.getMap(mapName).set(voteId, { voteId, revision: next });
    }
  } catch {
    // Yjs doc may not exist yet — safe to skip
  }
}

function broadcastVoteDraftRevision(vote: VoteLiveTarget) {
  scheduleVoteLiveRevision('voteDraftRevisions', draftRevisionCounters, vote);
}

function broadcastVotePresenceRevision(vote: VoteLiveTarget) {
  scheduleVoteLiveRevision('votePresenceRevisions', presenceRevisionCounters, vote);
}

/**
 * Each revision bump is a write to the single shared room document, which the
 * WebSocket server forwards to every connected client. Draft autosave and
 * presence heartbeats are per-participant, so writing one update per request
 * fans out O(participants) broadcasts; coalesce a burst per vote into one
 * update. The counter still advances monotonically, so a viewer that refetches
 * after the coalesced write sees the latest state.
 */
const LIVE_REVISION_COALESCE_MS = 1000;
const pendingLiveRevisions = new Map<
  string,
  {
    mapName: 'voteDraftRevisions' | 'votePresenceRevisions';
    counters: Map<string, number>;
    vote: VoteLiveTarget;
    timer: ReturnType<typeof setTimeout>;
  }
>();

function scheduleVoteLiveRevision(
  mapName: 'voteDraftRevisions' | 'votePresenceRevisions',
  counters: Map<string, number>,
  vote: VoteLiveTarget,
) {
  const voteId = vote.id;
  const key = `${mapName}:${voteId}`;
  // Throttle, not debounce: a pending timer is not reset by later writes. Draft
  // autosave (300ms per participant) and presence heartbeats (30s per
  // participant) can overlap continuously on a busy vote, so clearing the timer
  // on every write would starve the broadcast and leave every moderator view on
  // its polling fallback. The counter is read when the timer fires, so one
  // pending write already covers every request that arrived after it.
  if (pendingLiveRevisions.has(key)) return;
  const timer = setTimeout(() => {
    pendingLiveRevisions.delete(key);
    bumpVoteLiveRevision(mapName, counters, vote);
  }, LIVE_REVISION_COALESCE_MS);
  pendingLiveRevisions.set(key, { mapName, counters, vote, timer });
}

/** Drop a vote's coalesced revision timers so a deleted vote cannot be bumped. */
function cancelPendingVoteLiveRevisions(voteId: string) {
  for (const [key, pending] of pendingLiveRevisions) {
    if (pending.vote.id === voteId) {
      clearTimeout(pending.timer);
      pendingLiveRevisions.delete(key);
    }
  }
}

/** Remove all live data attached to a vote (reset/delete). */
function clearVoteFromYjs(vote: VoteLiveTarget) {
  try {
    const voteId = vote.id;
    draftRevisionCounters.delete(voteId);
    presenceRevisionCounters.delete(voteId);
    cancelPendingVoteLiveRevisions(voteId);
    // A ranking broadcast scheduled by an autosave that just happened would
    // otherwise fire after this clear and resurrect `voteRankingState[voteId]`.
    const pendingRanking = pendingRankingLiveBroadcasts.get(voteId);
    if (pendingRanking) {
      clearTimeout(pendingRanking.timer);
      pendingRankingLiveBroadcasts.delete(voteId);
    }
    rankingLiveRevisions.delete(voteId);
    // A vote's live data lives in its circle room and the public vote room.
    for (const room of voteRooms(vote)) {
      const doc = getYDoc(room) as Y.Doc;
      // Shared registry (see src/lib/vote-yjs-maps.ts) so the client's clear
      // path and this one cannot drift.
      doc.transact(() => {
        for (const mapName of VOTE_SCOPED_YJS_MAPS) {
          const map = doc.getMap(mapName);
          const keysToDelete: string[] = [];
          map.forEach((value, key) => {
            const parsed = yjsValueToRecord<{ voteId?: string }>(value);
            if (parsed?.voteId === voteId) keysToDelete.push(key as string);
          });
          // One transaction for every map: deleting a vote with many live rows
          // must emit one update, not one per key.
          keysToDelete.forEach((key) => map.delete(key));
        }
      });
    }
  } catch {
    // Yjs doc may not exist yet — safe to skip
  }
}

/**
 * Comparative votes need a live signal too, but broadcasting full ballots (up
 * to 20k comparisons each) or voter identities would be wasteful and unsafe.
 * Broadcast only revisions and aggregate counts; the moderator's results view
 * refetches the server-computed ranking when a revision changes.
 */
const rankingLiveRevisions = new Map<string, { participation: number; results: number }>();

async function broadcastRankingLiveState(
  vote: VoteEntity,
  options: { resultsChanged?: boolean } = {},
) {
  try {
    // The live signal only carries an aggregate count. Read it with one cheap
    // COUNT query: the full participation aggregate parses every ballot payload
    // (four `json_extract` calls per row) and this runs on the autosave write
    // path, so it must not scale with payload size.
    const seen = await db.countVoteRankingParticipants(vote.id);
    rememberVoteRowScope(vote);
    const now = Date.now();
    const previous = rankingLiveRevisions.get(vote.id) ?? { participation: 0, results: 0 };
    const next = {
      participation: now,
      results: options.resultsChanged ? now : previous.results,
    };
    rankingLiveRevisions.set(vote.id, next);
    for (const room of voteRooms(vote)) {
      const doc = getYDoc(room) as Y.Doc;
      doc.getMap('voteRankingState').set(vote.id, {
        voteId: vote.id,
        participationRevision: next.participation,
        resultsRevision: next.results,
        participantCount: seen,
      });
    }
  } catch {
    // Yjs doc may not exist yet — safe to skip
  }
}

/**
 * The live-state broadcast runs a full participation aggregate. Autosave is
 * debounced to ~2s per participant, so running it inline would put a full-table
 * JSON scan on every autosave. Coalesce a burst per vote and run it after the
 * request has been answered.
 */
const pendingRankingLiveBroadcasts = new Map<
  string,
  { vote: VoteEntity; resultsChanged: boolean; timer: ReturnType<typeof setTimeout> }
>();

function scheduleRankingLiveBroadcast(
  vote: VoteEntity,
  options: { resultsChanged?: boolean } = {},
) {
  const existing = pendingRankingLiveBroadcasts.get(vote.id);
  const resultsChanged = Boolean(options.resultsChanged) || Boolean(existing?.resultsChanged);
  if (existing) {
    // Throttle, not debounce: keep the pending timer so continuous autosaves
    // cannot starve the broadcast, but accumulate the latest vote/flags so the
    // pending fire still reflects every write that arrived while it waited.
    existing.vote = vote;
    existing.resultsChanged = resultsChanged;
    return;
  }
  const timer = setTimeout(() => {
    const pending = pendingRankingLiveBroadcasts.get(vote.id);
    pendingRankingLiveBroadcasts.delete(vote.id);
    if (pending) {
      void broadcastRankingLiveState(pending.vote, {
        resultsChanged: pending.resultsChanged,
      });
    }
  }, 250);
  pendingRankingLiveBroadcasts.set(vote.id, { vote, resultsChanged, timer });
}

// Initialize Express app
const app = express();
const PORT = process.env.PORT || 5172;

// Environment variables
const DB_CLIENT = process.env.P3FO_DB_CLIENT || 'sqlite'; // 'sqlite' or 'pg'
const DB_URL = process.env.P3FO_DB_URL;
const DB_SQLITE_FILE = process.env.P3FO_DB_SQLITE_FILE || './p3fo.db';

// Middleware
// Compress responses above 1 KiB. This is critical for the production SPA:
// without it the main index chunk ships ~2.8 MiB uncompressed on every cold
// load, which dominates first paint on slow links.
app.use(compression({ threshold: 1024 }));
// Only allow credentialed cross-origin requests from explicitly configured
// origins. Reflecting any Origin while sending Access-Control-Allow-Credentials
// lets a sibling origin (which still receives SameSite=Lax cookies) read every
// authenticated API response. The SPA is served same-origin in the normal
// deployment, so no CORS entry is needed there; operators fronting the API on a
// different origin must list it in P3FO_CORS_ORIGINS (or P3FO_PUBLIC_ORIGIN).
const corsAllowedOrigins = new Set(
  `${process.env.P3FO_CORS_ORIGINS ?? ''},${process.env.P3FO_PUBLIC_ORIGIN ?? ''}`
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean),
);
app.use(cors({
  origin: (origin, callback) => {
    // Non-browser clients send no Origin header; CORS does not apply to them.
    if (!origin) return callback(null, true);
    return callback(null, corsAllowedOrigins.has(origin));
  },
  credentials: true,
  allowedHeaders: ['Content-Type', 'traceparent', 'tracestate', 'X-API-Key', 'Authorization', 'X-Voter-Token', 'X-Moderator-Token', 'X-Removal-Token', 'X-P3FO-User-Id', 'X-CSRF-Token'],
  exposedHeaders: ['traceparent', 'tracestate'],
}));

interface OriginRequestInfo {
  protocol?: string | null;
  host?: string | string[] | null;
  forwardedProto?: string | string[] | null;
  forwardedHost?: string | string[] | null;
  encrypted?: boolean;
}

function firstHeaderValue(value: string | string[] | null | undefined): string | undefined {
  if (!value) return undefined;
  return Array.isArray(value) ? value[0] : value;
}

function normalizeOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/** The public origin the app is served from, or the one implied by the request. */
function resolveRequestOrigin(info: OriginRequestInfo): string | null {
  const configured = process.env.P3FO_PUBLIC_ORIGIN?.trim();
  if (configured) return configured;
  const host = firstHeaderValue(info.forwardedHost) ?? firstHeaderValue(info.host);
  if (!host) return null;
  const forwardedProto = firstHeaderValue(info.forwardedProto)?.split(',')[0]?.trim();
  const proto = forwardedProto || info.protocol || (info.encrypted ? 'https' : 'http');
  return `${proto}://${host}`;
}

/**
 * Single source of truth for whether an `Origin` is trusted: an explicitly
 * allowed CORS origin or the public origin (configured, or implied by the
 * request's forwarded/host headers). Both the REST CSRF middleware and the
 * WebSocket upgrade gate call this so the two cannot accept different origins
 * for the same deployment. An absent Origin is *not* trusted here; callers that
 * must allow non-browser clients decide that themselves.
 */
function isTrustedOrigin(origin: string | null | undefined, info: OriginRequestInfo): boolean {
  if (!origin) return false;
  if (corsAllowedOrigins.has(origin)) return true;
  const normalizedOrigin = normalizeOrigin(origin);
  const requestOrigin = normalizeOrigin(resolveRequestOrigin(info));
  return normalizedOrigin !== null && requestOrigin !== null && normalizedOrigin === requestOrigin;
}

app.use(express.json({ limit: MAX_SNAPSHOT_IMPORT_BODY_BYTES }));

app.use(async (req, res, next) => {
  if (!req.path.startsWith('/api') && !req.path.startsWith('/auth') && !req.path.startsWith('/mcp')) {
    return next();
  }
  try {
    res.locals.auth = await resolveAuth(db, req);
    next();
  } catch (error) {
    next(error);
  }
});

app.use((req, res, next) => {
  if (authMode() !== 'oidc' || !res.locals.auth?.session) return next();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  if (req.path.startsWith('/auth/') || req.path.startsWith('/api/public/') || req.path.startsWith('/mcp/')) {
    return next();
  }
  const expected = res.locals.auth.csrfToken;
  const provided = req.get('X-CSRF-Token');
  const origin = req.get('Origin');
  const referer = req.get('Referer');
  const requestOriginInfo: OriginRequestInfo = {
    protocol: req.protocol,
    host: req.get('host'),
    forwardedProto: req.get('x-forwarded-proto'),
    forwardedHost: req.get('x-forwarded-host'),
  };
  // Compare the parsed Referer origin, not a string prefix: a value like
  // "https://app.example.com.attacker.test/" starts with the public origin but is
  // a different origin and would otherwise pass the CSRF guard.
  let refererOrigin: string | null = null;
  if (referer) {
    try {
      refererOrigin = new URL(referer).origin;
    } catch {
      refererOrigin = null;
    }
  }
  const sameOrigin =
    isTrustedOrigin(origin, requestOriginInfo) ||
    (refererOrigin !== null && isTrustedOrigin(refererOrigin, requestOriginInfo));
  if (provided && expected && provided === expected) return next();
  if (sameOrigin) return next();
  return res.status(403).json({ error: 'Invalid CSRF token or origin' });
});

// --- MCP API-key auth + /mcp path rewrite ---
// Routes mounted under /mcp are protected by a shared API key (P3FO_API_KEY)
// instead of the OIDC cookie auth handled by oauth2-proxy for /api routes.
// When P3FO_API_KEY is unset the middleware is a no-op (local dev).
const P3FO_API_KEY = process.env.P3FO_API_KEY;
const MCP_PREFIX = '/mcp';

app.use(async (req, res, next) => {
  if (!req.path.startsWith(MCP_PREFIX + '/')) return next();

  if (authMode() === 'oidc') {
    let mcp: McpAuthResult | null;
    try {
      mcp = await resolveMcpAuth(req);
    } catch {
      return res.status(401).json({ error: 'Unauthorized: invalid OIDC bearer token' });
    }
    if (!mcp) {
      return res.status(401).json({ error: 'Unauthorized: invalid or missing OIDC bearer token' });
    }
    let userId: string | null;
    try {
      userId = await db.getUserIdByOidcSubject(mcp.issuer, mcp.subject);
    } catch (error) {
      console.error('MCP bearer-token subject lookup failed:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
    if (!userId) {
      return res.status(403).json({ error: 'Forbidden: OIDC token is not linked to a P3FO user' });
    }
    res.locals.auth = {
      userId,
      session: null,
      claims: mcp.claims,
      csrfToken: null,
      authMode: 'oidc',
    };
    req.url = req.url.replace(MCP_PREFIX, '');
    return next();
  }

  if (P3FO_API_KEY) {
    const provided =
      req.get('X-API-Key') ||
      (req.get('Authorization')?.startsWith('Bearer ')
        ? req.get('Authorization')!.slice(7)
        : undefined);
    const providedBuf = Buffer.from(provided ?? '');
    const expectedBuf = Buffer.from(P3FO_API_KEY);
    if (
      providedBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      return res.status(401).json({ error: 'Unauthorized: invalid or missing API key' });
    }
  }

  // Strip the /mcp prefix so existing /api routes match.
  req.url = req.url.replace(MCP_PREFIX, '');
  next();
});

// Serve static files in production
if (process.env.NODE_ENV === 'production') {
  const path = await import('path');
  const { fileURLToPath } = await import('url');
  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);

  // Serve static files from the dist directory
  // __dirname is dist/server/server
  const staticPath = path.resolve(__dirname, '../../');
  console.log(`Serving static files from: ${staticPath}`);

  const baseUrl = process.env.VITE_BASE_URL || '/';
  console.log(`Mounting static files at: ${baseUrl}`);

  const assetsDir = `${path.sep}assets${path.sep}`;
  // Vite content-hashed filenames look like `index-Cc2a6xB8.js` or
  // `calendar-vendor-DEpV2Nr3.css`. Only those may be immutable: the hash is
  // the cache key, so a new build produces a new URL and the old entry is
  // simply never requested again. Anything else under /assets falls back to
  // ETag revalidation so it cannot go stale for a year.
  const hashedAsset = /-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/;
  app.use(baseUrl, express.static(staticPath, {
    index: false,
    setHeaders: (res, filePath) => {
      if (!filePath.includes(assetsDir)) return;
      if (hashedAsset.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      }
    },
  }));
}

// Initialize database client
let db: DbClient;

// In `none` auth mode the API is documented as unauthenticated: there is no
// login and any client-supplied dev identity is accepted. Callers that send no
// identity at all (curl, the load bench, a fresh browser) still need a stable
// user to evaluate RBAC against, so fall back to a single local identity. OIDC
// mode never takes this path: an unauthenticated request must stay anonymous.
const DEFAULT_DEV_USER_ID = 'default-user';

function getRequestUserId(req: Request): string | null {
  const auth = req.res?.locals?.auth as { userId?: string } | undefined;
  if (auth?.userId) return auth.userId;
  if (authMode() === 'oidc') return null;
  // Reuse the session module's resolution (header, cookie, query) so the dev
  // identity cannot drift between the session bootstrap and this gate.
  return devUserId(req) ?? DEFAULT_DEV_USER_ID;
}

async function linkOidcUser(claims: {
  sub: string;
  iss: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  preferred_username?: string;
}): Promise<{ user: Awaited<ReturnType<typeof db.getUserSettings>>; created: boolean }> {
  const linkedUserId = await db.getUserIdByOidcSubject(claims.iss, claims.sub);
  if (linkedUserId) {
    const linkedUser = await db.getUserSettings(linkedUserId);
    if (linkedUser) return { user: linkedUser, created: false };
  }

  const users = await db.listUsers();
  if (claims.email_verified && claims.email) {
    const matches = users.filter(
      (user) =>
        !user.oidcSub &&
        user.email &&
        user.email.toLowerCase() === claims.email!.toLowerCase(),
    );
    if (matches.length === 1) {
      const linked = await db.updateUserSettings(matches[0].userId, {
        oidcSub: claims.sub,
        oidcIssuer: claims.iss,
        email: claims.email,
        emailVerified: true,
      });
      return { user: linked, created: false };
    }
  }

  const userId = crypto.randomUUID();
  const user = await db.updateUserSettings(userId, {
    userId,
    username: claims.preferred_username || claims.name || claims.email || 'User',
    logo: '',
    hasCompletedOnboarding: false,
    oidcSub: claims.sub,
    oidcIssuer: claims.iss,
    email: claims.email ?? null,
    emailVerified: Boolean(claims.email_verified),
  });
  return { user, created: true };
}

async function ensureAccessRoles(): Promise<AccessRoleEntity[]> {
  const roles = await db.listAccessRoles();
  if (roles.length === 0) {
    const seeded = createDefaultAccessRoles();
    await db.importAccessRoles(seeded);
    return seeded;
  }
  const merged = mergeDefaultAccessRoles(roles);
  if (merged.some((role) => !roles.includes(role))) {
    await db.importAccessRoles(merged);
  }
  return merged;
}

/**
 * Insert a system-provisioned allow grant at the workspace root. Callers must
 * already have decided the role (`decideAccessProvisioning`).
 */
async function insertSystemAccessGrant(
  userId: string,
  roles: AccessRoleEntity[],
  rootScopeId: string,
  roleId: string,
): Promise<AccessGrantEntity | null> {
  if (!roles.some((role) => role.id === roleId)) return null;
  const now = new Date().toISOString();
  const grant: AccessGrantEntity = {
    id: crypto.randomUUID(),
    userId,
    roleId,
    scopeCircleId: rootScopeId,
    effect: 'allow',
    includeDescendants: true,
    createdBy: 'system',
    createdAt: now,
    updatedAt: now,
  };
  await db.upsertAccessGrant(grant);
  return grant;
}

/**
 * Re-establish the workspace root and Owner grant for an operator after a
 * destructive reset.
 *
 * `clearAllData` drops the circles and access grants, and clearing the circle
 * hierarchy deletes the root that every grant targets. Without this the next
 * identity to make a request could claim Owner (for example an example-data
 * user), or the workspace could keep running on the legacy `'root'` sentinel
 * until the next restart moved the root and orphaned the grant. The operator
 * who was authorized to destroy the workspace keeps ownership of the rebuilt
 * one, deterministically.
 */
async function reseedWorkspaceOwnerAfterReset(
  userId: string,
  preservedSettings?: UserSettingsEntity | null,
): Promise<CircleEntity> {
  const root = await ensureWorkspaceRoot(db);
  // A destructive reset also empties the accessRoles table; seed the system
  // roles before inserting the Owner grant so it references a real role.
  const roles = await ensureAccessRoles();
  await insertSystemAccessGrant(userId, roles, root.id, OWNER_ROLE_ID);
  // clearAllData drops every user row. Restore the operator's own profile so a
  // workspace wipe does not rename them, reset their workload/balances or drop
  // their OIDC linkage. The userId and Owner grant already survive above; this
  // keeps the identity attached to them.
  if (preservedSettings) {
    await db.updateUserSettings(userId, { ...preservedSettings, userId });
  }
  // Clearing the hierarchy leaves the operator's pre-reset grants pointing at
  // roots that no longer exist. Drop them so access management does not show
  // owner rows for deleted scopes; the grant just inserted is at `root` and
  // therefore survives. (A full clearAllData already removed every grant.)
  const survivingScopes = new Set((await db.getCircles()).map((circle) => circle.id));
  for (const grant of await db.listAccessGrants(userId)) {
    if (!survivingScopes.has(grant.scopeCircleId)) {
      await db.deleteAccessGrant(grant.id);
    }
  }
  return root;
}

/**
 * Provision the grant for a user that was just created by the OIDC callback.
 * With strict provisioning enabled (the default; opt out with
 * `P3FO_STRICT_PROVISIONING=false`) a newcomer in a workspace that already
 * has an owner receives no grant: an admin must explicitly assign them to an
 * organization/circle, so until then they cannot see any circle content. When
 * explicitly disabled, the legacy root Member grant is written. Owner
 * is granted only by the documented first-login escape hatch
 * (`P3FO_ALLOW_FIRST_LOGIN_OWNER=true`). This is the only place
 * an OIDC account is auto-provisioned, so revoking every grant of an existing
 * user actually revokes access instead of being undone on the next request.
 */
async function provisionNewUserAccess(userId: string): Promise<void> {
  const roles = await ensureAccessRoles();
  const circles = await db.getCircles();
  const rootScopeId = resolveRootScopeId(circles, DEFAULT_ROOT_SCOPE_ID);
  const userGrants = await db.listAccessGrants(userId);
  if (userGrants.length > 0) return;
  await applyAccessProvisioning(userId, roles, rootScopeId, userGrants, true);
}

/**
 * Apply the access provisioning decision for an identity. New-account
 * provisioning and the per-request access-state path both go through this
 * helper so the owner check, policy, warning and grant mutation cannot drift.
 */
async function applyAccessProvisioning(
  userId: string,
  roles: AccessRoleEntity[],
  rootScopeId: string,
  userGrants: AccessGrantEntity[],
  newAccount: boolean,
): Promise<AccessGrantEntity[]> {
  const hasAnyGrant = userGrants.length > 0;
  // Only the zero-grant path needs to know whether any owner exists; a targeted
  // query keeps the per-request path from loading the whole grants table.
  const hasOwner = !hasAnyGrant ? await db.hasOwnerAccessGrant(rootScopeId) : false;
  const action = decideAccessProvisioning({
    authMode: authMode(),
    hasOwner,
    allowFirstLoginOwner: allowFirstLoginOwner(),
    strictProvisioning: strictProvisioning(),
    hasAnyGrant,
    newAccount,
  });

  if (action === 'none' || action === 'none-missing-owner') {
    // A new account in a workspace that still has no owner (an upgrade whose new
    // grants table starts empty) must not become Owner just by authenticating
    // first. Only the documented escape hatch may claim the bootstrap owner.
    if (action === 'none-missing-owner') warnMissingOwnerOnce();
    return userGrants;
  }

  const grant = await insertSystemAccessGrant(
    userId,
    roles,
    rootScopeId,
    action === 'grant-member' ? MEMBER_ROLE_ID : OWNER_ROLE_ID,
  );
  return grant ? [...userGrants, grant] : userGrants;
}

/** Log the missing-owner refusal once per process instead of per request. */
let warnedMissingOwner = false;

function warnMissingOwnerOnce(): void {
  if (warnedMissingOwner) return;
  warnedMissingOwner = true;
  console.warn(
    '[access] No owner grant exists and P3FO_ALLOW_FIRST_LOGIN_OWNER is not "true". ' +
      'Refusing to auto-promote the first authenticated user; seed an owner grant ' +
      '(POST /api/access/grants) or set the escape hatch for a local/dev workspace.',
  );
}

/**
 * Whether an authenticated user with zero grants may claim Owner on a workspace
 * that still has no owner. The RBAC plan makes this an explicit local/dev escape
 * hatch (`P3FO_ALLOW_FIRST_LOGIN_OWNER=true`) because, without it, upgrading an
 * existing deployment (empty new grants table) would hand Owner to whichever
 * account authenticated first. Default off so an upgrade fails closed.
 */
function allowFirstLoginOwner(): boolean {
  return process.env.P3FO_ALLOW_FIRST_LOGIN_OWNER === 'true';
}

/**
 * Demo/kiosk mode: in trusted (`P3FO_AUTH_MODE=none`) deployments, treat every
 * identity as Owner at the workspace root virtually so any visitor can manage
 * the whole board without persisting a grant row per visitor. This deliberately
 * breaks the single-owner invariant and is never honored in OIDC mode. Keep it
 * off for any real or public workspace.
 */
function demoOpenOwner(): boolean {
  return authMode() === 'none' && process.env.P3FO_DEMO_OPEN_OWNER === 'true';
}

/**
 * Strict zero-grant provisioning is enabled by default so new workspaces and
 * upgrades fail closed: a newcomer in a workspace that already has an owner
 * receives no grant until an admin assigns one explicitly. Set
 * `P3FO_STRICT_PROVISIONING=false` (or `0`) to restore the legacy root Member
 * auto-grant, e.g. during a rolling deploy until every replica runs a version
 * that honors the flag.
 */
function strictProvisioning(): boolean {
  const raw = process.env.P3FO_STRICT_PROVISIONING;
  if (raw === undefined) return true;
  const value = raw.trim().toLowerCase();
  if (value === '') return true;
  return value !== 'false' && value !== '0';
}

let lastAuditedAutoProvisionedCount: number | null = null;

/**
 * Surface auto-provisioned root Member grants while strict provisioning is
 * enabled. Logs once per observed count change so a periodic re-audit can catch
 * grants written by older replicas during a rolling deploy/rollback without
 * repeating the same warning every interval.
 */
async function auditAutoProvisionedRootMemberGrants(rootScopeId: string): Promise<void> {
  if (!strictProvisioning()) return;
  const autoProvisioned = await db.countAutoProvisionedRootMemberGrants(rootScopeId);
  const changed = autoProvisioned !== lastAuditedAutoProvisionedCount;
  lastAuditedAutoProvisionedCount = autoProvisioned;
  if (autoProvisioned > 0 && changed) {
    console.warn(
      `[access] Strict provisioning is enabled but ${autoProvisioned} auto-provisioned root Member grant(s) remain. ` +
        'They may predate the rollout or have been written by older replicas during a rolling deploy/rollback; ' +
        'review them in Access/User management and replace them with explicit scoped grants.',
    );
  }
}

async function ensureUserAccessGrant(
  userId: string,
  roles: AccessRoleEntity[],
  rootScopeId: string,
): Promise<AccessGrantEntity[]> {
  // Evaluation only ever needs the current user's grants; the owner-existence
  // check when bootstrapping a zero-grant identity is a targeted query so
  // unassigned users do not load the whole grants table on the hot path.
  const userGrants = await db.listAccessGrants(userId);
  // Every persisted grant decision (bootstrap Owner, strict zero-grant) lives in
  // `decideAccessProvisioning` so the rule has one source of truth. Demo
  // open-owner is virtual and never writes a grant row.
  if (demoOpenOwner()) return withDemoOwnerGrant(userId, rootScopeId, userGrants);
  return applyAccessProvisioning(userId, roles, rootScopeId, userGrants, false);
}

async function loadAccessState(userId: string) {
  const roles = await ensureAccessRoles();
  const circles = await db.getCircles();
  // Deterministic root shared with `startServer`, the scheduler and the browser
  // (`resolveRootScopeId`), so a concurrent startup that leaves two roots cannot
  // make REST, the WS gate and the client disagree about the root scope. The
  // root + scopeParents snapshot is built by the shared helper so it cannot
  // drift from the browser's derivation.
  const { rootScopeId, scopeParents } = resolveScopeSnapshot(circles, DEFAULT_ROOT_SCOPE_ID);
  const grants = await ensureUserAccessGrant(userId, roles, rootScopeId);
  const evaluator = createAccessEvaluator({
    userId,
    roles,
    grants,
    scopeParents,
    rootScopeId,
  });
  return { userId, roles, grants, circles, rootScopeId, scopeParents, evaluator };
}

/**
 * A browser opens one WebSocket per readable resource room (presence plus up
 * to ~10 resource rooms) within a few milliseconds, and a single page fires
 * many concurrent REST requests. Re-running the role, circle and grant queries
 * plus access evaluation for every socket and request multiplies DB load.
 * Coalesce the per-user evaluation across a short window; every access mutation
 * calls `closeAccessConnections`, which clears this cache, so a revocation is
 * still applied on the very next request rather than after the TTL.
 */
const ACCESS_STATE_TTL_MS = 3000;
const accessStateCache = new Map<
  string,
  { expires: number; state: Awaited<ReturnType<typeof loadAccessState>> }
>();
// A page opens many sockets and REST requests within a few milliseconds. Without
// coalescing, every request that misses the 3s cache runs `loadAccessState`
// concurrently, so the DB load multiplies by the number of rooms. Share one
// in-flight evaluation per user instead.
const accessStateInflight = new Map<
  string,
  Promise<Awaited<ReturnType<typeof loadAccessState>>>
>();

function clearAccessStateCache(): void {
  accessStateCache.clear();
  accessStateInflight.clear();
}

async function loadAccessStateCached(userId: string) {
  const now = Date.now();
  const cached = accessStateCache.get(userId);
  if (cached && cached.expires > now) return cached.state;
  const inflight = accessStateInflight.get(userId);
  if (inflight) return inflight;
  const promise = loadAccessState(userId)
    .then((state) => {
      // Only publish when a revocation did not clear this evaluation mid-flight;
      // otherwise a request that started before the revocation would repopulate
      // the cache with stale permissions.
      if (accessStateInflight.get(userId) === promise) {
        if (accessStateCache.size > 1000) {
          for (const [key, entry] of accessStateCache) {
            if (entry.expires <= Date.now()) accessStateCache.delete(key);
          }
        }
        accessStateCache.set(userId, { expires: Date.now() + ACCESS_STATE_TTL_MS, state });
      }
      return state;
    })
    .finally(() => {
      if (accessStateInflight.get(userId) === promise) accessStateInflight.delete(userId);
    });
  accessStateInflight.set(userId, promise);
  return promise;
}

async function requireAccess(
  req: Request,
  res: Response,
  resource: AccessResource,
  level: AccessLevel,
) {
  const userId = getRequestUserId(req);
  if (!userId) {
    res.status(401).json({ error: 'Missing user identity' });
    return null;
  }
  const state = await loadAccessStateCached(userId);
  if (!state.evaluator.can(resource, level, state.rootScopeId)) {
    res.status(403).json({ error: 'Forbidden', resource, level });
    return null;
  }
  return state;
}

async function requireRequestState(req: Request, res: Response) {
  const userId = getRequestUserId(req);
  if (!userId) {
    res.status(401).json({ error: 'Missing user identity', authMode: authMode() });
    return null;
  }
  return loadAccessStateCached(userId);
}

/**
 * Single source of truth for who may read another user's monthly work/vacation
 * balances: the caller themselves, or someone with `users:manage`. Used by
 * `/api/user-settings/:userId` and `/api/metrics/individual` so the endpoint
 * gate and the metric computation cannot drift apart.
 *
 * Note: `/api/users` intentionally does NOT use this — it strips balances for
 * everyone (including self), because the caller's own full settings come from
 * `/api/user-settings/:self`.
 */
function canReadUserBalances(
  state: Awaited<ReturnType<typeof loadAccessState>>,
  targetUserId: string,
): boolean {
  return targetUserId === state.userId
    || state.evaluator.can('users', 'manage', state.rootScopeId);
}

function scopeBearingIds(state: Awaited<ReturnType<typeof loadAccessState>>): string[] {
  // Shared with the sprint scheduler so REST and the scheduler never disagree
  // about which circles carry sprint state.
  return sharedScopeBearingIds(state.circles, state.rootScopeId);
}

function visibleCircles(state: Awaited<ReturnType<typeof loadAccessState>>) {
  // Shared with the browser scope navigator so REST visibility and the client
  // tree cannot disagree about which circles a user may see or navigate to.
  // Ancestors are included only so a readable descendant's path can be drawn:
  // for an ancestor the caller cannot read, return a structural stub without the
  // circle's purpose/missions/authorityScope/assignments so REST does not leak
  // content the user has no grant on. Evaluate `can` once per circle and reuse
  // the result: `visibleScopeIds` returns ancestors too, so its id set cannot
  // distinguish a readable circle from a path-only ancestor.
  const readable = new Set<string>();
  const ids = visibleScopeIds(state.circles, (id) => {
    const allowed = state.evaluator.can('circles', 'read', id);
    if (allowed) readable.add(id);
    return allowed;
  });
  return state.circles
    .filter((circle) => ids.has(circle.id))
    .map((circle) => (readable.has(circle.id) ? circle : circleStub(circle)));
}

/**
 * Minimal structural view of a circle the caller may only see as an ancestor.
 * Keeps the fields the tree/path renderer needs and drops the role content and
 * membership that require a `circles:read` grant.
 */
function circleStub(circle: CircleEntity): CircleEntity {
  return {
    id: circle.id,
    name: circle.name,
    parentId: circle.parentId,
    nodeType: circle.nodeType,
    modifier: circle.modifier,
    color: circle.color,
    size: circle.size,
    order: circle.order,
    createdAt: circle.createdAt,
    updatedAt: circle.updatedAt,
  };
}

/**
 * The visible circle list plus the `scopeParents` map filtered to those same
 * circles. Shared by `/api/access/me` and `/api/structure` so the two endpoints
 * cannot diverge on which hierarchy a user may see.
 */
function visibleStructure(state: Awaited<ReturnType<typeof loadAccessState>>) {
  const circles = visibleCircles(state);
  const visibleIds = new Set(circles.map((circle) => circle.id));
  const scopeParents = Object.fromEntries(
    Object.entries(state.scopeParents).filter(([id]) => visibleIds.has(id)),
  );
  return { circles, scopeParents };
}

function allowedScopeIds(
  state: Awaited<ReturnType<typeof loadAccessState>>,
  resource: AccessResource,
  level: AccessLevel,
  requestedScope?: string | null,
): string[] | null {
  if (requestedScope) {
    // Normalize the legacy 'root' sentinel before building the list: a client
    // that still requests `?scope=root` must read the real root's rows, not a
    // stranded 'root' row that no longer exists.
    const scopeId = normalizeScopeSentinel(requestedScope, state.rootScopeId);
    if (!state.evaluator.can(resource, level, scopeId)) return null;
    const ids = [scopeId];
    if (scopeId === state.rootScopeId) ids.push('root');
    return ids;
  }
  const ids = [...state.evaluator.allowedScopes(resource, level, scopeBearingIds(state))];
  // `root` is the legacy scope sentinel used before the real root circle id
  // existed. A root reader owns that data, so keep it visible instead of
  // silently hiding rows restored from a pre-upgrade backup or written by an
  // old replica during a rollout.
  if (ids.includes(state.rootScopeId) && !ids.includes('root')) ids.push('root');
  return ids;
}

function requestedScope(req: Request, body?: Record<string, unknown>): string | null {
  const queryScope = typeof req.query.scope === 'string' ? req.query.scope : null;
  if (queryScope) return queryScope;
  if (body && typeof body.scopeCircleId === 'string' && body.scopeCircleId) return body.scopeCircleId;
  return null;
}

function scopeForRole(
  state: Awaited<ReturnType<typeof loadAccessState>>,
  roleId: string | null | undefined,
): string | null {
  return nearestScopeId(state.circles, roleId);
}

/**
 * Normalize a requested write scope and reject values that cannot own a row.
 * The legacy `'root'` sentinel maps to the real root id so a client cannot keep
 * writing pre-migration rows, and role nodes are rejected: a grant on their
 * parent makes them look writable, but list endpoints exclude role nodes, so a
 * row persisted there is orphaned from every list.
 */
function resolveWritableScope(
  state: Awaited<ReturnType<typeof loadAccessState>>,
  scopeId: string,
): string | null {
  const normalized = normalizeScopeSentinel(scopeId, state.rootScopeId);
  if (normalized === state.rootScopeId) return normalized;
  const circle = state.circles.find((entry) => entry.id === normalized);
  if (!circle || circle.nodeType === 'role') return null;
  return normalized;
}

type AccessState = Awaited<ReturnType<typeof loadAccessState>>;

/**
 * Resolve the requested read scope (normalizing the legacy `'root'` sentinel)
 * and authorize `resource` at read level. Returns the scope id, or `null` after
 * writing the 403 so the caller can return early. Shared by the board, sprint
 * and snapshot routes so their `?scope` handling cannot silently diverge.
 */
function authorizeScopedRead(
  state: AccessState,
  resource: AccessResource,
  req: Request,
  res: Response,
  body?: Record<string, unknown>,
): string | null {
  const scopeId = normalizeScopeSentinel(requestedScope(req, body), state.rootScopeId);
  if (!state.evaluator.can(resource, 'read', scopeId)) {
    res.status(403).json({ error: 'Forbidden', resource, level: 'read', scopeId });
    return null;
  }
  return scopeId;
}

/**
 * Resolve and authorize a scoped-state write. `resolveWritableScope` rejects
 * role nodes and unknown scopes; the evaluator then checks `resource` at
 * `level`. Returns the scope id, or `null` after writing the response.
 * `invalidMessage` preserves each route's 400 wording while the logic lives in
 * one place.
 */
function authorizeScopedWrite(
  state: AccessState,
  resource: AccessResource,
  level: AccessLevel,
  req: Request,
  res: Response,
  invalidMessage: string,
): string | null {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const scopeId = resolveWritableScope(state, requestedScope(req, body) ?? state.rootScopeId);
  if (!scopeId) {
    res.status(400).json({ error: invalidMessage });
    return null;
  }
  if (!state.evaluator.can(resource, level, scopeId)) {
    res.status(403).json({ error: 'Forbidden', resource, level, scopeId });
    return null;
  }
  return scopeId;
}

/**
 * Resolve the scope a task update should land in and authorize the move. Both
 * the PATCH route and the POST alias share this so a tightening on one path
 * cannot silently leave the other weaker.
 */
function resolveTaskUpdateScope(
  state: Awaited<ReturnType<typeof loadAccessState>>,
  current: Pick<TaskEntity, 'scopeCircleId'>,
  body: Record<string, unknown>,
): { nextScope: string } | { forbiddenScope: string } {
  const currentScope = current.scopeCircleId ?? 'root';
  const requestedNext =
    (typeof body.scopeCircleId === 'string' && body.scopeCircleId) ||
    scopeForRole(state, typeof body.roleId === 'string' ? body.roleId : null) ||
    currentScope;
  if (requestedNext === currentScope) return { nextScope: currentScope };
  const nextScope = resolveWritableScope(state, requestedNext);
  if (!nextScope || !state.evaluator.can('tasks', 'write', nextScope)) {
    return { forbiddenScope: requestedNext };
  }
  return { nextScope };
}

/**
 * Highest access level the caller currently holds for `resource` at `scopeId`.
 * `can` nests levels (manage implies write implies read), so probe the strongest
 * level first and return the first that passes.
 */
function callerAccessLevel(
  state: AccessState,
  resource: AccessResource,
  scopeId: string,
): number {
  for (const level of ['manage', 'write', 'read'] as const) {
    if (state.evaluator.can(resource, level, scopeId)) return ACCESS_LEVEL_RANK[level];
  }
  return 0;
}

/**
 * Whether assigning `role` would grant permissions the caller does not already
 * hold at `scopeId` — a privilege-amplification guard for every access write.
 *
 * A delegated `access:manage` holder (the default Admin role, or a custom
 * access-manager role) must not be able to grant itself the root-only Owner
 * role and then remove the real owner, nor mint/import a role carrying
 * `data.clear`/`data.export`/`mcp` it does not itself have. Without this the
 * last-owner guard only guarantees *an* owner exists, not that a non-owner
 * cannot become one. Real owners hold every resource, so this is a no-op for
 * them.
 *
 * Self-scoped resources are skipped: they are personal to each user and cannot
 * escalate access over anyone else. At a circle-scoped grant only circle
 * resources are compared, because root-only resources cannot take effect there.
 */
function rolePermissionsExceedCaller(
  state: AccessState,
  roles: readonly AccessRoleEntity[],
  role: AccessRoleEntity,
  scopeId: string,
): boolean {
  const expanded = expandAccessRoles(roles).get(role.id);
  if (!expanded) return true;
  const atRoot = scopeId === state.rootScopeId;
  for (const resource of ACCESS_RESOURCES) {
    const meta = ACCESS_RESOURCE_META[resource];
    if (meta.scope === 'self') continue;
    if (!atRoot && meta.scope !== 'circle') continue;
    const roleLevel = effectiveAccessLevel(expanded, resource);
    if (roleLevel === 0) continue;
    if (roleLevel > callerAccessLevel(state, resource, scopeId)) return true;
  }
  return false;
}

/**
 * Detect a circle-set change that would move the workspace root or drop its
 * organization root. Both the PATCH and import routes must reject this: a moved
 * root orphans every root grant and root-scoped row, and a dropped organization
 * root makes `startServer` bootstrap a new root on the next restart (via
 * `pickOrganizationRootId`) even when `resolveRootScopeId` still resolves to the
 * old id because it falls back to the smallest parentless circle. One helper
 * keeps the two guards from diverging (the import route previously omitted the
 * organization-root comparison).
 */
function workspaceRootChange(
  currentCircles: readonly { id: string; parentId?: string | null; nodeType?: string }[],
  prospectiveCircles: readonly { id: string; parentId?: string | null; nodeType?: string }[],
  rootScopeId: string,
): { changed: boolean; nextRootScopeId: string } {
  const nextRootScopeId = resolveRootScopeId(prospectiveCircles, rootScopeId);
  const organizationRootChanged =
    pickOrganizationRootId(prospectiveCircles) !== pickOrganizationRootId(currentCircles);
  return {
    changed: nextRootScopeId !== rootScopeId || organizationRootChanged,
    nextRootScopeId,
  };
}

/**
 * Whether the current hierarchy is only the bootstrap root (or nothing) and can
 * therefore be replaced by a backup's own root. An established hierarchy must
 * keep its root: changing it would orphan every root grant, board and sprint.
 */
function canAdoptImportedRoot(
  circles: readonly { id: string; parentId?: string | null; nodeType?: string }[],
  rootScopeId: string,
): boolean {
  if (circles.length === 0) return true;
  if (circles.length !== 1) return false;
  const only = circles[0];
  return (
    only.id === rootScopeId &&
    only.nodeType === 'organization' &&
    !only.parentId
  );
}

/**
 * Replace a freshly bootstrapped root with the root defined by an imported
 * backup. Only called after `canAdoptImportedRoot` and the content check pass.
 *
 * The circles are imported first, so the destination root already exists when
 * the grants move. Moving the grants last keeps a failed circle import from
 * leaving the workspace without a usable root. The bootstrap root is deleted
 * only after its grants have moved; it has no children because adoption
 * requires it to be the only circle.
 */
async function adoptImportedRoot(
  currentRootScopeId: string,
  currentCircles: readonly CircleEntity[],
  nextRootScopeId: string,
): Promise<void> {
  await db.withAccessGrantLock(async () => {
    for (const grant of await db.listAccessGrants()) {
      if (normalizeScopeSentinel(grant.scopeCircleId, currentRootScopeId) !== currentRootScopeId) {
        continue;
      }
      await db.upsertAccessGrant({
        ...grant,
        scopeCircleId: nextRootScopeId,
        updatedAt: new Date().toISOString(),
      });
    }
  });
  if (currentRootScopeId !== DEFAULT_ROOT_SCOPE_ID) {
    const bootstrapRoot = currentCircles.find((circle) => circle.id === currentRootScopeId);
    if (bootstrapRoot) await db.deleteCircle(bootstrapRoot.id);
  }
}

/**
 * A task's linked role node must live in the task's scope. The role picker can
 * show roles from other circles, and `scopeCircleId` shadows the scope derived
 * from `roleId` when both are sent. Without this check the create/update routes
 * would silently persist a task in scope X that points at a role in scope Y,
 * which the access plan treats as a cross-scope move requiring write on both
 * scopes. Reject the mismatch instead of storing an inconsistent row.
 *
 * Unknown/deleted role ids are left to the caller: only a role that resolves to
 * a real scope outside the task scope is a mismatch.
 */
function taskRoleScopeMismatch(
  state: AccessState,
  roleId: unknown,
  scopeId: string,
): string | null {
  if (typeof roleId !== 'string' || !roleId) return null;
  const roleScope = scopeForRole(state, roleId);
  if (!roleScope) return null;
  return roleScope === scopeId ? null : 'Role must belong to the task scope';
}

/**
 * Task creation rejects a child whose scope differs from its parent's. A move
 * through the update routes must uphold the same invariant, otherwise a task
 * can be re-scoped away from its parent (or away from its children) and drift
 * out of the subtree filters that list and render it.
 */
async function taskScopeMoveConflict(
  current: Pick<TaskEntity, 'id' | 'parentId' | 'scopeCircleId'>,
  nextScope: string,
  rootScopeId: string,
  nextParentId?: string,
): Promise<string | null> {
  // Normalize both sides: a pre-migration row still carries `'root'`/NULL while
  // `nextScope` is the resolved real root id.
  const targetScope = normalizeScopeSentinel(nextScope, rootScopeId);
  const scopeChanged = normalizeScopeSentinel(current.scopeCircleId, rootScopeId) !== targetScope;
  // A request that reparents the task must satisfy the same parent/child scope
  // invariant as creation, even when the task's own scope is unchanged. Without
  // this a PATCH that only changes `parentId` to a task in another scope slips
  // past the early return below and drifts the child out of its parent's subtree.
  // Skip the lookup when the parent and scope are unchanged: the invariant
  // already held for the stored row, and the client sends the full task entity
  // (including `parentId`) on every save, so always fetching the parent added a
  // redundant `SELECT` to the autosave path for every subtask update.
  if (nextParentId && (nextParentId !== (current.parentId ?? undefined) || scopeChanged)) {
    const parent = await db.getTaskById(nextParentId);
    if (parent && normalizeScopeSentinel(parent.scopeCircleId, rootScopeId) !== targetScope) {
      return 'Parent and child tasks must share a scope';
    }
  } else if (scopeChanged && current.parentId) {
    const parent = await db.getTaskById(current.parentId);
    if (parent && normalizeScopeSentinel(parent.scopeCircleId, rootScopeId) !== targetScope) {
      return 'Parent and child tasks must share a scope';
    }
  }
  if (!scopeChanged) return null;
  const children = await db.getTasks(undefined, undefined, undefined, undefined, undefined, {
    parentId: current.id,
  });
  if (children.data.some((child) => normalizeScopeSentinel(child.scopeCircleId, rootScopeId) !== targetScope)) {
    return 'Parent and child tasks must share a scope';
  }
  return null;
}

async function initializeDb() {
  console.log(`Initializing database: ${DB_CLIENT}`);
  db = await createDbClient(DB_CLIENT, DB_URL, DB_SQLITE_FILE);
  await db.initialize();
  console.log('Database initialized successfully');
}

// Auth routes
app.get('/auth/login', async (req: Request, res: Response) => {
  if (!isOidcConfigured()) {
    return res.redirect(safeReturnTo(typeof req.query.returnTo === 'string' ? req.query.returnTo : '/'));
  }
  try {
    const secure = isSecureRequest(req);
    const login = await buildLoginRedirect(
      safeReturnTo(typeof req.query.returnTo === 'string' ? req.query.returnTo : '/'),
    );
    res.append('Set-Cookie', buildOidcStateCookie(login.stateCookie, secure));
    return res.redirect(login.url);
  } catch (error) {
    console.error('OIDC login failed:', error);
    return res.status(500).json({ error: 'Failed to start login' });
  }
});

app.get('/auth/callback', async (req: Request, res: Response) => {
  try {
    const code = typeof req.query.code === 'string' ? req.query.code : null;
    const state = typeof req.query.state === 'string' ? req.query.state : null;
    const stateToken = readOidcStateCookie(req);
    if (!code || !state || !stateToken) {
      return res.status(400).json({ error: 'Invalid OIDC callback' });
    }
    const { claims, returnTo } = await completeLogin({ code, state, stateToken });
    const { user, created } = await linkOidcUser(claims);
    if (!user) {
      return res.status(500).json({ error: 'Failed to link user' });
    }
    // Provision the default grant exactly once, at account creation. Existing
    // users with no grants have been revoked and must stay without access.
    if (created) await provisionNewUserAccess(user.userId);
    await loadAccessState(user.userId);
    const { token } = await createSession(db, user.userId, {
      sub: claims.sub,
      iss: claims.iss,
      email: claims.email,
      name: claims.name,
      preferred_username: claims.preferred_username,
    });
    const secure = isSecureRequest(req);
    res.append('Set-Cookie', buildSessionCookie(token, secure));
    res.append('Set-Cookie', buildOidcStateCookie('', secure));
    return res.redirect(safeReturnTo(returnTo));
  } catch (error) {
    console.error('OIDC callback failed:', error);
    return res.status(500).json({ error: 'Login failed' });
  }
});

app.post('/auth/logout', async (req: Request, res: Response) => {
  try {
    await revokeSessionFromRequest(db, req);
  } catch (error) {
    console.error('Logout failed:', error);
  }
  res.append('Set-Cookie', buildClearSessionCookie(isSecureRequest(req)));
  if (req.get('Accept')?.includes('text/html')) return res.redirect('/');
  return res.status(204).end();
});

app.get('/api/auth/me', async (req: Request, res: Response) => {
  const auth = res.locals.auth as { userId?: string; authMode?: string; csrfToken?: string | null } | undefined;
  if (!auth?.userId) {
    return res.status(401).json({ authMode: authMode(), error: 'Unauthenticated' });
  }
  const user = await db.getUserSettings(auth.userId);
  return res.json({
    authMode: auth.authMode ?? authMode(),
    userId: auth.userId,
    user,
    csrfToken: auth.csrfToken ?? null,
  });
});

// API Routes
app.get('/api/health', async (req: Request, res: Response) => {
  try {
    // Test database connection
    await db.testConnection();
    res.json({
      ok: true,
      mode: DB_CLIENT,
      version: APP_VERSION,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      // Advertises that board snapshot imports honor per-snapshot scopes and
      // `replaceScopes`; older servers lacked this and collapsed imports to root.
      scopedBoardSnapshotImport: true,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('Health check failed:', error);
    res.status(500).json({
      ok: false,
      error: 'Database connection failed',
      mode: DB_CLIENT
    });
  }
});

// Access control routes
function closeAccessConnections(): void {
  // A role/grant change invalidates the coalesced access state so a revocation
  // or upgrade applies on the next REST request instead of after the TTL.
  clearAccessStateCache();
  wsServer?.clients.forEach((client) => client.close(4001, 'access changed'));
}

app.get('/api/access/me', async (req: Request, res: Response) => {
  try {
    const userId = getRequestUserId(req);
    if (!userId) {
      return res.status(401).json({ error: 'Missing user identity' });
    }
    const state = await loadAccessStateCached(userId);
    const user = await db.getUserSettings(userId);
    // Only expose circles (and their hierarchy) the caller may read. Without
    // this the endpoint bypassed the per-circle `circles:read` check that
    // `/api/circles` and `/api/structure` enforce.
    const { circles, scopeParents } = visibleStructure(state);
    res.json({
      userId,
      user,
      roles: state.roles,
      grants: state.grants.filter((grant) => grant.userId === userId),
      circles,
      rootScopeId: state.rootScopeId,
      scopeParents,
      isOwner: state.evaluator.isOwner,
    });
  } catch (error) {
    console.error('Error loading access state:', error);
    res.status(500).json({ error: 'Failed to load access state' });
  }
});

app.get('/api/access/roles', async (req: Request, res: Response) => {
  try {
    const userId = getRequestUserId(req);
    if (!userId) return res.status(401).json({ error: 'Missing user identity' });
    const state = await loadAccessStateCached(userId);
    res.json(state.roles);
  } catch (error) {
    console.error('Error listing access roles:', error);
    res.status(500).json({ error: 'Failed to list access roles' });
  }
});

app.post('/api/access/roles', async (req: Request, res: Response) => {
  try {
    const state = await requireAccess(req, res, 'access', 'manage');
    if (!state) return;
    const input = req.body as Partial<AccessRoleEntity>;
    if (!input || typeof input.id !== 'string' || !input.id.trim() || typeof input.name !== 'string' || !input.name.trim()) {
      return res.status(400).json({ error: 'Role id and name are required' });
    }
    const existing = state.roles.find((role) => role.id === input.id);
    if (!existing && input.system) {
      return res.status(400).json({ error: 'Cannot create a system role' });
    }
    const now = new Date().toISOString();
    let role: AccessRoleEntity = {
      id: input.id,
      name: input.name.trim(),
      description: typeof input.description === 'string' ? input.description : existing?.description,
      permissions: {
        read: uniqueResources(input.permissions?.read ?? existing?.permissions.read ?? []),
        write: uniqueResources(input.permissions?.write ?? existing?.permissions.write ?? []),
        manage: uniqueResources(input.permissions?.manage ?? existing?.permissions.manage ?? []),
        forbidden: uniqueResources(input.permissions?.forbidden ?? existing?.permissions.forbidden ?? []),
      },
      parentRoleIds: Array.isArray(input.parentRoleIds)
        ? input.parentRoleIds.filter((id): id is string => typeof id === 'string' && id !== input.id)
        : (existing?.parentRoleIds ?? []),
      features: input.features && typeof input.features === 'object' ? input.features : (existing?.features ?? {}),
      system: false,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    // System roles are immutable: overlay the stored protected fields instead of
    // persisting the caller's copy. Shared with the browser save path.
    if (existing?.system) role = mergeSystemRole(existing, role);
    const prospectiveRoles = state.roles.filter((entry) => entry.id !== role.id).concat(role);
    if (rolePermissionsExceedCaller(state, prospectiveRoles, role, state.rootScopeId)) {
      return res.status(403).json({ error: 'Cannot define a role with permissions you do not hold' });
    }
    // A role's permissions feed `hasEffectiveOwner` (a role that forbids `access`
    // neutralizes its holders), so editing a role the last effective owner holds
    // can lock the workspace out just like deleting its grant. The grant routes
    // guard this; role mutations must too. Read, check and write under the grant
    // lock so a concurrent role/grant change cannot race the invariant.
    const saved = await db.withAccessGrantLock(async () => {
      const allGrants = await db.listAccessGrants();
      const hadOwner = hasEffectiveOwnerConsideringDemo(
        allGrants,
        state.rootScopeId,
        state.roles,
        state.userId,
        demoOpenOwner(),
      );
      if (
        hadOwner &&
        !hasEffectiveOwnerConsideringDemo(
          allGrants,
          state.rootScopeId,
          prospectiveRoles,
          state.userId,
          demoOpenOwner(),
        )
      ) {
        return null;
      }
      return db.upsertAccessRole(role);
    });
    if (!saved) {
      return res.status(400).json({ error: 'At least one effective owner must remain' });
    }
    closeAccessConnections();
    res.json(saved);
  } catch (error) {
    console.error('Error saving access role:', error);
    res.status(500).json({ error: 'Failed to save access role' });
  }
});

app.delete('/api/access/roles/:id', async (req: Request, res: Response) => {
  try {
    const state = await requireAccess(req, res, 'access', 'manage');
    if (!state) return;
    const role = state.roles.find((entry) => entry.id === req.params.id);
    if (!role) return res.status(404).json({ error: 'Role not found' });
    if (role.system) return res.status(400).json({ error: 'System roles cannot be deleted' });
    await db.deleteAccessRole(role.id);
    closeAccessConnections();
    res.status(204).end();
  } catch (error) {
    console.error('Error deleting access role:', error);
    res.status(500).json({ error: 'Failed to delete access role' });
  }
});

app.post('/api/access/roles/import', async (req: Request, res: Response) => {
  try {
    const state = await requireAccess(req, res, 'access', 'manage');
    if (!state) return;
    const roles = Array.isArray(req.body) ? req.body as AccessRoleEntity[] : [];
    // System roles (Owner, Admin, …) are immutable: the single-save route
    // overlays their protected fields, so an import must refuse a changed
    // definition instead of silently overwriting it. Re-importing the default
    // roles unchanged stays a no-op (the documented backup-restore path).
    const prospectiveRolesById = new Map(state.roles.map((entry) => [entry.id, entry]));
    for (const role of roles) {
      if (!role || typeof role.id !== 'string') continue;
      const existing = state.roles.find((entry) => entry.id === role.id);
      if (existing?.system && systemRoleDefinitionChanged(existing, role)) {
        return res.status(400).json({ error: 'System roles cannot be modified' });
      }
      prospectiveRolesById.set(role.id, role);
    }
    const prospectiveRoles = [...prospectiveRolesById.values()];
    for (const role of roles) {
      if (!role || typeof role.id !== 'string') continue;
      const existing = state.roles.find((entry) => entry.id === role.id);
      // Re-importing an existing role unchanged is a no-op, not an escalation
      // (this is what lets an admin restore a backup that includes the default
      // Owner role); only a changed definition is checked.
      if (existing && !systemRoleDefinitionChanged(existing, role)) continue;
      if (rolePermissionsExceedCaller(state, prospectiveRoles, role, state.rootScopeId)) {
        return res.status(403).json({ error: 'Import contains a role with permissions you do not hold' });
      }
    }
    // Changing a role's permissions can neutralize the last effective owner (a
    // role that forbids `access` denies its holders), so re-assert the invariant
    // against the retained grants under the same lock the grant import uses.
    const applied = await db.withAccessGrantLock(async () => {
      const allGrants = await db.listAccessGrants();
      if (
        !hasEffectiveOwnerConsideringDemo(
          allGrants,
          state.rootScopeId,
          prospectiveRoles,
          state.userId,
          demoOpenOwner(),
        )
      ) {
        return false;
      }
      await db.importAccessRoles(roles);
      return true;
    });
    if (!applied) {
      return res.status(400).json({ error: 'Import must retain an effective owner grant' });
    }
    closeAccessConnections();
    res.status(204).end();
  } catch (error) {
    console.error('Error importing access roles:', error);
    res.status(500).json({ error: 'Failed to import access roles' });
  }
});

app.get('/api/access/grants', async (req: Request, res: Response) => {
  try {
    const userId = getRequestUserId(req);
    if (!userId) return res.status(401).json({ error: 'Missing user identity' });
    const requestedUserId = typeof req.query.userId === 'string' ? req.query.userId : undefined;
    if (requestedUserId && requestedUserId !== userId) {
      const state = await requireAccess(req, res, 'access', 'read');
      if (!state) return;
      // The evaluator only carries the caller's own grants, so a manager must
      // read the full table to see another user's grants.
      const allGrants = await db.listAccessGrants();
      return res.json(allGrants.filter((grant) => grant.userId === requestedUserId));
    }
    const state = await loadAccessStateCached(userId);
    const canManage = state.evaluator.can('access', 'read', state.rootScopeId);
    if (requestedUserId) {
      // The caller's own grants include the virtual demo Owner grant so the
      // browser evaluator and its last-owner guards match server authorization.
      return res.json(state.grants);
    }
    // Owners/admins manage access across the workspace; everyone else only ever
    // sees their own grants. The management table stays persisted-only: the
    // virtual demo Owner grant is not a row an admin can edit or delete.
    res.json(
      canManage ? await db.listAccessGrants() : state.grants.filter((grant) => grant.userId === userId),
    );
  } catch (error) {
    console.error('Error listing access grants:', error);
    res.status(500).json({ error: 'Failed to list access grants' });
  }
});

app.post('/api/access/grants', async (req: Request, res: Response) => {
  try {
    const state = await requireAccess(req, res, 'access', 'manage');
    if (!state) return;
    const input = req.body as Partial<AccessGrantEntity>;
    if (!input || typeof input.userId !== 'string' || typeof input.roleId !== 'string') {
      return res.status(400).json({ error: 'userId and roleId are required' });
    }
    const role = state.roles.find((entry) => entry.id === input.roleId);
    if (!role) return res.status(400).json({ error: 'Unknown access role' });
    const scopeCircleId = typeof input.scopeCircleId === 'string' && input.scopeCircleId
      ? input.scopeCircleId
      : state.rootScopeId;
    const scopeNode = state.circles.find((circle) => circle.id === scopeCircleId);
    if (scopeNode?.nodeType === 'role') {
      return res.status(400).json({ error: 'Grants cannot target a role node' });
    }
    if (!scopeNode && scopeCircleId !== state.rootScopeId) {
      return res.status(400).json({ error: 'Unknown scope' });
    }
    if (role.id === OWNER_ROLE_ID && scopeCircleId !== state.rootScopeId) {
      return res.status(400).json({ error: 'The owner role is only valid at the root scope' });
    }
    // A delegated access manager must not grant itself (or anyone) a role whose
    // permissions it does not already hold: otherwise it could assign the
    // root-only Owner role and then remove the real owner. Deny grants only
    // reduce access, so they are exempt.
    if (input.effect !== 'deny' && rolePermissionsExceedCaller(state, state.roles, role, scopeCircleId)) {
      return res.status(403).json({ error: 'Cannot grant a role with permissions you do not hold' });
    }
    const now = new Date().toISOString();
    // Access is managed across the workspace, so the update and the "an owner
    // must remain" invariant must consider every user's grants, not just the
    // caller's (the evaluator only carries the caller's own rows). The read,
    // check and write run under one lock so two concurrent mutations cannot
    // each observe the other's owner grant and both remove it.
    const saved = await db.withAccessGrantLock(async () => {
      const allGrants = await db.listAccessGrants();
      const existing = typeof input.id === 'string'
        ? allGrants.find((grant) => grant.id === input.id)
        : undefined;
      const grant: AccessGrantEntity = {
        id: existing?.id ?? crypto.randomUUID(),
        userId: input.userId,
        roleId: role.id,
        scopeCircleId,
        effect: input.effect === 'deny' ? 'deny' : 'allow',
        includeDescendants: input.includeDescendants !== false,
        createdBy: existing?.createdBy ?? state.userId,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      const nextGrants = allGrants.filter((entry) => entry.id !== grant.id).concat(grant);
      // Use the deny-aware check: a deny grant (or an allow grant of a role that
      // forbids `access`) that neutralizes the owner still leaves the owner
      // allow row in place, so `hasOwnerGrant` alone is bypassable.
      if (
        !hasEffectiveOwnerConsideringDemo(
          nextGrants,
          state.rootScopeId,
          state.roles,
          state.userId,
          demoOpenOwner(),
        )
      ) {
        return null;
      }
      return db.upsertAccessGrant(grant);
    });
    if (!saved) {
      return res.status(400).json({ error: 'At least one owner grant must remain' });
    }
    closeAccessConnections();
    res.json(saved);
  } catch (error) {
    console.error('Error saving access grant:', error);
    res.status(500).json({ error: 'Failed to save access grant' });
  }
});

app.delete('/api/access/grants/:id', async (req: Request, res: Response) => {
  try {
    const state = await requireAccess(req, res, 'access', 'manage');
    if (!state) return;
    // Serialize the read-check-delete so two concurrent deletes of the final
    // owner grants cannot each see the other as still present.
    const outcome = await db.withAccessGrantLock(async (): Promise<'not-found' | 'last-owner' | 'deleted'> => {
      const allGrants = await db.listAccessGrants();
      const grant = allGrants.find((entry) => entry.id === req.params.id);
      if (!grant) return 'not-found';
      const remaining = allGrants.filter((entry) => entry.id !== grant.id);
      if (
        !hasEffectiveOwnerConsideringDemo(
          remaining,
          state.rootScopeId,
          state.roles,
          state.userId,
          demoOpenOwner(),
        )
      ) {
        return 'last-owner';
      }
      await db.deleteAccessGrant(grant.id);
      return 'deleted';
    });
    if (outcome === 'not-found') return res.status(404).json({ error: 'Grant not found' });
    if (outcome === 'last-owner') {
      return res.status(400).json({ error: 'At least one owner grant must remain' });
    }
    closeAccessConnections();
    res.status(204).end();
  } catch (error) {
    console.error('Error deleting access grant:', error);
    res.status(500).json({ error: 'Failed to delete access grant' });
  }
});

app.post('/api/access/grants/import', async (req: Request, res: Response) => {
  try {
    const state = await requireAccess(req, res, 'access', 'manage');
    if (!state) return;
    const grants = Array.isArray(req.body) ? req.body as AccessGrantEntity[] : [];
    if (
      !hasEffectiveOwnerConsideringDemo(
        grants,
        state.rootScopeId,
        state.roles,
        state.userId,
        demoOpenOwner(),
      )
    ) {
      return res.status(400).json({ error: 'Import must retain an effective owner grant' });
    }
    // Same privilege-amplification guard as POST /api/access/grants: importing a
    // backup must not let a delegated manager add an allow grant of a role (for
    // example the root-only Owner role) that carries permissions it lacks.
    for (const grant of grants) {
      if (!grant || grant.effect === 'deny' || typeof grant.roleId !== 'string') continue;
      const role = state.roles.find((entry) => entry.id === grant.roleId);
      if (!role) continue;
      const scope = typeof grant.scopeCircleId === 'string' && grant.scopeCircleId
        ? normalizeScopeSentinel(grant.scopeCircleId, state.rootScopeId)
        : state.rootScopeId;
      if (rolePermissionsExceedCaller(state, state.roles, role, scope)) {
        return res.status(403).json({ error: 'Import contains a grant with permissions you do not hold' });
      }
    }
    // Serialize with the delete/save paths so an import cannot interleave with
    // a concurrent removal of the last owner grant.
    await db.withAccessGrantLock(() => db.importAccessGrants(grants));
    closeAccessConnections();
    res.status(204).end();
  } catch (error) {
    console.error('Error importing access grants:', error);
    res.status(500).json({ error: 'Failed to import access grants' });
  }
});

// Tasks routes
app.get('/api/tasks', async (req: Request, res: Response) => {
  try {
    const userId = req.query.user_id as string | undefined;
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : undefined;
    const offset = req.query.offset ? parseInt(req.query.offset as string, 10) : undefined;
    const rawExcludeStatuses = req.query.exclude_statuses;
    const excludeStatuses: string[] | undefined = rawExcludeStatuses
      ? (Array.isArray(rawExcludeStatuses)
          ? (rawExcludeStatuses as string[])
          : (rawExcludeStatuses as string).split(','))
      : undefined;

    const rawTriageStatuses = req.query.triage_statuses;
    const triageStatuses: string[] | undefined = rawTriageStatuses
      ? (Array.isArray(rawTriageStatuses)
          ? (rawTriageStatuses as string[])
          : (rawTriageStatuses as string).split(','))
      : undefined;

    // include_subtasks defaults to true for backward-compatible REST behavior.
    const includeSubtasks = req.query.include_subtasks === undefined
      ? true
      : String(req.query.include_subtasks) === 'true' || String(req.query.include_subtasks) === '1';

    // Optional text search on title (case-insensitive contains).
    const search = typeof req.query.search === 'string' && req.query.search.trim() !== ''
      ? req.query.search.trim()
      : undefined;

    // active=true sugar: restrict to actionable triage statuses only.
    const active = String(req.query.active) === 'true' || req.query.active === '1';

    // Soft-deleted tombstones are hidden by default. The app client opts in via
    // include_deleted=true because recurrence expansion needs them to suppress
    // deleted occurrences; MCP and other consumers get the live task list.
    const includeDeleted = String(req.query.include_deleted) === 'true' || String(req.query.include_deleted) === '1';

    const pagination = (limit !== undefined || offset !== undefined)
      ? { limit, offset }
      : undefined;

    const state = await requireRequestState(req, res);
    if (!state) return;
    const scopeIds = allowedScopeIds(state, 'tasks', 'read', requestedScope(req));
    if (!scopeIds) return res.status(403).json({ error: 'Forbidden', resource: 'tasks', level: 'read' });
    if (scopeIds.length === 0) return res.json({ data: [], total: 0 });

    const result = await db.getTasks(userId, pagination, excludeStatuses, triageStatuses, includeSubtasks, { search, active, includeDeleted, scopeIds });
    res.json(result);
  } catch (error) {
    console.error('Error fetching tasks:', error);
    res.status(500).json({ error: 'Failed to fetch tasks' });
  }
});

/**
 * A recurrence written onto a Done task must not turn the done card into a
 * hidden, non-expanding series template: the task row becomes the series
 * (not done) and an exception row on its anchor date keeps what was done, with
 * its completion timestamp untouched. Mirrors the client's
 * doneTaskRecurrenceConversion so REST/MCP writes and the planner agree.
 */
function toIsoTimestamp(value: unknown): string | null {
  const ms = toTimeMs(value);
  return ms === null ? null : new Date(ms).toISOString();
}

app.post('/api/tasks', async (req: Request, res: Response) => {
  try {
    const state = await requireRequestState(req, res);
    if (!state) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const requestedScopeId =
      (typeof body.scopeCircleId === 'string' && body.scopeCircleId) ||
      scopeForRole(state, typeof body.roleId === 'string' ? body.roleId : null) ||
      state.rootScopeId;
    const scopeId = resolveWritableScope(state, requestedScopeId);
    if (!scopeId) {
      return res.status(400).json({ error: 'Invalid scope: a role node cannot own a task' });
    }
    const roleMismatch = taskRoleScopeMismatch(state, body.roleId, scopeId);
    if (roleMismatch) {
      return res.status(400).json({ error: roleMismatch });
    }
    if (!state.evaluator.can('tasks', 'write', scopeId)) {
      return res.status(403).json({ error: 'Forbidden', resource: 'tasks', level: 'write', scopeId });
    }
    if (typeof body.parentId === 'string' && body.parentId) {
      const parent = await db.getTaskById(body.parentId);
      if (parent && normalizeScopeSentinel(parent.scopeCircleId, state.rootScopeId) !== scopeId) {
        return res.status(400).json({ error: 'Parent and child tasks must share a scope' });
      }
    }
    if (isDoneRecurrenceSplitCandidate(body)) {
      const id = typeof body.id === 'string' && body.id ? body.id : crypto.randomUUID();
      const completion = resolveDoneRecurrenceCompletion(
        toIsoTimestamp(body.completedAt),
        toIsoTimestamp(body.terminationDate),
      );
      const completedAt = completion.completedAt ?? new Date().toISOString();
      const terminationDate = completion.terminationDate ?? completedAt;
      const source = {
        ...body,
        id,
        completedAt,
        terminationDate,
      } as unknown as DoneRecurrenceSource;
      const anchorDate = resolveDoneRecurrenceAnchor(source);
      const now = new Date().toISOString();
      const exceptionId = occurrenceId(id, anchorDate);
      const split = doneRecurrenceSplit(source, {
        recurrence: body.recurrence,
        anchorDate,
        now,
      });
      const { subtaskPlan, existingCopyIds, rollbackSubtasks } =
        await prepareDoneRecurrenceSubtaskSplit(db, {
          seriesId: id,
          exceptionId,
          descendantRootIds: [id],
          scopeCircleId: scopeId,
          rootScopeId: state.rootScopeId,
          now,
          deleteException: true,
        });
      const childRows = [
        ...subtaskPlan.reparented,
        ...subtaskPlan.copies.filter((copy) => !existingCopyIds.has(copy.id)),
      ];
      // Write the Done occurrence first and clean it up (with its subtask
      // split) if the series write fails, matching the PATCH and backfill paths
      // so a failure cannot leave an active series template without its
      // completion record (and a retry with the same client-supplied id does
      // not collide with an orphan).
      const exception = await db.createTask({
        ...body,
        ...split.exceptionPatch,
        children: subtaskPlan.exceptionChildren,
        scopeCircleId: scopeId,
      } as Partial<TaskEntity>);
      let template: TaskEntity | null = null;
      try {
        // Create the series template before importing child rows: the template
        // owns the copy rows via parentId, so importing them first hits a
        // missing parent (Postgres FK failure; SQLite repairs them to NULL).
        template = await db.createTask({
          ...body,
          ...split.seriesPatch,
          id,
          // Match the occurrence's createdAt so the pair keeps the split
          // shape `isSplitExceptionFor` recognizes (and the repair probe can
          // still finish an interrupted split).
          createdAt: split.exceptionPatch.createdAt,
          children: subtaskPlan.seriesChildren,
          scopeCircleId: scopeId,
        } as Partial<TaskEntity>);
        await writeDoneRecurrenceSubtaskChanges(db, {
          subtaskPlan,
          existingCopyIds,
        });
      } catch (error) {
        await rollbackDoneRecurrenceSplitAttempt(db, {
          rollbackSubtasks,
          deleteTemplateId: template?.id,
        });
        throw error;
      }
      const freshChildRows = await reloadTaskRowsForBroadcast(childRows);
      broadcastTasksToYjs([template as unknown, exception as unknown, ...freshChildRows]);
      res.status(201).json(template);
      return;
    }
    const task = await db.createTask({ ...body, scopeCircleId: scopeId } as Partial<TaskEntity>);
    broadcastTaskToYjs(task as unknown);
    res.status(201).json(task);
  } catch (error) {
    console.error('Error creating task:', error);
    res.status(500).json({ error: 'Failed to create task' });
  }
});

app.get('/api/tasks/:id', async (req: Request, res: Response) => {
  try {
    const state = await requireRequestState(req, res);
    if (!state) return;
    const task = await db.getTaskById(req.params.id);
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }
    const taskScope = task.scopeCircleId ?? 'root';
    if (!state.evaluator.can('tasks', 'read', taskScope)) {
      return res.status(404).json({ error: 'Task not found' });
    }
    res.json(task);
  } catch (error) {
    console.error('Error fetching task:', error);
    res.status(50).json({ error: 'Failed to fetch task' });
  }
});

// Single update flow shared by PATCH and the POST alias below. Keeping one
// handler means a future change to the scope-move or parent-conflict checks
// cannot silently leave one of the two routes weaker.
async function handleTaskUpdate(req: Request, res: Response) {
  try {
    const state = await requireRequestState(req, res);
    if (!state) return;
    const current = await db.getTaskById(req.params.id);
    if (!current) return res.status(404).json({ error: 'Task not found' });
    const currentScope = current.scopeCircleId ?? 'root';
    if (!state.evaluator.can('tasks', 'write', currentScope)) {
      return res.status(404).json({ error: 'Task not found' });
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const resolved = resolveTaskUpdateScope(state, current, body);
    if ('forbiddenScope' in resolved) {
      return res.status(403).json({ error: 'Forbidden', resource: 'tasks', level: 'write', scopeId: resolved.forbiddenScope });
    }
    const roleMismatch = taskRoleScopeMismatch(state, body.roleId, resolved.nextScope);
    if (roleMismatch) {
      return res.status(400).json({ error: roleMismatch });
    }
    const nextParentId = typeof body.parentId === 'string' && body.parentId ? body.parentId : undefined;
    const scopeConflict = await taskScopeMoveConflict(current, resolved.nextScope, state.rootScopeId, nextParentId);
    if (scopeConflict) {
      return res.status(400).json({ error: scopeConflict });
    }
    const effectiveStatus =
      (typeof body.triageStatus === 'string' && body.triageStatus) || current.triageStatus;

    // Convert only when a rule is newly written onto a Done row (or a legacy
    // Done row is already being repaired): an existing active series template
    // that is marked Done stops the series instead (see below).
    if (
      !hasRecurrenceRule(current.recurrence) &&
      isDoneRecurrenceSplitCandidate({
        recurrence: body.recurrence,
        triageStatus: effectiveStatus,
        seriesId: current.seriesId ?? body.seriesId,
        deletedAt: current.deletedAt,
      })
    ) {
      const rawCompletedAt = body.completedAt !== undefined
        ? toIsoTimestamp(body.completedAt)
        : current.triageStatus === 'Done'
          ? toIsoTimestamp(current.completedAt)
          : null;
      const rawTerminationDate = body.terminationDate !== undefined
        ? toIsoTimestamp(body.terminationDate)
        : current.triageStatus === 'Done'
          ? toIsoTimestamp(current.terminationDate)
          : null;
      const completion = resolveDoneRecurrenceCompletion(rawCompletedAt, rawTerminationDate);
      const fallbackNow = current.triageStatus === 'Done' ? null : new Date().toISOString();
      const completedAt = completion.completedAt ?? fallbackNow;
      const terminationDate = completion.terminationDate ?? completedAt;
      const effectivePlannedDate = (body.plannedDate !== undefined
        ? body.plannedDate
        : current.plannedDate) as string | null | undefined;
      const anchorDate = resolveDoneRecurrenceAnchor({
        plannedDate: effectivePlannedDate,
        completedAt,
        terminationDate,
      });
      const exceptionId = occurrenceId(current.id, anchorDate);
      const existingException = await db.getTaskById(exceptionId);
      const existingExceptionScope = existingException
        ? existingException.scopeCircleId ?? 'root'
        : null;
      if (existingException) {
        const belongsToSeries = isOwnedOccurrence(existingException, current.id, anchorDate);
        const writable =
          existingExceptionScope !== null &&
          state.evaluator.can(
            'tasks',
            'write',
            normalizeScopeSentinel(existingExceptionScope, state.rootScopeId),
          );
        if (!belongsToSeries || !writable) {
          return res.status(404).json({ error: 'Task not found' });
        }
      }

      const effectiveDueDate = (body.dueDate !== undefined
        ? body.dueDate
        : current.dueDate ??
          (current.triageStatus !== 'Done' ? current.terminationDate : null) ??
          null) as string | null | undefined;
      // A dueDate write without dueTime clears the stored wall clock (matching
      // applyTemporalMirror's syncDueTime rule); otherwise keep the stored time
      // so a partial update that only changes status/rule does not clear it.
      const effectiveDueTime = (body.dueTime !== undefined
        ? body.dueTime
        : body.dueDate !== undefined
          ? null
          : current.dueTime ?? null) as string | null | undefined;
      const mergedSource = {
        ...current,
        ...(body as Partial<TaskEntity>),
        id: current.id,
        createdAt: current.createdAt,
        plannedDate: effectivePlannedDate,
        dueDate: effectiveDueDate,
        dueTime: effectiveDueTime,
        completedAt,
        terminationDate,
        scopeCircleId: resolved.nextScope,
      } as TaskEntity & DoneRecurrenceSource;
      const now = new Date().toISOString();
      const split = doneRecurrenceSplit(mergedSource, {
        recurrence: body.recurrence,
        anchorDate,
        now,
      });
      const { subtaskPlan, existingCopyIds, rollbackSubtasks } =
        await prepareDoneRecurrenceSubtaskSplit(db, {
          seriesId: current.id,
          exceptionId,
          descendantRootIds: existingException
            ? [current.id, exceptionId]
            : [current.id],
          // Only touch descendants in the split scope: a drifted or imported
          // cross-scope child must not be reparented or cloned under a parent
          // in this scope (parent and child tasks must share a scope).
          scopeCircleId: resolved.nextScope,
          rootScopeId: state.rootScopeId,
          now,
          deleteException: !existingException,
        });

      // Persist the requested rule on the Done row before splitting it: the
      // intermediate row is exactly the legacy Done+recurrence shape the
      // reconciliation sweep repairs, so a crash between the occurrence and
      // series writes cannot leave an orphan occurrence the sweep cannot see.
      const pending = await db.updateTask(req.params.id, {
        ...mergedSource,
        updatedAt: now,
      } as unknown as Partial<TaskEntity>);
      if (!pending) {
        return res.status(404).json({ error: 'Task not found' });
      }

      const exceptionEntity = {
        ...mergedSource,
        ...split.exceptionPatch,
        children: subtaskPlan.exceptionChildren,
        scopeCircleId: resolved.nextScope,
        updatedAt: now,
      } as unknown as TaskEntity;
      const childRows = [
        ...subtaskPlan.reparented,
        ...subtaskPlan.copies.filter((copy) => !existingCopyIds.has(copy.id)),
      ];
      try {
        // Upsert so a concurrent sweep that already finished this same
        // deterministic split cannot fail the write on a duplicate id. The
        // unchecked template copies ride the same upsert batch; the reparented
        // originals are patched in place so a concurrent subtask edit is not
        // overwritten by the request's descendant snapshot.
        await writeDoneRecurrenceSubtaskChanges(db, {
          subtaskPlan,
          existingCopyIds,
          exception: { mode: 'insert', row: exceptionEntity },
        });
      } catch (error) {
        // Only restore the pre-split row when cleanup succeeded. If restoring
        // the subtasks or removing the occurrence failed, leave the pending
        // legacy Done+recurrence row so the reconciliation sweep can finish
        // the split and repair the occurrence/subtask tree.
        await rollbackDoneRecurrenceSplitAttempt(db, {
          rollbackSubtasks,
          restoreTask: { id: req.params.id, row: current },
        });
        throw error;
      }

      let task: TaskEntity | null;
      try {
        task = await db.updateTask(req.params.id, {
          ...mergedSource,
          ...split.seriesPatch,
          children: subtaskPlan.seriesChildren,
          scopeCircleId: resolved.nextScope,
          updatedAt: now,
        } as unknown as Partial<TaskEntity>);
      } catch (error) {
        // Only restore the pre-split row when cleanup succeeded. If restoring
        // the subtasks or removing the occurrence failed, leave the pending
        // legacy Done+recurrence row so the reconciliation sweep can finish
        // the split and repair the occurrence/subtask tree.
        await rollbackDoneRecurrenceSplitAttempt(db, {
          rollbackSubtasks,
          restoreTask: { id: req.params.id, row: current },
        });
        throw error;
      }
      if (!task) {
        await rollbackDoneRecurrenceSplitAttempt(db, {
          rollbackSubtasks,
          restoreTask: { id: req.params.id, row: current },
        });
        return res.status(404).json({ error: 'Task not found' });
      }
      if (existingException && existingExceptionScope !== resolved.nextScope) {
        broadcastTaskDeletionToYjs(exceptionId, existingExceptionScope);
      }
      if (resolved.nextScope !== currentScope) {
        broadcastTaskDeletionToYjs(task.id, currentScope);
      }
      // Reparented originals were patched in place (parentId/updatedAt only),
      // so re-read them instead of broadcasting the pre-write snapshot that
      // would revert concurrent subtask edits on connected clients.
      const freshChildRows = await reloadTaskRowsForBroadcast(childRows);
      broadcastTasksToYjs([exceptionEntity as unknown, task as unknown, ...freshChildRows]);
      res.json(task);
      return;
    }

    // Replaying the same Done+rule request after the conversion above must not
    // be mistaken for stopping the series it just created: the request carries
    // a rule and the series owns its split-shaped Done occurrence on the anchor
    // date, which identifies an idempotent retry.
    if (
      hasRecurrenceRule(current.recurrence) &&
      isDoneRecurrenceSplitCandidate({
        recurrence: body.recurrence,
        triageStatus: effectiveStatus,
        seriesId: current.seriesId ?? body.seriesId,
        deletedAt: current.deletedAt,
      })
    ) {
      const retryAnchorDate = resolveDoneRecurrenceAnchor({
        plannedDate: body.plannedDate !== undefined ? body.plannedDate : current.plannedDate,
        completedAt: body.completedAt,
        terminationDate: body.terminationDate,
      });
      const retriedException = await db.getTaskById(occurrenceId(current.id, retryAnchorDate));
      if (retriedException && isSplitExceptionFor(current, retriedException, retryAnchorDate)) {
        // A partial replay carries no completion fields; a full-entity request
        // must still match the occurrence's completion timestamps so a full-task
        // stop of a converted series (completion cleared) is not a no-op.
        const bodyHasCompletion =
          body.completedAt !== undefined || body.terminationDate !== undefined;
        const retryCompletion = resolveDoneRecurrenceCompletion(
          toIsoTimestamp(body.completedAt),
          toIsoTimestamp(body.terminationDate),
        );
        const matchesCompletion =
          !bodyHasCompletion ||
          (toTimeMs(retryCompletion.completedAt) === toTimeMs(retriedException.completedAt) &&
            toTimeMs(retryCompletion.terminationDate) ===
              toTimeMs(retriedException.terminationDate));
        if (matchesCompletion) {
          res.json(current);
          return;
        }
      }
    }

    // Marking a series template Done/Dropped/Archived stops it. Clear the rule
    // so the stopped row stays a plain terminal task instead of keeping the
    // exact shape of a pre-split legacy Done+recurrence row, which the
    // reconciliation sweep would otherwise reopen.
    const stoppedSeries = isSeriesStopTransition(current, effectiveStatus);
    const task = await db.updateTask(req.params.id, {
      ...body,
      ...(stoppedSeries ? { recurrence: null } : {}),
      scopeCircleId: resolved.nextScope,
    } as Partial<TaskEntity>);

    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }

    // The row lives in its scope's room. On a cross-scope move the old room
    // still holds a copy, so delete it there before broadcasting the new one.
    if (resolved.nextScope !== currentScope) {
      broadcastTaskDeletionToYjs(task.id, currentScope);
    }
    broadcastTaskToYjs(task as unknown);
    res.json(task);
  } catch (error) {
    console.error('API: Error updating task:', error);
    res.status(500).json({ error: 'Failed to update task', details: (error as Error).message });
  }
}

app.patch('/api/tasks/:id', handleTaskUpdate);

// POST-based alias for task updates, so MCP clients behind HTTP/1.1 proxies
// that don't forward PATCH (e.g. Caddy routing HTTP/1.1 to a uvicorn backend)
// can still update tasks via POST.
app.post('/api/tasks/:id/update', handleTaskUpdate);

app.delete('/api/tasks/:id', async (req: Request, res: Response) => {
  try {
    const state = await requireRequestState(req, res);
    if (!state) return;
    const current = await db.getTaskById(req.params.id);
    if (!current) return res.status(404).json({ error: 'Task not found' });
    if (!state.evaluator.can('tasks', 'manage', current.scopeCircleId ?? 'root')) {
      return res.status(404).json({ error: 'Task not found' });
    }
    await db.deleteTask(req.params.id);
    broadcastTaskDeletionToYjs(req.params.id, current.scopeCircleId ?? "root");
    res.status(204).send();
  } catch (error) {
    console.error('Error deleting task:', error);
    res.status(500).json({ error: 'Failed to delete task', details: (error as Error).message });
  }
});

// POST-based alias for task deletion (same rationale as the update alias).
app.post('/api/tasks/:id/delete', async (req: Request, res: Response) => {
  try {
    const state = await requireRequestState(req, res);
    if (!state) return;
    const current = await db.getTaskById(req.params.id);
    if (!current) return res.status(404).json({ error: 'Task not found' });
    if (!state.evaluator.can('tasks', 'manage', current.scopeCircleId ?? 'root')) {
      return res.status(404).json({ error: 'Task not found' });
    }
    await db.deleteTask(req.params.id);
    broadcastTaskDeletionToYjs(req.params.id, current.scopeCircleId ?? "root");
    res.status(204).send();
  } catch (error) {
    console.error('Error deleting task (POST alias):', error);
    res.status(500).json({ error: 'Failed to delete task', details: (error as Error).message });
  }
});

app.post('/api/tasks/bulk-priorities', async (req: Request, res: Response) => {
  try {
    const state = await requireRequestState(req, res);
    if (!state) return;
    const items = (req.body as { items?: Array<{ id: string; priority: number | undefined }> })?.items;
    if (!Array.isArray(items)) {
      return res.status(400).json({ error: 'items must be an array of { id, priority }' });
    }
    // Authorize every row before mutating any: a bulk update must not let a
    // caller reach a task in a scope they cannot write. Load the whole batch in
    // one query so a reorder of N tasks is one round-trip, not N+1.
    const priorityTasks = await db.getTasksByIds(items.map(item => item.id));
    const priorityById = new Map(priorityTasks.map(task => [task.id, task]));
    for (const item of items) {
      const current = priorityById.get(item.id);
      if (!current) return res.status(404).json({ error: 'Task not found' });
      if (!state.evaluator.can('tasks', 'write', normalizeScopeSentinel(current.scopeCircleId, state.rootScopeId))) {
        return res.status(403).json({ error: 'Forbidden', resource: 'tasks', level: 'write' });
      }
    }
    await db.bulkUpdateTaskPriorities(items);
    res.json({ success: true });
  } catch (error) {
    console.error('Error bulk updating task priorities:', error);
    res.status(500).json({ error: 'Failed to bulk update task priorities' });
  }
});

app.post('/api/tasks/bulk-sprint-targets', async (req: Request, res: Response) => {
  try {
    const state = await requireRequestState(req, res);
    if (!state) return;
    const items = req.body?.items;
    const valid =
      Array.isArray(items) &&
      items.every((item: unknown) => {
        const candidate = item as { id?: unknown; sprintTarget?: unknown };
        return typeof candidate.id === 'string' && typeof candidate.sprintTarget === 'boolean';
      });
    if (!valid) {
      res.status(400).json({ error: 'items must be an array of { id, sprintTarget }' });
      return;
    }
    // Load and authorize once; reuse the rows for the post-update broadcast.
    // One batch query keeps the endpoint O(1) round-trips regardless of N.
    const sprintItemList = items as Array<{ id: string; sprintTarget: boolean }>;
    const loadedTasks = await db.getTasksByIds(sprintItemList.map(item => item.id));
    const tasks = new Map<string, TaskEntity>(loadedTasks.map(task => [task.id, task]));
    for (const item of sprintItemList) {
      const current = tasks.get(item.id);
      if (!current) return res.status(404).json({ error: 'Task not found' });
      if (!state.evaluator.can('tasks', 'write', normalizeScopeSentinel(current.scopeCircleId, state.rootScopeId))) {
        return res.status(403).json({ error: 'Forbidden', resource: 'tasks', level: 'write' });
      }
    }
    await db.bulkUpdateSprintTargets(items);
    for (const item of sprintItemList) {
      const task = tasks.get(item.id);
      if (task) {
        task.sprintTarget = item.sprintTarget;
        broadcastTaskToYjs(task);
      }
    }
    res.json({ success: true });
  } catch (error) {
    console.error('Error bulk updating sprint targets:', error);
    res.status(500).json({ error: 'Failed to bulk update sprint targets' });
  }
});

app.post('/api/tasks/import', async (req: Request, res: Response) => {
  try {
    const state = await requireRequestState(req, res);
    if (!state) return;
    if (!state.evaluator.can('data.import', 'manage', state.rootScopeId)) {
      return res.status(403).json({ error: 'Forbidden', resource: 'data.import', level: 'manage' });
    }
    // Imports from pre-scope backups omit `scopeCircleId` (or carry the legacy
    // 'root' sentinel). Resolve it to the workspace root here so a restore is
    // directly usable. Role-linked tasks land in the role's enclosing circle.
    const mappedTasks = (req.body as Array<Partial<TaskEntity>>).map((task) => {
      const requested = typeof task.scopeCircleId === 'string' ? task.scopeCircleId : null;
      const legacyScope = requested == null || requested === DEFAULT_ROOT_SCOPE_ID;
      const roleScope =
        legacyScope && typeof task.roleId === 'string'
          ? nearestScopeId(state.circles, task.roleId)
          : null;
      const mapped = {
        ...task,
        scopeCircleId: roleScope ?? normalizeScopeSentinel(requested, state.rootScopeId),
      } as TaskEntity;
      // A legacy Done+recurrence row may come from a backup without an id; give
      // it one before splitting so it is recognized as a candidate and does not
      // fail the whole import on a missing primary key.
      if (
        isDoneRecurrenceSplitCandidate(mapped) &&
        (typeof mapped.id !== 'string' || mapped.id.length === 0)
      ) {
        mapped.id = crypto.randomUUID();
      }
      return mapped;
    });

    // A Done row that already has occurrence rows is a stopped series
    // template, not a pre-split legacy write. A backup carries its exceptions
    // in the same payload; a bulk upsert sees them in the database.
    const splitCandidateIds = mappedTasks
      .filter(
        (mapped) =>
          isDoneRecurrenceSplitCandidate(mapped) &&
          typeof mapped.id === 'string' &&
          mapped.id.length > 0,
      )
      .map((mapped) => mapped.id as string);
    const payloadSeriesIds = new Set(
      mappedTasks
        .map((mapped) => mapped.seriesId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    );
    const dbSeriesIds = new Set(
      splitCandidateIds.length > 0
        ? (await db.getSeriesOccurrences(splitCandidateIds)).map((row) => row.seriesId)
        : [],
    );

    const splitIds = new Set(
      splitCandidateIds.filter(
        (id) => !payloadSeriesIds.has(id) && !dbSeriesIds.has(id),
      ),
    );
    const splitEntries = new Map<
      string,
      {
        series: TaskEntity;
        exception: TaskEntity;
        reparented: TaskEntity[];
        copies: TaskEntity[];
      }
    >();
    // Build the payload parent index once and load DB descendants for all split
    // candidates in batched level queries instead of per-candidate walks.
    const payloadDescendantsByRoot = collectLiveDescendantsMany(mappedTasks, splitIds);
    // Any payload row overrides its stored version, including rows the payload
    // deleted or reparented out of the split tree. Such rows are absent from
    // `payloadDescendantsByRoot` (which only follows live rows reachable from
    // the split root), so drop their stale DB versions before planning.
    const payloadRowIds = new Set(
      mappedTasks
        .map((row) => row.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    );
    const dbDescendantsByRoot =
      splitIds.size > 0
        ? await fetchTaskDescendantsByRoots(db, Array.from(splitIds))
        : new Map<string, TaskEntity[]>();
    for (const mapped of mappedTasks) {
      if (!splitIds.has(mapped.id)) continue;
      const id = mapped.id;
      const payloadDescendants = payloadDescendantsByRoot.get(id) ?? [];
      const dbDescendants = (dbDescendantsByRoot.get(id) ?? []).filter(
        (row) => !payloadRowIds.has(row.id),
      );

      // A restored backup from before this split may still carry a Done row
      // with a recurrence; normalize it into series + exception like the live
      // POST/PATCH write paths so it does not stay hidden and non-expanding.
      const completion = resolveDoneRecurrenceCompletion(
        toIsoTimestamp(mapped.completedAt),
        toIsoTimestamp(mapped.terminationDate),
      );
      const source = {
        ...mapped,
        id,
        completedAt: completion.completedAt,
        terminationDate: completion.terminationDate,
      } as unknown as TaskEntity & DoneRecurrenceSource;
      const anchorDate = resolveDoneRecurrenceAnchor(source);
      const exceptionId = occurrenceId(id, anchorDate);
      const now = new Date().toISOString();
      const split = doneRecurrenceSplit(source, {
        recurrence: mapped.recurrence,
        anchorDate,
        now,
      });
      const { subtaskPlan } = planDoneRecurrenceSubtasks({
        seriesId: id,
        exceptionId,
        // Payload rows override stored rows on import.
        descendantGroups: [dbDescendants, payloadDescendants],
        scopeCircleId: mapped.scopeCircleId,
        rootScopeId: state.rootScopeId,
        now,
      });
      const series = {
        ...source,
        ...split.seriesPatch,
        id,
        // Match the occurrence's createdAt so the split pair keeps the shape
        // `isSplitExceptionFor` recognizes.
        createdAt: split.exceptionPatch.createdAt,
        children: subtaskPlan.seriesChildren,
        scopeCircleId: source.scopeCircleId,
      } as unknown as TaskEntity;
      const exception = {
        ...source,
        ...split.exceptionPatch,
        children: subtaskPlan.exceptionChildren,
        scopeCircleId: source.scopeCircleId,
      } as unknown as TaskEntity;
      splitEntries.set(id, {
        series,
        exception,
        reparented: subtaskPlan.reparented,
        copies: subtaskPlan.copies,
      });
    }

    const replacedIds = new Set<string>();
    for (const [id, entry] of splitEntries) {
      replacedIds.add(id);
      replacedIds.add(entry.exception.id);
      for (const row of entry.reparented) replacedIds.add(row.id);
      for (const row of entry.copies) replacedIds.add(row.id);
    }
    const tasks: TaskEntity[] = [];
    for (const entry of splitEntries.values()) {
      tasks.push(entry.series, entry.exception, ...entry.reparented, ...entry.copies);
    }
    for (const mapped of mappedTasks) {
      if (replacedIds.has(mapped.id)) continue;
      tasks.push(mapped);
    }
    await db.importTasks(tasks);
    res.json({ success: true });
  } catch (error) {
    console.error('Error importing tasks:', error);
    res.status(500).json({ error: 'Failed to import tasks' });
  }
});

app.post('/api/tasks/clear', async (req: Request, res: Response) => {
  try {
    const state = await requireRequestState(req, res);
    if (!state) return;
    if (!state.evaluator.can('data.clear', 'manage', state.rootScopeId)) {
      return res.status(403).json({ error: 'Forbidden', resource: 'data.clear', level: 'manage' });
    }
    await db.clearAllTasks();
    res.json({ success: true });
  } catch (error) {
    console.error('Error clearing tasks:', error);
    res.status(500).json({ error: 'Failed to clear tasks' });
  }
});

app.post('/api/tasks/init-defaults', async (req: Request, res: Response) => {
  try {
    // This endpoint will be called from the frontend if no tasks exist.
    // The actual creation of default tasks is handled by the `useTasks` hook.
    console.log('API: Initialize default tasks endpoint hit');
    res.json({ success: true, message: 'Default tasks initialization triggered' });
  } catch (error) {
    console.error('Error triggering default tasks initialization:', error);
    res.status(500).json({ error: 'Failed to trigger default tasks initialization' });
  }
});

/**
 * Person-level forecast/hourly-balance metrics.
 *
 * Aggregates the target user's tasks across every scope the caller can read
 * (per-person semantics, not the active view's subtree) and computes the
 * projection on the server, so the client never has to download the whole
 * readable task list just to render the spotlight or the Metrics tabs.
 */
app.get('/api/metrics/individual', async (req: Request, res: Response) => {
  try {
    const state = await requireRequestState(req, res);
    if (!state) return;

    const userId = typeof req.query.userId === 'string' ? req.query.userId : '';
    if (!userId) {
      return res.status(400).json({ error: 'userId is required' });
    }
    const year = Number.parseInt(String(req.query.year ?? ''), 10);
    const month = Number.parseInt(String(req.query.month ?? ''), 10);
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
      return res.status(400).json({ error: 'A valid year and month are required' });
    }
    const monthsForward = Math.min(
      Math.max(Number.parseInt(String(req.query.monthsForward ?? '0'), 10) || 0, 0),
      24,
    );

    const scopeIds = allowedScopeIds(state, 'tasks', 'read');
    if (!scopeIds) {
      return res.status(403).json({ error: 'Forbidden', resource: 'tasks', level: 'read' });
    }

    let taskEntities: TaskEntity[] = [];
    // Resolve only the requested user instead of loading and JSON-parsing every
    // row of `userSettings` on this hot, frequently-refetched path. `userId` is
    // normally the target's id; fall back to a full scan only when a caller
    // passes a username that `getUserSettings` cannot resolve by id.
    let user = userId === 'unassigned' ? null : await db.getUserSettings(userId);
    if (!user && userId !== 'unassigned') {
      user = findMetricUser(await db.listUsers(), userId);
    }
    // `GET /api/users` strips another user's monthly balances unless the caller
    // can manage users. Mirror that boundary: the metric may use the target's
    // vacation balances only for the caller themselves or for a manager.
    const canReadBalances = canReadUserBalances(state, user?.userId ?? userId);
    // Single source of truth for id-or-username identity: the caller is "self"
    // exactly when their id is one of the refs that resolve this user's tasks
    // (id and username), so the gate cannot drift from task selection.
    const { unassigned, refs } = resolveUserTaskRefs(userId, user);
    const metricUser = user && canReadBalances ? user : user ? { ...user, monthlyBalances: {} } : null;
    if (scopeIds.length > 0) {
      if (unassigned) {
        // Filter `userId IS NULL` in SQL instead of loading every readable task
        // and dropping owned rows in memory.
        const page = await db.getTasks(undefined, undefined, undefined, undefined, true, { scopeIds, unassigned: true, skipCount: true });
        taskEntities = page.data;
      } else {
        // One query matching every id/username spelling the user may be stored
        // under, instead of a separate full read (plus COUNT) per ref. The
        // metrics projection reads only the rows, so skip the unused COUNT scan.
        const page = await db.getTasks(undefined, undefined, undefined, undefined, true, {
          scopeIds,
          userIds: [...refs],
          skipCount: true,
        });
        taskEntities = page.data;
      }
    }

    // The client's wall clock decides which month is "current" and how far into
    // it the projection runs. Prefer its reference instant over the server's
    // `new Date()` (containers usually run in UTC), clamped so a skewed clock
    // cannot stray more than two days from server time.
    const requestedNow = Number.parseInt(String(req.query.now ?? ''), 10);
    const serverNow = Date.now();
    const now = Number.isFinite(requestedNow)
      ? Math.min(
          Math.max(requestedNow, serverNow - 48 * 60 * 60 * 1000),
          serverNow + 48 * 60 * 60 * 1000,
        )
      : undefined;

    const settings = await db.getAppSettings();
    return res.json(computeIndividualMetrics({
      userId,
      year,
      month,
      monthsForward,
      now,
      tasks: taskEntities,
      settings,
      user: metricUser,
    }));
  } catch (error) {
    console.error('Error computing individual metrics:', error);
    res.status(500).json({ error: 'Failed to compute individual metrics' });
  }
});

// User settings
app.get('/api/users', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const users = await db.listUsers();
    if (access.evaluator.can('users', 'manage', access.rootScopeId)) {
      return res.json(users);
    }
    return res.json(users.map((user) => ({
      userId: user.userId,
      username: user.username,
      logo: user.logo,
      trigram: user.trigram,
      archived: user.archived,
      workload: user.workload,
      preferredWorkingDays: user.preferredWorkingDays,
    })));
  } catch (error) {
    console.error('Error fetching users:', error);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
});

app.get('/api/user-settings/:userId', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const { userId } = req.params;
    if (!canReadUserBalances(access, userId)) {
      return res.status(403).json({ error: 'Forbidden', resource: 'users', level: 'manage' });
    }
    const settings = await db.getUserSettings(userId);
    if (settings) {
      res.json(settings);
    } else {
      res.status(404).json({ error: 'User settings not found' });
    }
  } catch (error) {
    console.error('Error fetching user settings:', error);
    res.status(500).json({ error: 'Failed to fetch user settings' });
  }
});

app.post('/api/user-settings/:userId', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const { userId } = req.params;
    if (!canReadUserBalances(access, userId)) {
      return res.status(403).json({ error: 'Forbidden', resource: 'users', level: 'manage' });
    }
    // Identity/security fields are server-controlled. Never accept them from a
    // client body: trusting client-supplied email/oidcSub here would let a user
    // pre-claim another person's email and hijack the OIDC auto-link path.
    const body = (req.body ?? {}) as Record<string, unknown>;
    const {
      userId: _ignoredUserId,
      oidcSub: _ignoredOidcSub,
      oidcIssuer: _ignoredOidcIssuer,
      email: _ignoredEmail,
      emailVerified: _ignoredEmailVerified,
      ...safePatch
    } = body;
    const settings = await db.updateUserSettings(userId, safePatch);
    res.json(settings);
  } catch (error) {
    console.error('Error updating user settings:', error);
    res.status(500).json({ error: 'Failed to update user settings' });
  }
});

app.post('/api/users/migrate', async (req: Request, res: Response) => {
  try {
    const access = await requireAccess(req, res, 'users', 'manage');
    if (!access) return;
    const { oldUserId, newUserId } = req.body;
    if (!oldUserId || !newUserId) {
      return res.status(400).json({ error: 'Missing oldUserId or newUserId' });
    }
    // Migration deletes the old identity, so only the account itself may rewrite
    // its own id; anything else requires Owner (`data.clear`). Without this an
    // Admin holding only `users:manage` could target any user, including the
    // owner, and delete their identity row.
    const canClearData = access.evaluator.can('data.clear', 'manage', access.rootScopeId);
    if (oldUserId !== access.userId && !canClearData) {
      return res.status(403).json({ error: 'Forbidden', resource: 'data.clear', level: 'manage' });
    }
    // `migrateUser` deletes the old `userSettings` identity (used by the OIDC
    // auto-link path) but leaves the old user's grants behind. Doing that to a
    // grant holder orphans the grant; doing it to the owner silently removes the
    // only identity able to hold Owner, so refuse before the destructive write.
    const oldGrants = await db.listAccessGrants(oldUserId);
    if (hasOwnerGrant(oldGrants, access.rootScopeId)) {
      return res.status(400).json({
        error:
          'Refusing to migrate a user that holds the workspace owner grant: it would orphan the owner identity and lock the workspace out. Transfer access explicitly instead.',
      });
    }
    await db.migrateUser(oldUserId, newUserId);
    res.json({ success: true });
  } catch (error) {
    console.error('Error migrating user:', error);
    res.status(500).json({ error: 'Failed to migrate user' });
  }
});

app.delete('/api/users/:userId', async (req: Request, res: Response) => {
  try {
    const access = await requireAccess(req, res, 'users', 'manage');
    if (!access) return;
    const { userId } = req.params;
    // Do not let the last owner be deleted: the workspace would be left with no
    // owner grant and nobody able to manage access. Guard on the grants the
    // target user actually holds, so deleting a non-owner is never blocked by a
    // workspace that simply has no owner yet. The read-check-delete runs under
    // the same access-grant lock as the grant endpoints, otherwise two
    // concurrent deletes of two different owners each see the other still
    // present and both remove the last owner.
    const outcome = await db.withAccessGrantLock(async (): Promise<'last-owner' | 'deleted'> => {
      const allGrants = await db.listAccessGrants();
      const ownsRoot = hasEffectiveOwner(
        allGrants.filter((grant) => grant.userId === userId),
        access.rootScopeId,
        access.roles,
      );
      if (ownsRoot) {
        const remaining = allGrants.filter((grant) => grant.userId !== userId);
        if (
          !hasEffectiveOwnerConsideringDemo(
            remaining,
            access.rootScopeId,
            access.roles,
            access.userId,
            demoOpenOwner(),
          )
        ) {
          return 'last-owner';
        }
      }
      await db.deleteUser(userId);
      return 'deleted';
    });
    if (outcome === 'last-owner') {
      return res.status(400).json({ error: 'At least one owner grant must remain' });
    }
    // The DB rows are gone, but the access-state cache and the short-lived
    // session lookup cache may still hold the deleted user. Drop both and close
    // any open WebSocket so the account loses access immediately.
    clearSessionLookupCache();
    closeAccessConnections();
    res.status(204).send();
  } catch (error) {
    console.error('Error deleting user:', error);
    res.status(500).json({ error: 'Failed to delete user' });
  }
});

app.post('/api/users/clear', async (req: Request, res: Response) => {
  try {
    // Clearing every user is a workspace-wide destructive reset, so it requires
    // the same Owner-level `data.clear` permission as clear-all-data rather than
    // the Admin-held `users:manage`.
    const access = await requireAccess(req, res, 'data.clear', 'manage');
    if (!access) return;
    // This drops every account, session and access grant. In OIDC mode that
    // leaves nobody able to sign back in as owner, exactly like clear-all-data,
    // so apply the same lockout guard instead of silently bricking the deploy.
    if (authMode() === 'oidc' && !allowFirstLoginOwner()) {
      return res.status(409).json({
        error:
          'Refusing to clear all users in OIDC mode: it would delete every account and access grant and lock all users out. ' +
          'Set P3FO_ALLOW_FIRST_LOGIN_OWNER=true (and restart) to allow the first login to reclaim Owner, or reset the database directly.',
      });
    }
    if (db.clearAllUsers) {
      await db.clearAllUsers();
      clearSessionLookupCache();
      closeAccessConnections();
      res.json({ success: true });
    } else {
      res.status(501).json({ error: 'Not implemented' });
    }
  } catch (error) {
    console.error('Error clearing users:', error);
    res.status(500).json({ error: 'Failed to clear users' });
  }
});

app.post('/api/admin/clear-all-data', async (req: Request, res: Response) => {
  try {
    const access = await requireAccess(req, res, 'data.clear', 'manage');
    if (!access) return;
    if (db.clearAllData) {
      // This reset drops the access tables, every session and the OIDC
      // identity rows. In OIDC mode that leaves no account holding a grant, so
      // nobody can sign back in as owner and the workspace is unrecoverable
      // unless the first-login owner escape hatch is enabled. Refuse rather
      // than silently locking every user out.
      if (authMode() === 'oidc' && !allowFirstLoginOwner()) {
        return res.status(409).json({
          error:
            'Refusing to clear all data in OIDC mode: it would drop every access grant and session and lock all users out. ' +
            'Set P3FO_ALLOW_FIRST_LOGIN_OWNER=true (and restart) to allow the first login to reclaim Owner, or reset the database directly.',
        });
      }
      // Snapshot the operator's profile before the wipe: clearAllData drops
      // every userSettings row, and the client would otherwise recreate a
      // random default profile under the same userId.
      const callerSettings = await db.getUserSettings(access.userId);
      await db.clearAllData();
      // clearAllData drops the root circle and every grant. Rebuild the root
      // and make the operator who authorized the wipe its Owner immediately:
      // leaving ownership to the next request lets a different identity (for
      // example a sample user) claim the empty workspace, and leaving the root
      // at the legacy 'root' sentinel orphans the grant on the next restart.
      await reseedWorkspaceOwnerAfterReset(access.userId, callerSettings);
      // clearAllData drops the sessions and accessGrants tables, so the
      // session lookup cache and the coalesced access state still hold rows the
      // database no longer has. Drop both and close open WebSockets, exactly as
      // /api/users/clear and DELETE /api/users/:userId do, so a purged workspace
      // does not keep authorizing cached identities or live rooms.
      clearSessionLookupCache();
      closeAccessConnections();
      res.json({ success: true });
    } else {
      res.status(501).json({ error: 'Not implemented' });
    }
  } catch (error) {
    console.error('Error clearing all data:', error);
    res.status(500).json({ error: 'Failed to clear all data' });
  }
});

// App settings routes
app.get('/api/settings', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const settings = await db.getAppSettings();
    res.json(settings);
  } catch (error) {
    console.error('Error fetching app settings:', error);
    res.status(500).json({ error: 'Failed to fetch app settings' });
  }
});

app.patch('/api/settings', async (req: Request, res: Response) => {
  try {
    const access = await requireAccess(req, res, 'workspace.settings', 'manage');
    if (!access) return;
    const settings = await db.updateAppSettings(req.body);
    res.json(settings);
  } catch (error) {
    console.error('Error updating app settings:', error);
    res.status(500).json({ error: 'Failed to update app settings' });
  }
});

// QoL survey routes
// Raw, identified per-user wellbeing answers are personal: only an operator
// with `data.export` may read the full set (the backup path), and another user's
// single row needs `metrics:manage`. The metrics card gets the aggregate below.
app.get('/api/qol/all', async (req: Request, res: Response) => {
  try {
    const access = await requireAccess(req, res, 'data.export', 'read');
    if (!access) return;
    if (db.getAllQolSurveyResponses) {
      const responses = await db.getAllQolSurveyResponses();
      res.json(responses);
    } else {
      res.status(501).json({ error: 'Not implemented' });
    }
  } catch (error) {
    console.error('Error fetching all QoL survey responses:', error);
    res.status(500).json({ error: 'Failed to fetch all QoL survey responses' });
  }
});

// Server-computed QLI so `metrics:read` holders (every member/viewer) can render
// the metric without receiving raw per-user answers. Must be declared before the
// `/api/qol/:userId` route so it is not captured as a user id.
app.get('/api/qol/aggregate', async (req: Request, res: Response) => {
  try {
    const access = await requireAccess(req, res, 'metrics', 'read');
    if (!access) return;
    if (db.getAllQolSurveyResponses) {
      const responses = await db.getAllQolSurveyResponses();
      res.json(computeQliAggregate(responses));
    } else {
      res.json(null);
    }
  } catch (error) {
    console.error('Error computing QoL survey aggregate:', error);
    res.status(500).json({ error: 'Failed to compute QoL survey aggregate' });
  }
});

app.get('/api/qol/:userId', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const { userId } = req.params;
    if (userId !== access.userId && !access.evaluator.can('metrics', 'manage', access.rootScopeId)) {
      return res.status(403).json({ error: 'Forbidden', resource: 'metrics', level: 'manage' });
    }
    const response = await db.getQolSurveyResponse(userId);
    res.json(response);
  } catch (error) {
    console.error('Error fetching QoL survey response:', error);
    res.status(500).json({ error: 'Failed to fetch QoL survey response' });
  }
});

app.put('/api/qol/:userId', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const { userId } = req.params;
    // A user may always write their own survey. Restoring a workspace backup
    // replays every user's stored answers through this endpoint, so a
    // `data.import` manager must be able to write other users' rows as well;
    // otherwise the documented export/import round-trip fails partway through.
    if (
      userId !== access.userId &&
      !access.evaluator.can('data.import', 'manage', access.rootScopeId)
    ) {
      return res.status(403).json({ error: 'Forbidden', resource: 'self.qol', level: 'write' });
    }
    await db.saveQolSurveyResponse(userId, req.body);
    res.json({ success: true });
  } catch (error) {
    console.error('Error saving QoL survey response:', error);
    res.status(500).json({ error: 'Failed to save QoL survey response' });
  }
});

// Filters routes
app.get('/api/filters', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const filters = await db.getFilters();
    res.json(filters);
  } catch (error) {
    console.error('Error fetching filters:', error);
    res.status(500).json({ error: 'Failed to fetch filters' });
  }
});

app.put('/api/filters', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    await db.saveFilters(req.body);
    res.json({ success: true });
  } catch (error) {
    console.error('Error saving filters:', error);
    res.status(500).json({ error: 'Failed to save filters' });
  }
});

app.delete('/api/filters', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    await db.clearFilters();
    res.status(204).send();
  } catch (error) {
    console.error('Error clearing filters:', error);
    res.status(500).json({ error: 'Failed to clear filters' });
  }
});

const normalizeBoardBodyCards = (body: Record<string, unknown>): void => {
  if (!Array.isArray(body.cards)) return;
  body.cards = body.cards.map(card =>
    card && typeof card === 'object'
      ? normalizeCardOwnerFields(
          card as {
            authorId?: string | null;
            isAnonymous?: boolean;
            ownerId?: string | null;
          },
        )
      : card,
  );
};

/**
 * Apply the board-write normalisations shared by both board PUT routes: keep a
 * previously saved custom column order when an older client omits it (reading
 * only the stored order, not the whole board), and repair owner fields written
 * by pre-deploy clients during a rolling deploy.
 */
const preserveBoardWriteFields = async (
  body: Record<string, unknown>,
  readColumnOrder: () => Promise<string[] | undefined>,
): Promise<void> => {
  if (body.columnOrder === undefined) {
    const columnOrder = await readColumnOrder();
    if (Array.isArray(columnOrder)) body.columnOrder = columnOrder;
  }
  normalizeBoardBodyCards(body);
};

// Fertilization Board routes
app.get('/api/fertilization-board', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const scopeId = authorizeScopedRead(access, 'boards.fertilization', req, res);
    if (!scopeId) return;
    const state = await db.getFertilizationBoardState(scopeId);
    res.json(state);
  } catch (error: unknown) {
    console.error('Error fetching fertilization board state:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch fertilization board state', details: message });
  }
});

app.put('/api/fertilization-board', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const scopeId = authorizeScopedWrite(access, 'boards.fertilization', 'write', req, res, 'Invalid scope for board state');
    if (!scopeId) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    await preserveBoardWriteFields(body, () => db.getFertilizationBoardColumnOrder(scopeId));
    await db.updateFertilizationBoardState(body as never, scopeId);
    res.json({ success: true });
  } catch (error: unknown) {
    console.error('Error updating fertilization board state:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to update fertilization board state', details: message });
  }
});

// Dream Board routes
app.get('/api/dream-board', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const scopeId = authorizeScopedRead(access, 'boards.dream', req, res);
    if (!scopeId) return;
    const state = await db.getDreamBoardState(scopeId);
    res.json(state);
  } catch (error: unknown) {
    console.error('Error fetching dream board state:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch dream board state', details: message });
  }
});

app.put('/api/dream-board', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const scopeId = authorizeScopedWrite(access, 'boards.dream', 'write', req, res, 'Invalid scope for board state');
    if (!scopeId) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    await preserveBoardWriteFields(body, () => db.getDreamBoardColumnOrder(scopeId));
    await db.updateDreamBoardState(body as never, scopeId);
    res.json({ success: true });
  } catch (error: unknown) {
    console.error('Error updating dream board state:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to update dream board state', details: message });
  }
});

// Salary Board routes
app.get('/api/salary-board', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const scopeId = authorizeScopedRead(access, 'salary', req, res);
    if (!scopeId) return;
    const state = await db.getSalaryBoardState(scopeId);
    res.json(state);
  } catch (error: unknown) {
    console.error('Error fetching salary board state:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch salary board state', details: message });
  }
});

app.put('/api/salary-board', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const scopeId = authorizeScopedWrite(access, 'salary', 'write', req, res, 'Invalid scope for board state');
    if (!scopeId) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    await db.updateSalaryBoardState(body as never, scopeId);
    res.json({ success: true });
  } catch (error: unknown) {
    console.error('Error updating salary board state:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to update salary board state', details: message });
  }
});

// Board snapshot history (Dream + Fertilization boards)
const boardSnapshotTypeSchema = z.enum(BOARD_SNAPSHOT_TYPES);
const boardSnapshotTriggerSchema = z.enum(['manual', 'before-restart', 'before-restore']);
const boardSnapshotContentSchema = z
  .object({
    columns: z.array(z.unknown()),
    cards: z.array(z.unknown()),
    groups: z.array(z.unknown()),
  })
  .passthrough();
const boardSnapshotTitleSchema = z.string().trim().min(1).max(MAX_SNAPSHOT_TITLE_LENGTH);

const createBoardSnapshotSchema = z.object({
  boardType: boardSnapshotTypeSchema,
  title: boardSnapshotTitleSchema,
  createdBy: z.string().nullable().optional(),
  createdByLabel: z.string().nullable().optional(),
  trigger: boardSnapshotTriggerSchema,
  schemaVersion: z.number().int().nonnegative().max(CURRENT_SCHEMA_VERSION),
  content: boardSnapshotContentSchema,
});

const importBoardSnapshotSchema = z.object({
  id: z.string().min(1),
  boardType: boardSnapshotTypeSchema,
  // Multi-scope backups carry the owning scope per snapshot. Without this field
  // Zod strips it and every snapshot resolves to the root scope, wiping child
  // scope history via `replaceScopes` and dumping their snapshots into root.
  scopeCircleId: z.string().min(1).nullable().optional(),
  title: boardSnapshotTitleSchema,
  createdAt: z.string().min(1),
  createdBy: z.string().nullable().optional(),
  createdByLabel: z.string().nullable().optional(),
  trigger: boardSnapshotTriggerSchema,
  schemaVersion: z.number().int().nonnegative().max(CURRENT_SCHEMA_VERSION),
  content: boardSnapshotContentSchema,
  cardCount: z.number().optional(),
  groupCount: z.number().optional(),
  sizeBytes: z.number().optional(),
});

const importBoardSnapshotsSchema = z.object({
  boardType: boardSnapshotTypeSchema,
  snapshots: z.array(importBoardSnapshotSchema).max(MAX_SNAPSHOTS_PER_IMPORT),
  replaceScopes: z.array(z.string().min(1)).max(MAX_SCOPES_PER_IMPORT).optional(),
});

app.get('/api/board-snapshots', async (req: Request, res: Response) => {
  const parsed = boardSnapshotTypeSchema.safeParse(req.query.boardType);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid boardType' });
  }
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const scopeId = authorizeScopedRead(access, 'boards.snapshots', req, res);
    if (!scopeId) return;
    const includeContent = req.query.includeContent === 'true' || req.query.includeContent === '1';
    if (includeContent) {
      // Bound the response: serializing a scope's whole history (up to
      // MAX_SNAPSHOTS_PER_BOARD * MAX_SNAPSHOT_PAYLOAD_BYTES) in one res.json
      // would block the event loop and spike memory. Above the cap return
      // summaries so the client fetches content one snapshot at a time.
      const summaries = await db.listBoardSnapshots(parsed.data, scopeId);
      const totalBytes = summaries.reduce((sum, snapshot) => sum + snapshot.sizeBytes, 0);
      if (totalBytes > MAX_SNAPSHOT_INLINE_CONTENT_BYTES) {
        return res.json({ data: summaries, contentIncluded: false });
      }
      const data = await db.listBoardSnapshotsWithContent(parsed.data, scopeId);
      return res.json({ data, contentIncluded: true });
    }
    const data = await db.listBoardSnapshots(parsed.data, scopeId);
    res.json({ data });
  } catch (error: unknown) {
    console.error('Error listing board snapshots:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to list board snapshots', details: message });
  }
});

type SnapshotImportPayload = z.infer<typeof importBoardSnapshotsSchema>;

async function authorizeSnapshotImportPayload(
  req: Request,
  res: Response,
  parsed: SnapshotImportPayload,
): Promise<{ access: AccessState; snapshots: BoardSnapshot[]; replaceScopes?: string[] } | null> {
  const access = await requireRequestState(req, res);
  if (!access) return null;
  const snapshots = parsed.snapshots as unknown as BoardSnapshot[];
  const requested = requestedScope(req);
  // Import replaces every snapshot for a board type in each touched scope, so
  // authorize every scope actually present, not just the first snapshot. An
  // explicit `?scope` pins the whole import to that single scope. `replaceScopes`
  // names scopes whose empty history must also be cleared (full backups).
  // Normalize the legacy 'root' sentinel and reject role nodes so an import
  // cannot recreate stranded 'root' rows.
  const resolvedSnapshotScopes = snapshots.map((snapshot) =>
    resolveWritableScope(
      access,
      requested ?? (snapshot.scopeCircleId ?? access.rootScopeId),
    ),
  );
  const resolvedReplaceScopes = (parsed.replaceScopes ?? []).map((scopeId) =>
    resolveWritableScope(access, requested ?? scopeId),
  );
  const invalidScope =
    resolvedSnapshotScopes.some((scopeId) => !scopeId) ||
    resolvedReplaceScopes.some((scopeId) => !scopeId);
  if (invalidScope) {
    res.status(400).json({ error: 'Invalid scope in snapshot import' });
    return null;
  }
  const scopeIds = new Set<string>([
    ...(resolvedSnapshotScopes as string[]),
    ...(resolvedReplaceScopes as string[]),
  ]);
  if (scopeIds.size === 0) {
    // Preserve the legacy authorization check for an empty payload with no
    // explicit replacement scopes (nothing is deleted, but the route still
    // required manage at the requested/root scope).
    const fallbackScope = resolveWritableScope(access, requested ?? access.rootScopeId);
    if (!fallbackScope) {
      res.status(400).json({ error: 'Invalid scope in snapshot import' });
      return null;
    }
    scopeIds.add(fallbackScope);
  }
  for (const scopeId of scopeIds) {
    if (!access.evaluator.can('boards.snapshots', 'manage', scopeId)) {
      res.status(403).json({ error: 'Forbidden', resource: 'boards.snapshots', level: 'manage', scopeId });
      return null;
    }
  }
  return {
    access,
    snapshots: snapshots.map((snapshot, index) => ({
      ...snapshot,
      scopeCircleId: resolvedSnapshotScopes[index] as string,
    })),
    replaceScopes: parsed.replaceScopes ? [...new Set(resolvedReplaceScopes as string[])] : undefined,
  };
}

function respondSnapshotImportError(res: Response, error: unknown, context: string): void {
  if (error instanceof SnapshotImportSessionNotFoundError) {
    res.status(404).json({ error: error.message });
    return;
  }
  if (error instanceof SnapshotImportSessionLimitError) {
    res.status(413).json({ error: error.message });
    return;
  }
  console.error(context, error);
  const message = error instanceof Error ? error.message : String(error);
  res.status(500).json({ error: 'Failed to import board snapshots', details: message });
}

// Shared parse + cross-field validation for both the direct import routes and
// the staged batch route so their payload contract cannot drift.
function parseSnapshotImportRequest(req: Request, res: Response): SnapshotImportPayload | null {
  const parsed = importBoardSnapshotsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid snapshot import payload' });
    return null;
  }
  if (parsed.data.snapshots.some(snapshot => snapshot.boardType !== parsed.data.boardType)) {
    res.status(400).json({ error: 'Snapshot boardType mismatch' });
    return null;
  }
  return parsed.data;
}

const handleBoardSnapshotImport = async (req: Request, res: Response) => {
  const payload = parseSnapshotImportRequest(req, res);
  if (!payload) return;
  try {
    const authorized = await authorizeSnapshotImportPayload(req, res, payload);
    if (!authorized) return;
    await db.importBoardSnapshots(
      payload.boardType,
      authorized.snapshots,
      authorized.replaceScopes,
    );
    res.json({ success: true });
  } catch (error: unknown) {
    respondSnapshotImportError(res, error, 'Error importing board snapshots:');
  }
};

app.post('/api/board-snapshots/import', (req, res) => handleBoardSnapshotImport(req, res));
// Dedicated route for multi-scope/scoped restores. Clients use it whenever they
// send scopes/replaceScopes so a request routed to a pre-rollback replica 404s
// instead of stripping those fields and collapsing every scope into root.
app.post('/api/board-snapshots/import-scoped', (req, res) => handleBoardSnapshotImport(req, res));

const isValidSnapshotImportSessionId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9-]{1,128}$/.test(value);

// Atomic staged restore for multi-request backups: stage every batch without
// touching live history, then replace all touched scopes/board types in one DB
// transaction at commit. Older replicas 404 on these routes before any write
// (fail closed) rather than partially applying a later batch.
app.post('/api/board-snapshots/import-session', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const sessionId = crypto.randomUUID();
    await db.createBoardSnapshotImportSession(sessionId, access.userId, Date.now());
    res.json({ sessionId });
  } catch (error: unknown) {
    respondSnapshotImportError(res, error, 'Error creating board snapshot import session:');
  }
});

app.post('/api/board-snapshots/import-session/:sessionId/batch', async (req: Request, res: Response) => {
  const sessionId = req.params.sessionId;
  if (!isValidSnapshotImportSessionId(sessionId)) {
    return res.status(400).json({ error: 'Invalid snapshot import session id' });
  }
  const payload = parseSnapshotImportRequest(req, res);
  if (!payload) return;
  try {
    const authorized = await authorizeSnapshotImportPayload(req, res, payload);
    if (!authorized) return;
    await db.stageBoardSnapshotImportBatch(
      sessionId,
      authorized.access.userId,
      payload.boardType,
      authorized.snapshots,
      authorized.replaceScopes,
      Date.now(),
    );
    res.json({ success: true });
  } catch (error: unknown) {
    respondSnapshotImportError(res, error, 'Error staging board snapshot import batch:');
  }
});

app.post('/api/board-snapshots/import-session/:sessionId/commit', async (req: Request, res: Response) => {
  const sessionId = req.params.sessionId;
  if (!isValidSnapshotImportSessionId(sessionId)) {
    return res.status(400).json({ error: 'Invalid snapshot import session id' });
  }
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const session = await db.getBoardSnapshotImportSession(sessionId, access.userId, Date.now());
    if (!session) {
      return res.status(404).json({ error: 'Board snapshot import session not found or expired.' });
    }
    // Re-authorize every scope staged in the session: permissions may have
    // changed between staging and commit.
    for (const scopeId of session.scopes) {
      if (!access.evaluator.can('boards.snapshots', 'manage', scopeId)) {
        return res.status(403).json({ error: 'Forbidden', resource: 'boards.snapshots', level: 'manage', scopeId });
      }
    }
    await db.commitBoardSnapshotImportSession(sessionId, access.userId, Date.now());
    res.json({ success: true });
  } catch (error: unknown) {
    respondSnapshotImportError(res, error, 'Error committing board snapshot import session:');
  }
});

app.post('/api/board-snapshots/import-session/:sessionId/abort', async (req: Request, res: Response) => {
  const sessionId = req.params.sessionId;
  if (!isValidSnapshotImportSessionId(sessionId)) {
    return res.status(400).json({ error: 'Invalid snapshot import session id' });
  }
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    await db.abortBoardSnapshotImportSession(sessionId, access.userId);
    res.json({ success: true });
  } catch (error: unknown) {
    respondSnapshotImportError(res, error, 'Error aborting board snapshot import session:');
  }
});

app.post('/api/board-snapshots', async (req: Request, res: Response) => {
  const parsed = createBoardSnapshotSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid board snapshot payload' });
  }
  if (Buffer.byteLength(JSON.stringify(req.body), 'utf8') > MAX_SNAPSHOT_PAYLOAD_BYTES) {
    return res.status(413).json({ error: 'Board snapshot payload too large' });
  }
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const scopeId = authorizeScopedWrite(
      access,
      'boards.snapshots',
      'write',
      req,
      res,
      'Invalid scope for board snapshot',
    );
    if (!scopeId) return;
    const summary = await db.createBoardSnapshot({
      boardType: parsed.data.boardType,
      scopeCircleId: scopeId,
      title: parsed.data.title,
      createdBy: parsed.data.createdBy ?? null,
      createdByLabel: parsed.data.createdByLabel ?? null,
      trigger: parsed.data.trigger,
      schemaVersion: parsed.data.schemaVersion,
      content: parsed.data.content as unknown as CreateBoardSnapshotInput['content'],
    });
    res.status(201).json(summary);
  } catch (error: unknown) {
    console.error('Error creating board snapshot:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to create board snapshot', details: message });
  }
});

app.get('/api/board-snapshots/:id', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const snapshot = await db.getBoardSnapshot(req.params.id);
    if (!snapshot) {
      return res.status(404).json({ error: 'Board snapshot not found' });
    }
    if (!access.evaluator.can('boards.snapshots', 'read', snapshot.scopeCircleId ?? access.rootScopeId)) {
      return res.status(404).json({ error: 'Board snapshot not found' });
    }
    res.json(snapshot);
  } catch (error: unknown) {
    console.error('Error fetching board snapshot:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch board snapshot', details: message });
  }
});

app.patch('/api/board-snapshots/:id', async (req: Request, res: Response) => {
  const parsed = z.object({ title: boardSnapshotTitleSchema }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid snapshot title' });
  }
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const snapshot = await db.getBoardSnapshot(req.params.id);
    if (!snapshot) return res.status(404).json({ error: 'Board snapshot not found' });
    if (!access.evaluator.can('boards.snapshots', 'write', snapshot.scopeCircleId ?? access.rootScopeId)) {
      return res.status(404).json({ error: 'Board snapshot not found' });
    }
    await db.renameBoardSnapshot(req.params.id, parsed.data.title);
    res.json({ success: true });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof BoardSnapshotNotFoundError) {
      return res.status(404).json({ error: 'Board snapshot not found' });
    }
    console.error('Error renaming board snapshot:', error);
    res.status(500).json({ error: 'Failed to rename board snapshot', details: message });
  }
});

app.delete('/api/board-snapshots/:id', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const snapshot = await db.getBoardSnapshot(req.params.id);
    if (!snapshot) return res.status(404).json({ error: 'Board snapshot not found' });
    if (!access.evaluator.can('boards.snapshots', 'manage', snapshot.scopeCircleId ?? access.rootScopeId)) {
      return res.status(404).json({ error: 'Board snapshot not found' });
    }
    await db.deleteBoardSnapshot(req.params.id);
    res.status(204).send();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof BoardSnapshotNotFoundError) {
      return res.status(404).json({ error: 'Board snapshot not found' });
    }
    console.error('Error deleting board snapshot:', error);
    res.status(500).json({ error: 'Failed to delete board snapshot', details: message });
  }
});

// Sprint ceremony routes
function redactDrivingEffectiveness(
  state: SprintStateEntity,
  canReadMetrics: boolean,
): SprintStateEntity {
  if (canReadMetrics) return state;
  return {
    ...state,
    sprints: state.sprints.map((sprint) =>
      sprint.drivingMetrics
        ? {
            ...sprint,
            drivingMetrics: { ...sprint.drivingMetrics, effectiveness: null },
          }
        : sprint,
    ),
  };
}

app.get('/api/sprint-state', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const scopeId = authorizeScopedRead(access, 'sprints', req, res);
    if (!scopeId) return;
    const state = await db.getSprintState(scopeId);
    if (!state) {
      res.json(state);
      return;
    }
    // The QLI aggregate is gated behind `metrics:read` at the workspace root by
    // `/api/qol/aggregate`; the recorded effectiveness is the same workspace-wide
    // value, so redact it unless the reader can read metrics at the root scope
    // (a child-scope grant must not disclose other circles' QoL data).
    res.json(
      redactDrivingEffectiveness(
        state,
        access.evaluator.can('metrics', 'read', access.rootScopeId),
      ),
    );
  } catch (error: unknown) {
    console.error('Error fetching sprint state:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch sprint state', details: message });
  }
});

const sprintStateBodySchema = z
  .object({
    activeSprintId: z.string().nullable(),
    draftSprintId: z.string().nullable(),
    sprints: z.array(
      z
        .object({
          id: z.string(),
          name: z.string(),
          goal: z.string(),
          status: z.enum(['draft', 'active', 'closed']),
          scope: z.array(z.unknown()),
          startDate: z.string(),
          endDate: z.string(),
          capacity: z
            .object({
              theoreticalPoints: z.number(),
              practicePct: z.number(),
              eftCount: z.number(),
              workingDays: z.number(),
              impediments: z.array(z.unknown()),
            })
            .passthrough(),
          metrics: z
            .object({
              committedPoints: z.number(),
              scopeDonePoints: z.number(),
              openPoints: z.number(),
              carriedPoints: z.number(),
              unplannedDonePoints: z.number(),
              achievedPoints: z.number(),
              lastTheoreticalPoints: z.number(),
              errorPct: z.number(),
              velocity: z.number(),
              completionPct: z.number(),
              remainingToTarget: z.number(),
            })
            .passthrough(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

app.put('/api/sprint-state', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const scopeId = authorizeScopedWrite(access, 'sprints', 'manage', req, res, 'Invalid scope for sprint state');
    if (!scopeId) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    // `force` is a full-state restore that bypasses the concurrency and status
    // guards below and the immutable-artifact merge. That is a data-import
    // operation, so only a caller with root `data.import` may request it.
    // Otherwise a sprint manager could erase server-computed driving metrics or
    // snapshots (and bypass the start/close invariants) from a plain write.
    const force =
      body.force === true &&
      access.evaluator.can('data.import', 'manage', access.rootScopeId);
    const baseUpdatedAt = typeof body.baseUpdatedAt === 'string' ? body.baseUpdatedAt : undefined;
    const stateBody = { ...body };
    delete stateBody.force;
    delete stateBody.baseUpdatedAt;

    const parsed = sprintStateBodySchema.safeParse(stateBody);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid sprint state', details: parsed.error.flatten() });
      return;
    }
    const incoming = parsed.data as unknown as SprintStateEntity;

    await withSprintStateLock(scopeId, async () => {
      const current = await db.getSprintState(scopeId);
      if (current && !force) {
        if (current.updatedAt && baseUpdatedAt !== current.updatedAt) {
          res.status(409).json({ error: 'Sprint state changed since it was loaded' });
          return;
        }

        const currentIds = new Set(current.sprints.map((sprint) => sprint.id));
        const incomingById = new Map(incoming.sprints.map((sprint) => [sprint.id, sprint]));

        // Never let a stale client erase a sprint the scheduler just created.
        const missing = current.sprints.find((sprint) => !incomingById.has(sprint.id));
        if (missing) {
          res.status(409).json({ error: `Sprint ${missing.id} is missing from the incoming state` });
          return;
        }

        for (const sprint of incoming.sprints) {
          if (!currentIds.has(sprint.id) && sprint.status !== 'draft') {
            res.status(409).json({ error: `Sprint ${sprint.id} must be created as a draft` });
            return;
          }
        }

        for (const stored of current.sprints) {
          const next = incomingById.get(stored.id);
          if (!next) continue;
          if (next.status !== stored.status) {
            res.status(409).json({
              error: `Sprint ${stored.id} status can only change through the start/close endpoints`,
            });
            return;
          }
        }

        const activeSprints = incoming.sprints.filter((sprint) => sprint.status === 'active');
        if (activeSprints.length > 1) {
          res.status(409).json({ error: 'Only one sprint can be active at a time' });
          return;
        }
        if (incoming.activeSprintId && activeSprints[0]?.id !== incoming.activeSprintId) {
          res.status(409).json({ error: 'activeSprintId must reference the active sprint' });
          return;
        }
        if (!incoming.activeSprintId && activeSprints.length > 0) {
          res.status(409).json({ error: 'An active sprint must be referenced by activeSprintId' });
          return;
        }
        if (incoming.draftSprintId) {
          const draft = incoming.sprints.find((sprint) => sprint.id === incoming.draftSprintId);
          if (!draft || draft.status !== 'draft') {
            res.status(409).json({ error: 'draftSprintId must reference a draft sprint' });
            return;
          }
        }
      }

      // Driving metrics and the close snapshot are server-computed, immutable
      // artifacts. This client write round-trips the whole per-scope document
      // (including a redacted copy for readers without root `metrics:read`), so
      // merge the stored artifacts back before it is persisted. A forced restore
      // (data import) is the only caller allowed to overwrite them.
      if (force) {
        await db.updateSprintState(
          { ...incoming, scopeCircleId: scopeId },
          scopeId,
          { mergeServerArtifacts: false },
        );
      } else {
        const merged = {
          ...mergeServerOwnedSprintArtifacts(incoming, current),
          scopeCircleId: scopeId,
        };
        // Write through the atomic compare-and-update so this is safe across
        // replicas too: the condition is the `updatedAt` read above, and the
        // `ON CONFLICT` path re-checks it in SQL. A close (or any other write)
        // that lands on another replica between our read and here makes this
        // write a no-op instead of overwriting the closed sprint with the
        // pre-close document and losing its server-owned artifacts.
        const written = await db.compareAndUpdateSprintState(
          merged,
          current?.updatedAt ?? null,
          scopeId,
        );
        if (!written) {
          res.status(409).json({ error: 'Sprint state changed by another writer; retry' });
          return;
        }
      }
      res.json({ success: true });
    });
  } catch (error: unknown) {
    console.error('Error updating sprint state:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to update sprint state', details: message });
  }
});

app.post('/api/sprint-state/close', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const scopeId = authorizeScopedWrite(
      access,
      'sprints',
      'manage',
      req,
      res,
      'Invalid scope for sprint close',
    );
    if (!scopeId) return;
    const { sprintId, outcomes = {} } = req.body as {
      sprintId?: string;
      outcomes?: Record<string, 'done' | 'carried' | 'backlog' | 'dropped'>;
    };
    // Read the source state and reject a missing or draft sprint before doing
    // any expensive work: a duplicate, retry or stale close must not pay the
    // task scan and analytics reads only to return 404/409.
    const state: SprintStateEntity = (await db.getSprintState(scopeId)) ?? createEmptySprintState(scopeId);
    const sprint = state.sprints.find((candidate) => candidate.id === sprintId);
    if (!sprint) {
      res.status(404).json({ error: 'Sprint not found' });
      return;
    }
    if (sprint.status === 'draft') {
      res.status(409).json({ error: 'Only an active sprint can be closed' });
      return;
    }
    if (sprint.status === 'closed') {
      // Closing is two separate DB writes: the authoritative sprint state, then
      // the derived task `sprintTarget` flags. If the process died or the flag
      // write failed after the state landed, the sprint is already closed and a
      // plain retry used to be rejected with 409, leaving done/backlog/dropped
      // tasks mis-flagged with no self-healing path (`sweepSprintState` never
      // reconciles closed sprints). Re-derive the flags from the persisted close
      // scope so a retry or duplicate close converges instead of stranding the
      // stale flags. The derivation mirrors the primary close path exactly.
      const repairEntities = (
        await db.getTasks(undefined, undefined, undefined, undefined, undefined, {
          scopeIds: [scopeId],
        })
      ).data;
      const repairById = new Map(repairEntities.map((entity) => [entity.id, entity]));
      // A duplicate or retried close of an *older* sprint must not override the
      // targeting decision of a newer sprint. A newer sprint's start (or close)
      // owns the flag for the tasks it covers, so re-deriving from this
      // historical close would clear a task the newer sprint targets (`backlog`
      // outcome → false) or re-assert a `carried` flag the newer sprint
      // deliberately dropped. Skip the tasks a newer sprint governs and skip the
      // `carried` direction once a newer sprint has actually started.
      const newerSprints = state.sprints.filter(
        (candidate) => candidate.id !== sprint.id && candidate.startDate > sprint.startDate,
      );
      const newerTargetedIds = new Set(
        newerSprints.flatMap((candidate) => candidate.scope.map((item) => item.taskId)),
      );
      const hasNewerStartedSprint = newerSprints.some(
        (candidate) => candidate.status !== 'draft',
      );
      const repairUpdates = scopeSprintTargetUpdates(sprint.scope)
        .filter((update) => {
          const entity = repairById.get(update.id);
          if (!entity) return false;
          if (newerTargetedIds.has(update.id)) return false;
          if (update.sprintTarget && hasNewerStartedSprint) return false;
          // A stored close outcome of `carried` must not re-flag a task that has
          // since become terminal (Done/Dropped/Archived). `applyClose` only
          // carries a non-terminal task, and the next sprint's start
          // reconciliation clears the flag on terminal tasks; forcing it back to
          // true from the historical scope would corrupt the task's current
          // state. Leave already-correct terminal flags untouched.
          if (update.sprintTarget && isTerminalTask(entity)) return false;
          return Boolean(entity.sprintTarget) !== update.sprintTarget;
        });
      if (repairUpdates.length > 0) {
        await withSprintStateLock(scopeId, async () => {
          await db.bulkUpdateSprintTargets(repairUpdates);
          for (const update of repairUpdates) {
            const entity = repairById.get(update.id);
            if (entity) broadcastTaskToYjs({ ...entity, sprintTarget: update.sprintTarget });
          }
        });
      }
      res.json(
        redactDrivingEffectiveness(
          state,
          access.evaluator.can('metrics', 'read', access.rootScopeId),
        ),
      );
      return;
    }
    // Gather the close inputs and the heavyweight analytics reads *before*
    // acquiring this scope's sprint-state lock. The critical section must only
    // cover the state read-modify-write; running `listUsers`,
    // `getAllQolSurveyResponses` or the per-sprint WHO-5 read inside it
    // serializes the scope's other sprint-state writers behind those scans.
    const entities = (await db.getTasks(undefined, undefined, undefined, undefined, undefined, { scopeIds: [scopeId] })).data;
    const tasks = toSprintTasks(entities);
    const metricTasks = toMetricTasks(entities);
    const appSettings = await db.getAppSettings();
    const timeZone = appSettings?.timezone ?? 'Europe/Zurich';
    // Driving-metrics capture is best-effort: a slow or failing analytics read
    // must never abort the close itself (the scheduler and browser paths follow
    // the same rule). On failure the sprint still closes without metrics.
    let analytics: {
      users: UserWorkloadRow[];
      qli: ReturnType<typeof computeQliAggregate> | null;
      who5: ReturnType<typeof buildWellbeingAggregate> | null;
    } | null = null;
    try {
      // Capture the aggregate on every path: reads are gated at the
      // sprint-state endpoint, and the scheduler/browser close paths always
      // record it, so gating capture here would make the stored numbers depend
      // on who closed.
      const { users, qli } = await resolveCloseAnalytics(db);
      const who5 = await resolveSprintWho5(db, scopeId, sprint.id);
      analytics = { users, qli, who5 };
    } catch (metricsError: unknown) {
      console.error('Error gathering sprint close analytics:', metricsError);
    }
    // Compute the entire closed sprint before acquiring this scope's lock:
    // `applyClose` builds the burndown and curation snapshot (a per-day walk over
    // every task) and `captureSprintDrivingMetrics` builds task/ancestor/timer
    // maps. Both are CPU work that must not serialize the scope's other
    // sprint-state writers. This mirrors the scheduler's compute-outside /
    // write-inside split: only the compare-and-update and the dependent
    // task-flag writes run under the lock.
    const closed = applyClose(
      sprint,
      tasks,
      outcomes,
      previousClosedTargetPoints(state, sprint),
      'manual',
      new Date().toISOString(),
      timeZone,
    );
    let closedWithMetrics: SprintEntity = closed;
    if (analytics) {
      // Building the record is best-effort like the analytics read above: a
      // failure here (e.g. a malformed persisted timer entry) must not abort the
      // close. The sprint still closes without metrics, matching the scheduler
      // and browser close paths.
      try {
        closedWithMetrics = {
          ...closed,
          drivingMetrics: captureSprintDrivingMetrics({
            tasks: metricTasks,
            users: analytics.users,
            settings: appSettings,
            effectiveness: analytics.qli?.score ?? null,
            ...who5CaptureFields(analytics.who5),
            capturedAt: closed.updatedAt,
          }),
        };
      } catch (metricsError: unknown) {
        console.error('Error capturing sprint driving metrics:', metricsError);
      }
    }
    const next: SprintStateEntity = {
      ...state,
      sprints: state.sprints.map((candidate) =>
        candidate.id === sprint.id ? closedWithMetrics : candidate,
      ),
      activeSprintId: state.activeSprintId === sprint.id ? null : state.activeSprintId,
      updatedAt: new Date().toISOString(),
    };
    const byId = new Map(entities.map((entity) => [entity.id, entity]));
    const updates = scopeSprintTargetUpdates(closedWithMetrics.scope)
      // A sprint's scope is client-writable (PUT /api/sprint-state), so only
      // write flags for a task that actually belongs to the authorized scope
      // (`entities` is fetched with scopeIds: [scopeId]). Without this check a
      // `sprints:manage` caller could embed a foreign task id in the scope and
      // flip its `sprintTarget` flag on close, even lacking write access there.
      .filter((update) => byId.has(update.id))
      .filter((update) => Boolean(byId.get(update.id)?.sprintTarget) !== update.sprintTarget);

    // Write phase: guard the persisted `updatedAt` so a sprint that another
    // writer closed (or otherwise changed) between our read and here is not
    // re-closed from a stale snapshot. Only after the state write lands do we
    // touch the derived task flags, matching the scheduler's ordering.
    const applied = await withSprintStateLock(scopeId, async () => {
      const written = await db.compareAndUpdateSprintState(
        { ...next, scopeCircleId: scopeId },
        state.updatedAt ?? null,
        scopeId,
      );
      if (!written) return false;
      if (updates.length > 0) {
        await db.bulkUpdateSprintTargets(updates);
        for (const update of updates) {
          const entity = byId.get(update.id);
          if (entity) broadcastTaskToYjs({ ...entity, sprintTarget: update.sprintTarget });
        }
      }
      return true;
    });
    if (!applied) {
      // Another writer (scheduler or a concurrent close) won the race. The
      // client refetches on 409 and converges on the persisted state.
      res.status(409).json({ error: 'Sprint state changed by another writer; retry the close' });
      return;
    }
    res.json(
      redactDrivingEffectiveness(
        next,
        access.evaluator.can('metrics', 'read', access.rootScopeId),
      ),
    );
  } catch (error: unknown) {
    console.error('Error closing sprint:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to close sprint', details: message });
  }
});

app.post('/api/sprint-state/reopen', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const scopeId = authorizeScopedWrite(
      access,
      'sprints',
      'manage',
      req,
      res,
      'Invalid scope for sprint reopen',
    );
    if (!scopeId) return;
    const { sprintId } = req.body as { sprintId?: string };
    if (!sprintId) {
      res.status(400).json({ error: 'sprintId is required' });
      return;
    }
    const state: SprintStateEntity = (await db.getSprintState(scopeId)) ?? createEmptySprintState(scopeId);
    const sprint = state.sprints.find((candidate) => candidate.id === sprintId);
    if (!sprint) {
      res.status(404).json({ error: 'Sprint not found' });
      return;
    }
    // Idempotent: reopening an already-active sprint is a no-op, so a retry
    // after a partial write converges instead of failing.
    if (sprint.status === 'active') {
      res.json(
        redactDrivingEffectiveness(
          state,
          access.evaluator.can('metrics', 'read', access.rootScopeId),
        ),
      );
      return;
    }
    const blocked = reopenBlockedReason(state, sprint);
    if (blocked) {
      res.status(409).json({ error: blocked });
      return;
    }
    const entities = (
      await db.getTasks(undefined, undefined, undefined, undefined, undefined, { scopeIds: [scopeId] })
    ).data;
    const tasks = toSprintTasks(entities);
    const appSettings = await db.getAppSettings();
    const now = new Date().toISOString();
    const reopened = applyReopen(
      sprint,
      tasks,
      previousClosedTargetPoints(state, sprint),
      now,
      appSettings?.timezone ?? 'Europe/Zurich',
    );
    const next: SprintStateEntity = {
      ...state,
      sprints: state.sprints.map((candidate) =>
        candidate.id === sprint.id ? reopened : candidate,
      ),
      activeSprintId: reopened.id,
      updatedAt: now,
    };
    const byId = new Map(entities.map((entity) => [entity.id, entity]));
    const scopeTaskIds = new Set(reopened.scope.map((item) => item.taskId));
    // Restore the active-sprint targeting the close cleared on done/backlog/
    // dropped items. Scope tasks absent from the authorized task list (e.g. a
    // foreign id a client injected) are left untouched.
    const updates = entities
      .filter((entity) => scopeTaskIds.has(entity.id) && !entity.sprintTarget)
      .map((entity) => ({ id: entity.id, sprintTarget: true }));
    // `compareAndUpdateSprintState` writes the artifact mirror verbatim (unlike
    // the merged `updateSprintState`), so clearing drivingMetrics/snapshot in
    // the reopened sprint also clears its `serverArtifacts` mirror.
    const applied = await withSprintStateLock(scopeId, async () => {
      const written = await db.compareAndUpdateSprintState(
        { ...next, scopeCircleId: scopeId },
        state.updatedAt ?? null,
        scopeId,
      );
      if (!written) return false;
      if (updates.length > 0) {
        await db.bulkUpdateSprintTargets(updates);
        for (const update of updates) {
          const entity = byId.get(update.id);
          if (entity) broadcastTaskToYjs({ ...entity, sprintTarget: update.sprintTarget });
        }
      }
      return true;
    });
    if (!applied) {
      res.status(409).json({ error: 'Sprint state changed by another writer; retry the reopen' });
      return;
    }
    res.json(
      redactDrivingEffectiveness(
        next,
        access.evaluator.can('metrics', 'read', access.rootScopeId),
      ),
    );
  } catch (error: unknown) {
    console.error('Error reopening sprint:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to reopen sprint', details: message });
  }
});

app.get('/api/sprint-wellbeing/:sprintId', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    // The response now includes the caller's own raw answers for the queried
    // userId, so its body depends on who is authenticated even though the URL
    // does not. A shared cache must never reuse one contributor's answers for
    // another caller requesting the same URL.
    res.setHeader('Cache-Control', 'private, no-store');
    const { sprintId } = req.params;
    const userId = typeof req.query.userId === 'string' ? req.query.userId : '';
    if (!userId) {
      res.status(400).json({ error: 'userId is required' });
      return;
    }
    if (userId !== access.userId && !access.evaluator.can('users', 'manage', access.rootScopeId)) {
      return res.status(403).json({ error: 'Forbidden', resource: 'self.qol', level: 'read' });
    }
    const scopeId = authorizeScopedRead(access, 'sprints', req, res);
    if (!scopeId) return;
    const state = await db.getSprintState(scopeId);
    const sprint = state?.sprints.find((candidate) => candidate.id === sprintId);
    if (!sprint) {
      res.status(404).json({ error: 'Sprint not found' });
      return;
    }
    const answers = await db.getSprintWellbeing(scopeId, sprintId);
    const own = answers.find((entry) => entry.userId === userId);
    res.json(
      buildWellbeingStatus({
        status: sprint.status,
        hasResponse: Boolean(own),
        // Never expose answers to anyone but the contributing user themselves.
        ownAnswers: userId === access.userId ? own?.answers : undefined,
        allAnswers: answers.map((entry) => entry.answers),
      }),
    );
  } catch (error: unknown) {
    console.error('Error reading sprint well-being:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to read sprint well-being', details: message });
  }
});

app.post('/api/sprint-wellbeing/:sprintId', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const { sprintId } = req.params;
    const { answers } = req.body as { answers?: unknown };
    const valid =
      Array.isArray(answers) &&
      answers.length === WHO5_QUESTIONS.length &&
      answers.every((value) => Number.isInteger(value) && value >= 0 && value <= 5);
    if (!valid) {
      res.status(400).json({ error: 'A userId and five integer answers between 0 and 5 are required' });
      return;
    }
    const scopeId = authorizeScopedRead(access, 'sprints', req, res, req.body as Record<string, unknown>);
    if (!scopeId) return;
    // Serialize with this scope's sprint close/reopen writes so the open-status
    // check and the upsert observe one consistent sprint state, without blocking
    // other scopes behind a process-wide lock. Only the status read and the
    // write run inside the lock; the aggregate read below runs after it.
    const outcome = await withSprintStateLock(scopeId, async () => {
      const state = await db.getSprintState(scopeId);
      const sprint = state?.sprints.find((candidate) => candidate.id === sprintId);
      if (!sprint) return { kind: 'not_found' as const };
      // Check only whether the caller already has a response (narrow probe
      // rather than reading every contributor's answers) and delegate to the
      // shared predicate, so the editability rule has one source of truth.
      const hasExisting = await db.hasSprintWellbeing(scopeId, sprintId, access.userId);
      if (!canEditWellbeingResponse(sprint.status, hasExisting)) {
        return { kind: 'closed' as const };
      }
      await db.submitSprintWellbeing(scopeId, sprintId, access.userId, answers as number[]);
      return { kind: 'ok' as const, status: sprint.status };
    });
    if (outcome.kind === 'not_found') {
      res.status(404).json({ error: 'Sprint not found' });
      return;
    }
    if (outcome.kind === 'closed') {
      res.status(409).json({
        error: 'Sprint is closed; well-being responses can no longer be edited',
      });
      return;
    }
    // Build the aggregate from the persisted rows rather than re-deriving the
    // upsert merge in memory, so this response cannot drift from storage.
    const stored = await db.getSprintWellbeing(scopeId, sprintId);
    res.json(
      buildWellbeingStatus({
        status: outcome.status,
        hasResponse: true,
        ownAnswers: answers as number[],
        allAnswers: stored.map((entry) => entry.answers),
      }),
    );
  } catch (error: unknown) {
    console.error('Error submitting sprint well-being:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to submit sprint well-being', details: message });
  }
});

/**
 * Resolve the names attributed to retro contributions. The caller's own name is
 * always resolved; other contributors are only looked up once the sprint is
 * closed, matching the reveal rule in `buildSprintRetroStatus`. One batched,
 * narrow query resolves every author, so a closing report does not issue one
 * `getUserSettings` (`SELECT *`, including the base64 logo blob) per contributor.
 */
async function resolveRetroAuthors(
  records: ReadonlyArray<{ userId: string }>,
  viewerId: string,
  revealAll: boolean,
): Promise<Map<string, SprintRetroAuthor | null>> {
  const userIds = revealAll
    ? [...new Set(records.map((record) => record.userId))]
    : records.some((record) => record.userId === viewerId)
      ? [viewerId]
      : [];
  const authors = new Map<string, SprintRetroAuthor | null>();
  if (userIds.length === 0) return authors;
  const profiles = await db.getUserProfiles(userIds);
  for (const profile of profiles) {
    authors.set(profile.userId, {
      trigram: profile.trigram ?? null,
      username: profile.username ?? null,
    });
  }
  return authors;
}

/**
 * Read a sprint's stored contributions and compose the per-viewer status. The
 * GET and POST retro endpoints both return this shape, so the read/author/build
 * block lives in one place and the reveal gate comes from `isRetroRevealed`
 * rather than a per-handler `=== 'closed'` check that could drift.
 */
async function composeSprintRetroStatus(
  scopeId: string,
  sprint: SprintEntity,
  viewerId: string,
): Promise<SprintRetroStatus> {
  const revealed = isRetroRevealed(sprint.status);
  // Only the caller's own row is exposed before close, so read just that row
  // instead of every contributor's text.
  const records = await db.getSprintRetroContributions(
    scopeId,
    sprint.id,
    revealed ? undefined : viewerId,
  );
  const authors = await resolveRetroAuthors(records, viewerId, revealed);
  return buildSprintRetroStatus({
    sprintId: sprint.id,
    status: sprint.status,
    viewerId,
    records,
    authors,
  });
}

// Backup routes. These are declared before `/api/sprint-retro/:sprintId` so
// `export`/`import` are not captured as sprint ids. A backup reads every
// contributor's notes (including pre-close drafts), which is the same trust
// level as the raw QoL/user export, so it is gated on `data.export` rather than
// the per-sprint reveal rule that hides others' drafts from ordinary members.
app.get('/api/sprint-retro/export', async (req: Request, res: Response) => {
  try {
    const access = await requireAccess(req, res, 'data.export', 'read');
    if (!access) return;
    const scopeId = authorizeScopedRead(access, 'sprints', req, res);
    if (!scopeId) return;
    res.json(await db.getAllSprintRetroContributions(scopeId));
  } catch (error: unknown) {
    console.error('Error exporting sprint retro contributions:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to export sprint retro contributions', details: message });
  }
});

app.post('/api/sprint-retro/import', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    if (!access.evaluator.can('data.import', 'manage', access.rootScopeId)) {
      return res.status(403).json({ error: 'Forbidden', resource: 'data.import', level: 'manage' });
    }
    const body = (req.body ?? {}) as { scopeCircleId?: unknown; contributions?: unknown };
    // Resolve the scope through the shared `requestedScope` helper so this route
    // honors the same `?scope` query the paired export route uses instead of a
    // hand-rolled, body-only copy that can drift.
    const scopeId = normalizeScopeSentinel(
      requestedScope(req, body as Record<string, unknown>),
      access.rootScopeId,
    );
    // Fail closed: this import replaces the scope's stored contributions, so a
    // missing or malformed `contributions` section must be rejected rather than
    // coerced to an empty set, which would delete every stored note for the
    // scope. An explicit empty array still clears, matching the backup contract.
    if (!Array.isArray(body.contributions)) {
      return res.status(400).json({ error: 'Expected an array of contributions' });
    }
    const raw = body.contributions;
    // Coarse guard against a pathological payload. This must stay above what the
    // 10 MB request-body limit can encode (the real ceiling), otherwise a backup
    // the app itself exported from a busy scope would be rejected on restore —
    // after the earlier restore steps were already applied. The DB import batches
    // its inserts, so a body-sized batch does not keep the replace transaction
    // open for thousands of round-trips.
    if (raw.length > 100000) {
      return res.status(413).json({ error: 'Too many sprint retro contributions in one import' });
    }
    const records: SprintRetroContributionExport[] = [];
    for (const item of raw) {
      // Reject the whole import on any malformed row. Skipping or empty-filling
      // a row here would still commit the scope-wide replace, silently deleting
      // the stored notes the bad row failed to round-trip.
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return res.status(400).json({ error: 'Invalid sprint retro contribution entry' });
      }
      const row = item as Record<string, unknown>;
      if (typeof row.sprintId !== 'string' || !row.sprintId) {
        return res.status(400).json({ error: 'Sprint retro contribution is missing sprintId' });
      }
      if (typeof row.userId !== 'string' || !row.userId) {
        return res.status(400).json({ error: 'Sprint retro contribution is missing userId' });
      }
      if (!row.fields || typeof row.fields !== 'object' || Array.isArray(row.fields)) {
        return res.status(400).json({ error: 'Sprint retro contribution is missing fields' });
      }
      records.push({
        sprintId: row.sprintId,
        userId: row.userId,
        fields: normalizeRetroContribution(row.fields as Record<string, unknown>),
        updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : new Date().toISOString(),
      });
    }
    await db.importSprintRetroContributions(scopeId, records);
    res.json({ ok: true });
  } catch (error: unknown) {
    console.error('Error importing sprint retro contributions:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to import sprint retro contributions', details: message });
  }
});

app.get('/api/sprint-retro/:sprintId', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const { sprintId } = req.params;
    const scopeId = authorizeScopedRead(access, 'sprints', req, res);
    if (!scopeId) return;
    const state = await db.getSprintState(scopeId);
    const sprint = state?.sprints.find((candidate) => candidate.id === sprintId);
    if (!sprint) {
      res.status(404).json({ error: 'Sprint not found' });
      return;
    }
    res.json(await composeSprintRetroStatus(scopeId, sprint, access.userId));
  } catch (error: unknown) {
    console.error('Error reading sprint retro contributions:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to read sprint retro contributions', details: message });
  }
});

app.post('/api/sprint-retro/:sprintId', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const { sprintId } = req.params;
    const scopeId = authorizeScopedRead(access, 'sprints', req, res, req.body as Record<string, unknown>);
    if (!scopeId) return;
    const state = await db.getSprintState(scopeId);
    const sprint = state?.sprints.find((candidate) => candidate.id === sprintId);
    if (!sprint) {
      res.status(404).json({ error: 'Sprint not found' });
      return;
    }
    // The ceremony's retro step runs after the sprint is closed, so writing the
    // caller's *own* attributed contribution stays allowed for a closed sprint.
    // Only other people's notes are gated (revealed by the read endpoint once
    // closed); this never lets a caller edit someone else's row.
    const fields = normalizeRetroContribution(
      (req.body as { fields?: Record<string, unknown> } | undefined)?.fields,
    );
    await db.upsertSprintRetroContribution(scopeId, sprintId, access.userId, fields);
    // Return the same reveal-aware status as the read endpoint so the HTTP and
    // browser adapters cannot return divergent shapes for the same contract.
    res.json(await composeSprintRetroStatus(scopeId, sprint, access.userId));
  } catch (error: unknown) {
    console.error('Error saving sprint retro contribution:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to save sprint retro contribution', details: message });
  }
});

app.post('/api/sprint-state/start', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const scopeId = authorizeScopedWrite(
      access,
      'sprints',
      'manage',
      req,
      res,
      'Invalid scope for sprint start',
    );
    if (!scopeId) return;
    await withSprintStateLock(scopeId, async () => {
      const state: SprintStateEntity = (await db.getSprintState(scopeId)) ?? createEmptySprintState(scopeId);
      const { sprintId, taskIds } = req.body as { sprintId?: string; taskIds?: string[] };
      const sprint = state.sprints.find((candidate) => candidate.id === sprintId);
      if (!sprint) {
        res.status(404).json({ error: 'Sprint not found' });
        return;
      }
      if (sprint.status !== 'draft') {
        res.status(409).json({ error: 'Only a draft sprint can be started' });
        return;
      }
      if (state.activeSprintId && state.activeSprintId !== sprint.id) {
        res.status(409).json({ error: 'Another sprint is already active' });
        return;
      }
      // Load only this circle's tasks. Using the whole workspace list here made
      // the sprintTarget reconciliation below clear the flag on tasks that belong
      // to another circle's active sprint, and let request taskIds from other
      // scopes leak into the scope snapshot.
      const entities = (await db.getTasks(undefined, undefined, undefined, undefined, undefined, { scopeIds: [scopeId] })).data;
      const tasks = toSprintTasks(entities);
      const sprintTasksById = new Map(tasks.map((task) => [task.id, task]));
      const candidateIds = (taskIds ?? sprint.scope.map((item) => item.taskId)).filter(
        (taskId) => !isTerminalTask(sprintTasksById.get(taskId)),
      );
      const scope = buildScopeSnapshot(candidateIds, tasks);
      const appSettings = await db.getAppSettings();
      const timeZone = appSettings?.timezone ?? 'Europe/Zurich';
      const started = startSprint(
        sprint,
        scope,
        tasks,
        previousClosedTargetPoints(state, sprint),
        new Date().toISOString(),
        timeZone,
      );
      const next: SprintStateEntity = {
        ...state,
        sprints: state.sprints.map((candidate) => (candidate.id === sprint.id ? started : candidate)),
        activeSprintId: started.id,
        draftSprintId: null,
        updatedAt: new Date().toISOString(),
      };
      const scopeIds = new Set(scope.map((item) => item.taskId));
      const updates = entities
        .filter((entity) => Boolean(entity.sprintTarget) !== scopeIds.has(entity.id))
        .map((entity) => ({ id: entity.id, sprintTarget: scopeIds.has(entity.id) }));
      if (updates.length > 0) {
        await db.bulkUpdateSprintTargets(updates);
        const byId = new Map(entities.map((entity) => [entity.id, entity]));
        for (const update of updates) {
          const entity = byId.get(update.id);
          if (entity) broadcastTaskToYjs({ ...entity, sprintTarget: update.sprintTarget });
        }
      }
      await db.updateSprintState({ ...next, scopeCircleId: scopeId }, scopeId);
      res.json(
        redactDrivingEffectiveness(
          next,
          access.evaluator.can('metrics', 'read', access.rootScopeId),
        ),
      );
    });
  } catch (error: unknown) {
    console.error('Error starting sprint:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to start sprint', details: message });
  }
});

// Circles routes (EasyCIRCLE)
app.get('/api/circles', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    res.json(visibleCircles(access));
  } catch (error: unknown) {
    console.error('Error fetching circles:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch circles', details: message });
  }
});

app.post('/api/circles', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const parentId = typeof req.body?.parentId === 'string' ? req.body.parentId : access.rootScopeId;
    // Mirror the PATCH validation: a role node may be covered by an
    // includeDescendants manage grant on its parent, but it is not a valid
    // structural parent. Creating under it would produce a circle the list
    // routes exclude and that the scope helpers walk past.
    const parent = access.circles.find((circle) => circle.id === parentId);
    if (!parent || parent.nodeType === 'role') {
      return res.status(400).json({ error: 'Invalid destination parent' });
    }
    if (!access.evaluator.can('circles', 'manage', parentId)) {
      return res.status(403).json({ error: 'Forbidden', resource: 'circles', level: 'manage', scopeId: parentId });
    }
    // Persist the scope we authorized against. Passing the raw body through
    // would store `parentId: null` when it was absent, creating a parentless
    // circle (a second workspace root) outside the root's subtree.
    const circle = await db.createCircle({ ...req.body, parentId });
    res.status(201).json(circle);
  } catch (error: unknown) {
    console.error('Error creating circle:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to create circle', details: message });
  }
});

app.get('/api/circles/:id', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const circle = await db.getCircleById(req.params.id);
    const visible = circle ? visibleCircles(access).find((entry) => entry.id === circle.id) : undefined;
    if (!circle || !visible) {
      return res.status(404).json({ error: 'Circle not found' });
    }
    // Return the visibility-filtered view (a stub for an unreadable ancestor) so
    // a direct fetch cannot bypass the list filter and leak its content.
    res.json(visible);
  } catch (error) {
    console.error('Error fetching circle:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch circle', details: message });
  }
});

app.patch('/api/circles/:id', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const existing = await db.getCircleById(req.params.id);
    if (!existing || !access.evaluator.can('circles', 'manage', existing.id)) {
      return res.status(404).json({ error: 'Circle not found' });
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    let hierarchyChanged = false;
    // Reparenting authorizes the source circle above, but the move also writes
    // into a different scope. Require manage on the destination too, reject role
    // nodes as parents and reject cycles before persisting.
    if (Object.prototype.hasOwnProperty.call(body, 'parentId')) {
      const nextParentId = typeof body.parentId === 'string' && body.parentId ? body.parentId : null;
      if (nextParentId !== (existing.parentId ?? null)) {
        hierarchyChanged = true;
        if (nextParentId && nextParentId === existing.id) {
          return res.status(400).json({ error: 'A circle cannot be its own parent' });
        }
        if (nextParentId) {
          const parent = access.circles.find((circle) => circle.id === nextParentId);
          if (!parent || parent.nodeType === 'role') {
            return res.status(400).json({ error: 'Invalid destination parent' });
          }
          if (!access.evaluator.can('circles', 'manage', nextParentId)) {
            return res.status(403).json({ error: 'Forbidden', resource: 'circles', level: 'manage', scopeId: nextParentId });
          }
          const byId = new Map(access.circles.map((circle) => [circle.id, circle]));
          let current: CircleEntity | undefined = parent;
          const seen = new Set<string>();
          while (current && !seen.has(current.id)) {
            if (current.id === existing.id) {
              return res.status(400).json({ error: 'A circle cannot be moved under its own descendant' });
            }
            seen.add(current.id);
            current = current.parentId ? byId.get(current.parentId) : undefined;
          }
        } else if (!access.evaluator.can('circles', 'manage', access.rootScopeId)) {
          return res.status(403).json({ error: 'Forbidden', resource: 'circles', level: 'manage', scopeId: access.rootScopeId });
        }
      }
    }
    // Changing the parent or nodeType can move the workspace root that
    // `resolveRootScopeId` picks. The import route rejects that exact hazard
    // because every root grant and root-scoped row would then point at the old
    // id. This path needs the same guard: a circles:manage holder must not be
    // able to reparent (or retype) the organization root and orphan every
    // grant, locking all accounts out of the access model.
    if (
      Object.prototype.hasOwnProperty.call(body, 'parentId') ||
      typeof body.nodeType === 'string'
    ) {
      const currentCircles = await db.getCircles();
      const prospective = currentCircles.map((circle) =>
        circle.id === existing.id
          ? {
              ...circle,
              ...(Object.prototype.hasOwnProperty.call(body, 'parentId')
                ? { parentId: typeof body.parentId === 'string' && body.parentId ? body.parentId : null }
                : {}),
              ...(typeof body.nodeType === 'string' ? { nodeType: body.nodeType } : {}),
            }
          : circle,
      );
      const { changed, nextRootScopeId: resolvedRootScopeId } = workspaceRootChange(
        currentCircles,
        prospective,
        access.rootScopeId,
      );
      if (changed) {
        return res.status(409).json({
          error: 'Changing the circle hierarchy would change the workspace root and orphan access grants',
          currentRootScopeId: access.rootScopeId,
          nextRootScopeId: resolvedRootScopeId,
        });
      }
    }
    const circle = await db.updateCircle(req.params.id, req.body);
    if (!circle) {
      return res.status(404).json({ error: 'Circle not found' });
    }
    // A reparent moves a whole subtree between scopes, changing which rooms a
    // user's includeDescendants grants cover. Drop the access-state cache and
    // close live WebSockets so an already-open per-scope room is re-authorized.
    if (hierarchyChanged) closeAccessConnections();
    res.json(circle);
  } catch (error: unknown) {
    console.error('Error updating circle:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to update circle', details: message });
  }
});

app.delete('/api/circles/:id', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const existing = await db.getCircleById(req.params.id);
    if (!existing || !access.evaluator.can('circles', 'manage', existing.id)) {
      return res.status(404).json({ error: 'Circle not found' });
    }
    // Deleting the workspace root would cascade the whole hierarchy and leave
    // `resolveRootScopeId`/the startup bootstrap to create a new root, orphaning
    // every root-scoped grant — the same lockout the PATCH and import guards
    // prevent. Require an explicit root transfer first.
    if (existing.id === access.rootScopeId) {
      return res.status(409).json({
        error: 'Cannot delete the workspace root circle; transfer the root first',
      });
    }
    await db.deleteCircle(req.params.id);
    // Removing a circle drops a subtree from every includeDescendants grant.
    // Invalidate cached access and close live rooms so subscribers of the
    // deleted scope stop receiving its data.
    closeAccessConnections();
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error deleting circle:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to delete circle', details: message });
  }
});

app.get('/api/structure', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    // The circle hierarchy is only as visible as the circles it describes.
    // Returning the raw scopeParents leaked every scope id and parent link to
    // any authenticated user, bypassing the per-circle read filter that
    // /api/access/me applies.
    const { circles, scopeParents } = visibleStructure(access);
    res.json({
      rootScopeId: access.rootScopeId,
      scopeParents,
      circles,
    });
  } catch (error) {
    console.error('Error fetching structure:', error);
    res.status(500).json({ error: 'Failed to fetch structure' });
  }
});

app.post('/api/circles/clear', async (req: Request, res: Response) => {
  try {
    const access = await requireAccess(req, res, 'data.clear', 'manage');
    if (!access) return;
    await db.clearAllCircles();
    // Wiping the hierarchy removes the root every grant targets, so rebuild the
    // root and keep the operator as Owner instead of stranding ownership on a
    // scope id that no longer exists.
    await reseedWorkspaceOwnerAfterReset(access.userId);
    // Wiping the hierarchy removes every scope from every includeDescendants
    // grant; close live rooms so nobody keeps receiving a deleted scope's data.
    closeAccessConnections();
    res.json({ success: true });
  } catch (error: unknown) {
    console.error('Error clearing circles:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to clear circles', details: message });
  }
});

app.post('/api/circles/import', express.json({ limit: '10mb' }), async (req: Request, res: Response) => {
  try {
    const access = await requireAccess(req, res, 'data.import', 'manage');
    if (!access) return;
    const circles = req.body as CircleEntity[];
    if (!Array.isArray(circles)) {
      return res.status(400).json({ error: 'Expected an array of circles' });
    }
    // Import upserts circles, so a foreign backup/sample that introduces a
    // smaller organization root would move `resolveRootScopeId` off the current
    // root. Every root grant and root-scoped row would then point at the old id
    // and the workspace would be locked out of its own access model. Reject the
    // import rather than silently changing the root; the operator must reconcile
    // the hierarchy deliberately.
    const currentCircles = await db.getCircles();
    const prospective = new Map(currentCircles.map((circle) => [circle.id, circle]));
    for (const circle of circles) {
      if (circle && typeof circle.id === 'string') prospective.set(circle.id, circle);
    }
    const { changed, nextRootScopeId } = workspaceRootChange(
      currentCircles,
      [...prospective.values()],
      access.rootScopeId,
    );
    let adoptRoot = false;
    if (changed) {
      // A fresh workspace is allowed to adopt the backup's own root; that is
      // what makes a restore authoritative instead of leaving a bootstrap root
      // and the imported root side by side. An established workspace must keep
      // its root, because changing it would orphan grants and scoped rows.
      const incomingOrganizationRoot = pickOrganizationRootId([...prospective.values()]);
      const freshRoot = canAdoptImportedRoot(currentCircles, access.rootScopeId);
      if (
        !freshRoot ||
        incomingOrganizationRoot !== nextRootScopeId ||
        (await db.hasWorkspaceContent())
      ) {
        return res.status(409).json({
          error: 'Import would change the workspace root and orphan access grants',
          currentRootScopeId: access.rootScopeId,
          nextRootScopeId,
        });
      }
      adoptRoot = true;
    }
    // Import the circles first: on a fresh workspace this creates the incoming
    // root before grants and scoped data are written against it.
    await db.importCircles(circles);
    if (adoptRoot) {
      await adoptImportedRoot(access.rootScopeId, currentCircles, nextRootScopeId);
    }
    // Import can replace the whole hierarchy, so cached access and any open
    // per-scope rooms may now cover scopes the user can no longer read.
    closeAccessConnections();
    res.json({ ok: true });
  } catch (error: unknown) {
    console.error('Failed to import circles:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to import circles', details: message });
  }
});

// Frameworks routes
app.get('/api/frameworks', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const frameworkType = req.query.frameworkType as string | undefined;
    const scopeIds = allowedScopeIds(access, 'frameworks', 'read', requestedScope(req));
    if (!scopeIds) return res.status(403).json({ error: 'Forbidden', resource: 'frameworks', level: 'read' });
    if (scopeIds.length === 0) return res.json([]);
    const frameworks = await db.getFrameworks(frameworkType, scopeIds);
    res.json(frameworks);
  } catch (error: unknown) {
    console.error('Error fetching frameworks:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch frameworks', details: message });
  }
});

app.post('/api/frameworks', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const scopeId = authorizeScopedWrite(
      access,
      'frameworks',
      'write',
      req,
      res,
      'Invalid scope: a role node cannot own a framework',
    );
    if (!scopeId) return;
    const framework = await db.createFramework({ ...req.body, scopeCircleId: scopeId });
    res.status(201).json(framework);
  } catch (error: unknown) {
    console.error('Error creating framework:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to create framework', details: message });
  }
});

app.get('/api/frameworks/:id', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const framework = await db.getFrameworkById(req.params.id);
    if (!framework || !access.evaluator.can('frameworks', 'read', framework.scopeCircleId ?? access.rootScopeId)) {
      return res.status(404).json({ error: 'Framework not found' });
    }
    res.json(framework);
  } catch (error: unknown) {
    console.error('Error fetching framework:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch framework', details: message });
  }
});

app.patch('/api/frameworks/:id', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const existing = await db.getFrameworkById(req.params.id);
    if (!existing || !access.evaluator.can('frameworks', 'write', existing.scopeCircleId ?? access.rootScopeId)) {
      return res.status(404).json({ error: 'Framework not found' });
    }
    const framework = await db.updateFramework(req.params.id, {
      ...req.body,
      // The scope is part of the authorization boundary, not a free field. Pin
      // it to the existing scope that was just authorized so a caller cannot
      // move the framework into a circle they do not control.
      scopeCircleId: existing.scopeCircleId ?? access.rootScopeId,
    });
    if (!framework) {
      return res.status(404).json({ error: 'Framework not found' });
    }
    res.json(framework);
  } catch (error: unknown) {
    console.error('Error updating framework:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to update framework', details: message });
  }
});

app.delete('/api/frameworks/:id', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const existing = await db.getFrameworkById(req.params.id);
    if (!existing || !access.evaluator.can('frameworks', 'manage', existing.scopeCircleId ?? access.rootScopeId)) {
      return res.status(404).json({ error: 'Framework not found' });
    }
    await db.deleteFramework(req.params.id);
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error deleting framework:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to delete framework', details: message });
  }
});

app.post('/api/frameworks/import', express.json({ limit: '10mb' }), async (req: Request, res: Response) => {
  try {
    const access = await requireAccess(req, res, 'data.import', 'manage');
    if (!access) return;
    const frameworks = req.body;
    if (!Array.isArray(frameworks)) {
      return res.status(400).json({ error: 'Expected an array of frameworks' });
    }
    await db.importFrameworks(frameworks.map((framework) => ({ ...framework, scopeCircleId: framework.scopeCircleId ?? access.rootScopeId })));
    res.json({ ok: true });
  } catch (error: unknown) {
    console.error('Failed to import frameworks:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to import frameworks', details: message });
  }
});

// Votes routes
app.get('/api/votes', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const scopeIds = allowedScopeIds(access, 'votes', 'read', requestedScope(req));
    if (!scopeIds) return res.status(403).json({ error: 'Forbidden', resource: 'votes', level: 'read' });
    const opts: { linkedTaskId?: string; ownerId?: string; kind?: VoteKind } = {};
    if (req.query.linkedTaskId) opts.linkedTaskId = req.query.linkedTaskId as string;
    if (req.query.ownerId) opts.ownerId = req.query.ownerId as string;
    if (req.query.kind) opts.kind = req.query.kind as VoteKind;
    const votes = scopeIds.length === 0
      ? []
      : await db.getVotes({ ...opts, scopeCircleIds: scopeIds });
    res.json(votes);
  } catch (error: unknown) {
    console.error('Error fetching votes:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch votes', details: message });
  }
});

app.post('/api/votes', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const scopeId = authorizeScopedWrite(
      access,
      'votes',
      'write',
      req,
      res,
      'Invalid scope: a role node cannot own a vote',
    );
    if (!scopeId) return;
    req.body.scopeCircleId = scopeId;
    const createConfig: Record<string, unknown> | null =
      req.body?.config && typeof req.body.config === 'object'
        ? (req.body.config as Record<string, unknown>)
        : null;
    if (createConfig && 'mode' in createConfig && !isVoteMode(createConfig.mode)) {
      return res.status(400).json({ error: 'Invalid vote mode' });
    }
    if (createConfig?.mode === 'POKER_PLANNING') {
      // Creation starts an unarmed, unrevealed round: the reveal is server-owned
      // and a caller must not be able to seed a round that is already visible (or
      // permanently closed to new estimates).
      createConfig.showResultsBeforeClose = false;
      createConfig.poker = clearedPokerRound(
        createConfig.poker as Partial<PokerConfig> | null,
        0,
      );
    } else if (createConfig) {
      createConfig.poker = undefined;
    }
    if (createConfig?.mode === 'POINTS') {
      // A POINTS vote's spending variation is server-normalised: built-in
      // presets are canonical, custom notes are sanitized, and the effective
      // total is pinned on `maxPointsPerUser` so every reader sees the same
      // budget. Reject a malformed block instead of silently falling back.
      const resolved = resolveBudgetConfig({
        requestedBudget: createConfig.budget,
        budgetProvided: 'budget' in createConfig,
        requestedMaxPointsPerUser: createConfig.maxPointsPerUser,
        maxProvided: 'maxPointsPerUser' in createConfig,
      });
      if (resolved.error) {
        return res.status(400).json({ error: resolved.error });
      }
      applyResolvedBudgetConfig(createConfig, resolved);
    } else if (createConfig) {
      clearBudgetConfig(createConfig);
    }
    if (req.body?.config?.mode === 'SCHEDULING') {
      const schedulingError = validateSchedulingConfig(
        req.body.config.scheduling,
        req.body.proposals,
      );
      if (schedulingError) {
        return res.status(400).json({ error: schedulingError });
      }
      // A create request has no separate open transition to validate the frozen
      // slot set (the PUT route checks the effective slots when a stored vote
      // leaves IDLE). If a caller creates the vote already out of draft without
      // proposals, `validateSchedulingConfig` above skips the per-slot checks and
      // the poll is stored open with no answerable time: the open freeze then
      // rejects every later attempt to add slots and finalize can never find a
      // run. Require the slots up front in that case.
      const requestedPhase = req.body.config.phase;
      if (
        requestedPhase !== undefined &&
        requestedPhase !== 'IDLE' &&
        req.body.proposals === undefined
      ) {
        return res.status(400).json({
          error: 'A scheduling vote created outside the draft phase requires its time slots',
        });
      }
    }
    const vote = await db.createVote(req.body);
    trackPokerValueVisibility(vote);
    res.status(201).json(vote);
  } catch (error: unknown) {
    console.error('Error creating vote:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to create vote', details: message });
  }
});

app.get('/api/votes/:idOrSlug', async (req: Request, res: Response) => {
  try {
    const { idOrSlug } = req.params;
    let vote = await db.getVoteById(idOrSlug);
    if (!vote) {
      vote = await db.getVoteBySlug(idOrSlug);
    }
    if (!vote) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    res.json(vote);
  } catch (error: unknown) {
    console.error('Error fetching vote:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch vote', details: message });
  }
});

app.put('/api/votes/:id', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const existing = await db.getVoteById(req.params.id);
    const voteScope = existing?.scopeCircleId ?? access.rootScopeId;
    if (!existing || !access.evaluator.can('votes', 'write', voteScope)) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    // `updateVote` shallow-merges `config`, so a partial update inherits the
    // stored scheduling block and proposal list. Resolve them once: the
    // "mode is SCHEDULING" check and the "open transition" check below must
    // validate the exact same effective values, or a change applied to one
    // leaves the other accepting a slot set the first rejects. An explicit
    // `scheduling: null` is still honoured as a drop.
    const requestedConfig: Record<string, unknown> =
      req.body?.config && typeof req.body.config === 'object'
        ? (req.body.config as Record<string, unknown>)
        : {};
    // `config` is shallow-merged and persisted as sent. Reject a present but
    // unknown mode (notably `null`): `??` below would keep the stored mode for
    // the guard checks while `null` is written to the row, silently disabling
    // every mode-keyed rule including the poker blind reveal.
    if ('mode' in requestedConfig && !isVoteMode(requestedConfig.mode)) {
      return res.status(400).json({ error: 'Invalid vote mode' });
    }
    const effectiveScheduling = (
      'scheduling' in requestedConfig
        ? requestedConfig.scheduling
        : existing?.config.scheduling
    ) as Parameters<typeof validateSchedulingConfig>[0];
    const effectiveProposals = req.body?.proposals ?? existing?.proposals;
    if (req.body?.config?.mode === 'SCHEDULING') {
      const schedulingError = validateSchedulingConfig(
        effectiveScheduling,
        effectiveProposals,
      );
      if (schedulingError) {
        return res.status(400).json({ error: schedulingError });
      }
    }
    if (existing) {
      // `updateVote` shallow-merges `config`, so the effective values are the
      // requested ones when present and the stored ones otherwise.
      const effectiveMode = requestedConfig.mode ?? existing.config.mode;
      const effectivePhase = requestedConfig.phase ?? existing.config.phase;
      // A mode switch while the vote is out of draft reinterprets every stored
      // response under the new mode's semantics: a thumbs-up/down value becomes
      // schedule availability, or availability rows become ordinary votes. The
      // editor already disables the mode picker once a vote has started; enforce
      // the same rule server-side so the API cannot leave the vote uneditable.
      if (
        effectiveMode !== existing.config.mode &&
        existing.config.phase !== 'IDLE'
      ) {
        return res.status(400).json({
          error: 'Vote mode is locked once the vote is open',
        });
      }
      // A live poker round's phase and mode are server-owned. The mode lock
      // above only applies while the vote is not a draft, so rewinding the
      // phase to IDLE would re-enable the switch — and a mode change stops
      // `pokerValuesAreHidden` recognising the round, exposing every unrevealed
      // estimate. The dedicated reset route is the only way to reopen a round.
      if (
        existing.config.mode === 'POKER_PLANNING' &&
        existing.config.phase !== 'IDLE' &&
        effectivePhase === 'IDLE'
      ) {
        return res.status(400).json({
          error: 'A poker round cannot be rewound to the draft phase',
        });
      }
      // A POINTS vote's spending variation changes what every stored value
      // means. Rewinding to IDLE would re-enable a budget change on a vote that
      // already has responses, so use the dedicated reset route (which clears
      // them) instead of a two-step phase rewind.
      if (
        existing.config.mode === 'POINTS' &&
        existing.config.phase !== 'IDLE' &&
        effectivePhase === 'IDLE'
      ) {
        return res.status(400).json({
          error: 'A points vote cannot be rewound to the draft phase',
        });
      }
      // A round whose state predates the guard above (or was restored from a
      // backup) must still not be reinterpreted as another mode. Round markers
      // are server-owned; persisted estimates prove the round collected votes
      // even when it was already rewound to IDLE without a marker.
      if (
        existing.config.mode === 'POKER_PLANNING' &&
        effectiveMode !== 'POKER_PLANNING' &&
        existing.config.phase === 'IDLE'
      ) {
        const storedPoker = normalizePokerConfig(existing.config.poker);
        const hasRoundState = Boolean(
          storedPoker.round > 0 ||
            storedPoker.armedAt ||
            storedPoker.revealAt ||
            storedPoker.revealedAt,
        );
        const hasEstimates =
          !hasRoundState && (await db.getVoteResponses(existing.id)).length > 0;
        if (hasRoundState || hasEstimates) {
          return res.status(400).json({
            error: 'Vote mode is locked once a poker round has started',
          });
        }
      }
      if (effectiveMode === 'POKER_PLANNING') {
        // A poker round is blind until the server-owned reveal. The editor hides
        // this toggle for the mode, and the projection ignores the flag anyway,
        // but never persist it: a later mode-independent read should not inherit
        // a setting that means "publish every unrevealed estimate".
        requestedConfig.showResultsBeforeClose = false;
        if (existing.config.mode !== 'POKER_PLANNING') {
          // Switching into the mode (or saving a draft that was never poker)
          // starts a fresh round. Only the deck choice is caller-owned: seeding
          // `revealedAt`/`revealAt`/`armedAt`/`round` here would create an
          // already-revealed round that hides nothing and rejects every estimate.
          const requestedScale = normalizePokerConfig(
            'poker' in requestedConfig
              ? (requestedConfig.poker as Partial<PokerConfig> | null)
              : existing.config.poker,
          ).scale;
          requestedConfig.poker = clearedPokerRound({ scale: requestedScale }, 0);
        } else if ('poker' in requestedConfig) {
          const requestedPoker = requestedConfig.poker;
          const requestedScale = normalizePokerConfig(
            requestedPoker as Partial<PokerConfig> | null,
          ).scale;
          const existingScale = normalizePokerConfig(existing.config.poker).scale;
          if (
            requestedPoker == null ||
            typeof requestedPoker !== 'object' ||
            (existing.config.phase !== 'IDLE' && requestedScale !== existingScale)
          ) {
            return res.status(400).json({
              error: 'Poker deck is locked once the vote is open',
            });
          }
          // The round/reveal state is always server-owned. A draft save may pick
          // the deck, but no caller of this unauthenticated route may set
          // `revealedAt`, `revealAt`, `armedAt` or rewind `round` — either
          // directly or by first rewinding the phase to IDLE, which would let any
          // holder of the public link unblind a live round.
          requestedConfig.poker = {
            ...existing.config.poker,
            ...(existing.config.phase === 'IDLE' ? { scale: requestedScale } : {}),
          };
        }
      } else {
        // A non-poker vote has no round state. Clearing the block on every save
        // (not only when the caller sent one) removes a deck left behind by a
        // mode switch, so `pokerValuesAreHidden` can treat any persisted deck as
        // a real round without mistaking a former poker draft for a blind vote.
        requestedConfig.poker = undefined;
      }
      if (effectiveMode === 'POINTS') {
        const requestedBudgetProvided = 'budget' in requestedConfig;
        const requestedMaxProvided = 'maxPointsPerUser' in requestedConfig;
        const resolved = resolveBudgetConfig({
          requestedBudget: requestedConfig.budget,
          budgetProvided: requestedBudgetProvided,
          requestedMaxPointsPerUser: requestedConfig.maxPointsPerUser,
          maxProvided: requestedMaxProvided,
          fallbackBudget: existing.config.budget,
          fallbackMaxPointsPerUser: existing.config.maxPointsPerUser,
        });
        if (resolved.error) {
          return res.status(400).json({ error: resolved.error });
        }
        const effectiveBudget = resolved.budget;
        const effectiveMax = resolved.maxPointsPerUser;
        // The spending variation changes what a stored value means, so freeze
        // it once the vote leaves draft just like the scheduling slot set and
        // the poker deck.
        if (existing.config.phase !== 'IDLE') {
          const budgetChanged =
            requestedBudgetProvided &&
            JSON.stringify(effectiveBudget) !==
              JSON.stringify(normalizeBudgetConfig(existing.config.budget));
          const maxChanged =
            requestedMaxProvided &&
            effectiveMax !== budgetTotal(existing.config);
          const allowMultipleChanged =
            'allowMultiple' in requestedConfig &&
            // Absent and explicit `false` are the same behaviour: older votes
            // (and linked-vote creation) may not store the key at all, so a raw
            // comparison would lock every save of an already-started vote.
            (requestedConfig.allowMultiple ?? false) !==
              (existing.config.allowMultiple ?? false);
          if (budgetChanged || maxChanged || allowMultipleChanged) {
            return res.status(400).json({
              error: 'Budget settings are locked once the vote is open',
            });
          }
        }
        applyResolvedBudgetConfig(requestedConfig, resolved);
      } else {
        // Leaving POINTS (or saving another mode over a former draft) must not
        // leave a budget block behind that a later mode-independent read would
        // mistake for a real points vote.
        clearBudgetConfig(requestedConfig);
      }
      // Opening a scheduling poll freezes its slot set, so validate the set that
      // will actually be stored: a pruned grid (or a dropped config) can never
      // produce a candidate time once the poll can no longer be edited. Also
      // covers switching a draft into SCHEDULING and opening it in one request,
      // which would otherwise store an open poll whose slots were never checked.
      if (
        effectiveMode === 'SCHEDULING' &&
        effectivePhase !== 'IDLE' &&
        (existing.config.mode !== 'SCHEDULING' ||
          existing.config.phase === 'IDLE')
      ) {
        const openError = validateSchedulingConfig(
          effectiveScheduling,
          effectiveProposals,
        );
        if (openError) {
          return res.status(400).json({ error: openError });
        }
      }
    }
    if (existing?.config.mode === 'SCHEDULING' && existing.config.phase !== 'IDLE') {
      // Availability is only comparable while every voter sees the same slots.
      // Freeze the slot set and its config as soon as the poll leaves draft.
      const normalizeSlots = (proposals: VoteEntity['proposals'] | undefined) =>
        activeSchedulingSlots(proposals ?? [])
          .map((proposal) => ({
            id: proposal.id,
            startAt: proposal.timeSlot?.startAt ?? '',
            endAt: proposal.timeSlot?.endAt ?? '',
          }))
          .sort(
            (a, b) =>
              a.startAt.localeCompare(b.startAt) || a.id.localeCompare(b.id),
          );
      const proposalsChanged =
        req.body?.proposals !== undefined &&
        JSON.stringify(normalizeSlots(req.body.proposals)) !==
          JSON.stringify(normalizeSlots(existing.proposals));
      const schedulingChanged =
        req.body?.config?.scheduling !== undefined &&
        JSON.stringify(
          normalizeSchedulingConfig(req.body.config.scheduling),
        ) !== JSON.stringify(normalizeSchedulingConfig(existing.config.scheduling));
      // Shallow-merge means `config.scheduling: null` would erase the stored
      // slots while the mode stays SCHEDULING; normalize(null) equals the
      // defaults, so the value comparison above can miss it. Reject explicitly.
      // (A mode change is already rejected above for every open vote.)
      const schedulingDropped =
        typeof req.body?.config === 'object' &&
        req.body.config !== null &&
        'scheduling' in req.body.config &&
        req.body.config.scheduling === null;
      if (proposalsChanged || schedulingChanged || schedulingDropped) {
        return res.status(400).json({
          error: 'Scheduling slots and mode are locked once the vote is open',
        });
      }
    }
    let vote = await db.updateVote(req.params.id, {
      ...req.body,
      // Only the existing scope was authorized; never persist a caller-supplied
      // scopeCircleId that could move the vote into another circle.
      scopeCircleId: voteScope,
    });
    if (!vote) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    // Closing the vote during the arming window must tear the reveal down, not
    // leave a persisted deadline the reveal timer can never honour.
    vote = await settlePokerRevealForPhase(vote);
    // A save can clear the poker deck (mode switch) or start a new round; the
    // shared-document blind-reveal rule must follow the persisted state.
    trackPokerValueVisibility(vote);
    // Turning anonymity on must also scrub identities captured while the vote
    // was non-anonymous. The decision is state-based, not transition-based, and
    // runs only after the anonymity change is persisted, so a failed update can
    // never irreversibly destroy identities while the vote stays non-anonymous.
    // Deriving it from the stored state means a failed scrub (or a crash between
    // the two statements) is repaired by the next save instead of never running
    // again, and the existence check keeps the table-wide scrub off the
    // per-keystroke save path because it is false once identities are gone.
    if (
      isVoteAnonymous(vote.config) &&
      (await db.hasVoteRankingSubmissionIdentities(vote.id))
    ) {
      try {
        await db.scrubVoteRankingSubmissionIdentities(vote.id);
      } catch (error: unknown) {
        console.error('Error scrubbing vote ranking identities:', error);
        const message = error instanceof Error ? error.message : String(error);
        return res.status(500).json({
          error: 'Vote was updated but ballot identities could not be scrubbed',
          details: message,
        });
      }
    }
    res.json(vote);
  } catch (error: unknown) {
    console.error('Error updating vote:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to update vote', details: message });
  }
});

app.post('/api/votes/:id/finalize', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const vote = await db.getVoteById(req.params.id);
    if (!vote || !access.evaluator.can('votes', 'manage', vote.scopeCircleId ?? access.rootScopeId)) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    if (vote.config.kind !== 'decision') {
      return res.status(400).json({ error: 'Only decision votes can be finalized' });
    }

    let outcome = req.body;
    if (vote.config.mode === 'COMPARATIVE_PRIORITIZATION') {
      // Finalizing requires naming the ranking's winner, but a hidden vote's
      // results are not readable yet, so the moderator could not know it. The
      // only way out of that dead end is to close the vote (results become
      // visible) or to have opted into showing results before close.
      if (!areRankingResultsVisible(vote)) {
        return res.status(400).json({
          error: 'Close the vote before finalizing so the ranking winner is available',
        });
      }
      const submissions = await db.getVoteRankingSubmittedBallots(vote.id);
      const ranking = getVoteRankingResult(vote, submissions);
      if (!ranking || ranking.groups.length === 0) {
        return res.status(400).json({ error: 'No submitted ballots to finalize' });
      }
      const topGroup = ranking.groups[0].proposalIds;
      const allowTies = voteAllowsTies(vote.config);
      const requestedWinner = typeof req.body?.winningProposalId === 'string'
        ? req.body.winningProposalId
        : null;

      const resolution = resolveFinalizedWinner(topGroup, allowTies, requestedWinner);
      if (resolution.error) {
        return res.status(400).json({
          error: resolution.error === 'tied-requires-tie'
            ? 'Top group is tied; finalize as a tie or disable allowTies'
            : 'Top group is tied; select one proposal from the top group',
        });
      }
      // The client writes `summary` from its own selection, so persisting a
      // server-derived winner that differs from that selection would store an
      // outcome whose text contradicts `winningProposalId`. Require the
      // moderator to confirm the ranking's winner instead of silently
      // overriding the request (the dialog defaults to "tie").
      if (resolution.winningProposalId !== requestedWinner) {
        return res.status(400).json({
          error: requestedWinner === null
            ? 'The ranking has a winner; select it in the finalize dialog'
            : 'The selected proposal is not the ranking winner',
        });
      }
      const winningProposalId = resolution.winningProposalId;

      outcome = {
        ...req.body,
        winningProposalId,
        ranking,
        finalizedAt: req.body?.finalizedAt || new Date().toISOString(),
        finalizedByUserId: req.body?.finalizedByUserId || vote.ownerId,
      };
    }

    if (vote.config.mode === 'SCHEDULING') {
      const requestedWinner = typeof req.body?.winningProposalId === 'string'
        ? req.body.winningProposalId
        : null;
      const activeSlotIds = new Set(
        activeSchedulingSlots(vote.proposals).map((proposal) => proposal.id),
      );
      // A scheduling decision with no availability is not a decision. The
      // dialog's best-run default would otherwise record the earliest slot even
      // though nobody answered, so reject it server-side too instead of
      // trusting the client's guard.
      const responses = await db.getVoteResponses(vote.id);
      const hasBallot = responses.some(
        (response) =>
          response.proposalId !== null && activeSlotIds.has(response.proposalId),
      );
      if (!hasBallot) {
        return res.status(400).json({ error: 'No submitted availability to finalize' });
      }
      if (!requestedWinner || !activeSlotIds.has(requestedWinner)) {
        return res.status(400).json({
          error: "Select one of the scheduling vote's active time slots to finalize",
        });
      }
      // Every participant answering "unavailable" still leaves runs in the
      // tally, but none of them is a time anyone can attend. The results view
      // reports "no common time" for that data, so the stored outcome must not
      // announce one. A run is finalizable only with an available or
      // "if needed" answer, matching the dialog's candidate list.
      const tally = tallyScheduling(
        responses,
        vote.proposals,
        normalizeSchedulingConfig(vote.config.scheduling),
      );
      // Pick the run the moderator actually chose. The dialog names the run's
      // first slot, so an exact start match must win: several runs overlap, and
      // a ranking-order `includes` lookup can resolve that start to an earlier
      // window, storing a winner that contradicts the confirmed summary. Fall
      // back to `includes` only for a client that names a middle slot.
      const chosenRun =
        tally.runs.find((run) => run.slotIds[0] === requestedWinner) ??
        tally.runs.find((run) => run.slotIds.includes(requestedWinner));
      if (!chosenRun || !schedulingRunHasAvailability(chosenRun)) {
        return res.status(400).json({
          error: 'The selected time has no availability; there is no common time to finalize',
        });
      }
      // Canonicalize to the run's first slot so a client that names a middle
      // slot still stores the start of the chosen window.
      outcome = { ...req.body, winningProposalId: chosenRun.slotIds[0] };
    }

    let finalized = await db.finalizeVote(req.params.id, outcome);
    // Finalizing directly from OPEN (a decision vote may) can land inside the
    // arming window; the same teardown applies so the round is not left armed.
    if (finalized) {
      finalized = await settlePokerRevealForPhase(finalized);
    }
    res.json(finalized);
  } catch (error: unknown) {
    console.error('Error finalizing vote:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to finalize vote', details: message });
  }
});

app.delete('/api/votes/:id', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const vote = await db.getVoteById(req.params.id);
    if (!vote || !access.evaluator.can('votes', 'manage', vote.scopeCircleId ?? access.rootScopeId)) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    await db.deleteVote(req.params.id);
    teardownVoteLiveState(vote);
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error deleting vote:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to delete vote', details: message });
  }
});

app.post('/api/votes/:id/reset', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const existing = await db.getVoteById(req.params.id);
    if (!existing || !access.evaluator.can('votes', 'manage', existing.scopeCircleId ?? access.rootScopeId)) {
      res.status(404).json({ error: 'Vote not found' });
      return;
    }
    // A poker reset must clear the persisted reveal state with the responses it
    // described, in the same transaction: otherwise reopening the vote keeps
    // `revealedAt`, rejects every new estimate, and has no responses left to
    // form a next round from.
    const reset =
      existing.config.mode === 'POKER_PLANNING'
        ? await db.resetVoteWithConfig(existing.id, {
            phase: 'IDLE',
            poker: clearedPokerRound(existing.config.poker, 0),
          })
        : await db.resetVote(existing.id);
    if (!reset) {
      res.status(404).json({ error: 'Vote not found' });
      return;
    }
    teardownVoteLiveState(reset);
    if (reset.config.mode === 'POKER_PLANNING') {
      broadcastVoteToYjs(reset);
    }
    if (reset.config.mode === 'COMPARATIVE_PRIORITIZATION') {
      scheduleRankingLiveBroadcast(reset, { resultsChanged: true });
    }
    res.json(reset);
  } catch (error: unknown) {
    console.error('Error resetting vote:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to reset vote', details: message });
  }
});

async function findVoteByIdOrSlug(idOrSlug: string) {
  return (await db.getVoteById(idOrSlug)) || (await db.getVoteBySlug(idOrSlug));
}

function requestToken(req: Request, header: string): string | undefined {
  // Bearer credentials travel only in a custom header: a query string is
  // recorded by proxies, access logs and browser history, so it is never
  // accepted as a credential source.
  return req.get(header) || undefined;
}

/**
 * A `moderatorToken` is the only real secret in this codebase. `ownerId` is
 * returned by the public vote endpoint and is not authentication, so live
 * participation data (draft progress, last-seen, editing state) must require a
 * moderator session. `ownerId` is therefore never honoured here: a public
 * caller (the backup read included) only receives submitted ballots, and only
 * once results are visible. Submitted-ballot backups must still be possible for
 * votes that have no moderator yet, which is why the visibility rule rather
 * than a credential unlocks the public read for locked votes.
 */
async function canModerateVote(req: Request, vote: { id: string }): Promise<boolean> {
  const moderatorToken = requestToken(req, 'x-moderator-token');
  if (!moderatorToken) return false;
  // Verify without stamping `lastSeenAt`: this capability check runs for every
  // live results/participation poll, including the in-app owner view that
  // reuses the vote's active moderator link. Only opening the moderation page
  // itself should count as the link being "used".
  const resolved = await db.verifyVoteModeratorToken(moderatorToken);
  return Boolean(resolved && resolved.vote.id === vote.id);
}

const POKER_REVEAL_DELAY_MS = 5000;
const pokerRevealTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pokerRevealInFlight = new Set<string>();

function broadcastVoteToYjs(vote: VoteEntity): void {
  // Keep the persisted blind-reveal state in step with the projection before any
  // client can react to it. The scrub uses this, not the client-visible vote.
  trackPokerValueVisibility(vote);
  try {
    for (const room of voteRooms(vote)) {
      const doc = getYDoc(room) as Y.Doc;
      doc.getMap('voteProposals').set(vote.id, vote);
    }
  } catch {
    // Yjs doc may not exist yet — safe to skip
  }
}

function clearPokerRevealTimer(voteId: string): void {
  const timer = pokerRevealTimers.get(voteId);
  if (timer) clearTimeout(timer);
  pokerRevealTimers.delete(voteId);
}

/**
 * Arm (or re-arm) the single reveal timer for a vote. The callback must never
 * surface an unhandled rejection: one transient DB error during a reveal would
 * otherwise terminate the process and drop every active vote room. The reveal is
 * idempotent, so the next poll or timer re-attempts it. Both the ready gate and
 * the startup recovery schedule through here so their error handling cannot
 * drift.
 */
function schedulePokerRevealTimer(
  voteId: string,
  delayMs: number,
  logLabel: string,
): void {
  clearPokerRevealTimer(voteId);
  pokerRevealTimers.set(
    voteId,
    setTimeout(() => {
      pokerRevealTimers.delete(voteId);
      void revealPokerIfDue(voteId).catch((error: unknown) => {
        console.error(`${logLabel} failed:`, error);
      });
    }, delayMs),
  );
}

/**
 * The reset literal shared by the moderator reset and the poker next-round
 * paths. They differ only in the new round number; every other reveal field
 * must be cleared or a reopened/advanced round inherits stale reveal state.
 */
function clearedPokerRound(
  poker: Partial<PokerConfig> | null | undefined,
  round: number,
): PokerConfig {
  return {
    ...normalizePokerConfig(poker),
    round,
    armedAt: null,
    revealAt: null,
    revealedAt: null,
    revealedProposalIds: [],
  };
}

/**
 * Clear every ephemeral, vote-scoped store a vote owns. Delete, moderator reset
 * and poker next-round all tear the same live state down; keeping the list in
 * one place stops a store added later from surviving one of those paths.
 */
function teardownVoteLiveState(vote: VoteLiveTarget): void {
  const voteId = vote.id;
  pokerHiddenConfigByVote.delete(voteId);
  clearVoteFromYjs(vote);
  clearVoteDrafts(voteId);
  clearVotePresence(voteId);
  clearPokerReady(voteId);
  clearPokerRevealTimer(voteId);
  invalidatePokerParticipantCache(voteId);
}

/**
 * The participant set is a DISTINCT projection of the vote's responses, and the
 * 2-second poker poll asks for it on every tick from every participant. Cache it
 * for a short window so a burst of polls costs one row scan instead of one per
 * viewer. The window is longer than the poll interval so one viewer's
 * consecutive ticks hit it; submissions and withdrawals invalidate explicitly,
 * so readiness is never decided from a set that predates them, and the TTL only
 * bounds the cost of an invalidation the server did not observe (e.g. a direct
 * DB edit).
 */
const POKER_PARTICIPANT_CACHE_TTL_MS = 3000;
const pokerParticipantCache = new Map<
  string,
  { keys: Set<string>; expiresAt: number }
>();

function invalidatePokerParticipantCache(voteId: string): void {
  pokerParticipantCache.delete(voteId);
}

/**
 * Drop cache entries whose TTL has elapsed. The TTL is already honoured on
 * read, so this only bounds memory: without it every poker vote ever polled
 * would keep its participant set until the process restarts.
 */
function sweepPokerParticipantCache(now = Date.now()): void {
  for (const [voteId, entry] of pokerParticipantCache) {
    if (entry.expiresAt <= now) pokerParticipantCache.delete(voteId);
  }
}

/**
 * The voters who have submitted a complete ballot: an estimate for every active
 * proposal. Readiness is gated on that same coverage rule, so only these voters
 * can ever satisfy the all-ready gate. Counting a voter who has filled in part
 * of a deck would put them in the readiness denominator with no way to become
 * ready, so `allReady` could never turn true and the round could only escape by
 * a destructive reset.
 */
function completePokerKeysFromCoverage(
  vote: VoteEntity,
  rows: Array<{ voterToken: string; proposalId: string | null }>,
): Set<string> {
  const activeIds = activeProposalIds(vote);
  const coveredByVoter = new Map<string, Set<string>>();
  for (const row of rows) {
    if (!row.proposalId) continue;
    const key = voteParticipantKey(vote.id, row.voterToken);
    const covered = coveredByVoter.get(key);
    if (covered) {
      covered.add(row.proposalId);
    } else {
      coveredByVoter.set(key, new Set([row.proposalId]));
    }
  }
  const keys = new Set<string>();
  for (const [key, covered] of coveredByVoter) {
    if (pokerBallotCoversEveryProposal(activeIds, (id) => covered.has(id))) {
      keys.add(key);
    }
  }
  return keys;
}

function pokerCompleteParticipantKeys(
  vote: VoteEntity,
  responses: VoteResponseEntity[],
): Set<string> {
  return completePokerKeysFromCoverage(
    vote,
    responses.map((response) => ({
      voterToken: response.voterToken,
      proposalId: response.proposalId,
    })),
  );
}

async function pokerCachedCompleteParticipantKeys(
  vote: VoteEntity,
): Promise<Set<string>> {
  const cached = pokerParticipantCache.get(vote.id);
  if (cached && cached.expiresAt > Date.now()) return cached.keys;
  // Read only the coverage columns: the 2-second poll runs for every viewer, and
  // the full response row (value, attendeeData JSON) is never needed to decide
  // which ballots are complete.
  const coverage = await db.getVoteParticipantCoverage(vote.id);
  const keys = completePokerKeysFromCoverage(vote, coverage);
  pokerParticipantCache.set(vote.id, {
    keys,
    expiresAt: Date.now() + POKER_PARTICIPANT_CACHE_TTL_MS,
  });
  return keys;
}

async function computePokerState(
  vote: VoteEntity,
  voterToken?: string,
  // A caller that already resolved the participant set passes it in, so one
  // request never runs the same response scan two or three times.
  knownParticipants?: Set<string>,
): Promise<PokerState> {
  // The readiness denominator is the set of complete ballots, the same set the
  // ready gate accepts. A partial ballot is excluded because it could never
  // become ready and would therefore keep `allReady` false forever. Live
  // presence is deliberately excluded too: it is an unauthenticated heartbeat
  // keyed by a client-minted token, so counting it let any viewer (or a token
  // flood) add an unreadyable participant and block the reveal indefinitely.
  const participants =
    knownParticipants ?? (await pokerCachedCompleteParticipantKeys(vote));
  const readyKeys = new Set(listPokerReady(vote.id).map((entry) => entry.participantId));
  const readyCount = [...participants].filter((key) => readyKeys.has(key)).length;
  const poker = normalizePokerConfig(vote.config.poker);
  const voterKey = voterToken ? voteParticipantKey(vote.id, voterToken) : null;
  const youAreParticipant = Boolean(voterKey && participants.has(voterKey));
  return {
    participantCount: participants.size,
    readyCount,
    allReady: participants.size > 0 && readyCount === participants.size,
    youAreParticipant,
    youAreReady: Boolean(
      youAreParticipant && voterKey && readyKeys.has(voterKey),
    ),
    armedAt: poker.armedAt ?? null,
    revealAt: poker.revealAt ?? null,
    revealedAt: poker.revealedAt ?? null,
    round: poker.round ?? 0,
    scale: poker.scale,
  };
}

/**
 * Whether a persisted reveal arm is stale and must be cancelled.
 *
 * A `revealAt` is only written once every participant was ready, and any later
 * response change disarms it. Readiness is process-local, though, so a restart
 * empties it while the deadline survives: an entirely empty ready set is that
 * recovery case, and the deadline must be allowed to reveal it. Only a ready
 * set that is present but incomplete is the anomaly the disarm is for.
 *
 * The poker poll and the reveal timer both act on this rule, so they must agree
 * on it. Whether cancelling also clears participants' ready flags is a
 * call-site decision (the poll preserves readiness; the reveal timer resets it),
 * but the predicate itself lives here so the two paths cannot drift.
 */
function pokerArmIsStale(state: PokerState): boolean {
  return Boolean(state.revealAt) && !state.allReady && state.readyCount > 0;
}

async function armPokerRevealIfReady(
  vote: VoteEntity,
  knownParticipants?: Set<string>,
): Promise<VoteEntity> {
  if (vote.config.mode !== 'POKER_PLANNING' || vote.config.phase !== 'OPEN') {
    return vote;
  }
  const poker = normalizePokerConfig(vote.config.poker);
  if (poker.revealedAt || poker.revealAt) return vote;

  const state = await computePokerState(vote, undefined, knownParticipants);
  if (!state.allReady) return vote;

  // `updateVote` shallow-merges the patch over the row it re-reads, so writing
  // this snapshot's config would put a stale `phase` (and every other key) back
  // over a concurrent change — reopening a vote a moderator just closed, or
  // rewinding one that was finalized while this request ran. Re-read inside the
  // write path, re-check the guards the snapshot may have missed, and base the
  // patch on that fresh row so only the poker fields change.
  const fresh = await db.getVoteById(vote.id);
  if (
    !fresh ||
    fresh.config.mode !== 'POKER_PLANNING' ||
    fresh.config.phase !== 'OPEN'
  ) {
    return fresh ?? vote;
  }
  const freshPoker = normalizePokerConfig(fresh.config.poker);
  if (freshPoker.revealedAt || freshPoker.revealAt) return fresh;

  const now = Date.now();
  // The arm is a guarded, poker-only write: the DB re-checks (and locks) the
  // row and aborts if a reveal or a close landed after the snapshot read, so a
  // stale `phase`/`revealedAt` from this request cannot reopen the vote or
  // un-reveal a round.
  const updated = await db.updateVotePokerConfig(
    vote.id,
    {
      armedAt: new Date(now).toISOString(),
      revealAt: new Date(now + POKER_REVEAL_DELAY_MS).toISOString(),
      revealedAt: null,
    },
    {
      phase: 'OPEN',
      pokerRevealedAt: freshPoker.revealedAt ?? null,
      pokerRevealAt: freshPoker.revealAt ?? null,
      pokerRevealedProposalIds: pokerRevealedProposalIdsSignature(
        freshPoker.revealedProposalIds,
      ),
    },
  );
  if (!updated) return (await db.getVoteById(vote.id)) ?? fresh;

  broadcastVoteToYjs(updated);
  schedulePokerRevealTimer(vote.id, POKER_REVEAL_DELAY_MS, 'Poker reveal timer');
  return updated;
}

async function cancelPokerReveal(
  vote: VoteEntity,
  options: { clearReady: boolean },
): Promise<VoteEntity> {
  clearPokerRevealTimer(vote.id);
  if (options.clearReady) clearPokerReady(vote.id);
  if (vote.config.mode !== 'POKER_PLANNING') return vote;

  // Re-read inside the write path: basing the patch on a fresh row means a
  // cancel that races a moderator close/finalize cannot rewrite `phase` or any
  // other config key from this request's older snapshot.
  const fresh = await db.getVoteById(vote.id);
  if (!fresh || fresh.config.mode !== 'POKER_PLANNING') return fresh ?? vote;
  const poker = normalizePokerConfig(fresh.config.poker);
  if (!poker.armedAt && !poker.revealAt) return fresh;

  // Cancel only clears the arm. The guarded write aborts if a reveal landed
  // after this snapshot, so it can never un-reveal a round that just revealed.
  const updated = await db.updateVotePokerConfig(
    vote.id,
    { armedAt: null, revealAt: null },
    {
      phase: fresh.config.phase,
      pokerRevealedAt: poker.revealedAt ?? null,
      pokerRevealAt: poker.revealAt ?? null,
      pokerRevealedProposalIds: pokerRevealedProposalIdsSignature(
        poker.revealedProposalIds,
      ),
    },
  );
  if (!updated) return (await db.getVoteById(vote.id)) ?? fresh;
  broadcastVoteToYjs(updated);
  return updated;
}

/**
 * A poker reveal only means something while the vote is OPEN. If a save or a
 * finalize moves the phase off OPEN while the reveal is armed (all participants
 * just consented), the persisted `armedAt`/`revealAt` would outlive the round:
 * `revealPokerIfDue` ignores a non-OPEN phase, so its timer fires with no
 * reveal and the stale deadline makes a later reopen reveal instantly from
 * readiness the participants never re-confirmed. Drop the arm and the ephemeral
 * readiness whenever the phase leaves OPEN.
 */
async function settlePokerRevealForPhase(vote: VoteEntity): Promise<VoteEntity> {
  if (vote.config.mode !== 'POKER_PLANNING' || vote.config.phase === 'OPEN') {
    return vote;
  }
  return cancelPokerReveal(vote, { clearReady: true });
}

async function revealPokerIfDue(voteId: string): Promise<VoteEntity | null> {
  if (pokerRevealInFlight.has(voteId)) return null;
  pokerRevealInFlight.add(voteId);
  try {
    const vote = await db.getVoteById(voteId);
    if (
      !vote ||
      vote.config.mode !== 'POKER_PLANNING' ||
      vote.config.phase !== 'OPEN'
    ) {
      return null;
    }
    const poker = normalizePokerConfig(vote.config.poker);
    if (!poker.revealAt || poker.revealedAt) return null;
    const dueAt = Date.parse(poker.revealAt);
    if (!Number.isFinite(dueAt) || dueAt > Date.now()) return null;
    // The deadline this call is honouring. A cancel followed by a re-arm
    // replaces `revealAt` with a new deadline; the fresh read below must match
    // this value, otherwise an arm that started after this call began would be
    // revealed instantly instead of after its own delay.
    const observedRevealAt = poker.revealAt;

    const state = await computePokerState(vote);
    if (pokerArmIsStale(state)) {
      // At the deadline an inconsistent ready set is abandoned: clear the flags
      // so the next attempt starts a fresh readiness cycle.
      await cancelPokerReveal(vote, { clearReady: true });
      return null;
    }

    // Re-read inside the write path: `vote` may be stale after the state scan,
    // and a full config from it would revive an old phase over a concurrent
    // close. Re-checking here also means a reveal cancelled between the due
    // check and this write is not resurrected.
    const fresh = await db.getVoteById(vote.id);
    if (
      !fresh ||
      fresh.config.mode !== 'POKER_PLANNING' ||
      fresh.config.phase !== 'OPEN'
    ) {
      return null;
    }
    const freshPoker = normalizePokerConfig(fresh.config.poker);
    if (!freshPoker.revealAt || freshPoker.revealedAt) return null;
    // Only reveal the arm this call observed. A cancel+re-arm during the state
    // scan leaves a different (future) deadline; revealing it now would skip
    // the new round's 5s window. Its own timer will fire instead.
    if (freshPoker.revealAt !== observedRevealAt) return null;
    const freshDueAt = Date.parse(freshPoker.revealAt);
    if (!Number.isFinite(freshDueAt) || freshDueAt > Date.now()) return null;

    // Reveal is a guarded, poker-only write: the DB re-checks the row and
    // aborts if a close landed after the snapshot, if a competing reveal that
    // already stamped `revealedAt` wins, or if a participant cancelled the arm
    // (clearing `revealAt`) between this read and the write. Only the reveal
    // fields change, so `phase` stays authoritative.
    const updated = await db.updateVotePokerConfig(
      vote.id,
      {
        armedAt: null,
        revealAt: null,
        revealedAt: new Date().toISOString(),
        revealedProposalIds: [],
      },
      {
        phase: 'OPEN',
        pokerRevealedAt: freshPoker.revealedAt ?? null,
        pokerRevealAt: freshPoker.revealAt ?? null,
        pokerRevealedProposalIds: pokerRevealedProposalIdsSignature(
          freshPoker.revealedProposalIds,
        ),
      },
    );
    // A rejected write means this call did not reveal: a cancel or a competing
    // reveal already tore the arm down. Clearing the ready flags here would
    // wipe a round that has since re-armed and delete its fresh timer, so only
    // the call that actually stamped `revealedAt` clears the live state.
    if (!updated) return null;
    clearPokerRevealTimer(vote.id);
    clearPokerReady(vote.id);
    broadcastVoteToYjs(updated);
    return updated;
  } finally {
    pokerRevealInFlight.delete(voteId);
  }
}

/**
 * Re-arm poker reveal deadlines after a restart.
 *
 * The reveal timer and the ready store are process-local, but an armed
 * `revealAt` is persisted. A redeploy therefore drops both timers and
 * readiness while the deadline survives, and without re-arming, the next poll
 * would cancel the round. Re-arming (or firing an already-overdue deadline)
 * makes the persisted arm authoritative again; a response change still
 * disarms it through `handlePokerResponseChange`.
 *
 * Only armed poker votes are loaded: this runs before `app.listen`, so it must
 * not pull the whole vote history into memory and delay startup.
 */
async function recoverPokerReveals(): Promise<void> {
  let votes: VoteEntity[];
  try {
    votes = await db.getPokerVotesAwaitingReveal();
  } catch (error: unknown) {
    console.error('Failed to scan votes for pending poker reveals:', error);
    return;
  }
  const now = Date.now();
  for (const vote of votes) {
    if (vote.config.mode !== 'POKER_PLANNING' || vote.config.phase !== 'OPEN') {
      continue;
    }
    const poker = normalizePokerConfig(vote.config.poker);
    if (!poker.revealAt || poker.revealedAt) continue;
    const dueAt = Date.parse(poker.revealAt);
    if (!Number.isFinite(dueAt)) continue;
    schedulePokerRevealTimer(
      vote.id,
      Math.max(0, dueAt - now),
      'Poker reveal recovery timer',
    );
  }
}

async function handlePokerResponseChange(
  vote: VoteEntity,
  voterToken: string,
): Promise<VoteEntity> {
  if (vote.config.mode !== 'POKER_PLANNING') return vote;
  // A submission or withdrawal just changed the participant set; the next
  // readiness read must not reuse the set cached before it.
  invalidatePokerParticipantCache(vote.id);
  let current = (await db.getVoteById(vote.id)) ?? vote;
  // The startup warm only includes rounds that already had a response, so a
  // round that was empty when the process started would never enter the
  // blind-reveal scrub set once estimates begin to arrive. Track it from the
  // persisted vote on every response change (submission, batch or withdrawal)
  // before any row can be republished by a stale client.
  trackPokerValueVisibility(current);
  const participantKey = voteParticipantKey(current.id, voterToken);
  clearPokerReadyForParticipant(current.id, participantKey);
  const poker = normalizePokerConfig(current.config.poker);
  if (poker.armedAt || poker.revealAt) {
    // Disarm only when the change came from a complete participant. Readiness is
    // derived from complete ballots, so a partial estimate from a non-participant
    // alters nothing in the gate; letting it cancel the arm would let any visitor
    // who knows the public link hold the round open forever by alternating one
    // partial submit/withdraw. This check runs only while an arm is pending, so
    // the extra response scan is confined to the short reveal window.
    const participants = await pokerCachedCompleteParticipantKeys(current);
    if (participants.has(participantKey)) {
      current = await cancelPokerReveal(current, { clearReady: false });
    }
  }
  return current;
}

const RANKING_RESULT_CACHE_LIMIT = 32;
const rankingResultCache = new Map<string, { signature: string; result: VoteRankingResult | null }>();

/**
 * Version the inputs that change a ranking result. `includeDrafts` also feeds
 * `draftUpdatedAt` and draft sizes, because the submitted-only signature
 * deliberately ignores drafts (it must not invalidate the official ranking when
 * a draft changes).
 */
function rankingSignature(
  vote: VoteEntity,
  submissions: VoteRankingSubmission[],
  includeDrafts = false,
): string {
  let hash = 2166136261 >>> 0;
  const feed = (text: string) => {
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
  };
  feed(vote.id);
  for (const proposal of vote.proposals) {
    feed(`${proposal.id}:${proposal.active ? 1 : 0}:${proposal.position};`);
  }
  for (const submission of submissions) {
    if (includeDrafts) {
      feed(
        `${submission.voterToken}:${submission.draftUpdatedAt ?? ''}:` +
        `${submission.submittedAt ?? ''}:` +
        `${submission.draft?.comparisons.length ?? 0}:` +
        `${submission.submitted?.comparisons.length ?? 0}:` +
        `${submission.draft?.batchCount ?? 0}:${submission.submitted?.batchCount ?? 0};`,
      );
      continue;
    }
    if (!submission.submitted) continue;
    // `submittedAt` is rewritten on every submit, so it versions the payload
    // without hashing (potentially large) ballot JSON on each request.
    feed(
      `${submission.voterToken}:${submission.submittedAt ?? ''}:` +
      `${submission.submitted.comparisons.length}:${submission.submitted.batchCount};`,
    );
  }
  return hash.toString(36);
}

/**
 * `estimatePartialRanking` is super-linear in the number of ranked proposals,
 * so the same submission set must not be recomputed on every results request.
 * Invalidate implicitly by hashing the inputs that affect the result. One
 * implementation owns the cache lookup and LRU eviction for every ranking
 * projection.
 */
function cachedRankingResult(
  cache: Map<string, { signature: string; result: VoteRankingResult | null }>,
  vote: VoteEntity,
  submissions: VoteRankingSubmission[],
  signatureOf: (vote: VoteEntity, submissions: VoteRankingSubmission[]) => string,
  build: (vote: VoteEntity, submissions: VoteRankingSubmission[]) => VoteRankingResult | null,
): VoteRankingResult | null {
  const signature = signatureOf(vote, submissions);
  const cached = cache.get(vote.id);
  if (cached && cached.signature === signature) return cached.result;
  const result = build(vote, submissions);
  if (cache.size >= RANKING_RESULT_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(vote.id, { signature, result });
  return result;
}

function getVoteRankingResult(
  vote: VoteEntity,
  submissions: VoteRankingSubmission[],
): VoteRankingResult | null {
  return cachedRankingResult(
    rankingResultCache,
    vote,
    submissions,
    rankingSignature,
    buildVoteRankingResult,
  );
}

/**
 * The ballot a facilitator sees as "in progress": the newest draft when the
 * participant is editing, otherwise the last submission. Used only for the
 * provisional ranking shown before any ballot has been submitted.
 */
function effectiveRankingBallot(
  submission: VoteRankingSubmission,
): VoteRankingBallot | null {
  const draftIsNewer = isDraftNewer(
    submission.draft !== null,
    submission.draftUpdatedAt,
    submission.submittedAt,
  );
  if (draftIsNewer && submission.draft) return submission.draft;
  return submission.submitted ?? submission.draft;
}

/**
 * Provisional ranking built from every participant's current ballot, including
 * drafts. Cached against a draft-aware signature: the facilitator view refetches
 * on every participation change, and most of those do not alter a draft.
 */
function buildDraftRankingResult(
  vote: VoteEntity,
  submissions: VoteRankingSubmission[],
): VoteRankingResult | null {
  if (activeProposalIds(vote).length === 0) return null;
  const effective: VoteRankingSubmission[] = [];
  for (const submission of submissions) {
    const ballot = effectiveRankingBallot(submission);
    // A participant who joined but has not compared anything yet shows up in
    // the participation counts, but must not dilute the provisional ranking's
    // coverage/participant count.
    if (ballot && ballot.comparisons.length > 0) {
      effective.push({ ...submission, submitted: ballot });
    }
  }
  if (effective.length === 0) return null;
  return buildVoteRankingResult(vote, effective);
}

const draftRankingResultCache = new Map<
  string,
  { signature: string; result: VoteRankingResult | null }
>();

function getDraftRankingResult(
  vote: VoteEntity,
  submissions: VoteRankingSubmission[],
): VoteRankingResult | null {
  return cachedRankingResult(
    draftRankingResultCache,
    vote,
    submissions,
    (v, s) => rankingSignature(v, s, true),
    buildDraftRankingResult,
  );
}

type RankingBallotShapeError =
  | 'invalid-item-ids'
  | 'too-few-item-ids'
  | 'invalid-comparisons'
  | 'invalid-comparison-entry'
  | 'invalid-comparison-types'
  | 'invalid-comparison-pair'
  | 'invalid-comparison-winner';

const RANKING_BALLOT_SHAPE_ERRORS: Record<RankingBallotShapeError, string> = {
  'invalid-item-ids': 'itemIds must be an array of at most 100 ids',
  'too-few-item-ids': 'At least two item ids are required',
  'invalid-comparisons': 'comparisons must be an array of at most 20000 entries',
  'invalid-comparison-entry': 'Invalid comparison entry',
  'invalid-comparison-types': 'Comparison a, b and winner must be strings',
  'invalid-comparison-pair': 'Comparison contains an invalid proposal pair',
  'invalid-comparison-winner': 'Comparison winner must be one of the compared proposals',
};

/**
 * Shared shape validation for the two ballot ingest paths (participant submit
 * and backup import). Both must apply the same itemIds cap/stale-filter and the
 * same a/b/winner comparison rules; only the surrounding requirements differ
 * (status and a minimum item count when submitting, a required coverage summary
 * on import). Error codes let each route keep its own message text.
 */
function sanitizeRankingBallotShape(
  rawItemIds: unknown,
  rawComparisons: unknown,
  proposalIds: Set<string>,
  options: { minItemIds?: number; requireStringItemIds?: boolean } = {},
): {
  itemIds?: string[];
  comparisons?: VoteRankingBallot['comparisons'];
  error?: RankingBallotShapeError;
} {
  if (!Array.isArray(rawItemIds) || rawItemIds.length > MAX_RANKED_ITEMS) {
    return { error: 'invalid-item-ids' };
  }
  if (options.requireStringItemIds && !rawItemIds.every((id) => typeof id === 'string')) {
    return { error: 'invalid-item-ids' };
  }
  // A ballot is a snapshot: a proposal can be removed from the vote while it is
  // still OPEN, so an in-flight ballot may legitimately reference an id that no
  // longer exists. Drop those stale references (aggregation already ignores
  // them) instead of rejecting every subsequent autosave and submit.
  const itemIds = Array.from(
    new Set(rawItemIds.filter((id): id is string => typeof id === 'string')),
  ).filter((id) => proposalIds.has(id));
  if (options.minItemIds !== undefined && itemIds.length < options.minItemIds) {
    return { error: 'too-few-item-ids' };
  }
  if (!Array.isArray(rawComparisons) || rawComparisons.length > 20000) {
    return { error: 'invalid-comparisons' };
  }

  const comparisons: VoteRankingBallot['comparisons'] = [];
  for (const raw of rawComparisons) {
    if (!raw || typeof raw !== 'object') {
      return { error: 'invalid-comparison-entry' };
    }
    const entry = raw as Record<string, unknown>;
    const a = entry.a;
    const b = entry.b;
    const winner = entry.winner;
    if (typeof a !== 'string' || typeof b !== 'string' || typeof winner !== 'string') {
      return { error: 'invalid-comparison-types' };
    }
    if (a === b) {
      return { error: 'invalid-comparison-pair' };
    }
    if (!proposalIds.has(a) || !proposalIds.has(b)) {
      continue;
    }
    if (winner !== a && winner !== b) {
      return { error: 'invalid-comparison-winner' };
    }
    comparisons.push({ a, b, winner });
  }

  return { itemIds, comparisons };
}

function validateRankingBallot(
  vote: VoteEntity,
  body: Record<string, unknown>,
): { ballot?: VoteRankingBallot; status?: 'in_progress' | 'submitted'; error?: string } {
  const status = body.status;
  if (status !== 'in_progress' && status !== 'submitted') {
    return { error: 'status must be in_progress or submitted' };
  }
  if (typeof body.voterToken !== 'string' || body.voterToken.trim() === '') {
    return { error: 'voterToken is required' };
  }
  const proposalIds = new Set(vote.proposals.map((proposal) => proposal.id));
  const shape = sanitizeRankingBallotShape(body.itemIds, body.comparisons, proposalIds, {
    minItemIds: 2,
  });
  if (shape.error) {
    return { error: RANKING_BALLOT_SHAPE_ERRORS[shape.error] };
  }
  const itemIds = shape.itemIds!;
  const comparisons = shape.comparisons!;

  const engine = vote.config.rankingEngine ?? DEFAULT_RANKING_ENGINE;
  if (body.engine !== undefined && body.engine !== engine) {
    return { error: `This vote uses ${engine}` };
  }

  // A comment travels inside the ballot payload. Only accept it when the vote
  // allows free text, and bound it like the other public text fields.
  const comment =
    vote.config.allowFreeText === true && typeof body.comment === 'string'
      ? body.comment.trim().slice(0, 2000) || null
      : null;

  // Coverage must be measured against the server-known active proposal set, not
  // the client-supplied itemIds, otherwise a ballot can inflate its reported
  // coverage by declaring a tiny denominator. Reuse `activeProposalIds` so this
  // denominator cannot drift from the set result aggregation ranks.
  const activeIds = activeProposalIds(vote);
  const denominatorIds = activeIds.length >= 2 ? activeIds : itemIds;

  return {
    status,
    ballot: {
      itemIds,
      comparisons,
      batchCount: Number.isFinite(body.batchCount) ? Number(body.batchCount) : 0,
      coverage: computeBallotCoverage({ itemIds: denominatorIds, comparisons }),
      confidencePercent: Math.max(0, Math.min(100, Number(body.confidencePercent) || 0)),
      stopReason: typeof body.stopReason === 'string' ? body.stopReason : null,
      engine,
      engineVersion: typeof body.engineVersion === 'string' ? body.engineVersion : 'unknown',
      comment,
    },
  };
}

// Comparative prioritization ballots (participant self-read + bulk backup read)
app.get('/api/votes/:idOrSlug/ranking-submissions', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    // The credential travels in a header, so the response body varies by that
    // header even though the URL does not. Without no-store a shared cache
    // could serve one participant's ballot to a different voter requesting the
    // same URL.
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'X-Voter-Token, X-Moderator-Token');
    const voterToken = requestToken(req, 'x-voter-token');
    if (voterToken) {
      // A participant reads back their own ballot with their bearer token.
      const submission = await db.getVoteRankingSubmission(vote.id, voterToken);
      // Do not echo the bearer credential back in the body; the caller already
      // holds it and the ballot payload is all it needs. `scope` proves the
      // header was honored so a client can distinguish this own-ballot read
      // from the tokenless bulk branch (e.g. an older server during rollout).
      return res.json({
        scope: 'self',
        submissions: submission ? [{ ...submission, voterToken: undefined }] : [],
      });
    }
    // Bulk read: the workspace backup path. Never expose the participant
    // credential and never leak per-ballot identities on anonymous votes; an
    // absent `isAnonymous` flag means anonymous, matching the rest of the app.
    // A hidden (OPEN) vote's ballots are its results, so they must not be
    // readable through a public value: only a moderator session may read them
    // before the results are visible, exactly like `/ranking-results`. Drafts
    // are live participation data and therefore also moderator-only; the public
    // path receives submitted ballots only and skips loading draft payloads.
    const isModerator = await canModerateVote(req, vote);
    if (!isModerator && !areRankingResultsVisible(vote)) {
      return res.json({ submissions: [] });
    }
    const submissions = isModerator
      ? await db.getVoteRankingSubmissions(vote.id)
      : await db.getVoteRankingSubmittedBallots(vote.id);
    const anonymous = isVoteAnonymous(vote.config);
    res.json({
      submissions: submissions.map((submission) =>
        redactRankingSubmissionForBackup(submission, anonymous),
      ),
    });
  } catch (error: unknown) {
    console.error('Error fetching ranking submissions:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch ranking submissions', details: message });
  }
});

app.post('/api/votes/:idOrSlug/ranking-submissions', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    if (vote.config.mode !== 'COMPARATIVE_PRIORITIZATION') {
      return res.status(400).json({ error: 'Vote is not in comparative prioritization mode' });
    }
    if (vote.config.phase !== 'OPEN') {
      return res.status(400).json({ error: 'Vote is not open for ballots' });
    }

    const validation = validateRankingBallot(vote, req.body ?? {});
    if (!validation.ballot || !validation.status) {
      return res.status(400).json({ error: validation.error ?? 'Invalid ballot' });
    }

    // Only a vote that locks ballots needs the stored submission. The default
    // allows changes, and loading the full ballot on every autosave is costly.
    if (vote.config.allowVoteChangeUntilClose === false) {
      const existing = await db.getVoteRankingSubmission(vote.id, req.body.voterToken);
      if (existing?.submitted) {
        return res.status(400).json({ error: 'Ballot already submitted' });
      }
    }

    const now = new Date().toISOString();
    const isAnonymous = isVoteAnonymous(vote.config);
    const submission = await db.upsertVoteRankingSubmission(vote.id, {
      voterToken: req.body.voterToken,
      // Anonymous votes must not persist who cast the ballot.
      userId: isAnonymous ? null : (typeof req.body.userId === 'string' ? req.body.userId : null),
      // Same shared rule as the response paths: never trust the raw length, so a
      // public ballot cannot store an arbitrarily long name in the participation
      // view. An empty normalized value becomes null instead of an empty string.
      displayName: isAnonymous
        ? null
        : normalizeVoterDisplayName(req.body.displayName) || null,
      draft: validation.ballot,
      draftUpdatedAt: now,
      submitted: validation.status === 'submitted' ? validation.ballot : undefined,
      submittedAt: validation.status === 'submitted' ? now : undefined,
      lastSeenAt: now,
    });
    // Mark the public live channel even though the ballot payload itself stays
    // private. Draft autosaves only move participation; an explicit submit also
    // changes the aggregate ranking.
    scheduleRankingLiveBroadcast(vote, {
      resultsChanged: validation.status === 'submitted',
    });
    // The client already holds the ballot it just uploaded; echo only the
    // canonical metadata instead of the full (up to 20k comparison) payload.
    res.status(201).json({
      id: submission.id,
      voteId: submission.voteId,
      submitted: submission.submitted !== null,
      submittedAt: submission.submittedAt,
      draftUpdatedAt: submission.draftUpdatedAt,
      lastSeenAt: submission.lastSeenAt,
    });
  } catch (error: unknown) {
    console.error('Error upserting ranking submission:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to save ranking ballot', details: message });
  }
});

app.delete('/api/votes/:idOrSlug/ranking-submissions', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    const voterToken = requestToken(req, 'x-voter-token');
    if (!voterToken) return res.status(400).json({ error: 'voterToken is required' });
    if (vote.config.phase !== 'OPEN') {
      return res.status(400).json({ error: 'Vote is not open for ballots' });
    }
    // Mirror the submit-side lock: a submitted ballot cannot be withdrawn when
    // the vote disallows changes until close.
    const existing = await db.getVoteRankingSubmission(vote.id, voterToken);
    if (existing?.submitted && vote.config.allowVoteChangeUntilClose === false) {
      return res.status(400).json({ error: 'Ballot already submitted' });
    }
    await db.deleteVoteRankingSubmission(vote.id, voterToken);
    scheduleRankingLiveBroadcast(vote, { resultsChanged: true });
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error deleting ranking submission:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to delete ranking ballot', details: message });
  }
});

app.get('/api/votes/:idOrSlug/ranking-participation', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    // Moderator-authenticated payload selected by a header, not the URL: keep
    // shared caches from returning one facilitator's response to another.
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'X-Moderator-Token');
    // `ownerId` is public and a query flag is caller-controlled, so neither can
    // grant the live participation table. Only a moderator session may read
    // draft progress, last-seen and editing state (see `canModerateVote`).
    if (!(await canModerateVote(req, vote))) {
      return res.status(403).json({ error: 'Facilitator access required' });
    }
    // Read only the summary fields: this endpoint is polled every few seconds and
    // deriving participation does not need each ballot's full comparison JSON.
    const stats = await db.getVoteRankingParticipationStats(vote.id);
    res.json(deriveBallotParticipationFromStats(vote.id, stats, isVoteAnonymous(vote.config)));
  } catch (error: unknown) {
    console.error('Error fetching ranking participation:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch ranking participation', details: message });
  }
});

app.get('/api/votes/:idOrSlug/ranking-results', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    // The standalone moderation popout and the in-app owner view both send the
    // vote's moderator token; the token, not the `includeHidden` query flag, is
    // the capability. The flag only tells a caller that already holds the
    // capability whether to request the facilitator projection.
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'X-Moderator-Token');
    const isModerator = await canModerateVote(req, vote);
    if (!isModerator && !areRankingResultsVisible(vote)) {
      // Hidden results only need a participation count, not every ballot's
      // full comparison JSON (which can hold up to 20,000 entries each).
      const submittedCount = await db.countVoteRankingSubmittedBallots(vote.id);
      return res.json({ hidden: true, participantCount: submittedCount, result: null });
    }
    // The official ranking consumes submitted ballots only. Facilitator views
    // additionally get a provisional ranking built from drafts, so the
    // moderator sees the ranking take shape as soon as participants start
    // comparing, instead of an empty result until the first submission.
    // A facilitator needs both the submitted payloads and the drafts, so read
    // every row once and derive the submitted set instead of issuing a second
    // full-table query for the same vote.
    let submissions: VoteRankingSubmission[];
    let draftResult: VoteRankingResult | null = null;
    // Only an open vote can have a provisional draft ranking. Drafts can no
    // longer be submitted once the vote closes, so a closed vote — like every
    // public view — reads the lean submitted-only projection instead of
    // fetching and JSON-parsing every draft payload just to discard it.
    if (isModerator && vote.config.phase === 'OPEN') {
      const allSubmissions = await db.getVoteRankingSubmissions(vote.id);
      submissions = allSubmissions.filter((submission) => submission.submitted !== null);
      draftResult = getDraftRankingResult(vote, allSubmissions);
    } else {
      submissions = await db.getVoteRankingSubmittedBallots(vote.id);
    }
    const submittedCount = submissions.length;
    const result = getVoteRankingResult(vote, submissions);
    // Comments live inside the submitted ballot payload. Deduplicate so a
    // comment is not repeated per ballot revision, and never expose them when
    // the results themselves are hidden (the early return above covers that).
    const anonymous = isVoteAnonymous(vote.config);
    const comments =
      vote.config.allowFreeText === true
        ? Array.from(
            new Map(
              submissions.flatMap((submission) => {
                const comment = submission.submitted?.comment?.trim();
                if (!comment) return [];
                const name = anonymous
                  ? null
                  : submission.displayName ?? submission.userId ?? null;
                return [[`${name ?? ''}\u0000${comment}`, { comment, name }] as const];
              }),
            ).values(),
          )
        : [];
    res.json({ hidden: false, participantCount: submittedCount, result, draftResult, comments });
  } catch (error: unknown) {
    console.error('Error computing ranking results:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to compute ranking results', details: message });
  }
});

app.post('/api/vote-ranking-submissions/import', express.json({ limit: '10mb' }), async (req: Request, res: Response) => {
  try {
    const access = await requireAccess(req, res, 'data.import', 'manage');
    if (!access) return;
    // The restore client sends `{ items, replaceVoteIds }` so a backup replaces
    // the covered votes' ballots instead of merging; a bare array is still
    // accepted for compatibility and is treated as a plain upsert.
    const body = req.body as
      | VoteRankingSubmission[]
      | { items?: VoteRankingSubmission[]; replaceVoteIds?: string[] };
    const rawItems = Array.isArray(body) ? body : body?.items;
    if (!Array.isArray(rawItems)) {
      return res.status(400).json({ error: 'Expected an array of ranking submissions' });
    }
    if (rawItems.length > 10000) {
      return res.status(413).json({ error: 'Too many ranking submissions in one import' });
    }
    const replaceVoteIds = Array.isArray(body) ? undefined : body?.replaceVoteIds;
    if (replaceVoteIds !== undefined && !Array.isArray(replaceVoteIds)) {
      return res.status(400).json({ error: 'replaceVoteIds must be an array' });
    }
    if (replaceVoteIds !== undefined && replaceVoteIds.length > 10000) {
      return res.status(413).json({ error: 'Too many replaceVoteIds in one import' });
    }
    // Restore data bypasses the participant submit route, so validate the
    // payload shape here to stop malformed or unbounded rows reaching the DB.
    // Restore runs after votes are imported, so resolve each referenced vote and
    // reject ballots for unknown votes or proposals instead of persisting rows
    // that could be used to tamper with an unrelated vote. Load the vote set once
    // instead of awaiting a lookup per item/replace id: both arrays are
    // user-controlled and a per-id await is an unbounded N+1.
    const votesById = new Map((await db.getVotes()).map((vote) => [vote.id, vote]));
    const resolveVote = (voteId: string): VoteEntity | null => votesById.get(voteId) ?? null;
    const items: VoteRankingSubmission[] = [];
    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') {
        return res.status(400).json({ error: 'Invalid ranking submission entry' });
      }
      const item = raw as Partial<VoteRankingSubmission>;
      if (
        typeof item.id !== 'string' ||
        typeof item.voteId !== 'string' ||
        typeof item.lastSeenAt !== 'string'
      ) {
        return res.status(400).json({ error: 'Ranking submission is missing id, voteId or lastSeenAt' });
      }
      const vote = resolveVote(item.voteId);
      if (!vote) {
        return res.status(400).json({ error: 'Ranking submission references an unknown vote' });
      }
      // Ballots may exist for a vote that has since left COMPARATIVE_PRIORITIZATION
      // mode, and the backup exports every vote so a restore cannot delete
      // omitted ballots. Accept those rows instead of failing the whole restore;
      // they stay inert until the vote returns to ranking mode.
      const proposalIds = new Set(vote.proposals.map((proposal) => proposal.id));
      for (const ballot of [item.draft, item.submitted]) {
        if (!ballot) continue;
        // Same shape rules as the participant submit route. A backup can
        // legitimately reference a proposal that was deactivated or removed
        // after the ballot was cast, so stale references are clamped out
        // (aggregation already ignores them) instead of rejecting the restore.
        const shape = sanitizeRankingBallotShape(
          ballot.itemIds,
          ballot.comparisons,
          proposalIds,
          { requireStringItemIds: true },
        );
        if (shape.error) {
          const error = shape.error === 'invalid-item-ids'
            ? 'Imported ballot has invalid itemIds'
            : shape.error === 'invalid-comparisons'
              ? 'Imported ballot has invalid comparisons'
              : 'Imported ballot has an invalid comparison';
          return res.status(400).json({ error });
        }
        ballot.itemIds = shape.itemIds!;
        ballot.comparisons = shape.comparisons!;
        // Downstream participation/aggregation code assumes a numeric coverage
        // percentage; reject payloads that would persist a malformed row.
        if (
          !ballot.coverage ||
          typeof ballot.coverage.percent !== 'number' ||
          !Number.isFinite(ballot.coverage.percent)
        ) {
          return res.status(400).json({ error: 'Imported ballot has invalid coverage' });
        }
        // The Postgres participation projection casts confidencePercent to
        // double precision, so persist only the same finite 0-100 value the
        // participant submit path stores; a string/object here would break
        // every participation poll for the vote.
        const confidencePercent = Number(ballot.confidencePercent);
        ballot.confidencePercent = Number.isFinite(confidencePercent)
          ? Math.max(0, Math.min(100, confidencePercent))
          : 0;
      }
      // Import bypasses the participant submit route, so apply the same
      // anonymity rule: an anonymous vote must never persist who voted, even if
      // a (possibly tampered) backup supplies identities.
      if (isVoteAnonymous(vote.config)) {
        item.userId = null;
        item.displayName = null;
      }
      items.push(item as VoteRankingSubmission);
    }
    // The restore client owns the decision of which votes it could read: it
    // omits votes whose ballots the matching backup could not contain (see
    // `incompleteRankingVoteIds`), so a complete backup still converges instead
    // of leaving stale ballots behind. The server only validates that the scope
    // references known votes; it cannot infer readability from result
    // visibility because a moderator-token backup includes hidden votes.
    let effectiveReplaceVoteIds = replaceVoteIds;
    if (replaceVoteIds && replaceVoteIds.length > 0) {
      const kept: string[] = [];
      for (const voteId of replaceVoteIds) {
        if (typeof voteId !== 'string') {
          return res.status(400).json({ error: 'replaceVoteIds must contain vote ids' });
        }
        if (!resolveVote(voteId)) continue;
        kept.push(voteId);
      }
      effectiveReplaceVoteIds = kept;
    }
    await db.importVoteRankingSubmissions(items, effectiveReplaceVoteIds);
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error importing ranking submissions:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to import ranking submissions', details: message });
  }
});

// Vote responses (public)
// Read back the caller's own comment, so a reload shows what they wrote.
app.get('/api/votes/:idOrSlug/comment', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    res.setHeader('Cache-Control', 'no-store');
    const voterToken = requestToken(req, 'x-voter-token');
    if (!isValidVoterToken(voterToken)) {
      return res.status(400).json({ error: 'voterToken is required' });
    }
    if (vote.config.allowFreeText !== true) {
      return res.json({ comment: null });
    }
    let comment: string | null = null;
    if (vote.config.mode === 'COMPARATIVE_PRIORITIZATION') {
      const submission = await db.getVoteRankingSubmission(vote.id, voterToken);
      comment = submission?.submitted?.comment ?? submission?.draft?.comment ?? null;
    } else {
      const responses = await db.getVoteResponsesForVoter(vote.id, voterToken);
      comment = responses.find((response) => response.comment)?.comment ?? null;
    }
    res.json({ comment });
  } catch (error: unknown) {
    console.error('Error reading vote comment:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to read comment', details: message });
  }
});

// Update (or clear) the voter's free-text comment without resubmitting votes.
// Every mode funnels here: response-based modes update the voter's rows, and a
// comparative vote updates the comment inside their stored ballot. This is what
// lets someone add a comment after they already voted.
app.post('/api/votes/:idOrSlug/comment', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    if (vote.config.phase !== 'OPEN') {
      return res.status(400).json({ error: 'Vote is not open for comments' });
    }
    if (vote.config.allowFreeText !== true) {
      return res.status(400).json({ error: 'Comments are disabled for this vote' });
    }
    const voterToken = req.body?.voterToken;
    if (!isValidVoterToken(voterToken)) {
      return res.status(400).json({ error: 'voterToken is required' });
    }
    const rawComment = req.body?.comment;
    if (rawComment !== null && rawComment !== undefined && typeof rawComment !== 'string') {
      return res.status(400).json({ error: 'comment must be a string' });
    }
    const comment =
      typeof rawComment === 'string' ? rawComment.trim().slice(0, 2000) || null : null;

    if (vote.config.mode === 'COMPARATIVE_PRIORITIZATION') {
      const existing = await db.getVoteRankingSubmission(vote.id, voterToken);
      if (!existing || (!existing.draft && !existing.submitted)) {
        return res.status(409).json({ error: 'Submit a ballot before commenting' });
      }
      if (existing.submitted && vote.config.allowVoteChangeUntilClose === false) {
        return res.status(409).json({ error: 'This ballot is locked' });
      }
      const now = new Date().toISOString();
      const withComment = (ballot: typeof existing.draft) =>
        ballot ? { ...ballot, comment } : ballot;
      await db.upsertVoteRankingSubmission(vote.id, {
        voterToken,
        draft: withComment(existing.draft),
        submitted: existing.submitted ? withComment(existing.submitted) : undefined,
        draftUpdatedAt: existing.draft ? now : undefined,
        lastSeenAt: existing.lastSeenAt,
      });
      scheduleRankingLiveBroadcast(vote, { resultsChanged: false });
      return res.status(204).end();
    }

    const responses = await db.updateVoteResponsesComment(vote.id, voterToken, comment);
    if (responses.length === 0) {
      return res.status(409).json({ error: 'Vote before commenting' });
    }
    for (const response of responses) {
      broadcastVoteResponseToYjs(vote, response);
    }
    res.status(204).end();
  } catch (error: unknown) {
    console.error('Error updating vote comment:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to save comment', details: message });
  }
});

app.post('/api/votes/:idOrSlug/responses', async (req: Request, res: Response) => {
  try {
    const { idOrSlug } = req.params;
    let vote = await db.getVoteById(idOrSlug);
    if (!vote) {
      vote = await db.getVoteBySlug(idOrSlug);
    }
    if (!vote) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    if (vote.config.phase !== 'OPEN') {
      return res.status(400).json({ error: 'Vote is not open for responses' });
    }
    if (vote.config.mode === 'POINTS') {
      // A points ballot is a whole allocation, not independent rows: its total
      // budget and post-close lock can only be enforced against the complete
      // ballot. This per-row route writes one proposal at a time, so it cannot
      // enforce either invariant safely (a direct or concurrently retried call
      // could over-spend or change a locked ballot). Every points write must go
      // through the atomic /responses/budget endpoint; a client bundle cached
      // before that route existed must reload to pick up the new one.
      return res.status(400).json({
        error: 'Points ballots are submitted together; reload to continue voting',
      });
    }
    if (pokerEstimateChangesAreFrozen(vote)) {
      return res.status(400).json({
        error: 'This poker round has already been revealed',
      });
    }

    const { value } = req.body;
    const valueError = validateVoteResponseValue(vote, value);
    if (valueError) {
      return res.status(400).json({ error: valueError });
    }

    let response: VoteResponseEntity;
    if (vote.config.mode === 'ATTENDANCE') {
      const result = await withVoteWriteLock(vote.id, async () => {
        const rawAttendeeData =
          req.body?.attendeeData && typeof req.body.attendeeData === 'object'
            ? req.body.attendeeData
            : req.body;
        const voterToken = typeof req.body?.voterToken === 'string' ? req.body.voterToken : '';
        const existingResponses = await db.getVoteResponses(vote.id);
        const existingSentinel = existingResponses.find(
          (response) =>
            response.proposalId === EVENT_RSVP_PROPOSAL_ID && response.voterToken === voterToken,
        );
        const previous = existingSentinel?.attendeeData;
        // The public results projection strips email and custom answers, so the
        // edit form cannot round-trip them. Merge the stored answers into the
        // payload *before* validating: otherwise a returning attendee whose
        // required questions were already answered could never change or cancel
        // their RSVP without retyping answers the client can never receive.
        const rawAnswers =
          rawAttendeeData && typeof rawAttendeeData === 'object'
            ? (rawAttendeeData as Record<string, unknown>).answers
            : undefined;
        const incomingAnswers =
          rawAnswers && typeof rawAnswers === 'object' && !Array.isArray(rawAnswers)
            ? (rawAnswers as Record<string, unknown>)
            : {};
        const effectiveAttendeeData = previous
          ? {
              ...(rawAttendeeData as object),
              answers: { ...(previous.answers ?? {}), ...incomingAnswers },
            }
          : rawAttendeeData;
        const answersError = validateAttendanceAnswers(
          vote.config.attendance,
          effectiveAttendeeData,
        );
        if (answersError) {
          return { error: answersError };
        }
        const sanitized = sanitizeAttendanceData(vote.config.attendance, effectiveAttendeeData, {
          isAnonymous: isVoteAnonymous(vote.config),
        });
        const capacityError = attendanceCapacityError(
          vote.config.attendance,
          existingResponses,
          { value, partySize: sanitized.partySize ?? 1 },
          voterToken,
        );
        if (capacityError) {
          return { error: capacityError };
        }
        // The client never supplies approval state or the removal token: reuse
        // the token of an existing sentinel row (so a change keeps the private
        // link), otherwise mint a fresh one.
        const removalToken =
          existingSentinel?.attendeeData?.removalToken ??
          crypto.randomBytes(24).toString('base64url');
        const attendeeData = { ...sanitized, removalToken };
        // Email is optional, so the same carry-over applies when the edit form
        // submits an empty field it could not have prefilled.
        if (vote.config.attendance?.askEmail && !attendeeData.email && previous?.email) {
          attendeeData.email = previous.email;
        }
        const created = await db.createVoteResponse(vote.id, {
          ...req.body,
          proposalId: EVENT_RSVP_PROPOSAL_ID,
          loopId: null,
          attendeeData,
        });
        return { response: created };
      });
      if ('error' in result) {
        return res.status(400).json({ error: result.error });
      }
      response = result.response;
    } else if (vote.config.mode === 'SCHEDULING') {
      const proposalId =
        typeof req.body?.proposalId === 'string' ? req.body.proposalId : null;
      // Resolve the target through the shared slot predicate so this route
      // cannot accept a slot that the batch and finalize routes reject.
      const proposal = findActiveSchedulingSlot(vote.proposals, proposalId);
      if (!proposal) {
        return res.status(400).json({
          error:
            'Scheduling votes require a proposalId for an active time slot',
        });
      }
      const voterToken = req.body?.voterToken;
      if (!isValidVoterToken(voterToken)) {
        return res.status(400).json({ error: 'voterToken is required' });
      }
      // Build the row explicitly. A scheduling ballot is identified by
      // (voterToken, proposalId) with no loop, so the id, submittedAt and
      // userId are server-owned; accepting a client `loopId` would let one
      // voter mint unlimited rows for the same slot.
      const attendeeData = schedulingAttendeeDisplayName(vote, req.body);
      response = await db.createVoteResponse(vote.id, {
        voterToken,
        proposalId: proposal.id,
        loopId: null,
        value,
        attendeeData,
      });
    } else {
      // Only consent-loop rows are scoped to a round. For every other mode a
      // client-supplied `loopId` would mint a second row for the same
      // (voter, proposal), and the poker tally counts rows, so one voter could
      // stuff the revealed estimate. Drop it unless the mode actually uses loops.
      const loopId =
        vote.config.mode === 'CONSENT_LOOP' &&
        typeof req.body?.loopId === 'string'
          ? req.body.loopId
          : null;
      // Never persist a client-supplied `attendeeData` verbatim. The welcome-name
      // flow attaches a hidden display name to every non-anonymous ballot, but a
      // public caller could otherwise store a name on an anonymous vote or an
      // arbitrarily long one. Rebuild it with the scheduling rule, which already
      // encodes the anonymity check and the display-name length cap, so this path
      // cannot bypass either.
      const attendeeData = schedulingAttendeeDisplayName(vote, req.body);
      response = await db.createVoteResponse(vote.id, {
        ...req.body,
        loopId,
        attendeeData,
      });
    }
    broadcastVoteResponseToYjs(vote, response);
    const currentVote = await handlePokerResponseChange(
      vote,
      response.voterToken,
    );
    if (vote.config.mode === 'POKER_PLANNING' && req.body?.markReady === true) {
      // The estimate is persisted above, so a fresh read includes it. Only a
      // ballot that covers every active proposal may mark the participant ready;
      // otherwise an incomplete round could arm a reveal with blank cards.
      const pokerResponses = await db.getVoteResponses(vote.id);
      // The denominator is exactly the set of complete ballots, so membership in
      // it is the single readiness rule. Reusing it for the arm decision also
      // avoids scanning every response twice in one request.
      const completeKeys = pokerCompleteParticipantKeys(vote, pokerResponses);
      if (completeKeys.has(voteParticipantKey(vote.id, response.voterToken))) {
        markPokerReady({
          voteId: vote.id,
          participantId: voteParticipantKey(vote.id, response.voterToken),
        });
        await armPokerRevealIfReady(currentVote, completeKeys);
      }
    }
    res.status(201).json(response);
  } catch (error: unknown) {
    console.error('Error creating vote response:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to submit vote', details: message });
  }
});

// SCHEDULING sends one availability matrix, not one request per slot. The
// batch replaces the voter's whole availability for the vote so cleared slots
// are actually withdrawn.
app.post('/api/votes/:idOrSlug/responses/batch', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    if (vote.config.mode !== 'SCHEDULING') {
      return res.status(400).json({ error: 'Batch availability is only available for scheduling votes' });
    }
    if (vote.config.phase !== 'OPEN') {
      return res.status(400).json({ error: 'Vote is not open for responses' });
    }
    const voterToken = req.body?.voterToken;
    if (!isValidVoterToken(voterToken)) {
      return res.status(400).json({ error: 'voterToken is required' });
    }
    const rawValues = req.body?.values;
    if (!rawValues || typeof rawValues !== 'object' || Array.isArray(rawValues)) {
      return res.status(400).json({ error: 'values must be an object keyed by slot id' });
    }
    const entries = Object.entries(rawValues as Record<string, unknown>);
    if (entries.length > MAX_SCHEDULING_SLOTS) {
      return res.status(400).json({ error: 'Too many scheduling values' });
    }

    const activeSlots = new Map(
      activeSchedulingSlots(vote.proposals).map((proposal) => [
        proposal.id,
        proposal,
      ]),
    );
    const clean: Array<{ proposalId: string; value: number }> = [];
    for (const [proposalId, rawValue] of entries) {
      if (!activeSlots.has(proposalId)) {
        return res.status(400).json({ error: 'Scheduling value references an unknown or inactive slot' });
      }
      // Do not coerce: `null`, `""` or `[]` become 0 ("if needed") and `true`
      // becomes 1, turning a malformed payload into a valid availability
      // answer instead of rejecting it.
      if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) {
        return res.status(400).json({
          error: 'Scheduling values must be numbers: 1 (available), 0 (if needed) or -1 (unavailable)',
        });
      }
      const valueError = validateVoteResponseValue(vote, rawValue);
      if (valueError) {
        return res.status(400).json({ error: valueError });
      }
      clean.push({ proposalId, value: rawValue });
    }

    const attendeeData = schedulingAttendeeDisplayName(vote, req.body);

    // One comment per voter, repeated on every availability row: the batch
    // replaces the voter's whole matrix, so the comment belongs to the batch.
    const comment =
      vote.config.allowFreeText === true && typeof req.body?.comment === 'string'
        ? req.body.comment.trim().slice(0, 2000) || null
        : null;

    // No process-local vote lock here: the read-modify-write is now atomic in
    // the DB (one transaction plus a per-voter advisory lock), so holding a
    // per-vote JS lock would needlessly serialize every other voter's batch.
    const result = await db.replaceVoteResponsesForVoter(
      vote.id,
      voterToken,
      clean.map((entry) => ({
        proposalId: entry.proposalId,
        value: entry.value,
        attendeeData,
        comment,
      })),
      [...activeSlots.keys()],
    );

    if (result.removedIds.length > 0) {
      broadcastVoteResponsesRemovedFromYjs(vote, result.removedIds);
    }
    broadcastVoteResponsesToYjs(vote, result.responses);
    // The client refreshes the aggregate matrix after a successful submit and
    // every other client receives the rows over Yjs, so echoing the whole
    // (potentially 1000-row) matrix back in the POST body is wasted work.
    res.status(204).end();
  } catch (error: unknown) {
    console.error('Error submitting scheduling availability:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to submit availability', details: message });
  }
});

// POINTS sends one allocation for the whole vote. The batch replaces the
// voter's budget rows atomically, so a race between two tabs cannot spend the
// same note twice, and the server validates the total (and, for fixed-note
// variations, the exact note counts) instead of trusting per-row values.
app.post('/api/votes/:idOrSlug/responses/budget', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    if (vote.config.mode !== 'POINTS') {
      return res.status(400).json({ error: 'Budget submissions are only available for points votes' });
    }
    if (vote.config.phase !== 'OPEN') {
      return res.status(400).json({ error: 'Vote is not open for responses' });
    }
    const voterToken = req.body?.voterToken;
    if (!isValidVoterToken(voterToken)) {
      return res.status(400).json({ error: 'voterToken is required' });
    }
    // The atomic endpoint replaces the whole ballot, so it honours the ballot
    // lock the same way the comparative and comment paths do. The check is
    // evaluated inside the replacement transaction (see
    // `replaceVoteResponsesForVoter`) so two concurrent first submissions
    // cannot both pass a stale pre-read. It is scoped to active proposals,
    // matching the ballot the voter can actually see: a row left on a proposal
    // deactivated after voting does not strand an otherwise-empty ballot.
    const activeIds = activeProposalIds(vote);
    const parsed = parseBudgetSubmission(
      vote.config,
      activeIds,
      req.body ?? {},
    );
    if (parsed.error) {
      return res.status(400).json({ error: parsed.error });
    }

    const attendeeData = schedulingAttendeeDisplayName(vote, req.body);
    // A budget ballot is one comment per voter, repeated on every row: the
    // batch replaces the whole allocation, so the comment belongs to the batch.
    const comment =
      vote.config.allowFreeText === true && typeof req.body?.comment === 'string'
        ? req.body.comment.trim().slice(0, 2000) || null
        : null;
    // The comment rides on a response row, so an empty allocation would delete
    // every row and silently drop it while still returning success. Reject the
    // combination so the voter is told instead of losing their comment.
    if (comment && Object.keys(parsed.values).length === 0) {
      return res.status(400).json({
        error: 'Add at least one allocation before submitting a comment',
      });
    }

    // Atomic read-modify-write in the DB (one transaction plus a per-voter
    // advisory lock in Postgres); no process-local vote lock is needed and
    // holding one would only serialize unrelated voters.
    const result = await db.replaceVoteResponsesForVoter(
      vote.id,
      voterToken,
      Object.entries(parsed.values).map(([proposalId, value]) => ({
        proposalId,
        value,
        attendeeData,
        comment,
      })),
      activeIds,
      { rejectIfExisting: vote.config.allowVoteChangeUntilClose === false },
    );
    if (result.rejected === 'locked') {
      return res.status(409).json({ error: 'This ballot is locked' });
    }
    if (result.removedIds.length > 0) {
      broadcastVoteResponsesRemovedFromYjs(vote, result.removedIds);
    }
    broadcastVoteResponsesToYjs(vote, result.responses);
    res.status(204).end();
  } catch (error: unknown) {
    console.error('Error submitting budget allocation:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to submit allocation', details: message });
  }
});

// Rename the voter's claimed display name without touching availability,
// RSVP metadata, the removal token, or the original submittedAt. The voter's
// own rows are selected by the withdrawal credential.
app.post('/api/votes/:idOrSlug/identity', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    if (vote.config.phase !== 'OPEN') {
      return res.status(400).json({ error: 'Vote is not open' });
    }
    if (isVoteAnonymous(vote.config)) {
      return res.status(400).json({ error: 'This vote is anonymous' });
    }
    const voterToken = req.body?.voterToken;
    const displayName = normalizeVoterDisplayName(req.body?.displayName);
    if (!isValidVoterToken(voterToken) || !displayName) {
      return res.status(400).json({ error: 'voterToken and displayName are required' });
    }

    // The DB method reads the target rows and rewrites only `attendeeData`
    // inside one transaction that holds the same per-voter lock as the
    // availability batch. A read-modify-write from a pre-lock snapshot could
    // otherwise resurrect a slot a concurrent batch had just withdrawn.
    const updated = await withVoteWriteLock(vote.id, () =>
      db.renameVoteResponsesForVoter(vote.id, voterToken, displayName, {
        // Attendance names live on the RSVP sentinel row; scheduling names live
        // on every slot row. `auto` keeps an RSVP that was already hidden hidden.
        proposalId:
          vote.config.mode === 'ATTENDANCE' ? EVENT_RSVP_PROPOSAL_ID : null,
        visibility: vote.config.mode === 'ATTENDANCE' ? 'auto' : 'hidden',
      }),
    );

    // A comparative ballot's name lives on the ranking submission, not on
    // `voteResponses`, so the rename above matches nothing there. Update the
    // submission directly (and notify the facilitator panel) so a rename after
    // Submit is reflected in the participation view even when the vote locks
    // changes and the voter cannot re-save the ballot.
    if (vote.config.mode === 'COMPARATIVE_PRIORITIZATION') {
      const renamed = await db.renameVoteRankingSubmissionForVoter(
        vote.id,
        voterToken,
        displayName,
      );
      if (renamed) scheduleRankingLiveBroadcast(vote, { resultsChanged: false });
    }

    broadcastVoteResponsesToYjs(vote, updated);
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error updating voter identity:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to update name', details: message });
  }
});

// Moderator repair tools for a scheduling matrix. Participants are addressed
// by the moderator-only digest already present in the authenticated results
// projection, so no voter credential ever reaches the client.
app.patch('/api/votes/:idOrSlug/scheduling-cell', express.json(), async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    if (!(await canModerateVote(req, vote))) {
      return res.status(403).json({ error: 'Moderator access required' });
    }
    if (vote.config.mode !== 'SCHEDULING') {
      return res.status(400).json({ error: 'Not a scheduling vote' });
    }
    if (vote.config.phase === 'FINALIZED') {
      return res.status(400).json({ error: 'This vote is finalized' });
    }
    const participantId = req.body?.participantId;
    const proposalId = req.body?.proposalId;
    if (typeof participantId !== 'string' || participantId.trim() === '') {
      return res.status(400).json({ error: 'participantId is required' });
    }
    if (
      typeof proposalId !== 'string' ||
      !activeSchedulingSlots(vote.proposals).some((slot) => slot.id === proposalId)
    ) {
      return res.status(400).json({ error: 'Unknown scheduling slot' });
    }

    const responses = await db.getVoteResponses(vote.id);
    const target = responses.find(
      (response) => voteParticipantKey(vote.id, response.voterToken) === participantId,
    );
    if (!target) return res.status(404).json({ error: 'Participant not found' });

    const voterToken = target.voterToken;
    const existing =
      responses.find(
        (response) =>
          response.voterToken === voterToken && response.proposalId === proposalId,
      ) ?? null;

    // A null value clears the cell (no answer), which the matrix shows as "–".
    if (req.body?.value === null || req.body?.value === undefined) {
      if (!existing) return res.status(204).end();
      const removedIds = await db.deleteVoteResponse(vote.id, voterToken, proposalId);
      broadcastVoteResponsesRemovedFromYjs(vote, removedIds);
      return res.status(204).end();
    }

    const value = Number(req.body.value);
    const valueError = validateVoteResponseValue(vote, value);
    if (valueError) return res.status(400).json({ error: valueError });

    const response = await db.createVoteResponse(vote.id, {
      voterToken,
      proposalId,
      loopId: null,
      userId: existing?.userId ?? null,
      value,
      comment: existing?.comment,
      attendeeData: existing?.attendeeData,
    });
    broadcastVoteResponseToYjs(vote, response);
    res.json({ response });
  } catch (error: unknown) {
    console.error('Error editing scheduling cell:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to edit availability', details: message });
  }
});

app.delete('/api/votes/:idOrSlug/scheduling-participants/:participantId', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    if (!(await canModerateVote(req, vote))) {
      return res.status(403).json({ error: 'Moderator access required' });
    }
    if (vote.config.mode !== 'SCHEDULING') {
      return res.status(400).json({ error: 'Not a scheduling vote' });
    }
    if (vote.config.phase === 'FINALIZED') {
      return res.status(400).json({ error: 'This vote is finalized' });
    }
    const participantId = req.params.participantId;
    const responses = await db.getVoteResponses(vote.id);
    const target = responses.find(
      (response) => voteParticipantKey(vote.id, response.voterToken) === participantId,
    );
    if (!target) return res.status(404).json({ error: 'Participant not found' });

    const removedIds = await db.deleteVoteResponsesForVoter(vote.id, target.voterToken);
    if (removedIds.length > 0) {
      broadcastVoteResponsesRemovedFromYjs(vote, removedIds);
    }
    res.status(204).end();
  } catch (error: unknown) {
    console.error('Error deleting scheduling participant:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to delete participant', details: message });
  }
});

app.delete('/api/votes/:idOrSlug/responses', async (req: Request, res: Response) => {
  try {
    const { idOrSlug } = req.params;
    const { proposalId, loopId } = req.query;
    // Header-only: the withdrawal credential must not travel in a URL that
    // proxies, access logs and browser history record.
    const voterToken = requestToken(req, 'x-voter-token');
    // The private removal capability must not travel in a URL either.
    const removalToken = req.get('x-removal-token');
    let vote = await db.getVoteById(idOrSlug);
    if (!vote) {
      vote = await db.getVoteBySlug(idOrSlug);
    }
    if (!vote) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    if (vote.config.phase !== 'OPEN') {
      return res.status(400).json({ error: 'Vote is not open for responses' });
    }
    if (pokerEstimateChangesAreFrozen(vote)) {
      return res.status(400).json({
        error: 'This poker round has already been revealed',
      });
    }
    // A participant holding the private RSVP link can withdraw without the
    // withdrawal credential. Only the sentinel row carrying the matching
    // server-issued token may be removed.
    if (
      typeof removalToken === 'string' &&
      removalToken.length > 0 &&
      vote.config.mode === 'ATTENDANCE'
    ) {
      const responses = await db.getVoteResponses(vote.id);
      const row = responses.find(
        (response) =>
          response.proposalId === EVENT_RSVP_PROPOSAL_ID &&
          typeof response.attendeeData?.removalToken === 'string' &&
          timingSafeTokenEqual(response.attendeeData.removalToken, removalToken),
      );
      if (!row) {
        return res.status(404).json({ error: 'Response not found' });
      }
      const deletedResponseIds = await db.deleteVoteResponse(
        vote.id,
        row.voterToken,
        row.proposalId,
        row.loopId,
      );
      broadcastVoteResponsesRemovedFromYjs(vote, deletedResponseIds);
      return res.status(204).send();
    }
    if (typeof voterToken !== 'string') {
      return res.status(400).json({ error: 'voterToken is required' });
    }
    // A locked points ballot cannot be withdrawn either: the submit route
    // refuses a replacement once an active row exists, so allowing the delete
    // would let a voter clear the ballot and submit again. Scope the check to
    // active proposals so a row left on a proposal deactivated after voting
    // (which the submit route no longer counts) does not block cleanup.
    if (
      vote.config.mode === 'POINTS' &&
      vote.config.allowVoteChangeUntilClose === false
    ) {
      const existing = await db.getVoteResponsesForVoter(vote.id, voterToken);
      const activeIds = new Set(activeProposalIds(vote));
      if (
        existing.some(
          (row) => row.proposalId !== null && activeIds.has(row.proposalId),
        )
      ) {
        return res.status(409).json({ error: 'This ballot is locked' });
      }
    }
    const isAttendance = vote.config.mode === 'ATTENDANCE';
    const deletedProposalId = isAttendance
      ? EVENT_RSVP_PROPOSAL_ID
      : typeof proposalId === 'string' ? proposalId : null;
    const deletedLoopId = isAttendance
      ? null
      : typeof loopId === 'string' ? loopId : null;
    const deletedResponseIds = await db.deleteVoteResponse(
      vote.id,
      voterToken,
      deletedProposalId,
      deletedLoopId,
    );
    broadcastVoteResponsesRemovedFromYjs(vote, deletedResponseIds);
    // Only a withdrawal that actually removed a row proves this caller owned a
    // response. A no-op delete with an arbitrary token must not reach the poker
    // state: `handlePokerResponseChange` would otherwise disarm a reveal for a
    // non-participant who merely knows the public vote link.
    if (deletedResponseIds.length > 0) {
      await handlePokerResponseChange(vote, voterToken);
    }
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error deleting vote response:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to withdraw vote', details: message });
  }
});

// Ephemeral in-progress selections (non-comparative modes).
//
// Writes are authenticated by the participant's voter token, exactly like a
// response submit; reads require a moderator session because the payload
// reveals unsubmitted choices and participation. Keeping this in memory (with a
// TTL) means nothing is persisted as a vote and no schema migration is needed.
// Match the scheduling slot cap so a voter who selects every slot of a large
// poll can still publish the same selection as a live draft. A lower cap would
// let the batch submit succeed while the draft write was rejected, leaving the
// moderator's live participation view silently stale.
const MAX_DRAFT_ENTRIES = MAX_SCHEDULING_SLOTS;

app.post('/api/votes/:idOrSlug/drafts', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    if (vote.config.phase !== 'OPEN') {
      return res.status(400).json({ error: 'Vote is not open for drafts' });
    }
    if (vote.config.mode === 'COMPARATIVE_PRIORITIZATION') {
      return res.status(400).json({ error: 'Use the ranking-submissions endpoint for this vote' });
    }

    const { voterToken, values, publisherId } = req.body ?? {};
    if (typeof voterToken !== 'string' || voterToken.length === 0) {
      return res.status(400).json({ error: 'voterToken is required' });
    }
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
      return res.status(400).json({ error: 'values must be an object keyed by proposal id' });
    }
    const entries = Object.entries(values as Record<string, unknown>);
    if (entries.length > MAX_DRAFT_ENTRIES) {
      return res.status(400).json({ error: 'Too many draft entries' });
    }
    // Ignore proposals that no longer exist (a stale client may still hold one)
    // but reject values the submit route would refuse, so a draft can never
    // show a state that could not be submitted.
    const proposalIds = new Set(vote.proposals.map((proposal) => proposal.id));
    const cleanValues: Record<string, number> = {};
    for (const [proposalId, value] of entries) {
      if (!proposalIds.has(proposalId)) continue;
      const valueError = validateVoteResponseValue(vote, value as number);
      if (valueError) {
        return res.status(400).json({ error: valueError });
      }
      cleanValues[proposalId] = value as number;
    }

    if (vote.config.mode === 'POINTS') {
      // The draft channel carries totals only. Reject the ones the budget
      // submit route would refuse so the live moderator matrix never shows an
      // allocation that cannot be saved.
      const draftError = validateBudgetDraftValues(vote.config, cleanValues);
      if (draftError) {
        return res.status(400).json({ error: draftError });
      }
    }

    upsertVoteDraft({
      voteId: vote.id,
      voterAlias: voterAlias(vote.id, voterToken),
      participantKey: voteParticipantKey(vote.id, voterToken),
      values: cleanValues,
      // The draft channel is moderator-only, so a non-anonymous vote can carry
      // the welcome name here before the participant submits.
      displayName: voteResponseCarriesDisplayName(vote.config)
        ? normalizeVoterDisplayName(
            (req.body as { displayName?: unknown } | undefined)?.displayName,
          ) || undefined
        : undefined,
      publisherId: typeof publisherId === 'string' ? publisherId : undefined,
    });
    broadcastVoteDraftRevision(vote);
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error publishing vote draft:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to publish vote draft', details: message });
  }
});

app.delete('/api/votes/:idOrSlug/drafts', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    // Header-only: the voter token is the participant's withdrawal credential,
    // and this DELETE runs on page unload for every participant, so a query
    // token would be written to access/proxy logs.
    const voterToken = requestToken(req, 'x-voter-token');
    const publisherId = req.query.publisherId;
    if (!voterToken) {
      return res.status(400).json({ error: 'voterToken is required' });
    }
    const removed = deleteVoteDraft(
      vote.id,
      voteParticipantKey(vote.id, voterToken),
      typeof publisherId === 'string' ? publisherId : undefined,
    );
    if (removed) broadcastVoteDraftRevision(vote);
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error deleting vote draft:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to delete vote draft', details: message });
  }
});

app.get('/api/votes/:idOrSlug/drafts', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'X-Moderator-Token');
    if (!(await canModerateVote(req, vote))) {
      return res.status(403).json({ error: 'Facilitator access required' });
    }
    // A closed vote must show submitted ballots only, even if a dead tab's
    // draft has not expired yet.
    // A draft written before anonymity was turned on still holds its name until
    // the TTL expires. Never re-expose it, matching the results route: turning
    // anonymity on must not surface names captured while the vote was named.
    const isAnonymous = isVoteAnonymous(vote.config);
    const drafts =
      vote.config.phase === 'OPEN'
        ? listVoteDrafts(vote.id).map((draft) => ({
            voteId: draft.voteId,
            voterAlias: draft.voterAlias,
            participantId: draft.participantId,
            values: draft.values,
            // Moderator-only: names an in-progress scheduling participant.
            displayName: isAnonymous ? undefined : draft.displayName,
            updatedAt: draft.updatedAt,
          }))
        : [];
    res.json({ drafts });
  } catch (error: unknown) {
    console.error('Error fetching vote drafts:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch vote drafts', details: message });
  }
});

// Ephemeral presence: who has the public page open, before touching a ballot.
// The write is authenticated by the voter token; the read needs a moderator
// session because it reveals participation (and, for anonymous votes, that
// someone is taking part at all).
app.post('/api/votes/:idOrSlug/presence', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    if (vote.config.phase !== 'OPEN') {
      return res.status(400).json({ error: 'Vote is not open' });
    }
    const { voterToken } = req.body ?? {};
    if (typeof voterToken !== 'string' || voterToken.length === 0) {
      return res.status(400).json({ error: 'voterToken is required' });
    }
    // Only a non-anonymous vote may name a presence entry. The moderator-only
    // channel can then list a participant who opened the page before casting a
    // ballot by their chosen name instead of the opaque public alias.
    const displayName = isVoteAnonymous(vote.config)
      ? undefined
      : normalizeVoterDisplayName(req.body?.displayName) || undefined;
    touchVotePresence({
      voteId: vote.id,
      voterAlias: voterAlias(vote.id, voterToken),
      participantKey: voteParticipantKey(vote.id, voterToken),
      displayName,
    });
    broadcastVotePresenceRevision(vote);
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error publishing vote presence:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to publish vote presence', details: message });
  }
});

app.get('/api/votes/:idOrSlug/presence', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'X-Moderator-Token');
    if (!(await canModerateVote(req, vote))) {
      return res.status(403).json({ error: 'Facilitator access required' });
    }
    const presence =
      vote.config.phase === 'OPEN' ? listVotePresence(vote.id) : [];
    res.json({ presence });
  } catch (error: unknown) {
    console.error('Error fetching vote presence:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch vote presence', details: message });
  }
});

// Poker planning readiness/reveal. The ready signal is ephemeral and the
// participant set is derived from the same submitted-response identities the
// scheduling tally uses, so no separate participant/role model is introduced.
app.get('/api/votes/:idOrSlug/poker', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    if (vote.config.mode !== 'POKER_PLANNING') {
      return res.status(400).json({ error: 'Not a poker planning vote' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'X-Voter-Token');
    let current = vote;
    if (vote.config.poker?.revealAt) {
      // `revealPokerIfDue` returns the updated vote only when it actually
      // revealed. When the deadline has not arrived yet — the common case on
      // this 2-second poll — nothing was written, so reuse the snapshot this
      // route already loaded instead of re-reading the whole row (which
      // includes proposals) a second and third time per tick.
      current = (await revealPokerIfDue(vote.id)) ?? vote;
    }
    const voterToken = requestToken(req, 'x-voter-token');
    // Resolve the participant set once for this request. The branches below can
    // arm or cancel a reveal, but neither changes who submitted, so re-deriving
    // it for the returned state would only add another response scan per poll.
    const participants = await pokerCachedCompleteParticipantKeys(current);
    let state = await computePokerState(current, voterToken, participants);
    // Cancel a stale arm, but keep participants' ready flags (clearReady: false)
    // so they do not have to re-ready and the round can re-arm as soon as the
    // last estimate lands. The stale-vs-restart-recovery rule is in
    // `pokerArmIsStale` so it cannot drift from the reveal timer's copy.
    if (pokerArmIsStale(state)) {
      current = await cancelPokerReveal(current, { clearReady: false });
      state = { ...state, armedAt: null, revealAt: null };
    }
    if (state.allReady && !state.revealAt && !state.revealedAt) {
      const armed = await armPokerRevealIfReady(current, participants);
      if (armed !== current) {
        const armedPoker = normalizePokerConfig(armed.config.poker);
        state = {
          ...state,
          armedAt: armedPoker.armedAt ?? null,
          revealAt: armedPoker.revealAt ?? null,
          revealedAt: armedPoker.revealedAt ?? null,
        };
      }
    }
    res.json(state);
  } catch (error: unknown) {
    console.error('Error fetching poker state:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch poker state', details: message });
  }
});

app.post('/api/votes/:idOrSlug/poker/ready', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    if (vote.config.mode !== 'POKER_PLANNING') {
      return res.status(400).json({ error: 'Not a poker planning vote' });
    }
    if (vote.config.phase !== 'OPEN') {
      return res.status(400).json({ error: 'Vote is not open' });
    }
    if (vote.config.poker?.revealedAt) {
      return res.status(400).json({ error: 'This round has already been revealed' });
    }
    const voterToken = requestToken(req, 'x-voter-token');
    if (!voterToken) {
      return res.status(400).json({ error: 'voterToken is required' });
    }
    const responses = await db.getVoteResponses(vote.id);
    const participantId = voteParticipantKey(vote.id, voterToken);
    // The participant denominator is exactly the set of complete ballots, so
    // membership in it is the readiness rule. That keeps the gate, the arm
    // decision and the returned state on one source of truth, and it rejects a
    // partial or empty ballot before it can arm a reveal with blank cards.
    const participants = pokerCompleteParticipantKeys(vote, responses);
    if (!participants.has(participantId)) {
      return res.status(400).json({
        error: 'Estimate every proposal before marking ready',
      });
    }
    markPokerReady({ voteId: vote.id, participantId });
    const armed = await armPokerRevealIfReady(vote, participants);
    res.json(await computePokerState(armed, voterToken, participants));
  } catch (error: unknown) {
    console.error('Error marking poker ready:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to mark ready', details: message });
  }
});

app.post('/api/votes/:idOrSlug/poker/cancel', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    if (vote.config.mode !== 'POKER_PLANNING') {
      return res.status(400).json({ error: 'Not a poker planning vote' });
    }
    if (vote.config.phase !== 'OPEN') {
      return res.status(400).json({ error: 'Vote is not open' });
    }
    const voterToken = requestToken(req, 'x-voter-token');
    if (!voterToken) {
      return res.status(400).json({ error: 'voterToken is required' });
    }
    const participants = await pokerCachedCompleteParticipantKeys(vote);
    if (!participants.has(voteParticipantKey(vote.id, voterToken))) {
      return res.status(403).json({ error: 'Only participants can cancel a reveal' });
    }
    // Cancel is a participant withdrawing THEIR readiness during the arming
    // window, not a group-wide reset. Clearing every participant's flag here
    // let any single participant keep the round permanently unarmable, so only
    // the caller is cleared and the now-incomplete set disarms the reveal.
    clearPokerReadyForParticipant(
      vote.id,
      voteParticipantKey(vote.id, voterToken),
    );
    const updated = await cancelPokerReveal(vote, { clearReady: false });
    res.json(await computePokerState(updated, voterToken, participants));
  } catch (error: unknown) {
    console.error('Error cancelling poker reveal:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to cancel reveal', details: message });
  }
});

app.post('/api/votes/:idOrSlug/poker/reveal', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    if (vote.config.mode !== 'POKER_PLANNING') {
      return res.status(400).json({ error: 'Not a poker planning vote' });
    }
    await revealPokerIfDue(vote.id);
    const current = (await db.getVoteById(vote.id)) ?? vote;
    res.json(
      await computePokerState(current, requestToken(req, 'x-voter-token')),
    );
  } catch (error: unknown) {
    console.error('Error revealing poker round:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to reveal round', details: message });
  }
});

app.post('/api/votes/:idOrSlug/poker/reveal-proposal', async (req: Request, res: Response) => {
  // The response depends on the moderator capability and carries the new
  // reveal state, so it must never be reused by a shared cache.
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'X-Moderator-Token');
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    // Only a moderator capability may force an early reveal. Participant
    // anonymity is unchanged: this reveals the estimates, not the voters.
    if (!(await canModerateVote(req, vote))) {
      return res.status(403).json({ error: 'Moderator capability required' });
    }
    if (vote.config.mode !== 'POKER_PLANNING') {
      return res.status(400).json({ error: 'Not a poker planning vote' });
    }
    if (vote.config.phase === 'IDLE') {
      return res.status(400).json({ error: 'Vote has not started' });
    }
    const poker = normalizePokerConfig(vote.config.poker);
    if (poker.revealedAt) {
      return res.status(409).json({ error: 'This round has already been fully revealed' });
    }
    const proposalId =
      typeof req.body?.proposalId === 'string' ? req.body.proposalId : '';

    // Re-read inside the write path so the active-proposal check, the merged
    // list and the guard all describe the same row. A save or a competing
    // reveal that lands after the first read must not be clobbered.
    const fresh = await db.getVoteById(vote.id);
    if (!fresh) return res.status(404).json({ error: 'Vote not found' });
    if (fresh.config.mode !== 'POKER_PLANNING') {
      return res.status(400).json({ error: 'Not a poker planning vote' });
    }
    if (fresh.config.phase === 'IDLE') {
      return res.status(400).json({ error: 'Vote has not started' });
    }
    const freshPoker = normalizePokerConfig(fresh.config.poker);
    if (freshPoker.revealedAt) {
      return res.status(409).json({ error: 'This round has already been fully revealed' });
    }
    const proposal = fresh.proposals.find(
      (candidate) => candidate.id === proposalId && candidate.active,
    );
    if (!proposal) {
      return res.status(400).json({
        error: 'proposalId must reference an active proposal',
      });
    }

    const existingIds = freshPoker.revealedProposalIds ?? [];
    if (existingIds.includes(proposalId)) {
      // Idempotent: the proposition is already visible, and the caller still
      // gets the current projection.
      return res.json(fresh);
    }
    const nextIds =
      normalizeRevealedProposalIds([...existingIds, proposalId]) ?? [];

    const updated = await db.updateVotePokerConfig(
      fresh.id,
      { revealedProposalIds: nextIds },
      {
        phase: fresh.config.phase,
        pokerRevealedAt: freshPoker.revealedAt ?? null,
        pokerRevealAt: freshPoker.revealAt ?? null,
        pokerRevealedProposalIds: pokerRevealedProposalIdsSignature(existingIds),
      },
    );
    if (!updated) {
      // A concurrent reveal, reset or phase change won the compare-and-swap.
      return res.status(409).json({
        error: 'This round has already changed; refresh and try again',
      });
    }
    broadcastVoteToYjs(updated);
    trackPokerValueVisibility(updated);
    res.json(updated);
  } catch (error: unknown) {
    console.error('Error force-revealing poker proposal:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to reveal proposal', details: message });
  }
});

app.post('/api/votes/:idOrSlug/poker/next-round', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.idOrSlug);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    if (vote.config.mode !== 'POKER_PLANNING') {
      return res.status(400).json({ error: 'Not a poker planning vote' });
    }
    if (vote.config.phase !== 'OPEN') {
      return res.status(400).json({ error: 'Vote is not open' });
    }
    if (!vote.config.poker?.revealedAt) {
      return res.status(400).json({ error: 'Reveal the current round first' });
    }
    const voterToken = requestToken(req, 'x-voter-token');
    if (!voterToken) {
      return res.status(400).json({ error: 'voterToken is required' });
    }
    const participants = await pokerCachedCompleteParticipantKeys(vote);
    if (!participants.has(voteParticipantKey(vote.id, voterToken))) {
      return res.status(403).json({ error: 'Only participants can start the next round' });
    }

    const poker = normalizePokerConfig(vote.config.poker);
    // Delete the round's responses and advance to the next round in one
    // transaction. The guard makes that write a compare-and-swap against the
    // round this request read: a duplicate "next round" (two participants both
    // see the revealed round) or a concurrent close/finalize would otherwise
    // delete the estimates already submitted for the new round and reopen a
    // vote that changed underneath the request.
    const updated = await db.resetVoteWithConfig(
      vote.id,
      {
        phase: 'OPEN',
        poker: clearedPokerRound(poker, (poker.round ?? 0) + 1),
      },
      {
        phase: 'OPEN',
        pokerRound: poker.round ?? 0,
        pokerRevealedAt: poker.revealedAt ?? null,
      },
    );
    if (!updated) {
      const stillExists = await db.getVoteById(vote.id);
      return stillExists
        ? res.status(409).json({
            error: 'This round has already changed; refresh and try again',
          })
        : res.status(404).json({ error: 'Vote not found' });
    }

    // The reset removed every response: the next round's participant set is
    // empty, not the set resolved above, so the teardown must invalidate it.
    teardownVoteLiveState(vote);
    broadcastVoteToYjs(updated);
    res.json(await computePokerState(updated, voterToken));
  } catch (error: unknown) {
    console.error('Error starting next poker round:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to start next round', details: message });
  }
});

// Vote results (public)
app.get('/api/votes/:idOrSlug/results', async (req: Request, res: Response) => {
  try {
    const { idOrSlug } = req.params;
    let vote = await db.getVoteById(idOrSlug);
    if (!vote) {
      vote = await db.getVoteBySlug(idOrSlug);
    }
    if (!vote) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    // The body depends on the caller: `X-Moderator-Token` restores private
    // attendee fields and the full tally, and `X-Voter-Token` restores that
    // voter's own pre-reveal poker estimate. A shared cache keyed only on the
    // URL must not reuse one caller's projection for another, so keep it
    // private and keyed by both capabilities. `no-cache` (not `no-store`)
    // still forces revalidation on every poll, letting this endpoint answer an
    // unchanged 5-second poll with a bodiless 304 via its ETag.
    res.setHeader('Cache-Control', 'private, no-cache');
    // Append to the `Vary: Accept-Encoding` compression already set instead of
    // replacing it.
    res.vary('X-Voter-Token');
    res.vary('X-Moderator-Token');
    const responses = await db.getVoteResponses(vote.id);
    const isModerator = await canModerateVote(req, vote);
    // Organizers need the emails and custom-question answers they asked voters
    // for; expose them only to the moderator capability. The private removal
    // token stays stripped on every path, including this one.
    const safeResponses = redactVoteResponsesForVote(vote, responses, {
      keepAttendeePrivateFields: isModerator,
    });
    // The moderator view merges in-progress drafts into these submitted rows.
    // Join on the server's unforgeable, vote-scoped participant digest rather
    // than the short public alias, which a participant can brute-force into a
    // collision and use to impersonate another participant in the live tally.
    // The digest is one-way and only returned to a caller that already holds
    // this vote's moderator capability; the public projection stays alias-only.
    if (isModerator) {
      for (let index = 0; index < safeResponses.length; index++) {
        safeResponses[index].participantId = voteParticipantKey(
          vote.id,
          responses[index].voterToken,
        );
      }
      // Non-attendance names are hidden from the public projection, so only
      // the moderator capability gets them back — and only on a non-anonymous
      // vote. Turning anonymity on after names were submitted must not
      // re-expose them, matching how `redactAttendeeDataForVote` drops the name
      // on every other path. Merge by index to keep the raw name out of every
      // other response path.
      if (voteResponseCarriesDisplayName(vote.config)) {
        for (let index = 0; index < safeResponses.length; index++) {
          const displayName = responses[index]?.attendeeData?.displayName;
          if (!displayName) continue;
          safeResponses[index].attendeeData = {
            ...(safeResponses[index].attendeeData ?? {}),
            displayName,
            visibility: 'hidden',
          };
        }
      }
    }
    // A planning-poker round is a blind simultaneous reveal: the page hides the
    // tally until the round (or a proposition) is revealed, but the projection
    // would otherwise still carry every estimate in the payload. Strip the
    // values from the public read per proposal, keeping the caller's own
    // estimate so a reload can restore their cards. `pokerProposalIsRevealed`
    // is the same per-proposal rule the live Yjs broadcast applies, so the two
    // projections cannot drift.
    if (pokerValuesAreHidden(vote) && !isModerator) {
      const viewerToken = requestToken(req, 'x-voter-token');
      for (let index = 0; index < safeResponses.length; index++) {
        if (viewerToken && responses[index]?.voterToken === viewerToken) continue;
        // Per-proposal blind reveal: only the proposals a moderator force-
        // revealed (or a round-wide reveal) keep their estimate.
        if (pokerProposalIsRevealed(vote, responses[index]?.proposalId)) continue;
        safeResponses[index] = stripPokerValue(safeResponses[index]);
      }
    }
    res.json({ vote, responses: safeResponses, totalVotes: responses.length });
  } catch (error: unknown) {
    console.error('Error fetching vote results:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch results', details: message });
  }
});

// Vote loops (CONSENT_LOOP)
app.get('/api/votes/:id/loops', async (req: Request, res: Response) => {
  try {
    const loops = await db.getVoteLoops(req.params.id);
    res.json(loops);
  } catch (error: unknown) {
    console.error('Error fetching vote loops:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch loops', details: message });
  }
});

app.post('/api/votes/:id/loops', async (req: Request, res: Response) => {
  try {
    const loop = await db.createVoteLoop(req.params.id, req.body);
    res.status(201).json(loop);
  } catch (error: unknown) {
    console.error('Error creating vote loop:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to create loop', details: message });
  }
});

app.post('/api/votes/loops/:loopId/close', async (req: Request, res: Response) => {
  try {
    const loop = await db.closeVoteLoop(req.params.loopId);
    if (!loop) {
      return res.status(404).json({ error: 'Loop not found' });
    }
    res.json(loop);
  } catch (error: unknown) {
    console.error('Error closing vote loop:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to close loop', details: message });
  }
});

app.put('/api/votes/loops/:loopId', async (req: Request, res: Response) => {
  try {
    const loop = await db.updateVoteLoop(req.params.loopId, req.body);
    if (!loop) {
      return res.status(404).json({ error: 'Loop not found' });
    }
    res.json(loop);
  } catch (error: unknown) {
    console.error('Error updating vote loop:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to update loop', details: message });
  }
});

app.post('/api/vote-loops/import', async (req: Request, res: Response) => {
  try {
    const access = await requireAccess(req, res, 'data.import', 'manage');
    if (!access) return;
    const items: VoteLoop[] = req.body;
    await db.importVoteLoops(items);
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error importing vote loops:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to import vote loops', details: message });
  }
});

app.post('/api/vote-responses/import', express.json({ limit: '10mb' }), async (req: Request, res: Response) => {
  try {
    const access = await requireAccess(req, res, 'data.import', 'manage');
    if (!access) return;
    const items: VoteResponseEntity[] = req.body;
    await db.importVoteResponses(items);
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error importing vote responses:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to import vote responses', details: message });
  }
});

app.post('/api/vote-moderators/import', express.json({ limit: '10mb' }), async (req: Request, res: Response) => {
  try {
    const access = await requireAccess(req, res, 'data.import', 'manage');
    if (!access) return;
    const items: VoteModerator[] = req.body;
    await db.importVoteModerators(items);
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error importing vote moderators:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to import vote moderators', details: message });
  }
});

// Vote moderators
app.get('/api/votes/:id/moderators', async (req: Request, res: Response) => {
  try {
    // Moderator rows carry the moderation capability token, and that token
    // alone satisfies `canModerateVote` for close/reveal/draft operations.
    // Require manage on the vote's scope (the same level the POST handler uses
    // to mint a link); a plain `votes:read` holder must never be able to
    // harvest a working moderation credential.
    const access = await requireRequestState(req, res);
    if (!access) return;
    const vote = await findVoteByIdOrSlug(req.params.id);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    if (!access.evaluator.can('votes', 'manage', vote.scopeCircleId ?? access.rootScopeId)) {
      return res.status(403).json({ error: 'Forbidden', resource: 'votes', level: 'manage' });
    }
    const moderators = await db.getVoteModerators(vote.id);
    res.json(moderators);
  } catch (error: unknown) {
    console.error('Error fetching vote moderators:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch moderators', details: message });
  }
});

app.post('/api/votes/:id/moderators', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const vote = await findVoteByIdOrSlug(req.params.id);
    if (!vote) return res.status(404).json({ error: 'Vote not found' });
    // Minting a moderation link is privileged; require manage rights on the
    // vote's scope so an anonymous caller cannot create a token for a vote.
    if (!access.evaluator.can('votes', 'manage', vote.scopeCircleId ?? access.rootScopeId)) {
      return res.status(403).json({ error: 'Forbidden', resource: 'votes', level: 'manage' });
    }
    const body = (req.body ?? {}) as {
      displayName?: unknown;
      email?: unknown;
      addedByUserId?: unknown;
    };
    // `addedByUserId` is audit metadata, not a credential. Older clients (and
    // the one-click share-link UI) do not send it; default to the vote owner
    // instead of passing `undefined` to SQLite.
    const moderator = await db.addVoteModerator(vote.id, {
      displayName:
        typeof body.displayName === 'string' && body.displayName.trim()
          ? body.displayName.trim()
          : 'Moderator link',
      email:
        typeof body.email === 'string' && body.email.trim()
          ? body.email.trim()
          : undefined,
      addedByUserId:
        typeof body.addedByUserId === 'string' && body.addedByUserId.trim()
          ? body.addedByUserId
          : vote.ownerId,
    });
    res.status(201).json(moderator);
  } catch (error: unknown) {
    console.error('Error adding vote moderator:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to add moderator', details: message });
  }
});

app.delete('/api/votes/:id/moderators/:moderatorId', async (req: Request, res: Response) => {
  try {
    const vote = await findVoteByIdOrSlug(req.params.id);
    if (!vote) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    // Revoking a link is a privileged, destructive operation. Require a live
    // moderator capability for this vote (any active link, including the one
    // being revoked) so an unauthenticated caller cannot deactivate links.
    if (!(await canModerateVote(req, vote))) {
      return res.status(403).json({ error: 'Facilitator access required' });
    }
    // Only allow revoking a link that belongs to this vote; moderator ids are
    // otherwise globally addressable.
    const moderators = await db.getVoteModerators(vote.id);
    if (!moderators.some((moderator) => moderator.id === req.params.moderatorId)) {
      return res.status(404).json({ error: 'Moderator not found' });
    }
    await db.revokeVoteModerator(req.params.moderatorId);
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error revoking vote moderator:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to revoke moderator', details: message });
  }
});

app.get('/api/votes/moderate/:token', async (req: Request, res: Response) => {
  try {
    const result = await db.resolveVoteModeratorToken(req.params.token);
    if (!result) {
      return res.status(404).json({ error: 'Invalid moderator token' });
    }
    res.json(result);
  } catch (error: unknown) {
    console.error('Error resolving moderator token:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to resolve moderator token', details: message });
  }
});

// Vote import
app.post('/api/votes/import', express.json({ limit: '10mb' }), async (req: Request, res: Response) => {
  try {
    const access = await requireAccess(req, res, 'data.import', 'manage');
    if (!access) return;
    const items = req.body;
    if (!Array.isArray(items)) {
      return res.status(400).json({ error: 'Expected an array of votes' });
    }
    // An import upserts the entire config, so an imported vote could set
    // `config.poker.revealedAt` (or drop the deck) and unblind a live round:
    // every caller of the results projection then stops stripping estimates,
    // and `trackPokerValueVisibility` would drop the id from the hidden set.
    // The poker round is server-owned, so for an existing poker vote keep the
    // persisted mode, phase, results flag and reveal state instead of the
    // imported snapshot. A vote that does not exist yet is a plain restore and
    // has no live estimates to expose.
    // A restore payload can carry thousands of votes, so resolve the existing
    // rows in one query instead of awaiting a lookup per item. Only the ids the
    // payload names are read, so the cost follows the import size rather than
    // the whole vote table.
    const importIds = Array.from(
      new Set(
        (items as VoteEntity[])
          .map((item) => (item && typeof item.id === 'string' ? item.id : null))
          .filter((id): id is string => id !== null),
      ),
    );
    const votesById = new Map(
      (await db.getVotesByIds(importIds)).map((vote) => [vote.id, vote]),
    );
    const sanitized: VoteEntity[] = [];
    for (const item of items as VoteEntity[]) {
      const existing =
        item && typeof item.id === 'string' ? votesById.get(item.id) : undefined;
      if (existing && existing.config.mode === 'POKER_PLANNING') {
        const itemConfig =
          item?.config && typeof item.config === 'object' ? item.config : null;
        sanitized.push({
          ...item,
          config: {
            ...(itemConfig ?? existing.config),
            mode: existing.config.mode,
            phase: existing.config.phase,
            showResultsBeforeClose: existing.config.showResultsBeforeClose,
            poker: existing.config.poker,
          },
        });
      } else {
        sanitized.push(item);
      }
    }
    await db.importVotes(sanitized);
    for (const item of sanitized) trackPokerValueVisibility(item);
    res.json({ ok: true });
  } catch (error: unknown) {
    console.error('Failed to import votes:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to import votes', details: message });
  }
});

// Vote QR code endpoints
app.get('/api/votes/:slug/qr.svg', async (req: Request, res: Response) => {
  try {
    const vote = await db.getVoteBySlug(req.params.slug);
    if (!vote) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    const url = `${req.protocol}://${req.get('host')}/v/${vote.slug}`;
    const svg = await QRCode.toString(url, { type: 'svg', width: 256, margin: 2 });
    res.setHeader('Content-Type', 'image/svg+xml');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(svg);
  } catch (error: unknown) {
    console.error('Error generating QR SVG:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to generate QR code', details: message });
  }
});

app.get('/api/votes/:slug/qr.png', async (req: Request, res: Response) => {
  try {
    const vote = await db.getVoteBySlug(req.params.slug);
    if (!vote) {
      return res.status(404).json({ error: 'Vote not found' });
    }
    const url = `${req.protocol}://${req.get('host')}/v/${vote.slug}`;
    const png = await QRCode.toBuffer(url, { type: 'png', width: 512, margin: 2 });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(png);
  } catch (error: unknown) {
    console.error('Error generating QR PNG:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to generate QR code', details: message });
  }
});

// Reminders routes
app.get('/api/reminders', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const requested = req.query.user_id as string | undefined;
    if (requested && requested !== access.userId && !access.evaluator.can('users', 'manage', access.rootScopeId)) {
      return res.status(403).json({ error: 'Forbidden', resource: 'self.reminders', level: 'read' });
    }
    const reminders = await db.listReminders(requested ?? access.userId);
    res.json(reminders);
  } catch (error: unknown) {
    console.error('Error fetching reminders:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch reminders', details: message });
  }
});

app.post('/api/reminders', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const reminder = await db.createReminder({ ...req.body, userId: access.userId });
    res.status(201).json(reminder);
  } catch (error: unknown) {
    console.error('Error creating reminder:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to create reminder', details: message });
  }
});

app.get('/api/reminders/:id', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const reminder = await db.getReminderById(req.params.id);
    if (!reminder) {
      return res.status(404).json({ error: 'Reminder not found' });
    }
    if (reminder.userId !== access.userId && !access.evaluator.can('users', 'manage', access.rootScopeId)) {
      return res.status(404).json({ error: 'Reminder not found' });
    }
    res.json(reminder);
  } catch (error: unknown) {
    console.error('Error fetching reminder:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch reminder', details: message });
  }
});

app.patch('/api/reminders/:id', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const reminder = await db.getReminderById(req.params.id);
    if (!reminder) {
      return res.status(404).json({ error: 'Reminder not found' });
    }
    if (reminder.userId !== access.userId && !access.evaluator.can('users', 'manage', access.rootScopeId)) {
      return res.status(404).json({ error: 'Reminder not found' });
    }
    const updated = await db.updateReminder(req.params.id, req.body);
    res.json(updated);
  } catch (error: unknown) {
    console.error('Error updating reminder:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to update reminder', details: message });
  }
});

app.delete('/api/reminders/:id', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const reminder = await db.getReminderById(req.params.id);
    if (!reminder) {
      return res.status(404).json({ error: 'Reminder not found' });
    }
    if (reminder.userId !== access.userId && !access.evaluator.can('users', 'manage', access.rootScopeId)) {
      return res.status(404).json({ error: 'Reminder not found' });
    }
    await db.deleteReminder(req.params.id);
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error deleting reminder:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to delete reminder', details: message });
  }
});

app.delete('/api/reminders/task/:taskId', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    // Scope to the caller's own reminders: a task is shared across users, so an
    // unscoped delete would let one caller wipe everyone's reminders for it.
    const scopeToUser = access.evaluator.can('users', 'manage', access.rootScopeId) ? undefined : access.userId;
    await db.deleteRemindersByTaskId(req.params.taskId, scopeToUser);
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error deleting reminders by task ID:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to delete reminders', details: message });
  }
});

app.post('/api/reminders/clear', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    await db.clearAllReminders(access.userId);
    res.json({ success: true });
  } catch (error: unknown) {
    console.error('Error clearing reminders:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to clear reminders', details: message });
  }
});

app.post('/api/reminders/import', express.json({ limit: '10mb' }), async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const reminders = req.body;
    if (!Array.isArray(reminders)) {
      return res.status(400).json({ error: 'Expected an array of reminders' });
    }
    // Force ownership to the caller; an import must not write another user's
    // reminders (or reassign an existing reminder away from its owner).
    const result = await db.importReminders(
      (reminders as Array<Partial<ReminderEntity>>).map((reminder) => ({ ...reminder, userId: access.userId }) as ReminderEntity),
    );
    res.json({ ok: true, droppedReminderTaskLinks: result.droppedReminderTaskLinks });
  } catch (error: unknown) {
    console.error('Failed to import reminders:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to import reminders', details: message });
  }
});

// Pomodoro session routes
app.get('/api/pomodoro-sessions', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const requested = req.query.userId as string | undefined;
    if (requested && requested !== access.userId && !access.evaluator.can('users', 'manage', access.rootScopeId)) {
      return res.status(403).json({ error: 'Forbidden', resource: 'self.pomodoro', level: 'read' });
    }
    const since = req.query.since ? Number(req.query.since) : undefined;
    const sessions = await db.listPomodoroSessions(requested ?? access.userId, since);
    res.json({ data: sessions });
  } catch (error: unknown) {
    console.error('Error fetching pomodoro sessions:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to fetch pomodoro sessions', details: message });
  }
});

app.post('/api/pomodoro-sessions', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    // Force ownership to the caller. A supplied `id` may belong to another user;
    // the id-keyed upsert only updates rows already owned by the caller, so this
    // cannot reassign (take over) someone else's session.
    const session = await db.createPomodoroSession({ ...req.body, userId: access.userId });
    res.status(201).json(session);
  } catch (error: unknown) {
    console.error('Error creating pomodoro session:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to create pomodoro session', details: message });
  }
});

app.post('/api/pomodoro-sessions/import', express.json({ limit: '10mb' }), async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    const sessions = req.body;
    if (!Array.isArray(sessions)) {
      return res.status(400).json({ error: 'Expected an array of pomodoro sessions' });
    }
    // Force ownership to the caller: an import must not write (or reassign)
    // another user's focus sessions. The export path only ever includes the
    // caller's sessions, so a restore stays consistent.
    await db.importPomodoroSessions(
      (sessions as Array<Partial<PomodoroSession>>).map(
        (session) => ({ ...session, userId: access.userId }) as PomodoroSession,
      ),
    );
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error importing pomodoro sessions:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to import pomodoro sessions', details: message });
  }
});

app.delete('/api/pomodoro-sessions/:id', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    // A non-manager may only delete their own sessions. Delete scoped to
    // (id, userId) in one statement instead of loading the caller's entire focus
    // history just to find one id; the affected-row count doubles as the
    // ownership check and avoids a full scan that grows without bound.
    if (!access.evaluator.can('users', 'manage', access.rootScopeId)) {
      const deleted = await db.deletePomodoroSession(req.params.id, access.userId);
      if (!deleted) {
        return res.status(403).json({ error: 'Forbidden', resource: 'self.pomodoro', level: 'write' });
      }
      res.status(204).send();
      return;
    }
    await db.deletePomodoroSession(req.params.id);
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error deleting pomodoro session:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to delete pomodoro session', details: message });
  }
});

app.post('/api/pomodoro-sessions/clear', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    // Only a user manager may wipe every user's sessions; everyone else clears
    // just their own focus history.
    if (access.evaluator.can('users', 'manage', access.rootScopeId)) {
      await db.clearAllPomodoroSessions();
    } else {
      await db.deletePomodoroSessionsByUser(access.userId);
    }
    res.json({ success: true });
  } catch (error: unknown) {
    console.error('Error clearing pomodoro sessions:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to clear pomodoro sessions', details: message });
  }
});

app.delete('/api/pomodoro-sessions/user/:userId', async (req: Request, res: Response) => {
  try {
    const access = await requireRequestState(req, res);
    if (!access) return;
    if (
      req.params.userId !== access.userId &&
      !access.evaluator.can('users', 'manage', access.rootScopeId)
    ) {
      return res.status(403).json({ error: 'Forbidden', resource: 'users', level: 'manage' });
    }
    await db.deletePomodoroSessionsByUser(req.params.userId);
    res.status(204).send();
  } catch (error: unknown) {
    console.error('Error deleting pomodoro sessions by user:', error);
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Failed to delete pomodoro sessions for user', details: message });
  }
});

// Error handling middleware
setupTelemetryErrorHandler(app);
app.use((error: Error, req: Request, res: Response, next: NextFunction) => {
  console.error('Unhandled error:', error);
  res.status(500).json({ error: 'Internal server error' });
});

// 404 handler - serve index.html for client-side routing in production
app.use('*', async (req: Request, res: Response) => {
  if (process.env.NODE_ENV === 'production') {
    const path = await import('path');
    const { fileURLToPath } = await import('url');
    const __filename = fileURLToPath(import.meta.url);
    const __dirname = path.dirname(__filename);
    const indexPath = path.resolve(__dirname, '../../index.html');

    // Only serve index.html for routes that match the base URL
    const baseUrl = process.env.VITE_BASE_URL || '/';

    // Never fall back to index.html for files that must exist as real assets.
    // After a redeploy, stale clients request old hashed chunks; serving HTML
    // here makes dynamic imports fail with a cryptic module-load TypeError
    // (and blank screen) instead of a clean 404 the SPA can recover from.
    const isAssetPath =
      req.originalUrl.startsWith('/assets/') ||
      req.originalUrl.includes('/assets/') ||
      /\.(js|mjs|css|json|map|wasm|woff2?|ttf|png|jpe?g|svg|gif|webp|ico|mp3|ogg|wav)$/.test(
        req.originalUrl.split('?')[0]
      );

    if (isAssetPath) {
      res.status(404).json({ error: 'Asset not found (stale build?)' });
      return;
    }

    if (req.originalUrl.startsWith(baseUrl)) {
      // Prevent stale index.html (and thus stale hashed chunk references) being cached
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(indexPath);
    } else {
      res.status(404).json({ error: 'Route not found' });
    }
  } else {
    res.status(404).json({ error: 'Route not found' });
  }
});
// Live handles so a signal can stop accepting traffic and drain before the DB
// pool is closed. They stay null until `startServer` reaches `listen`, which
// also makes a signal during startup a no-op for the network side.
const SHUTDOWN_TIMEOUT_MS = 10_000;
let httpServer: ReturnType<typeof app.listen> | null = null;
let wsServer: WebSocketServer | null = null;
let shuttingDown = false;

// Slow-consumer guard for collaboration WebSockets. A client whose outbound
// queue grows beyond this threshold is terminated instead of letting y-websocket
// buffer updates indefinitely in memory (the Node analogue of evicting a
// backpressured client). Set to 0 to disable.
const WS_SLOW_CLIENT_BUFFER_BYTES = Math.max(
  0,
  Number.parseInt(process.env.P3FO_WS_MAX_BUFFERED_BYTES || '8388608', 10) || 0,
);
const WS_BACKPRESSURE_CHECK_MS = 5000;
const WS_OPEN = 1;
// Awareness is peer-controlled; cap each awareness frame so a single client
// cannot force the server and every viewer to retain an unbounded payload.
// Matches the client-side 512 KiB logo bound plus JSON/awareness overhead.
const MAX_AWARENESS_MESSAGE_BYTES = 1024 * 1024;
// Bound the transport itself so an oversized frame is rejected by `ws` before
// it is buffered in memory. Sync updates may carry a whole board, so this is
// larger than the awareness cap; override with P3FO_WS_MAX_PAYLOAD_BYTES.
const WS_MAX_PAYLOAD_BYTES = Math.max(
  MAX_AWARENESS_MESSAGE_BYTES,
  Number.parseInt(process.env.P3FO_WS_MAX_PAYLOAD_BYTES || '', 10) ||
    16 * 1024 * 1024,
);

/**
 * Stop accepting new HTTP connections and drain in-flight requests, but never
 * wait longer than `SHUTDOWN_TIMEOUT_MS`. Idle keep-alive sockets are closed
 * immediately so they cannot keep the listener open; only a request that is
 * genuinely still running reaches the forced close.
 */
async function closeHttpServer(
  server: ReturnType<typeof app.listen>,
): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      server.closeAllConnections?.();
      resolve();
    }, SHUTDOWN_TIMEOUT_MS);
    timer.unref?.();
    server.close(() => {
      clearTimeout(timer);
      resolve();
    });
    server.closeIdleConnections?.();
  });
}

/** Terminate live WebSocket clients, then close the WS server, bounded. */
async function closeWsServer(wss: WebSocketServer): Promise<void> {
  for (const client of wss.clients) {
    try {
      client.terminate();
    } catch {
      // Already closing; nothing left to clean up.
    }
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, SHUTDOWN_TIMEOUT_MS);
    timer.unref?.();
    wss.close(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Reject a WebSocket upgrade whose Origin is present and is neither the public
 * origin nor an explicitly allowed CORS origin. WebSocket upgrades authenticate
 * from the session cookie and would otherwise be reachable from a sibling origin
 * that still receives SameSite=Lax cookies (cross-site WebSocket hijacking).
 * Non-browser clients send no Origin header and are allowed.
 *
 * The origin test itself is shared with the REST CSRF middleware via
 * `isTrustedOrigin` so the two paths cannot accept different origins.
 */
function isAllowedUpgradeOrigin(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;
  return isTrustedOrigin(origin, {
    host: request.headers.host,
    forwardedHost: request.headers['x-forwarded-host'],
    forwardedProto: request.headers['x-forwarded-proto'],
    encrypted: Boolean((request.socket as { encrypted?: boolean }).encrypted),
  });
}

// Initialize database and start server
async function startServer() {
  try {
    // Fail closed before touching the database: a production misconfiguration
    // must not silently serve the unauthenticated dev identity path.
    assertAuthConfiguration();
    if (demoOpenOwner()) {
      console.warn(
        '[access] P3FO_DEMO_OPEN_OWNER=true: every trusted identity is treated as Owner. ' +
          'This is a demo/kiosk switch and must never be enabled on a public workspace.',
      );
    }
    await initializeDb();
    // Serialize the root check-and-create across replicas. Without a lock every
    // replica in a rolling deploy can see no organization root and create one;
    // the smallest-id pick plus best-effort cleanup is not atomic, so a failed
    // cleanup can leave a duplicate root. A DB advisory lock makes the whole
    // bootstrap critical section single-writer across replicas.
    const root = await ensureWorkspaceRoot(db);
    const rootScopeId = root.id;
    // A poker reveal deadline persists on the vote, but its timer and readiness
    // set do not, so re-arm any armed round before serving traffic.
    await recoverPokerReveals();
    // The shared Yjs response map is unauthenticated, so the blind-reveal scrub
    // must know which persisted rounds are still hidden before it accepts rows.
    // A failure here only disables that extra enforcement (logged), it does not
    // prevent the server from serving traffic.
    try {
      for (const vote of await db.getUnrevealedPokerVoteStates()) {
        // Seeds both the blind vote-id set and the per-proposal allow-list so a
        // restart cannot make a force-revealed proposal's live tally stay
        // hidden until the next write.
        trackPokerValueVisibility(vote);
      }
    } catch (error: unknown) {
      console.error('Failed to load poker blind-reveal state:', error);
    }
    // Vote rooms are created on demand per circle (and per public slug), so the
    // legacy live-map purge and token scrub are attached to each room when it is
    // first opened (see ensureVoteRoomSanitizers in the WebSocket handler).
    // Ephemeral live stores prune on write, but a vote nobody writes to or
    // moderates again would keep its expired drafts/presence for the life of the
    // process. Sweep on a timer so the TTL holds even then.
    setInterval(() => {
      sweepExpiredVoteDrafts();
      sweepExpiredVotePresence();
      sweepExpiredPokerReady();
      sweepPokerParticipantCache();
      sweepIdleCollabDocs();
      void db
        .deleteExpiredSessions(new Date().toISOString())
        .catch((error: unknown) => {
          // The timer callback runs detached from any request, and the process
          // has no global unhandledRejection guard, so a transient DB error here
          // would otherwise terminate the server. Log and retry next tick.
          console.error('Failed to prune expired sessions:', error);
        });
    }, 5 * 60 * 1000);
    startSprintScheduler(db, broadcastTaskToYjs);

    // Check if tasks exist, if not, the frontend will call the init-defaults endpoint
    const tasksResult = await db.getTasks();
    if (tasksResult.total === 0) {
      console.log('No tasks found in the database. Frontend will initialize default tasks.');
    }

    const server = app.listen(PORT, () => {
      console.log(`P3FO Server listening on port ${PORT}`);
      console.log(`Database client: ${DB_CLIENT}`);
      if (DB_CLIENT === 'sqlite') {
        console.log(`SQLite file: ${DB_SQLITE_FILE}`);
      } else if (DB_CLIENT === 'pg' && DB_URL) {
        console.log(`PostgreSQL URL: ${DB_URL.replace(/\/\/[^@]*@/, '//***@')}`); // Mask credentials
      }
    });
    httpServer = server;

    // Build the large-table scope indexes after listening. A CONCURRENTLY build
    // does not block writes, but on a large historical table it can outlast the
    // orchestrator's startup grace; running it in the background keeps readiness
    // independent of the index build. Unique board indexes (needed by ON CONFLICT)
    // are already built in initialize().
    void (async () => {
      try {
        await db.ensureScopeIndexes?.();
      } catch (error: unknown) {
        console.error('Failed to build large-table scope indexes in background:', error);
      }

      try {
        await auditAutoProvisionedRootMemberGrants(rootScopeId);
      } catch (error) {
        console.error('Failed to audit auto-provisioned root Member grants:', error);
      }
      if (strictProvisioning()) {
        // Older replicas can still write root Member grants during a rolling
        // deploy/rollback window after this replica's boot audit, so keep
        // re-checking while the gate is enabled.
        const auditTimer = setInterval(() => {
          void auditAutoProvisionedRootMemberGrants(rootScopeId).catch((error: unknown) => {
            console.error('Failed to audit auto-provisioned root Member grants:', error);
          });
        }, 5 * 60 * 1000);
        auditTimer.unref?.();
      }
    })();

    // Attach WebSocket server
    const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD_BYTES });
    wsServer = wss;

    server.on('upgrade', async (request, socket, head) => {
      const rawDocName = request.url?.slice(1).split('?')[0] || 'default-doc';
      const docName = rawDocName.startsWith('ws/') ? rawDocName.slice(3) : rawDocName;
      const parsed = parseRoomName(docName);
      // Mirror the REST CSRF origin guard (OIDC cookie sessions only) so a
      // sibling origin that still receives SameSite=Lax cookies cannot open an
      // authenticated WebSocket. Auth-disabled/dev mode has no cookie to steal.
      if (authMode() === 'oidc' && !isAllowedUpgradeOrigin(request)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      const req = request as typeof request & {
        p3foCanWrite?: boolean;
        p3foAllowAwareness?: boolean;
        p3foRoomScopeId?: string;
        p3foRootScopeId?: string;
      };
      if (!parsed) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }
      if (parsed.kind === 'public-vote') {
        // Public vote rooms are intentionally unauthenticated and read-only.
        req.p3foCanWrite = false;
        wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request));
        return;
      }
      try {
        const auth = await resolveAuthFromCookieHeader(db, request.headers.cookie);
        if (!auth) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        const state = await loadAccessStateCached(auth.userId);
        if (parsed.kind === 'presence') {
          // The presence room carries no resource data maps and no row content,
          // only awareness. Circle rich-text fragments now live in the circle's
          // own `:circles` room so they are authorized on that circle. Any member
          // that can see the scope may join; it stays read-only unless they can
          // write circle content. App settings and the CLEAR_ALL control channel
          // live in their own root rooms (see below), so a circle editor can no
          // longer inject a global command here.
          // The legacy `p3fo-room` grace path resolves to the literal scope
          // `root`; map it to the workspace's real root id when that differs so
          // pre-split clients are not rejected during a rolling deploy.
          const scopeId = normalizeScopeSentinel(parsed.scopeId, state.rootScopeId);
          if (!state.evaluator.can('circles', 'read', scopeId)) {
            socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
            socket.destroy();
            return;
          }
          // Presence is awareness-only: the room carries no resource maps, so
          // any scope reader may publish presence even without `circles:write`.
          // Coupling awareness to circle-content editing silently broke live
          // cursors/tracking for Members, Managers and Viewers (who only have
          // `circles:read`). Rich text now lives in the circle's `:circles`
          // room, so this grants no content write.
          req.p3foCanWrite = state.evaluator.can('circles', 'write', scopeId);
          req.p3foAllowAwareness = true;
          wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request));
          return;
        }

        // Per-resource room: authorise this connection on that resource only.
        const meta = parsed.meta;
        const resource = meta.resource as AccessResource;
        // A pre-migration row still lives in the literal `p3fo-root:<resource>`
        // room, but no grant targets the sentinel. Authorize it as the real root
        // scope (matching the presence branch) so root viewers do not loop on a
        // 403 reconnect while legacy data is still served.
        const legacyRootScope = normalizeScopeSentinel(parsed.scopeId, state.rootScopeId);
        const permissionScope = meta.scope === 'root' ? state.rootScopeId : legacyRootScope;
        // Workspace config and the global control channel are readable by every
        // signed-in user so all clients receive settings and CLEAR_ALL; their
        // writes are gated separately below.
        const readLevel = meta.readLevel ?? 'read';
        if (!meta.readAuthenticated && !state.evaluator.can(resource, readLevel, permissionScope)) {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }
        const writeGate = meta.write ?? { resource: meta.resource, level: 'write' as AccessLevel };
        req.p3foCanWrite = state.evaluator.can(
          writeGate.resource as AccessResource,
          writeGate.level as AccessLevel,
          permissionScope,
        );
        // Carried to the connection handler so it can attach the row-scope
        // sanitizer: incoming Yjs updates are not per-row authorized, so a
        // writable member could otherwise relabel a row with another scope.
        req.p3foRoomScopeId = legacyRootScope;
        req.p3foRootScopeId = state.rootScopeId;
        wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request));
      } catch (error) {
        console.error('WebSocket auth failed:', error);
        socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
        socket.destroy();
      }
    });

    wss.on('connection', (ws, req) => {
      const rawDocName = req.url?.slice(1).split('?')[0] || 'default-doc';
      const docName = rawDocName.startsWith('ws/') ? rawDocName.slice(3) : rawDocName;
      const parsed = parseRoomName(docName);
      const wsAuth = req as typeof req & {
        p3foCanWrite?: boolean;
        p3foAllowAwareness?: boolean;
      };
      const canWrite = wsAuth.p3foCanWrite !== false;
      const allowAwareness = wsAuth.p3foAllowAwareness === true;
      const originalEmit = ws.emit.bind(ws);
      let boundAwarenessClientId: number | null = null;
      ws.emit = ((event: string | symbol, ...args: unknown[]) => {
        if (event === 'message') {
          const raw = args[0];
          // `setupWSConnection` sets `ws.binaryType = 'arraybuffer'` after this
          // override is installed, so binary frames arrive as an ArrayBuffer
          // (not a Uint8Array). Normalize every binary payload before
          // inspecting it, otherwise the `instanceof Uint8Array` check is
          // always false and the read-only gate silently forwards updates.
          let data: Uint8Array | null = null;
          if (raw instanceof Uint8Array) {
            data = raw;
          } else if (raw instanceof ArrayBuffer) {
            data = new Uint8Array(raw);
          } else if (ArrayBuffer.isView(raw)) {
            data = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
          }
          // Awareness is peer-controlled: bound each frame, require it to
          // carry exactly one client id, and bind that id to this connection
          // so a peer cannot accumulate unbounded presence state through
          // repeated or spoofed client ids.
          if (data && data[0] === 1) {
            if (data.length > MAX_AWARENESS_MESSAGE_BYTES) return false;
            const update = parseSingleClientAwarenessFrame(data);
            if (!update) return false;
            if (boundAwarenessClientId === null) {
              boundAwarenessClientId = update.clientId;
            } else if (update.clientId !== boundAwarenessClientId) {
              return false;
            }
          }
          // Allow sync step 1 ([0,0], a read request that asks the server for
          // the current document state). Block everything else that can
          // mutate shared state: sync step 2 and sync updates ([0,1]/[0,2])
          // carry Yjs updates, and awareness messages ([1,...]) write
          // presence state. Presence rooms opt awareness back in
          // (`p3foAllowAwareness`): the room carries no resource maps, so a
          // scope reader may publish awareness without a content write.
          if (!canWrite && data && data.length >= 2) {
            if (data[0] === 0 && data[1] !== 0) return false;
            if (data[0] === 1 && !allowAwareness) return false;
          }
        }
        return originalEmit(event, ...args);
      }) as typeof ws.emit;

      // Vote rooms (circle-scoped and public) keep the blind-reveal and
      // legacy-token scrubs. Attach them before the client's first sync so the
      // very first update is already redacted.
      if (parsed?.kind === 'public-vote') {
        ensureVoteRoomSanitizers(docName);
      } else if (parsed?.kind === 'resource' && parsed.meta.resource === 'votes') {
        ensureVoteRoomSanitizers(docName);
      } else if (parsed?.kind === 'resource' && parsed.resource === 'userSettings') {
        ensureUserSettingsSanitizer(docName);
      }

      // Reject rows whose own scope does not match this room, so a writable
      // member cannot fan another scope's data out through this room.
      if (parsed?.kind === 'resource') {
        const roomReq = req as typeof req & {
          p3foRoomScopeId?: string;
          p3foRootScopeId?: string;
        };
        if (roomReq.p3foRoomScopeId && roomReq.p3foRootScopeId) {
          ensureRoomScopeSanitizer(
            docName,
            roomReq.p3foRoomScopeId,
            roomReq.p3foRootScopeId,
            parsed.resource,
          );
          // Vote-derived maps carry only a vote id, so their scope has to be
          // resolved against the persisted vote rather than read off the row.
          if (parsed.resource === 'votes') {
            ensureVoteSubMapScopeSanitizer(
              docName,
              roomReq.p3foRoomScopeId,
              roomReq.p3foRootScopeId,
            );
          }
        }
      }

      setupWSConnection(ws, req, { docName });

      if (WS_SLOW_CLIENT_BUFFER_BYTES > 0) {
        const backpressureTimer = setInterval(() => {
          if (ws.readyState === WS_OPEN && ws.bufferedAmount > WS_SLOW_CLIENT_BUFFER_BYTES) {
            console.warn(
              `Terminating slow WebSocket client on ${docName}: ${ws.bufferedAmount} buffered bytes`,
            );
            ws.terminate();
          }
        }, WS_BACKPRESSURE_CHECK_MS);
        backpressureTimer.unref?.();
        ws.once('close', () => clearInterval(backpressureTimer));
      }
    });

  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

// Graceful shutdown for both interactive stops (SIGINT) and orchestrator
// deploys (SIGTERM). The listener must stop accepting traffic and drain before
// the pool is closed: closing the DB first cut in-flight requests off (the
// SQLite client closes synchronously) or made them fail against an ended pool
// (Postgres). A skipped handler leaves connections to be killed without
// closing the DB.
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down gracefully...`);
  const server = httpServer;
  const wss = wsServer;
  try {
    await Promise.all([
      server ? closeHttpServer(server) : Promise.resolve(),
      wss ? closeWsServer(wss) : Promise.resolve(),
    ]);
  } catch (error: unknown) {
    console.error('Error while draining connections:', error);
  }
  try {
    if (db && db.close) {
      await db.close();
    }
  } catch (error: unknown) {
    console.error('Error while closing the database:', error);
  }
  await flushTelemetry();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

startServer();