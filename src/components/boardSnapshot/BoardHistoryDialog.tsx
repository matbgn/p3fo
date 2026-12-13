import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { History, Loader2, RefreshCw, Trash2, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { getPersistenceAdapter } from '@/lib/persistence-factory';
import { useScope } from '@/hooks/useScope';
import type {
  BoardSnapshot,
  BoardSnapshotSummary,
  BoardSnapshotType,
  DreamBoardEntity,
  FertilizationBoardEntity,
} from '@/lib/persistence-types';
import {
  defaultSnapshotTitle,
  extractBoardSnapshotContent,
  formatSnapshotTimestamp,
  MAX_SNAPSHOT_TITLE_LENGTH,
  mergeSnapshotContentIntoBoard,
  migrateBoardSnapshotContent,
  snapshotContentIsEmpty,
  snapshotTriggerLabelKey,
  type BoardSnapshotContent,
} from '@/lib/board-snapshots';
import { CURRENT_SCHEMA_VERSION } from '@/lib/schema-version';
import { SnapshotPreview } from './SnapshotPreview';

export interface BoardHistoryButtonProps {
  boardType: BoardSnapshotType;
  currentBoard: DreamBoardEntity | FertilizationBoardEntity;
  isModerator: boolean;
  currentUserId: string;
  currentUserLabel: string | null;
  onRestore: (next: DreamBoardEntity | FertilizationBoardEntity) => Promise<void>;
}

type AnyBoard = DreamBoardEntity | FertilizationBoardEntity;

export const BoardHistoryButton: React.FC<BoardHistoryButtonProps> = props => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button variant="outline" size="sm" className="gap-1" onClick={() => setOpen(true)}>
        <History className="h-4 w-4" />
        {t('boardHistory.button')}
      </Button>
      <BoardHistoryDialog {...props} open={open} onOpenChange={setOpen} />
    </>
  );
};

