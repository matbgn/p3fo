import { useCallback } from 'react';
import type { FertilizationColumn } from '@/lib/persistence-types';

interface ColumnBoard<TColumn extends FertilizationColumn> {
  columns: TColumn[];
}

/**
 * Shared column title/color mutations for both board views. Permission and
 * validation rules live here so Dream and Fertilization cannot drift apart.
 */
export function useBoardColumnActions<
  TColumn extends FertilizationColumn,
  TBoard extends ColumnBoard<TColumn>,
>({
  boardState,
  saveBoard,
  isModerator,
}: {
  boardState: TBoard | null;
  saveBoard: (state: TBoard) => Promise<void> | void;
  isModerator: boolean;
}) {
  const updateColumnTitle = useCallback(
    async (columnId: string, title: string) => {
      if (!boardState || !isModerator) return;
      const trimmed = title.trim();
      if (!trimmed) return;
      const columns = boardState.columns.map(col =>
        col.id === columnId ? { ...col, title: trimmed } : col
      );
      await saveBoard({ ...boardState, columns } as TBoard);
    },
    [boardState, isModerator, saveBoard]
  );

  const updateColumnColor = useCallback(
    async (columnId: string, color: string) => {
      if (!boardState || !isModerator) return;
      const columns = boardState.columns.map(col =>
        col.id === columnId ? { ...col, color } : col
      );
      await saveBoard({ ...boardState, columns } as TBoard);
    },
    [boardState, isModerator, saveBoard]
  );

  return { updateColumnTitle, updateColumnColor };
}
