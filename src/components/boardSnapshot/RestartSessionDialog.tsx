import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { getPersistenceAdapter } from '@/lib/persistence-factory';
import type {
  BoardSnapshotType,
  DreamBoardEntity,
  FertilizationBoardEntity,
} from '@/lib/persistence-types';
import {
  defaultSnapshotTitle,
  extractBoardSnapshotContent,
  snapshotContentIsEmpty,
} from '@/lib/board-snapshots';
import { CURRENT_SCHEMA_VERSION } from '@/lib/schema-version';

interface RestartSessionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  boardType: BoardSnapshotType;
  currentBoard: DreamBoardEntity | FertilizationBoardEntity;
  /** Active scope the board (and its history) belongs to. */
  scopeCircleId?: string | null;
  currentUserId: string;
  currentUserLabel: string | null;
  onRestart: () => Promise<void>;
}

/**
 * Shared restart confirmation. Offers a default-checked "save a snapshot
 * before clearing" checkbox and only clears the board after the snapshot (when
 * requested) succeeded.
 */
export const RestartSessionDialog: React.FC<RestartSessionDialogProps> = ({
  open,
  onOpenChange,
  boardType,
  currentBoard,
  scopeCircleId,
  currentUserId,
  currentUserLabel,
  onRestart,
}) => {
  const { t, i18n } = useTranslation();
  const [saveSnapshot, setSaveSnapshot] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSaveSnapshot(true);
      setError(null);
      setBusy(false);
    }
  }, [open]);

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (saveSnapshot) {
        const content = extractBoardSnapshotContent(boardType, currentBoard);
        if (!snapshotContentIsEmpty(content)) {
          const adapter = await getPersistenceAdapter();
          await adapter.createBoardSnapshot({
            boardType,
            scopeCircleId: scopeCircleId ?? undefined,
            title: defaultSnapshotTitle(
              'before-restart',
              new Date(),
              i18n.language,
              t('boardHistory.trigger.before-restart'),
            ),
            createdBy: currentUserId,
            createdByLabel: currentUserLabel,
            trigger: 'before-restart',
            schemaVersion: CURRENT_SCHEMA_VERSION,
            content,
          });
        }
      }
      await onRestart();
      onOpenChange(false);
    } catch (snapshotError) {
      setError(snapshotError instanceof Error ? snapshotError.message : String(snapshotError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={next => {
        if (!busy) onOpenChange(next);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('boardHistory.restartTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t('boardHistory.restartMessage')}</AlertDialogDescription>
        </AlertDialogHeader>

        <div className="flex items-start gap-2 py-2">
          <Checkbox
            id="restart-save-snapshot"
            checked={saveSnapshot}
            onCheckedChange={value => setSaveSnapshot(value === true)}
            disabled={busy}
          />
          <Label htmlFor="restart-save-snapshot" className="text-sm leading-tight">
            {t('boardHistory.restartSaveSnapshot')}
          </Label>
        </div>

        {error && <p className="text-sm text-destructive">{error}</p>}

        <AlertDialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="destructive"
            onClick={() => void handleConfirm()}
            disabled={busy}
          >
            {busy ? t('boardHistory.restarting') : t('boardHistory.restartConfirm')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
