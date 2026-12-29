import type {
  BoardSnapshotType,
  CardGroup,
  DreamBoardEntity,
  FertilizationBoardEntity,
  FertilizationCard,
  FertilizationColumn,
} from './persistence-types';
import type { BoardSnapshotContent } from './board-snapshots';
import { resolveColumnOrder } from './column-order';

export interface CardDelta {
  id: string;
  label: string;
  fromColumnId?: string;
  toColumnId?: string;
  changedFields?: string[];
}

export interface GroupDelta {
  id: string;
  fromColumnId?: string;
  toColumnId?: string;
  changedFields?: string[];
}

export interface ColumnDelta {
  id: string;
  label: string;
  changedFields?: string[];
}

export interface SettingDelta {
  field: string;
  from: unknown;
  to: unknown;
}

export interface BoardSnapshotDiff {
  cards: {
    added: CardDelta[];
    removed: CardDelta[];
    moved: CardDelta[];
    changed: CardDelta[];
  };
  groups: {
    added: GroupDelta[];
    removed: GroupDelta[];
    changed: GroupDelta[];
  };
  columns: {
    added: ColumnDelta[];
    removed: ColumnDelta[];
    changed: ColumnDelta[];
  };
  settings: SettingDelta[];
  counts: {
    current: number;
    snapshot: number;
    added: number;
    removed: number;
    moved: number;
    changed: number;
  };
}

export interface DiffOptions {
  /** Shown instead of a card's text when the card is masked for this viewer. */
  hiddenPlaceholder?: string;
  /**
   * Unmasked per-card ownership lookups used when the compared card arrays
   * were masked for display (masking strips `ownerId` from anonymous cards).
   * The diff only reports the field name, never the id.
   */
  currentOwnerIds?: ReadonlyMap<string, string | null | undefined>;
  snapshotOwnerIds?: ReadonlyMap<string, string | null | undefined>;
}

