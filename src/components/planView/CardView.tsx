import React, { useState, useEffect, useMemo, useCallback, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import {
    DreamCard,
    FertilizationCard,
    VotingMode,
    VotingPhase,
    UserSettingsEntity
} from '@/lib/persistence-types';
import { UserAvatar } from '@/components/UserAvatar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
    HoverCard,
    HoverCardContent,
    HoverCardTrigger,
} from "@/components/ui/hover-card";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "@/components/ui/popover";
import { HoverOrClickCard } from "@/components/ui/hover-or-click-card";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import {
    HatGlasses,
    Minus,
    Link as LinkIcon,
    Unlink,
    ArrowUpRight,
    Trash2,
    ThumbsUp,
    Plus,
    ChevronDown,
    ChevronRight,
    BarChart3,
    UsersRound,
    Pin,
    PinOff,
    CheckCircle2,
    Circle,
    Layers,
    MessageSquare,
    Send,
    Pencil,
} from 'lucide-react';
import { MJ_SCALE } from './constants';
import { shouldShowGroupHere } from '@/lib/board-groups';
import { isCardHiddenFromViewer } from '@/lib/board-snapshots';
import { isCardAnonymous, isCardOwner } from '@/lib/board-cards';
import { useItemDragAndDrop } from '@/hooks/useItemDragAndDrop';
import { DragHandle } from './DragHandle';
import {
    canMutateComment,
    cleanCommentContent,
    isCommentAnonymous,
    readCommentAnonymousPreference,
    subscribeCommentAnonymousPreference,
    writeCommentAnonymousPreference,
} from '@/lib/card-comments';
import { Switch } from '@/components/ui/switch';
import { UserWithTrigram } from '@/context/UsersContext';

export interface CardViewProps {
    card: DreamCard | FertilizationCard;
    isModerator: boolean;
    currentUserId: string;
    users: UserSettingsEntity[];
    userSettings: { username: string; logo: string };

    hiddenEdition: boolean;
    votingMode: VotingMode;
    votingPhase: VotingPhase;
    maxPoints?: number;
    userPointsUsed?: number;
    mjLabels?: Record<number, string>;

    onUpdateFactTag?: (tag: string) => void;
    factTagOptions?: { value: string; label: string; letter: string; className?: string }[];
    isEditing: boolean;
    onEditStart: () => void;
    onEditEnd: () => void;

    linkingCardId: string | null;
    isLinkedToLinkingCard: boolean;
    isDirectlyLinked: boolean;

    onUpdateContent: (content: string) => void;
    onUpdateAuthor: (authorId: string | null) => void;
    onDelete: () => void;
    onPromote?: () => void;
    onVote: (value: number) => void;
    onToggleLink: () => void;
    onTogglePin?: () => void;
    onOfflineVotesChange?: (cardId: string, newValue: Record<string, number>) => void;
    showOfflineVotesPanel?: boolean;

    /** Card comment handlers. Stored on the card so snapshots/backups include them. */
    onAddComment?: (content: string, anonymous: boolean) => void;
    onUpdateComment?: (commentId: string, content: string) => void;
    onDeleteComment?: (commentId: string) => void;
    boardType?: 'dream' | 'fertilization';

    /** Grouping controls (available to moderators on an unlocked board). */
    isSelected?: boolean;
    selectedCardCount?: number;
    onToggleSelect?: () => void;
    onGroupHere?: () => void;

    onDragStart: (e: React.DragEvent) => void;
    isDraggable: boolean;
    /** Drop handler used to merge cards/groups by dropping onto a card. */
    onDropOnCard?: (e: React.DragEvent) => void;
    /** When true the card is in a locked column and mutations are blocked. */
    isLocked?: boolean;

    tags?: { label: string; color?: string; icon?: React.ReactNode; className?: string }[];
    columnMaxScore?: number;
}

const mjTextClass = (value: number) => ([0, 1, 2, 3].includes(value) ? 'text-black' : 'text-white');
const mjBarTextClass = (value: number) => ([0, 1, 2, 3].includes(value) ? 'text-black/80' : 'text-white/90');

