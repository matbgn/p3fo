import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAccess } from '@/hooks/useAccess';
import {
  ACCESS_RESOURCE_META,
  CIRCLE_ACCESS_RESOURCES,
  ROOT_ACCESS_RESOURCES,
  SELF_ACCESS_RESOURCES,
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

interface AccessManagementProps {
  /** Omit the built-in title/help block when the caller renders its own header. */
  hideHeader?: boolean;
}

export const AccessManagement: React.FC<AccessManagementProps> = ({ hideHeader = false }) => {
  const { t } = useTranslation();
  const {
    loading,
    roles,
    rootScopeId,
    can,
    saveRole,
    deleteRole,
  } = useAccess();
  const canManage = can('access', 'manage', rootScopeId);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<AccessRoleEntity | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const sortedRoles = useMemo(
    () => [...roles].sort((a, b) => Number(b.system) - Number(a.system) || a.name.localeCompare(b.name)),
    [roles],
  );

  useEffect(() => {
    if (!selectedId) return;
    const role = roles.find((entry) => entry.id === selectedId) ?? null;
    setDraft(role ? cloneRole(role) : null);
  }, [roles, selectedId]);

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

  if (loading) {
    return <p className="text-sm text-muted-foreground">{t('common.loading')}</p>;
  }

  return (
    <div className="space-y-8">
      <div>
        {!hideHeader && (
          <>
            <h2 className="text-xl font-semibold mb-2">{t('access.title', 'Access control')}</h2>
            <p className="text-sm text-muted-foreground max-w-3xl">
              {t('access.help', 'Roles combine read, write and manage permissions with explicit deny rules. Grants attach a role to a user at a scope.')}
            </p>
          </>
        )}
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
    </div>
  );
};
