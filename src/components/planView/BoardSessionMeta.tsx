import React from 'react';
import { BoardPresenceRoster } from './BoardPresenceRoster';
import type { BoardPresenceParticipant } from '@/lib/board-presence';
import type { FertilizationCard } from '@/lib/persistence-types';

interface BoardSessionMetaProps {
    participants: BoardPresenceParticipant[];
    cards: Array<Pick<FertilizationCard, 'authorId' | 'isAnonymous' | 'isRevealed' | 'ownerId'>>;
    users: Array<{ userId: string; logo?: string }>;
    hiddenEdition: boolean;
    currentUserId: string;
    timeLabel: string;
    timerWarning?: boolean;
}

export const BoardSessionMeta: React.FC<BoardSessionMetaProps> = ({
    participants,
    cards,
    users,
    hiddenEdition,
    currentUserId,
    timeLabel,
    timerWarning = false,
}) => (
    <div className="flex h-8 items-center gap-2 rounded-full border bg-background px-2 shadow-sm">
        <BoardPresenceRoster
            participants={participants}
            cards={cards}
            users={users}
            hiddenEdition={hiddenEdition}
            currentUserId={currentUserId}
        />
        {participants.length > 0 && <span className="h-4 w-px bg-border" aria-hidden="true" />}
        <span
            className={`font-mono text-sm font-semibold tabular-nums ${
                timerWarning ? 'text-red-600 animate-pulse' : 'text-foreground'
            }`}
        >
            {timeLabel}
        </span>
    </div>
);
