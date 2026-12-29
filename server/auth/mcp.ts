import type { Request } from 'express';
import { getOidcConfig, verifyOidcToken } from './oidc.js';

export interface McpAuthResult {
  issuer: string;
  subject: string;
  claims: Record<string, unknown>;
}

export async function resolveMcpAuth(req: Request): Promise<McpAuthResult | null> {
  const config = getOidcConfig();
  if (!config) return null;
  const authorization = req.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return null;
  const token = authorization.slice(7);

  // Verification is shared with the interactive login flow so the discovery
  // endpoint, cache TTL, issuer and audience (the OIDC client id) cannot drift
  // between the two bearer-token and id_token verification paths.
  const verified = await verifyOidcToken(token, config);
  const subject = verified.payload.sub;
  if (typeof subject !== 'string' || !subject) return null;
  const issuer =
    typeof verified.payload.iss === 'string' ? verified.payload.iss : config.issuer;
  return {
    issuer,
    subject,
    claims: verified.payload as Record<string, unknown>,
  };
}
