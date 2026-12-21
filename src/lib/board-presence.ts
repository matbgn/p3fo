export interface BoardPresenceParticipant {
  clientId: number;
  userId?: string;
  name: string;
  logo?: string;
  color: string;
  isSelf: boolean;
  isActive: boolean;
}

export interface AwarenessLikeState {
  user?: { name?: string; color?: string; userId?: string; logo?: string };
  board?: string | null;
}

export const PRESENCE_ACTIVE_WINDOW_MS = 5 * 60 * 1000;

/**
 * Derive the board roster from Yjs awareness states. Only clients that have
 * announced the matching board are included, and self is sorted first so the
 * roster is stable regardless of awareness iteration order.
 */
export function deriveBoardParticipants(
  entries: Array<{ clientId: number; state: AwarenessLikeState; lastUpdated?: number }>,
  board: string,
  currentClientId: number | null,
  now: number = Date.now(),
): BoardPresenceParticipant[] {
  const participants: BoardPresenceParticipant[] = [];
  for (const { clientId, state, lastUpdated } of entries) {
    if (state.board !== board) continue;
    const name = state.user?.name?.trim();
    if (!name) continue;
    participants.push({
      clientId,
      userId: state.user?.userId,
      name,
      logo: state.user?.logo,
      color: state.user?.color || '#64748b',
      isSelf: currentClientId != null && clientId === currentClientId,
      isActive: lastUpdated == null ? true : now - lastUpdated <= PRESENCE_ACTIVE_WINDOW_MS,
    });
  }
  return participants.sort((a, b) => {
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}
