import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { UserAvatar } from '@/components/UserAvatar';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import type { BoardPresenceParticipant } from '@/lib/board-presence';
import { isCardAnonymous } from '@/lib/board-cards';
import { isCardHiddenFromViewer } from '@/lib/board-snapshots';
import type { FertilizationCard } from '@/lib/persistence-types';

interface BoardPresenceRosterProps {
  participants: BoardPresenceParticipant[];
  cards: Array<Pick<FertilizationCard, 'authorId' | 'isAnonymous' | 'isRevealed' | 'ownerId'>>;
  users: Array<{ userId: string; logo?: string }>;
  hiddenEdition: boolean;
  currentUserId: string;
}

const MAX_VISIBLE = 5;

export const BoardPresenceRoster: React.FC<BoardPresenceRosterProps> = React.memo(({
  participants,
  cards,
  users,
  hiddenEdition,
  currentUserId,
}) => {
  const { t } = useTranslation();
  const visible = useMemo(() => participants.slice(0, MAX_VISIBLE), [participants]);
  const overflow = participants.length - visible.length;
  // Avatars are resolved from the users list instead of the awareness state so
  // the large logo data URL is not rebroadcast on every cursor update. The
  // awareness fallback keeps avatars for peers running an older client.
  const logoByUserId = useMemo(() => {
    const map = new Map<string, string | undefined>();
    for (const user of users) {
      if (user.userId) map.set(user.userId, user.logo);
    }
    return map;
  }, [users]);

  // Count only cards the viewer can see: unrevealed cards in hidden edition
  // must not leak their author through the roster. Only visible participants
  // can display a count, so skip tallying everyone else.
  const cardCountByUser = useMemo(() => {
    const counts = new Map<string, number>();
    const visibleUserIds = new Set<string>();
    for (const participant of visible) {
      if (participant.userId) visibleUserIds.add(participant.userId);
    }
    if (visibleUserIds.size === 0) return counts;
    for (const card of cards) {
      const authorId = isCardAnonymous(card) ? null : card.authorId;
      if (!authorId || !visibleUserIds.has(authorId)) continue;
      if (isCardHiddenFromViewer(hiddenEdition, card, currentUserId)) continue;
      counts.set(authorId, (counts.get(authorId) ?? 0) + 1);
    }
    return counts;
  }, [cards, currentUserId, hiddenEdition, visible]);

  if (participants.length === 0) return null;

  return (
    <TooltipProvider>
      <div className="flex items-center gap-1.5" role="group" aria-label={t('board.presence.online', { count: participants.length })}>
        <div className="flex -space-x-2">
          {visible.map(participant => {
            const cardCount = participant.userId
              ? cardCountByUser.get(participant.userId) ?? 0
              : 0;
            // No role badge here: `participant.userId` comes from peer-controlled
            // awareness, so any scope reader could claim the moderator identity.
            return (
              <Tooltip key={participant.clientId}>
                <TooltipTrigger asChild>
                  <div className={`relative rounded-full ring-2 ring-background ${participant.isActive ? '' : 'opacity-40 grayscale'}`}>
                    <UserAvatar
                      username={participant.name}
                      logo={(participant.userId ? logoByUserId.get(participant.userId) : undefined) || participant.logo}
                      size="sm"
                      className="h-6 w-6"
                      showTooltip={false}
                    />
                  </div>
                </TooltipTrigger>
                <TooltipContent>
                  <div className="text-xs space-y-0.5">
                    <div className="font-medium">
                      {participant.name}
                      {participant.isSelf ? ` (${t('board.presence.you')})` : ''}
                    </div>
                    {!participant.isActive && <div className="text-muted-foreground">{t('board.presence.inactive')}</div>}
                    <div className="text-muted-foreground">{t('board.presence.cardsCount', { count: cardCount })}</div>
                  </div>
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
        {overflow > 0 && (
          <span className="text-xs font-medium text-muted-foreground">+{overflow}</span>
        )}
        <span className="text-xs text-muted-foreground">
          {t('board.presence.online', { count: participants.length })}
        </span>
      </div>
    </TooltipProvider>
  );
});

BoardPresenceRoster.displayName = 'BoardPresenceRoster';
