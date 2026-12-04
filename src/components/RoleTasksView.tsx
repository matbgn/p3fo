import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { RoleFilterSelector } from '@/components/RoleFilterSelector';
import { useAllTasks } from '@/hooks/useAllTasks';
import { useCircles } from '@/hooks/useCircles';
import { listRoles } from '@/lib/role-path';
import { groupTasksByRole } from '@/lib/role-tasks';
import { cn } from '@/lib/utils';

interface RoleTasksViewProps {
  onFocusOnTask?: (taskId: string) => void;
  /** Controlled role filter; omit to let the view manage its own selection. */
  roleId?: string | null;
  onRoleChange?: (roleId: string | null) => void;
}

/**
 * Plan → Tasks sub-view: role-linked tasks grouped by role, with a role
 * filter, title search and a completed toggle. Reuses the shared role-link
 * predicates so counts and visibility agree with the Roles and Circles views.
 */
export const RoleTasksView: React.FC<RoleTasksViewProps> = ({ onFocusOnTask, roleId, onRoleChange }) => {
  const { t } = useTranslation();
  const { circles } = useCircles();
  const { tasks } = useAllTasks();
  const [internalRoleId, setInternalRoleId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [showCompleted, setShowCompleted] = useState(false);

  const selectedRoleId = roleId === undefined ? internalRoleId : roleId;
  const changeRole = onRoleChange ?? setInternalRoleId;

  const roles = useMemo(() => listRoles(circles), [circles]);

  const groups = useMemo(
    () => groupTasksByRole(tasks, roles, {
      roleId: selectedRoleId,
      search,
      includeCompleted: showCompleted,
      unknownRoleLabel: t('task.unknownRole'),
    }),
    [tasks, roles, selectedRoleId, search, showCompleted, t],
  );

  const total = useMemo(
    () => groups.reduce((count, group) => count + group.tasks.length, 0),
    [groups],
  );

  const hasFilter = Boolean(selectedRoleId || search.trim());

  return (
    <div className="flex h-full flex-col gap-3 px-6 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <RoleFilterSelector selectedRoleId={selectedRoleId} onRoleChange={changeRole} />
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t('roleTasks.searchPlaceholder')}
            className="h-8 w-56 pl-7"
            aria-label={t('roleTasks.searchPlaceholder')}
          />
        </div>
        <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
          <Switch checked={showCompleted} onCheckedChange={setShowCompleted} className="scale-90" />
          {t('roleTasks.showCompleted')}
        </label>
        <Badge variant="secondary" className="shrink-0 text-[10px]">
          {t('roleTasks.taskCount', { count: total })}
        </Badge>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {groups.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <p className="text-sm italic text-muted-foreground">
              {hasFilter ? t('roleTasks.noMatches') : t('roleTasks.empty')}
            </p>
          </div>
        ) : (
          <div className="grid gap-3 pb-4 md:grid-cols-2 xl:grid-cols-3">
            {groups.map((group) => (
              <Card key={group.id} className="flex flex-col">
                <CardHeader className="flex flex-row items-center gap-2 space-y-0 px-3 py-2">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full bg-muted-foreground"
                    style={group.color ? { backgroundColor: group.color } : undefined}
                    aria-hidden
                  />
                  <CardTitle
                    className="min-w-0 flex-1 truncate text-sm"
                    title={group.path || group.name}
                  >
                    {group.path || group.name}
                  </CardTitle>
                  <Badge variant="outline" className="shrink-0 text-[10px]">
                    {group.tasks.length}
                  </Badge>
                </CardHeader>
                <CardContent className="space-y-0.5 px-2 pb-2 pt-0">
                  {group.tasks.map((task) => (
                    <button
                      key={task.id}
                      type="button"
                      onClick={() => onFocusOnTask?.(task.id)}
                      className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs hover:bg-accent/50"
                    >
                      <Badge variant="outline" className="shrink-0 text-[9px]">
                        {t(`status.${task.triageStatus.toLowerCase()}`)}
                      </Badge>
                      <span
                        className={cn(
                          'truncate',
                          task.triageStatus === 'Done' && 'text-muted-foreground line-through',
                        )}
                      >
                        {task.title}
                      </span>
                    </button>
                  ))}
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default RoleTasksView;
