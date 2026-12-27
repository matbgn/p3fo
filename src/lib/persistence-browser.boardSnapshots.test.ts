import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserJsonPersistence } from './persistence-browser';
import type { BoardSnapshot, DreamSnapshotContent } from './persistence-types';
import { MAX_SNAPSHOTS_PER_BOARD, MAX_SNAPSHOT_TOTAL_BYTES } from './board-snapshots';

const createStorageMock = () => {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    get length() {
      return store.size;
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
  };
};

const content = (label = 'card'): DreamSnapshotContent => ({
  columns: [{ id: 'dreams', title: 'Dreams', color: '#fff', isLocked: false }],
  cards: [
    {
      id: 'c1',
      columnId: 'dreams',
      content: label,
      authorId: 'u1',
      votes: {},
      offlineVotes: {},
      isRevealed: false,
      timeFrame: '3mo',
    },
  ],
  groups: [],
  hiddenEdition: false,
  votingMode: 'THUMBS_UP',
  votingPhase: 'IDLE',
  isTimelineExpanded: false,
  timeSortDirection: 'nearest',
});

const input = (title = 'Snapshot') => ({
  boardType: 'dream' as const,
  title,
  createdBy: 'u1',
  createdByLabel: 'User',
  trigger: 'manual' as const,
  schemaVersion: 6,
  content: content(),
});

