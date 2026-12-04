import React, { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  useReactTable,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  ColumnDef,
  flexRender,
  SortingState,
} from '@tanstack/react-table';
import { CircleEntity, RoleAssignment } from '@/lib/persistence-types';
import { useCircles } from '@/hooks/useCircles';
import { useAllTasks } from '@/hooks/useAllTasks';
import { useUsersContext, UserWithTrigram } from '@/context/UsersContext';
import { getCircleParent } from '@/lib/role-path';
import { isActiveLinkedTask } from '@/lib/filter-merge';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { UserAvatar } from '@/components/UserAvatar';
import { Button } from '@/components/ui/button';
import { ChevronDown, ChevronRight, MinusCircle, PlusCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

type RoleRow = {
  id: string;
  name: string;
  circleName: string;
  circleId: string;
  assignments: RoleAssignment[];
  linkedTaskCount: number;
};

type RoleTableView = 'list' | 'byUser';

interface RolesTableProps {
  /** Jump to the Plan → Tasks view filtered on this role. */
  onShowRoleTasks?: (roleId: string) => void;
}

const INVOLVEMENT_KEY: Record<string, string> = {
  P: 'circles.involvement.P',
  CP: 'circles.involvement.CP',
  PA: 'circles.involvement.PA',
  F: 'circles.involvement.F',
  A: 'circles.involvement.A',
  R: 'circles.involvement.R',
};

const AssignmentBadges: React.FC<{ assignments: RoleAssignment[]; users: UserWithTrigram[]; t: (key: string) => string }> = ({ assignments, users, t }) => {
  if (!assignments || assignments.length === 0) {
    return <span className="text-muted-foreground italic">{t('roles.unassigned')}</span>;
  }
  return (
    <div className="flex gap-2 flex-wrap items-center">
      {assignments.map((a, i) => {
        const user = users.find(u => u.userId === a.userId);
        if (!user) return null;
        return (
          <Badge key={`${a.userId}-${i}`} variant="outline" className="flex items-center gap-1 px-2 py-1">
            <UserAvatar username={user.username} size="sm" trigram={user.trigram} showTooltip={false} />
            <span className="text-xs">{INVOLVEMENT_KEY[a.involvementType] ? t(INVOLVEMENT_KEY[a.involvementType]) : a.involvementType}</span>
          </Badge>
        );
      })}
    </div>
  );
};

export const RolesTable: React.FC<RolesTableProps> = ({ onShowRoleTasks }) => {
  const { t } = useTranslation();
  const { circles } = useCircles();
  const { users } = useUsersContext();
  const { tasks } = useAllTasks();

  const linkedTaskCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of tasks) {
      if (!isActiveLinkedTask(task)) continue;
      const roleId = task.roleId;
      if (!roleId) continue;
      counts.set(roleId, (counts.get(roleId) ?? 0) + 1);
    }
    return counts;
  }, [tasks]);

  const roles = useMemo<RoleRow[]>(() => {
    const circleMap = new Map<string, CircleEntity>();
    circles.forEach(c => circleMap.set(c.id, c));

    return circles
      .filter(c => c.nodeType === 'role')
      .map(c => {
        const parent = getCircleParent(c, circleMap, t);
        return {
          id: c.id,
          name: c.name,
          circleName: parent.name,
          circleId: parent.id,
          assignments: c.assignments || [],
          linkedTaskCount: linkedTaskCounts.get(c.id) ?? 0,
        };
      });
  }, [circles, linkedTaskCounts, t]);

  const [globalFilter, setGlobalFilter] = useState('');
  const [sorting, setSorting] = useState<SortingState>([{ id: 'name', desc: false }]);
  const [view, setView] = useState<RoleTableView>('list');

  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());

  const toggleGroup = (groupId: string) => {
    setCollapsedGroups(prev => {
      const next = new Set(prev);
      if (next.has(groupId)) {
        next.delete(groupId);
      } else {
        next.add(groupId);
      }
      return next;
    });
  };

  const expandAll = () => setCollapsedGroups(new Set());
  const collapseAll = (groupIds: string[]) => setCollapsedGroups(new Set(groupIds));

  const columns = useMemo<ColumnDef<RoleRow>[]>(() => [
    {
      accessorKey: 'name',
      header: () => t('roles.roleName'),
      cell: info => <span className="font-medium">{info.getValue<string>()}</span>,
    },
    {
      accessorKey: 'circleName',
      header: () => t('roles.circleGroup'),
      cell: info => info.getValue<string>(),
    },
    {
      id: 'assignments',
      accessorKey: 'assignments',
      header: () => t('roles.roleAssignments'),
      cell: info => <AssignmentBadges assignments={info.getValue<RoleAssignment[]>()} users={users} t={t} />,
      filterFn: (row, _columnId, filterValue) => {
        if (!filterValue) return true;
        const val = String(filterValue).toLowerCase();
        const assignments = row.original.assignments;
        if (!assignments) return false;
        return assignments.some(a => {
          const user = users.find(u => u.userId === a.userId);
          return (
            (user?.username.toLowerCase() || '').includes(val) ||
            (user?.trigram.toLowerCase() || '').includes(val) ||
            a.involvementType.toLowerCase().includes(val)
          );
        });
      },
      enableColumnFilter: true,
    },
    {
      accessorKey: 'linkedTaskCount',
      header: () => t('roles.linkedTasks'),
      cell: info => {
        const count = info.getValue<number>();
        const roleId = info.row.original.id;
        if (count > 0 && onShowRoleTasks) {
          return (
            <Button
              variant="secondary"
              size="sm"
              className="h-6 px-2 text-xs"
              title={t('roles.linkedTasksHelp')}
              onClick={() => onShowRoleTasks(roleId)}
            >
              {count}
            </Button>
          );
        }
        return (
          <Badge
            variant={count > 0 ? 'secondary' : 'outline'}
            className="cursor-help"
            title={t('roles.linkedTasksHelp')}
          >
            {count}
          </Badge>
        );
      },
    },
  ], [users, t, onShowRoleTasks]);

  const table = useReactTable({
    data: roles,
    columns,
    state: {
      globalFilter,
      sorting,
    },
    onGlobalFilterChange: setGlobalFilter,
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    globalFilterFn: (row, _columnId, filterValue) => {
      const search = String(filterValue).toLowerCase();
      const role = row.original;
      if (role.name.toLowerCase().includes(search)) return true;
      if (role.circleName.toLowerCase().includes(search)) return true;
      if (role.assignments.some(a => {
        const user = users.find(u => u.userId === a.userId);
        return (
          (user?.username.toLowerCase() || '').includes(search) ||
          (user?.trigram.toLowerCase() || '').includes(search) ||
          a.involvementType.toLowerCase().includes(search)
        );
      })) return true;
      return false;
    },
  });

  const filteredRows = table.getFilteredRowModel().rows;

  const groupedByUser = useMemo(() => {
    const map = new Map<string, { user: UserWithTrigram | null; rows: typeof filteredRows }>();
    const unassigned: typeof filteredRows = [];

    filteredRows.forEach(r => {
      if (!r.original.assignments || r.original.assignments.length === 0) {
        unassigned.push(r);
      } else {
        r.original.assignments.forEach(a => {
          const user = users.find(u => u.userId === a.userId);
          const userId = user?.userId || `unknown-${a.userId}`;
          const entry = map.get(userId);
          if (entry) {
            if (!entry.rows.some(row => row.original.id === r.original.id)) {
              entry.rows.push(r);
            }
          } else {
            map.set(userId, { user: user || null, rows: [r] });
          }
        });
      }
    });

    if (unassigned.length > 0) {
      map.set('unassigned', { user: null, rows: unassigned });
    }

    return Array.from(map.values()).sort((a, b) => {
      const aName = a.user?.username || 'Unassigned';
      const bName = b.user?.username || 'Unassigned';
      return aName.localeCompare(bName);
    });
  }, [filteredRows, users]);

  React.useEffect(() => {
    setCollapsedGroups(new Set());
  }, [view, globalFilter]);

  const renderListTable = () => (
    <Table>
      <TableHeader>
        {table.getHeaderGroups().map(hg => (
          <React.Fragment key={hg.id}>
            <TableRow>
              {hg.headers.map(header => (
                <TableHead
                  key={header.id}
                  onClick={header.column.getToggleSortingHandler()}
                  className="cursor-pointer select-none"
                >
                  <div className="flex items-center gap-1">
                    {flexRender(header.column.columnDef.header, header.getContext())}
                    {header.column.getIsSorted() === 'asc' && <span>↑</span>}
                    {header.column.getIsSorted() === 'desc' && <span>↓</span>}
                  </div>
                </TableHead>
              ))}
            </TableRow>
            <TableRow className="border-b-0">
              {hg.headers.map(header => (
                <TableHead key={`${header.id}-filter`} className="pt-0 pb-2">
                  {header.column.getCanFilter() ? (
                    <Input
                      placeholder={`${t('roles.filterPrefix')} ${t('roles.roleAssignments')}...`}
                      value={(header.column.getFilterValue() as string) || ''}
                      onChange={e => header.column.setFilterValue(e.target.value)}
                      className="h-7 text-xs w-full"
                    />
                  ) : null}
                </TableHead>
              ))}
            </TableRow>
          </React.Fragment>
        ))}
      </TableHeader>
      <TableBody>
        {filteredRows.length === 0 ? (
          <TableRow>
            <TableCell colSpan={columns.length} className="text-center text-muted-foreground py-8">
              {t('roles.noRolesMatch')}
            </TableCell>
          </TableRow>
        ) : (
          filteredRows.map(row => (
            <TableRow key={row.id}>
              {row.getVisibleCells().map(cell => (
                <TableCell key={cell.id}>
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </TableCell>
              ))}
            </TableRow>
          ))
        )}
      </TableBody>
    </Table>
  );

  const renderByUserView = () => {
    const allGroupIds = groupedByUser.map(g => g.user?.userId || 'unassigned');
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={expandAll}>
            <PlusCircle className="w-4 h-4 mr-1" /> {t('roles.expandAll')}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => collapseAll(allGroupIds)}>
            <MinusCircle className="w-4 h-4 mr-1" /> {t('roles.collapseAll')}
          </Button>
        </div>
        {groupedByUser.length === 0 ? (
          <p className="text-center text-muted-foreground py-8">{t('roles.noRolesMatch')}</p>
        ) : (
          groupedByUser.map(group => {
            const groupId = group.user?.userId || 'unassigned';
            const isCollapsed = collapsedGroups.has(groupId);
            return (
              <div key={groupId}>
                <button
                  className="w-full flex items-center gap-2 text-left group mb-2"
                  onClick={() => toggleGroup(groupId)}
                >
                  {isCollapsed ? (
                    <ChevronRight className="w-4 h-4 text-muted-foreground group-hover:text-foreground transition-colors" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-muted-foreground group-hover:text-foreground transition-colors" />
                  )}
                  <div className={cn(
                    "flex items-center gap-2 text-base font-semibold transition-colors",
                    isCollapsed ? "text-muted-foreground" : "text-primary"
                  )}>
                    {group.user ? (
                      <>
                        <UserAvatar
                          username={group.user.username}
                          size="sm"
                          trigram={group.user.trigram}
                          showTooltip={false}
                        />
                        {group.user.username}
                      </>
                    ) : (
                      <span className="italic">{t('roles.unassigned')}</span>
                    )}
                  </div>
                  <Badge variant="secondary" className="text-xs">{group.rows.length}</Badge>
                </button>
                {!isCollapsed && (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('roles.roleName')}</TableHead>
                        <TableHead>{t('roles.circleGroup')}</TableHead>
                        <TableHead>{t('roles.involvement')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {group.rows.map(row => {
                        const relevantAssignments = row.original.assignments.filter(a => {
                          if (!group.user) return true;
                          return a.userId === group.user.userId;
                        });
                        return (
                          <TableRow key={row.id}>
                            <TableCell className="font-medium">{row.original.name}</TableCell>
                            <TableCell>{row.original.circleName}</TableCell>
                            <TableCell>
                              {relevantAssignments.length > 0 ? (
                                <div className="flex gap-1 flex-wrap">
                                  {relevantAssignments.map((a, i) => (
                                    <Badge key={i} variant="secondary" className="text-xs">
                                      {INVOLVEMENT_KEY[a.involvementType] ? t(INVOLVEMENT_KEY[a.involvementType]) : a.involvementType}
                                    </Badge>
                                  ))}
                                </div>
                              ) : (
                                <span className="text-muted-foreground italic">—</span>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </div>
            );
          })
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4 h-full flex flex-col">
      <div className="flex justify-between items-center flex-wrap gap-3 shrink-0">
        <div className="flex items-center gap-2">
          <Input
            placeholder={t('roles.searchPlaceholder')}
            value={globalFilter}
            onChange={e => setGlobalFilter(e.target.value)}
            className="w-64"
          />
        </div>
        <div className="flex items-center gap-3">
          <span className="text-sm text-muted-foreground">
            {t('roles.roleCount', { count: filteredRows.length })}
          </span>
          <ToggleGroup
            type="single"
            value={view}
            onValueChange={(value) => value && setView(value as RoleTableView)}
            aria-label={t('roles.rolesViewAria')}
          >
            <ToggleGroupItem value="list" aria-label={t('roles.listViewAria')}>
              {t('roles.viewList')}
            </ToggleGroupItem>
            <ToggleGroupItem value="byUser" aria-label={t('roles.byUserAria')}>
              {t('roles.viewByUser')}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-auto">
        {view === 'list' && renderListTable()}
        {view === 'byUser' && renderByUserView()}
      </div>
    </div>
  );
};