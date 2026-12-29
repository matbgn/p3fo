import type {
  DreamBoardEntity,
  FertilizationBoardEntity,
} from './persistence-types';
import { normalizeBoardCardOwnerFields } from './board-cards';
import { resolveColumnOrder } from './column-order';
import {
  isCollaborationEnabled,
  transactResource,
  yDreamCards,
  yDreamColumns,
  yDreamState,
  yFertilizationCards,
  yFertilizationColumns,
  yFertilizationState,
} from './collaboration';

interface SyncableMap {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  keys(): IterableIterator<string>;
}

function setOptional(map: SyncableMap, key: string, value: unknown): void {
  if (value !== undefined) map.set(key, value);
}

/**
 * Reconcile one Yjs row map with the board's current rows. Deleted rows are
 * removed and unchanged rows are left untouched so a save does not churn the
 * collaboration document.
 */
function syncBoardRows<T extends { id: string }>(map: SyncableMap, rows: T[]): void {
  const nextIds = new Set(rows.map(row => row.id));
  for (const existingId of Array.from(map.keys())) {
    if (!nextIds.has(existingId)) map.delete(existingId);
  }
  for (const row of rows) {
    const existing = map.get(row.id);
    if (!existing || JSON.stringify(existing) !== JSON.stringify(row)) {
      map.set(row.id, row);
    }
  }
}

/**
 * Mirror the Fertilization board into its live Yjs room. Shared by the board
 * view and backup import so every persisted field is published by both.
 */
export function syncFertilizationBoardToYjs(
  board: Partial<FertilizationBoardEntity>,
): void {
  if (!isCollaborationEnabled()) return;
  transactResource('fertilization', () => {
    const state = yFertilizationState;
    state.set('moderatorId', board.moderatorId ?? null);
    state.set('isSessionActive', board.isSessionActive ?? false);
    state.set('timer', board.timer ?? null);
    state.set('hiddenEdition', board.hiddenEdition ?? true);
    state.set('votingMode', board.votingMode ?? 'THUMBS_UP');
    state.set('votingPhase', board.votingPhase ?? 'IDLE');
    state.set('areCursorsVisible', board.areCursorsVisible ?? true);
    state.set('showAllLinks', board.showAllLinks ?? false);
    setOptional(state, 'maxPointsPerUser', board.maxPointsPerUser);
    setOptional(state, 'mjLabels', board.mjLabels);
    setOptional(state, 'showOfflineVotesPanel', board.showOfflineVotesPanel);
    state.set('groups', board.groups ?? []);
    state.set('columnOrder', resolveColumnOrder(board.columns, board.columnOrder));

    syncBoardRows(yFertilizationColumns, board.columns ?? []);
    syncBoardRows(
      yFertilizationCards,
      normalizeBoardCardOwnerFields(board.cards ?? []),
    );
  });
}

/**
 * Mirror the Dream board into its live Yjs room. Shared by the board view and
 * backup import so every persisted field is published by both.
 */
export function syncDreamBoardToYjs(board: Partial<DreamBoardEntity>): void {
  if (!isCollaborationEnabled()) return;
  transactResource('dream', () => {
    const state = yDreamState;
    state.set('moderatorId', board.moderatorId ?? null);
    state.set('isSessionActive', board.isSessionActive ?? false);
    state.set('timer', board.timer ?? null);
    state.set('hiddenEdition', board.hiddenEdition ?? false);
    state.set('votingMode', board.votingMode ?? 'THUMBS_UP');
    state.set('votingPhase', board.votingPhase ?? 'IDLE');
    state.set('areCursorsVisible', board.areCursorsVisible ?? true);
    state.set('showAllLinks', board.showAllLinks ?? false);
    state.set('isTimelineExpanded', board.isTimelineExpanded ?? false);
    state.set('timeSortDirection', board.timeSortDirection ?? 'nearest');
    setOptional(state, 'maxPointsPerUser', board.maxPointsPerUser);
    setOptional(state, 'mjLabels', board.mjLabels);
    setOptional(state, 'showOfflineVotesPanel', board.showOfflineVotesPanel);
    state.set('groups', board.groups ?? []);
    state.set('columnOrder', resolveColumnOrder(board.columns, board.columnOrder));

    syncBoardRows(yDreamColumns, board.columns ?? []);
    syncBoardRows(yDreamCards, normalizeBoardCardOwnerFields(board.cards ?? []));
  });
}
