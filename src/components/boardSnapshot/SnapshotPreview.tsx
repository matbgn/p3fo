import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ScrollArea } from '@/components/ui/scroll-area';
import type {
  BoardSnapshot,
  DreamBoardEntity,
  DreamSnapshotContent,
  FertilizationBoardEntity,
  FertilizationSnapshotContent,
} from '@/lib/persistence-types';
import {
  extractBoardSnapshotContent,
  formatSnapshotTimestamp,
  maskSnapshotContentForViewer,
} from '@/lib/board-snapshots';
import { diffBoardContent, isDiffEmpty, type BoardSnapshotDiff } from '@/lib/board-snapshot-diff';

interface SnapshotPreviewProps {
  snapshot: BoardSnapshot;
  currentBoard: DreamBoardEntity | FertilizationBoardEntity;
  isModerator: boolean;
  currentUserId: string;
  isRestoring?: boolean;
  onRestore?: () => void;
}

const ownerIdsByCard = (
  cards: Array<{ id: string; ownerId?: string | null }> | undefined,
): Map<string, string | null> =>
  new Map((cards ?? []).map(card => [card.id, card.ownerId ?? null]));

function formatValue(value: unknown): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function DeltaList({
  title,
  items,
}: {
  title: string;
  items: { key: string; text: string }[];
}) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-1">
      <div className="text-xs font-semibold uppercase text-muted-foreground">{title}</div>
      <ul className="space-y-0.5 text-sm">
        {items.map(item => (
          <li key={item.key} className="break-words">
            {item.text}
          </li>
        ))}
      </ul>
    </div>
  );
}

