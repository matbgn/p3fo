import React from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Network } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { useScope } from '@/hooks/useScope';
import { CircleMiniMap } from './CircleMiniMap';

export const ScopeMenu: React.FC = () => {
  const { t } = useTranslation();
  const { scope } = useScope();
  const scopeName = scope?.name ?? t('access.workspaceScope', 'Workspace');
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={scopeName}
          title={scopeName}
          className="h-11 min-[850px]:h-9 gap-1 px-1.5 min-[850px]:gap-2 min-[850px]:px-3"
        >
          <Network className="h-4 w-4 shrink-0" />
          <span className="hidden min-[850px]:inline max-w-[140px] truncate">
            {scopeName}
          </span>
          <ChevronDown className="h-3.5 w-3.5 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-3">
        <div className="space-y-3">
          <div className="min-w-0">
            <div className="text-sm font-semibold truncate">{scopeName}</div>
            <div className="text-xs font-medium text-muted-foreground">
              {t('access.circleNavigator', 'Circle navigator')}
            </div>
          </div>
          <CircleMiniMap />
        </div>
      </PopoverContent>
    </Popover>
  );
};
