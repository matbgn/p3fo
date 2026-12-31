import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { generateKeyPair, SignJWT, type KeyLike } from 'jose';

vi.mock('./oidc-discovery.js', () => ({
  discoverOidc: vi.fn(),
  getRemoteJwks: vi.fn(),
}));

import { getRemoteJwks } from './oidc-discovery.js';
import { acceptedIssuers, getOidcConfig, verifyOidcToken, type OidcConfig } from './oidc.js';

const ISSUER = 'https://sso.example/application/o/p3fo';
const CLIENT_ID = 'p3fo-test-client';

const config: OidcConfig = {
  issuer: ISSUER,
  clientId: CLIENT_ID,
  clientSecret: 'test-secret',
  redirectUri: 'https://app.example/auth/callback',
  scopes: 'openid profile email',
};

let privateKey: KeyLike;
let publicKey: KeyLike;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  publicKey = pair.publicKey;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(getRemoteJwks).mockReset();
});

async function signToken(issuer: string): Promise<string> {
  return new SignJWT({ sub: 'user-1' })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(issuer)
    .setAudience(CLIENT_ID)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
}

function mockJwks(): void {
  vi.mocked(getRemoteJwks).mockReturnValue(publicKey as never);
}

describe('acceptedIssuers', () => {
  it('accepts the configured issuer with and without a trailing slash', () => {
    expect(acceptedIssuers(ISSUER)).toEqual([ISSUER, `${ISSUER}/`]);
    expect(acceptedIssuers(`${ISSUER}/`)).toEqual([ISSUER, `${ISSUER}/`]);
    expect(acceptedIssuers(`${ISSUER}//`)).toEqual([ISSUER, `${ISSUER}/`]);
  });
});

describe('verifyOidcToken issuer handling', () => {
  it('accepts an Authentik-style iss with a trailing slash', async () => {
    mockJwks();
    const token = await signToken(`${ISSUER}/`);

    await expect(
      verifyOidcToken(token, config, { jwks_uri: 'https://sso.example/jwks' }),
    ).resolves.toMatchObject({ payload: { sub: 'user-1', iss: `${ISSUER}/` } });
  });

  it('still accepts an iss without a trailing slash', async () => {
    mockJwks();
    const token = await signToken(ISSUER);

    await expect(
      verifyOidcToken(token, config, { jwks_uri: 'https://sso.example/jwks' }),
    ).resolves.toMatchObject({ payload: { sub: 'user-1', iss: ISSUER } });
  });

  it('rejects a different issuer', async () => {
    mockJwks();
    const token = await signToken('https://evil.example/application/o/p3fo/');

    await expect(
      verifyOidcToken(token, config, { jwks_uri: 'https://sso.example/jwks' }),
    ).rejects.toThrow('unexpected "iss" claim value');
  });
});

describe('getOidcConfig', () => {
  it('normalizes the configured issuer for discovery', () => {
    vi.stubEnv('P3FO_OIDC_ISSUER', `${ISSUER}//`);
    vi.stubEnv('P3FO_OIDC_CLIENT_ID', CLIENT_ID);
    vi.stubEnv('P3FO_OIDC_CLIENT_SECRET', 'test-secret');
    vi.stubEnv('P3FO_OIDC_REDIRECT_URI', config.redirectUri);

    expect(getOidcConfig()?.issuer).toBe(ISSUER);
  });
});
