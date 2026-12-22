import { useEffect, useState } from 'react';
import { awareness } from '@/lib/collaboration';
import { useUserSettings } from '@/hooks/useUserSettings';
import { useCollaborationReady } from '@/hooks/useCollaborationReady';
import {
  awarenessStateKey,
  boardParticipantsEqual,
  deriveBoardParticipants,
  mergeAwarenessUser,
  PRESENCE_ACTIVE_WINDOW_MS,
  type BoardPresenceParticipant,
} from '@/lib/board-presence';

interface AwarenessChange {
  added?: number[];
  updated?: number[];
  removed?: number[];
}

/**
 * Publish the current client's board membership on awareness and return the
 * roster of participants on the same board. Falls back to an empty list when
 * collaboration is unavailable (browser-only mode).
 */
export function useBoardPresence(
  board: 'dream' | 'fertilization',
  isActive: boolean = true,
): BoardPresenceParticipant[] {
  const { userId, userSettings } = useUserSettings();
  const [participants, setParticipants] = useState<BoardPresenceParticipant[]>([]);
  const collaborationReady = useCollaborationReady();

  useEffect(() => {
    if (!awareness || !isActive) {
      setParticipants(prev => (prev.length === 0 ? prev : []));
      return;
    }

    const existingUser = (awareness.getLocalState()?.user ?? {}) as Record<string, unknown>;
    const nextUser = mergeAwarenessUser(existingUser, {
      name: userSettings.username || (existingUser.name as string) || userId,
      userId: userId || (existingUser.userId as string | undefined),
    });
    // The avatar data URL can be hundreds of KiB; keeping it out of awareness
    // avoids rebroadcasting it with every cursor update. The roster resolves
    // avatars from the users list instead.
    delete nextUser.logo;
    awareness.setLocalStateField('user', nextUser);
    awareness.setLocalStateField('board', board);

    // The roster only depends on each peer's board membership and user fields.
    // Cursor and view updates share the same awareness channel and fire on
    // every pointer move, so track the relevant fields per client and skip
    // rescanning/sorting the roster when only unrelated fields changed.
    const observedKeys = new Map<number, string>();
    const relevantStateKey = (clientId: number, now: number): string | null => {
      const state = awareness.getStates().get(clientId);
      const lastUpdated = awareness.meta?.get?.(clientId)?.lastUpdated as number | undefined;
      return awarenessStateKey(state, lastUpdated, now);
    };

    let expiryTimer: ReturnType<typeof setTimeout> | null = null;
    const clearExpiryTimer = () => {
      if (expiryTimer != null) {
        clearTimeout(expiryTimer);
        expiryTimer = null;
      }
    };
    const scheduleExpiryCheck = () => {
      clearExpiryTimer();
      const states = awareness.getStates();
      const now = Date.now();
      let nextDelay: number | null = null;
      for (const clientId of states.keys()) {
        const lastUpdated = awareness.meta?.get?.(clientId)?.lastUpdated as number | undefined;
        if (lastUpdated == null) continue;
        const remaining = lastUpdated + PRESENCE_ACTIVE_WINDOW_MS - now;
        if (remaining > 0 && (nextDelay == null || remaining < nextDelay)) nextDelay = remaining;
      }
      if (nextDelay != null) {
        expiryTimer = setTimeout(() => {
          expiryTimer = null;
          update();
        }, nextDelay + 50);
      }
    };

    const update = (changes?: AwarenessChange) => {
      const now = Date.now();
      if (changes) {
        let relevant = false;
        for (const clientId of changes.added ?? []) {
          const key = relevantStateKey(clientId, now);
          if (key != null) {
            observedKeys.set(clientId, key);
            relevant = true;
          }
        }
        for (const clientId of changes.updated ?? []) {
          const key = relevantStateKey(clientId, now);
          if (key != null && observedKeys.get(clientId) !== key) {
            observedKeys.set(clientId, key);
            relevant = true;
          }
        }
        for (const clientId of changes.removed ?? []) {
          if (observedKeys.delete(clientId)) relevant = true;
        }
        if (!relevant) return;
      } else {
        observedKeys.clear();
        for (const clientId of awareness.getStates().keys()) {
          const key = relevantStateKey(clientId, now);
          if (key != null) observedKeys.set(clientId, key);
        }
      }

      const entries = Array.from(awareness.getStates().entries()).map(([clientId, state]) => ({
        clientId,
        state: state as {
          user?: { name?: string; color?: string; userId?: string; logo?: string };
          board?: string | null;
        },
        lastUpdated: awareness.meta?.get?.(clientId)?.lastUpdated as number | undefined,
      }));
      const next = deriveBoardParticipants(entries, board, awareness.clientID ?? null, now);
      setParticipants(prev => (boardParticipantsEqual(prev, next) ? prev : next));
      scheduleExpiryCheck();
    };

    update();
    awareness.on('change', update);

    return () => {
      clearExpiryTimer();
      awareness.off('change', update);
      if (awareness.getLocalState()?.board === board) {
        awareness.setLocalStateField('board', null);
      }
    };
  }, [board, isActive, collaborationReady, userId, userSettings.username]);

  return participants;
}
