import React from 'react';
import { useTranslation } from 'react-i18next';
import { Star } from 'lucide-react';
import { UserAvatar } from '@/components/UserAvatar';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import type { BoardPresenceParticipant } from '@/lib/board-presence';
import { isCardAnonymous } from '@/lib/board-cards';
import type { FertilizationCard } from '@/lib/persistence-types';

interface BoardPresenceRosterProps {
  participants: BoardPresenceParticipant[];
  moderatorId: string | null;
  cards: Array<Pick<FertilizationCard, 'authorId' | 'isAnonymous'>>;
}

const MAX_VISIBLE = 5;

export const BoardPresenceRoster: React.FC<BoardPresenceRosterProps> = ({
  participants,
  moderatorId,
  cards,
}) => {
  const { t } = useTranslation();
  if (participants.length === 0) return null;

  const visible = participants.slice(0, MAX_VISIBLE);
  const overflow = participants.length - visible.length;

  return (
    <TooltipProvider>
      <div className="flex items-center gap-1.5 mr-2" aria-label={t('board.presence.online', { count: participants.length })}>
        <div className="flex -space-x-2">
          {visible.map(participant => {
            const cardCount = participant.userId
              ? cards.filter(card => !isCardAnonymous(card) && card.authorId === participant.userId).length
              : 0;
            const isModerator = moderatorId != null && participant.userId === moderatorId;
            return (
              <Tooltip key={participant.clientId}>
                <TooltipTrigger asChild>
                  <div className={`relative rounded-full ring-2 ring-background ${participant.isActive ? '' : 'opacity-40 grayscale'}`}>
                    <UserAvatar
                      username={participant.name}
                      logo={participant.logo}
                      size="sm"
                      className="h-6 w-6"
                      showTooltip={false}
                    />
                    {isModerator && (
                      <Star className="absolute -top-1 -right-1 h-2.5 w-2.5 text-amber-500 fill-amber-400" aria-hidden="true" />
                    )}
                  </div>
                </TooltipTrigger>
                <TooltipContent>
                  <div className="text-xs space-y-0.5">
                    <div className="font-medium">
                      {participant.name}
                      {participant.isSelf ? ` (${t('board.presence.you')})` : ''}
                    </div>
                    {isModerator && <div className="text-amber-500">{t('board.presence.moderator')}</div>}
                    {!participant.isActive && <div className="text-muted-foreground">{t('board.presence.inactive')}</div>}
                    <div className="text-muted-foreground">{t('board.presence.cardsCount', { count: cardCount })}</div>
                  </div>
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
        {overflow > 0 && (
          <span className="text-[10px] text-muted-foreground font-medium">+{overflow}</span>
        )}
        <span className="text-[10px] text-muted-foreground">
          {t('board.presence.online', { count: participants.length })}
        </span>
      </div>
    </TooltipProvider>
  );
};
