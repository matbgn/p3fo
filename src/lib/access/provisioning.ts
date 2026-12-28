import { OWNER_ROLE_ID } from './defaults.js';

export type AccessProvisioningAction =
  | 'none'
  | 'none-missing-owner'
  | 'grant-owner'
  | 'grant-member'
  | 'upgrade-root-owner';

export interface AccessProvisioningInput {
  authMode: 'oidc' | 'none';
  /** Whether the workspace already has an allow Owner grant at the root. */
  hasOwner: boolean;
  allowFirstLoginOwner: boolean;
  demoOpenOwner: boolean;
  /**
   * Strict provisioning gate (enabled by default via env): when false the legacy
   * auto-provision rules apply (a newcomer gets Member at the root when an owner
   * exists); when true a newcomer receives no grant until an admin explicitly
   * assigns one.
   */
  strictProvisioning: boolean;
  /** Whether the identity already holds any grant (scoped or root). */
  hasAnyGrant: boolean;
  /** Role id of the identity's existing allow root grant, when present. */
  rootGrantRoleId: string | null;
  /** True for a brand-new account rather than an existing identity request. */
  newAccount: boolean;
}

/**
 * Decide which access grant (if any) an identity receives or has upgraded.
 *
 * This is the single source of truth for demo mode, the first-login escape
 * hatch and the strict zero-grant policy. Trusted-mode demo mode
 * (`P3FO_DEMO_OPEN_OWNER`) upgrades every identity to Owner at the root and is
 * never honored in OIDC mode. With strict provisioning enabled, a newcomer in a
 * workspace that already has an owner is deliberately left unassigned (`none`):
 * an admin must add an explicit organization/circle grant before the account can
 * see any content. When `strictProvisioning` is explicitly disabled, the
 * legacy rule still grants Member at the root (except to a revoked OIDC account
 * on its next request, which used to stay without access). `none-missing-owner`
 * is the ownerless-OIDC refusal so callers can warn without re-deriving its
 * condition.
 */
export function decideAccessProvisioning(input: AccessProvisioningInput): AccessProvisioningAction {
  if (input.demoOpenOwner && input.authMode === 'none') {
    if (input.rootGrantRoleId === null) return 'grant-owner';
    return input.rootGrantRoleId === OWNER_ROLE_ID ? 'none' : 'upgrade-root-owner';
  }
  // Never touch an identity that already has admin-assigned or scoped grants.
  if (input.hasAnyGrant) return 'none';
  if (input.hasOwner) {
    if (input.strictProvisioning) return 'none';
    if (input.newAccount || input.authMode === 'none') return 'grant-member';
    return 'none';
  }
  if (input.authMode === 'oidc' && !input.allowFirstLoginOwner) return 'none-missing-owner';
  return 'grant-owner';
}
