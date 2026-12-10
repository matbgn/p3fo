import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAccess } from '@/hooks/useAccess';
import { useUsersContext } from '@/context/UsersContext';
import {
  ACCESS_RESOURCE_META,
  CIRCLE_ACCESS_RESOURCES,
  ROOT_ACCESS_RESOURCES,
  SELF_ACCESS_RESOURCES,
  type AccessEffect,
  type AccessGrantEntity,
  type AccessLevel,
  type AccessResource,
  type AccessRoleEntity,
} from '@/lib/access';

const LEVELS: AccessLevel[] = ['read', 'write', 'manage'];
const GROUPED_RESOURCES: { key: string; resources: readonly AccessResource[] }[] = [
  { key: 'circle', resources: CIRCLE_ACCESS_RESOURCES },
  { key: 'root', resources: ROOT_ACCESS_RESOURCES },
  { key: 'self', resources: SELF_ACCESS_RESOURCES },
];

const cloneRole = (role: AccessRoleEntity): AccessRoleEntity => ({
  ...role,
  permissions: {
    read: [...role.permissions.read],
    write: [...role.permissions.write],
    manage: [...role.permissions.manage],
    forbidden: [...role.permissions.forbidden],
  },
  parentRoleIds: [...role.parentRoleIds],
  features: { ...role.features },
});

const setMembership = (list: AccessResource[], resource: AccessResource, included: boolean): AccessResource[] => {
  if (included) return list.includes(resource) ? list : [...list, resource];
  return list.filter((entry) => entry !== resource);
};

const setLevel = (
  role: AccessRoleEntity,
  resource: AccessResource,
  level: AccessLevel,
  included: boolean,
): AccessRoleEntity => {
  const next = cloneRole(role);
  const key = level;
  next.permissions[key] = setMembership(next.permissions[key], resource, included);
  if (included) {
    next.permissions.forbidden = next.permissions.forbidden.filter((entry) => entry !== resource);
  }
  return next;
};

const setForbidden = (
  role: AccessRoleEntity,
  resource: AccessResource,
  forbidden: boolean,
): AccessRoleEntity => {
  const next = cloneRole(role);
  next.permissions.forbidden = setMembership(next.permissions.forbidden, resource, forbidden);
  if (forbidden) {
    next.permissions.read = next.permissions.read.filter((entry) => entry !== resource);
    next.permissions.write = next.permissions.write.filter((entry) => entry !== resource);
    next.permissions.manage = next.permissions.manage.filter((entry) => entry !== resource);
  }
  return next;
};