export const SnapshotPreview: React.FC<SnapshotPreviewProps> = ({
  snapshot,
  currentBoard,
  isModerator,
  currentUserId,
  isRestoring,
  onRestore,
}) => {
  const { t, i18n } = useTranslation();

  // Masking is derived from the board's assigned moderator inside
  // `maskSnapshotContentForViewer`. The page-level `isModerator` prop must not
  // be forwarded here: `DreamView` expands it to every viewer when the board has
  // no moderator, which would leak hidden-edition history. `isModerator` below
  // only gates the restore button.
  const maskedSnapshot = useMemo(
    () => maskSnapshotContentForViewer(snapshot.content, currentBoard, currentUserId),
    [snapshot.content, currentBoard, currentUserId],
  );

  const maskedCurrent = useMemo(
    () =>
      maskSnapshotContentForViewer(
        extractBoardSnapshotContent(snapshot.boardType, currentBoard),
        currentBoard,
        currentUserId,
      ),
    [snapshot.boardType, currentBoard, currentUserId],
  );

  const diff: BoardSnapshotDiff = useMemo(
    () =>
      diffBoardContent(
        snapshot.boardType,
        maskedCurrent as DreamBoardEntity | FertilizationBoardEntity,
        maskedSnapshot,
        {
          hiddenPlaceholder: t('boardHistory.hiddenPlaceholder'),
          // Masking strips anonymous-card ownership for display, so compare the
          // raw owner ids to report ownership-only restores.
          currentOwnerIds: ownerIdsByCard(currentBoard.cards),
          snapshotOwnerIds: ownerIdsByCard(snapshot.content.cards),
        },
      ),
    [snapshot.boardType, snapshot.content.cards, currentBoard.cards, maskedCurrent, maskedSnapshot, t],
  );

  const hiddenPlaceholder = t('boardHistory.hiddenPlaceholder');
  const labelFor = (content: string) => content || hiddenPlaceholder;

  const summaryContent =
    snapshot.boardType === 'dream'
      ? (maskedSnapshot as DreamSnapshotContent)
      : (maskedSnapshot as FertilizationSnapshotContent);

  const columns = summaryContent.columns ?? [];
  const cardsByColumn = new Map<string, typeof summaryContent.cards>();
  for (const card of summaryContent.cards ?? []) {
    const list = cardsByColumn.get(card.columnId) ?? [];
    list.push(card);
    cardsByColumn.set(card.columnId, list);
  }

  const settingsRows: { label: string; value: string }[] = [
    {
      label: t('boardSnapshot.settings.hiddenEdition'),
      value: summaryContent.hiddenEdition
        ? t('boardSnapshot.on')
        : t('boardSnapshot.off'),
    },
    {
      label: t('boardSnapshot.settings.votingMode'),
      value: summaryContent.votingMode,
    },
    {
      label: t('boardSnapshot.settings.votingPhase'),
      value: summaryContent.votingPhase,
    },
    {
      label: t('boardSnapshot.settings.maxPointsPerUser'),
      value: formatValue(summaryContent.maxPointsPerUser),
    },
    {
      label: t('boardSnapshot.settings.showAllLinks'),
      value: summaryContent.showAllLinks ? t('boardSnapshot.on') : t('boardSnapshot.off'),
    },
    {
      label: t('boardSnapshot.settings.showOfflineVotesPanel'),
      value: summaryContent.showOfflineVotesPanel
        ? t('boardSnapshot.on')
        : t('boardSnapshot.off'),
    },
  ];
  if (snapshot.boardType === 'dream') {
    const dreamSummary = maskedSnapshot as DreamSnapshotContent;
    settingsRows.push(
      {
        label: t('boardSnapshot.settings.isTimelineExpanded'),
        value: dreamSummary.isTimelineExpanded
          ? t('boardSnapshot.on')
          : t('boardSnapshot.off'),
      },
      {
        label: t('boardSnapshot.settings.timeSortDirection'),
        value: dreamSummary.timeSortDirection,
      },
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Tabs defaultValue="summary" className="flex min-h-0 flex-1 flex-col">
        <TabsList className="self-start">
          <TabsTrigger value="summary">{t('boardSnapshot.summaryTab')}</TabsTrigger>
          <TabsTrigger value="changes">{t('boardSnapshot.changesTab')}</TabsTrigger>
        </TabsList>

        <TabsContent value="summary" className="min-h-0 flex-1">
          <ScrollArea className="h-[55vh] pr-3">
            <div className="space-y-4">
              <div className="flex flex-wrap gap-2 text-sm">
                <Badge variant="secondary">
                  {t('boardHistory.cardsCount', { count: summaryContent.cards?.length ?? 0 })}
                </Badge>
                <Badge variant="secondary">
                  {t('boardHistory.groupsCount', { count: summaryContent.groups?.length ?? 0 })}
                </Badge>
                <Badge variant="outline">
                  {formatSnapshotTimestamp(snapshot.createdAt, i18n.language)}
                </Badge>
              </div>

              {columns.map(column => {
                const cards = cardsByColumn.get(column.id) ?? [];
                return (
                  <div key={column.id} className="space-y-1">
                    <div className="text-sm font-semibold">
                      {column.title || column.id}{' '}
                      <span className="text-muted-foreground">({cards.length})</span>
                    </div>
                    {cards.length === 0 ? (
                      <p className="text-xs text-muted-foreground">{t('boardSnapshot.emptyColumn')}</p>
                    ) : (
                      <ul className="list-disc space-y-0.5 pl-5 text-sm">
                        {cards.map(card => (
                          <li key={card.id} className="break-words">
                            {labelFor(card.content)}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}

              {(summaryContent.groups?.length ?? 0) > 0 && (
                <div className="space-y-1">
                  <div className="text-sm font-semibold">{t('boardSnapshot.groups')}</div>
                  <ul className="list-disc space-y-0.5 pl-5 text-sm">
                    {(summaryContent.groups ?? []).map(group => (
                      <li key={group.id}>
                        {group.columnId}: {group.cardIds.join(', ')}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="space-y-1">
                <div className="text-sm font-semibold">{t('boardSnapshot.settingsTitle')}</div>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                  {settingsRows.map(row => (
                    <React.Fragment key={row.label}>
                      <dt className="text-muted-foreground">{row.label}</dt>
                      <dd className="break-words">{row.value}</dd>
                    </React.Fragment>
                  ))}
                </dl>
              </div>
            </div>
          </ScrollArea>
        </TabsContent>

        <TabsContent value="changes" className="min-h-0 flex-1">
          <ScrollArea className="h-[55vh] pr-3">
            {isDiffEmpty(diff) ? (
              <p className="text-sm text-muted-foreground">{t('boardSnapshot.noDifferences')}</p>
            ) : (
              <div className="space-y-4">
                <div className="text-sm text-muted-foreground">
                  {t('boardSnapshot.counts', {
                    current: diff.counts.current,
                    snapshot: diff.counts.snapshot,
                  })}
                </div>

                <DeltaList
                  title={t('boardSnapshot.added')}
                  items={diff.cards.added.map(delta => ({ key: delta.id, text: delta.label }))}
                />
                <DeltaList
                  title={t('boardSnapshot.removed')}
                  items={diff.cards.removed.map(delta => ({ key: delta.id, text: delta.label }))}
                />
                <DeltaList
                  title={t('boardSnapshot.moved')}
                  items={diff.cards.moved.map(delta => ({
                    key: delta.id,
                    text: `${delta.label} (${delta.fromColumnId} → ${delta.toColumnId})`,
                  }))}
                />
                <DeltaList
                  title={t('boardSnapshot.changed')}
                  items={diff.cards.changed.map(delta => ({
                    key: delta.id,
                    text: `${delta.label} — ${(delta.changedFields ?? []).join(', ')}`,
                  }))}
                />

                <DeltaList
                  title={t('boardSnapshot.groupsChanged')}
                  items={[
                    ...diff.groups.added.map(delta => ({
                      key: `ga-${delta.id}`,
                      text: `+ ${delta.id} (${delta.fromColumnId ?? ''})`,
                    })),
                    ...diff.groups.removed.map(delta => ({
                      key: `gr-${delta.id}`,
                      text: `− ${delta.id} (${delta.fromColumnId ?? ''})`,
                    })),
                    ...diff.groups.changed.map(delta => ({
                      key: `gc-${delta.id}`,
                      text: `${delta.id} — ${(delta.changedFields ?? []).join(', ')}`,
                    })),
                  ]}
                />

                <DeltaList
                  title={t('boardSnapshot.columnsChanged')}
                  items={[
                    ...diff.columns.added.map(delta => ({
                      key: `ca-${delta.id}`,
                      text: `+ ${delta.label}`,
                    })),
                    ...diff.columns.removed.map(delta => ({
                      key: `cr-${delta.id}`,
                      text: `− ${delta.label}`,
                    })),
                    ...diff.columns.changed.map(delta => ({
                      key: `cc-${delta.id}`,
                      text: `${delta.label} — ${(delta.changedFields ?? []).join(', ')}`,
                    })),
                  ]}
                />

                <DeltaList
                  title={t('boardSnapshot.settingsTitle')}
                  items={diff.settings.map(setting => ({
                    key: setting.field,
                    text: `${setting.field}: ${formatValue(setting.from)} → ${formatValue(setting.to)}`,
                  }))}
                />
              </div>
            )}
          </ScrollArea>
        </TabsContent>
      </Tabs>

      {isModerator && onRestore && (
        <div className="mt-3 flex justify-end border-t pt-3">
          <Button variant="destructive" onClick={onRestore} disabled={isRestoring}>
            {isRestoring ? t('boardHistory.restoring') : t('boardHistory.restore')}
          </Button>
        </div>
      )}
    </div>
  );
};
