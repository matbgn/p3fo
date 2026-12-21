import { describe, expect, it } from 'vitest';
import { deriveBoardParticipants, PRESENCE_ACTIVE_WINDOW_MS } from './board-presence';

describe('board presence', () => {
  it('filters to the active board and sorts self first', () => {
    const now = 100_000;
    const result = deriveBoardParticipants(
      [
        { clientId: 1, state: { board: 'dream', user: { name: 'Zoe', userId: 'u2', color: '#fff' } }, lastUpdated: now },
        { clientId: 2, state: { board: 'dream', user: { name: 'Ana', userId: 'u1', color: '#000' } }, lastUpdated: now },
        { clientId: 3, state: { board: 'fertilization', user: { name: 'Other' } }, lastUpdated: now },
        { clientId: 4, state: { board: 'dream' }, lastUpdated: now },
      ],
      'dream',
      2,
      now,
    );
    expect(result.map(p => p.name)).toEqual(['Ana', 'Zoe']);
    expect(result[0].isSelf).toBe(true);
    expect(result[0].userId).toBe('u1');
  });

  it('marks participants without recent awareness updates as inactive', () => {
    const now = 100_000;
    const result = deriveBoardParticipants(
      [
        { clientId: 1, state: { board: 'dream', user: { name: 'Idle' } }, lastUpdated: now - PRESENCE_ACTIVE_WINDOW_MS - 1 },
        { clientId: 2, state: { board: 'dream', user: { name: 'Active' } }, lastUpdated: now },
      ],
      'dream',
      null,
      now,
    );
    expect(result.find(p => p.name === 'Idle')?.isActive).toBe(false);
    expect(result.find(p => p.name === 'Active')?.isActive).toBe(true);
  });
});
