import {
  type SprintDrivingMetrics,
  type SprintEntity,
  type SprintSnapshot,
  type SprintStateEntity,
  type SprintWellbeingAggregate,
} from '../../src/lib/sprint-types.js';

/**
 * The server-owned artifacts of a closed sprint: the Driving Metrics record and
 * the burndown/curation snapshot. They are produced only by the server on close.
 */
export interface SprintServerArtifacts {
  drivingMetrics?: SprintDrivingMetrics;
  snapshot?: SprintSnapshot;
}

/** Artifact map keyed by sprint id, persisted in its own column. */
export type SprintArtifactsMap = Record<string, SprintServerArtifacts>;

/**
 * Enforce the immutability of server-computed sprint artifacts on
 * client-driven writes.
 *
 * `drivingMetrics` (the close-time Driving Metrics record) and `snapshot` (the
 * burndown/curation artifact) are produced only by the server's close and
 * scheduler paths, which write through `compareAndUpdateSprintState`. The SPA
 * persists the whole per-scope sprint document, including a redacted copy of
 * `drivingMetrics` for readers without root `metrics:read`, and a stale or
 * downgraded client can send a document that omits or weakens them.
 *
 * Rules:
 * - Incoming artifacts are never adopted here. A client write can neither create
 *   nor weaken a server-owned artifact; only the stored record is authoritative.
 *   This includes WHO-5 and its response count: they are captured once at close
 *   and are immutable afterwards, so a sprint manager cannot forge the metric or
 *   inject a non-numeric value that would later crash every reader. Late survey
 *   responses are surfaced through the separate live well-being endpoint instead
 *   of rewriting the historical record.
 *   (The server's own first capture lands through `compareAndUpdateSprintState`,
 *   which does not call this merge.)
 *
 * Artifacts are additionally mirrored into the `serverArtifacts` column so a
 * replica still running pre-fix code — whose full-document write overwrites
 * `data` verbatim — cannot erase them during a rolling deploy. See
 * `applyStoredSprintArtifacts`.
 *
 * `retro.wellbeing` is the team WHO-5 aggregate shown as the snapshot/history
 * fallback. It is not one of the mirrored artifacts (`retro` is client-editable
 * narrative), but the aggregate itself is server-computed, so a malformed value
 * is discarded here rather than persisted: without this a sprint manager could
 * store a non-numeric score (which crashes every reader's formatter) or a count
 * below one. A valid stored aggregate is retained so a client cannot silently
 * erase it.
 */
export function mergeServerOwnedSprintArtifacts(
  incoming: SprintStateEntity,
  stored: SprintStateEntity | null,
): SprintStateEntity {
  const storedById = new Map((stored?.sprints ?? []).map((sprint) => [sprint.id, sprint]));
  return {
    ...incoming,
    sprints: incoming.sprints.map((sprint) => {
      // Strip the incoming copy first so a client cannot forge artifacts for a
      // sprint the server has not captured (or erase the stored ones).
      const base = stripArtifactsFromSprint(sprint);
      const existing = storedById.get(sprint.id);
      // Sanitize the WHO-5 aggregate whether or not the sprint has stored
      // artifacts: a forged or malformed value is dropped and a valid stored one
      // is kept.
      const cleaned = withSanitizedWellbeing(base, existing?.retro?.wellbeing);
      if (!existing) return cleaned;

      // The stored record is copied verbatim. In particular the client-supplied
      // `who5`/`who5Count` is never read: WHO-5 is captured once by the server on
      // close and stays immutable, so it cannot be forged or corrupted by a
      // sprint manager who round-trips the document.
      return {
        ...cleaned,
        ...(existing.drivingMetrics ? { drivingMetrics: existing.drivingMetrics } : {}),
        ...(existing.snapshot ? { snapshot: existing.snapshot } : {}),
      };
    }),
  };
}

/**
 * Keep only a well-formed WHO-5 aggregate on the retro. The aggregate is
 * produced by the server, so a stored value is authoritative and an invalid
 * incoming one is replaced by it (or removed when there is no valid stored
 * value). This blocks the non-numeric-score crash and count-below-one forgeries
 * a sprint manager could otherwise persist.
 */
function withSanitizedWellbeing(
  sprint: SprintEntity,
  storedWellbeing: unknown,
): SprintEntity {
  if (!sprint.retro) return sprint;
  const incoming = validWellbeing(sprint.retro.wellbeing);
  const stored = validWellbeing(storedWellbeing);
  const wellbeing = incoming ?? stored;
  const retro = { ...sprint.retro };
  if (wellbeing) {
    retro.wellbeing = wellbeing;
  } else {
    delete retro.wellbeing;
  }
  return { ...sprint, retro };
}

function validWellbeing(value: unknown): SprintWellbeingAggregate | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Record<string, unknown>;
  const { score, count, meanRaw, updatedAt } = candidate;
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100) {
    return undefined;
  }
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) {
    return undefined;
  }
  if (typeof meanRaw !== 'number' || !Number.isFinite(meanRaw)) return undefined;
  if (typeof updatedAt !== 'string') return undefined;
  return { count, meanRaw, score, updatedAt };
}

function stripArtifactsFromSprint(sprint: SprintEntity): SprintEntity {
  if (!sprint.drivingMetrics && !sprint.snapshot) return sprint;
  const { drivingMetrics: _drivingMetrics, snapshot: _snapshot, ...rest } = sprint;
  return rest;
}

/**
 * The artifact map to mirror into the `serverArtifacts` column. Only sprints
 * that actually carry an artifact get an entry so a read can fall back to the
 * document for sprints a pre-column writer captured.
 */
export function collectSprintArtifacts(state: SprintStateEntity): SprintArtifactsMap {
  const artifacts: SprintArtifactsMap = {};
  for (const sprint of state.sprints) {
    if (!sprint.drivingMetrics && !sprint.snapshot) continue;
    artifacts[sprint.id] = {
      ...(sprint.drivingMetrics ? { drivingMetrics: sprint.drivingMetrics } : {}),
      ...(sprint.snapshot ? { snapshot: sprint.snapshot } : {}),
    };
  }
  return artifacts;
}

/**
 * Overlay the mirrored artifacts onto a document read from `data`. The column
 * is authoritative for the sprints it has an entry for; sprints it does not
 * cover fall back to the document, which keeps artifacts captured by a
 * pre-column replica visible until the next write mirrors them.
 */
export function applyStoredSprintArtifacts(
  state: SprintStateEntity,
  stored: SprintArtifactsMap | null | undefined,
): SprintStateEntity {
  if (!stored) return state;
  const ids = Object.keys(stored);
  if (ids.length === 0) return state;
  return {
    ...state,
    sprints: state.sprints.map((sprint) => {
      const artifacts = stored[sprint.id];
      if (!artifacts) return sprint;
      // The column is authoritative for a covered sprint: an absent field is
      // genuinely absent, so a forged or stale copy in `data` cannot survive.
      return {
        ...sprint,
        drivingMetrics: artifacts.drivingMetrics,
        snapshot: artifacts.snapshot,
      };
    }),
  };
}

/** Parse the `serverArtifacts` column value (JSONB object, TEXT, or null). */
export function parseSprintArtifacts(raw: unknown): SprintArtifactsMap | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === 'object' ? (parsed as SprintArtifactsMap) : null;
    } catch {
      return null;
    }
  }
  return typeof raw === 'object' ? (raw as SprintArtifactsMap) : null;
}
