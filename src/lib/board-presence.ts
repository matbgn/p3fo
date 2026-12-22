export interface BoardPresenceParticipant {
  clientId: number;
  userId?: string;
  name: string;
  logo?: string;
  color: string;
  isSelf: boolean;
  isActive: boolean;
}

export interface AwarenessLikeState {
  user?: { name?: string; color?: string; userId?: string; logo?: string };
  board?: string | null;
}

export const PRESENCE_ACTIVE_WINDOW_MS = 5 * 60 * 1000;

/**
 * Awareness state is peer-controlled and broadcast to every reader of the
 * scope, so bound every field before it is stored, hashed, or rendered. The
 * logo limit is generous for an avatar data URL while preventing a single peer
 * from forcing every viewer to parse/retain an arbitrarily large payload.
 */
export const MAX_PRESENCE_LOGO_LENGTH = 512 * 1024;
export const MAX_PRESENCE_NAME_LENGTH = 120;
export const MAX_PRESENCE_USER_ID_LENGTH = 128;
export const MAX_PRESENCE_COLOR_LENGTH = 32;
const MAX_PRESENCE_BOARD_LENGTH = 32;

export const isPresenceActive = (
  lastUpdated: number | undefined,
  now: number = Date.now(),
): boolean => lastUpdated == null || now - lastUpdated <= PRESENCE_ACTIVE_WINDOW_MS;

/**
 * Awareness state is peer-controlled. Only accept inline raster image data URLs
 * (what the avatar uploader produces) so a peer cannot force every viewer's
 * browser to request an arbitrary external URL.
 */
const SAFE_PRESENCE_LOGO_PATTERN =
  /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/]+={0,2}$/i;
const SAFE_PRESENCE_LOGO_HEADER_PATTERN =
  /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i;
const SAFE_PRESENCE_COLOR_PATTERN = /^#[0-9a-f]{3,8}$/i;

export const sanitizePresenceLogo = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  // Check lengths before running the full-content regex.
  if (value.length === 0 || value.length > MAX_PRESENCE_LOGO_LENGTH) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_PRESENCE_LOGO_LENGTH) return undefined;
  return SAFE_PRESENCE_LOGO_PATTERN.test(trimmed) ? trimmed : undefined;
};

/**
 * Cheap fingerprint for the change key: avoids scanning/stringifying the full
 * base64 logo on every cursor-only awareness update while still changing when
 * a different avatar is published.
 */
const presenceLogoFingerprint = (value: unknown): string | null => {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PRESENCE_LOGO_LENGTH) {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_PRESENCE_LOGO_LENGTH) return null;
  if (!SAFE_PRESENCE_LOGO_HEADER_PATTERN.test(trimmed.slice(0, 48))) return null;
  const len = trimmed.length;
  const at = (fraction: number) =>
    trimmed.charCodeAt(Math.min(len - 1, Math.floor((len - 1) * fraction)));
  return `${len}:${at(0)}:${at(0.2)}:${at(0.4)}:${at(0.6)}:${at(0.8)}:${at(1)}`;
};

/** Trim a peer-supplied name with bounded work, then cap its length. */
const sanitizePresenceName = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  const bounded = value.length > MAX_PRESENCE_NAME_LENGTH * 2
    ? value.slice(0, MAX_PRESENCE_NAME_LENGTH * 2)
    : value;
  const trimmed = bounded.trim();
  return trimmed.length > MAX_PRESENCE_NAME_LENGTH
    ? trimmed.slice(0, MAX_PRESENCE_NAME_LENGTH)
    : trimmed;
};

const sanitizePresenceUserId = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  if (value.length === 0 || value.length > MAX_PRESENCE_USER_ID_LENGTH) return undefined;
  return value;
};

const validPresenceColor = (value: unknown): string | undefined => {
  if (typeof value !== 'string' || value.length > MAX_PRESENCE_COLOR_LENGTH) return undefined;
  return SAFE_PRESENCE_COLOR_PATTERN.test(value) ? value : undefined;
};

const sanitizePresenceBoard = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_PRESENCE_BOARD_LENGTH
    ? value
    : null;

export interface AwarenessParticipantFields {
  board: string | null;
  name: string;
  userId?: string;
  logo?: string;
  color: string;
}

interface AwarenessBaseFields {
  board: string | null;
  name: string;
  userId?: string;
  color?: string;
}

/**
 * Extract and validate every non-logo participant field once so roster
 * rendering, the cursor identity shortcut and the hook's change key all read
 * the same projection and cannot drift.
 */
function readAwarenessBaseFields(
  state: unknown,
): { fields: AwarenessBaseFields; user: Record<string, unknown> } | null {
  if (!state || typeof state !== 'object') return null;
  const candidate = state as { board?: unknown; user?: unknown };
  if (!candidate.user || typeof candidate.user !== 'object') return null;
  const user = candidate.user as Record<string, unknown>;
  return {
    fields: {
      board: sanitizePresenceBoard(candidate.board),
      name: sanitizePresenceName(user.name),
      userId: sanitizePresenceUserId(user.userId),
      color: validPresenceColor(user.color),
    },
    user,
  };
}

