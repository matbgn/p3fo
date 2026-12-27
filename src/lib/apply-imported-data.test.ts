import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  updateFertilizationBoardState: vi.fn(),
  updateDreamBoardState: vi.fn(),
  updateSalaryBoardState: vi.fn(),
  updateSprintState: vi.fn(),
  importSprintRetroContributions: vi.fn(),
  importBoardSnapshots: vi.fn(),
  createBoardSnapshotImportSession: vi.fn(),
  stageBoardSnapshotImportBatch: vi.fn(),
  commitBoardSnapshotImportSession: vi.fn(),
  abortBoardSnapshotImportSession: vi.fn(),
  supportsScopedSnapshotImport: vi.fn(),
}));

vi.mock('@/lib/persistence-factory', () => ({
  getPersistenceAdapter: async () => mocks,
}));

vi.mock('@/lib/collaboration', () => ({
  isCollaborationEnabled: () => false,
  transactResource: (_resource: string, callback: () => void) => callback(),
  yTasks: new Map(),
  yUserSettings: new Map(),
  yCircles: new Map(),
  yFrameworks: new Map(),
  yAppSettings: new Map(),
}));

vi.mock('@/lib/board-yjs-sync', () => ({
  syncFertilizationBoardToYjs: vi.fn(),
  syncDreamBoardToYjs: vi.fn(),
}));

import { MAX_SCOPES_PER_IMPORT, MAX_SNAPSHOTS_PER_IMPORT } from './board-snapshots';

import { applyImportedData } from './apply-imported-data';

const fertilizationBoard = (scopeCircleId: string) => ({
  scopeCircleId,
  moderatorId: null,
  isSessionActive: false,
  columns: [],
  cards: [],
  timer: null,
  hiddenEdition: false,
  votingMode: 'THUMBS_UP',
  votingPhase: 'IDLE',
});

const dreamBoard = (scopeCircleId: string) => ({
  scopeCircleId,
  moderatorId: null,
  isSessionActive: false,
  columns: [],
  cards: [],
  timer: null,
  hiddenEdition: false,
  votingMode: 'THUMBS_UP',
  votingPhase: 'IDLE',
  isTimelineExpanded: false,
  timeSortDirection: 'nearest',
});

const snapshot = (id: string, title: string) => ({
  id,
  boardType: 'dream',
  title,
  createdAt: '2026-01-01T00:00:00.000Z',
  createdBy: null,
  createdByLabel: null,
  trigger: 'manual',
  schemaVersion: 6,
  cardCount: 0,
  groupCount: 0,
  sizeBytes: 1,
  content: { columns: [], cards: [], groups: [] },
});

