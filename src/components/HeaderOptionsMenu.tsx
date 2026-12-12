import React from 'react';
import { useTranslation } from 'react-i18next';
import { SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useReminderStore } from '@/hooks/useReminders';
import { LanguageSwitcher } from './LanguageSwitcher';
import { CompactnessSelector } from './CompactnessSelector';
import { GlobalFocusModeToggle } from './GlobalFocusModeToggle';
import { NotificationCenter } from './NotificationCenter';
import { UserSection } from './UserSection';

interface HeaderOptionsMenuProps {
  activeViewId: string;
}

/**
 * Compact overflow for secondary header controls on phones: language, card
 * density and focus mode. Below 620px it also folds in the notification list
 * and the profile actions so the header exposes a single right-hand button;
 * the unread count stays visible on that button.
 */
export const HeaderOptionsMenu: React.FC<HeaderOptionsMenuProps> = ({ activeViewId }) => {
  const { t } = useTranslation();
  const { unreadCount } = useReminderStore();
  const [open, setOpen] = React.useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('header.options', 'Header options')}
          className="relative h-11 w-11 md:hidden"
        >
          <SlidersHorizontal className="h-5 w-5" />
          {unreadCount > 0 && (
            <span className="min-[620px]:hidden absolute top-1 right-1 h-4 w-4 rounded-full bg-red-600 flex items-center justify-center text-xs text-white">
              {unreadCount}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[calc(100vw-2rem)] max-w-xs max-h-[min(80vh,680px)] overflow-y-auto p-0 md:hidden"
      >
        {/* Focus first: the fastest way out of a cluttered view */}
        <div className="p-4">
          <div className="space-y-2" onClick={() => setOpen(false)}>
            <div className="text-xs font-medium text-muted-foreground">
              {t('header.focusMode', 'Focus mode')}
            </div>
            <GlobalFocusModeToggle activeViewId={activeViewId} showLabel />
          </div>
        </div>

        {/* Phones: notifications and profile folded into this single menu */}
        <div className="min-[620px]:hidden border-t">
          <NotificationCenter inline onNavigate={() => setOpen(false)} />
          <div className="border-t">
            <UserSection inline />
          </div>
        </div>

        <div className="border-t p-4 space-y-4">
          <div className="space-y-2">
            <div className="text-xs font-medium text-muted-foreground">
              {t('header.language', 'Language')}
            </div>
            <LanguageSwitcher triggerClassName="w-full h-11 justify-start gap-2 px-3" showLabel />
          </div>
          <div className="space-y-2">
            <div className="text-xs font-medium text-muted-foreground">
              {t('header.cardDensity', 'Card density')}
            </div>
            <CompactnessSelector variant="segmented" />
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
};