describe('BrowserJsonPersistence board snapshots', () => {
  beforeEach(() => {
    const storage = createStorageMock();
    vi.stubGlobal('localStorage', storage);
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
  });

  it('round-trips create/list/get/rename/delete', async () => {
    const persistence = new BrowserJsonPersistence();
    const created = await persistence.createBoardSnapshot(input('First'));
    expect(created.title).toBe('First');
    expect(created.cardCount).toBe(1);

    const list = await persistence.listBoardSnapshots('dream');
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty('content');

    const full = await persistence.getBoardSnapshot(created.id);
    expect(full?.content.cards).toHaveLength(1);

    await persistence.renameBoardSnapshot(created.id, 'Renamed');
    expect((await persistence.listBoardSnapshots('dream'))[0].title).toBe('Renamed');

    await persistence.deleteBoardSnapshot(created.id);
    expect(await persistence.listBoardSnapshots('dream')).toHaveLength(0);
  });

  it('validates titles', async () => {
    const persistence = new BrowserJsonPersistence();
    await expect(persistence.createBoardSnapshot(input('   '))).rejects.toThrow();
  });

  it('caps each board at 25 snapshots', async () => {
    const persistence = new BrowserJsonPersistence();
    vi.useFakeTimers();
    try {
      for (let index = 0; index < MAX_SNAPSHOTS_PER_BOARD + 3; index += 1) {
        vi.setSystemTime(new Date(Date.UTC(2026, 0, 1, 0, 0, index)));
        await persistence.createBoardSnapshot(input(`S${index}`));
      }
    } finally {
      vi.useRealTimers();
    }
    const list = await persistence.listBoardSnapshots('dream');
    expect(list).toHaveLength(MAX_SNAPSHOTS_PER_BOARD);
    expect(list[0].title).toBe(`S${MAX_SNAPSHOTS_PER_BOARD + 2}`);
    expect(list.some(snapshot => snapshot.title === 'S0')).toBe(false);
  });

  it('enforces the browser byte budget', async () => {
    const persistence = new BrowserJsonPersistence();
    const big = content('x'.repeat(220_000));
    for (let index = 0; index < 20; index += 1) {
      await persistence.createBoardSnapshot({ ...input(`Big${index}`), content: big });
    }
    const list = await persistence.listBoardSnapshots('dream');
    const total = list.reduce((sum, snapshot) => sum + snapshot.sizeBytes, 0);
    expect(total).toBeLessThanOrEqual(MAX_SNAPSHOT_TOTAL_BYTES);
    expect(list.length).toBeLessThan(20);
  });

  it('retries after a quota error by pruning the oldest', async () => {
    const persistence = new BrowserJsonPersistence();
    await persistence.createBoardSnapshot(input('Old'));
    await persistence.createBoardSnapshot(input('Older'));

    const originalSetItem = localStorage.setItem.bind(localStorage);
    let failed = false;
    localStorage.setItem = (key: string, value: string) => {
      if (!failed && key === 'boardSnapshots') {
        failed = true;
        const error = new Error('quota');
        (error as Error & { name: string }).name = 'QuotaExceededError';
        throw error;
      }
      originalSetItem(key, value);
    };

    await persistence.createBoardSnapshot(input('New'));
    const list = await persistence.listBoardSnapshots('dream');
    expect(failed).toBe(true);
    expect(list).toHaveLength(2);
    expect(list[0].title).toBe('New');
  });

  it('imports per board type preserving ids and timestamps', async () => {
    const persistence = new BrowserJsonPersistence();
    const now = '2026-01-01T00:00:00.000Z';
    const snapshot: BoardSnapshot = {
      ...input('Imported'),
      id: 'fixed-id',
      createdAt: now,
      cardCount: 1,
      groupCount: 0,
      sizeBytes: 1,
      content: content(),
    };
    await persistence.importBoardSnapshots('dream', [snapshot]);
    const list = await persistence.listBoardSnapshots('dream');
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe('fixed-id');
    expect(list[0].createdAt).toBe(now);
    expect(list[0].sizeBytes).toBeGreaterThan(1);

    // Replacement is scoped to the scopes present in the payload (matching the
    // server adapter), so an empty payload has no scope to touch and must not
    // delete history written by a backup that omitted those scopes.
    await persistence.importBoardSnapshots('dream', []);
    expect(await persistence.listBoardSnapshots('dream')).toHaveLength(1);
    expect(await persistence.listBoardSnapshots('fertilization')).toHaveLength(0);
  });

  it('keeps other scopes when importing a single scope', async () => {
    const persistence = new BrowserJsonPersistence();
    await persistence.importBoardSnapshots('dream', [
      { ...input('Root'), id: 'root-1', scopeCircleId: 'root', createdAt: '2026-01-01T00:00:00.000Z', cardCount: 1, groupCount: 0, sizeBytes: 1 },
    ]);
    await persistence.importBoardSnapshots('dream', [
      { ...input('Child'), id: 'child-1', scopeCircleId: 'circle-a', createdAt: '2026-01-02T00:00:00.000Z', cardCount: 1, groupCount: 0, sizeBytes: 1 },
    ]);

    // Replacing the root scope must delete only the root scope's history.
    await persistence.importBoardSnapshots('dream', [
      { ...input('Root 2'), id: 'root-2', scopeCircleId: 'root', createdAt: '2026-01-03T00:00:00.000Z', cardCount: 1, groupCount: 0, sizeBytes: 1 },
    ]);

    expect((await persistence.listBoardSnapshots('dream', 'root')).map(s => s.id)).toEqual(['root-2']);
    expect((await persistence.listBoardSnapshots('dream', 'circle-a')).map(s => s.id)).toEqual(['child-1']);
  });

  it('clears named scopes with an empty payload when replaceScopes is provided', async () => {
    const persistence = new BrowserJsonPersistence();
    await persistence.importBoardSnapshots('dream', [
      { ...input('Root'), id: 'root-1', scopeCircleId: 'root', createdAt: '2026-01-01T00:00:00.000Z', cardCount: 1, groupCount: 0, sizeBytes: 1 },
      { ...input('Child'), id: 'child-1', scopeCircleId: 'circle-a', createdAt: '2026-01-02T00:00:00.000Z', cardCount: 1, groupCount: 0, sizeBytes: 1 },
    ]);

    await persistence.importBoardSnapshots('dream', [], { replaceScopes: ['circle-a'] });

    expect(await persistence.listBoardSnapshots('dream', 'root')).toHaveLength(1);
    expect(await persistence.listBoardSnapshots('dream', 'circle-a')).toHaveLength(0);
  });

  it('appends snapshots when replaceScopes is an explicit empty list', async () => {
    const persistence = new BrowserJsonPersistence();
    await persistence.importBoardSnapshots('dream', [
      { ...input('First'), id: 'first', scopeCircleId: 'root', createdAt: '2026-01-01T00:00:00.000Z', cardCount: 1, groupCount: 0, sizeBytes: 1 },
    ]);

    await persistence.importBoardSnapshots(
      'dream',
      [
        { ...input('Second'), id: 'second', scopeCircleId: 'root', createdAt: '2026-01-02T00:00:00.000Z', cardCount: 1, groupCount: 0, sizeBytes: 1 },
      ],
      { replaceScopes: [] },
    );

    expect((await persistence.listBoardSnapshots('dream', 'root')).map(s => s.id)).toEqual(['second', 'first']);
  });

  it('rejects an oversized imported snapshot without deleting existing history', async () => {
    const persistence = new BrowserJsonPersistence();
    await persistence.createBoardSnapshot(input('Keep me'));

    const oversized: BoardSnapshot = {
      ...input('Too big'),
      id: 'oversized',
      createdAt: '2026-02-01T00:00:00.000Z',
      cardCount: 1,
      groupCount: 0,
      sizeBytes: 1,
      content: content('x'.repeat(MAX_SNAPSHOT_TOTAL_BYTES + 1024)),
    };

    await expect(
      persistence.importBoardSnapshots('dream', [oversized]),
    ).rejects.toThrow(/too large/i);

    const list = await persistence.listBoardSnapshots('dream');
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe('Keep me');
  });
});
