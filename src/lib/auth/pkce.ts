import { UserManager, WebStorageStateStore } from 'oidc-client-ts';

const env = import.meta.env as Record<string, string | undefined>;

export const isPkceEnabled = (): boolean =>
  env.VITE_P3FO_AUTH_MODE === 'oidc-pkce' &&
  Boolean(env.VITE_P3FO_OIDC_ISSUER) &&
  Boolean(env.VITE_P3FO_OIDC_CLIENT_ID);

let manager: UserManager | null = null;

function getUserManager(): UserManager | null {
  if (!isPkceEnabled()) return null;
  if (manager) return manager;
  const base = env.VITE_BASE_URL || '/';
  const redirectUri = `${window.location.origin}${base}`;
  manager = new UserManager({
    authority: env.VITE_P3FO_OIDC_ISSUER!,
    client_id: env.VITE_P3FO_OIDC_CLIENT_ID!,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: env.VITE_P3FO_OIDC_SCOPES || 'openid profile email',
    userStore: new WebStorageStateStore({ store: window.sessionStorage }),
    automaticSilentRenew: false,
  });
  return manager;
}

export async function resolvePkceUserId(): Promise<string | null> {
  const userManager = getUserManager();
  if (!userManager) return null;

  const params = new URLSearchParams(window.location.search);
  if (params.has('code') && params.has('state')) {
    await userManager.signinRedirectCallback();
    window.history.replaceState({}, document.title, window.location.pathname);
  }

  const user = await userManager.getUser();
  if (!user) {
    await userManager.signinRedirect({
      state: { returnTo: window.location.pathname + window.location.search },
    });
    return null;
  }

  const sub = user.profile.sub;
  if (!sub) return null;
  const key = `p3fo_oidc_user_${sub}`;
  let userId = localStorage.getItem(key);
  if (!userId) {
    userId = crypto.randomUUID();
    localStorage.setItem(key, userId);
  }
  return userId;
}
