import React from 'react';
import { useTranslation } from 'react-i18next';
import type { CardGroup } from '@/lib/persistence-types';
import { CheckCircle2, Circle, Layers, Pin, PinOff, Trash2, X } from 'lucide-react';
import { useItemDragAndDrop } from '@/hooks/useItemDragAndDrop';
import { DragHandle } from './DragHandle';

export interface CardGroupViewProps<T extends { id: string }> {
    group: CardGroup;
    cards: T[];
    columnColor?: string;
    isModerator: boolean;
    isDraggable: boolean;
    isSelected: boolean;
    selectedCardIds: string[];
    onTogglePin: () => void;
    onUngroup: () => void;
    onDeleteGroup?: () => void;
    onPopout: (cardId: string) => void;
    onToggleSelect?: () => void;
    onGroupHere?: () => void;
    onDragStart: (e: React.DragEvent) => void;
    onDropOnGroup?: (e: React.DragEvent) => void;
    renderCard: (card: T) => React.ReactNode;
}

/**
 * Renders a group of cards as one column item, with group-level actions
 * (select, merge selection, pin, ungroup) and a per-card pop-out action.
 */
export function CardGroupView<T extends { id: string }>({
    group,
    cards,
    columnColor,
    isModerator,
    isDraggable,
    isSelected,
    selectedCardIds,
    onTogglePin,
    onUngroup,
    onDeleteGroup,
    onPopout,
    onToggleSelect,
    onGroupHere,
    onDragStart,
    onDropOnGroup,
    renderCard,
}: CardGroupViewProps<T>) {
    const { t } = useTranslation();
    const { armDrag, isDropTarget, dragProps, dropProps } = useItemDragAndDrop({
        enabled: isDraggable,
        onDragStart,
        onDrop: onDropOnGroup,
    });

    const canManage = isModerator && isDraggable;
    // Only offer "merge selection" when the selection contains at least one card
    // outside this group; otherwise the action would merge the group into itself.
    const groupCardIdSet = new Set(group.cardIds);
    const hasExternalSelection = selectedCardIds.some(id => !groupCardIdSet.has(id));
    const showGroupHere = canManage && !!onGroupHere && hasExternalSelection;

    return (
        <div
            data-group-id={group.id}
            {...dragProps}
            {...dropProps}
            className={`relative rounded-lg border-2 border-dashed bg-muted/20 p-2 space-y-2 transition-colors ${
                group.pinnedAt != null ? 'border-amber-400/70' : 'border-border'
            } ${isSelected ? 'border-emerald-400' : ''}
            ${isDropTarget ? 'ring-2 ring-sky-400 border-sky-400 bg-sky-50/60 dark:bg-sky-900/20' : ''}`}
        >
            {isDraggable && (
                <DragHandle title={t('board.dragGroup')} onArm={armDrag} />
            )}
            <div className="flex items-center justify-between gap-1" onClick={(e) => e.stopPropagation()}>
                <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    {columnColor && (
                        <span
                            className="h-2 w-2 shrink-0 rounded-full border border-border/60"
                            style={{ backgroundColor: columnColor }}
                            aria-hidden="true"
                        />
                    )}
                    <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('board.group.cardsCount', { count: cards.length })}</span>
                </div>
                <div className="flex items-center gap-0.5">
                    {canManage && onToggleSelect && (
                        <button
                            type="button"
                            className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                                isSelected ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground hover:bg-background hover:text-foreground'
                            }`}
                            aria-label={isSelected ? t('board.group.deselectGroup') : t('board.group.selectGroup')}
                            title={isSelected ? t('board.group.deselectGroup') : t('board.group.selectGroup')}
                            onClick={(e) => {
                                e.stopPropagation();
                                onToggleSelect();
                            }}
                        >
                            {isSelected ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Circle className="h-3.5 w-3.5" />}
                        </button>
                    )}
                    {showGroupHere && (
                        <button
                            type="button"
                            className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-sky-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            aria-label={t('board.group.create')}
                            title={t('board.group.create')}
                            onClick={(e) => {
                                e.stopPropagation();
                                onGroupHere?.();
                            }}
                        >
                            <Layers className="h-3.5 w-3.5" />
                        </button>
                    )}
                    {canManage && (
                        <button
                            type="button"
                            className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                                group.pinnedAt != null
                                    ? 'text-amber-600 hover:text-amber-700 dark:text-amber-400'
                                    : 'text-muted-foreground hover:bg-background hover:text-amber-700 dark:hover:text-amber-400'
                            }`}
                            aria-label={group.pinnedAt != null ? t('board.group.unpin') : t('board.group.pin')}
                            title={group.pinnedAt != null ? t('board.group.unpin') : t('board.group.pin')}
                            onClick={(e) => {
                                e.stopPropagation();
                                onTogglePin();
                            }}
                        >
                            {group.pinnedAt != null ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                        </button>
                    )}
                    {canManage && (
                        <button
                            type="button"
                            className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:hover:text-red-400"
                            aria-label={t('board.group.ungroup')}
                            title={t('board.group.ungroup')}
                            onClick={(e) => {
                                e.stopPropagation();
                                onUngroup();
                            }}
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    )}
                    {canManage && onDeleteGroup && (
                        <button
                            type="button"
                            className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:hover:text-red-400"
                            aria-label={t('board.group.deleteGroup')}
                            title={t('board.group.deleteGroup')}
                            onClick={(e) => {
                                e.stopPropagation();
                                onDeleteGroup();
                            }}
                        >
                            <Trash2 className="h-3.5 w-3.5" />
                        </button>
                    )}
                </div>
            </div>
            <div className="space-y-2">
                {cards.map(card => (
                    <div key={card.id} className="relative">
                        {renderCard(card)}
                        {canManage && (
                            <button
                                type="button"
                                className="absolute -right-2 -top-2 z-10 flex h-6 w-6 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm transition-colors hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:hover:text-red-400"
                                aria-label={t('board.group.popOut')}
                                title={t('board.group.popOut')}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    onPopout(card.id);
                                }}
                            >
                                <X className="h-3 w-3" />
                            </button>
                        )}
                    </div>
                ))}
            </div>
        </div>
    );
}
