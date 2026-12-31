import crypto from 'node:crypto';
import { jwtVerify } from 'jose';
import { discoverOidc, getRemoteJwks, type OidcDiscoveryDocument } from './oidc-discovery.js';

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string;
}

export interface OidcClaims {
  sub: string;
  iss: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  preferred_username?: string;
}

interface StatePayload {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
  exp: number;
}

const STATE_TTL_SECONDS = 600;

export function getOidcConfig(): OidcConfig | null {
  const issuer = process.env.P3FO_OIDC_ISSUER;
  const clientId = process.env.P3FO_OIDC_CLIENT_ID;
  const clientSecret = process.env.P3FO_OIDC_CLIENT_SECRET;
  const redirectUri = process.env.P3FO_OIDC_REDIRECT_URI;
  if (!issuer || !clientId || !clientSecret || !redirectUri) return null;
  return {
    issuer: issuer.replace(/\/+$/, ''),
    clientId,
    clientSecret,
    redirectUri,
    scopes: process.env.P3FO_OIDC_SCOPES || 'openid profile email',
  };
}

export const isOidcConfigured = (): boolean => getOidcConfig() !== null;

/**
 * The issuer spellings accepted during token verification.
 *
 * `getOidcConfig` normalizes the configured issuer without a trailing slash so
 * discovery URLs never contain a double slash. Authentik (and some other
 * providers) advertise and sign `iss` with a trailing slash, so validating
 * only the normalized value rejects every ID token with `unexpected "iss"`.
 * Accept both spellings of the same issuer; jose still requires an exact
 * match against one of them.
 */
export function acceptedIssuers(issuer: string): string[] {
  const base = issuer.replace(/\/+$/, '');
  return [base, `${base}/`];
}

/**
 * Verify an OIDC JWT with the shared discovery cache, remote JWKS and the
 * issuer/audience (the OIDC client id) checks. Used by both the interactive
 * `id_token` login flow and the `/mcp` bearer-token path so their verification
 * options cannot drift apart.
 */
export async function verifyOidcToken(
  token: string,
  config: OidcConfig,
  discovery?: OidcDiscoveryDocument,
) {
  const resolved = discovery ?? (await discoverOidc(config.issuer));
  return jwtVerify(token, getRemoteJwks(resolved.jwks_uri), {
    issuer: acceptedIssuers(config.issuer),
    audience: config.clientId,
  });
}

// The OIDC state cookie carries the nonce, PKCE verifier and returnTo, so its
// HMAC key must not be a publicly known constant. When P3FO_SESSION_SECRET is
// unset we generate a random per-process secret instead of falling back to a
// hardcoded value: a forged state token can no longer be produced by an
// attacker. Deployment caveat: behind multiple instances this must be set
// explicitly so every instance can verify the short-lived state cookie.
let generatedStateSecret: string | null = null;
let warnedAboutStateSecret = false;

function stateSecret(): string {
  const configured = process.env.P3FO_SESSION_SECRET;
  if (configured) return configured;
  // Derive deterministically from the OIDC client secret so every replica in a
  // rolling/multi-instance deploy verifies the same short-lived state cookie.
  // A random per-process key here makes the login redirect and the callback
  // disagree whenever they land on different replicas. The client secret is a
  // valid secret on every replica and is domain-separated from its own use.
  const config = getOidcConfig();
  if (config?.clientSecret) {
    return crypto.createHash('sha256').update(`p3fo-oidc-state:${config.clientSecret}`).digest('base64url');
  }
  if (!generatedStateSecret) {
    generatedStateSecret = crypto.randomBytes(32).toString('base64url');
  }
  if (!warnedAboutStateSecret) {
    warnedAboutStateSecret = true;
    console.warn(
      'P3FO_SESSION_SECRET is not set and OIDC is not configured; using a random per-process secret for OIDC state signing. ' +
        'Set P3FO_SESSION_SECRET explicitly when running more than one instance.',
    );
  }
  return generatedStateSecret;
}

function signState(payload: StatePayload): string {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', stateSecret()).update(data).digest('base64url');
  return `${data}.${signature}`;
}

