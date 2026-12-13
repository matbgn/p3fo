/**
 * Public vote and moderation links (`/v/:slug`, `/v/:slug/m/:token`) are
 * capability-based and must keep working for anonymous visitors. Match the
 * `v/` segment regardless of the deployment basename (e.g. `/p3fo/v/...`), so
 * callers can skip authenticated REST bootstraps and the OIDC login redirect on
 * those routes.
 */
const PUBLIC_VOTE_PATH = /(?:^|\/)(?:v|vote)\//;

export function isPublicVoteRoute(pathname?: string): boolean {
  const path = pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '');
  if (!path) return false;
  return PUBLIC_VOTE_PATH.test(path);
}
