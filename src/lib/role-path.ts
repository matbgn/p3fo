import type { CircleEntity } from './persistence-types';

export interface FlatCircleNode {
  id: string;
  name: string;
  path: string;
  depth: number;
  nodeType: 'role' | 'circle';
  color?: string;
  parentId: string | null;
}

export const getCircleParent = (
  role: CircleEntity,
  map: Map<string, CircleEntity>,
  t?: (key: string) => string,
): { id: string; name: string } => {
  const noCircleName = t ? t('roles.noCircle') : 'No Circle';
  if (!role.parentId) return { id: 'none', name: noCircleName };
  const visited = new Set<string>([role.id]);
  let current = map.get(role.parentId);
  while (current) {
    if (visited.has(current.id)) return { id: 'none', name: noCircleName };
    visited.add(current.id);
    if (current.nodeType !== 'role') {
      return { id: current.id, name: current.name || (t ? t('roles.unknown') : 'Unknown') };
    }
    current = current.parentId ? map.get(current.parentId) : undefined;
  }
  return { id: 'none', name: noCircleName };
};

export interface ResolvedRole {
  id: string;
  name: string;
  path: string;
  color?: string;
  missing: boolean;
}

const byOrderThenName = (a: CircleEntity, b: CircleEntity): number =>
  (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name);

const buildChildrenMap = (circles: readonly CircleEntity[]): Map<string | null, CircleEntity[]> => {
  const children = new Map<string | null, CircleEntity[]>();
  for (const circle of circles) {
    const siblings = children.get(circle.parentId) ?? [];
    siblings.push(circle);
    children.set(circle.parentId, siblings);
  }
  for (const siblings of children.values()) {
    siblings.sort(byOrderThenName);
  }
  return children;
};

const flattenByNodeType = (
  circles: readonly CircleEntity[],
  nodeType: 'role' | 'circle',
): FlatCircleNode[] => {
  const children = buildChildrenMap(circles);
  const result: FlatCircleNode[] = [];
  const visited = new Set<string>();

  const walk = (parentId: string | null, ancestors: string[]): void => {
    for (const node of children.get(parentId) ?? []) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      const pathParts = [...ancestors, node.name];
      if (node.nodeType === nodeType) {
        result.push({
          id: node.id,
          name: node.name,
          path: pathParts.join(' / '),
          depth: pathParts.length - 1,
          nodeType,
          color: node.color,
          parentId: node.parentId,
        });
      }
      walk(node.id, pathParts);
    }
  };

  walk(null, []);

  // Include nodes whose parent is missing so a partially imported tree still
  // exposes every role/circle instead of silently dropping orphaned nodes.
  for (const node of [...circles].sort(byOrderThenName)) {
    if (visited.has(node.id)) continue;
    visited.add(node.id);
    if (node.nodeType === nodeType) {
      result.push({
        id: node.id,
        name: node.name,
        path: node.name,
        depth: 0,
        nodeType,
        color: node.color,
        parentId: node.parentId,
      });
    }
    walk(node.id, [node.name]);
  }

  return result;
};

const flatCache = new WeakMap<
  readonly CircleEntity[],
  { roles?: FlatCircleNode[]; circles?: FlatCircleNode[] }
>();

export const listRoles = (circles: readonly CircleEntity[]): FlatCircleNode[] => {
  let entry = flatCache.get(circles);
  if (!entry) {
    entry = {};
    flatCache.set(circles, entry);
  }
  if (!entry.roles) entry.roles = flattenByNodeType(circles, 'role');
  return entry.roles;
};

export const listCircles = (circles: readonly CircleEntity[]): FlatCircleNode[] => {
  let entry = flatCache.get(circles);
  if (!entry) {
    entry = {};
    flatCache.set(circles, entry);
  }
  if (!entry.circles) entry.circles = flattenByNodeType(circles, 'circle');
  return entry.circles;
};

export const resolveRole = (
  roleId: string | null | undefined,
  circles: readonly CircleEntity[],
): ResolvedRole => {
  if (!roleId) {
    return { id: '', name: '', path: '', missing: true };
  }
  const role = listRoles(circles).find((candidate) => candidate.id === roleId);
  if (!role) {
    return { id: roleId, name: '', path: '', missing: true };
  }
  return {
    id: role.id,
    name: role.name,
    path: role.path,
    color: role.color,
    missing: false,
  };
};

/**
 * Role IDs inside a circle, including roles in nested sub-circles. Returns an
 * empty set when the circle is missing.
 */
const roleIdsByCircles = new WeakMap<readonly CircleEntity[], Map<string, Set<string>>>();
const circleScopeByCircles = new WeakMap<
  readonly CircleEntity[],
  Map<string, Set<string> | null>
>();

export const getRoleIdsInCircle = (
  circleId: string | null | undefined,
  circles: readonly CircleEntity[],
): Set<string> => {
  if (!circleId) return new Set();

  let byCircle = roleIdsByCircles.get(circles);
  if (!byCircle) {
    byCircle = new Map();
    roleIdsByCircles.set(circles, byCircle);
  }
  const cached = byCircle.get(circleId);
  if (cached) return cached;

  const byId = new Map(circles.map((circle) => [circle.id, circle]));
  if (!byId.has(circleId)) {
    const empty = new Set<string>();
    byCircle.set(circleId, empty);
    return empty;
  }

  const children = buildChildrenMap(circles);
  const roles = new Set<string>();
  const visited = new Set<string>();
  // Index-based head instead of `Array.shift()` so a large subtree traversal
  // stays linear rather than quadratic in the number of circle nodes.
  const queue = [circleId];
  let head = 0;

  while (head < queue.length) {
    const currentId = queue[head++];
    if (visited.has(currentId)) continue;
    visited.add(currentId);

    const current = byId.get(currentId);
    if (current?.nodeType === 'role') {
      roles.add(current.id);
    }

    for (const child of children.get(currentId) ?? []) {
      queue.push(child.id);
    }
  }

  byCircle.set(circleId, roles);
  return roles;
};

/**
 * Role IDs in a circle subtree, or `null` when no circle is selected or the
 * selected circle is unknown. Callers treat `null` as "ignore the circle
 * filter", so a stale circle id (for example one left in a saved filter after
 * the circle was deleted) does not hide every task.
 */
export const getCircleRoleIds = (
  circleId: string | null | undefined,
  circles: readonly CircleEntity[],
): Set<string> | null => {
  if (!circleId) return null;

  // Cache the whole scope (including the "unknown circle" result) so callers
  // that evaluate a filter predicate once per task do not rescan the circle
  // list for every row.
  let byCircle = circleScopeByCircles.get(circles);
  if (!byCircle) {
    byCircle = new Map();
    circleScopeByCircles.set(circles, byCircle);
  }
  if (byCircle.has(circleId)) {
    return byCircle.get(circleId) ?? null;
  }

  const scope = circles.some((circle) => circle.id === circleId)
    ? getRoleIdsInCircle(circleId, circles)
    : null;
  byCircle.set(circleId, scope);
  return scope;
};