export const AccessManagement: React.FC = () => {
  const { t } = useTranslation();
  const {
    loading,
    roles,
    grants,
    circles,
    rootScopeId,
    can,
    saveRole,
    deleteRole,
    saveGrant,
    deleteGrant,
  } = useAccess();
  const { users } = useUsersContext();
  const canManage = can('access', 'manage', rootScopeId);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<AccessRoleEntity | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [grantUserId, setGrantUserId] = useState('');
  const [grantRoleId, setGrantRoleId] = useState('');
  const [grantScopeId, setGrantScopeId] = useState(rootScopeId);
  const [grantEffect, setGrantEffect] = useState<AccessEffect>('allow');
  const [grantIncludeDescendants, setGrantIncludeDescendants] = useState(true);

  const sortedRoles = useMemo(
    () => [...roles].sort((a, b) => Number(b.system) - Number(a.system) || a.name.localeCompare(b.name)),
    [roles],
  );
  const userById = useMemo(() => new Map(users.map((user) => [user.userId, user])), [users]);
  const roleById = useMemo(() => new Map(roles.map((role) => [role.id, role])), [roles]);
  const scopes = useMemo(() => {
    const entries = circles
      .filter((circle) => circle.nodeType !== 'role')
      .map((circle) => ({ id: circle.id, name: circle.name }));
    if (!entries.some((entry) => entry.id === rootScopeId)) {
      entries.unshift({ id: rootScopeId, name: t('access.workspaceScope', 'Workspace') });
    }
    return entries;
  }, [circles, rootScopeId, t]);

  useEffect(() => {
    if (!selectedId) return;
    const role = roles.find((entry) => entry.id === selectedId) ?? null;
    setDraft(role ? cloneRole(role) : null);
  }, [roles, selectedId]);

  useEffect(() => {
    if (!grantRoleId && sortedRoles.length > 0) setGrantRoleId(sortedRoles[0].id);
    if (!grantUserId && users.length > 0) setGrantUserId(users[0].userId);
  }, [grantRoleId, grantUserId, sortedRoles, users]);

  useEffect(() => {
    if (!scopes.some((scope) => scope.id === grantScopeId)) {
      setGrantScopeId(scopes[0]?.id ?? rootScopeId);
    }
  }, [grantScopeId, rootScopeId, scopes]);

  const createRole = () => {
    if (!canManage) return;
    const name = window.prompt(t('access.newRolePrompt', 'New role name'));
    if (!name?.trim()) return;
    const now = new Date().toISOString();
    const role: AccessRoleEntity = {
      id: crypto.randomUUID(),
      name: name.trim(),
      description: '',
      permissions: { read: [], write: [], manage: [], forbidden: [] },
      parentRoleIds: [],
      features: {},
      system: false,
      createdAt: now,
      updatedAt: now,
    };
    setSelectedId(role.id);
    setDraft(role);
    setMessage(t('access.roleDraftHint', 'Review the permissions, then save the new role.'));
  };

  const persistRole = async () => {
    if (!draft || !canManage) return;
    setSaving(true);
    setMessage(null);
    try {
      await saveRole(draft);
      setSelectedId(draft.id);
      setMessage(t('access.roleSaved', 'Role saved.'));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const removeRole = async (role: AccessRoleEntity) => {
    if (!canManage || role.system) return;
    if (!window.confirm(t('access.deleteRoleConfirm', 'Delete this role and its grants?'))) return;
    setSaving(true);
    setMessage(null);
    try {
      await deleteRole(role.id);
      if (selectedId === role.id) {
        setSelectedId(null);
        setDraft(null);
      }
      setMessage(t('access.roleDeleted', 'Role deleted.'));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const addGrant = async () => {
    if (!canManage || !grantUserId || !grantRoleId || !grantScopeId) return;
    setSaving(true);
    setMessage(null);
    try {
      const now = new Date().toISOString();
      const grant: AccessGrantEntity = {
        id: crypto.randomUUID(),
        userId: grantUserId,
        roleId: grantRoleId,
        scopeCircleId: grantScopeId,
        effect: grantEffect,
        includeDescendants: grantIncludeDescendants,
        createdBy: 'admin',
        createdAt: now,
        updatedAt: now,
      };
      await saveGrant(grant);
      setMessage(t('access.grantSaved', 'Access grant saved.'));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const removeGrant = async (grant: AccessGrantEntity) => {
    if (!canManage) return;
    if (!window.confirm(t('access.deleteGrantConfirm', 'Delete this access grant?'))) return;
    setSaving(true);
    setMessage(null);
    try {
      await deleteGrant(grant.id);
      setMessage(t('access.grantDeleted', 'Access grant deleted.'));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <p className="text-sm text-muted-foreground">{t('common.loading')}</p>;
  }

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-xl font-semibold mb-2">{t('access.title', 'Access control')}</h2>
        <p className="text-sm text-muted-foreground max-w-3xl">
          {t('access.help', 'Roles combine read, write and manage permissions with explicit deny rules. Grants attach a role to a user at a scope.')}
        </p>
        {!canManage && (
          <p className="text-sm text-amber-600 mt-2">
            {t('access.readOnly', 'You can review roles and grants, but only an owner can change them.')}
          </p>
        )}
        {message && <p className="text-sm text-muted-foreground mt-2">{message}</p>}
      </div>

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-lg font-semibold">{t('access.rolesTitle', 'Roles')}</h3>
          {canManage && (
            <Button type="button" variant="outline" onClick={createRole} disabled={saving}>
              {t('access.newRole', 'New role')}
            </Button>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {sortedRoles.map((role) => (
            <button
              key={role.id}
              type="button"
              className={`rounded-md border px-3 py-2 text-left text-sm ${selectedId === role.id ? 'border-primary bg-primary/5' : 'border-border'}`}
              onClick={() => setSelectedId(role.id)}
            >
              <span className="font-medium">{role.name}</span>
              {role.system && <span className="ml-2 text-xs text-muted-foreground">{t('access.systemRole', 'system')}</span>}
              <span className="block text-xs text-muted-foreground">
                {t('access.roleSummary', '{{read}} read · {{write}} write · {{manage}} manage', {
                  read: role.permissions.read.length,
                  write: role.permissions.write.length,
                  manage: role.permissions.manage.length,
                })}
              </span>
            </button>
          ))}
        </div>

        {draft && (
          <div className="rounded-lg border p-4 space-y-4">
            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <Label htmlFor="access-role-name">{t('access.roleName', 'Name')}</Label>
                <Input
                  id="access-role-name"
                  value={draft.name}
                  disabled={!canManage || draft.system}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="access-role-description">{t('access.roleDescription', 'Description')}</Label>
                <Input
                  id="access-role-description"
                  value={draft.description ?? ''}
                  disabled={!canManage || draft.system}
                  onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                />
              </div>
            </div>

            <div className="overflow-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase text-muted-foreground">
                    <th className="py-2 pr-4">{t('access.resource', 'Resource')}</th>
                    {LEVELS.map((level) => (
                      <th key={level} className="py-2 pr-3">{t(`access.level.${level}`, level)}</th>
                    ))}
                    <th className="py-2">{t('access.level.forbidden', 'Deny')}</th>
                  </tr>
                </thead>
                <tbody>
                  {GROUPED_RESOURCES.map((group) => (
                    <React.Fragment key={group.key}>
                      <tr>
                        <td colSpan={5} className="pt-4 pb-1 text-xs font-semibold uppercase text-muted-foreground">
                          {t(`access.scopeLevel.${group.key}`, group.key)}
                        </td>
                      </tr>
                      {group.resources.map((resource) => (
                        <tr key={resource} className="border-t">
                          <td className="py-2 pr-4">
                            {t(ACCESS_RESOURCE_META[resource].labelKey, resource)}
                          </td>
                          {LEVELS.map((level) => (
                            <td key={level} className="py-2 pr-3">
                              <input
                                type="checkbox"
                                aria-label={`${resource} ${level}`}
                                checked={draft.permissions[level].includes(resource)}
                                disabled={!canManage || draft.system}
                                onChange={(event) => setDraft(setLevel(draft, resource, level, event.target.checked))}
                              />
                            </td>
                          ))}
                          <td className="py-2">
                            <input
                              type="checkbox"
                              aria-label={`${resource} forbidden`}
                              checked={draft.permissions.forbidden.includes(resource)}
                              disabled={!canManage || draft.system}
                              onChange={(event) => setDraft(setForbidden(draft, resource, event.target.checked))}
                            />
                          </td>
                        </tr>
                      ))}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>

            {canManage && !draft.system && (
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={persistRole} disabled={saving}>
                  {t('common.save', 'Save')}
                </Button>
                <Button type="button" variant="outline" onClick={() => void removeRole(draft)} disabled={saving}>
                  {t('common.delete', 'Delete')}
                </Button>
              </div>
            )}
            {draft.system && (
              <p className="text-xs text-muted-foreground">
                {t('access.systemRoleReadOnly', 'System roles are immutable. Clone this role to customize it.')}
              </p>
            )}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h3 className="text-lg font-semibold">{t('access.grantsTitle', 'Grants')}</h3>
        {canManage && (
          <div className="grid gap-3 rounded-lg border p-4 md:grid-cols-6">
            <div className="md:col-span-2">
              <Label htmlFor="grant-user">{t('access.user', 'User')}</Label>
              <select
                id="grant-user"
                className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm"
                value={grantUserId}
                onChange={(event) => setGrantUserId(event.target.value)}
              >
                {users.map((user) => (
                  <option key={user.userId} value={user.userId}>
                    {user.username} {user.trigram ? `(${user.trigram})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="grant-role">{t('access.role', 'Role')}</Label>
              <select
                id="grant-role"
                className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm"
                value={grantRoleId}
                onChange={(event) => setGrantRoleId(event.target.value)}
              >
                {sortedRoles.map((role) => (
                  <option key={role.id} value={role.id}>{role.name}</option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="grant-scope">{t('access.scope', 'Scope')}</Label>
              <select
                id="grant-scope"
                className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm"
                value={grantScopeId}
                onChange={(event) => setGrantScopeId(event.target.value)}
              >
                {scopes.map((scope) => (
                  <option key={scope.id} value={scope.id}>{scope.name}</option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="grant-effect">{t('access.effect', 'Effect')}</Label>
              <select
                id="grant-effect"
                className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm"
                value={grantEffect}
                onChange={(event) => setGrantEffect(event.target.value as AccessEffect)}
              >
                <option value="allow">{t('access.effect.allow', 'Allow')}</option>
                <option value="deny">{t('access.effect.deny', 'Deny')}</option>
              </select>
            </div>
            <div className="flex items-end gap-3">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={grantIncludeDescendants}
                  onChange={(event) => setGrantIncludeDescendants(event.target.checked)}
                />
                {t('access.includeDescendants', 'Sub-circles')}
              </label>
              <Button type="button" onClick={() => void addGrant()} disabled={saving}>
                {t('access.addGrant', 'Add')}
              </Button>
            </div>
          </div>
        )}

        <div className="overflow-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase text-muted-foreground">
                <th className="p-3">{t('access.user', 'User')}</th>
                <th className="p-3">{t('access.role', 'Role')}</th>
                <th className="p-3">{t('access.scope', 'Scope')}</th>
                <th className="p-3">{t('access.effect', 'Effect')}</th>
                <th className="p-3">{t('access.includeDescendants', 'Sub-circles')}</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {grants.map((grant) => {
                const user = userById.get(grant.userId);
                const role = roleById.get(grant.roleId);
                const scope = scopes.find((entry) => entry.id === grant.scopeCircleId);
                return (
                  <tr key={grant.id} className="border-t">
                    <td className="p-3">{user?.username ?? grant.userId}</td>
                    <td className="p-3">{role?.name ?? grant.roleId}</td>
                    <td className="p-3">{scope?.name ?? grant.scopeCircleId}</td>
                    <td className="p-3">{t(`access.effect.${grant.effect}`, grant.effect)}</td>
                    <td className="p-3">{grant.includeDescendants ? t('common.yes', 'Yes') : t('common.no', 'No')}</td>
                    <td className="p-3 text-right">
                      {canManage && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => void removeGrant(grant)}
                          disabled={saving}
                        >
                          {t('common.delete', 'Delete')}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
