import { describe, expect, it } from 'vitest';
import {
  awarenessStateKey,
  deriveBoardParticipants,
  isPresenceActive,
  mergeAwarenessUser,
  MAX_PRESENCE_LOGO_LENGTH,
  MAX_PRESENCE_NAME_LENGTH,
  MAX_PRESENCE_USER_ID_LENGTH,
  PRESENCE_ACTIVE_WINDOW_MS,
  type AwarenessLikeState,
} from './board-presence';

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

  it('treats activity as a function of the awareness update timestamp', () => {
    const now = 100_000;
    expect(isPresenceActive(undefined, now)).toBe(true);
    expect(isPresenceActive(now, now)).toBe(true);
    expect(isPresenceActive(now - PRESENCE_ACTIVE_WINDOW_MS, now)).toBe(true);
    expect(isPresenceActive(now - PRESENCE_ACTIVE_WINDOW_MS - 1, now)).toBe(false);
  });

  it('ignores malformed awareness fields from remote peers', () => {
    const entries = [
      {
        clientId: 1,
        state: { board: 'dream', user: { name: 42 } } as unknown as AwarenessLikeState,
      },
      {
        clientId: 2,
        state: {
          board: 'dream',
          user: { name: 'Valid', color: { bad: true }, userId: 7, logo: [] },
        } as unknown as AwarenessLikeState,
      },
      { clientId: 3, state: null as unknown as AwarenessLikeState },
    ];
    const result = deriveBoardParticipants(entries, 'dream', null, 1000);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      clientId: 2,
      name: 'Valid',
      color: '#64748b',
      userId: undefined,
      logo: undefined,
    });
  });

  it('drops external or non-image logos from awareness participants', () => {
    const result = deriveBoardParticipants(
      [
        { clientId: 1, state: { board: 'dream', user: { name: 'External', logo: 'https://attacker.example/track.png' } }, lastUpdated: 1000 },
        { clientId: 2, state: { board: 'dream', user: { name: 'Script', logo: 'javascript:alert(1)' } }, lastUpdated: 1000 },
        { clientId: 3, state: { board: 'dream', user: { name: 'Inline', logo: 'data:image/png;base64,iVBORw0KGgo=' } }, lastUpdated: 1000 },
      ],
      'dream',
      null,
      1000,
    );
    expect(result.find(p => p.name === 'External')?.logo).toBeUndefined();
    expect(result.find(p => p.name === 'Script')?.logo).toBeUndefined();
    expect(result.find(p => p.name === 'Inline')?.logo).toBe('data:image/png;base64,iVBORw0KGgo=');
  });

  it('keys roster changes on participant fields only', () => {
    const baseState = {
      board: 'dream',
      user: { name: 'Ada', color: '#fff', logo: 'https://attacker.example/logo.png' },
      mouseCursor: { x: 1, y: 2 },
    };
    const key = awarenessStateKey(baseState, 1000, 1000);
    expect(awarenessStateKey({ ...baseState, mouseCursor: { x: 9, y: 9 } }, 1000, 1000)).toBe(key);
    expect(awarenessStateKey({ ...baseState, user: { ...baseState.user, name: 'Grace' } }, 1000, 1000)).not.toBe(key);
  });

  it('bounds oversized peer-controlled presence fields', () => {
    const oversizedLogo = `data:image/png;base64,${'A'.repeat(MAX_PRESENCE_LOGO_LENGTH)}`;
    const result = deriveBoardParticipants(
      [
        {
          clientId: 1,
          state: {
            board: 'dream',
            user: {
              name: 'a'.repeat(MAX_PRESENCE_NAME_LENGTH + 50),
              logo: oversizedLogo,
              userId: 'u'.repeat(MAX_PRESENCE_USER_ID_LENGTH + 1),
              color: 'not-a-color',
            },
          } as unknown as AwarenessLikeState,
          lastUpdated: 1000,
        },
      ],
      'dream',
      null,
      1000,
    );
    expect(result[0].name).toHaveLength(MAX_PRESENCE_NAME_LENGTH);
    expect(result[0].logo).toBeUndefined();
    expect(result[0].userId).toBeUndefined();
    expect(result[0].color).toBe('#64748b');
  });

  it('keys on a bounded logo fingerprint that still changes with the logo', () => {
    const withLogo = (logo: string) => ({
      board: 'dream',
      user: { name: 'Ada', color: '#fff', logo },
    });
    const a = withLogo('data:image/png;base64,AAAA');
    const b = withLogo('data:image/png;base64,AAAB');
    const key = awarenessStateKey(a, 1000, 1000);
    expect(awarenessStateKey({ ...a, mouseCursor: { x: 9, y: 9 } }, 1000, 1000)).toBe(key);
    expect(awarenessStateKey(b, 1000, 1000)).not.toBe(key);
  });

  it('keeps merged awareness user fields type-safe', () => {
    const merged = mergeAwarenessUser(
      { name: 42, color: null, userId: { bad: true } },
      { name: 'Ada' },
    );
    expect(merged.name).toBe('Ada');
    expect(typeof merged.color).toBe('string');
    expect(merged.userId).toBeUndefined();
  });
});
