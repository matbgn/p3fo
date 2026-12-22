import { describe, expect, it } from 'vitest';
import { createSqliteClient } from '../../server/db/sqlite';

describe('SqliteClient board column order reads', () => {
  it('reads only the stored column order per board and scope', async () => {
    const db = await createSqliteClient(':memory:');
    await db.initialize();

    expect(await db.getDreamBoardColumnOrder('root')).toBeUndefined();
    expect(await db.getFertilizationBoardColumnOrder('root')).toBeUndefined();

    await db.updateDreamBoardState(
      {
        columns: [
          { id: 'a', title: 'A', color: '#fff', isLocked: false },
          { id: 'b', title: 'B', color: '#fff', isLocked: false },
        ],
        columnOrder: ['b', 'a'],
        cards: [],
        groups: [],
      } as never,
      'root',
    );
    await db.updateFertilizationBoardState(
      {
        columns: [
          { id: 'x', title: 'X', color: '#fff', isLocked: false },
          { id: 'y', title: 'Y', color: '#fff', isLocked: false },
        ],
        columnOrder: ['y', 'x'],
        cards: [],
        groups: [],
      } as never,
      'root',
    );

    expect(await db.getDreamBoardColumnOrder('root')).toEqual(['b', 'a']);
    expect(await db.getFertilizationBoardColumnOrder('root')).toEqual(['y', 'x']);
    expect(await db.getDreamBoardColumnOrder('other-scope')).toBeUndefined();
  });
});
