import crypto from 'node:crypto';
import type { Request } from 'express';
import type { DbClient, SessionRecord } from '../db/index.js';
import { isOidcConfigured } from './oidc.js';

export const parseCookies = (header: string | undefined): Record<string, string> => {
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    result[key] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return result;
};

const serializeCookie = (
  name: string,
  value: string,
  options: { httpOnly?: boolean; secure?: boolean; sameSite?: 'lax' | 'strict' | 'none'; path?: string; maxAge?: number },
): string => {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  if (options.path) parts.push(`Path=${options.path}`);
  if (options.httpOnly) parts.push('HttpOnly');
  if (options.secure) parts.push('Secure');
  if (options.sameSite) parts.push(`SameSite=${options.sameSite[0].toUpperCase()}${options.sameSite.slice(1)}`);
  return parts.join('; ');
};

export interface AuthContext {
  userId: string;
  session: SessionRecord | null;
  claims: Record<string, unknown>;
  csrfToken: string | null;
  authMode: 'oidc' | 'none';
}

const SESSION_TTL_HOURS = Number(process.env.P3FO_SESSION_TTL_HOURS || 12);
const SESSION_TTL_MS = Math.max(1, SESSION_TTL_HOURS) * 60 * 60 * 1000;
// Refresh the session activity timestamp at most once per minute per session.
const LAST_SEEN_REFRESH_MS = 60 * 1000;

export const authMode = (): 'oidc' | 'none' => {
  if (process.env.P3FO_AUTH_MODE === 'none') return 'none';
  return process.env.P3FO_AUTH_MODE === 'oidc' || isOidcConfigured() ? 'oidc' : 'none';
};

/**
 * Refuse to serve a production deployment that would silently fall back to the
 * unauthenticated `none` mode.
 *
 * `authMode()` defaults to `none` when `P3FO_AUTH_MODE` is unset and the four
 * `P3FO_OIDC_*` variables are incomplete. In `none` mode any caller may choose
 * the acting identity through the `X-P3FO-User-Id` header, the `p3fo_user_id`
 * cookie or the `userId` query, so forgetting a single OIDC variable must not
 * be enough to disable authentication. A trusted local deployment can still run
 * unauthenticated by opting in explicitly with `P3FO_AUTH_MODE=none`.
 */
export const assertAuthConfiguration = (): void => {
  if (process.env.NODE_ENV !== 'production') return;
  const explicit = process.env.P3FO_AUTH_MODE;
  // An explicit opt-in to the dev identity path is the only documented way to
  // run unauthenticated in production.
  if (explicit === 'none') return;
  if (explicit !== undefined && explicit !== '' && explicit !== 'oidc') {
    throw new Error(
      `Unknown P3FO_AUTH_MODE "${explicit}". Use "oidc" to require OIDC or "none" for a trusted local deployment.`,
    );
  }
  if (explicit === 'oidc' || isOidcConfigured()) {
    if (!isOidcConfigured()) {
      throw new Error(
        'P3FO_AUTH_MODE=oidc but the P3FO_OIDC_* variables are incomplete; refusing to start.',
      );
    }
    return;
  }
  throw new Error(
    'Refusing to start in production without authentication: set P3FO_AUTH_MODE=oidc with the P3FO_OIDC_* variables, or explicitly P3FO_AUTH_MODE=none for a trusted local deployment.',
  );
};

export const isSecureRequest = (req: Request): boolean =>
  req.secure || req.get('X-Forwarded-Proto') === 'https';

export const sessionCookieName = (secure: boolean): string =>
  secure ? '__Host-p3fo_session' : 'p3fo_session';

const hashToken = (token: string): string =>
  crypto.createHash('sha256').update(token).digest('hex');

/**
 * Short-lived cache of resolved cookie sessions.
 *
 * A single page load now opens one WebSocket per `(scope, resource)` room, and
 * every upgrade re-runs `resolveAuthFromCookieHeader`. Without this, opening a
 * page issued one `getSession` DB query per room. A few seconds of staleness is
 * consistent with the access-state cache and still bounds revocation lag; a
 * revoked session is dropped from the cache explicitly.
 */
const SESSION_LOOKUP_CACHE_TTL_MS = 3000;
const SESSION_LOOKUP_CACHE_MAX = 2000;
const sessionLookupCache = new Map<string, { auth: AuthContext; at: number }>();

