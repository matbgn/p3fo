import { ACCESS_RESOURCES, CIRCLE_ACCESS_RESOURCES, uniqueResources } from './resources.js';
import type { AccessRoleEntity, AccessRolePermissions } from './types.js';

export const OWNER_ROLE_ID = 'role-owner';
export const ADMIN_ROLE_ID = 'role-admin';
export const MANAGER_ROLE_ID = 'role-manager';
export const MEMBER_ROLE_ID = 'role-member';
export const VIEWER_ROLE_ID = 'role-viewer';
export const SERVICE_ROLE_ID = 'role-service';

const empty = (): AccessRolePermissions => ({ read: [], write: [], manage: [], forbidden: [] });

const role = (
  id: string,
  name: string,
  description: string,
  permissions: AccessRolePermissions,
  now: string,
): AccessRoleEntity => ({
  id,
  name,
  description,
  permissions: {
    read: uniqueResources(permissions.read),
    write: uniqueResources(permissions.write),
    manage: uniqueResources(permissions.manage),
    forbidden: uniqueResources(permissions.forbidden),
  },
  parentRoleIds: [],
  features: {},
  system: true,
  createdAt: now,
  updatedAt: now,
});

export function createDefaultAccessRoles(now = new Date().toISOString()): AccessRoleEntity[] {
  const content = [
    'tasks',
    'boards.dream',
    'boards.fertilization',
    'boards.snapshots',
    'votes',
    'frameworks',
  ] as const;
  // Sprint ceremonies are only manageable by the Manager role (and above). The
  // Member role keeps `read` via `reader` below but must not start/close
  // sprints, so `sprints` is deliberately excluded from `content`.
  const managerContent = [...content, 'sprints'] as const;
  const reader = CIRCLE_ACCESS_RESOURCES.filter((resource) => resource !== 'salary');

  return [
    role(
      OWNER_ROLE_ID,
      'Owner',
      'Full control of the workspace, access model and data.',
      {
        read: [...ACCESS_RESOURCES],
        write: [...ACCESS_RESOURCES],
        manage: [...ACCESS_RESOURCES],
        forbidden: [],
      },
      now,
    ),
    role(
      ADMIN_ROLE_ID,
      'Admin',
      'Manages circle content and workspace configuration, but not access control or data reset.',
      {
        read: [...CIRCLE_ACCESS_RESOURCES, 'workspace.settings', 'users', 'access', 'data.import', 'data.export'],
        write: [...CIRCLE_ACCESS_RESOURCES, 'workspace.settings', 'users', 'data.import', 'data.export'],
        manage: [...CIRCLE_ACCESS_RESOURCES, 'workspace.settings', 'users', 'data.import', 'data.export'],
        forbidden: [],
      },
      now,
    ),
    role(
      MANAGER_ROLE_ID,
      'Manager',
      'Runs day-to-day circle content and can see salary information.',
      {
        read: [...reader, 'salary'],
        write: [...managerContent],
        manage: [...managerContent],
        forbidden: [],
      },
      now,
    ),
    role(
      MEMBER_ROLE_ID,
      'Member',
      'Default contributor role for ordinary circle work.',
      {
        read: [...reader],
        write: [...content],
        manage: [...content],
        forbidden: [],
      },
      now,
    ),
    role(
      VIEWER_ROLE_ID,
      'Viewer',
      'Read-only access to circle content.',
      {
        read: [...reader],
        write: [],
        manage: [],
        forbidden: [],
      },
      now,
    ),
    role(
      SERVICE_ROLE_ID,
      'Service',
      'Service principal used by integrations such as MCP.',
      empty(),
      now,
    ),
  ];
}

/**
 * Overlay one stored system role onto an incoming role so a save can never
 * mutate the protected system-role fields (name, description, permissions,
 * parents, features, `system` flag, creation time). The server's role-save
 * route and the browser `AccessContext.saveRole` share this list so adding a
 * protected field cannot drift between HTTP and browser mode.
 */
export function mergeSystemRole(
  existing: AccessRoleEntity,
  incoming: AccessRoleEntity,
): AccessRoleEntity {
  return {
    ...incoming,
    name: existing.name,
    description: existing.description,
    permissions: existing.permissions,
    parentRoleIds: existing.parentRoleIds,
    features: existing.features,
    system: true,
    createdAt: existing.createdAt,
  };
}

/**
 * True when `incoming` would change any protected field of the system role
 * `existing`. Derived from `mergeSystemRole` itself: overlaying the existing
 * protected fields onto `incoming` is a no-op exactly when `incoming` already
 * carries them, so the import-rejection check and the save overlay share one
 * definition of the protected field set and cannot drift if it changes.
 */
export function systemRoleDefinitionChanged(
  existing: AccessRoleEntity,
  incoming: AccessRoleEntity,
): boolean {
  const normalize = (role: AccessRoleEntity): string =>
    JSON.stringify({
      ...role,
      permissions: {
        read: [...role.permissions.read].sort(),
        write: [...role.permissions.write].sort(),
        manage: [...role.permissions.manage].sort(),
        forbidden: [...role.permissions.forbidden].sort(),
      },
      parentRoleIds: [...role.parentRoleIds].sort(),
      features: Object.fromEntries(
        Object.entries(role.features).sort(([a], [b]) => a.localeCompare(b)),
      ),
    });
  return normalize(mergeSystemRole(existing, incoming)) !== normalize(incoming);
}

export function mergeDefaultAccessRoles(
  existing: readonly AccessRoleEntity[],
  now = new Date().toISOString(),
): AccessRoleEntity[] {
  const byId = new Map(existing.map((entry) => [entry.id, entry]));
  for (const defaultRole of createDefaultAccessRoles(now)) {
    const current = byId.get(defaultRole.id);
    if (!current) {
      byId.set(defaultRole.id, defaultRole);
      continue;
    }
    if (!current.system) continue;
    const read = uniqueResources([...current.permissions.read, ...defaultRole.permissions.read]);
    const write = uniqueResources([...current.permissions.write, ...defaultRole.permissions.write]);
    const manage = uniqueResources([...current.permissions.manage, ...defaultRole.permissions.manage]);
    const features = { ...defaultRole.features, ...current.features };
    const changed =
      read.length !== current.permissions.read.length ||
      write.length !== current.permissions.write.length ||
      manage.length !== current.permissions.manage.length ||
      JSON.stringify(features) !== JSON.stringify(current.features);
    byId.set(defaultRole.id, changed ? {
      ...current,
      permissions: {
        read,
        write,
        manage,
        forbidden: current.permissions.forbidden,
      },
      features,
      system: true,
      updatedAt: now,
    } : current);
  }
  return [...byId.values()];
}
