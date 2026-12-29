import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Lock, Unlock, Plus, HatGlasses, ChevronDown, ChevronUp, GripVertical, Palette } from 'lucide-react';
import { readColumnDragId } from '@/lib/column-order';
import { useNestedDragDepth } from '@/hooks/useNestedDropTarget';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';

export interface ColumnDefinition {
    id: string;
    title: string;
    color: string;
    isLocked: boolean;
}

interface BoardColumnProps<T> {
    column: ColumnDefinition;
    cards: T[];
    activeColumnId: string | null;
    onSetActiveColumnId: (id: string | null) => void;
    onAddCard: (content: string, anonymous: boolean, tag?: string) => void;
    /** Custom renderer for the whole card list (e.g. cards + groups). */
    renderCardList?: () => React.ReactNode;
    /** Override the header counter when groups collapse multiple cards. */
    cardCount?: number;

    // Optional tag selector for add input (e.g. fact tags)
    tagOptions?: { value: string; label: string; letter: string; className?: string }[];
    tagValue?: string;
    onTagChange?: (value: string) => void;

    // Drag & Drop
    onDragOver: (e: React.DragEvent) => void;
    onDrop: (e: React.DragEvent) => void;

    // Sorting
    sortOrder?: 'asc' | 'desc' | 'none';
    onToggleSort?: () => void;

    // Extra Header Actions (e.g. Timeline toggle)
    headerActions?: React.ReactNode;

    // Lock logic
    isModerator?: boolean;
    onToggleLock?: () => void;

    // Editing Title
    isEditingTitle?: boolean;
    editingTitleValue?: string;
    onEditingTitleChange?: (val: string) => void;
    onEditingTitleCommit?: () => void;
    onEditingTitleCancel?: () => void;
    onTitleDoubleClick?: () => void;
    onChangeColor?: (color: string) => void;

    // Column reordering
    onColumnDragStart?: (e: React.DragEvent) => void;
    onColumnDragOver?: (e: React.DragEvent) => void;
    onColumnDragLeave?: () => void;
    onColumnDragEnd?: () => void;
    onColumnDrop?: (e: React.DragEvent) => void;
    isColumnDropTarget?: boolean;
    columnDropPosition?: 'before' | 'after' | null;

    className?: string;
    votingToolbar?: React.ReactNode;
}

const COLUMN_COLORS = ['#FFFFFF', '#FACC15', '#F87171', '#FB923C', '#4ADE80', '#60A5FA', '#A78BFA', '#030303'];