/**
 * Project and validate the participant fields carried in one awareness state.
 * Shared by roster derivation and the hook's change key so both read the same
 * fields and the change key cannot miss an update the roster renders.
 */
export function readAwarenessParticipant(state: unknown): AwarenessParticipantFields | null {
  const parsed = readAwarenessBaseFields(state);
  if (!parsed) return null;
  return {
    board: parsed.fields.board,
    name: parsed.fields.name,
    userId: parsed.fields.userId,
    logo: sanitizePresenceLogo(parsed.user.logo),
    color: parsed.fields.color ?? '#64748b',
  };
}

/**
 * Lightweight identity reader for the high-frequency cursor path. It skips
 * logo validation so a peer's multi-hundred-KiB avatar is never scanned on
 * every pointer-move awareness update.
 */
export function readAwarenessCursorIdentity(
  state: unknown,
): { name: string; color: string } | null {
  const parsed = readAwarenessBaseFields(state);
  if (!parsed) return null;
  return {
    name: parsed.fields.name,
    color: parsed.fields.color ?? '#64748b',
  };
}

/** Stable key for the fields that can change the derived board roster. */
export function awarenessStateKey(
  state: unknown,
  lastUpdated: number | undefined,
  now: number = Date.now(),
): string | null {
  const parsed = readAwarenessBaseFields(state);
  if (!parsed) return null;
  return JSON.stringify([
    parsed.fields.board,
    parsed.fields.name || null,
    parsed.fields.userId ?? null,
    // Logo content is fingerprinted separately so cursor-only updates do not
    // rescan a large avatar payload.
    presenceLogoFingerprint(parsed.user.logo),
    parsed.fields.color ?? null,
    // Activity is derived from awareness meta, so cursor-only updates must
    // still trigger a roster refresh when a peer crosses the active window.
    isPresenceActive(lastUpdated, now),
  ]);
}

export const PRESENCE_COLORS = [
  '#f87171',
  '#fb923c',
  '#facc15',
  '#a3e635',
  '#4ade80',
  '#2dd4bf',
  '#38bdf8',
  '#818cf8',
  '#c084fc',
  '#f472b6',
];

export const pickPresenceColor = (): string =>
  PRESENCE_COLORS[Math.floor(Math.random() * PRESENCE_COLORS.length)];

export interface AwarenessUserPatch {
  name?: string;
  userId?: string;
  logo?: string;
  color?: string;
}

/**
 * Merge a user patch into the existing awareness user state so cursor and
 * board-presence hooks can both publish metadata without overwriting each
 * other's fields. A stable existing color wins; otherwise `patch.color` is
 * used, then a random palette color.
 */
export function mergeAwarenessUser(
  existing: Record<string, unknown> | undefined,
  patch: AwarenessUserPatch,
): Record<string, unknown> {
  const current = existing ?? {};
  const name = sanitizePresenceName(patch.name) || sanitizePresenceName(current.name);
  const color =
    validPresenceColor(current.color) ||
    validPresenceColor(patch.color) ||
    pickPresenceColor();
  const userId = sanitizePresenceUserId(patch.userId) || sanitizePresenceUserId(current.userId);
  const logo = sanitizePresenceLogo(patch.logo) || sanitizePresenceLogo(current.logo);
  const rest: Record<string, unknown> = { ...current };
  // Drop malformed known fields so an invalid local value is not preserved by
  // the spread while keeping unrelated user fields published by other hooks.
  delete rest.name;
  delete rest.color;
  delete rest.userId;
  delete rest.logo;
  return {
    ...rest,
    ...(name ? { name } : {}),
    color,
    ...(userId ? { userId } : {}),
    ...(logo ? { logo } : {}),
  };
}

/** Field-wise comparison so awareness cursor traffic does not re-render on unchanged rosters. */
export function boardParticipantsEqual(
  a: BoardPresenceParticipant[],
  b: BoardPresenceParticipant[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (
      left.clientId !== right.clientId ||
      left.userId !== right.userId ||
      left.name !== right.name ||
      left.logo !== right.logo ||
      left.color !== right.color ||
      left.isSelf !== right.isSelf ||
      left.isActive !== right.isActive
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Derive the board roster from Yjs awareness states. Only clients that have
 * announced the matching board are included, and self is sorted first so the
 * roster is stable regardless of awareness iteration order.
 */
export function deriveBoardParticipants(
  entries: Array<{ clientId: number; state: AwarenessLikeState; lastUpdated?: number }>,
  board: string,
  currentClientId: number | null,
  now: number = Date.now(),
): BoardPresenceParticipant[] {
  const participants: BoardPresenceParticipant[] = [];
  for (const { clientId, state, lastUpdated } of entries) {
    const fields = readAwarenessParticipant(state);
    if (!fields || fields.board !== board) continue;
    if (!fields.name) continue;
    participants.push({
      clientId,
      userId: fields.userId,
      name: fields.name,
      logo: fields.logo,
      color: fields.color,
      isSelf: currentClientId != null && clientId === currentClientId,
      isActive: isPresenceActive(lastUpdated, now),
    });
  }
  return participants.sort((a, b) => {
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}
