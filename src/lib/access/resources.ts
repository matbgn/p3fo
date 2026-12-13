export const CIRCLE_ACCESS_RESOURCES = [
  'tasks',
  'boards.dream',
  'boards.fertilization',
  'boards.snapshots',
  'votes',
  'frameworks',
  'salary',
  'circles',
  'roles',
  'sprints',
  'metrics',
  'timetable',
  'resources',
] as const;

export const ROOT_ACCESS_RESOURCES = [
  'workspace.settings',
  'users',
  'access',
  'data.import',
  'data.export',
  'data.clear',
  'mcp',
] as const;

export const SELF_ACCESS_RESOURCES = [
  'self.settings',
  'self.filters',
  'self.qol',
  'self.reminders',
  'self.templates',
  'self.timer',
  'self.pomodoro',
  'self.traveler',
] as const;

export const ACCESS_RESOURCES = [
  ...CIRCLE_ACCESS_RESOURCES,
  ...ROOT_ACCESS_RESOURCES,
  ...SELF_ACCESS_RESOURCES,
] as const;

export type AccessResource = (typeof ACCESS_RESOURCES)[number];

export type AccessScopeKind = 'circle' | 'root' | 'self';

export interface AccessResourceMeta {
  scope: AccessScopeKind;
  labelKey: string;
}

const meta = (scope: AccessScopeKind, labelKey: string): AccessResourceMeta => ({ scope, labelKey });

export const ACCESS_RESOURCE_META: Record<AccessResource, AccessResourceMeta> = {
  tasks: meta('circle', 'access.resources.tasks'),
  'boards.dream': meta('circle', 'access.resources.boardsDream'),
  'boards.fertilization': meta('circle', 'access.resources.boardsFertilization'),
  'boards.snapshots': meta('circle', 'access.resources.boardsSnapshots'),
  votes: meta('circle', 'access.resources.votes'),
  frameworks: meta('circle', 'access.resources.frameworks'),
  salary: meta('circle', 'access.resources.salary'),
  circles: meta('circle', 'access.resources.circles'),
  roles: meta('circle', 'access.resources.roles'),
  sprints: meta('circle', 'access.resources.sprints'),
  metrics: meta('circle', 'access.resources.metrics'),
  timetable: meta('circle', 'access.resources.timetable'),
  resources: meta('circle', 'access.resources.resources'),
  'workspace.settings': meta('root', 'access.resources.workspaceSettings'),
  users: meta('root', 'access.resources.users'),
  access: meta('root', 'access.resources.access'),
  'data.import': meta('root', 'access.resources.dataImport'),
  'data.export': meta('root', 'access.resources.dataExport'),
  'data.clear': meta('root', 'access.resources.dataClear'),
  mcp: meta('root', 'access.resources.mcp'),
  'self.settings': meta('self', 'access.resources.selfSettings'),
  'self.filters': meta('self', 'access.resources.selfFilters'),
  'self.qol': meta('self', 'access.resources.selfQol'),
  'self.reminders': meta('self', 'access.resources.selfReminders'),
  'self.templates': meta('self', 'access.resources.selfTemplates'),
  'self.timer': meta('self', 'access.resources.selfTimer'),
  'self.pomodoro': meta('self', 'access.resources.selfPomodoro'),
  'self.traveler': meta('self', 'access.resources.selfTraveler'),
};

const resourceSet = new Set<string>(ACCESS_RESOURCES);

export const isAccessResource = (value: string): value is AccessResource => resourceSet.has(value);

export const uniqueResources = (values: readonly string[]): AccessResource[] => {
  const seen = new Set<AccessResource>();
  for (const value of values) {
    if (isAccessResource(value)) seen.add(value);
  }
  return [...seen];
};
