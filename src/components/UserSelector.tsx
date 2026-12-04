import React from 'react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { UserAvatar } from './UserAvatar';
import { useUserSettings } from '@/hooks/useUserSettings';
import { useUsersContext, UserWithTrigram } from '@/context/UsersContext';
import { cn } from '@/lib/utils';

interface UserSelectorProps {
  value?: string;
  onChange: (userId: string | undefined) => void;
  className?: string;
}

const UserSelectorInner: React.FC<UserSelectorProps> = ({
  value,
  onChange,
  className
}) => {
  const { userSettings, userId: currentUserId } = useUserSettings();
  const { users, activeUsers, loading } = useUsersContext();

  const isCurrentUser = value && value === currentUserId;

  // Get username by userId from the users list
  const getUserById = (userId: string) => {
    return users.find(u => u.userId === userId);
  };

  const otherUser = value && !isCurrentUser ? getUserById(value) : null;
  const currentUserFromList = users.find(u => u.userId === currentUserId);

  // Archived users stay resolvable for existing tasks, but are only offered
  // when they are the currently assigned user (so editing keeps their value).
  const selectableUsers = React.useMemo(() => {
    let candidates = activeUsers.filter(u => u.userId !== currentUserId);
    if (value && value !== currentUserId && !candidates.some(u => u.userId === value)) {
      const selected = users.find(u => u.userId === value);
      if (selected) candidates = [...candidates, selected];
    }
    return candidates;
  }, [activeUsers, currentUserId, users, value]);

  return (
    <Select value={value || 'unassigned'} onValueChange={(val) => onChange(val === 'unassigned' ? undefined : val)}>
      <SelectTrigger className={cn('w-auto justify-center px-0 h-6 rounded-full border-none bg-transparent hover:bg-accent [&_.lucide-chevron-down]:hidden [&>span:last-child]:hidden', className)}>
        <SelectValue placeholder="Unassigned">
          {isCurrentUser ? (
            <UserAvatar
              username={userSettings.username}
              logo={userSettings.logo}
              size="sm"
              showTooltip={false}
              trigram={(currentUserFromList as UserWithTrigram | undefined)?.trigram}
            />
          ) : otherUser ? (
            <UserAvatar
              username={otherUser.username}
              logo={otherUser.logo}
              size="sm"
              showTooltip={false}
              trigram={(otherUser as UserWithTrigram).trigram}
            />
          ) : value && value !== 'unassigned' ? (
            // Fallback if user not found in list (shouldn't happen normally)
            <div className="h-6 w-6 rounded-full bg-muted flex items-center justify-center">
              <span className="text-xs text-muted-foreground">?</span>
            </div>
          ) : (
            <div className="h-6 w-6 rounded-full bg-muted flex items-center justify-center">
              <span className="text-xs text-muted-foreground">-</span>
            </div>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="unassigned">
          <div className="flex items-center gap-2">
            <div className="h-6 w-6 rounded-full bg-muted flex items-center justify-center">
              <span className="text-xs text-muted-foreground">-</span>
            </div>
            <span className="text-sm">Unassigned</span>
          </div>
        </SelectItem>
        {currentUserId && (
          <SelectItem value={currentUserId}>
            <div className="flex items-center gap-2">
              <UserAvatar
                username={userSettings.username}
                logo={userSettings.logo}
                size="sm"
                showTooltip={false}
                trigram={(currentUserFromList as UserWithTrigram | undefined)?.trigram}
              />
              <span className="text-sm">Myself ({userSettings.username})</span>
            </div>
          </SelectItem>
        )}
        {/* Show active users; archived users only when currently selected */}
        {selectableUsers.map((user) => (
          <SelectItem key={user.userId} value={user.userId}>
            <div className="flex items-center gap-2">
              <UserAvatar
                username={user.username}
                logo={user.logo}
                size="sm"
                showTooltip={false}
                trigram={(user as UserWithTrigram).trigram}
              />
              <span className="text-sm">{user.username}</span>
            </div>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
};

export const UserSelector = React.memo(UserSelectorInner);
