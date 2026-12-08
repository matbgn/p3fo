import { describe, expect, it } from 'vitest';
import { createSqliteClient } from '../../server/db/sqlite';
import type { BoardSnapshot, DreamSnapshotContent } from './persistence-types';
import { MAX_SNAPSHOTS_PER_BOARD } from './board-snapshots';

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

describe('SqliteClient board snapshots', () => {
  it('creates, lists without content, gets, renames and deletes', async () => {
    const db = await createSqliteClient(':memory:');
    await db.initialize();

    const created = await db.createBoardSnapshot(input('First'));
    expect(created.cardCount).toBe(1);
    expect(created.sizeBytes).toBeGreaterThan(0);

    const list = await db.listBoardSnapshots('dream');
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty('content');
    expect(list[0].title).toBe('First'); // server ignores client-provided id/createdAt

    const full = await db.getBoardSnapshot(created.id);
    expect(full?.content.cards).toHaveLength(1);

    await db.renameBoardSnapshot(created.id, 'Renamed');
    expect((await db.listBoardSnapshots('dream'))[0].title).toBe('Renamed');

    await db.deleteBoardSnapshot(created.id);
    expect(await db.listBoardSnapshots('dream')).toHaveLength(0);
  });

  it('prunes to the per-board cap, newest first', async () => {
    const db = await createSqliteClient(':memory:');
    await db.initialize();

    for (let index = 0; index < MAX_SNAPSHOTS_PER_BOARD + 3; index += 1) {
      await new Promise(resolve => setTimeout(resolve, 1));
      await db.createBoardSnapshot(input(`S${index}`));
    }

    const list = await db.listBoardSnapshots('dream');
    expect(list).toHaveLength(MAX_SNAPSHOTS_PER_BOARD);
    expect(list[0].title).toBe(`S${MAX_SNAPSHOTS_PER_BOARD + 2}`);
    expect(list.some(snapshot => snapshot.title === 'S0')).toBe(false);
  });

  it('imports per board type replacing only that type', async () => {
    const db = await createSqliteClient(':memory:');
    await db.initialize();

    await db.createBoardSnapshot(input('Existing dream'));
    await db.createBoardSnapshot({ ...input('Existing fert'), boardType: 'fertilization' });

    const now = '2026-01-01T00:00:00.000Z';
    const imported: BoardSnapshot = {
      ...input('Imported'),
      id: 'fixed-id',
      createdAt: now,
      cardCount: 1,
      groupCount: 0,
      sizeBytes: 1,
      content: content(),
    };
    await db.importBoardSnapshots('dream', [imported]);

    const dream = await db.listBoardSnapshots('dream');
    expect(dream).toHaveLength(1);
    expect(dream[0]).toMatchObject({ id: 'fixed-id', createdAt: now, title: 'Imported' });
    expect(dream[0].sizeBytes).toBeGreaterThan(1);
    expect(await db.listBoardSnapshots('fertilization')).toHaveLength(1);
  });

  it('keeps a newly created snapshot newer than a full set of future-dated imports', async () => {
    const db = await createSqliteClient(':memory:');
    await db.initialize();

    const imported: BoardSnapshot[] = Array.from(
      { length: MAX_SNAPSHOTS_PER_BOARD },
      (_, index) => ({
        ...input(`Future${index}`),
        id: `future-${index}`,
        createdAt: `2999-01-01T00:00:${String(index).padStart(2, '0')}.000Z`,
        cardCount: 1,
        groupCount: 0,
        sizeBytes: 1,
        content: content(),
      }),
    );
    await db.importBoardSnapshots('dream', imported);

    const created = await db.createBoardSnapshot(input('After future'));
    expect(await db.getBoardSnapshot(created.id)).not.toBeNull();
    expect((await db.listBoardSnapshots('dream'))[0].title).toBe('After future');
  });
});
