import React from 'react';
import { useTranslation } from 'react-i18next';
import { User } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { useCirclesSnapshot } from '@/hooks/useCircles';
import { resolveRole } from '@/lib/role-path';
import { cn } from '@/lib/utils';

interface RoleLinkBadgeProps {
  roleId?: string;
  className?: string;
}

const RoleLinkBadgeInner: React.FC<RoleLinkBadgeProps> = ({ roleId, className }) => {
  const { t } = useTranslation();
  const circles = useCirclesSnapshot();
  const role = React.useMemo(() => resolveRole(roleId, circles), [circles, roleId]);

  return (
    <Badge
      variant="outline"
      className={cn('max-w-[12rem] cursor-default gap-1', role.missing && 'text-muted-foreground', className)}
      title={role.missing ? t('task.unknownRole') : role.path}
    >
      <User className="h-3 w-3 shrink-0" />
      {role.color && !role.missing && (
        <span
          className="h-2 w-2 shrink-0 rounded-full"
          style={{ backgroundColor: role.color }}
          aria-hidden
        />
      )}
      <span className="truncate">
        {role.missing ? t('task.unknownRole') : (role.name || t('task.unknownRole'))}
      </span>
    </Badge>
  );
};

export const RoleLinkBadge = React.memo(RoleLinkBadgeInner);
