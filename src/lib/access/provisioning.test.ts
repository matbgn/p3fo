import { describe, expect, it } from 'vitest';
import { decideAccessProvisioning, type AccessProvisioningInput } from './provisioning';

const base: AccessProvisioningInput = {
  authMode: 'oidc',
  hasOwner: true,
  allowFirstLoginOwner: false,
  strictProvisioning: true,
  hasAnyGrant: false,
  newAccount: true,
};

describe('decideAccessProvisioning', () => {
  it('leaves a newcomer unassigned when the workspace already has an owner', () => {
    expect(decideAccessProvisioning(base)).toBe('none');
    expect(decideAccessProvisioning({ ...base, authMode: 'none' })).toBe('none');
    expect(decideAccessProvisioning({ ...base, newAccount: false })).toBe('none');
  });

  it('restores the legacy Member grant only when strict provisioning is explicitly disabled', () => {
    expect(decideAccessProvisioning({ ...base, strictProvisioning: false })).toBe('grant-member');
    expect(
      decideAccessProvisioning({
        ...base,
        strictProvisioning: false,
        newAccount: false,
        authMode: 'none',
      }),
    ).toBe('grant-member');
    // A revoked OIDC identity with zero grants still gets no grant on request.
    expect(
      decideAccessProvisioning({
        ...base,
        strictProvisioning: false,
        newAccount: false,
      }),
    ).toBe('none');
  });

  it('never touches an identity that already has grants', () => {
    expect(
      decideAccessProvisioning({
        ...base,
        strictProvisioning: false,
        hasAnyGrant: true,
        newAccount: false,
      }),
    ).toBe('none');
  });

  it('bootstraps the first owner on an ownerless trusted-mode workspace', () => {
    expect(decideAccessProvisioning({ ...base, authMode: 'none', hasOwner: false })).toBe('grant-owner');
  });

  it('refuses first-login Owner in OIDC mode without the escape hatch', () => {
    expect(decideAccessProvisioning({ ...base, hasOwner: false })).toBe('none-missing-owner');
  });

  it('allows first-login Owner in OIDC mode only through the escape hatch', () => {
    expect(
      decideAccessProvisioning({ ...base, hasOwner: false, allowFirstLoginOwner: true }),
    ).toBe('grant-owner');
  });
});
