import { describe, expect, it } from 'vitest';
import {
  ADMIN_ROLE_ID,
  MANAGER_ROLE_ID,
  MEMBER_ROLE_ID,
  OWNER_ROLE_ID,
  VIEWER_ROLE_ID,
  createDefaultAccessRoles,
} from './defaults';
import { buildScopeParentMap, createAccessEvaluator, hasEffectiveOwner, hasOwnerGrant } from './evaluate';
import type { AccessGrantEntity, AccessRoleEntity } from './types';
import type { AccessResource } from './resources';

const now = '2025-01-01T00:00:00.000Z';
const roles = createDefaultAccessRoles(now);
const scopes = [
  { id: 'root', parentId: null },
  { id: 'ops', parentId: 'root' },
  { id: 'finance', parentId: 'ops' },
  { id: 'support', parentId: 'ops' },
  { id: 'marketing', parentId: 'root' },
];
const scopeParents = buildScopeParentMap(scopes);

const grant = (
  id: string,
  userId: string,
  roleId: string,
  scopeCircleId: string,
  effect: 'allow' | 'deny' = 'allow',
  includeDescendants = true,
): AccessGrantEntity => ({
  id,
  userId,
  roleId,
  scopeCircleId,
  effect,
  includeDescendants,
  createdBy: 'owner',
  createdAt: now,
  updatedAt: now,
});

const evaluator = (userId: string, grants: AccessGrantEntity[], customRoles: AccessRoleEntity[] = []) =>
  createAccessEvaluator({
    userId,
    roles: [...roles, ...customRoles],
    grants,
    scopeParents,
    rootScopeId: 'root',
  });

