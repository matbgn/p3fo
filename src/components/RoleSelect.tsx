import React from 'react';
import { useTranslation } from 'react-i18next';
import { User } from 'lucide-react';
import { useCircles } from '@/hooks/useCircles';
import { listRoles } from '@/lib/role-path';
import { HierarchySelect } from '@/components/HierarchySelect';

interface RoleSelectProps {
  value?: string;
  onChange: (roleId?: string) => void;
  className?: string;
}

const RoleSelectInner: React.FC<RoleSelectProps> = ({ value, onChange, className }) => {
  const { t } = useTranslation();
  const { circles } = useCircles();

  const roles = React.useMemo(() => listRoles(circles), [circles]);

  return (
    <HierarchySelect
      options={roles}
      value={value || 'none'}
      onValueChange={(next) => onChange(next === 'none' ? undefined : next)}
      sentinelValue="none"
      sentinelLabel={t('task.noRole')}
      placeholder={t('task.rolePlaceholder')}
      unknownLabel={t('task.unknownRole')}
      icon={<User className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
      showColor
      className={className}
      depthStep={12}
    />
  );
};

export const RoleSelect = React.memo(RoleSelectInner);
