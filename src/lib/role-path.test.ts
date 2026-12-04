import { describe, expect, it } from 'vitest';
import type { CircleEntity } from './persistence-types';
import {
  getCircleParent,
  getCircleRoleIds,
  getRoleIdsInCircle,
  listCircles,
  listRoles,
  resolveRole,
} from './role-path';

const makeCircle = (
  id: string,
  name: string,
  parentId: string | null,
  nodeType: CircleEntity['nodeType'],
  order = 0,
): CircleEntity => ({
  id,
  name,
  parentId,
  nodeType,
  order,
  createdAt: '',
  updatedAt: '',
});

const circles: CircleEntity[] = [
  makeCircle('org', 'Org', null, 'organization'),
  makeCircle('eng', 'Engineering', 'org', 'circle', 2),
  makeCircle('ops', 'Operations', 'org', 'circle', 1),
  makeCircle('backend', 'Backend', 'eng', 'role', 2),
  makeCircle('frontend', 'Frontend', 'eng', 'role', 1),
  makeCircle('platform', 'Platform', 'eng', 'group', 3),
  makeCircle('api', 'API', 'platform', 'circle'),
  makeCircle('api-role', 'API Developer', 'api', 'role'),
];

describe('role-path helpers', () => {
  it('lists roles and circles in hierarchy order with full paths', () => {
    expect(listRoles(circles).map((role) => role.id)).toEqual([
      'frontend',
      'backend',
      'api-role',
    ]);
    expect(listRoles(circles).find((role) => role.id === 'api-role')).toMatchObject({
      name: 'API Developer',
      path: 'Org / Engineering / Platform / API / API Developer',
      depth: 4,
    });
    expect(listCircles(circles).map((circle) => circle.id)).toEqual([
      'ops',
      'eng',
      'api',
    ]);
  });

  it('resolves a role and reports missing roles', () => {
    expect(resolveRole('backend', circles)).toMatchObject({
      id: 'backend',
      name: 'Backend',
      path: 'Org / Engineering / Backend',
      missing: false,
    });
    expect(resolveRole('missing', circles)).toEqual({
      id: 'missing',
      name: '',
      path: '',
      missing: true,
    });
  });

  it('collects roles in a circle including nested roles', () => {
    expect([...getRoleIdsInCircle('eng', circles)].sort()).toEqual([
      'api-role',
      'backend',
      'frontend',
    ]);
    expect([...getRoleIdsInCircle('ops', circles)]).toEqual([]);
  });

  it('returns null circle scope when no circle is selected or it is unknown', () => {
    expect(getCircleRoleIds(null, circles)).toBeNull();
    expect(getCircleRoleIds('missing', circles)).toBeNull();
    expect([...getCircleRoleIds('eng', circles)!].sort()).toEqual([
      'api-role',
      'backend',
      'frontend',
    ]);
  });

  it('handles cycles without hanging', () => {
    const cyclic: CircleEntity[] = [
      makeCircle('a', 'A', 'b', 'circle'),
      makeCircle('b', 'B', 'a', 'circle'),
      makeCircle('r', 'R', 'a', 'role'),
    ];
    expect([...getRoleIdsInCircle('a', cyclic)]).toEqual(['r']);
  });

  it('returns a missing role for empty ids', () => {
    expect(resolveRole(undefined, circles)).toMatchObject({ missing: true });
    expect(resolveRole(null, circles)).toMatchObject({ missing: true });
  });

  it('surfaces orphaned roles and treats a role id as an empty circle scope', () => {
    const orphaned: CircleEntity[] = [
      makeCircle('orphan', 'Orphan role', 'missing-parent', 'role'),
    ];
    expect(listRoles(orphaned).map((role) => role.id)).toEqual(['orphan']);
    expect([...getRoleIdsInCircle('orphan', orphaned)]).toEqual(['orphan']);
    expect(getRoleIdsInCircle('missing', orphaned).size).toBe(0);
  });

  it('finds the parent circle and stops on cyclic role chains', () => {
    const roleA = makeCircle('role-a', 'Role A', 'role-b', 'role');
    const roleB = makeCircle('role-b', 'Role B', 'role-a', 'role');
    const map = new Map([roleA, roleB].map((node) => [node.id, node]));

    expect(getCircleParent(roleA, map)).toEqual({ id: 'none', name: 'No Circle' });
  });

  it('finds an organization/group ancestor as the parent circle', () => {
    const group = makeCircle('group', 'Group', null, 'group');
    const role = makeCircle('role', 'Role', 'group', 'role');
    const map = new Map([group, role].map((node) => [node.id, node]));

    expect(getCircleParent(role, map)).toEqual({ id: 'group', name: 'Group' });
  });
});