describe('access evaluator', () => {
  it('allows the owner to manage access at the root', () => {
    const access = evaluator('owner', [grant('g1', 'owner', OWNER_ROLE_ID, 'root')]);
    expect(access.isOwner).toBe(true);
    expect(access.can('access', 'manage', 'root')).toBe(true);
    expect(access.can('data.clear', 'manage', 'root')).toBe(true);
    expect(access.can('tasks', 'manage', 'finance')).toBe(true);
  });

  it('denies without an applicable grant', () => {
    const access = evaluator('user', []);
    expect(access.can('tasks', 'read', 'finance')).toBe(false);
    expect(access.evaluate('tasks', 'read', 'finance').reason).toBe('no-grant');
  });

  it('applies the member role to tasks but not salary inside the granted subtree', () => {
    const access = evaluator('user', [grant('g1', 'user', MEMBER_ROLE_ID, 'ops')]);
    expect(access.can('tasks', 'write', 'finance')).toBe(true);
    expect(access.can('tasks', 'manage', 'support')).toBe(true);
    expect(access.can('salary', 'read', 'finance')).toBe(false);
    expect(access.can('tasks', 'write', 'marketing')).toBe(false);
  });

  it('makes viewer read-only', () => {
    const access = evaluator('user', [grant('g1', 'user', VIEWER_ROLE_ID, 'ops')]);
    expect(access.can('tasks', 'read', 'finance')).toBe(true);
    expect(access.can('tasks', 'write', 'finance')).toBe(false);
  });

  it('lets the deepest scope win and unions multiple grants', () => {
    const access = evaluator('user', [
      grant('g1', 'user', VIEWER_ROLE_ID, 'ops'),
      grant('g2', 'user', MEMBER_ROLE_ID, 'finance'),
    ]);
    expect(access.can('tasks', 'write', 'finance')).toBe(true);
    expect(access.can('tasks', 'write', 'support')).toBe(false);
    expect(access.evaluate('tasks', 'write', 'finance').roleId).toBe(MEMBER_ROLE_ID);
  });

  it('lets a deeper deny remove access from the rest of a parent grant', () => {
    const access = evaluator('user', [
      grant('g1', 'user', MEMBER_ROLE_ID, 'ops'),
      grant('g2', 'user', MEMBER_ROLE_ID, 'finance', 'deny'),
    ]);
    expect(access.can('tasks', 'read', 'finance')).toBe(false);
    expect(access.evaluate('tasks', 'read', 'finance').reason).toBe('grant-deny');
    expect(access.can('tasks', 'read', 'support')).toBe(true);
  });

  it('lets a deeper allow override a broader deny', () => {
    const access = evaluator('user', [
      grant('g1', 'user', MEMBER_ROLE_ID, 'ops', 'deny'),
      grant('g2', 'user', MEMBER_ROLE_ID, 'finance'),
    ]);
    expect(access.can('tasks', 'read', 'finance')).toBe(true);
    expect(access.can('tasks', 'read', 'support')).toBe(false);
  });

  it('does not let a grant with includeDescendants=false cover children', () => {
    const access = evaluator('user', [grant('g1', 'user', MEMBER_ROLE_ID, 'ops', 'allow', false)]);
    expect(access.can('tasks', 'read', 'ops')).toBe(true);
    expect(access.can('tasks', 'read', 'finance')).toBe(false);
  });

  it('requires a root grant for root resources', () => {
    const access = evaluator('user', [grant('g1', 'user', ADMIN_ROLE_ID, 'ops')]);
    expect(access.can('workspace.settings', 'manage', 'root')).toBe(false);
    expect(access.can('workspace.settings', 'manage', 'finance')).toBe(false);
  });

  it('treats the legacy root sentinel as the real root scope for scoped rows', () => {
    const access = createAccessEvaluator({
      userId: 'user',
      roles,
      grants: [grant('g1', 'user', MEMBER_ROLE_ID, 'org-1')],
      scopeParents: { 'org-1': null, finance: 'org-1' },
      rootScopeId: 'org-1',
    });
    // Legacy rows still carry the literal 'root' until the admin migration runs.
    expect(access.can('tasks', 'read', 'root')).toBe(true);
    expect(access.can('tasks', 'write', 'root')).toBe(true);
    expect(access.can('tasks', 'read', 'finance')).toBe(true);
    // A grant elsewhere must not be widened to the root sentinel.
    expect(
      access.evaluate('tasks', 'read', 'root').scopeId,
    ).toBe('org-1');
    expect(
      createAccessEvaluator({
        userId: 'other',
        roles,
        grants: [grant('g2', 'other', MEMBER_ROLE_ID, 'finance')],
        scopeParents: { 'org-1': null, finance: 'org-1' },
        rootScopeId: 'org-1',
      }).can('tasks', 'read', 'root'),
    ).toBe(false);
  });

  it('honors a bootstrap owner grant stored under the legacy root sentinel', () => {
    // The browser workspace has no circles yet when it bootstraps its first
    // owner, so the grant is written at the literal `'root'` sentinel. Once the
    // first organization circle exists the resolved root is a real id; the
    // stored grant must still grant owner instead of locking the workspace out.
    const bootstrapGrant = grant('g1', 'owner', OWNER_ROLE_ID, 'root');
    expect(hasOwnerGrant([bootstrapGrant], 'org-1')).toBe(true);
    const access = createAccessEvaluator({
      userId: 'owner',
      roles,
      grants: [bootstrapGrant],
      scopeParents: { 'org-1': null, finance: 'org-1' },
      rootScopeId: 'org-1',
    });
    expect(access.isOwner).toBe(true);
    expect(access.can('access', 'manage', 'org-1')).toBe(true);
    expect(access.can('tasks', 'manage', 'finance')).toBe(true);
  });

  it('does not let a legacy root allow outrank a deeper ancestor deny', () => {
    // A pre-upgrade bootstrap grant still carries the literal 'root' sentinel
    // while the resolved root is a real id. Its specificity must use the
    // normalized root scope, otherwise it is treated as depth 0 (most specific)
    // and skips the deny on the enclosing circle.
    const access = createAccessEvaluator({
      userId: 'user',
      roles,
      grants: [
        grant('root-allow', 'user', OWNER_ROLE_ID, 'root'),
        grant('ops-deny', 'user', MEMBER_ROLE_ID, 'ops', 'deny'),
      ],
      scopeParents: { 'org-1': null, ops: 'org-1', finance: 'ops' },
      rootScopeId: 'org-1',
    });
    // The deny at the nearer ancestor must win over the root allow.
    expect(access.can('tasks', 'read', 'finance')).toBe(false);
    // Outside the denied subtree the root allow still applies.
    expect(access.can('tasks', 'read', 'org-1')).toBe(true);
  });

  it('treats a root deny grant as neutralizing an allow-only owner grant', () => {
    const allow = grant('allow', 'owner', OWNER_ROLE_ID, 'root');
    const deny = grant('deny', 'owner', OWNER_ROLE_ID, 'root', 'deny');
    // The allow row alone still passes the weaker check, which is exactly the
    // bypass the last-owner guards must not rely on.
    expect(hasOwnerGrant([allow, deny], 'root')).toBe(true);
    expect(hasEffectiveOwner([allow, deny], 'root', roles)).toBe(false);
    // A second owner with no deny is still an effective owner.
    expect(
      hasEffectiveOwner([allow, deny, grant('allow2', 'owner2', OWNER_ROLE_ID, 'root')], 'root', roles),
    ).toBe(true);
  });

  it('treats a role-forbidden owner allow grant as neutralizing the owner', () => {
    // A delegated access manager (rolePermissionsExceedCaller does not reject a
    // forbidden-only role) can assign a role that forbids `access` to the owner.
    // The evaluator gives that role's forbidden resource deny precedence, so the
    // owner cannot manage access even though an allow owner grant still exists;
    // the last-owner guard must agree or the workspace can be locked out.
    const forbiddenAccessRole: AccessRoleEntity = {
      id: 'no-access',
      name: 'No Access',
      permissions: { read: [], write: [], manage: [], forbidden: ['access'] },
      parentRoleIds: [],
      features: {},
      system: false,
      createdAt: now,
      updatedAt: now,
    };
    const roleList = [...roles, forbiddenAccessRole];
    const ownerGrant = grant('owner', 'owner', OWNER_ROLE_ID, 'root');
    const noAccessGrant = grant('na', 'owner', 'no-access', 'root');

    const access = createAccessEvaluator({
      userId: 'owner',
      roles: roleList,
      grants: [ownerGrant, noAccessGrant],
      scopeParents,
      rootScopeId: 'root',
    });
    expect(access.can('access', 'manage', 'root')).toBe(false);
    expect(hasEffectiveOwner([ownerGrant, noAccessGrant], 'root', roleList)).toBe(false);
    // Dropping the forbidden grant restores an effective owner.
    expect(hasEffectiveOwner([ownerGrant], 'root', roleList)).toBe(true);
  });

  it('allows a root admin to manage workspace settings but not access', () => {
    const access = evaluator('user', [grant('g1', 'user', ADMIN_ROLE_ID, 'root')]);
    expect(access.can('workspace.settings', 'manage', 'root')).toBe(true);
    expect(access.can('users', 'manage', 'root')).toBe(true);
    expect(access.can('access', 'read', 'root')).toBe(true);
    expect(access.can('access', 'manage', 'root')).toBe(false);
  });

  it('keeps self resources implicit for the owner only', () => {
    const access = evaluator('user', [grant('g1', 'user', MEMBER_ROLE_ID, 'root')]);
    expect(access.can('self.settings', 'write', 'self:user')).toBe(true);
    expect(access.can('self.settings', 'write', 'self:other')).toBe(false);
  });

  it('reserves sprint management for managers, not ordinary members', () => {
    const member = evaluator('user', [grant('g1', 'user', MEMBER_ROLE_ID, 'root')]);
    expect(member.can('sprints', 'read', 'ops')).toBe(true);
    expect(member.can('sprints', 'manage', 'ops')).toBe(false);
    const manager = evaluator('manager', [grant('g2', 'manager', MANAGER_ROLE_ID, 'root')]);
    expect(manager.can('sprints', 'manage', 'ops')).toBe(true);
  });

  it('honours role inheritance and forbidden lists', () => {
    const base: AccessRoleEntity = {
      id: 'custom-base',
      name: 'Base',
      permissions: {
        read: ['tasks', 'salary'],
        write: ['tasks'],
        manage: [],
        forbidden: ['salary'],
      },
      parentRoleIds: [],
      features: {},
      system: false,
      createdAt: now,
      updatedAt: now,
    };
    const child: AccessRoleEntity = {
      id: 'custom-child',
      name: 'Child',
      permissions: {
        read: [],
        write: ['salary'],
        manage: [],
        forbidden: [],
      },
      parentRoleIds: ['custom-base'],
      features: {},
      system: false,
      createdAt: now,
      updatedAt: now,
    };
    const access = evaluator('user', [grant('g1', 'user', 'custom-child', 'root')], [base, child]);
    expect(access.can('tasks', 'write', 'root')).toBe(true);
    expect(access.can('salary', 'read', 'root')).toBe(false);
    expect(access.can('salary', 'write', 'root')).toBe(false);
  });

  it('computes allowed scopes for a resource and level', () => {
    const access = evaluator('user', [
      grant('g1', 'user', VIEWER_ROLE_ID, 'ops'),
      grant('g2', 'user', MEMBER_ROLE_ID, 'finance'),
    ]);
    expect([...access.allowedScopes('tasks', 'read', ['ops', 'finance', 'support', 'marketing'])]).toEqual([
      'ops',
      'finance',
      'support',
    ]);
    expect([...access.allowedScopes('tasks', 'write', ['ops', 'finance', 'support'])]).toEqual([
      'finance',
    ]);
  });

  it('does not crash on inheritance cycles', () => {
    const a: AccessRoleEntity = {
      id: 'a',
      name: 'A',
      permissions: { read: ['tasks'] as AccessResource[], write: [], manage: [], forbidden: [] },
      parentRoleIds: ['b'],
      features: {},
      system: false,
      createdAt: now,
      updatedAt: now,
    };
    const b: AccessRoleEntity = {
      id: 'b',
      name: 'B',
      permissions: { read: [], write: ['tasks'] as AccessResource[], manage: [], forbidden: [] },
      parentRoleIds: ['a'],
      features: {},
      system: false,
      createdAt: now,
      updatedAt: now,
    };
    const access = evaluator('user', [grant('g1', 'user', 'a', 'root')], [a, b]);
    expect(access.can('tasks', 'write', 'root')).toBe(true);
  });
});