function cacheSessionAuth(idHash: string, auth: AuthContext, expiresAtMs: number): void {
  if (expiresAtMs - Date.now() <= SESSION_LOOKUP_CACHE_TTL_MS) return;
  sessionLookupCache.set(idHash, { auth, at: Date.now() });
  if (sessionLookupCache.size > SESSION_LOOKUP_CACHE_MAX) {
    const cutoff = Date.now() - SESSION_LOOKUP_CACHE_TTL_MS;
    for (const [key, entry] of sessionLookupCache) {
      if (entry.at <= cutoff) sessionLookupCache.delete(key);
    }
  }
}

export function invalidateSessionCache(idHash: string): void {
  sessionLookupCache.delete(idHash);
}

/**
 * Drop every cached session lookup. Account deletion/clear must call this after
 * removing the session rows so an in-memory entry cannot keep a deleted user
 * authenticated for the remainder of the short cache TTL.
 */
export function clearSessionLookupCache(): void {
  sessionLookupCache.clear();
}

export async function createSession(
  db: DbClient,
  userId: string,
  claims: Record<string, unknown>,
): Promise<{ token: string; session: SessionRecord }> {
  const token = crypto.randomBytes(32).toString('base64url');
  const csrfSecret = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  const session: SessionRecord = {
    idHash: hashToken(token),
    userId,
    csrfSecret,
    claims,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
    lastSeenAt: now.toISOString(),
    revokedAt: null,
  };
  await db.createSession(session);
  return { token, session };
}

export async function revokeSessionFromRequest(db: DbClient, req: Request): Promise<void> {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[sessionCookieName(true)] ?? cookies[sessionCookieName(false)];
  if (!token) return;
  const idHash = hashToken(token);
  invalidateSessionCache(idHash);
  await db.revokeSession(idHash);
}

export function buildSessionCookie(token: string, secure: boolean): string {
  return serializeCookie(sessionCookieName(secure), token, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export function buildClearSessionCookie(secure: boolean): string {
  return serializeCookie(sessionCookieName(secure), '', {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
}

export function buildOidcStateCookie(value: string, secure: boolean): string {
  return serializeCookie(secure ? '__Host-p3fo_oidc_state' : 'p3fo_oidc_state', value, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: 600,
  });
}

export function readOidcStateCookie(req: Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  return cookies['__Host-p3fo_oidc_state'] ?? cookies['p3fo_oidc_state'] ?? null;
}

export function devUserId(req: Request): string | null {
  const header = req.get('X-P3FO-User-Id');
  if (header) return header;
  const cookies = parseCookies(req.headers.cookie);
  const cookie = cookies['p3fo_user_id'];
  if (cookie) return cookie;
  const query = req.query.userId;
  return typeof query === 'string' && query.length > 0 ? query : null;
}

export async function resolveAuthFromCookieHeader(
  db: DbClient,
  cookieHeader: string | undefined,
): Promise<AuthContext | null> {
  const cookies = parseCookies(cookieHeader);
  const token = cookies[sessionCookieName(true)] ?? cookies[sessionCookieName(false)];
  if (token) {
    const idHash = hashToken(token);
    const cached = sessionLookupCache.get(idHash);
    if (cached && Date.now() - cached.at < SESSION_LOOKUP_CACHE_TTL_MS) {
      return cached.auth;
    }
    const session = await db.getSession(idHash);
    if (session && !session.revokedAt && new Date(session.expiresAt).getTime() > Date.now()) {
      // Throttle lastSeenAt writes: updating on every request turns every API
      // read into a write. A coarse refresh is enough for activity tracking.
      const lastSeenMs = Date.parse(session.lastSeenAt ?? '') || 0;
      if (Date.now() - lastSeenMs > LAST_SEEN_REFRESH_MS) {
        await db.touchSession(session.idHash, new Date().toISOString());
      }
      const auth: AuthContext = {
        userId: session.userId,
        session,
        claims: session.claims,
        csrfToken: session.csrfSecret,
        authMode: 'oidc',
      };
      cacheSessionAuth(idHash, auth, new Date(session.expiresAt).getTime());
      return auth;
    }
    invalidateSessionCache(idHash);
  }

  if (authMode() === 'oidc') return null;
  const userId = cookies['p3fo_user_id'];
  if (!userId) return null;
  return {
    userId,
    session: null,
    claims: {},
    csrfToken: null,
    authMode: 'none',
  };
}

export async function resolveAuth(db: DbClient, req: Request): Promise<AuthContext | null> {
  const fromCookie = await resolveAuthFromCookieHeader(db, req.headers.cookie);
  if (fromCookie) return fromCookie;
  if (authMode() === 'oidc') return null;
  const userId = devUserId(req);
  if (!userId) return null;
  return {
    userId,
    session: null,
    claims: {},
    csrfToken: null,
    authMode: 'none',
  };
}