export function BoardColumn<T extends { id: string }>({
    column,
    cards,
    activeColumnId,
    onSetActiveColumnId,
    onAddCard,
    renderCardList,
    cardCount,
    onDragOver,
    onDrop,
    sortOrder,
    onToggleSort,
    headerActions,
    isModerator,
    onToggleLock,
    isEditingTitle,
    editingTitleValue,
    onEditingTitleChange,
    onEditingTitleCommit,
    onEditingTitleCancel,
    onTitleDoubleClick,
    onChangeColor,
    onColumnDragStart,
    onColumnDragOver,
    onColumnDragLeave,
    onColumnDragEnd,
    onColumnDrop,
    isColumnDropTarget = false,
    columnDropPosition = null,
    className = "min-w-[300px] w-1/5",
    votingToolbar,
    tagOptions,
    tagValue,
    onTagChange,
}: BoardColumnProps<T>) {
    const { t } = useTranslation();
    const [newCardContent, setNewCardContent] = useState('');
    const [isAnonymousMode, setIsAnonymousMode] = useState(false);
    // dragenter/dragleave bubble from descendants; track nesting depth so
    // leaving a child card/header does not cancel an in-progress column drag.
    const columnDragDepth = useNestedDragDepth({
        onLeaveAll: () => onColumnDragLeave?.(),
    });
    const finishColumnDrag = () => {
        columnDragDepth.reset();
        onColumnDragLeave?.();
        onColumnDragEnd?.();
    };

    // Initial sort button title
    const sortTitle = sortOrder === 'desc'
        ? t('board.sortedHighToLow')
        : sortOrder === 'asc'
            ? t('board.sortedLowToHigh')
            : t('board.sortByVotes');

    const count = cardCount ?? cards.length;

    return (
        <div
            className={`relative flex flex-col rounded-lg border bg-background transition-shadow ${className} ${
                isColumnDropTarget ? 'ring-2 ring-primary/40' : ''
            }`}
            onDragOver={(e) => {
                onDragOver(e);
                onColumnDragOver?.(e);
            }}
            onDragEnter={columnDragDepth.enter}
            onDragLeave={columnDragDepth.leave}
            onDropCapture={columnDragDepth.reset}
            onDragEndCapture={columnDragDepth.reset}
            onDrop={(e) => {
                if (readColumnDragId(e.dataTransfer) && onColumnDrop) {
                    e.preventDefault();
                    onColumnDrop(e);
                } else {
                    onDrop(e);
                }
            }}
        >
            {isColumnDropTarget && columnDropPosition && (
                <div
                    className={`pointer-events-none absolute top-0 bottom-0 w-1 rounded bg-primary z-20 ${
                        columnDropPosition === 'before' ? '-left-2.5' : '-right-2.5'
                    }`}
                    aria-hidden="true"
                />
            )}
            {/* Column Header */}
            <div
                className="flex items-center justify-between gap-2 rounded-t-lg border-b bg-background px-3 py-2.5"
                style={{ borderTop: `4px solid ${column.color}` }}
            >
                {isEditingTitle ? (
                    <Input
                        autoFocus
                        value={editingTitleValue}
                        onChange={(e) => onEditingTitleChange?.(e.target.value)}
                        onBlur={onEditingTitleCommit}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') onEditingTitleCommit?.();
                            else if (e.key === 'Escape') onEditingTitleCancel?.();
                        }}
                        className="h-7 min-w-0 px-1 py-0 text-sm font-semibold"
                        onClick={(e) => e.stopPropagation()}
                    />
                ) : (
                    <span
                        className={`min-w-0 truncate text-sm font-semibold leading-tight ${isModerator && onTitleDoubleClick ? 'cursor-pointer' : ''}`}
                        onDoubleClick={(e) => {
                            if (isModerator && onTitleDoubleClick) {
                                e.stopPropagation();
                                onTitleDoubleClick();
                            }
                        }}
                    >
                        {column.title}
                    </span>
                )}

                <div className="flex shrink-0 items-center gap-0.5">
                    {isModerator && onColumnDragStart && (
                        <div
                            draggable
                            onDragStart={(e) => {
                                e.stopPropagation();
                                onColumnDragStart(e);
                            }}
                            onDragEnd={finishColumnDrag}
                            className="flex h-7 w-7 cursor-grab items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:cursor-grabbing"
                            title={t('board.reorderColumn')}
                            aria-label={t('board.reorderColumn')}
                            onClick={(e) => e.stopPropagation()}
                        >
                            <GripVertical className="h-3.5 w-3.5" />
                        </div>
                    )}
                    <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-muted px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                        {count}
                    </span>

                    {isModerator && onChangeColor && (
                        <Popover>
                            <PopoverTrigger asChild>
                                <button
                                    type="button"
                                    className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                                    title={t('board.changeColumnColor')}
                                    aria-label={t('board.changeColumnColor')}
                                    onClick={(e) => e.stopPropagation()}
                                >
                                    <Palette className="h-3.5 w-3.5" />
                                </button>
                            </PopoverTrigger>
                            <PopoverContent className="w-auto p-2" align="end" onClick={(e) => e.stopPropagation()}>
                                <div className="grid grid-cols-4 gap-1.5">
                                    {COLUMN_COLORS.map(color => (
                                        <button
                                            key={color}
                                            type="button"
                                            className={`h-6 w-6 rounded border-2 transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
                                                column.color.toUpperCase() === color.toUpperCase() ? 'border-primary' : 'border-border'
                                            }`}
                                            style={{ backgroundColor: color }}
                                            title={color}
                                            aria-label={color}
                                            aria-pressed={column.color.toUpperCase() === color.toUpperCase()}
                                            onClick={() => onChangeColor(color)}
                                        />
                                    ))}
                                </div>
                            </PopoverContent>
                        </Popover>
                    )}

                    {/* Custom Actions (e.g. Timeline toggle) */}
                    {headerActions}

                    {/* Sort Button */}
                    {onToggleSort && (
                        <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground hover:text-foreground"
                            onClick={onToggleSort}
                            title={sortTitle}
                            aria-label={sortTitle}
                        >
                            {sortOrder === 'desc' ? (
                                <ChevronDown className="h-3.5 w-3.5 text-primary" />
                            ) : sortOrder === 'asc' ? (
                                <ChevronUp className="h-3.5 w-3.5 text-primary" />
                            ) : (
                                <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                            )}
                        </Button>
                    )}

                    {/* Lock Button */}
                    {isModerator && onToggleLock ? (
                        <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground hover:text-foreground"
                            onClick={onToggleLock}
                            title={column.isLocked ? t('board.unlockColumn') : t('board.lockColumn')}
                            aria-label={column.isLocked ? t('board.unlockColumn') : t('board.lockColumn')}
                        >
                            {column.isLocked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                        </Button>
                    ) : (
                        column.isLocked && (
                            <span
                                className="flex h-7 w-7 items-center justify-center text-muted-foreground"
                                title={t('board.columnLocked')}
                            >
                                <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                                <span className="sr-only">{t('board.columnLocked')}</span>
                            </span>
                        )
                    )}
                </div>
            </div>

            {/* Column Voting Toolbar */}
            {votingToolbar && (
                <div className="border-b bg-muted/25 px-3 py-2">
                    {votingToolbar}
                </div>
            )}

            {/* Column Content */}
            <div className="board-scroll min-h-0 flex-grow space-y-2.5 overflow-y-auto p-2.5">
                {!column.isLocked && (
                    <div className="mb-2.5">
                        {activeColumnId === column.id ? (
                            <div className="space-y-2">
                                <div className="flex gap-1 items-center">
                                    <Input
                                        autoFocus
                                        value={newCardContent}
                                        onChange={(e) => setNewCardContent(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                                onAddCard(newCardContent, isAnonymousMode, tagValue);
                                                setNewCardContent('');
                                            }
                                            if (e.key === 'Escape') {
                                                onSetActiveColumnId(null);
                                                setNewCardContent('');
                                                setIsAnonymousMode(false);
                                            }
                                        }}
                                        placeholder={t('board.typePlaceholder')}
                                        className="h-9 flex-1"
                                    />
                                    {tagOptions && onTagChange && (
                                        <Select value={tagValue || ''} onValueChange={onTagChange}>
                                            <SelectTrigger className="w-12 h-9 px-1 text-xs justify-center">
                                                {(() => {
                                                    const selected = tagOptions.find(o => o.value === tagValue);
                                                    return selected ? (
                                                        <span className={selected.className}>{selected.letter}</span>
                                                    ) : (
                                                         <span className="text-muted-foreground">{t('board.tag')}</span>
                                                    );
                                                })()}
                                            </SelectTrigger>
                                            <SelectContent>
                                                {tagOptions.map(opt => (
                                                    <SelectItem key={opt.value} value={opt.value} className="text-xs">
                                                        <span className={opt.className}>{opt.letter}</span> {opt.label}
                                                    </SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                    )}
                                </div>
                                <div className="flex space-x-1">
                                    <Button
                                        size="sm"
                                        className="flex-1"
                                        onClick={() => {
                                            onAddCard(newCardContent, isAnonymousMode, tagValue);
                                            setNewCardContent('');
                                        }}
                                    >
                                        {isAnonymousMode ? t('board.addAnonymously') : t('common.add')}
                                    </Button>
                                    <Button size="sm" variant="ghost" onClick={() => {
                                        onSetActiveColumnId(null);
                                        setNewCardContent('');
                                        setIsAnonymousMode(false);
                                    }}>{t('common.cancel')}</Button>
                                </div>
                                {isAnonymousMode && (
                                    <p className="text-[10px] text-muted-foreground">{t('board.anonymousUiOnlyNote')}</p>
                                )}
                            </div>
                        ) : (
                            <div className="flex w-full overflow-hidden rounded-md border border-dashed">
                                <Button
                                    variant="ghost"
                                    className="h-9 flex-1 rounded-none border-r border-dashed px-2 text-sm font-medium text-muted-foreground hover:text-foreground"
                                    onClick={() => {
                                        onSetActiveColumnId(column.id);
                                        setIsAnonymousMode(false);
                                    }}
                                    title={t('board.addCardWithName')}
                                    aria-label={t('board.addCardWithName')}
                                >
                                    <Plus className="h-4 w-4" /> {t('board.addCard')}
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-9 w-12 shrink-0 gap-0.5 rounded-none text-muted-foreground hover:text-foreground"
                                    onClick={() => {
                                        onSetActiveColumnId(column.id);
                                        setIsAnonymousMode(true);
                                    }}
                                    title={t('board.addAnonymousCard')}
                                    aria-label={t('board.addAnonymousCard')}
                                >
                                    <Plus className="h-3 w-3" />
                                    <HatGlasses className="h-4 w-4" />
                                </Button>
                            </div>
                        )}
                    </div>
                )}

                {/* Render Cards */}
                {cards.length === 0 && (cardCount ?? 0) === 0 && activeColumnId !== column.id && (
                    <div className="px-2 py-8 text-center text-xs leading-relaxed text-muted-foreground">
                        {t('board.noCards')}
                    </div>
                )}

                {renderCardList?.()}
            </div>
        </div>
    );
}
