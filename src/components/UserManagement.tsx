import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useUsersContext, UserWithTrigram } from '@/context/UsersContext';
import { useAllTasks } from '@/hooks/useAllTasks';
import { useAccess } from '@/hooks/useAccess';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Archive, ArchiveRestore, Trash2, Check, X, Pencil } from 'lucide-react';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import type { AccessEffect, AccessGrantEntity } from '@/lib/access';
import { scopeBearingIds } from '@/lib/scope-tree';
import { formatWorkloadPercentage, parseWorkloadPercentage } from '@/lib/workload-percentage';

interface UserManagementProps {
    /** Omit the built-in title/help block when the caller renders its own header. */
    hideHeader?: boolean;
}

const useInlineEdit = () => {
    const [editingId, setEditingId] = useState<string | null>(null);
    const [value, setValue] = useState("");

    const start = (userId: string, currentValue: string) => {
        setEditingId(userId);
        setValue(currentValue);
    };

    const cancel = () => {
        setEditingId(null);
        setValue("");
    };

    const finish = () => setEditingId(null);

    return { editingId, value, setValue, start, cancel, finish };
};

interface InlineEditActionsProps {
    onSave: () => void;
    onCancel: () => void;
    children: React.ReactNode;
}

const InlineEditActions: React.FC<InlineEditActionsProps> = ({ onSave, onCancel, children }) => (
    <div className="flex items-center gap-1">
        {children}
        <Button size="icon" variant="ghost" className="h-8 w-8 text-green-600" onClick={onSave}>
            <Check className="h-4 w-4" />
        </Button>
        <Button size="icon" variant="ghost" className="h-8 w-8 text-red-600" onClick={onCancel}>
            <X className="h-4 w-4" />
        </Button>
    </div>
);

