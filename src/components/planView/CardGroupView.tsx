import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CardGroup } from '@/lib/persistence-types';
import { CheckCircle2, Circle, GripVertical, Layers, Pin, PinOff, Trash2, X } from 'lucide-react';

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
    onDragEnterGroup?: (e: React.DragEvent) => void;
    onDragLeaveGroup?: (e: React.DragEvent) => void;
    isDropTarget?: boolean;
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
    onDragEnterGroup,
    onDragLeaveGroup,
    isDropTarget = false,
    renderCard,
}: CardGroupViewProps<T>) {
    const { t } = useTranslation();
    const [dragArmed, setDragArmed] = useState(false);

    useEffect(() => {
        if (!dragArmed) return;
        const disarm = () => setDragArmed(false);
        window.addEventListener('mouseup', disarm);
        return () => window.removeEventListener('mouseup', disarm);
    }, [dragArmed]);

    const canManage = isModerator && isDraggable;
    // Only offer "merge selection" when the selection contains at least one card
    // outside this group; otherwise the action would merge the group into itself.
    const groupCardIdSet = new Set(group.cardIds);
    const hasExternalSelection = selectedCardIds.some(id => !groupCardIdSet.has(id));
    const showGroupHere = canManage && !!onGroupHere && hasExternalSelection;

    return (
        <div
            data-group-id={group.id}
            draggable={isDraggable && dragArmed}
            onDragStart={(e) => {
                onDragStart(e);
                setDragArmed(false);
            }}
            onDragEnd={() => setDragArmed(false)}
            onDragEnter={onDragEnterGroup}
            onDragOver={(e) => {
                if (!onDropOnGroup) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'move';
            }}
            onDragLeave={onDragLeaveGroup}
            onDrop={(e) => {
                if (!onDropOnGroup) return;
                e.preventDefault();
                e.stopPropagation();
                onDropOnGroup(e);
            }}
            className={`relative rounded-lg border-2 border-dashed bg-muted/20 p-2 space-y-2 transition-colors ${
                group.pinnedAt != null ? 'border-amber-400/70' : 'border-border'
            } ${isSelected ? 'border-emerald-400' : ''}
            ${isDropTarget ? 'ring-2 ring-sky-400 border-sky-400 bg-sky-50/60 dark:bg-sky-900/20' : ''}`}
            style={columnColor ? { borderTopColor: columnColor } : undefined}
        >
            {isDraggable && (
                <div
                    className="absolute -top-3 left-1/2 -translate-x-1/2 z-20 cursor-grab active:cursor-grabbing rounded-full border bg-background px-1 text-muted-foreground shadow-sm hover:text-foreground"
                    title={t('board.dragGroup')}
                    aria-label={t('board.dragGroup')}
                    onMouseDown={(e) => {
                        e.stopPropagation();
                        setDragArmed(true);
                    }}
                    onClick={(e) => e.stopPropagation()}
                >
                    <GripVertical className="h-3 w-3" />
                </div>
            )}
            <div className="flex items-center justify-between gap-1" onClick={(e) => e.stopPropagation()}>
                <div className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
                    <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('board.group.cardsCount', { count: cards.length })}</span>
                </div>
                <div className="flex items-center gap-0.5">
                    {canManage && onToggleSelect && (
                        <button
                            type="button"
                            className={`flex h-5 w-5 items-center justify-center rounded-full transition-colors ${
                                isSelected ? 'text-emerald-500' : 'text-muted-foreground hover:text-foreground'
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
                            className="flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-sky-500"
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
                    {isModerator && (
                        <button
                            type="button"
                            className={`flex h-5 w-5 items-center justify-center rounded-full transition-colors ${
                                group.pinnedAt != null
                                    ? 'text-amber-500 hover:text-amber-600'
                                    : 'text-muted-foreground hover:text-amber-500'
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
                            className="flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-destructive"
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
                            className="flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-destructive"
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
                                className="absolute -top-2 -right-2 z-10 flex h-5 w-5 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm transition-colors hover:text-destructive"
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
