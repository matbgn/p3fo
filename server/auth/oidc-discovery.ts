import { createRemoteJWKSet } from 'jose';

/**
 * The subset of the OIDC discovery document the server actually uses. The
 * login flow needs the authorization/token endpoints; the MCP bearer-token
 * path only needs `jwks_uri`. Both read it through one cache so the discovery
 * endpoint, TTL and `jwks_uri` handling cannot drift between them.
 */
export interface OidcDiscoveryDocument {
  authorization_endpoint?: string;
  token_endpoint?: string;
  jwks_uri: string;
}

const DISCOVERY_TTL_MS = 60 * 60 * 1000;

interface DiscoveryCacheEntry {
  doc: OidcDiscoveryDocument;
  expiresAt: number;
}

const discoveryCache = new Map<string, DiscoveryCacheEntry>();
const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/**
 * Fetch and cache (for an hour) the discovery document for `issuer`. Throws when
 * the document is unreachable or lacks `jwks_uri`; callers validate the
 * endpoints they specifically need.
 */
export async function discoverOidc(issuer: string): Promise<OidcDiscoveryDocument> {
  const now = Date.now();
  const cached = discoveryCache.get(issuer);
  if (cached && cached.expiresAt > now) return cached.doc;
  const response = await fetch(`${issuer}/.well-known/openid-configuration`);
  if (!response.ok) throw new Error(`OIDC discovery failed: ${response.status}`);
  const doc = (await response.json()) as OidcDiscoveryDocument;
  if (!doc.jwks_uri) throw new Error('OIDC discovery document is missing jwks_uri');
  discoveryCache.set(issuer, { doc, expiresAt: now + DISCOVERY_TTL_MS });
  return doc;
}

/**
 * A cached remote JWKS for `jwksUri`. jose already caches the individual keys;
 * this avoids rebuilding the key set on every verification.
 */
export function getRemoteJwks(jwksUri: string): ReturnType<typeof createRemoteJWKSet> {
  const cached = jwksCache.get(jwksUri);
  if (cached) return cached;
  const jwks = createRemoteJWKSet(new URL(jwksUri));
  jwksCache.set(jwksUri, jwks);
  return jwks;
}
