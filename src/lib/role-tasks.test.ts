import { describe, expect, it } from 'vitest';
import type { Task } from '../hooks/useTasks';
import type { FlatCircleNode } from './role-path';
import { groupTasksByRole } from './role-tasks';

const makeTask = (overrides: Partial<Task> & Pick<Task, 'id' | 'title'>): Task => ({
  id: overrides.id,
  title: overrides.title,
  createdAt: 1,
  triageStatus: 'Ready',
  ...overrides,
});

const makeRole = (id: string, name: string, path: string): FlatCircleNode => ({
  id,
  name,
  path,
  depth: 0,
  nodeType: 'role',
  parentId: null,
});

const roles: FlatCircleNode[] = [
  makeRole('backend', 'Backend', 'Engineering / Backend'),
  makeRole('frontend', 'Frontend', 'Engineering / Frontend'),
];

describe('groupTasksByRole', () => {
  it('groups active linked tasks per role in hierarchy order', () => {
    const tasks = [
      makeTask({ id: '1', title: 'Ship API', roleId: 'backend' }),
      makeTask({ id: '2', title: 'Style board', roleId: 'frontend', triageStatus: 'WIP' }),
      makeTask({ id: '3', title: 'Unlinked' }),
      makeTask({ id: '4', title: 'Deleted', roleId: 'backend', deletedAt: 5 }),
      makeTask({ id: '5', title: 'Finished', roleId: 'backend', triageStatus: 'Done' }),
    ];

    const groups = groupTasksByRole(tasks, roles);

    expect(groups.map((group) => group.id)).toEqual(['backend', 'frontend']);
    expect(groups[0].tasks.map((task) => task.id)).toEqual(['1']);
    expect(groups[1].tasks.map((task) => task.id)).toEqual(['2']);
  });

  it('includes terminal tasks when requested', () => {
    const tasks = [
      makeTask({ id: '1', title: 'Done task', roleId: 'backend', triageStatus: 'Done' }),
      makeTask({ id: '2', title: 'Archived task', roleId: 'backend', triageStatus: 'Archived' }),
    ];

    expect(groupTasksByRole(tasks, roles)).toHaveLength(0);
    expect(groupTasksByRole(tasks, roles, { includeCompleted: true })[0].tasks).toHaveLength(2);
  });

  it('filters by selected role and title search', () => {
    const tasks = [
      makeTask({ id: '1', title: 'Ship API', roleId: 'backend' }),
      makeTask({ id: '2', title: 'Ship UI', roleId: 'backend' }),
      makeTask({ id: '3', title: 'Ship UI', roleId: 'frontend' }),
    ];

    expect(groupTasksByRole(tasks, roles, { roleId: 'backend' }).map((group) => group.id)).toEqual(['backend']);
    expect(
      groupTasksByRole(tasks, roles, { search: 'ui' }).map((group) => [group.id, group.tasks.map((task) => task.id)]),
    ).toEqual([['backend', ['2']], ['frontend', ['3']]]);
  });

  it('collects tasks linked to unknown roles into a labelled group', () => {
    const tasks = [
      makeTask({ id: '1', title: 'Orphan', roleId: 'deleted-role' }),
      makeTask({ id: '2', title: 'Known', roleId: 'backend' }),
    ];

    const groups = groupTasksByRole(tasks, roles, { unknownRoleLabel: 'Unknown role' });

    expect(groups.map((group) => group.id)).toEqual(['backend', '__unknown__']);
    expect(groups[1].name).toBe('Unknown role');
    expect(groups[1].tasks.map((task) => task.id)).toEqual(['1']);
  });

  it('sorts tasks by workflow status then title', () => {
    const tasks = [
      makeTask({ id: 'backlog-b', title: 'B', roleId: 'backend', triageStatus: 'Backlog' }),
      makeTask({ id: 'wip', title: 'Z', roleId: 'backend', triageStatus: 'WIP' }),
      makeTask({ id: 'backlog-a', title: 'A', roleId: 'backend', triageStatus: 'Backlog' }),
      makeTask({ id: 'blocked', title: 'C', roleId: 'backend', triageStatus: 'Blocked' }),
    ];

    expect(groupTasksByRole(tasks, roles)[0].tasks.map((task) => task.id)).toEqual([
      'wip',
      'backlog-a',
      'backlog-b',
      'blocked',
    ]);
  });
});