export const UserManagement: React.FC<UserManagementProps> = ({ hideHeader = false }) => {
    const { t } = useTranslation();
    const { users, loading: usersLoading, deleteUser, updateUser } = useUsersContext();
    const { tasks } = useAllTasks();
    const { roles, grants, circles, rootScopeId, can, saveGrant, deleteGrant } = useAccess();
    const usernameEdit = useInlineEdit();
    const trigramEdit = useInlineEdit();
    const workloadEdit = useInlineEdit();
    const [grantUserId, setGrantUserId] = useState('');
    const [grantRoleId, setGrantRoleId] = useState('');
    const [grantScopeId, setGrantScopeId] = useState(rootScopeId);
    const [grantEffect, setGrantEffect] = useState<AccessEffect>('allow');
    const [grantIncludeDescendants, setGrantIncludeDescendants] = useState(true);
    const [editingGrantId, setEditingGrantId] = useState<string | null>(null);
    const [isNewGrant, setIsNewGrant] = useState(true);
    const [savingGrant, setSavingGrant] = useState(false);
    const [grantMessage, setGrantMessage] = useState<string | null>(null);

    const canManageUsers = can('users', 'manage', rootScopeId);
    const canReadAccess = can('access', 'read', rootScopeId);
    const canManageAccess = can('access', 'manage', rootScopeId);

    const sortedRoles = useMemo(
        () => [...roles].sort((a, b) => Number(b.system) - Number(a.system) || a.name.localeCompare(b.name)),
        [roles],
    );
    const roleById = useMemo(() => new Map(roles.map((role) => [role.id, role])), [roles]);
    const scopes = useMemo(() => {
        const nameById = new Map(circles.map((circle) => [circle.id, circle.name]));
        return scopeBearingIds(circles, rootScopeId).map((id) => ({
            id,
            name: nameById.get(id) ?? (id === rootScopeId ? t('access.workspaceScope', 'Workspace') : id),
        }));
    }, [circles, rootScopeId, t]);
    const scopeById = useMemo(() => new Map(scopes.map((scope) => [scope.id, scope])), [scopes]);
    const grantsByUser = useMemo(() => {
        const map = new Map<string, AccessGrantEntity[]>();
        grants.forEach((grant) => {
            const list = map.get(grant.userId);
            if (list) list.push(grant);
            else map.set(grant.userId, [grant]);
        });
        return map;
    }, [grants]);
    const orphanGrants = useMemo(() => {
        const knownUserIds = new Set(users.map((user) => user.userId));
        return grants.filter((grant) => !knownUserIds.has(grant.userId));
    }, [grants, users]);

    useEffect(() => {
        if (!grantRoleId && sortedRoles.length > 0) setGrantRoleId(sortedRoles[0].id);
        if (!grantUserId && users.length > 0) setGrantUserId(users[0].userId);
    }, [grantRoleId, grantUserId, sortedRoles, users]);

    useEffect(() => {
        if (!scopes.some((scope) => scope.id === grantScopeId)) {
            setGrantScopeId(rootScopeId);
        }
    }, [grantScopeId, rootScopeId, scopes]);

    const editingGrant = editingGrantId ? grants.find((grant) => grant.id === editingGrantId) : undefined;
    const editingRoleName = editingGrant
        ? roleById.get(editingGrant.roleId)?.name ?? editingGrant.roleId
        : '';
    const editingScopeName = editingGrant
        ? scopeById.get(editingGrant.scopeCircleId)?.name ?? editingGrant.scopeCircleId
        : '';

    const selectGrant = (grant: AccessGrantEntity) => {
        setGrantUserId(grant.userId);
        setEditingGrantId(grant.id);
        setIsNewGrant(false);
        setGrantRoleId(grant.roleId);
        setGrantScopeId(grant.scopeCircleId);
        setGrantEffect(grant.effect);
        setGrantIncludeDescendants(grant.includeDescendants);
    };

    const startNewGrant = () => {
        setEditingGrantId(null);
        setIsNewGrant(true);
        setGrantRoleId(sortedRoles[0]?.id ?? '');
        setGrantScopeId(rootScopeId);
        setGrantEffect('allow');
        setGrantIncludeDescendants(true);
    };

    const selectUserForGrant = (userId: string) => {
        setGrantUserId(userId);
        startNewGrant();
    };

    // Calculate task counts per user
    const userTaskCounts = useMemo(() => {
        const counts: Record<string, number> = {};

        // Initialize counts for all users
        users.forEach(user => {
            counts[user.userId] = 0;
        });

        // Count tasks
        tasks.forEach(task => {
            if (task.userId && counts[task.userId] !== undefined) {
                counts[task.userId]++;
            }
        });

        return counts;
    }, [users, tasks]);

    const sortedUsers = useMemo(
        () => [...users].sort((a, b) => Number(Boolean(a.archived)) - Number(Boolean(b.archived))),
        [users],
    );

    const handleDeleteUser = async (userId: string, username: string) => {
        if (window.confirm(t('userManagement.deleteConfirm', { name: username }))) {
            try {
                await deleteUser(userId);
            } catch (error) {
                console.error('Failed to delete user:', error);
                alert(t('userManagement.deleteFailed'));
            }
        }
    };

    const handleArchiveUser = async (userId: string, username: string) => {
        if (window.confirm(t('userManagement.archiveConfirm', { name: username }))) {
            try {
                await updateUser(userId, { archived: true });
            } catch (error) {
                console.error('Failed to archive user:', error);
                alert(t('userManagement.archiveFailed'));
            }
        }
    };

    const handleRestoreUser = async (userId: string, username: string) => {
        if (window.confirm(t('userManagement.restoreConfirm', { name: username }))) {
            try {
                await updateUser(userId, { archived: false });
            } catch (error) {
                console.error('Failed to restore user:', error);
                alert(t('userManagement.restoreFailed'));
            }
        }
    };

    const saveUsername = async (userId: string) => {
        const username = usernameEdit.value.trim();
        if (!username) {
            alert(t('userManagement.usernameInvalid'));
            return;
        }
        try {
            await updateUser(userId, { username });
            usernameEdit.finish();
        } catch (error) {
            console.error('Failed to update username:', error);
            alert(t('userManagement.usernameUpdateFailed'));
        }
    };

    const saveTrigram = async (userId: string) => {
        try {
            await updateUser(userId, { trigram: trigramEdit.value });
            trigramEdit.finish();
        } catch (error) {
            console.error('Failed to update trigram:', error);
            alert(t('userManagement.workloadUpdateFailed'));
        }
    };

    const saveWorkload = async (userId: string) => {
        try {
            const workload = parseWorkloadPercentage(workloadEdit.value);
            if (workload === null) {
                alert(t('userManagement.workloadInvalid'));
                return;
            }
            await updateUser(userId, { workload });
            workloadEdit.finish();
        } catch (error) {
            console.error('Failed to update workload:', error);
            alert(t('userManagement.workloadUpdateFailed'));
        }
    };

    const submitGrant = async () => {
        if (!canManageAccess || !grantUserId || !grantRoleId || !grantScopeId) return;
        setSavingGrant(true);
        setGrantMessage(null);
        try {
            const now = new Date().toISOString();
            const existing = !isNewGrant && editingGrantId ? grants.find((entry) => entry.id === editingGrantId) : undefined;
            const id = existing?.id ?? crypto.randomUUID();
            const grant: AccessGrantEntity = {
                id,
                userId: grantUserId,
                roleId: grantRoleId,
                scopeCircleId: grantScopeId,
                effect: grantEffect,
                includeDescendants: grantIncludeDescendants,
                createdBy: existing?.createdBy ?? 'admin',
                createdAt: existing?.createdAt ?? now,
                updatedAt: now,
            };
            await saveGrant(grant);
            if (isNewGrant) {
                startNewGrant();
                setGrantMessage(t('access.grantAdded', 'Access grant added.'));
            } else {
                setEditingGrantId(id);
                setGrantMessage(t('access.grantSaved', 'Access grant saved.'));
            }
        } catch (error) {
            setGrantMessage(error instanceof Error ? error.message : String(error));
        } finally {
            setSavingGrant(false);
        }
    };

    const removeGrant = async (grant: AccessGrantEntity) => {
        if (!canManageAccess) return;
        if (!window.confirm(t('access.deleteGrantConfirm', 'Delete this access grant?'))) return;
        setSavingGrant(true);
        setGrantMessage(null);
        try {
            await deleteGrant(grant.id);
            if (editingGrantId === grant.id) startNewGrant();
            setGrantMessage(t('access.grantDeleted', 'Access grant deleted.'));
        } catch (error) {
            setGrantMessage(error instanceof Error ? error.message : String(error));
        } finally {
            setSavingGrant(false);
        }
    };

    if (usersLoading) {
        return <div className="text-center py-4">{t('userManagement.loading')}</div>;
    }

    const columnCount = 5 + (canReadAccess ? 1 : 0) + (canManageUsers ? 1 : 0);

    return (
        <div className="space-y-4">
            {!hideHeader && (
                <>
                    <h2 className="text-xl font-semibold">{t('userManagement.title')}</h2>
                    <p className="text-sm text-muted-foreground">
                        {t('userManagement.help')}
                    </p>
                </>
            )}

            {canManageAccess && (
                <div className="space-y-2">
                    <div className="flex items-center justify-between gap-3">
                        <p className="text-sm font-medium">
                            {isNewGrant
                                ? t('userManagement.addAccessTitle', 'Add an access')
                                : t('userManagement.editAccessTitle', {
                                    role: editingRoleName,
                                    scope: editingScopeName,
                                    defaultValue: 'Edit access',
                                })}
                        </p>
                        {!isNewGrant && (
                            <Button type="button" variant="outline" size="sm" onClick={startNewGrant} disabled={savingGrant}>
                                {t('userManagement.cancelEdit', 'Cancel edit')}
                            </Button>
                        )}
                    </div>
                    {!isNewGrant && (
                        <p className="text-xs text-amber-600">
                            {t('userManagement.editAccessWarning', 'You are editing an existing grant. To add a new one, cancel and use Add.')}
                        </p>
                    )}
                    <div className="grid gap-3 rounded-lg border p-4 md:grid-cols-6">
                        <div className="md:col-span-2">
                            <label htmlFor="um-grant-user" className="text-sm font-medium">
                                {t('access.user', 'User')}
                            </label>
                            <select
                                id="um-grant-user"
                                className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
                                value={grantUserId}
                                onChange={(event) => selectUserForGrant(event.target.value)}
                                disabled={!isNewGrant}
                            >
                                {users.map((user) => (
                                    <option key={user.userId} value={user.userId}>
                                        {user.username} {user.trigram ? `(${user.trigram})` : ''}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label htmlFor="um-grant-role" className="text-sm font-medium">
                                {t('access.role', 'Role')}
                            </label>
                            <select
                                id="um-grant-role"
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
                            <label htmlFor="um-grant-scope" className="text-sm font-medium">
                                {t('access.scope', 'Scope')}
                            </label>
                            <select
                                id="um-grant-scope"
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
                            <label htmlFor="um-grant-effect" className="text-sm font-medium">
                                {t('access.effectLabel', 'Effect')}
                            </label>
                            <select
                                id="um-grant-effect"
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
                            <Button type="button" onClick={() => void submitGrant()} disabled={savingGrant}>
                                {isNewGrant ? t('access.addGrant', 'Add') : t('access.editGrant', 'Edit')}
                            </Button>
                        </div>
                    </div>
                    <p className="text-xs text-muted-foreground">
                        {t('userManagement.multiGrantHelp')}
                    </p>
                    {grantMessage && <p className="text-sm text-muted-foreground">{grantMessage}</p>}
                </div>
            )}

            <div className="border rounded-md">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>{t('userManagement.colUser')}</TableHead>
                            <TableHead>{t('userManagement.colTrigram')}</TableHead>
                            <TableHead>{t('userManagement.colWorkload')}</TableHead>
                            <TableHead>{t('userManagement.colUserId')}</TableHead>
                            <TableHead className="text-center">{t('userManagement.colAssignedTasks')}</TableHead>
                            {canReadAccess && <TableHead>{t('userManagement.colAccess')}</TableHead>}
                            {canManageUsers && <TableHead className="text-right">{t('userManagement.colActions')}</TableHead>}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {users.length === 0 ? (
                            <TableRow>
                                <TableCell colSpan={columnCount} className="text-center py-8 text-muted-foreground">
                                    {t('userManagement.noUsers')}
                                </TableCell>
                            </TableRow>
                        ) : (
                            sortedUsers.map((user) => {
                                const taskCount = userTaskCounts[user.userId] || 0;
                                const isDangling = taskCount === 0;
                                const userGrants = grantsByUser.get(user.userId) ?? [];

                                return (
                                    <TableRow
                                        key={user.userId}
                                        className={`transition-colors ${canManageAccess && isNewGrant ? 'cursor-pointer hover:bg-muted/40 ' : ''}${user.archived ? 'opacity-60 ' : ''}${canManageAccess && grantUserId === user.userId ? 'bg-primary/5' : ''}`}
                                        onClick={() => {
                                            if (canManageAccess && isNewGrant) selectUserForGrant(user.userId);
                                        }}
                                    >
                                        <TableCell>
                                            <div className="flex items-center gap-3">
                                                <Avatar className="h-8 w-8">
                                                    <AvatarImage src={user.logo} alt={user.username} />
                                                    <AvatarFallback>
                                                        {(user as UserWithTrigram).trigram || user.username.slice(0, 2).toUpperCase()}
                                                    </AvatarFallback>
                                                </Avatar>
                                                {canManageUsers && usernameEdit.editingId === user.userId ? (
                                                    <div onClick={(event) => event.stopPropagation()}>
                                                        <InlineEditActions
                                                            onSave={() => void saveUsername(user.userId)}
                                                            onCancel={usernameEdit.cancel}
                                                        >
                                                            <Input
                                                                value={usernameEdit.value}
                                                                onChange={(e) => usernameEdit.setValue(e.target.value)}
                                                                className="h-8 w-40"
                                                                autoFocus
                                                                onKeyDown={(e) => {
                                                                    if (e.key === 'Enter') saveUsername(user.userId);
                                                                    if (e.key === 'Escape') usernameEdit.cancel();
                                                                }}
                                                            />
                                                        </InlineEditActions>
                                                    </div>
                                                ) : (
                                                    <span
                                                        className={`font-medium ${canManageUsers ? 'cursor-pointer rounded px-1 -mx-1 hover:bg-muted' : ''}`}
                                                        onDoubleClick={(event) => {
                                                            if (canManageUsers) {
                                                                event.stopPropagation();
                                                                usernameEdit.start(user.userId, user.username);
                                                            }
                                                        }}
                                                        title={canManageUsers ? t('userManagement.doubleClickEdit') : undefined}
                                                    >
                                                        {user.username}
                                                    </span>
                                                )}
                                                {user.archived && (
                                                    <Badge variant="outline">{t('userManagement.archived')}</Badge>
                                                )}
                                            </div>
                                        </TableCell>
                                        <TableCell onClick={(event) => event.stopPropagation()}>
                                            {canManageUsers && trigramEdit.editingId === user.userId ? (
                                                <InlineEditActions
                                                    onSave={() => void saveTrigram(user.userId)}
                                                    onCancel={trigramEdit.cancel}
                                                >
                                                    <Input
                                                        value={trigramEdit.value}
                                                        onChange={(e) => trigramEdit.setValue(e.target.value.toUpperCase().slice(0, 3))}
                                                        className="w-16 h-8 font-mono uppercase"
                                                        maxLength={3}
                                                        autoFocus
                                                        onKeyDown={(e) => {
                                                            if (e.key === 'Enter') saveTrigram(user.userId);
                                                            if (e.key === 'Escape') trigramEdit.cancel();
                                                        }}
                                                    />
                                                </InlineEditActions>
                                            ) : (
                                                <div
                                                    className={`font-mono bg-muted/50 px-2 py-1 rounded w-fit ${canManageUsers ? 'cursor-pointer hover:bg-muted' : ''}`}
                                                    onDoubleClick={() => canManageUsers && trigramEdit.start(user.userId, (user as UserWithTrigram).trigram || t('userManagement.noTrigram'))}
                                                    title={canManageUsers ? t('userManagement.doubleClickEdit') : undefined}
                                                >
                                                    {(user as UserWithTrigram).trigram || t('userManagement.noTrigram')}
                                                </div>
                                            )}
                                        </TableCell>
                                        <TableCell onClick={(event) => event.stopPropagation()}>
                                            {canManageUsers && workloadEdit.editingId === user.userId ? (
                                                <InlineEditActions
                                                    onSave={() => void saveWorkload(user.userId)}
                                                    onCancel={workloadEdit.cancel}
                                                >
                                                    <Input
                                                        type="number"
                                                        min="0"
                                                        max="100"
                                                        step="0.01"
                                                        value={workloadEdit.value}
                                                        onChange={(e) => workloadEdit.setValue(e.target.value)}
                                                        className="w-20 h-8"
                                                        autoFocus
                                                        onKeyDown={(e) => {
                                                            if (e.key === 'Enter') saveWorkload(user.userId);
                                                            if (e.key === 'Escape') workloadEdit.cancel();
                                                        }}
                                                    />
                                                    <span className="text-xs">%</span>
                                                </InlineEditActions>
                                            ) : (
                                                <div
                                                    className={`bg-muted/50 px-2 py-1 rounded w-fit ${canManageUsers ? 'cursor-pointer hover:bg-muted' : ''}`}
                                                    onDoubleClick={() => canManageUsers && workloadEdit.start(user.userId, formatWorkloadPercentage(user.workload ?? 60))}
                                                    title={canManageUsers ? t('userManagement.doubleClickEdit') : undefined}
                                                >
                                                    {formatWorkloadPercentage(user.workload ?? 60)}%
                                                </div>
                                            )}
                                        </TableCell>
                                        <TableCell className="font-mono text-xs text-muted-foreground">
                                            {user.userId}
                                        </TableCell>
                                        <TableCell className="text-center">
                                            <Badge variant={taskCount > 0 ? "secondary" : "outline"}>
                                                {taskCount}
                                            </Badge>
                                        </TableCell>
                                        {canReadAccess && (
                                            <TableCell>
                                                <div className="flex flex-col gap-1">
                                                    {userGrants.length === 0 && (
                                                        <span className="text-xs text-muted-foreground">{t('userManagement.noAccess')}</span>
                                                    )}
                                                    {userGrants.map((grant) => {
                                                        const role = roleById.get(grant.roleId);
                                                        const scope = scopeById.get(grant.scopeCircleId);
                                                        return (
                                                            <div
                                                                key={grant.id}
                                                                className={`flex items-center gap-1 text-xs rounded px-1 -mx-1 ${canManageAccess ? (editingGrantId === grant.id ? 'bg-primary/10' : 'cursor-pointer hover:bg-muted/60') : ''}`}
                                                                onClick={(event) => {
                                                                    if (!canManageAccess) return;
                                                                    event.stopPropagation();
                                                                    selectGrant(grant);
                                                                }}
                                                                title={canManageAccess ? t('access.editGrant', 'Edit') : undefined}
                                                            >
                                                                <Badge variant={grant.effect === 'deny' ? 'destructive' : 'secondary'}>
                                                                    {role?.name ?? grant.roleId}
                                                                </Badge>
                                                                <span className="text-muted-foreground">
                                                                    {scope?.name ?? grant.scopeCircleId}
                                                                </span>
                                                                {grant.includeDescendants && (
                                                                    <span className="text-muted-foreground">
                                                                        · {t('access.includeDescendants', 'Sub-circles')}
                                                                    </span>
                                                                )}
                                                                {grant.effect === 'deny' && (
                                                                    <Badge variant="outline">{t('access.effect.deny', 'Deny')}</Badge>
                                                                )}
                                                                {canManageAccess && (
                                                                    <Button
                                                                        size="icon"
                                                                        variant="ghost"
                                                                        className="h-6 w-6"
                                                                        onClick={(event) => {
                                                                            event.stopPropagation();
                                                                            selectGrant(grant);
                                                                        }}
                                                                        title={t('access.editGrant', 'Edit')}
                                                                    >
                                                                        <Pencil className="h-3 w-3" />
                                                                    </Button>
                                                                )}
                                                                {canManageAccess && (
                                                                    <Button
                                                                        size="icon"
                                                                        variant="ghost"
                                                                        className="h-6 w-6 text-destructive hover:text-destructive/90"
                                                                        onClick={(event) => {
                                                                            event.stopPropagation();
                                                                            void removeGrant(grant);
                                                                        }}
                                                                        disabled={savingGrant}
                                                                        title={t('userManagement.removeAccess')}
                                                                    >
                                                                        <X className="h-3 w-3" />
                                                                    </Button>
                                                                )}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            </TableCell>
                                        )}
                                        {canManageUsers && (
                                            <TableCell className="text-right" onClick={(event) => event.stopPropagation()}>
                                                <div className="flex items-center justify-end gap-1">
                                                    {user.archived ? (
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            className="text-green-600 hover:text-green-700 hover:bg-green-600/10"
                                                            onClick={() => handleRestoreUser(user.userId, user.username)}
                                                            title={t('userManagement.restoreUser')}
                                                        >
                                                            <ArchiveRestore className="h-4 w-4" />
                                                        </Button>
                                                    ) : (
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            onClick={() => handleArchiveUser(user.userId, user.username)}
                                                            title={t('userManagement.archiveUser')}
                                                        >
                                                            <Archive className="h-4 w-4" />
                                                        </Button>
                                                    )}
                                                    {isDangling ? (
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            className="text-destructive hover:text-destructive/90 hover:bg-destructive/10"
                                                            onClick={() => handleDeleteUser(user.userId, user.username)}
                                                            title={t('userManagement.deleteUser')}
                                                        >
                                                            <Trash2 className="h-4 w-4" />
                                                        </Button>
                                                    ) : (
                                                        <span className="text-xs text-muted-foreground italic px-2">
                                                            {t('userManagement.cannotDelete')}
                                                        </span>
                                                    )}
                                                </div>
                                            </TableCell>
                                        )}
                                    </TableRow>
                                );
                            })
                        )}
                    </TableBody>
                </Table>
            </div>

            {canReadAccess && orphanGrants.length > 0 && (
                <div className="space-y-2 rounded-md border p-4">
                    <h3 className="text-sm font-medium">
                        {t('userManagement.orphanGrantsTitle', 'Grants for unknown users')}
                    </h3>
                    <p className="text-xs text-muted-foreground">
                        {t('userManagement.orphanGrantsHelp', 'These grants reference users that no longer exist. Review and remove them so stale access is not left behind.')}
                    </p>
                    <div className="flex flex-col gap-1">
                        {orphanGrants.map((grant) => {
                            const role = roleById.get(grant.roleId);
                            const scope = scopeById.get(grant.scopeCircleId);
                            return (
                                <div key={grant.id} className="flex flex-wrap items-center gap-2 text-xs">
                                    <span className="font-mono text-muted-foreground">{grant.userId}</span>
                                    <Badge variant={grant.effect === 'deny' ? 'destructive' : 'secondary'}>
                                        {role?.name ?? grant.roleId}
                                    </Badge>
                                    <span className="text-muted-foreground">{scope?.name ?? grant.scopeCircleId}</span>
                                    {grant.includeDescendants && (
                                        <span className="text-muted-foreground">· {t('access.includeDescendants', 'Sub-circles')}</span>
                                    )}
                                    {grant.effect === 'deny' && (
                                        <Badge variant="outline">{t('access.effect.deny', 'Deny')}</Badge>
                                    )}
                                    {canManageAccess && (
                                        <Button
                                            size="icon"
                                            variant="ghost"
                                            className="h-6 w-6 text-destructive hover:text-destructive/90"
                                            onClick={() => void removeGrant(grant)}
                                            disabled={savingGrant}
                                            title={t('userManagement.removeAccess')}
                                        >
                                            <X className="h-3 w-3" />
                                        </Button>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}
        </div>
    );
};