describe('applyImportedData scoped backup format', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.supportsScopedSnapshotImport.mockResolvedValue(true);
    mocks.createBoardSnapshotImportSession.mockResolvedValue('session-1');
    mocks.stageBoardSnapshotImportBatch.mockResolvedValue(undefined);
    mocks.commitBoardSnapshotImportSession.mockResolvedValue(undefined);
    mocks.abortBoardSnapshotImportSession.mockResolvedValue(undefined);
  });

  it('restores boards, sprints, retro notes and snapshots for every exported scope', async () => {
    await applyImportedData({
      scopedData: {
        root: {
          fertilizationBoard: fertilizationBoard('root'),
          dreamBoard: dreamBoard('root'),
          salaryBoard: { scopeCircleId: 'root', config: {}, dimensions: [], employees: [] },
          sprintState: { scopeCircleId: 'root', activeSprintId: null, draftSprintId: null, sprints: [] },
          sprintRetroContributions: [
            { sprintId: 's1', userId: 'u1', fields: { keep: 'root note' }, updatedAt: '2026-01-01T00:00:00.000Z' },
          ],
          boardSnapshots: {
            dream: [snapshot('root-snap', 'Root snap')],
            fertilization: [],
          },
        },
        'circle-a': {
          fertilizationBoard: fertilizationBoard('circle-a'),
          dreamBoard: dreamBoard('circle-a'),
          salaryBoard: { scopeCircleId: 'circle-a', config: {}, dimensions: [], employees: [] },
          sprintState: { scopeCircleId: 'circle-a', activeSprintId: null, draftSprintId: null, sprints: [] },
          sprintRetroContributions: [
            { sprintId: 's2', userId: 'u2', fields: { keep: 'child note' }, updatedAt: '2026-01-02T00:00:00.000Z' },
          ],
          boardSnapshots: {
            dream: [snapshot('child-snap', 'Child snap')],
          },
        },
      },
    });

    expect(mocks.updateFertilizationBoardState).toHaveBeenCalledWith(
      expect.objectContaining({ scopeCircleId: 'root' }),
      'root',
    );
    expect(mocks.updateFertilizationBoardState).toHaveBeenCalledWith(
      expect.objectContaining({ scopeCircleId: 'circle-a' }),
      'circle-a',
    );
    expect(mocks.updateDreamBoardState).toHaveBeenCalledWith(
      expect.objectContaining({ scopeCircleId: 'root' }),
      'root',
    );
    expect(mocks.updateDreamBoardState).toHaveBeenCalledWith(
      expect.objectContaining({ scopeCircleId: 'circle-a' }),
      'circle-a',
    );
    expect(mocks.updateSalaryBoardState).toHaveBeenCalledWith(
      expect.objectContaining({ scopeCircleId: 'root' }),
      'root',
    );
    expect(mocks.updateSalaryBoardState).toHaveBeenCalledWith(
      expect.objectContaining({ scopeCircleId: 'circle-a' }),
      'circle-a',
    );
    expect(mocks.updateSprintState).toHaveBeenCalledWith(
      expect.objectContaining({ scopeCircleId: 'root' }),
      { force: true },
    );
    expect(mocks.updateSprintState).toHaveBeenCalledWith(
      expect.objectContaining({ scopeCircleId: 'circle-a' }),
      { force: true },
    );
    expect(mocks.importSprintRetroContributions).toHaveBeenCalledWith(
      [expect.objectContaining({ sprintId: 's1' })],
      'root',
    );
    expect(mocks.importSprintRetroContributions).toHaveBeenCalledWith(
      [expect.objectContaining({ sprintId: 's2' })],
      'circle-a',
    );

    // Two board-type batches are staged without touching live history and
    // applied in one atomic commit.
    expect(mocks.createBoardSnapshotImportSession).toHaveBeenCalledTimes(1);
    expect(mocks.stageBoardSnapshotImportBatch).toHaveBeenCalledWith(
      'session-1',
      'dream',
      [
        expect.objectContaining({ id: 'root-snap', scopeCircleId: 'root' }),
        expect.objectContaining({ id: 'child-snap', scopeCircleId: 'circle-a' }),
      ],
      { replaceScopes: ['root', 'circle-a'] },
    );
    // An explicit empty list clears that scope, while an absent board key
    // leaves the other scope's fertilization history untouched.
    expect(mocks.stageBoardSnapshotImportBatch).toHaveBeenCalledWith(
      'session-1',
      'fertilization',
      [],
      { replaceScopes: ['root'] },
    );
    expect(mocks.commitBoardSnapshotImportSession).toHaveBeenCalledWith('session-1');
    expect(mocks.abortBoardSnapshotImportSession).not.toHaveBeenCalled();
    expect(mocks.importBoardSnapshots).not.toHaveBeenCalled();
  });

  it('keeps importing legacy single-scope backups', async () => {
    await applyImportedData({
      boardScopeId: 'circle-a',
      dreamBoard: dreamBoard('circle-a'),
      salaryBoard: { config: {}, dimensions: [], employees: [] },
      sprintState: { activeSprintId: null, draftSprintId: null, sprints: [] },
      sprintRetroContributions: [
        { sprintId: 's1', userId: 'u1', fields: { keep: 'legacy' }, updatedAt: '2026-01-01T00:00:00.000Z' },
      ],
      boardSnapshots: {
        dream: [snapshot('legacy-snap', 'Legacy snap')],
      },
    });

    expect(mocks.updateDreamBoardState).toHaveBeenCalledWith(
      expect.objectContaining({ scopeCircleId: 'circle-a' }),
      'circle-a',
    );
    expect(mocks.updateSalaryBoardState).toHaveBeenCalledWith(
      expect.objectContaining({ config: {} }),
      'circle-a',
    );
    expect(mocks.updateSprintState).toHaveBeenCalledWith(
      expect.objectContaining({ scopeCircleId: 'circle-a' }),
      { force: true },
    );
    expect(mocks.importSprintRetroContributions).toHaveBeenCalledWith(
      [expect.objectContaining({ sprintId: 's1' })],
      'circle-a',
    );
    expect(mocks.importBoardSnapshots).toHaveBeenCalledWith(
      'dream',
      [expect.objectContaining({ id: 'legacy-snap' })],
    );
  });

  it('stages legacy multi-board backups atomically instead of importing board types sequentially', async () => {
    await applyImportedData({
      boardScopeId: 'root',
      dreamBoard: dreamBoard('root'),
      boardSnapshots: {
        dream: [snapshot('legacy-dream', 'Legacy dream')],
        fertilization: [{ ...snapshot('legacy-fert', 'Legacy fert'), boardType: 'fertilization' }],
      },
    });

    expect(mocks.importBoardSnapshots).not.toHaveBeenCalled();
    expect(mocks.createBoardSnapshotImportSession).toHaveBeenCalledTimes(1);
    expect(mocks.stageBoardSnapshotImportBatch).toHaveBeenCalledWith(
      'session-1',
      'dream',
      [expect.objectContaining({ id: 'legacy-dream' })],
    );
    expect(mocks.stageBoardSnapshotImportBatch).toHaveBeenCalledWith(
      'session-1',
      'fertilization',
      [expect.objectContaining({ id: 'legacy-fert' })],
    );
    expect(mocks.commitBoardSnapshotImportSession).toHaveBeenCalledWith('session-1');
    expect(mocks.abortBoardSnapshotImportSession).not.toHaveBeenCalled();
  });

  it('refuses scoped snapshot restore when the server lacks scoped import support', async () => {
    mocks.supportsScopedSnapshotImport.mockResolvedValue(false);

    await expect(
      applyImportedData({
        scopedData: {
          'circle-a': {
            dreamBoard: dreamBoard('circle-a'),
            boardSnapshots: { dream: [snapshot('child-snap', 'Child snap')] },
          },
        },
      }),
    ).rejects.toThrow(/scoped snapshot restore/i);

    expect(mocks.updateDreamBoardState).not.toHaveBeenCalled();
    expect(mocks.importBoardSnapshots).not.toHaveBeenCalled();
  });

  it('rejects an oversized single-scope snapshot restore before writing anything', async () => {
    const largeSnapshot = (id: string) => ({
      ...snapshot(id, id),
      content: { columns: [], cards: [], groups: [], padding: 'x'.repeat(500_000) },
    });

    await expect(
      applyImportedData({
        scopedData: {
          'circle-a': {
            dreamBoard: dreamBoard('circle-a'),
            boardSnapshots: {
              dream: Array.from({ length: 20 }, (_, index) => largeSnapshot(`big-${index}`)),
            },
          },
        },
      }),
    ).rejects.toThrow(/too large to restore atomically/i);

    expect(mocks.updateDreamBoardState).not.toHaveBeenCalled();
    expect(mocks.importBoardSnapshots).not.toHaveBeenCalled();
  });

  it('batches multi-scope snapshot imports below the server payload caps', async () => {
    const scopedData: Record<string, unknown> = {};
    for (let scopeIndex = 0; scopeIndex < 45; scopeIndex += 1) {
      const scopeId = `scope-${scopeIndex}`;
      scopedData[scopeId] = {
        boardSnapshots: {
          dream: Array.from({ length: 25 }, (_, snapshotIndex) =>
            snapshot(`snap-${scopeIndex}-${snapshotIndex}`, `T${snapshotIndex}`),
          ),
        },
      };
    }

    await applyImportedData({ scopedData });

    const calls = mocks.stageBoardSnapshotImportBatch.mock.calls.filter(([, boardType]) => boardType === 'dream');
    expect(calls.length).toBeGreaterThan(1);
    for (const [, , snapshots, options] of calls) {
      expect((snapshots as unknown[]).length).toBeLessThanOrEqual(MAX_SNAPSHOTS_PER_IMPORT);
      expect((options as { replaceScopes?: string[] })?.replaceScopes?.length ?? 0).toBeLessThanOrEqual(MAX_SCOPES_PER_IMPORT);
    }
    // Every batch is staged before the single atomic commit.
    const stageOrders = mocks.stageBoardSnapshotImportBatch.mock.invocationCallOrder;
    const commitOrders = mocks.commitBoardSnapshotImportSession.mock.invocationCallOrder;
    expect(stageOrders).toHaveLength(calls.length);
    expect(Math.max(...stageOrders)).toBeLessThan(Math.min(...commitOrders));
    expect(mocks.commitBoardSnapshotImportSession).toHaveBeenCalledWith('session-1');
    expect(mocks.abortBoardSnapshotImportSession).not.toHaveBeenCalled();
    expect(mocks.importBoardSnapshots).not.toHaveBeenCalled();

    const importedIds = calls.flatMap(([, , snapshots]) =>
      (snapshots as { id: string }[]).map(entry => entry.id),
    );
    expect(importedIds).toHaveLength(45 * 25);
    expect(new Set(importedIds).size).toBe(45 * 25);
    const replacedScopes = calls.flatMap(
      ([, , , options]) => (options as { replaceScopes?: string[] })?.replaceScopes ?? [],
    );
    expect(new Set(replacedScopes).size).toBe(45);
  });

  it('aborts the staged session and leaves history untouched when a later batch fails', async () => {
    mocks.stageBoardSnapshotImportBatch
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('HTTP error! status: 500'));

    await expect(
      applyImportedData({
        scopedData: {
          root: {
            dreamBoard: dreamBoard('root'),
            boardSnapshots: {
              dream: [snapshot('root-snap', 'Root snap')],
              fertilization: [{ ...snapshot('root-fert', 'Root fert'), boardType: 'fertilization' }],
            },
          },
        },
      }),
    ).rejects.toThrow(/status: 500/);

    expect(mocks.commitBoardSnapshotImportSession).not.toHaveBeenCalled();
    expect(mocks.abortBoardSnapshotImportSession).toHaveBeenCalledWith('session-1');
    expect(mocks.importBoardSnapshots).not.toHaveBeenCalled();
    expect(mocks.updateDreamBoardState).not.toHaveBeenCalled();
  });

  it('rejects a non-empty snapshot list with no valid entries instead of clearing history', async () => {
    await expect(
      applyImportedData({
        scopedData: {
          root: {
            dreamBoard: dreamBoard('root'),
            boardSnapshots: {
              // Wrong boardType: non-empty list must not be treated as "clear".
              dream: [{ ...snapshot('mismatch', 'Mismatch'), boardType: 'fertilization' }],
            },
          },
        },
      }),
    ).rejects.toThrow(/contains no valid snapshots/i);

    expect(mocks.createBoardSnapshotImportSession).not.toHaveBeenCalled();
    expect(mocks.stageBoardSnapshotImportBatch).not.toHaveBeenCalled();
    expect(mocks.importBoardSnapshots).not.toHaveBeenCalled();
    expect(mocks.updateDreamBoardState).not.toHaveBeenCalled();
  });
});
