import React from 'react';
import { useTranslation } from 'react-i18next';
import { User } from 'lucide-react';
import { useCirclesSnapshot } from '@/hooks/useCircles';
import { listRoles } from '@/lib/role-path';
import { HierarchySelect } from '@/components/HierarchySelect';

interface RoleFilterSelectorProps {
  selectedRoleId?: string | null;
  onRoleChange: (roleId: string | null) => void;
}

const RoleFilterSelectorInner: React.FC<RoleFilterSelectorProps> = ({
  selectedRoleId,
  onRoleChange,
}) => {
  const { t } = useTranslation();
  const circles = useCirclesSnapshot();
  const roles = React.useMemo(() => listRoles(circles), [circles]);

  return (
    <HierarchySelect
      options={roles}
      value={selectedRoleId || 'all'}
      onValueChange={(value) => onRoleChange(value === 'all' ? null : value)}
      sentinelValue="all"
      sentinelLabel={t('filters.allRoles')}
      placeholder={t('filters.rolePlaceholder')}
      ariaLabel={t('filters.role')}
      unknownLabel={t('task.unknownRole')}
      icon={<User className="h-3 w-3 shrink-0 text-muted-foreground" />}
      className="w-40"
      depthStep={10}
    />
  );
};

export const RoleFilterSelector = React.memo(RoleFilterSelectorInner);
