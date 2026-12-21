export type ColumnDropPosition = 'before' | 'after';

/**
 * Resolve the display order of a board's columns. Saved/ordered columns come
 * first in their stored order, then any unknown saved columns, then missing
 * default columns. This upgrades old boards (which only stored defaults in a
 * fixed order) without dropping columns a user added or reordered.
 */
export function orderColumns<T extends { id: string }>(
  columns: T[],
  defaults: T[],
  order?: string[],
): T[] {
  if (columns.length === 0) return defaults.map(column => ({ ...column }));
  const byId = new Map(columns.map(column => [column.id, column]));
  const defaultById = new Map(defaults.map(column => [column.id, column]));
  const orderedIds: string[] = [];
  const seen = new Set<string>();
  const push = (id: string) => {
    if (!id || seen.has(id)) return;
    if (!byId.has(id) && !defaultById.has(id)) return;
    seen.add(id);
    orderedIds.push(id);
  };
  for (const id of order ?? []) push(id);
  for (const column of columns) push(column.id);
  for (const column of defaults) push(column.id);
  return orderedIds.map(id => byId.get(id) ?? { ...defaultById.get(id)! });
}

export function moveColumn<T extends { id: string }>(
  columns: T[],
  draggedId: string,
  targetId: string,
  position: ColumnDropPosition,
): T[] {
  if (draggedId === targetId) return columns;
  const dragged = columns.find(column => column.id === draggedId);
  if (!dragged || !columns.some(column => column.id === targetId)) return columns;
  const remaining = columns.filter(column => column.id !== draggedId);
  const targetIndex = remaining.findIndex(column => column.id === targetId);
  if (targetIndex < 0) return columns;
  const insertAt = position === 'before' ? targetIndex : targetIndex + 1;
  return [...remaining.slice(0, insertAt), dragged, ...remaining.slice(insertAt)];
}
