import { describe, expect, it } from 'vitest';
import { MEMBER_ROLE_ID, OWNER_ROLE_ID } from './defaults';
import { decideAccessProvisioning, type AccessProvisioningInput } from './provisioning';

const base: AccessProvisioningInput = {
  authMode: 'oidc',
  hasOwner: true,
  allowFirstLoginOwner: false,
  demoOpenOwner: false,
  strictProvisioning: true,
  hasAnyGrant: false,
  rootGrantRoleId: null,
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

  it('never touches an identity that already has grants outside demo mode', () => {
    expect(
      decideAccessProvisioning({
        ...base,
        strictProvisioning: false,
        hasAnyGrant: true,
        newAccount: false,
      }),
    ).toBe('none');
  });

  it('grants Owner to every identity in trusted-mode demo open-owner mode', () => {
    expect(
      decideAccessProvisioning({ ...base, authMode: 'none', demoOpenOwner: true }),
    ).toBe('grant-owner');
    expect(
      decideAccessProvisioning({
        ...base,
        authMode: 'none',
        hasOwner: false,
        demoOpenOwner: true,
      }),
    ).toBe('grant-owner');
    // Non-root scoped grants do not prevent the root Owner grant in demo mode.
    expect(
      decideAccessProvisioning({
        ...base,
        authMode: 'none',
        demoOpenOwner: true,
        hasAnyGrant: true,
      }),
    ).toBe('grant-owner');
  });

  it('upgrades an existing root Member grant in demo mode instead of stacking grants', () => {
    expect(
      decideAccessProvisioning({
        ...base,
        authMode: 'none',
        demoOpenOwner: true,
        hasAnyGrant: true,
        rootGrantRoleId: MEMBER_ROLE_ID,
      }),
    ).toBe('upgrade-root-owner');
    expect(
      decideAccessProvisioning({
        ...base,
        authMode: 'none',
        demoOpenOwner: true,
        hasAnyGrant: true,
        rootGrantRoleId: OWNER_ROLE_ID,
      }),
    ).toBe('none');
  });

  it('never honors demo open-owner mode in OIDC mode', () => {
    expect(decideAccessProvisioning({ ...base, demoOpenOwner: true })).toBe('none');
    expect(decideAccessProvisioning({ ...base, hasOwner: false, demoOpenOwner: true })).toBe(
      'none-missing-owner',
    );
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