const SETTING_FIELD_ORDER = [
  'hiddenEdition',
  'votingMode',
  'votingPhase',
  'maxPointsPerUser',
  'showAllLinks',
  'showOfflineVotesPanel',
  'mjLabels',
  'isTimelineExpanded',
  'timeSortDirection',
] as const;

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map(key => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function sameValue(a: unknown, b: unknown): boolean {
  return stableStringify(a) === stableStringify(b);
}

function sameStringSet(a: string[] | undefined, b: string[] | undefined): boolean {
  const left = Array.from(new Set(a ?? [])).sort();
  const right = Array.from(new Set(b ?? [])).sort();
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

function groupMembership(groups: CardGroup[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const group of groups) {
    for (const cardId of group.cardIds ?? []) {
      map.set(cardId, group.id);
    }
  }
  return map;
}

function cardLabel(card: FertilizationCard, opts: DiffOptions): string {
  if (card.content) return card.content;
  return opts.hiddenPlaceholder || card.id;
}

function cardChangedFields(
  current: FertilizationCard,
  snapshot: FertilizationCard,
  currentMembership: Map<string, string>,
  snapshotMembership: Map<string, string>,
  boardType: BoardSnapshotType,
  opts: DiffOptions,
): string[] {
  const fields: string[] = [];
  if (!sameValue(current.content, snapshot.content)) fields.push('content');
  if (boardType === 'fertilization') {
    if (!sameValue(current.factTag, snapshot.factTag)) fields.push('factTag');
  } else if (!sameValue((current as { timeFrame?: unknown }).timeFrame, (snapshot as { timeFrame?: unknown }).timeFrame)) {
    fields.push('timeFrame');
  }
  if (!sameValue(current.isRevealed, snapshot.isRevealed)) fields.push('isRevealed');
  if (!sameValue(current.pinnedAt, snapshot.pinnedAt)) fields.push('pinnedAt');
  if (!sameValue(current.authorId, snapshot.authorId)) fields.push('authorId');
  if (!sameValue(current.votes, snapshot.votes)) fields.push('votes');
  if (!sameValue(current.offlineVotes, snapshot.offlineVotes)) fields.push('offlineVotes');
  if (!sameStringSet(current.linkedCardIds, snapshot.linkedCardIds)) fields.push('linkedCardIds');
  if (!sameValue(current.promotedTaskId, snapshot.promotedTaskId)) fields.push('promotedTaskId');
  if (!sameValue(current.isAnonymous, snapshot.isAnonymous)) fields.push('isAnonymous');
  const currentOwnerId = opts.currentOwnerIds?.has(current.id)
    ? opts.currentOwnerIds.get(current.id)
    : current.ownerId;
  const snapshotOwnerId = opts.snapshotOwnerIds?.has(snapshot.id)
    ? opts.snapshotOwnerIds.get(snapshot.id)
    : snapshot.ownerId;
  if (!sameValue(currentOwnerId ?? null, snapshotOwnerId ?? null)) fields.push('ownerId');
  if (!sameValue(current.comments, snapshot.comments)) fields.push('comments');
  if (currentMembership.get(current.id) !== snapshotMembership.get(snapshot.id)) {
    fields.push('group');
  }
  return fields;
}

function compareDeltas<T extends { label?: string; id: string }>(a: T, b: T): number {
  const byLabel = (a.label ?? '').localeCompare(b.label ?? '');
  if (byLabel !== 0) return byLabel;
  return a.id.localeCompare(b.id);
}

function compareColumnDeltas(a: ColumnDelta, b: ColumnDelta): number {
  const byLabel = a.label.localeCompare(b.label);
  if (byLabel !== 0) return byLabel;
  return a.id.localeCompare(b.id);
}

function columnLabel(column: FertilizationColumn): string {
  return column.title || column.id;
}

const COLUMN_FIELDS = [
  'title',
  'color',
  'isLocked',
  'votingMode',
  'votingPhase',
  'maxPointsPerUser',
  'mjLabels',
] as const;

function columnChangedFields(
  current: FertilizationColumn,
  snapshot: FertilizationColumn,
): string[] {
  return COLUMN_FIELDS.filter(field => !sameValue(current[field], snapshot[field]));
}

export function diffBoardContent(
  boardType: BoardSnapshotType,
  currentBoard: DreamBoardEntity | FertilizationBoardEntity,
  snapshotContent: BoardSnapshotContent,
  opts: DiffOptions = {},
): BoardSnapshotDiff {
  const currentCards = (currentBoard.cards ?? []) as FertilizationCard[];
  const snapshotCards = (snapshotContent.cards ?? []) as FertilizationCard[];
  const currentGroups = currentBoard.groups ?? [];
  const snapshotGroups = snapshotContent.groups ?? [];

  const currentById = new Map(currentCards.map(card => [card.id, card]));
  const snapshotById = new Map(snapshotCards.map(card => [card.id, card]));
  const currentMembership = groupMembership(currentGroups);
  const snapshotMembership = groupMembership(snapshotGroups);

  const added: CardDelta[] = [];
  const removed: CardDelta[] = [];
  const moved: CardDelta[] = [];
  const changed: CardDelta[] = [];

  for (const snapshotCard of snapshotCards) {
    const currentCard = currentById.get(snapshotCard.id);
    if (!currentCard) {
      added.push({ id: snapshotCard.id, label: cardLabel(snapshotCard, opts) });
      continue;
    }
    if (currentCard.columnId !== snapshotCard.columnId) {
      moved.push({
        id: snapshotCard.id,
        label: cardLabel(snapshotCard, opts),
        fromColumnId: currentCard.columnId,
        toColumnId: snapshotCard.columnId,
      });
      continue;
    }
    const changedFields = cardChangedFields(
      currentCard,
      snapshotCard,
      currentMembership,
      snapshotMembership,
      boardType,
      opts,
    );
    if (changedFields.length > 0) {
      changed.push({
        id: snapshotCard.id,
        label: cardLabel(snapshotCard, opts),
        changedFields,
      });
    }
  }

  for (const currentCard of currentCards) {
    if (!snapshotById.has(currentCard.id)) {
      removed.push({ id: currentCard.id, label: cardLabel(currentCard, opts) });
    }
  }

  added.sort(compareDeltas);
  removed.sort(compareDeltas);
  moved.sort(compareDeltas);
  changed.sort(compareDeltas);

  const currentGroupsById = new Map(currentGroups.map(group => [group.id, group]));
  const snapshotGroupsById = new Map(snapshotGroups.map(group => [group.id, group]));
  const groupAdded: GroupDelta[] = [];
  const groupRemoved: GroupDelta[] = [];
  const groupChanged: GroupDelta[] = [];

  const compareGroup = (current: CardGroup, snapshot: CardGroup): string[] => {
    const fields: string[] = [];
    if (current.columnId !== snapshot.columnId) fields.push('columnId');
    if (!sameStringSet(current.cardIds, snapshot.cardIds)) fields.push('cardIds');
    if (!sameValue(current.position, snapshot.position)) fields.push('position');
    if (!sameValue(current.pinnedAt, snapshot.pinnedAt)) fields.push('pinnedAt');
    return fields;
  };

  for (const snapshotGroup of snapshotGroups) {
    const currentGroup = currentGroupsById.get(snapshotGroup.id);
    if (!currentGroup) {
      groupAdded.push({ id: snapshotGroup.id, fromColumnId: snapshotGroup.columnId });
      continue;
    }
    const fields = compareGroup(currentGroup, snapshotGroup);
    if (fields.length > 0) {
      groupChanged.push({
        id: snapshotGroup.id,
        fromColumnId: currentGroup.columnId,
        toColumnId: snapshotGroup.columnId,
        changedFields: fields,
      });
    }
  }

  for (const currentGroup of currentGroups) {
    if (!snapshotGroupsById.has(currentGroup.id)) {
      groupRemoved.push({ id: currentGroup.id, fromColumnId: currentGroup.columnId });
    }
  }

  const groupSort = (a: GroupDelta, b: GroupDelta): number => {
    const byColumn = (a.fromColumnId ?? a.toColumnId ?? '').localeCompare(
      b.fromColumnId ?? b.toColumnId ?? '',
    );
    if (byColumn !== 0) return byColumn;
    return a.id.localeCompare(b.id);
  };
  groupAdded.sort(groupSort);
  groupRemoved.sort(groupSort);
  groupChanged.sort(groupSort);

  // Columns
  const currentColumns = (currentBoard.columns ?? []) as FertilizationColumn[];
  const snapshotColumns = (snapshotContent.columns ?? []) as FertilizationColumn[];
  const currentColumnsById = new Map(currentColumns.map(column => [column.id, column]));
  const snapshotColumnsById = new Map(snapshotColumns.map(column => [column.id, column]));
  const columnAdded: ColumnDelta[] = [];
  const columnRemoved: ColumnDelta[] = [];
  const columnChanged: ColumnDelta[] = [];

  for (const snapshotColumn of snapshotColumns) {
    const currentColumn = currentColumnsById.get(snapshotColumn.id);
    if (!currentColumn) {
      columnAdded.push({ id: snapshotColumn.id, label: columnLabel(snapshotColumn) });
      continue;
    }
    const fields = columnChangedFields(currentColumn, snapshotColumn);
    if (fields.length > 0) {
      columnChanged.push({
        id: snapshotColumn.id,
        label: columnLabel(snapshotColumn),
        changedFields: fields,
      });
    }
  }
  for (const currentColumn of currentColumns) {
    if (!snapshotColumnsById.has(currentColumn.id)) {
      columnRemoved.push({ id: currentColumn.id, label: columnLabel(currentColumn) });
    }
  }
  columnAdded.sort(compareColumnDeltas);
  columnRemoved.sort(compareColumnDeltas);
  columnChanged.sort(compareColumnDeltas);

  // Settings (fixed field order)
  const settings: SettingDelta[] = [];
  const currentRecord = currentBoard as unknown as Record<string, unknown>;
  const snapshotRecord = snapshotContent as unknown as Record<string, unknown>;
  for (const field of SETTING_FIELD_ORDER) {
    if (boardType === 'fertilization' && (field === 'isTimelineExpanded' || field === 'timeSortDirection')) {
      continue;
    }
    if (!sameValue(currentRecord[field], snapshotRecord[field])) {
      settings.push({ field, from: currentRecord[field], to: snapshotRecord[field] });
    }
  }
  // Restoring a snapshot reorders columns, so a reorder-only difference must
  // not be reported as an empty diff. Compare the effective order (explicit
  // order, else column array order) restricted to columns present on both
  // sides so adding/removing a column is not also reported as a reorder.
  const sharedColumnIds = new Set(
    currentColumns.map(column => column.id).filter(id => snapshotColumnsById.has(id)),
  );
  const currentColumnOrder = resolveColumnOrder(currentBoard.columns, currentBoard.columnOrder)
    .filter(id => sharedColumnIds.has(id));
  const snapshotColumnOrder = resolveColumnOrder(
    snapshotContent.columns,
    snapshotContent.columnOrder,
  ).filter(id => sharedColumnIds.has(id));
  if (!sameValue(currentColumnOrder, snapshotColumnOrder)) {
    settings.push({
      field: 'columnOrder',
      from: currentColumnOrder,
      to: snapshotColumnOrder,
    });
  }

  return {
    cards: { added, removed, moved, changed },
    groups: { added: groupAdded, removed: groupRemoved, changed: groupChanged },
    columns: { added: columnAdded, removed: columnRemoved, changed: columnChanged },
    settings,
    counts: {
      current: currentCards.length,
      snapshot: snapshotCards.length,
      added: added.length,
      removed: removed.length,
      moved: moved.length,
      changed: changed.length,
    },
  };
}

export function isDiffEmpty(diff: BoardSnapshotDiff): boolean {
  return (
    diff.cards.added.length === 0 &&
    diff.cards.removed.length === 0 &&
    diff.cards.moved.length === 0 &&
    diff.cards.changed.length === 0 &&
    diff.groups.added.length === 0 &&
    diff.groups.removed.length === 0 &&
    diff.groups.changed.length === 0 &&
    diff.columns.added.length === 0 &&
    diff.columns.removed.length === 0 &&
    diff.columns.changed.length === 0 &&
    diff.settings.length === 0
  );
}