export const CardView: React.FC<CardViewProps> = ({
    card,
    isModerator,
    currentUserId,
    users,
    userSettings,
    hiddenEdition,
    votingMode,
    votingPhase,
    maxPoints,
    userPointsUsed = 0,
    isEditing,
    onEditStart,
    onEditEnd,
    linkingCardId,
    isLinkedToLinkingCard,
    isDirectlyLinked,
    onUpdateContent,
    onUpdateAuthor,
    onDelete,
    onPromote,
    onVote,
    onToggleLink,
    onTogglePin,
    onOfflineVotesChange,
    showOfflineVotesPanel = false,
    onAddComment,
    onUpdateComment,
    onDeleteComment,
    boardType = 'fertilization',
    isSelected = false,
    selectedCardCount = 0,
    onToggleSelect,
    onGroupHere,
    onDragStart,
    isDraggable,
    onDropOnCard,
    isLocked = false,
    tags = [],
    columnMaxScore,
    mjLabels,
    onUpdateFactTag,
    factTagOptions
}) => {
    const { t } = useTranslation();
    // Local state for editing content ensures smooth typing
    const [editContent, setEditContent] = useState(card.content);
    const [offlineVotesOpen, setOfflineVotesOpen] = useState(false);
    const [localOfflineVotes, setLocalOfflineVotes] = useState<Record<string, number>>(card.offlineVotes || {});
    const { armDrag, isDropTarget, dragProps, dropProps } = useItemDragAndDrop({
        enabled: isDraggable,
        onDragStart,
        onDrop: onDropOnCard,
    });
    const [commentsOpen, setCommentsOpen] = useState(false);
    const [newComment, setNewComment] = useState('');
    const subscribeCommentPreference = useCallback(
        (onStoreChange: () => void) =>
            subscribeCommentAnonymousPreference(boardType, onStoreChange),
        [boardType]
    );
    const commentAnonymous = useSyncExternalStore(
        subscribeCommentPreference,
        () => readCommentAnonymousPreference(boardType),
        () => false
    );
    const setCommentAnonymous = (value: boolean) =>
        writeCommentAnonymousPreference(boardType, value);
    const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
    const [editingCommentContent, setEditingCommentContent] = useState('');

    const comments = card.comments ?? [];
    const commentCount = comments.length;

    const submitComment = () => {
        if (isLocked || isHiddenFromUser || !onAddComment) return;
        const cleaned = cleanCommentContent(newComment);
        if (!cleaned) return;
        onAddComment(cleaned, commentAnonymous);
        setNewComment('');
    };

    const commitCommentEdit = () => {
        if (!editingCommentId || !onUpdateComment) {
            setEditingCommentId(null);
            return;
        }
        const cleaned = cleanCommentContent(editingCommentContent);
        if (cleaned) onUpdateComment(editingCommentId, cleaned);
        setEditingCommentId(null);
        setEditingCommentContent('');
    };

    useEffect(() => {
        setEditContent(card.content);
    }, [card.content, isEditing]);

    useEffect(() => {
        setLocalOfflineVotes(card.offlineVotes || {});
    }, [card.offlineVotes]);

    const nextOfflineVoterId = useMemo(() => {
        const existing = Object.keys(card.offlineVotes || {});
        let idx = 1;
        while (existing.includes(`offline_${idx}`)) idx++;
        return `offline_${idx}`;
    }, [card.offlineVotes]);

    const offlineVoterCount = Object.keys(card.offlineVotes || {}).length;

    const isHiddenFromUser = isCardHiddenFromViewer(hiddenEdition, card, currentUserId);
    const isLinkingSource = linkingCardId === card.id;
    const hasLinkedCards = (card.linkedCardIds?.length || 0) > 0;

    // Resolve custom Majority Judgment labels
    const getMJLabel = (value: number) => mjLabels?.[value] ?? MJ_SCALE.find(g => g.value === value)?.label ?? '';
    const getMJGrade = (value: number) => ({ ...MJ_SCALE.find(g => g.value === value)!, label: getMJLabel(value) });

    const handleVote = (delta: number) => {
        if (votingPhase !== 'VOTING') return;
        onVote(delta);
    };

    const getMJMedian = (votes: Record<string, number>) => {
        const values = Object.values(votes).sort((a, b) => a - b);
        if (values.length === 0) return null;
        const midIndex = Math.ceil(values.length / 2) - 1;
        return values[Math.max(0, midIndex)];
    };

    const mergedVotes = useMemo(() => ({ ...card.votes, ...card.offlineVotes }), [card.votes, card.offlineVotes]);

    const renderMJDistribution = (votes: Record<string, number>) => {
        const counts: Record<number, number> = {};
        Object.values(votes).forEach(v => counts[v] = (counts[v] || 0) + 1);
        const total = Object.values(votes).length;
        const medianValue = getMJMedian(votes);

        return (
            <div className="space-y-4 pt-1">
                {/* Legend */}
                <div className="flex flex-wrap gap-x-3 gap-y-1 justify-content-start">
                    {MJ_SCALE.map(grade => (
                        <div key={grade.value} className="flex items-center gap-1.5">
                            <div className={`w-3 h-3 rounded ${grade.color} ${grade.value === medianValue ? 'ring-4 ring-gray-900 ring-offset-1 ring-offset-transparent' : ''}`}></div>
                            <span className={`text-[10px] whitespace-nowrap ${grade.value === medianValue ? 'font-bold text-foreground' : 'text-muted-foreground'}`}>{getMJLabel(grade.value)}</span>
                        </div>
                    ))}
                </div>

                {/* Stacked Bar */}
                {total > 0 ? (
                    <div className="h-9 w-full flex rounded-md overflow-hidden ring-1 ring-border/50 shadow-sm relative bg-secondary/20">
                        {MJ_SCALE.map(grade => {
                            const count = counts[grade.value] || 0;
                            if (count === 0) return null;
                            const percent = (count / total) * 100;
                            const isMedian = grade.value === medianValue;
                            const g = getMJGrade(grade.value);
                            return (
                                <div
                                    key={grade.value}
                                    className={`h-full flex items-center justify-center ${grade.color} transition-all hover:brightness-110 relative ${isMedian ? 'ring-inset ring-4 ring-gray-900 z-10' : ''}`}
                                    style={{ width: `${percent}%` }}
                                    title={`${g.label}: ${count} votes (${percent.toFixed(1)}%) ${isMedian ? '(Median)' : ''}`}
                                >
                                    {percent > 8 && (
                                        <span className={`text-[10px] font-bold px-1 truncate ${mjBarTextClass(grade.value)}`}>
                                            {percent.toFixed(1)}%
                                        </span>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                ) : (
                    <div className="text-center text-xs text-muted-foreground py-2 italic">{t('board.noVotesCastYet')}</div>
                )}
            </div>
        );
    };

    const renderUDNeutralDistribution = (votes: Record<string, number>) => {
        const counts: Record<number, number> = {};
        Object.values(votes).forEach(v => counts[v] = (counts[v] || 0) + 1);
        const total = Object.values(votes).length;
        const medianValue = getMJMedian(votes);

        const scale = [
            { value: -1, label: '-1', color: 'bg-red-700' },
            { value: 0, label: '0', color: 'bg-gray-600' },
            { value: 1, label: '+1', color: 'bg-emerald-700' }
        ];

        return (
            <div className="space-y-4 pt-1">
                {/* Legend */}
                <div className="flex flex-wrap gap-x-3 gap-y-1 justify-content-start">
                    {scale.map(grade => (
                        <div key={grade.value} className="flex items-center gap-1.5">
                            <div className={`w-3 h-3 rounded ${grade.color} ${grade.value === medianValue ? 'ring-4 ring-gray-900 ring-offset-1 ring-offset-transparent' : ''}`}></div>
                            <span className={`text-[10px] whitespace-nowrap ${grade.value === medianValue ? 'font-bold text-foreground' : 'text-muted-foreground'}`}>{grade.label}</span>
                        </div>
                    ))}
                </div>

                {/* Stacked Bar */}
                {total > 0 ? (
                    <div className="h-9 w-full flex rounded-md overflow-hidden ring-1 ring-border/50 shadow-sm relative bg-secondary/20">
                        {scale.map(grade => {
                            const count = counts[grade.value] || 0;
                            if (count === 0) return null;
                            const percent = (count / total) * 100;
                            const isMedian = grade.value === medianValue;
                            return (
                                <div
                                    key={grade.value}
                                    className={`h-full flex items-center justify-center ${grade.color} transition-all hover:brightness-110 relative ${isMedian ? 'ring-inset ring-4 ring-gray-900 z-10' : ''}`}
                                    style={{ width: `${percent}%` }}
                                    title={`${grade.label}: ${count} votes (${percent.toFixed(1)}%) ${isMedian ? '(Median)' : ''}`}
                                >
                                    {percent > 8 && (
                                        <span className="text-[10px] font-bold px-1 truncate text-white/90">
                                            {percent.toFixed(1)}%
                                        </span>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                ) : (
                    <div className="text-center text-xs text-muted-foreground py-2 italic">{t('board.noVotesCastYet')}</div>
                )}
            </div>
        );
    };

    const renderPointsDistribution = (votes: Record<string, number>) => {
        const entries = Object.entries(votes).sort((a, b) => b[1] - a[1]);
        const total = entries.reduce((sum, [, v]) => sum + v, 0);
        const maxVal = Math.max(1, ...entries.map(([, v]) => v));
        const totalVoters = entries.length;

        return (
            <div className="space-y-3 pt-1">
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <BarChart3 className="h-4 w-4 text-muted-foreground" />
                        <span className="text-sm font-bold">{total} pts</span>
                        <span className="text-xs text-muted-foreground">({totalVoters} {t('board.voters')})</span>
                    </div>
                </div>
                {entries.length > 0 ? (
                    <div className="flex flex-col gap-1.5">
                        {entries.map(([userId, value]) => {
                            const user = users.find(u => u.userId === userId);
                            const percent = (value / maxVal) * 100;
                            return (
                                <div key={userId} className="flex items-center gap-2">
                                    {user ? (
                                        <UserAvatar
                                            username={user.username}
                                            logo={user.logo}
                                            size="sm"
                                            className="h-5 w-5"
                                            trigram={user.trigram}
                                        />
                                    ) : (
                                        <div className="h-5 w-5 rounded-full bg-muted flex items-center justify-center text-[8px] text-muted-foreground">
                                            ?
                                        </div>
                                    )}
                                    <div className="flex-1 h-4 bg-secondary/30 rounded-full overflow-hidden">
                                        <div
                                            className="h-full bg-primary rounded-full transition-all"
                                            style={{ width: `${percent}%` }}
                                            title={`${user?.username || t('board.unknown')}: ${value} ${t('board.pts')}`}
                                        />
                                    </div>
                                    <span className="text-[10px] font-bold w-5 text-right">{value}</span>
                                </div>
                            );
                        })}
                    </div>
                ) : (
                    <div className="text-center text-xs text-muted-foreground py-2 italic">{t('board.noVotesCastYet')}</div>
                )}
            </div>
        );
    };

    const handleCommitEdit = () => {
        if (editContent.trim() !== card.content) {
            onUpdateContent(editContent.trim());
        }
        onEditEnd();
    };

    // Vote-intensity background for budget / thumbs-up
    const voteIntensity = useMemo(() => {
        if (votingPhase === 'IDLE') return 0;
        if (votingMode !== 'POINTS' && votingMode !== 'THUMBS_UP') return 0;
        const offlineScore = votingMode === 'THUMBS_UP'
            ? Object.values(card.offlineVotes || {}).filter(v => v === 1).length
            : Object.values(card.offlineVotes || {}).reduce((a, b) => a + b, 0);
        const score = Object.values(card.votes || {}).reduce((a, b) => a + b, 0) + offlineScore;
        if (score <= 0) return 0;
        const max = Math.max(1, columnMaxScore ?? 1);
        return Math.min(score / max, 1);
    }, [card.votes, card.offlineVotes, votingPhase, votingMode, columnMaxScore]);

    const voteBadgeFill = voteIntensity > 0 ? (
        <div
            className="absolute inset-y-0 left-0 rounded-md bg-emerald-500/20 transition-all dark:bg-emerald-400/20"
            style={{ width: `${Math.round(voteIntensity * 100)}%` }}
        />
    ) : null;

    const showSelectControls = !!onToggleSelect && isModerator && isDraggable && !isHiddenFromUser;
    const showGroupHere = !!onGroupHere && showSelectControls && shouldShowGroupHere(isSelected, selectedCardCount);
    const isAnonymousCard = isCardAnonymous(card);
    const canEditAuthor = !isHiddenFromUser && (isModerator || isCardOwner(card, currentUserId));
    const authorUser = card.authorId ? users.find(u => u.userId === card.authorId) : undefined;
    const authorAvatar = isAnonymousCard ? (
        <div className="flex h-5 w-5 items-center justify-center rounded-full bg-muted text-muted-foreground" title={t('board.anonymous')}>
            <HatGlasses className="h-3 w-3" />
        </div>
    ) : (
        <UserAvatar
            username={authorUser?.username || t('board.unknown')}
            logo={authorUser?.logo}
            size="sm"
            className="h-5 w-5 transition-all"
            trigram={authorUser?.trigram}
        />
    );

    return (
        <div
            data-card-id={card.id}
            {...dragProps}
            {...dropProps}
            onClick={(e) => {
                if (linkingCardId && card.id !== linkingCardId && !isHiddenFromUser) {
                    onToggleLink();
                }
            }}
            className={`relative min-w-0 rounded-md border bg-card p-3 shadow-sm transition-[box-shadow,border-color] duration-200 hover:border-border/80 hover:shadow-md 
                ${isHiddenFromUser ? 'blur-sm select-none pointer-events-none' : ''} 
                ${isLinkingSource ? 'ring-2 ring-blue-500 bg-blue-50 dark:bg-blue-900/20' : ''} 
                ${isLinkedToLinkingCard ? 'ring-2 ring-yellow-400 bg-yellow-50 dark:bg-yellow-900/20' : ''} 
                ${linkingCardId && !isLinkingSource && !isHiddenFromUser ? 'cursor-pointer hover:ring-2 hover:ring-blue-300' : ''}
                ${isSelected ? 'ring-2 ring-emerald-400 border-emerald-300' : ''}
                ${isDropTarget ? 'ring-2 ring-sky-400 border-sky-300 bg-sky-50/60 dark:bg-sky-900/20' : ''}
            `}
        >
            {isDraggable && (
                <DragHandle title={t('board.dragCard')} onArm={armDrag} />
            )}
            {showSelectControls && (
                <div
                    className="absolute -top-2 -left-2 z-10 flex items-center gap-0.5 rounded-full border bg-background px-0.5 py-0.5 shadow-sm"
                    onClick={(e) => e.stopPropagation()}
                >
                    <button
                        type="button"
                        className={`flex h-5 w-5 items-center justify-center rounded-full transition-colors ${isSelected ? 'text-emerald-500' : 'text-muted-foreground hover:text-foreground'}`}
                        aria-label={isSelected ? t('board.group.deselect') : t('board.group.select')}
                        title={isSelected ? t('board.group.deselect') : t('board.group.select')}
                        onClick={(e) => {
                            e.stopPropagation();
                            onToggleSelect?.();
                        }}
                    >
                        {isSelected ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Circle className="h-3.5 w-3.5" />}
                    </button>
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
                </div>
            )}
            {isEditing ? (
                <Input
                    autoFocus
                    value={editContent}
                    onChange={(e) => setEditContent(e.target.value)}
                    onBlur={handleCommitEdit}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') handleCommitEdit();
                        else if (e.key === 'Escape') onEditEnd();
                    }}
                    className="h-8 w-full text-sm"
                    onClick={(e) => e.stopPropagation()}
                />
            ) : (
                <div
                    className={`min-w-0 flex-1 whitespace-pre-wrap break-words text-sm leading-snug ${!isLocked && !isHiddenFromUser && (isCardOwner(card, currentUserId) || (isModerator && !isHiddenFromUser)) ? 'cursor-pointer' : ''}`}
                    onDoubleClick={(e) => {
                        e.stopPropagation();
                        if (!isLocked && !isHiddenFromUser && (isCardOwner(card, currentUserId) || isModerator)) {
                            onEditStart();
                        }
                    }}
                >
                    {isHiddenFromUser ? t('board.hiddenContent') : card.content}
                </div>
            )}

            {/* Footer: author, tags, and card actions */}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1.5">
                {!isHiddenFromUser && (
                    <div className="flex min-w-0 flex-wrap items-center gap-1">
                {tags && tags.length > 0 && !factTagOptions && tags.map((tag, i) => (
                    <span key={i} className={`flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium ${tag.className || 'bg-secondary text-secondary-foreground'}`}>
                        {tag.icon}
                        {tag.label}
                    </span>
                ))}
                {factTagOptions && onUpdateFactTag && (
                    <Select
                        value={(card as FertilizationCard).factTag || ''}
                        onValueChange={(val) => { if (!isLocked) onUpdateFactTag(val); }}
                        disabled={isLocked}
                    >
                        <SelectTrigger className="h-6 w-auto gap-1 rounded-md border-0 bg-transparent px-1.5 text-[11px] hover:bg-muted focus-visible:ring-2"
                        >
                            {(() => {
                                const opt = factTagOptions.find(o => o.value === (card as FertilizationCard).factTag);
                                return opt ? (
                                    <>
                                        <span className={opt.className}>{opt.letter}</span>
                                        <span className="text-[11px] font-medium">{opt.label}</span>
                                    </>
                                ) : (
                                     <span className="text-muted-foreground">{t('board.tag')}</span>
                                );
                            })()}
                        </SelectTrigger>
                        <SelectContent>
                            {factTagOptions.map(opt => (
                                <SelectItem key={opt.value} value={opt.value} className="text-xs">
                                    <span className={opt.className}>{opt.letter}</span> {opt.label}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                )}
                    </div>
                )}
                <div className="flex-1" aria-hidden="true" />
                <div className="flex shrink-0 items-center gap-1.5">
                {!isHiddenFromUser && (
                    <div className="flex items-center gap-0.5">
                        {onAddComment && (
                            <Button
                                variant="ghost"
                                size="icon"
                                className={`h-6 min-w-6 w-auto gap-0.5 px-1 ${commentsOpen || commentCount > 0 ? 'text-sky-600 dark:text-sky-400' : 'text-muted-foreground'} hover:text-sky-700 dark:hover:text-sky-300`}
                                onClick={(e) => { e.stopPropagation(); setCommentsOpen(prev => !prev); }}
                                title={t('board.comments.toggle')}
                                aria-label={t('board.comments.toggle')}
                                aria-expanded={commentsOpen}
                            >
                                <MessageSquare className="h-3.5 w-3.5" />
                                {commentCount > 0 && (
                                    <span className="text-[10px] font-semibold leading-none tabular-nums">{commentCount}</span>
                                )}
                            </Button>
                        )}
                        <Button
                            variant="ghost"
                            size="icon"
                            disabled={isLocked}
                            className={`h-6 w-6 ${hasLinkedCards || isLinkingSource || isLinkedToLinkingCard ? 'text-blue-600 dark:text-blue-400' : 'text-muted-foreground'} hover:text-blue-700 dark:hover:text-blue-300 disabled:opacity-40`}
                            onClick={(e) => { e.stopPropagation(); if (!isLocked) onToggleLink(); }}
                            title={isLocked ? t('board.columnLocked') : (isLinkingSource ? t('board.cancelLinking') : t('board.linkCards'))}
                            aria-label={isLocked ? t('board.columnLocked') : (isLinkingSource ? t('board.cancelLinking') : t('board.linkCards'))}
                        >
                            {isLinkingSource ? <Unlink className="h-3.5 w-3.5" /> : <LinkIcon className="h-3.5 w-3.5" />}
                        </Button>
                        {onPromote && !card.promotedTaskId && (
                             <Button
                                variant="ghost"
                                size="icon"
                                disabled={isLocked}
                                className="h-6 w-6 text-muted-foreground hover:text-emerald-700 disabled:opacity-40 dark:hover:text-emerald-400"
                                onClick={(e) => { e.stopPropagation(); if (!isLocked) onPromote(); }}
                                title={isLocked ? t('board.columnLocked') : t('board.promoteToBacklog')}
                                aria-label={isLocked ? t('board.columnLocked') : t('board.promoteToBacklog')}
                             >
                                <ArrowUpRight className="h-3.5 w-3.5" />
                            </Button>
                        )}
                        {onTogglePin && isModerator && (
                            <Button
                                variant="ghost"
                                size="icon"
                                disabled={isLocked}
                                className={`h-6 w-6 disabled:opacity-40 ${card.pinnedAt != null ? 'text-amber-600 hover:text-amber-700 dark:text-amber-400' : 'text-muted-foreground hover:text-amber-700 dark:hover:text-amber-400'}`}
                                onClick={(e) => { e.stopPropagation(); if (!isLocked) onTogglePin(); }}
                                title={isLocked ? t('board.columnLocked') : (card.pinnedAt != null ? t('board.unpinCard') : t('board.pinCard'))}
                                aria-label={isLocked ? t('board.columnLocked') : (card.pinnedAt != null ? t('board.unpinCard') : t('board.pinCard'))}
                            >
                                {card.pinnedAt != null ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                            </Button>
                        )}
                        {(isCardOwner(card, currentUserId) || isModerator) && (
                            <Button
                                variant="ghost"
                                size="icon"
                                disabled={isLocked}
                                className="h-6 w-6 text-muted-foreground hover:text-red-700 disabled:opacity-40 dark:hover:text-red-400"
                                onClick={(e) => { e.stopPropagation(); if (!isLocked) onDelete(); }}
                                title={isLocked ? t('board.columnLocked') : t('common.delete')}
                                aria-label={isLocked ? t('board.columnLocked') : t('common.delete')}
                            >
                                <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                        )}
                    </div>
                )}
                <div className="flex shrink-0 items-center">
                {/* Author Avatar */}
                {canEditAuthor && !isLocked ? (
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                            title={isAnonymousCard ? t('board.anonymous') : undefined}
                            aria-label={t('board.changeAuthor')}
                        >
                            {authorAvatar}
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start">
                            <DropdownMenuLabel>{t('board.msgAuthor')}</DropdownMenuLabel>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onClick={(e) => { e.stopPropagation(); onUpdateAuthor(null); }}>
                                <div className="h-4 w-4 rounded-full bg-muted flex items-center justify-center mr-2">
                                    <Minus className="h-3 w-3" />
                                </div>
                                {t('common.unassigned')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={(e) => { e.stopPropagation(); onUpdateAuthor(currentUserId); }}>
                                <UserAvatar
                                    username={userSettings.username}
                                    logo={userSettings.logo}
                                    size="sm"
                                    className="h-4 w-4 mr-2"
                                    trigram={users.find(u => u.userId === currentUserId)?.trigram}
                                />
                                {t('board.myself', { name: userSettings.username })}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            {users.filter(u => u.userId !== currentUserId && (!u.archived || u.userId === card.authorId || u.userId === card.ownerId)).map(user => (
                                <DropdownMenuItem key={user.userId} onClick={(e) => { e.stopPropagation(); onUpdateAuthor(user.userId); }}>
                                    <UserAvatar
                                        username={user.username}
                                        logo={user.logo}
                                        size="sm"
                                        className="h-4 w-4 mr-2"
                                        trigram={(user as UserWithTrigram).trigram}
                                    />
                                    {user.username}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                ) : (
                    authorAvatar
                )}
                </div>
                </div>
            </div>

            {/* Card comments */}
            {commentsOpen && onAddComment && !isHiddenFromUser && (
                <div
                    className="mt-2 border-t pt-2 space-y-2"
                    onClick={(e) => e.stopPropagation()}
                >
                    <div className="flex items-center justify-between">
                        <span className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                            <MessageSquare className="h-3 w-3" />
                            {t('board.comments.title')} ({commentCount})
                        </span>
                        <button
                            type="button"
                            className="rounded px-1 text-[11px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={() => setCommentsOpen(false)}
                        >
                            {t('common.close')}
                        </button>
                    </div>
                    {comments.length === 0 && (
                        <p className="text-[11px] italic text-muted-foreground">
                            {t('board.comments.empty')}
                        </p>
                    )}
                    <div className="space-y-1.5">
                        {comments.map(comment => {
                            const anonymous = isCommentAnonymous(comment);
                            const author = comment.authorId ? users.find(u => u.userId === comment.authorId) : undefined;
                            const canMutate = !isLocked && canMutateComment(comment, currentUserId, isModerator);
                            const isEditingComment = editingCommentId === comment.id;
                            return (
                                <div key={comment.id} className="rounded-md bg-muted/40 px-2 py-1.5 text-xs">
                                    <div className="flex items-center gap-1.5 mb-1">
                                        {anonymous ? (
                                            <div className="h-4 w-4 rounded-full bg-muted flex items-center justify-center" title={t('board.anonymous')}>
                                                <HatGlasses className="h-2.5 w-2.5 text-muted-foreground" />
                                            </div>
                                        ) : (
                                            <UserAvatar
                                                username={author?.username || t('board.unknown')}
                                                logo={author?.logo}
                                                size="sm"
                                                className="h-4 w-4"
                                                trigram={(author as UserWithTrigram | undefined)?.trigram}
                                            />
                                        )}
                                        <span className="text-[11px] font-medium">
                                            {anonymous ? t('board.anonymous') : (author?.username || t('board.unknown'))}
                                        </span>
                                        {canMutate && !isEditingComment && (
                                            <div className="ml-auto flex items-center gap-0.5">
                                                <button
                                                    type="button"
                                                    className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                                    title={t('board.comments.edit')}
                                                    aria-label={t('board.comments.edit')}
                                                    onClick={() => {
                                                        setEditingCommentId(comment.id);
                                                        setEditingCommentContent(comment.content);
                                                    }}
                                                >
                                                    <Pencil className="h-3 w-3" />
                                                </button>
                                                <button
                                                    type="button"
                                                    className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-background hover:text-red-700 dark:hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                                    title={t('board.comments.delete')}
                                                    aria-label={t('board.comments.delete')}
                                                    onClick={() => onDeleteComment?.(comment.id)}
                                                >
                                                    <Trash2 className="h-3 w-3" />
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                    {isEditingComment ? (
                                        <Input
                                            autoFocus
                                            value={editingCommentContent}
                                            onChange={(e) => setEditingCommentContent(e.target.value)}
                                            onBlur={commitCommentEdit}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') commitCommentEdit();
                                                else if (e.key === 'Escape') {
                                                    setEditingCommentId(null);
                                                    setEditingCommentContent('');
                                                }
                                            }}
                                            className="h-7 text-xs"
                                        />
                                    ) : (
                                        <p className="whitespace-pre-wrap break-words">{comment.content}</p>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                    {!isLocked && onAddComment && (
                        <div className="space-y-1">
                            <div className="flex items-center gap-1">
                                <Input
                                    value={newComment}
                                    onChange={(e) => setNewComment(e.target.value)}
                                    placeholder={t('board.comments.placeholder')}
                                    className="h-8 flex-1 text-xs"
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                            e.preventDefault();
                                            submitComment();
                                        }
                                    }}
                                />
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-8 w-8"
                                    disabled={!cleanCommentContent(newComment)}
                                    onClick={submitComment}
                                    title={t('board.comments.add')}
                                    aria-label={t('board.comments.add')}
                                >
                                    <Send className="h-3.5 w-3.5" />
                                </Button>
                            </div>
                            <label className="flex items-center gap-2 text-[10px] text-muted-foreground cursor-pointer select-none">
                                <Switch
                                    checked={commentAnonymous}
                                    onCheckedChange={setCommentAnonymous}
                                    className="scale-50 origin-left -mr-2"
                                />
                                {t('board.comments.anonymous')}
                            </label>
                            {commentAnonymous && (
                                <p className="text-[10px] text-muted-foreground">{t('board.anonymousUiOnlyNote')}</p>
                            )}
                        </div>
                    )}
                    {isLocked && (
                        <p className="text-[10px] text-muted-foreground italic">{t('board.columnLocked')}</p>
                    )}
                </div>
            )}

            {/* Offline Votes */}
            {showOfflineVotesPanel && isModerator && !isHiddenFromUser && (
                <div className="mt-1 flex items-center gap-1">
                    <Popover open={offlineVotesOpen} onOpenChange={setOfflineVotesOpen}>
                        <PopoverTrigger asChild>
                            <Button variant="outline" size="sm" className="h-6 px-2 text-xs gap-1">
                                <UsersRound className="h-3 w-3" />
                                <span className="font-bold tabular-nums text-amber-700 dark:text-amber-300">{offlineVoterCount}</span>
                                {t('board.offline')}
                            </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-80 p-3" align="start">
                            <fieldset disabled={isLocked} className="space-y-2 min-w-0">
                                <div className="flex items-center justify-between">
                                    <h5 className="text-sm font-medium">{t('board.offlineVoters')}</h5>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        className="h-6 px-2 text-xs gap-1"
                                        onClick={() => {
                                            const newId = nextOfflineVoterId;
                                            const defaultValue = votingMode === 'THUMBS_UP' ? 1
                                                : votingMode === 'THUMBS_UD_NEUTRAL' ? 1
                                                : votingMode === 'POINTS' ? 1
                                                : 4;
                                            const updated = { ...localOfflineVotes, [newId]: defaultValue };
                                            setLocalOfflineVotes(updated);
                                            onOfflineVotesChange?.(card.id, updated);
                                        }}
                                    >
                                        <Plus className="h-3 w-3" />
                                        {t('board.addVoter')}
                                    </Button>
                                </div>
                                {Object.keys(localOfflineVotes).length === 0 && (
                                    <p className="text-xs text-muted-foreground italic">{t('board.noOfflineVoters')}</p>
                                )}
                                {Object.entries(localOfflineVotes).map(([voterId, value]) => (
                                    <div key={voterId} className="flex items-center gap-2">
                                         <span className="text-xs text-muted-foreground w-20 truncate">{voterId.replace('offline_', t('board.voter') + ' ')}</span>
                                        {votingMode === 'THUMBS_UP' && (
                                            <Button
                                                variant={value === 1 ? 'default' : 'outline'}
                                                size="sm"
                                                className="h-6 px-2 text-xs"
                                                onClick={() => {
                                                    const updated = { ...localOfflineVotes };
                                                    if (value === 1) delete updated[voterId];
                                                    else updated[voterId] = 1;
                                                    setLocalOfflineVotes(updated);
                                                    onOfflineVotesChange?.(card.id, updated);
                                                }}
                                            >
                                                <ThumbsUp className="h-3 w-3" />
                                            </Button>
                                        )}
                                        {votingMode === 'THUMBS_UD_NEUTRAL' && (
                                            <div className="flex gap-1">
                                                <Button
                                                    variant={value === -1 ? 'default' : 'outline'}
                                                    size="sm"
                                                    className={`h-6 px-2 text-xs ${value === -1 ? 'border-red-700 bg-red-700 text-white hover:bg-red-800' : 'border-red-200 text-red-700 dark:border-red-900/60 dark:text-red-400'}`}
                                                    onClick={() => {
                                                        const updated = { ...localOfflineVotes, [voterId]: -1 };
                                                        setLocalOfflineVotes(updated);
                                                        onOfflineVotesChange?.(card.id, updated);
                                                    }}
                                                >
                                                    -1
                                                </Button>
                                                <Button
                                                    variant={value === 0 ? 'default' : 'outline'}
                                                    size="sm"
                                                    className={`h-6 px-2 text-xs ${value === 0 ? 'border-gray-600 bg-gray-600 text-white hover:bg-gray-700' : 'border-border'}`}
                                                    onClick={() => {
                                                        const updated = { ...localOfflineVotes, [voterId]: 0 };
                                                        setLocalOfflineVotes(updated);
                                                        onOfflineVotesChange?.(card.id, updated);
                                                    }}
                                                >
                                                    0
                                                </Button>
                                                <Button
                                                    variant={value === 1 ? 'default' : 'outline'}
                                                    size="sm"
                                                    className={`h-6 px-2 text-xs ${value === 1 ? 'border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-800' : 'border-emerald-200 text-emerald-700 dark:border-emerald-900/60 dark:text-emerald-400'}`}
                                                    onClick={() => {
                                                        const updated = { ...localOfflineVotes, [voterId]: 1 };
                                                        setLocalOfflineVotes(updated);
                                                        onOfflineVotesChange?.(card.id, updated);
                                                    }}
                                                >
                                                    +1
                                                </Button>
                                            </div>
                                        )}
                                        {votingMode === 'POINTS' && (
                                            <div className="flex items-center gap-1">
                                                <Button
                                                    variant="outline"
                                                    size="icon"
                                                    className="h-6 w-6"
                                                    onClick={() => {
                                                        const newVal = Math.max(0, value - 1);
                                                        const updated = { ...localOfflineVotes, [voterId]: newVal };
                                                        setLocalOfflineVotes(updated);
                                                        onOfflineVotesChange?.(card.id, updated);
                                                    }}
                                                    disabled={value <= 0}
                                                    aria-label={t('board.decreasePoints')}
                                                >
                                                    <Minus className="h-3 w-3" />
                                                </Button>
                                                <span className="text-sm font-bold w-6 text-center">{value}</span>
                                                <Button
                                                    variant="outline"
                                                    size="icon"
                                                    className="h-6 w-6"
                                                    onClick={() => {
                                                        const newVal = value + 1;
                                                        const updated = { ...localOfflineVotes, [voterId]: newVal };
                                                        setLocalOfflineVotes(updated);
                                                        onOfflineVotesChange?.(card.id, updated);
                                                    }}
                                                    aria-label={t('board.increasePoints')}
                                                >
                                                    <Plus className="h-3 w-3" />
                                                </Button>
                                            </div>
                                        )}
                                        {votingMode === 'MAJORITY_JUDGMENT' && (
                                            <div className="flex flex-wrap gap-1">
                                                {MJ_SCALE.map(grade => (
                                                    <Button
                                                        key={grade.value}
                                                        variant={value === grade.value ? 'default' : 'outline'}
                                                        size="sm"
                                                        className={`h-6 px-1.5 text-[10px] ${value === grade.value ? `${grade.color} ${mjTextClass(grade.value)}` : ''}`}
                                                        onClick={() => {
                                                            const updated = { ...localOfflineVotes, [voterId]: grade.value };
                                                            setLocalOfflineVotes(updated);
                                                            onOfflineVotesChange?.(card.id, updated);
                                                        }}
                                                        title={getMJLabel(grade.value)}
                                                    >
                                                        {grade.value}
                                                    </Button>
                                                ))}
                                            </div>
                                        )}
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            className="ml-auto h-6 w-6 text-muted-foreground hover:text-red-700 dark:hover:text-red-400"
                                            onClick={() => {
                                                const updated = { ...localOfflineVotes };
                                                delete updated[voterId];
                                                setLocalOfflineVotes(updated);
                                                onOfflineVotesChange?.(card.id, updated);
                                            }}
                                            aria-label={t('common.delete')}
                                        >
                                            <Trash2 className="h-3 w-3" />
                                        </Button>
                                    </div>
                                ))}
                                {Object.keys(localOfflineVotes).length > 0 && (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        className="w-full text-xs text-red-700 hover:bg-red-50 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-950/40"
                                        onClick={() => {
                                            setLocalOfflineVotes({});
                                            onOfflineVotesChange?.(card.id, {});
                                        }}
                                    >
                                        <Trash2 className="h-3 w-3 mr-1" />
                                        {t('board.clearAllOfflineVoters')}
                                    </Button>
                                )}
                            </fieldset>
                        </PopoverContent>
                    </Popover>
                    {onAddComment && (
                        <Button
                            variant="ghost"
                            size="icon"
                            className={`h-6 w-6 ${commentsOpen || commentCount > 0 ? 'text-sky-600 hover:text-sky-700 dark:text-sky-400' : 'text-muted-foreground hover:text-foreground'}`}
                            onClick={(e) => { e.stopPropagation(); setCommentsOpen(prev => !prev); }}
                            title={t('board.comments.toggle')}
                            aria-label={t('board.comments.toggle')}
                            aria-expanded={commentsOpen}
                        >
                            <ChevronRight className={`h-3 w-3 transition-transform ${commentsOpen ? 'rotate-90' : ''}`} />
                        </Button>
                    )}
                </div>
            )}
            {showOfflineVotesPanel && !isModerator && !isHiddenFromUser && offlineVoterCount > 0 && (
                <div className="mt-1 flex items-center gap-1">
                    <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-900/30 dark:text-amber-200">
                        <UsersRound className="h-3 w-3" />
                        {t('board.offlineCount', { count: offlineVoterCount })}
                    </span>
                </div>
            )}

            {/* Voting UI */}
            {!isHiddenFromUser && votingPhase !== 'IDLE' && (
                <div className="mt-2 flex flex-col gap-2 border-t pt-2">
                    {votingMode === 'THUMBS_UP' && (
                        <>
                            {votingPhase === 'REVEALED' ? (
                                <HoverOrClickCard
                                    align="start"
                                    contentClassName="w-auto p-2"
                                    content={
                                        <div className="flex flex-wrap gap-1">
                                            {Object.entries(card.votes)
                                                .filter(([, v]) => v === 1)
                                                .map(([userId]) => {
                                                    const user = users.find(u => u.userId === userId);
                                                    return user ? (
                                                        <UserAvatar
                                                            key={userId}
                                                            username={user.username}
                                                            logo={user.logo}
                                                            size="sm"
                                                            className="h-6 w-6"
                                                            trigram={user.trigram}
                                                        />
                                                    ) : null;
                                                })}
                                            {Object.entries(card.offlineVotes || {})
                                                .filter(([, v]) => v === 1)
                                                .map(([voterId]) => (
                                                    <div key={voterId} className="h-6 w-6 rounded-full bg-yellow-400 flex items-center justify-center text-[8px] font-bold text-yellow-900" title={`${voterId.replace('offline_', 'Voter ')} (offline)`}>
                                                        {voterId.replace('offline_', '')}
                                                    </div>
                                                ))}
                                        </div>
                                    }
                                >
                                    {(() => {
                                        const onlineVotes = Object.values(card.votes).filter(v => v === 1).length;
                                        const offlineThumbsUp = Object.values(card.offlineVotes || {}).filter(v => v === 1).length;
                                        const totalVotes = onlineVotes + offlineThumbsUp;
                                        const hasVotes = totalVotes > 0;
                                        return (
                                            <div className={`w-full relative flex items-center justify-start gap-2 p-1.5 rounded-md border text-sm font-medium cursor-help overflow-hidden ${hasVotes ? 'border-emerald-600/25 bg-emerald-50/60 dark:border-emerald-400/25 dark:bg-emerald-950/30' : 'border-border bg-muted/40'}`}>
                                                {voteBadgeFill}
                                                <ThumbsUp className={`h-4 w-4 relative z-10 ${hasVotes ? 'text-emerald-700 dark:text-emerald-300' : 'text-muted-foreground'}`} />
                                                <span className="relative z-10 tabular-nums">
                                                    {totalVotes}
                                                </span>
                                                <span className="text-xs relative z-10 text-muted-foreground">{t('board.votes')}</span>
                                                {offlineThumbsUp > 0 && (
                                                    <span className="text-xs relative z-10 ml-auto text-amber-700 dark:text-amber-300">
                                                        {t('board.offlineThumbsUp', { count: offlineThumbsUp })}
                                                    </span>
                                                )}
                                            </div>
                                        );
                                    })()}
                                </HoverOrClickCard>
                            ) : (
                                <Button
                                    variant={card.votes[currentUserId] === 1 ? 'default' : 'outline'}
                                    size="sm"
                                    className="h-8 w-full"
                                    onClick={(e) => { e.stopPropagation(); handleVote(1); }}
                                    disabled={votingPhase !== 'VOTING'}
                                    title={t('board.vote')}
                                    aria-label={t('board.vote')}
                                    aria-pressed={card.votes[currentUserId] === 1}
                                >
                                    <ThumbsUp className="mr-2 h-3.5 w-3.5" />
                                    {card.votes[currentUserId] === 1 ? 1 : ""}
                                </Button>
                            )}
                        </>
                    )}
                    {votingMode === 'THUMBS_UD_NEUTRAL' && (
                        <>
                            {votingPhase === 'REVEALED' ? (
                                <HoverOrClickCard
                                    align="start"
                                    contentClassName="w-80"
                                    content={renderUDNeutralDistribution(mergedVotes)}
                                >
                                    {(() => {
                                        const netScore = Object.values(mergedVotes).reduce((a, b) => a + b, 0);
                                        const voteCount = Object.keys(mergedVotes).length;
                                        const hasVotes = voteCount > 0;
                                        const max = Math.max(1, columnMaxScore ?? 1);
                                        const intensity = Math.min(Math.abs(netScore) / max, 1);
                                        const isPositive = netScore >= 0;
                                        const widthPct = Math.round(intensity * 100) / 2;
                                        return (
                                            <div className="relative flex w-full items-center justify-start gap-2 overflow-hidden rounded-md border border-border bg-muted/40 p-1.5 text-sm font-medium cursor-help">
                                                {intensity > 0 && (
                                                    <div
                                                        className={`absolute inset-y-0 transition-all ${isPositive ? 'left-1/2 rounded-r-md bg-emerald-500/20 dark:bg-emerald-400/20' : 'right-1/2 rounded-l-md bg-red-500/20 dark:bg-red-400/20'}`}
                                                        style={{ width: `${widthPct}%` }}
                                                    />
                                                )}
                                                <span className="relative z-10 inline-flex h-4 min-w-[1.25rem] items-center justify-center border-b-2 border-l-2 border-current px-0.5 text-[10px] font-bold">+/-</span>
                                                <span className="relative z-10 tabular-nums">
                                                 {hasVotes ? `${netScore > 0 ? '+' : ''}${netScore}` : `${voteCount} ${t('board.votes')}`}
                                                </span>
                                                {hasVotes && (
                                                    <span className="relative z-10 text-xs text-muted-foreground">{t('board.pts')}</span>
                                                )}
                                            </div>
                                        );
                                    })()}
                                </HoverOrClickCard>
                            ) : (
                                <>
                                    <div className="flex justify-between gap-1">
                                        <Button
                                            variant={card.votes[currentUserId] === -1 ? 'default' : 'outline'}
                                            size="sm"
                                            className={`h-8 flex-1 ${card.votes[currentUserId] === -1
                                                ? 'border-red-700 bg-red-700 text-white hover:bg-red-800'
                                                : 'border-red-200 text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/30'
                                                }`}
                                            onClick={(e) => { e.stopPropagation(); handleVote(-1); }}
                                            disabled={votingPhase !== 'VOTING'}
                                        >
                                            -1
                                        </Button>
                                        <Button
                                            variant={card.votes[currentUserId] === 0 ? 'default' : 'outline'}
                                            size="sm"
                                            className={`h-8 flex-1 ${card.votes[currentUserId] === 0
                                                ? 'border-gray-600 bg-gray-600 text-white hover:bg-gray-700'
                                                : 'border-border text-foreground hover:bg-muted'
                                                }`}
                                            onClick={(e) => { e.stopPropagation(); handleVote(0); }}
                                            disabled={votingPhase !== 'VOTING'}
                                        >
                                            0
                                        </Button>
                                        <Button
                                            variant={card.votes[currentUserId] === 1 ? 'default' : 'outline'}
                                            size="sm"
                                            className={`h-8 flex-1 ${card.votes[currentUserId] === 1
                                                ? 'border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-800'
                                                : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-900/60 dark:text-emerald-400 dark:hover:bg-emerald-950/30'
                                                }`}
                                            onClick={(e) => { e.stopPropagation(); handleVote(1); }}
                                            disabled={votingPhase !== 'VOTING'}
                                        >
                                            +1
                                        </Button>
                                    </div>
                                    {isModerator && (
                                        <HoverOrClickCard
                                            align="start"
                                            contentClassName="w-80"
                                            content={renderUDNeutralDistribution(mergedVotes)}
                                        >
                                            <div className="pt-2 cursor-help text-center">
                                                {(() => {
                                                     const median = getMJMedian(mergedVotes);
                                                     if (median === null) return <span className="text-xs text-muted-foreground">{t('board.noVotesCast')}</span>;
                                                     const label = median > 0 ? '+1' : (median < 0 ? '-1' : '0');
                                                     const color = median > 0 ? 'text-emerald-700 dark:text-emerald-400' : (median < 0 ? 'text-red-700 dark:text-red-400' : 'text-foreground');
                                                     return <span className={`text-xs font-bold ${color}`}>{t('board.medianLabel', { label })} <span className="text-muted-foreground font-normal">{t('board.votesCount', { count: Object.keys(mergedVotes).length })}</span></span>
                                                 })()}
                                            </div>
                                        </HoverOrClickCard>
                                    )}
                                </>
                            )}
                        </>
                    )}
                    {votingMode === 'POINTS' && (
                        <>
                                {votingPhase === 'REVEALED' ? (
                                <HoverOrClickCard
                                    align="start"
                                    contentClassName="w-80"
                                    content={renderPointsDistribution(mergedVotes)}
                                >
                                    {(() => {
                                         const totalPoints = Object.values(mergedVotes).reduce((a, b) => a + b, 0);
                                        const hasPoints = totalPoints > 0;
                                        return (
                                            <div className={`relative flex w-full items-center justify-start gap-2 overflow-hidden rounded-md border p-1.5 text-sm font-medium cursor-help ${hasPoints ? 'border-emerald-600/25 bg-emerald-50/60 dark:border-emerald-400/25 dark:bg-emerald-950/30' : 'border-border bg-muted/40'}`}>
                                                {voteBadgeFill}
                                                <BarChart3 className={`relative z-10 h-4 w-4 ${hasPoints ? 'text-emerald-700 dark:text-emerald-300' : 'text-muted-foreground'}`} />
                                                <span className="relative z-10 tabular-nums">
                                                    {totalPoints}
                                                </span>
                                                <span className="relative z-10 text-xs text-muted-foreground">{t('board.pts')}</span>
                                            </div>
                                        );
                                    })()}
                                </HoverOrClickCard>
                            ) : (
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-1">
                                        <Button variant="outline" size="icon" className="h-7 w-7" onClick={(e) => { e.stopPropagation(); handleVote(-1); }} disabled={votingPhase !== 'VOTING'} aria-label={t('board.decreasePoints')}><Minus className="h-3.5 w-3.5" /></Button>
                                        <span className="w-7 text-center text-sm font-bold tabular-nums">{card.votes[currentUserId] || 0}</span>
                                        <Button variant="outline" size="icon" className="h-7 w-7" onClick={(e) => { e.stopPropagation(); handleVote(1); }} disabled={votingPhase !== 'VOTING'} aria-label={t('board.increasePoints')}><Plus className="h-3.5 w-3.5" /></Button>
                                    </div>
                                    <div className="text-xs text-muted-foreground">
                                        {t('board.unspent', { remaining: (maxPoints || 10) - (userPointsUsed || 0) })}
                                    </div>
                                </div>
                            )}
                        </>
                    )}
                    {votingMode === 'MAJORITY_JUDGMENT' && (
                        <HoverOrClickCard
                            align="center"
                            contentClassName="w-80"
                            open={votingPhase === 'REVEALED' ? undefined : false}
                            content={(votingPhase === 'REVEALED' || isModerator) ? renderMJDistribution(mergedVotes) : null}
                        >
                            <div className="w-full">
                                {(votingPhase === 'REVEALED') ? (
                                    <div className={`
                                        flex items-center justify-center gap-2 p-1.5 rounded-md text-sm font-medium border
                                        ${(() => {
                                            const median = getMJMedian(card.votes);
                                            const grade = getMJGrade(median || 0);
                                            return grade ? grade.color : 'bg-muted';
                                        })()}
                                        ${(() => {
                                            const median = getMJMedian(mergedVotes);
                                            return median === null ? 'text-foreground' : mjTextClass(median);
                                        })()}
                                    `}>
                                        {(() => {
                                            const median = getMJMedian(mergedVotes);
                                            const grade = getMJGrade(median || 0);
                                            return grade ? (
                                                <>
                                                    {grade.icon}
                                                    {grade.label}
                                                </>
                                            ) : t('board.noVotesYet');
                                        })()}
                                        <span className="opacity-80 text-xs ml-1">({Object.keys(mergedVotes).length})</span>
                                    </div>
                                ) : (
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <Button variant="outline" size="sm" className="w-full justify-between" disabled={votingPhase !== 'VOTING'}>
                                                <div className="flex items-center gap-2">
                                                    {card.votes[currentUserId] !== undefined ? (
                                                        <>
                                                            {getMJGrade(card.votes[currentUserId]).icon}
                                                            {getMJGrade(card.votes[currentUserId]).label}
                                                        </>
                                                    ) : (
                                                         <span className="text-muted-foreground">{t('board.evaluate')}</span>
                                                    )}
                                                </div>
                                                <ChevronDown className="h-4 w-4 opacity-50" />
                                            </Button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="end" className="w-[200px]">
                                            <DropdownMenuLabel>{t('board.selectGrade')}</DropdownMenuLabel>
                                            <DropdownMenuSeparator />
                                            {MJ_SCALE.map(grade => (
                                                <DropdownMenuItem
                                                    key={grade.value}
                                                    onClick={(e) => { e.stopPropagation(); handleVote(grade.value); }}
                                                    className="flex items-center gap-2 cursor-pointer"
                                                >
                                                    <span className={`flex h-5 w-5 items-center justify-center rounded text-[10px] ${grade.color} ${mjTextClass(grade.value)}`}>
                                                        {grade.icon}
                                                    </span>
                                                    <span>{getMJLabel(grade.value)}</span>
                                                    {card.votes[currentUserId] === grade.value && (
                                                        <ThumbsUp className="h-3 w-3 ml-auto" />
                                                    )}
                                                </DropdownMenuItem>
                                            ))}
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                )}
                            </div>
                        </HoverOrClickCard>
                    )}
                </div>
            )}
        </div>
    );
};