interface BoardHistoryDialogProps extends BoardHistoryButtonProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const BoardHistoryDialog: React.FC<BoardHistoryDialogProps> = ({
  open,
  onOpenChange,
  boardType,
  currentBoard,
  isModerator,
  currentUserId,
  currentUserLabel,
  onRestore,
}) => {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  const { scopeId } = useScope();

  const [snapshots, setSnapshots] = useState<BoardSnapshotSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<BoardSnapshot | null>(null);
  const [loadingSnapshotId, setLoadingSnapshotId] = useState<string | null>(null);

  const [saveOpen, setSaveOpen] = useState(false);
  const [saveTitle, setSaveTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [renameTarget, setRenameTarget] = useState<BoardSnapshotSummary | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<BoardSnapshotSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const currentContent = extractBoardSnapshotContent(boardType, currentBoard);
  const nothingToSnapshot = snapshotContentIsEmpty(currentContent);

  const loadList = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const adapter = await getPersistenceAdapter();
      const list = await adapter.listBoardSnapshots(boardType, scopeId);
      setSnapshots(list);
      setSelected(prev => {
        if (prev && !list.some(snapshot => snapshot.id === prev.id)) {
          return null;
        }
        return prev;
      });
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [boardType, scopeId]);

  useEffect(() => {
    if (open) {
      void loadList();
      setSelected(null);
    }
  }, [open, loadList]);

  const openSnapshot = useCallback(
    async (summary: BoardSnapshotSummary) => {
      setLoadingSnapshotId(summary.id);
      try {
        const adapter = await getPersistenceAdapter();
        const full = await adapter.getBoardSnapshot(summary.id);
        if (!full) {
          toast({ variant: 'destructive', title: t('boardHistory.loadError') });
          return;
        }
        setSelected(full);
      } catch (error) {
        toast({
          variant: 'destructive',
          title: t('boardHistory.loadError'),
          description: error instanceof Error ? error.message : String(error),
        });
      } finally {
        setLoadingSnapshotId(null);
      }
    },
    [t, toast],
  );

  const beginSave = () => {
    setSaveTitle(
      defaultSnapshotTitle(
        'manual',
        new Date(),
        i18n.language,
        t('boardHistory.trigger.manual'),
      ),
    );
    setSaveError(null);
    setSaveOpen(true);
  };

  const handleSave = async () => {
    if (saving) return;
    const title = saveTitle.trim();
    if (title.length === 0) {
      setSaveError(t('boardHistory.titleRequired'));
      return;
    }
    if (title.length > MAX_SNAPSHOT_TITLE_LENGTH) {
      setSaveError(t('boardHistory.titleTooLong', { max: MAX_SNAPSHOT_TITLE_LENGTH }));
      return;
    }
    if (nothingToSnapshot) {
      setSaveError(t('boardHistory.nothingToSnapshot'));
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const adapter = await getPersistenceAdapter();
      const created = await adapter.createBoardSnapshot({
        boardType,
        scopeCircleId: scopeId,
        title,
        createdBy: currentUserId,
        createdByLabel: currentUserLabel,
        trigger: 'manual',
        schemaVersion: CURRENT_SCHEMA_VERSION,
        content: extractBoardSnapshotContent(boardType, currentBoard),
      });
      setSaveOpen(false);
      toast({ title: t('boardHistory.saved') });
      await loadList();
      await openSnapshot(created);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const beginRename = (summary: BoardSnapshotSummary) => {
    setRenameTarget(summary);
    setRenameTitle(summary.title);
    setRenameError(null);
  };

  const handleRename = async () => {
    if (!renameTarget || renaming) return;
    const title = renameTitle.trim();
    if (title.length === 0) {
      setRenameError(t('boardHistory.titleRequired'));
      return;
    }
    if (title.length > MAX_SNAPSHOT_TITLE_LENGTH) {
      setRenameError(t('boardHistory.titleTooLong', { max: MAX_SNAPSHOT_TITLE_LENGTH }));
      return;
    }
    setRenaming(true);
    setRenameError(null);
    try {
      const adapter = await getPersistenceAdapter();
      await adapter.renameBoardSnapshot(renameTarget.id, title);
      setRenameTarget(null);
      toast({ title: t('boardHistory.renamed') });
      await loadList();
      if (selected?.id === renameTarget.id) {
        setSelected({ ...selected, title });
      }
    } catch (error) {
      setRenameError(error instanceof Error ? error.message : String(error));
    } finally {
      setRenaming(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      const adapter = await getPersistenceAdapter();
      await adapter.deleteBoardSnapshot(deleteTarget.id);
      if (selected?.id === deleteTarget.id) setSelected(null);
      setDeleteTarget(null);
      toast({ title: t('boardHistory.deleted') });
      await loadList();
    } catch (error) {
      toast({
        variant: 'destructive',
        title: t('boardHistory.deleteFailed'),
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setDeleting(false);
    }
  };

  const handleRestore = async () => {
    if (!selected || restoring || !isModerator) return;
    setRestoring(true);
    try {
      // Validate and migrate before writing anything. A snapshot from a newer
      // schema must not create a safety snapshot or prune history on a restore
      // that is guaranteed to fail, and a safety-snapshot write must not mask
      // the schema error.
      if (selected.schemaVersion > CURRENT_SCHEMA_VERSION) {
        throw new Error(t('boardHistory.schemaTooNew', { version: selected.schemaVersion }));
      }
      const migrated = migrateBoardSnapshotContent(
        boardType,
        selected.content as BoardSnapshotContent,
        selected.schemaVersion,
      );
      const next =
        boardType === 'dream'
          ? mergeSnapshotContentIntoBoard(
              'dream',
              currentBoard as DreamBoardEntity,
              migrated as BoardSnapshotContent as never,
            )
          : mergeSnapshotContentIntoBoard(
              'fertilization',
              currentBoard as FertilizationBoardEntity,
              migrated as BoardSnapshotContent as never,
            );

      const adapter = await getPersistenceAdapter();

      const safetyContent = extractBoardSnapshotContent(boardType, currentBoard);
      if (!snapshotContentIsEmpty(safetyContent)) {
        try {
          await adapter.createBoardSnapshot({
            boardType,
            scopeCircleId: scopeId,
            title: defaultSnapshotTitle(
              'before-restore',
              new Date(),
              i18n.language,
              t('boardHistory.trigger.before-restore'),
            ),
            createdBy: currentUserId,
            createdByLabel: currentUserLabel,
            trigger: 'before-restore',
            schemaVersion: CURRENT_SCHEMA_VERSION,
            content: safetyContent,
          });
        } catch (error) {
          toast({
            variant: 'destructive',
            title: t('boardHistory.restoreSafetyFailed'),
            description: error instanceof Error ? error.message : String(error),
          });
          return;
        }
      }

      await onRestore(next as AnyBoard);
      setRestoreConfirmOpen(false);
      toast({ title: t('boardHistory.restoreSuccess') });
      await loadList();
      onOpenChange(false);
    } catch (error) {
      toast({
        variant: 'destructive',
        title: t('boardHistory.restoreFailed'),
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setRestoring(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle>{t('boardHistory.title')}</DialogTitle>
            <DialogDescription>{t('boardHistory.description')}</DialogDescription>
          </DialogHeader>

          <div className="grid min-h-0 gap-4 md:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
            <div className="flex min-h-0 flex-col gap-2">
              {isModerator && (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    onClick={beginSave}
                    disabled={nothingToSnapshot}
                    className="flex-1"
                  >
                    {t('boardHistory.saveSnapshot')}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void loadList()}
                    disabled={loading}
                    aria-label={t('boardHistory.refresh')}
                  >
                    <RefreshCw className="h-4 w-4" />
                  </Button>
                </div>
              )}

              {nothingToSnapshot && (
                <p className="text-xs text-muted-foreground">{t('boardHistory.nothingToSnapshot')}</p>
              )}

              <ScrollArea className="h-[55vh] rounded-md border">
                <div className="p-2">
                  {loading && snapshots.length === 0 ? (
                    <div className="flex justify-center p-6">
                      <LoadingSpinner />
                    </div>
                  ) : loadError ? (
                    <div className="space-y-2 p-3 text-sm">
                      <p className="text-destructive">{t('boardHistory.loadError')}</p>
                      <p className="break-words text-xs text-muted-foreground">{loadError}</p>
                      <Button size="sm" variant="outline" onClick={() => void loadList()}>
                        {t('boardHistory.retry')}
                      </Button>
                    </div>
                  ) : snapshots.length === 0 ? (
                    <p className="p-3 text-sm text-muted-foreground">{t('boardHistory.noSnapshots')}</p>
                  ) : (
                    <ul className="space-y-1">
                      {snapshots.map(snapshot => {
                        const isActive = selected?.id === snapshot.id;
                        return (
                          <li
                            key={snapshot.id}
                            className={`rounded-md border p-2 transition-colors ${
                              isActive ? 'border-primary bg-muted' : 'border-transparent hover:bg-muted'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => void openSnapshot(snapshot)}
                              className="w-full text-left"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate text-sm font-medium" title={snapshot.title}>
                                  {snapshot.title}
                                </span>
                                {loadingSnapshotId === snapshot.id && (
                                  <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                                )}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                                <span>{formatSnapshotTimestamp(snapshot.createdAt, i18n.language)}</span>
                                <Badge variant="outline" className="px-1 py-0 text-[10px]">
                                  {t(snapshotTriggerLabelKey(snapshot.trigger))}
                                </Badge>
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                {snapshot.createdByLabel && <span>{snapshot.createdByLabel}</span>}
                                <span>{t('boardHistory.cardsCount', { count: snapshot.cardCount })}</span>
                                <span>{t('boardHistory.groupsCount', { count: snapshot.groupCount })}</span>
                              </div>
                            </button>
                            {isModerator && (
                              <div className="mt-2 flex gap-1">
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-xs"
                                  onClick={() => beginRename(snapshot)}
                                >
                                  <Pencil className="mr-1 h-3 w-3" />
                                  {t('boardHistory.rename')}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-xs text-destructive"
                                  onClick={() => setDeleteTarget(snapshot)}
                                >
                                  <Trash2 className="mr-1 h-3 w-3" />
                                  {t('boardHistory.delete')}
                                </Button>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </ScrollArea>
            </div>

            <div className="min-h-0">
              {selected ? (
                <SnapshotPreview
                  snapshot={selected}
                  currentBoard={currentBoard}
                  isModerator={isModerator}
                  currentUserId={currentUserId}
                  isRestoring={restoring}
                  onRestore={() => setRestoreConfirmOpen(true)}
                />
              ) : (
                <div className="flex h-[55vh] items-center justify-center rounded-md border text-sm text-muted-foreground">
                  {t('boardHistory.selectPrompt')}
                </div>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('boardHistory.saveSnapshot')}</DialogTitle>
            <DialogDescription>{t('boardHistory.saveDescription')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Input
              value={saveTitle}
              maxLength={MAX_SNAPSHOT_TITLE_LENGTH}
              onChange={event => setSaveTitle(event.target.value)}
              placeholder={t('boardHistory.saveTitlePlaceholder')}
            />
            <p className="text-xs text-muted-foreground">
              {t('boardHistory.cardsCount', { count: currentContent.cards?.length ?? 0 })}
              {' · '}
              {t('boardHistory.groupsCount', { count: currentContent.groups?.length ?? 0 })}
            </p>
            {saveError && <p className="text-sm text-destructive">{saveError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaveOpen(false)} disabled={saving}>
              {t('common.cancel')}
            </Button>
            <Button onClick={() => void handleSave()} disabled={saving}>
              {saving ? t('boardHistory.saving') : t('boardHistory.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={renameTarget !== null} onOpenChange={next => !next && setRenameTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('boardHistory.rename')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Input
              value={renameTitle}
              maxLength={MAX_SNAPSHOT_TITLE_LENGTH}
              onChange={event => setRenameTitle(event.target.value)}
            />
            {renameError && <p className="text-sm text-destructive">{renameError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameTarget(null)} disabled={renaming}>
              {t('common.cancel')}
            </Button>
            <Button onClick={() => void handleRename()} disabled={renaming}>
              {renaming ? t('boardHistory.saving') : t('boardHistory.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteTarget !== null} onOpenChange={next => !next && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('boardHistory.deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('boardHistory.deleteDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={event => {
                event.preventDefault();
                void handleDelete();
              }}
              disabled={deleting}
            >
              {deleting ? t('boardHistory.deleting') : t('boardHistory.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={restoreConfirmOpen} onOpenChange={setRestoreConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('boardHistory.restoreConfirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('boardHistory.restoreConfirmBody')} {t('boardHistory.restoreConfirmSettings')}{' '}
              {t('boardHistory.restoreConfirmLastWriteWins')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={restoring}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={event => {
                event.preventDefault();
                void handleRestore();
              }}
              disabled={restoring}
            >
              {restoring ? t('boardHistory.restoring') : t('boardHistory.restore')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};
