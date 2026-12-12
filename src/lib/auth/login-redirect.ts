import { isPublicVoteRoute } from '../public-vote-route';

/**
 * The single source of truth for the OIDC login redirect URL.
 *
 * Both the browser auth bootstrap (`UserContext`) and the HTTP persistence
 * client build this URL when a request returns a 401 in OIDC mode. Keeping the
 * `returnTo` construction here prevents the two copies from drifting (for
 * example an encoding or path change landing in only one place).
 */
export function buildLoginRedirectUrl(baseUrl: string): string {
  if (typeof window === 'undefined') {
    return `${baseUrl}/auth/login`;
  }
  const returnTo = encodeURIComponent(window.location.pathname + window.location.search);
  return `${baseUrl}/auth/login?returnTo=${returnTo}`;
}

/**
 * Send the visitor to the OIDC login when the 401 body reports OIDC auth mode.
 * Shared by the pre-flight `probeAuthSession` and the HTTP persistence client's
 * response path so the redirect condition and URL builder cannot drift.
 * Returns whether a redirect was started; callers decide whether to throw.
 */
export function redirectToLoginIfOidc(data: { authMode?: string }, baseUrl: string): boolean {
  if (data.authMode === 'oidc' && typeof window !== 'undefined') {
    window.location.href = buildLoginRedirectUrl(baseUrl);
    return true;
  }
  return false;
}

export interface AuthSessionProbe {
  /** The `/api/auth/me` request succeeded. */
  ok: boolean;
  /** Canonical authenticated user id returned by the server, when present. */
  userId?: string;
  /** CSRF token for subsequent mutations, when present. */
  csrfToken?: string | null;
  /** A redirect to the OIDC login was started. */
  redirectedToLogin: boolean;
}

/**
 * Single source of truth for the `/api/auth/me` bootstrap shared by the React
 * user context and the HTTP persistence adapter. Both need the authenticated
 * user id / CSRF token and the same 401 → OIDC redirect handling, including the
 * public-route guard, so the probe lives here instead of in two copies that can
 * drift. Anonymous public-vote routes never redirect.
 */
export async function probeAuthSession(
  baseUrl: string,
  userId?: string,
): Promise<AuthSessionProbe> {
  const headers: Record<string, string> = {};
  if (userId) headers['X-P3FO-User-Id'] = userId;
  const response = await fetch(`${baseUrl}/api/auth/me`, {
    credentials: 'include',
    headers,
  });
  if (response.status === 401) {
    const data = await response.json().catch(() => ({})) as { authMode?: string };
    const redirectedToLogin = !isPublicVoteRoute() && redirectToLoginIfOidc(data, baseUrl);
    return { ok: false, redirectedToLogin };
  }
  if (!response.ok) {
    return { ok: false, redirectedToLogin: false };
  }
  const data = await response.json().catch(() => ({})) as {
    userId?: string;
    csrfToken?: string | null;
  };
  return {
    ok: true,
    userId: data.userId,
    csrfToken: data.csrfToken ?? null,
    redirectedToLogin: false,
  };
}
