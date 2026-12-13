import { jwtVerify } from 'jose';
import type { Request } from 'express';
import { discoverOidc, getRemoteJwks } from './oidc-discovery.js';

interface McpAuthConfig {
  issuer: string;
  audience: string;
  serviceUserId: string;
}

const getConfig = (): McpAuthConfig | null => {
  const issuer = process.env.P3FO_OIDC_ISSUER;
  const audience = process.env.P3FO_MCP_OIDC_AUDIENCE;
  const serviceUserId = process.env.P3FO_MCP_SERVICE_USER_ID;
  if (!issuer || !audience || !serviceUserId) return null;
  return { issuer: issuer.replace(/\/$/, ''), audience, serviceUserId };
};

export async function resolveMcpAuth(req: Request): Promise<{ userId: string; claims: Record<string, unknown> } | null> {
  const config = getConfig();
  if (!config) return null;
  const authorization = req.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return null;
  const token = authorization.slice(7);

  // Discovery and JWKS fetching are shared with the interactive login flow so
  // the endpoint, cache TTL and jwks_uri handling cannot drift between the two
  // bearer-token and id_token verification paths.
  const discovery = await discoverOidc(config.issuer);
  const verified = await jwtVerify(token, getRemoteJwks(discovery.jwks_uri), {
    issuer: config.issuer,
    audience: config.audience,
  });
  return {
    userId: config.serviceUserId,
    claims: verified.payload as Record<string, unknown>,
  };
}