function verifyState(token: string): StatePayload {
  const [data, signature] = token.split('.');
  if (!data || !signature) throw new Error('Invalid OIDC state');
  const expected = crypto.createHmac('sha256', stateSecret()).update(data).digest('base64url');
  const actual = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  if (actual.length !== expectedBuf.length || !crypto.timingSafeEqual(actual, expectedBuf)) {
    throw new Error('Invalid OIDC state signature');
  }
  const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as StatePayload;
  if (payload.exp < Math.floor(Date.now() / 1000)) throw new Error('OIDC state expired');
  return payload;
}

export function safeReturnTo(value: string | null | undefined): string {
  if (!value || !value.startsWith('/')) return '/';
  // Reject protocol-relative and backslash-escaped variants. Browsers
  // normalize "\" to "/" when parsing a Location header, so "/\evil.com"
  // would otherwise become an external redirect.
  if (value.startsWith('//') || value.includes('\\')) return '/';
  // Reject control characters that could manipulate the Location header.
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) < 0x20) return '/';
  }
  try {
    // Resolve against a fixed base and require the same origin; this catches
    // any remaining authority/protocol tricks.
    if (new URL(value, 'http://p3fo.invalid').origin !== 'http://p3fo.invalid') return '/';
  } catch {
    return '/';
  }
  return value;
}

export async function buildLoginRedirect(
  returnTo: string,
): Promise<{ url: string; stateCookie: string }> {
  const config = getOidcConfig();
  if (!config) throw new Error('OIDC is not configured');
  const discovery = await discoverOidc(config.issuer);
  if (!discovery.authorization_endpoint) {
    throw new Error('OIDC discovery document is missing authorization_endpoint');
  }
  const state = crypto.randomBytes(24).toString('base64url');
  const nonce = crypto.randomBytes(24).toString('base64url');
  const codeVerifier = crypto.randomBytes(48).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const payload: StatePayload = {
    state,
    nonce,
    codeVerifier,
    returnTo: safeReturnTo(returnTo),
    exp: Math.floor(Date.now() / 1000) + STATE_TTL_SECONDS,
  };
  const url = new URL(discovery.authorization_endpoint);
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', config.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', config.scopes);
  url.searchParams.set('state', state);
  url.searchParams.set('nonce', nonce);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return {
    url: url.toString(),
    stateCookie: signState(payload),
  };
}

export async function completeLogin(input: {
  code: string;
  state: string;
  stateToken: string;
}): Promise<{ claims: OidcClaims; returnTo: string }> {
  const config = getOidcConfig();
  if (!config) throw new Error('OIDC is not configured');
  const statePayload = verifyState(input.stateToken);
  if (statePayload.state !== input.state) throw new Error('OIDC state mismatch');

  const discovery = await discoverOidc(config.issuer);
  if (!discovery.token_endpoint) {
    throw new Error('OIDC discovery document is missing token_endpoint');
  }
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: config.redirectUri,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code_verifier: statePayload.codeVerifier,
  });
  const tokenResponse = await fetch(discovery.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!tokenResponse.ok) {
    throw new Error(`OIDC token exchange failed: ${tokenResponse.status}`);
  }
  const tokens = (await tokenResponse.json()) as { id_token?: string };
  if (!tokens.id_token) throw new Error('OIDC token response has no id_token');

  const verified = await verifyOidcToken(tokens.id_token, config, discovery);
  if (verified.payload.nonce !== statePayload.nonce) throw new Error('OIDC nonce mismatch');
  const sub = verified.payload.sub;
  if (!sub) throw new Error('OIDC id_token has no sub');
  return {
    claims: {
      sub,
      iss: String(verified.payload.iss),
      email: typeof verified.payload.email === 'string' ? verified.payload.email : undefined,
      email_verified:
        typeof verified.payload.email_verified === 'boolean'
          ? verified.payload.email_verified
          : undefined,
      name: typeof verified.payload.name === 'string' ? verified.payload.name : undefined,
      preferred_username:
        typeof verified.payload.preferred_username === 'string'
          ? verified.payload.preferred_username
          : undefined,
    },
    returnTo: statePayload.returnTo,
  };
}
