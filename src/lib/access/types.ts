import type { AccessResource } from './resources.js';

export type AccessLevel = 'read' | 'write' | 'manage';
export type AccessEffect = 'allow' | 'deny';

export interface AccessRolePermissions {
  read: AccessResource[];
  write: AccessResource[];
  manage: AccessResource[];
  forbidden: AccessResource[];
}

export interface AccessRoleEntity {
  id: string;
  name: string;
  description?: string;
  permissions: AccessRolePermissions;
  parentRoleIds: string[];
  features: Record<string, boolean>;
  system: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AccessGrantEntity {
  id: string;
  userId: string;
  roleId: string;
  scopeCircleId: string;
  effect: AccessEffect;
  includeDescendants: boolean;
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AccessContextEntities {
  userId: string;
  roles: readonly AccessRoleEntity[];
  grants: readonly AccessGrantEntity[];
  scopeParents: Readonly<Record<string, string | null>>;
  rootScopeId?: string;
}

export interface AccessDecision {
  allowed: boolean;
  resource: AccessResource;
  level: AccessLevel;
  scopeId: string;
  reason:
    | 'self'
    | 'grant-allow'
    | 'grant-deny'
    | 'role-forbidden'
    | 'insufficient-level'
    | 'no-grant'
    | 'root-scope-required'
    | 'unknown-resource';
  roleId?: string;
  grantId?: string;
  depth?: number;
}

export interface AccessEvaluator {
  can: (resource: AccessResource, level: AccessLevel, scopeId: string) => boolean;
  evaluate: (resource: AccessResource, level: AccessLevel, scopeId: string) => AccessDecision;
  allowedScopes: (
    resource: AccessResource,
    level: AccessLevel,
    scopeIds: readonly string[],
  ) => Set<string>;
  isOwner: boolean;
}

export interface EffectiveAccessRole {
  role: AccessRoleEntity;
  read: Set<AccessResource>;
  write: Set<AccessResource>;
  manage: Set<AccessResource>;
  forbidden: Set<AccessResource>;
  features: Record<string, boolean>;
}

export const ACCESS_LEVEL_RANK: Record<AccessLevel, number> = {
  read: 1,
  write: 2,
  manage: 3,
};

export const DEFAULT_ROOT_SCOPE_ID = 'root';
export const SELF_SCOPE_PREFIX = 'self:';

export const selfScopeId = (userId: string): string => `${SELF_SCOPE_PREFIX}${userId}`;
