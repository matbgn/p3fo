import { useEffect, useState } from 'react';
import { awareness } from '@/lib/collaboration';
import { useUserSettings } from '@/hooks/useUserSettings';
import { deriveBoardParticipants, type BoardPresenceParticipant } from '@/lib/board-presence';

const COLORS = ['#f87171', '#fb923c', '#facc15', '#a3e635', '#4ade80', '#2dd4bf', '#38bdf8', '#818cf8', '#c084fc', '#f472b6'];

/**
 * Publish the current client's board membership on awareness and return the
 * roster of participants on the same board. Falls back to an empty list when
 * collaboration is unavailable (browser-only mode).
 */
export function useBoardPresence(board: 'dream' | 'fertilization'): BoardPresenceParticipant[] {
  const { userId, userSettings } = useUserSettings();
  const [participants, setParticipants] = useState<BoardPresenceParticipant[]>([]);

  useEffect(() => {
    if (!awareness) {
      setParticipants([]);
      return;
    }

    const local = awareness.getLocalState();
    const existingUser = (local?.user ?? {}) as Record<string, unknown>;
    const color =
      (typeof existingUser.color === 'string' && existingUser.color) ||
      COLORS[Math.floor(Math.random() * COLORS.length)];

    awareness.setLocalStateField('user', {
      ...existingUser,
      name: userSettings.username || existingUser.name || userId,
      color,
      userId: userId || existingUser.userId,
      logo: userSettings.logo || existingUser.logo,
    });
    awareness.setLocalStateField('board', board);

    const update = () => {
      const entries = Array.from(awareness.getStates().entries()).map(([clientId, state]) => ({
        clientId,
        state: state as { user?: { name?: string; color?: string; userId?: string; logo?: string }; board?: string | null },
        lastUpdated: awareness.meta?.get?.(clientId)?.lastUpdated as number | undefined,
      }));
      setParticipants(deriveBoardParticipants(entries, board, awareness.clientID ?? null));
    };

    update();
    awareness.on('change', update);

    return () => {
      awareness.off('change', update);
      if (awareness.getLocalState()?.board === board) {
        awareness.setLocalStateField('board', null);
      }
    };
  }, [board, userId, userSettings.username, userSettings.logo]);

  return participants;
}
