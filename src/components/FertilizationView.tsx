import React, { useState, useEffect, useCallback, useMemo, useRef, useLayoutEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserSettings } from '@/hooks/useUserSettings';
import { useScope } from '@/hooks/useScope';
import { FertilizationBoardEntity, FertilizationCard, FertilizationColumn, FactTag, CardGroup } from '@/lib/persistence-types';
import { buildBoardGroupIndex, buildColumnItems, createVoteScoreComparator, readCardDragId, removeCardFromGroups, uniqueIds, writeCardDragData, writeGroupDragData } from '@/lib/board-groups';
import { useCardGroupActions } from '@/hooks/useCardGroupActions';
import { useBoardPresence } from '@/hooks/useBoardPresence';
import { usePersistence } from '@/hooks/usePersistence';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Lock, Unlock, Eye, EyeOff, Play, RotateCcw, Link, Unlink, ArrowUpRight, Minus, Clock, Square, Info, Plus, X, Trash2, ThumbsUp, HatGlasses, MousePointer2, MousePointerClick } from 'lucide-react';
import { useTasks } from '@/hooks/useTasks';
import { useUsersContext } from '@/context/UsersContext';
import { Label } from '@/components/ui/label';
import { FocusModeProvider } from './FocusModeProvider';
import { FocusModeOverlay } from './FocusModeOverlay';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/components/ui/dialog';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { aStarTextSearch } from '@/lib/a-star-search';
import { cardBelongsToUser, isCardAnonymous } from '@/lib/board-cards';
import { confirmDialog } from '@/lib/confirm-modal';
import { moveColumn, orderColumns, type ColumnDropPosition } from '@/lib/column-order';
import { buildBoardPrintHtml, printBoardHtml } from '@/lib/board-print';
import { CURRENT_SCHEMA_VERSION } from '@/lib/schema-version';
import {
    addCommentToCard,
    canMutateComment,
    createCardComment,
    deleteCardComment,
    updateCardComment,
} from '@/lib/card-comments';

// Board Components
import { BoardLayout } from './planView/BoardLayout';
import { BoardHeader, FilterState, ColumnOption } from './planView/BoardHeader';
import { BoardColumn } from './planView/BoardColumn';
import { CardView } from './planView/CardView';
import { CardGroupView } from './planView/CardGroupView';
import { BoardPresenceRoster } from './planView/BoardPresenceRoster';

// Imports for collaboration
import { isCollaborationEnabled, initializeCollaboration, transactResource, yFertilizationState, yFertilizationCards, yFertilizationColumns } from '@/lib/collaboration';
import { PERSISTENCE_CONFIG } from "@/lib/persistence-config";
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { useBoardTimer } from '@/hooks/useBoardTimer';

// Voting Constants
type VotingMode = 'THUMBS_UP' | 'THUMBS_UD_NEUTRAL' | 'POINTS' | 'MAJORITY_JUDGMENT';
type VotingPhase = 'IDLE' | 'VOTING' | 'REVEALED';

import { MJ_SCALE, votingModeLabel, mjGradeLabel } from './planView/constants';
import { BoardOptions, BoardTypeConfig } from './planView/BoardOptions';
import { BoardHistoryButton } from './boardSnapshot/BoardHistoryDialog';
import { RestartSessionDialog } from './boardSnapshot/RestartSessionDialog';

const FERTILIZATION_COLUMN_IDS = ['facts', 'satisfactions', 'discomfort', 'levers', 'priorities'];

const DEFAULT_FERTILIZATION_TITLES: Record<string, string> = {
    facts: 'Facts',
    satisfactions: 'Satisfactions',
    discomfort: 'Discomfort',
    levers: 'Levers',
    priorities: 'Priorities',
};

function fertilizationColumnTitle(t: (key: string, opts?: Record<string, unknown>) => string, col: { id: string; title: string }): string {
    if (FERTILIZATION_COLUMN_IDS.includes(col.id) && (!col.title || col.title === DEFAULT_FERTILIZATION_TITLES[col.id])) {
        return t(`fertilization.column.${col.id}`);
    }
    return col.title;
}

// Default columns
const DEFAULT_COLUMNS: FertilizationColumn[] = [
    { id: 'facts', title: 'Facts', color: '#FFFFFF', isLocked: false },
    { id: 'satisfactions', title: 'Satisfactions', color: '#FACC15', isLocked: true },
    { id: 'discomfort', title: 'Discomfort', color: '#030303', isLocked: true },
    { id: 'levers', title: 'Levers', color: '#4ADE80', isLocked: true },
    { id: 'priorities', title: 'Priorities', color: '#60A5FA', isLocked: true },
];

interface FertilizationViewProps {
    onClose?: () => void;
    onPromoteToKanban?: (taskId: string) => void;
}

export const FertilizationView: React.FC<FertilizationViewProps> = ({ onClose, onPromoteToKanban }) => {
    const { t } = useTranslation();
    const persistence = usePersistence();
    const { scopeId } = useScope();
    const { userId: currentUserId, userSettings } = useUserSettings();
    const { createTask, createTasksBatch } = useTasks();
    const { users } = useUsersContext();
    const presenceParticipants = useBoardPresence('fertilization');

    const [boardState, setBoardState] = useState<FertilizationBoardEntity | null>(null);
    const [loading, setLoading] = useState(true);
    const [activeColumnId, setActiveColumnId] = useState<string | null>(null);
    const [selectedCardIds, setSelectedCardIds] = useState<string[]>([]);
    const selectedCardIdSet = useMemo(() => new Set(selectedCardIds), [selectedCardIds]);
    const [dragOverKey, setDragOverKey] = useState<string | null>(null);

    // Filter state
    const [filterState, setFilterState] = useState<FilterState>({
        searchText: '',
        userId: null,
        columns: [],
        minLikes: 0,
        tags: [],
    });

    // Per-Column Points Voting State
    const [pointsConfigOpen, setPointsConfigOpen] = useState(false);
    const [pointsConfigColumnId, setPointsConfigColumnId] = useState<string | null>(null);
    const [pointsConfigValue, setPointsConfigValue] = useState(10);

    // Per-Column MJ Labels State
    const [mjConfigColumnId, setMjConfigColumnId] = useState<string | null>(null);
    const [mjLabelInputs, setMjLabelInputs] = useState<Record<number, string>>({});

    const [factTag, setFactTag] = useState<FactTag>('A');

    const FACT_TAG_OPTIONS = [
        { value: 'A', label: t('fertilization.factTag.A'), letter: 'A', className: 'bg-green-400 text-black px-1 rounded font-bold' },
        { value: 'N', label: t('fertilization.factTag.N'), letter: 'NA', className: 'bg-black text-white px-1 rounded font-bold' },
        { value: 'K', label: t('fertilization.factTag.K'), letter: 'K', className: 'bg-white text-black border border-gray-200 px-1 rounded font-bold' },
        { value: 'P', label: t('fertilization.factTag.P'), letter: 'P', className: 'bg-yellow-400 text-black px-1 rounded font-bold' },
    ];

    // Helper: get effective voting mode for a column (falls back to board-level)
    const getColumnVotingMode = useCallback((columnId: string): VotingMode => {
        if (!boardState) return 'THUMBS_UP';
        const col = boardState.columns.find(c => c.id === columnId);
        return col?.votingMode ?? boardState.votingMode;
    }, [boardState]);

    // Helper: get effective voting phase for a column (falls back to board-level)
    const getColumnVotingPhase = useCallback((columnId: string): VotingPhase => {
        if (!boardState) return 'IDLE';
        const col = boardState.columns.find(c => c.id === columnId);
        return col?.votingPhase ?? boardState.votingPhase;
    }, [boardState]);

    // Set per-column voting mode
    const setColumnVotingMode = async (columnId: string, mode: VotingMode) => {
        if (!boardState || !isModerator) return;
        const newColumns = boardState.columns.map(col =>
            col.id === columnId ? { ...col, votingMode: mode, votingPhase: 'IDLE' as VotingPhase, maxPointsPerUser: undefined } : col
        );
        await saveBoard({ ...boardState, columns: newColumns });
    };

    // Start voting for a specific column
    const startColumnVoting = (columnId: string) => {
        const mode = getColumnVotingMode(columnId);
        if (mode === 'POINTS') {
            setPointsConfigColumnId(columnId);
        } else if (mode === 'MAJORITY_JUDGMENT') {
            const col = boardState?.columns.find(c => c.id === columnId);
            setMjLabelInputs(col?.mjLabels ? { ...col.mjLabels } : {});
            setMjConfigColumnId(columnId);
        } else {
            setColumnVotingPhase(columnId, 'VOTING');
        }
    };

    // Set per-column voting phase
    const setColumnVotingPhase = async (columnId: string, phase: VotingPhase) => {
        if (!boardState || !isModerator) return;
        const newColumns = boardState.columns.map(col =>
            col.id === columnId ? { ...col, votingPhase: phase } : col
        );
        await saveBoard({ ...boardState, columns: newColumns });
    };

    // Confirm points config for a specific column
    const confirmColumnPointsConfig = async () => {
        if (!boardState || !pointsConfigColumnId) return;
        const newColumns = boardState.columns.map(col =>
            col.id === pointsConfigColumnId ? { ...col, votingPhase: 'VOTING' as VotingPhase, maxPointsPerUser: pointsConfigValue } : col
        );
        await saveBoard({ ...boardState, columns: newColumns });
        setPointsConfigColumnId(null);
    };

    // Reset votes for a specific column only
    const resetColumnVotes = async (columnId: string) => {
        if (!boardState || !isModerator) return;
        const confirmed = await confirmDialog({
            title: t('board.confirmResetTitle'),
            description: t('fertilization.resetColumnVotesConfirm', { column: fertilizationColumnTitle(t, boardState.columns.find(c => c.id === columnId) ?? { id: columnId, title: columnId }) }),
            confirmLabel: t('board.reset'),
            cancelLabel: t('common.cancel'),
        });
        if (!confirmed) return;
        const newCards = boardState.cards.map(c =>
            c.columnId === columnId ? { ...c, votes: {}, offlineVotes: {} } : c
        );
        const newColumns = boardState.columns.map(col =>
            col.id === columnId ? { ...col, votingPhase: 'IDLE' as VotingPhase } : col
        );
        await saveBoard({ ...boardState, cards: newCards, columns: newColumns });
    };

    // Calculate points used by a user in a specific column
    const calculateColumnUserUsedPoints = (columnId: string, userId: string) => {
        if (!boardState) return 0;
        return boardState.cards
            .filter(c => c.columnId === columnId)
            .reduce((acc, card) => acc + (card.votes[userId] || 0), 0);
    };

    // Vote points scoped to a column's budget
    const voteColumnPoints = async (cardId: string, delta: number, columnId: string) => {
        if (!boardState) return;
        const col = boardState.columns.find(c => c.id === columnId);
        const maxPoints = col?.maxPointsPerUser ?? boardState.maxPointsPerUser ?? 10;
        const usedPoints = calculateColumnUserUsedPoints(columnId, currentUserId);
        const card = boardState.cards.find(c => c.id === cardId);
        if (!card) return;
        const currentCardPoints = card.votes[currentUserId] || 0;
        const newCardPoints = currentCardPoints + delta;
        if (newCardPoints < 0) return;
        if (usedPoints - currentCardPoints + newCardPoints > maxPoints) return;
        const newVotes = { ...card.votes };
        if (newCardPoints === 0) delete newVotes[currentUserId];
        else newVotes[currentUserId] = newCardPoints;
        const newCards = boardState.cards.map(c => c.id === cardId ? { ...c, votes: newVotes } : c);
        await saveBoard({ ...boardState, cards: newCards });
    };

    // Vote a card scoped to its column's mode
    const voteColumnCard = async (cardId: string, value: number, columnId: string) => {
        if (!boardState) return;
        const phase = getColumnVotingPhase(columnId);
        if (phase !== 'VOTING') return;
        const mode = getColumnVotingMode(columnId);
        const newCards = boardState.cards.map(c => {
            if (c.id === cardId) {
                const currentVote = c.votes[currentUserId];
                const newVotes = { ...c.votes };
                if (mode !== 'MAJORITY_JUDGMENT' && currentVote === value) {
                    delete newVotes[currentUserId];
                } else {
                    newVotes[currentUserId] = value;
                }
                return { ...c, votes: newVotes };
            }
            return c;
        });
        await saveBoard({ ...boardState, cards: newCards });
    };

    // Linking mode state
    const [linkingCardId, setLinkingCardId] = useState<string | null>(null);
    const [restartDialogOpen, setRestartDialogOpen] = useState(false);
    // Sort state for each column
    const [columnSortOrder, setColumnSortOrder] = useState<Record<string, 'none' | 'asc' | 'desc'>>({});

    // Promotion confirmation modal state
    const [promoteDialogOpen, setPromoteDialogOpen] = useState(false);
    const [cardToPromote, setCardToPromote] = useState<FertilizationCard | null>(null);

    // Ref for the board container (for SVG threading)
    const boardContainerRef = useRef<HTMLDivElement | null>(null);
    const [linkLines, setLinkLines] = useState<Array<{ x1: number; y1: number; x2: number; y2: number }>>([]);

    // Filter cards based on current filters
    const filteredCards = useMemo(() => {
        if (!boardState) return [];

        let cards = [...boardState.cards];

        // Apply column filter
        if (filterState.columns.length > 0) {
            cards = cards.filter(card => filterState.columns.includes(card.columnId));
        }

        // Apply user filter
        if (filterState.userId !== null) {
            if (filterState.userId === 'UNASSIGNED') {
                cards = cards.filter(card => isCardAnonymous(card));
            } else {
                cards = cards.filter(card => cardBelongsToUser(card, filterState.userId!));
            }
        }

        // Apply minimum likes filter
        if (filterState.minLikes > 0) {
            cards = cards.filter(card => {
                const positiveVotes = Object.values(card.votes || {}).filter(v => v > 0).length + Object.values(card.offlineVotes || {}).filter(v => v > 0).length;
                return positiveVotes >= filterState.minLikes;
            });
        }

        // Apply tag filter (fact tags) - only filter cards that actually have a tag
        if (filterState.tags.length > 0) {
            cards = cards.filter(card =>
                !card.factTag || filterState.tags.includes(card.factTag)
            );
        }

        // Apply search filter with A* algorithm
        if (filterState.searchText.trim()) {
            const searchResults = aStarTextSearch(
                filterState.searchText,
                cards.map(card => ({ id: card.id, title: card.content }))
            );
            const matchingIds = new Set(searchResults.map(r => r.taskId));
            cards = cards.filter(card => matchingIds.has(card.id));
        }

        return cards;
    }, [boardState, filterState]);

    // Build the card index and group resolution once per board render. Passing
    // it to every column's buildColumnItems avoids re-indexing the whole board
    // inside the per-column render loop.
    const boardGroupIndex = useMemo(
        () => buildBoardGroupIndex(filteredCards, boardState?.groups || []),
        [filteredCards, boardState?.groups]
    );

    // Initialize collaboration
    useEffect(() => {
        if (!PERSISTENCE_CONFIG.FORCE_BROWSER) {
            initializeCollaboration();
        }
    }, []);

    // Sync state to Yjs
    const syncBoardToYjs = useCallback((state: FertilizationBoardEntity) => {
        if (!isCollaborationEnabled()) return;

        transactResource('fertilization', () => {
            // Sync State
            yFertilizationState.set('moderatorId', state.moderatorId);
            yFertilizationState.set('isSessionActive', state.isSessionActive);
            yFertilizationState.set('timer', state.timer);
            yFertilizationState.set('hiddenEdition', state.hiddenEdition);
            yFertilizationState.set('votingMode', state.votingMode);
            yFertilizationState.set('votingPhase', state.votingPhase);
            yFertilizationState.set('areCursorsVisible', state.areCursorsVisible);
            yFertilizationState.set('showAllLinks', state.showAllLinks);
            if (state.maxPointsPerUser !== undefined) yFertilizationState.set('maxPointsPerUser', state.maxPointsPerUser);
            if (state.mjLabels !== undefined) yFertilizationState.set('mjLabels', state.mjLabels);
            if (state.showOfflineVotesPanel !== undefined) yFertilizationState.set('showOfflineVotesPanel', state.showOfflineVotesPanel);
            yFertilizationState.set('groups', state.groups || []);
            yFertilizationState.set('columnOrder', state.columnOrder ?? state.columns.map(c => c.id));

            // Sync Columns
            state.columns.forEach(col => {
                yFertilizationColumns.set(col.id, col);
            });

            // Sync Cards
            const currentYCardIds = Array.from(yFertilizationCards.keys());
            const newCardIds = state.cards.map(c => c.id);

            // Remove deleted cards
            currentYCardIds.forEach(id => {
                if (!newCardIds.includes(id as string)) {
                    yFertilizationCards.delete(id as string);
                }
            });

            // Add/Update cards
            state.cards.forEach(card => {
                const existingCard = yFertilizationCards.get(card.id) as FertilizationCard;
                if (!existingCard || JSON.stringify(existingCard) !== JSON.stringify(card)) {
                    yFertilizationCards.set(card.id, card);
                }
            });
        });
    }, []);

    // Observer for Yjs updates
    useEffect(() => {
        if (!isCollaborationEnabled()) return;

        const observer = () => {
            // Reconstruct state from Yjs
            const moderatorId = yFertilizationState.get('moderatorId') as string | null;
            const isSessionActive = yFertilizationState.get('isSessionActive') as boolean;
            const timer = yFertilizationState.get('timer') as unknown as { isRunning: boolean; startTime: number; duration: number; } | null;
            const hiddenEdition = yFertilizationState.get('hiddenEdition') as boolean;
            const votingMode = (yFertilizationState.get('votingMode') as VotingMode) || 'THUMBS_UP';
            const votingPhase = (yFertilizationState.get('votingPhase') as VotingPhase) || 'IDLE';
            const areCursorsVisible = yFertilizationState.get('areCursorsVisible') as boolean ?? true;
            const showAllLinks = yFertilizationState.get('showAllLinks') as boolean ?? false;

            const maxPointsPerUser = yFertilizationState.get('maxPointsPerUser') as number | undefined;
            const mjLabels = yFertilizationState.get('mjLabels') as Record<number, string> | undefined;
            const showOfflineVotesPanel = yFertilizationState.get('showOfflineVotesPanel') as boolean | undefined;
            const groups = yFertilizationState.get('groups') as CardGroup[] | undefined;
            const columnOrder = yFertilizationState.get('columnOrder') as string[] | undefined;

            const columns = Array.from(yFertilizationColumns.values()) as FertilizationColumn[];
            const sortedColumns = orderColumns(columns, DEFAULT_COLUMNS, columnOrder);

            const cards = Array.from(yFertilizationCards.values()) as FertilizationCard[];

            if (columns.length > 0) {
                const newState: FertilizationBoardEntity = {
                    moderatorId: moderatorId ?? null,
                    isSessionActive: isSessionActive ?? false,
                    timer: timer ?? null,
                    hiddenEdition: hiddenEdition ?? true,
                    votingMode,
                    votingPhase,
                    areCursorsVisible,
                    showAllLinks,
                    maxPointsPerUser,
                    mjLabels,
                    showOfflineVotesPanel,
                    columns: sortedColumns,
                    columnOrder: sortedColumns.map(c => c.id),
                    cards: cards,
                    groups: groups || []
                };
                setBoardState(newState);
            }
        };

        yFertilizationState.observe(observer);
        yFertilizationCards.observe(observer);
        yFertilizationColumns.observe(observer);

        return () => {
            yFertilizationState.unobserve(observer);
            yFertilizationCards.unobserve(observer);
            yFertilizationColumns.unobserve(observer);
        };
    }, []);

    // Load board state (Initial load)
    useEffect(() => {
        const loadBoard = async () => {
            try {
                // ALWAYS try to load from local persistence first (Offline-First)
                let savedState = await persistence.getFertilizationBoardState(scopeId);
                if (!savedState) {
                    savedState = {
                        moderatorId: null,
                        isSessionActive: false,
                        columns: DEFAULT_COLUMNS,
                        columnOrder: FERTILIZATION_COLUMN_IDS,
                        cards: [],
                        timer: null,
                        hiddenEdition: true,
                        votingMode: 'THUMBS_UP',
                        votingPhase: 'IDLE',
                        areCursorsVisible: true,
                        showAllLinks: false,
                        showOfflineVotesPanel: false,
                        groups: [],
                    };
                    await persistence.updateFertilizationBoardState(savedState, scopeId);
                }
                setBoardState(savedState);

                // Then check for collaboration override
                if (isCollaborationEnabled()) {
                    // If Yjs has data, use it
                    if (yFertilizationColumns.size > 0) {
                        const moderatorId = yFertilizationState.get('moderatorId') as string | null;
                        const isSessionActive = yFertilizationState.get('isSessionActive') as boolean;
                        const timer = yFertilizationState.get('timer') as unknown as { isRunning: boolean; startTime: number; duration: number; } | null;
                        const hiddenEdition = yFertilizationState.get('hiddenEdition') as boolean;
                        const votingMode = (yFertilizationState.get('votingMode') as VotingMode) || 'THUMBS_UP';
                        const votingPhase = (yFertilizationState.get('votingPhase') as VotingPhase) || 'IDLE';
                        const areCursorsVisible = yFertilizationState.get('areCursorsVisible') as boolean ?? true;
                        const showAllLinks = yFertilizationState.get('showAllLinks') as boolean ?? false;
                        const maxPointsPerUser = yFertilizationState.get('maxPointsPerUser') as number | undefined;
                        const mjLabels = yFertilizationState.get('mjLabels') as Record<number, string> | undefined;
                        const showOfflineVotesPanel = yFertilizationState.get('showOfflineVotesPanel') as boolean | undefined;
                        const groups = yFertilizationState.get('groups') as CardGroup[] | undefined;
                        const columnOrder = yFertilizationState.get('columnOrder') as string[] | undefined;
                        const columns = Array.from(yFertilizationColumns.values()) as FertilizationColumn[];
                        const sortedColumns = orderColumns(columns, DEFAULT_COLUMNS, columnOrder);
                        const cards = Array.from(yFertilizationCards.values()) as FertilizationCard[];

                        const newState: FertilizationBoardEntity = {
                            moderatorId: moderatorId ?? null,
                            isSessionActive: isSessionActive ?? false,
                            timer: timer ?? null,
                            hiddenEdition: hiddenEdition ?? true,
                            votingMode,
                            votingPhase,
                            areCursorsVisible,
                            showAllLinks,
                            maxPointsPerUser,
                            mjLabels,
                            showOfflineVotesPanel,
                            columns: sortedColumns,
                            columnOrder: sortedColumns.map(c => c.id),
                            cards: cards,
                            groups: groups || []
                        };
                        setBoardState(newState);
                        // Sync back to local persistence
                        await persistence.updateFertilizationBoardState(newState, scopeId);
                    } else {
                        // If Yjs is empty, sync from local to Yjs
                        syncBoardToYjs(savedState);
                    }
                }

            } catch (error) {
                console.error('Error loading fertilization board:', error);
            } finally {
                setLoading(false);
            }
        };
        loadBoard();
    }, [persistence, syncBoardToYjs, scopeId]);

    // Sync cursor visibility to CursorOverlay
    useEffect(() => {
        if (boardState) {
            const event = new CustomEvent('setCursorVisibility', {
                detail: { visible: boardState.areCursorsVisible ?? true }
            });
            window.dispatchEvent(event);
        }
        return () => {
            const event = new CustomEvent('setCursorVisibility', { detail: { visible: true } });
            window.dispatchEvent(event);
        };
    }, [boardState?.areCursorsVisible]); // eslint-disable-line react-hooks/exhaustive-deps

    const saveBoard = useCallback(async (newState: FertilizationBoardEntity) => {
        setBoardState(newState);
        syncBoardToYjs(newState);
        await persistence.updateFertilizationBoardState(newState, scopeId);
    }, [persistence, syncBoardToYjs, scopeId]);

    const isColumnLocked = useCallback((columnId: string): boolean =>
        !!boardState?.columns.find(c => c.id === columnId)?.isLocked,
        [boardState]);

    const startSession = async () => {
        if (!boardState) return;
        const newState = {
            ...boardState,
            isSessionActive: true,
            moderatorId: currentUserId,
        };
        await saveBoard(newState);
    };

    const restartSession = async () => {
        if (!boardState) return;
        const newState: FertilizationBoardEntity = {
            ...boardState,
            isSessionActive: false,
            moderatorId: null,
            cards: [],
            groups: [],
            columns: DEFAULT_COLUMNS,
            columnOrder: FERTILIZATION_COLUMN_IDS,
            timer: null,
            hiddenEdition: true,
            votingMode: 'THUMBS_UP',
            votingPhase: 'IDLE',
            areCursorsVisible: true,
            showAllLinks: false,
            showOfflineVotesPanel: false,
        };
        setSelectedCardIds([]);
        await saveBoard(newState);
    };

    const resetVotes = async () => {
        if (!boardState || !isModerator) return;
        const confirmed = await confirmDialog({
            title: t('board.confirmResetTitle'),
            description: t('fertilization.resetAllVotesConfirm'),
            confirmLabel: t('board.reset'),
            cancelLabel: t('common.cancel'),
        });
        if (!confirmed) return;
        const newCards = boardState.cards.map(c => ({ ...c, votes: {}, offlineVotes: {} }));
        await saveBoard({ ...boardState, cards: newCards, votingPhase: 'IDLE' });
    };

    const becomeModerator = async () => {
        if (!boardState) return;
        const confirmed = await confirmDialog({
            title: t('fertilization.becomeModerator'),
            description: t('fertilization.becomeModeratorConfirm'),
            confirmLabel: t('fertilization.becomeModerator'),
            cancelLabel: t('common.cancel'),
        });
        if (!confirmed) return;
        const newState = { ...boardState, moderatorId: currentUserId };
        await saveBoard(newState);
    };

    const isModerator = boardState?.moderatorId === currentUserId;
    const currentUserLabel = userSettings?.username?.trim() || currentUserId;

    const handleRestoreBoard = useCallback(async (next: FertilizationBoardEntity) => {
        setSelectedCardIds([]);
        setLinkingCardId(null);
        setActiveColumnId(null);
        await saveBoard(next);
    }, [saveBoard]);

    const boardConfig: BoardTypeConfig = {
        type: 'fertilization',
        exportData: () => boardState ? {
            schemaVersion: CURRENT_SCHEMA_VERSION,
            boardType: 'fertilization',
            ...boardState,
            cards: [...boardState.cards].sort((a, b) => {
                const aP = a.pinnedAt != null ? 1 : 0;
                const bP = b.pinnedAt != null ? 1 : 0;
                if (aP !== bP) return bP - aP;
                if (aP && bP) return (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
                return 0;
            }),
        } : { schemaVersion: CURRENT_SCHEMA_VERSION, boardType: 'fertilization' },
        importData: async (data: Record<string, unknown>) => {
            const boardData = data as unknown as FertilizationBoardEntity;
            const cards = (boardData.cards || []).map((c: FertilizationCard & { offlineVotes?: number | Record<string, number> }) => ({
                ...c,
                offlineVotes: typeof c.offlineVotes === 'number'
                    ? c.offlineVotes > 0 ? { offline_1: c.offlineVotes } : {}
                    : (c.offlineVotes || {}),
            }));
            await saveBoard({ ...boardData, cards } as FertilizationBoardEntity);
            if (isCollaborationEnabled()) {
                syncBoardToYjs({ ...boardData, cards } as FertilizationBoardEntity);
            }
        },
    };

    const toggleLock = async (columnId: string) => {
        if (!boardState || !isModerator) return;
        const newColumns = boardState.columns.map(col =>
            col.id === columnId ? { ...col, isLocked: !col.isLocked } : col
        );
        await saveBoard({ ...boardState, columns: newColumns });
    };

    const toggleHiddenEdition = async () => {
        if (!boardState || !isModerator) return;
        await saveBoard({ ...boardState, hiddenEdition: !boardState.hiddenEdition });
    };

    const addCard = async (content: string, anonymous: boolean, tag?: FactTag) => {
        if (!boardState || !content.trim() || !activeColumnId) return;
        if (isColumnLocked(activeColumnId)) return;
        const newCard: FertilizationCard = {
            id: crypto.randomUUID(),
            columnId: activeColumnId,
            content: content,
            authorId: currentUserId,
            isAnonymous: anonymous || undefined,
            votes: {},
            offlineVotes: {},
            isRevealed: !boardState.hiddenEdition,
            factTag: activeColumnId === 'facts' ? (tag || 'A') : undefined,
        };
        await saveBoard({
            ...boardState,
            cards: [...boardState.cards, newCard],
        });
        // setActiveColumnId(null); // Keep open for bulk insert
    };

    const deleteCard = async (cardId: string) => {
        if (!boardState) return;
        const target = boardState.cards.find(c => c.id === cardId);
        if (target && isColumnLocked(target.columnId)) return;
        const confirmed = await confirmDialog({
            title: t('board.confirmDeleteCardTitle'),
            description: t('board.confirmDeleteCardDescription'),
            confirmLabel: t('board.deleteCard'),
            cancelLabel: t('common.cancel'),
        });
        if (!confirmed) return;

        // NEW: Clean up links. If cardId was in any other card's linkedCardIds, remove it.
        const cleanedCards = boardState.cards
            .filter(c => c.id !== cardId)
            .map(c => {
                if (c.linkedCardIds && c.linkedCardIds.includes(cardId)) {
                    return { ...c, linkedCardIds: c.linkedCardIds.filter(lid => lid !== cardId) };
                }
                return c;
            });

        setSelectedCardIds(prev => prev.filter(id => id !== cardId));
        await saveBoard({
            ...boardState,
            cards: cleanedCards,
            groups: removeCardFromGroups(boardState.groups || [], cardId),
        });
    };

    // Column/Card Editing State
    const [editingColumnId, setEditingColumnId] = useState<string | null>(null);
    const [editingColumnTitle, setEditingColumnTitle] = useState('');
    const [columnDragId, setColumnDragId] = useState<string | null>(null);
    const [columnDropTarget, setColumnDropTarget] = useState<{ id: string; position: ColumnDropPosition } | null>(null);
    const [editingCardId, setEditingCardId] = useState<string | null>(null);
    const [editingCardContent, setEditingCardContent] = useState('');

    const updateColumnTitle = async (columnId: string, title: string) => {
        if (!boardState || !isModerator) return;
        const trimmed = title.trim();
        if (!trimmed) return;
        const newColumns = boardState.columns.map(c => c.id === columnId ? { ...c, title: trimmed } : c);
        await saveBoard({ ...boardState, columns: newColumns });
    };

    const handleColumnDragStart = (e: React.DragEvent, columnId: string) => {
        e.dataTransfer.setData('columnId', columnId);
        e.dataTransfer.effectAllowed = 'move';
        setColumnDragId(columnId);
    };

    const handleColumnDragOver = (e: React.DragEvent, targetColumnId: string) => {
        if (!columnDragId || columnDragId === targetColumnId) return;
        e.preventDefault();
        const rect = e.currentTarget.getBoundingClientRect();
        const position: ColumnDropPosition = e.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
        setColumnDropTarget(prev =>
            prev?.id === targetColumnId && prev.position === position ? prev : { id: targetColumnId, position }
        );
    };

    const resetColumnDrag = () => {
        setColumnDragId(null);
        setColumnDropTarget(null);
    };

    const handleColumnDrop = async (e: React.DragEvent, targetColumnId: string) => {
        e.preventDefault();
        e.stopPropagation();
        if (!boardState || !isModerator) { resetColumnDrag(); return; }
        const draggedId = e.dataTransfer.getData('columnId') || columnDragId;
        const position = columnDropTarget?.id === targetColumnId ? columnDropTarget.position : 'before';
        resetColumnDrag();
        if (!draggedId || draggedId === targetColumnId) return;
        const reordered = moveColumn(boardState.columns, draggedId, targetColumnId, position);
        if (reordered === boardState.columns) return;
        await saveBoard({
            ...boardState,
            columns: reordered,
            columnOrder: reordered.map(col => col.id),
        });
    };

    const isCardLocked = (cardId: string): boolean => {
        const card = boardState?.cards.find(c => c.id === cardId);
        return !!card && isColumnLocked(card.columnId);
    };

    const updateCardContent = async (cardId: string, content: string) => {
        if (!boardState || isCardLocked(cardId)) return;
        const newCards = boardState.cards.map(c => c.id === cardId ? { ...c, content } : c);
        await saveBoard({ ...boardState, cards: newCards });
    };

    const updateCardAuthor = async (cardId: string, authorId: string | null) => {
        if (!boardState || isCardLocked(cardId)) return;
        const newCards = boardState.cards.map(c =>
            c.id === cardId ? { ...c, authorId, isAnonymous: authorId === null ? true : false } : c
        );
        await saveBoard({ ...boardState, cards: newCards });
    };

    const updateCardFactTag = async (cardId: string, factTag: FactTag) => {
        if (!boardState || isCardLocked(cardId)) return;
        const newCards = boardState.cards.map(c => c.id === cardId ? { ...c, factTag } : c);
        await saveBoard({ ...boardState, cards: newCards });
    };

    const togglePinCard = async (cardId: string) => {
        if (!boardState || !isModerator || isCardLocked(cardId)) return;
        const newCards = boardState.cards.map(c => {
            if (c.id !== cardId) return c;
            const isPinned = c.pinnedAt != null;
            return { ...c, pinnedAt: isPinned ? null : Date.now() };
        });
        await saveBoard({ ...boardState, cards: newCards });
    };

    // ---- Grouping ----
    const relocateGroupMembers = useCallback(
        (board: FertilizationBoardEntity, cardIds: string[], columnId: string) => {
            const ids = new Set(cardIds);
            return board.cards.map(card =>
                ids.has(card.id) ? { ...card, columnId } : card
            );
        },
        []
    );

    // Cards a group operation moves into Priorities are promoted to tasks, so
    // grouping/merging enforces the same rule as dragging a card or group.
    const promoteGroupCards = useCallback(
        async (cards: FertilizationCard[], columnId: string) => {
            if (columnId !== 'priorities' || cards.length === 0) return;
            await createTasksBatch(cards.map(c => ({ title: c.content })), null, currentUserId);
        },
        [createTasksBatch, currentUserId]
    );

    const {
        toggleCardSelection,
        toggleGroupSelection,
        groupHereFromCard,
        mergeSelectionIntoGroup,
        groupCardsWithAnchor,
        ungroupCards,
        deleteGroupWithCardsById,
        popCardFromGroupById,
        toggleGroupPinById,
        moveGroupToColumnById,
    } = useCardGroupActions<FertilizationCard, FertilizationBoardEntity>({
        boardState,
        isModerator: !!isModerator,
        saveBoard,
        selectedCardIds,
        setSelectedCardIds,
        getColumnId: card => card.columnId,
        relocateCards: relocateGroupMembers,
        promoteCards: promoteGroupCards,
    });

    const requestUngroup = useCallback(async (groupId: string) => {
        const confirmed = await confirmDialog({
            title: t('board.confirmUngroupTitle'),
            description: t('board.confirmUngroupDescription'),
            confirmLabel: t('board.group.ungroup'),
            cancelLabel: t('common.cancel'),
        });
        if (!confirmed) return;
        await ungroupCards(groupId);
    }, [t, ungroupCards]);

    const requestDeleteGroup = useCallback(async (groupId: string) => {
        const confirmed = await confirmDialog({
            title: t('board.confirmDeleteGroupTitle'),
            description: t('board.confirmDeleteGroupDescription'),
            confirmLabel: t('board.group.deleteGroup'),
            cancelLabel: t('common.cancel'),
        });
        if (!confirmed) return;
        await deleteGroupWithCardsById(groupId);
    }, [deleteGroupWithCardsById, t]);

    const toggleLinkCards = async (cardId1: string, cardId2: string) => {
        if (!boardState || cardId1 === cardId2) return;
        const card1 = boardState.cards.find(c => c.id === cardId1);
        const card2 = boardState.cards.find(c => c.id === cardId2);
        if (!card1 || !card2) return;
        if (isColumnLocked(card1.columnId) || isColumnLocked(card2.columnId)) return;

        const card1Links = card1.linkedCardIds || [];
        const card2Links = card2.linkedCardIds || [];
        const isLinked = card1Links.includes(cardId2);

        const newCards = boardState.cards.map(c => {
            if (c.id === cardId1) {
                return {
                    ...c,
                    linkedCardIds: isLinked ? card1Links.filter(id => id !== cardId2) : [...card1Links, cardId2]
                };
            }
            if (c.id === cardId2) {
                return {
                    ...c,
                    linkedCardIds: isLinked ? card2Links.filter(id => id !== cardId1) : [...card2Links, cardId1]
                };
            }
            return c;
        });

        await saveBoard({ ...boardState, cards: newCards });
    };

    const getLinkedCardIds = useCallback((cardId: string): Set<string> => {
        if (!boardState) return new Set();
        const visited = new Set<string>();
        const toVisit = [cardId];

        while (toVisit.length > 0) {
            const currentId = toVisit.pop()!;
            if (visited.has(currentId)) continue;
            visited.add(currentId);

            const card = boardState.cards.find(c => c.id === currentId);
            if (card?.linkedCardIds) {
                for (const linkedId of card.linkedCardIds) {
                    if (!visited.has(linkedId)) {
                        toVisit.push(linkedId);
                    }
                }
            }
        }
        visited.delete(cardId);
        return visited;
    }, [boardState]);


    const openPromoteDialog = (card: FertilizationCard) => {
        if (isColumnLocked(card.columnId)) return;
        setCardToPromote(card);
        setPromoteDialogOpen(true);
    };

    const promoteToBacklog = async () => {
        if (!boardState || !cardToPromote) return;
        const card = cardToPromote;
        const newTaskId = await createTask(card.content, null, currentUserId);
        const newCards = boardState.cards.map(c => c.id === card.id ? { ...c, promotedTaskId: newTaskId } : c);
        await saveBoard({ ...boardState, cards: newCards });
        setPromoteDialogOpen(false);
        setCardToPromote(null);
        if (onPromoteToKanban) onPromoteToKanban(newTaskId);
    };

    const calculateCardVoteScore = (card: FertilizationCard, columnId?: string): number => {
        if (!boardState) return 0;
        const mode = columnId ? getColumnVotingMode(columnId) : boardState.votingMode;
        const votes = card.votes || {};
        const values = Object.values(votes);
        const offlineValues = Object.values(card.offlineVotes || {});
        const allValues = [...values, ...offlineValues];
        if (allValues.length === 0) return 0;
        switch (mode) {
            case 'THUMBS_UP': return allValues.filter(v => v > 0).length;
            case 'THUMBS_UD_NEUTRAL': return allValues.reduce((acc, v) => acc + v, 0);
            case 'POINTS': return allValues.reduce((acc, v) => acc + v, 0);
            case 'MAJORITY_JUDGMENT': {
                const sorted = [...allValues].sort((a, b) => a - b);
                const midIndex = Math.ceil(sorted.length / 2) - 1;
                return sorted[Math.max(0, midIndex)];
            }
            default: return 0;
        }
    };

    const toggleColumnSort = (columnId: string) => {
        setColumnSortOrder(prev => {
            const currentOrder = prev[columnId] || 'none';
            const nextOrder = currentOrder === 'none' ? 'desc' : currentOrder === 'desc' ? 'asc' : 'none';
            return { ...prev, [columnId]: nextOrder };
        });
    };

    const recomputeLinkLines = useCallback(() => {
        const container = boardContainerRef.current;
        if (!container || !boardState) {
            setLinkLines([]);
            return;
        }

        // Determine which cards need lines drawn
        const cardsToLink: Set<string> = new Set();
        const pairsToDraw: Array<[string, string]> = [];

        if (linkingCardId) {
            // If in linking mode, only show links relevant to the current card
            const linkedIds = getLinkedCardIds(linkingCardId);
            cardsToLink.add(linkingCardId);
            linkedIds.forEach(id => {
                cardsToLink.add(id);
                pairsToDraw.push([linkingCardId, id]);
            });
        } else if (boardState.showAllLinks) {
            const seen = new Set<string>();
            boardState.cards.forEach(card => {
                if (card.linkedCardIds && card.linkedCardIds.length > 0) {
                    card.linkedCardIds.forEach(linkedId => {
                        const key = card.id < linkedId ? `${card.id}::${linkedId}` : `${linkedId}::${card.id}`;
                        if (!seen.has(key)) {
                            seen.add(key);
                            pairsToDraw.push([card.id, linkedId]);
                        }
                    });
                }
            });
        } else {
            setLinkLines([]);
            return;
        }

        if (pairsToDraw.length === 0) {
            setLinkLines([]);
            return;
        }

        const cardElements = Array.from(container.querySelectorAll('[data-card-id]')) as HTMLElement[];
        const rectContainer = container.getBoundingClientRect();
        const lines: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];

        pairsToDraw.forEach(([idA, idB]) => {
            const elA = cardElements.find(el => el.dataset.cardId === idA);
            const elB = cardElements.find(el => el.dataset.cardId === idB);

            if (!elA || !elB) return;

            const ra = elA.getBoundingClientRect();
            const rb = elB.getBoundingClientRect();
            let x1: number, y1: number, x2: number, y2: number;

            if (ra.right < rb.left) {
                x1 = ra.right - rectContainer.left + container.scrollLeft;
                y1 = ra.top + ra.height / 2 - rectContainer.top + container.scrollTop;
                x2 = rb.left - rectContainer.left + container.scrollLeft;
                y2 = rb.top + rb.height / 2 - rectContainer.top + container.scrollTop;
            } else if (rb.right < ra.left) {
                x1 = ra.left - rectContainer.left + container.scrollLeft;
                y1 = ra.top + ra.height / 2 - rectContainer.top + container.scrollTop;
                x2 = rb.right - rectContainer.left + container.scrollLeft;
                y2 = rb.top + rb.height / 2 - rectContainer.top + container.scrollTop;
            } else {
                const centerX = (ra.left + ra.right) / 2 - rectContainer.left + container.scrollLeft;
                if (ra.bottom < rb.top) {
                    x1 = centerX; y1 = ra.bottom - rectContainer.top + container.scrollTop;
                    x2 = centerX; y2 = rb.top - rectContainer.top + container.scrollTop;
                } else {
                    x1 = centerX; y1 = ra.top - rectContainer.top + container.scrollTop;
                    x2 = centerX; y2 = rb.bottom - rectContainer.top + container.scrollTop;
                }
            }
            lines.push({ x1, y1, x2, y2 });
        });
        setLinkLines(lines);
    }, [linkingCardId, boardState, getLinkedCardIds]);

    useLayoutEffect(() => {
        recomputeLinkLines();
    }, [recomputeLinkLines, filteredCards]);

    useEffect(() => {
        const container = boardContainerRef.current;
        if (!container) return;
        const onScroll = () => recomputeLinkLines();
        container.addEventListener('scroll', onScroll, { passive: true, capture: true });
        const ro = new ResizeObserver(() => recomputeLinkLines());
        ro.observe(container);
        const onResize = () => recomputeLinkLines();
        window.addEventListener('resize', onResize);
        return () => {
            container.removeEventListener('scroll', onScroll, true);
            ro.disconnect();
            window.removeEventListener('resize', onResize);
        };
    }, [recomputeLinkLines]);


    const voteCard = async (cardId: string, value: number) => {
        if (!boardState) return;
        if (boardState.votingPhase !== 'VOTING') return;
        const newCards = boardState.cards.map(c => {
            if (c.id === cardId) {
                const currentVote = c.votes[currentUserId];
                const newVotes = { ...c.votes };
                if (boardState.votingMode !== 'MAJORITY_JUDGMENT' && currentVote === value) {
                    delete newVotes[currentUserId];
                } else {
                    newVotes[currentUserId] = value;
                }
                return { ...c, votes: newVotes };
            }
            return c;
        });
        await saveBoard({ ...boardState, cards: newCards });
    };

    const addCardComment = async (cardId: string, content: string, anonymous: boolean) => {
        if (!boardState || isCardLocked(cardId)) return;
        const card = boardState.cards.find(c => c.id === cardId);
        if (!card) return;
        const comment = createCardComment({ content, authorId: currentUserId, anonymous });
        if (!comment.content) return;
        await saveBoard({
            ...boardState,
            cards: boardState.cards.map(c => (c.id === cardId ? addCommentToCard(c, comment) : c)),
        });
    };

    const editCardComment = async (cardId: string, commentId: string, content: string) => {
        if (!boardState || isCardLocked(cardId)) return;
        const card = boardState.cards.find(c => c.id === cardId);
        if (!card) return;
        const comment = card.comments?.find(c => c.id === commentId);
        if (!comment || !canMutateComment(comment, currentUserId, !!isModerator)) return;
        await saveBoard({
            ...boardState,
            cards: boardState.cards.map(c =>
                c.id === cardId ? updateCardComment(c, commentId, content) : c
            ),
        });
    };

    const removeCardComment = async (cardId: string, commentId: string) => {
        if (!boardState || isCardLocked(cardId)) return;
        const card = boardState.cards.find(c => c.id === cardId);
        if (!card) return;
        const comment = card.comments?.find(c => c.id === commentId);
        if (!comment || !canMutateComment(comment, currentUserId, !!isModerator)) return;
        await saveBoard({
            ...boardState,
            cards: boardState.cards.map(c =>
                c.id === cardId ? deleteCardComment(c, commentId) : c
            ),
        });
    };

    const updateOfflineVotes = async (cardId: string, newValue: Record<string, number>) => {
        if (!boardState || !isModerator || isCardLocked(cardId)) return;
        const newCards = boardState.cards.map(c =>
            c.id === cardId ? { ...c, offlineVotes: newValue } : c
        );
        await saveBoard({ ...boardState, cards: newCards });
    };

    const getMJMedian = (votes: Record<string, number>) => {
        const values = Object.values(votes).sort((a, b) => a - b);
        if (values.length === 0) return null;
        const midIndex = Math.ceil(values.length / 2) - 1;
        return values[Math.max(0, midIndex)];
    };

    // Helper to render MJ Distribution
    const renderMJDistribution = (votes: Record<string, number>) => {
        const totalVotes = Object.keys(votes).length;
        if (totalVotes === 0) return <div className="text-sm text-muted-foreground p-2">{t('fertilization.noVotesCastYet')}</div>;

        const medianValue = getMJMedian(votes);

        // Calculate distribution
        const distribution = MJ_SCALE.map(grade => {
            const count = Object.values(votes).filter(v => v === grade.value).length;
            const percentage = (count / totalVotes) * 100;
            return {
                ...grade,
                count,
                percentage
            };
        });

        return (
            <div className="flex flex-col gap-3 min-w-[300px]">
                {/* Legend */}
                <div className="flex flex-wrap gap-2 text-[10px] text-muted-foreground mb-1">
                    {MJ_SCALE.map(grade => (
                        <div key={grade.value} className="flex items-center gap-1">
                            <div className={`w-3 h-3 rounded ${grade.color}`}></div>
                            <span>{mjGradeLabel(t, grade.value)}</span>
                        </div>
                    ))}
                </div>

                {/* Stacked Bar */}
                <div className="relative w-full h-8 flex rounded-md shadow-sm bg-gray-100">
                    {(() => {
                        const visibleSegments = distribution.filter(d => d.count > 0);
                        return visibleSegments.map((item, index) => {
                            const isMedian = item.value === medianValue;
                            const isFirst = index === 0;
                            const isLast = index === visibleSegments.length - 1;

                            return (
                                <div
                                    key={item.value}
                                    className={`h-full flex items-center justify-center relative ${item.color} 
                                        ${isFirst ? 'rounded-l-md' : ''} 
                                        ${isLast ? 'rounded-r-md' : ''} 
                                        ${isMedian ? 'ring-2 ring-white z-20 shadow-lg scale-y-125 mx-0.5 rounded-sm origin-center' : ''}
                                    `}
                                    style={{
                                        width: `${item.percentage}%`,
                                    }}
                                    title={`${item.label}: ${item.count} votes (${item.percentage.toFixed(1)}%)`}
                                >
                                    {item.percentage >= 10 && (
                                        <span className={`text-[10px] font-bold ${[1, 2].includes(item.value) ? 'text-black' : 'text-white'} drop-shadow-md`}>
                                            {item.percentage.toFixed(1)}%
                                        </span>
                                    )}
                                </div>
                            );
                        });
                    })()}
                </div>
            </div>
        );
    };

    const draggedCardIdsFor = (e: React.DragEvent, cardId: string): string[] => {
        try {
            const raw = e.dataTransfer.getData('cardIds');
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed) && parsed.every(id => typeof id === 'string')) {
                    return uniqueIds(parsed);
                }
            }
        } catch {
            // Fall back to the single dragged card.
        }
        const selected = selectedCardIdSet.has(cardId) ? selectedCardIds : [cardId];
        return uniqueIds([cardId, ...selected]);
    };

    const draggedIdsFromTransfer = (e: React.DragEvent, fallbackCardId?: string): string[] => {
        const groupId = e.dataTransfer.getData('groupId');
        if (groupId) {
            const group = (boardState?.groups || []).find(g => g.id === groupId);
            if (!group) return [];
            const includeSelection = group.cardIds.some(id => selectedCardIdSet.has(id));
            return includeSelection ? uniqueIds([...group.cardIds, ...selectedCardIds]) : group.cardIds;
        }
        const cardId = fallbackCardId || readCardDragId(e.dataTransfer);
        return cardId ? draggedCardIdsFor(e, cardId) : [];
    };

    const handleDragStart = (e: React.DragEvent, cardId: string) => {
        writeCardDragData(e.dataTransfer, cardId);
        e.dataTransfer.setData('cardIds', JSON.stringify(draggedCardIdsFor(e, cardId)));
    };

    const handleGroupDragStart = (e: React.DragEvent, groupId: string) =>
        writeGroupDragData(e.dataTransfer, groupId);

    const handleDragOver = (e: React.DragEvent) => e.preventDefault();

    const handleDropOnCard = async (e: React.DragEvent, targetCardId: string) => {
        if (!boardState) return;
        setDragOverKey(null);
        if (!isModerator) return;
        const targetCard = boardState.cards.find(c => c.id === targetCardId);
        if (!targetCard) return;
        const targetColumn = boardState.columns.find(c => c.id === targetCard.columnId);
        if (targetColumn?.isLocked) return;
        const draggedIds = draggedIdsFromTransfer(e, targetCardId);
        if (!draggedIds.some(id => id !== targetCardId)) return;
        await groupCardsWithAnchor(targetCardId, draggedIds);
    };

    const handleDropOnGroup = async (e: React.DragEvent, groupId: string) => {
        if (!boardState) return;
        setDragOverKey(null);
        if (!isModerator) return;
        const group = (boardState.groups || []).find(g => g.id === groupId);
        if (!group) return;
        const targetColumn = boardState.columns.find(c => c.id === group.columnId);
        if (targetColumn?.isLocked) return;
        const draggedIds = draggedIdsFromTransfer(e);
        if (draggedIds.some(id => !group.cardIds.includes(id))) {
            await groupCardsWithAnchor(group.cardIds[0], draggedIds);
        }
    };

    const handleDrop = async (e: React.DragEvent, targetColumnId: string) => {
        e.preventDefault();
        setDragOverKey(null);
        if (!boardState) return;

        const groupId = e.dataTransfer.getData('groupId');
        if (groupId) {
            const targetColumn = boardState.columns.find(c => c.id === targetColumnId);
            if (targetColumn?.isLocked) return;
            // Group lookup, same-column guard, relocation and Priorities
            // promotion all live in the shared hook so grouping and dragging
            // cannot diverge.
            await moveGroupToColumnById(groupId, targetColumnId);
            return;
        }

        const cardId = readCardDragId(e.dataTransfer);
        if (!cardId) return;
        const card = boardState.cards.find(c => c.id === cardId);
        if (!card) return;
        if (!isModerator && card.authorId !== currentUserId) return;
        const targetColumn = boardState.columns.find(c => c.id === targetColumnId);
        if (targetColumn?.isLocked) return;

        const idsToMove = (isModerator ? draggedCardIdsFor(e, cardId) : [cardId])
            .filter(id => boardState.cards.some(c => c.id === id));
        const movingCards = boardState.cards.filter(c => idsToMove.includes(c.id));
        if (movingCards.length === 0) return;
        if (movingCards.every(c => c.columnId === targetColumnId)) return;

        if (targetColumnId === 'priorities') {
            const arriving = movingCards.filter(c => c.columnId !== targetColumnId);
            await promoteGroupCards(arriving, targetColumnId);
        }
        const nextGroups = idsToMove.reduce(
            (groups, id) => removeCardFromGroups(groups, id),
            boardState.groups || []
        );
        await saveBoard({
            ...boardState,
            // Reuse the shared relocation mapping so a single-card drop and a
            // group move stay one source of truth.
            cards: relocateGroupMembers(boardState, idsToMove, targetColumnId),
            // Dropping cards individually detaches them from any group, so a
            // card that a filter exposed outside its group cannot remain a
            // hidden member (which would otherwise pull it back on the next
            // render).
            groups: nextGroups,
        });
    };

    const onTimerExpire = useCallback(async () => {
        if (!boardState || !boardState.timer) return;
        const lockedColumns = boardState.columns.map(col => ({ ...col, isLocked: true }));
        await saveBoard({ ...boardState, columns: lockedColumns, timer: { ...boardState.timer, isRunning: false } });
    }, [boardState, saveBoard]);

    const {
        timeLeft,
        formatTime,
        isTimerDialogOpen,
        setIsTimerDialogOpen,
        timerMinutes,
        setTimerMinutes,
        timerSeconds,
        setTimerSeconds,
        startTimerWithDuration,
        stopTimer,
        adjustMinutes,
        adjustSeconds
    } = useBoardTimer(boardState, saveBoard, !!isModerator, onTimerExpire);

    const handleStartVoting = () => {
        if (boardState?.votingMode === 'POINTS' && boardState.votingPhase === 'IDLE') {
            setPointsConfigOpen(true);
        } else {
            saveBoard({ ...boardState!, votingPhase: 'VOTING', areCursorsVisible: false });
        }
    };

    const confirmPointsConfig = async () => {
        if (!boardState) return;
        await saveBoard({ ...boardState, votingPhase: 'VOTING', maxPointsPerUser: pointsConfigValue, areCursorsVisible: false });
        setPointsConfigOpen(false);
    };

    const calculateUserUsedPoints = (userId: string) => {
        if (!boardState) return 0;
        return boardState.cards.reduce((acc, card) => acc + (card.votes[userId] || 0), 0);
    };

    const votePoints = async (cardId: string, delta: number) => {
        if (!boardState || boardState.votingMode !== 'POINTS') return;
        const maxPoints = boardState.maxPointsPerUser || 10;
        const usedPoints = calculateUserUsedPoints(currentUserId);
        const card = boardState.cards.find(c => c.id === cardId);
        if (!card) return;
        const currentCardPoints = card.votes[currentUserId] || 0;
        const newCardPoints = currentCardPoints + delta;
        if (newCardPoints < 0) return;
        if (usedPoints - currentCardPoints + newCardPoints > maxPoints) return;
        const newVotes = { ...card.votes };
        if (newCardPoints === 0) delete newVotes[currentUserId];
        else newVotes[currentUserId] = newCardPoints;
        const newCards = boardState.cards.map(c => c.id === cardId ? { ...c, votes: newVotes } : c);
        await saveBoard({ ...boardState, cards: newCards });
    };

    if (loading) return <div>{t('common.loading')}</div>;

    if (!boardState?.isSessionActive) {
        return (
            <div className="flex flex-col items-center justify-center h-full space-y-4">
                <h2 className="text-2xl font-bold">{t('fertilization.title')}</h2>
                <p className="text-muted-foreground">{t('fertilization.noModerator')}</p>
                <Button onClick={startSession}>{t('fertilization.startSession')}</Button>
            </div>
        );
    }

    return (
        <FocusModeProvider viewId="celebration">
        <FocusModeOverlay>
        <BoardLayout className="focus-mode-board">
            {/* Dialogs */}
            <Dialog open={promoteDialogOpen} onOpenChange={setPromoteDialogOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t('fertilization.promote.title')}</DialogTitle>
                        <DialogDescription>
                            {t('fertilization.promote.description')}
                        </DialogDescription>
                    </DialogHeader>
                    <div className="flex justify-end space-x-2">
                        <Button variant="outline" onClick={() => setPromoteDialogOpen(false)}>{t('common.cancel')}</Button>
                        <Button onClick={promoteToBacklog}>{t('fertilization.promote.confirm')}</Button>
                    </div>
                </DialogContent>
            </Dialog>

            {/* Points Config Dialog */}
            <Dialog open={pointsConfigColumnId !== null} onOpenChange={(open) => !open && setPointsConfigColumnId(null)}>
                <DialogContent className="sm:max-w-sm">
                    <DialogHeader><DialogTitle>{t('fertilization.pointsConfig.title')}</DialogTitle></DialogHeader>
                    <div className="flex items-center gap-4 py-4">
                        <Label className="text-right">{t('fertilization.pointsConfig.maxPoints')}</Label>
                        <Input type="number" value={pointsConfigValue} onChange={(e) => setPointsConfigValue(Math.max(1, parseInt(e.target.value) || 0))} className="col-span-3" />
                    </div>
                    <Button onClick={confirmColumnPointsConfig}>{t('fertilization.pointsConfig.start')}</Button>
                </DialogContent>
            </Dialog>

            {/* MJ Labels Config Dialog */}
            <Dialog open={mjConfigColumnId !== null} onOpenChange={(open) => !open && setMjConfigColumnId(null)}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader><DialogTitle>{t('fertilization.mjConfig.title')}</DialogTitle></DialogHeader>
                    <div className="space-y-3 py-2">
                        {MJ_SCALE.map(grade => (
                            <div key={grade.value} className="flex items-center gap-3">
                                <span className={`flex items-center justify-center w-6 h-6 rounded ${grade.color} text-[10px]`}>{grade.icon}</span>
                                <Input
                                    value={mjLabelInputs[grade.value] ?? mjGradeLabel(t, grade.value)}
                                    onChange={(e) => setMjLabelInputs(prev => ({ ...prev, [grade.value]: e.target.value }))}
                                    className="flex-1"
                                    placeholder={t('fertilization.mjConfig.labelPlaceholder', { n: grade.value })}
                                />
                            </div>
                        ))}
                    </div>
                    <Button onClick={async () => {
                        if (!boardState || !mjConfigColumnId) return;
                        const newColumns = boardState.columns.map(col =>
                            col.id === mjConfigColumnId ? { ...col, mjLabels: { ...mjLabelInputs }, votingPhase: 'VOTING' as VotingPhase } : col
                        );
                        await saveBoard({ ...boardState, columns: newColumns });
                        setMjConfigColumnId(null);
                        setMjLabelInputs({});
                    }}>{t('fertilization.mjConfig.saveAndStart')}</Button>
                </DialogContent>
            </Dialog>

            <BoardHeader
                title={t('fertilization.title')}
                titleContent={
                    boardState?.votingMode === 'POINTS' && boardState.votingPhase === 'VOTING' && (
                        <div className="text-sm font-normal px-3 py-1 bg-primary/10 rounded-full border border-primary/20 text-primary">
                            {t('fertilization.budget')}: <span className="font-bold">{calculateUserUsedPoints(currentUserId)}</span> / {boardState.maxPointsPerUser || 10} {t('fertilization.pts')}
                        </div>
                    )
                }
                filterState={filterState}
                onFilterChange={setFilterState}
                columnOptions={boardState.columns.map(col => ({ value: col.id, label: fertilizationColumnTitle(t, col) }))}
                tagOptions={FACT_TAG_OPTIONS.map(o => ({ value: o.value, label: o.label }))}
                sessionControls={
                    <>
                        <BoardPresenceRoster
                            participants={presenceParticipants}
                            moderatorId={boardState.moderatorId}
                            cards={boardState.cards}
                        />
                        {/* Timer Display */}
                        <div className={`text-xl font-mono font-bold mr-4 ${boardState.timer?.isRunning && timeLeft <= 10 ? 'text-red-500 animate-pulse' : ''}`}>
                            {formatTime(timeLeft)}
                        </div>
                        {isModerator && (
                            <>
                                {boardState.timer?.isRunning ? (
                                    <Button variant="outline" size="sm" onClick={stopTimer}>
                                        <Square className="mr-2 h-4 w-4" /> {t('fertilization.timer.stop')}
                                    </Button>
                                ) : (
                                    <Dialog open={isTimerDialogOpen} onOpenChange={setIsTimerDialogOpen}>
                                        <DialogTrigger asChild>
                                            <Button variant="outline" size="sm">
                                                <Clock className="mr-2 h-4 w-4" /> {t('fertilization.timer.set')}
                                            </Button>
                                        </DialogTrigger>
                                        <DialogContent className="sm:max-w-md">
                                            <DialogHeader>
                                                <DialogTitle>{t('fertilization.timer.dialogTitle')}</DialogTitle>
                                                <DialogDescription>{t('fertilization.timer.dialogDescription')}</DialogDescription>
                                            </DialogHeader>
                                            <div className="flex justify-center gap-4 py-4">
                                                <div className="flex flex-col items-center">
                                                    <span className="text-sm text-muted-foreground mb-2">{t('fertilization.timer.minutes')}</span>
                                                    <div className="flex items-center gap-2">
                                                        <Input type="number" min={0} max={60} value={timerMinutes} onChange={(e) => setTimerMinutes(Math.min(60, Math.max(0, parseInt(e.target.value) || 0)))} className="w-16 text-center" />
                                                        <div className="flex flex-col">
                                                            <Button variant="secondary" size="icon" className="h-6 w-6" onClick={() => adjustMinutes(-1)}><Minus className="h-3 w-3" /></Button>
                                                            <Button variant="secondary" size="icon" className="h-6 w-6 mt-1" onClick={() => adjustMinutes(1)}><Plus className="h-3 w-3" /></Button>
                                                        </div>
                                                    </div>
                                                </div>
                                                <div className="flex flex-col items-center">
                                                    <span className="text-sm text-muted-foreground mb-2">{t('fertilization.timer.seconds')}</span>
                                                    <div className="flex items-center gap-2">
                                                        <Input type="number" min={0} max={59} value={timerSeconds} onChange={(e) => setTimerSeconds(Math.min(59, Math.max(0, parseInt(e.target.value) || 0)))} className="w-16 text-center" />
                                                        <div className="flex flex-col">
                                                            <Button variant="secondary" size="icon" className="h-6 w-6" onClick={() => adjustSeconds(-10)}><Minus className="h-3 w-3" /></Button>
                                                            <Button variant="secondary" size="icon" className="h-6 w-6 mt-1" onClick={() => adjustSeconds(10)}><Plus className="h-3 w-3" /></Button>
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>
                                            <Button onClick={startTimerWithDuration} className="w-full">{t('fertilization.timer.start')}</Button>
                                        </DialogContent>
                                    </Dialog>
                                )}
                                <Button variant="outline" size="sm" onClick={toggleHiddenEdition}>
                                    {boardState.hiddenEdition ? <EyeOff className="mr-2 h-4 w-4" /> : <Eye className="mr-2 h-4 w-4" />}
                                    {boardState.hiddenEdition ? t('fertilization.hiddenMode') : t('fertilization.visibleMode')}
                                </Button>
                                <Button variant="destructive" size="sm" onClick={() => setRestartDialogOpen(true)}>
                                    <RotateCcw className="mr-2 h-4 w-4" /> {t('fertilization.restartSession')}
                                </Button>
                                <Button variant="outline" size="sm" onClick={() => saveBoard({ ...boardState, areCursorsVisible: !boardState.areCursorsVisible })}>
                                    {boardState.areCursorsVisible ? <MousePointer2 className="mr-2 h-4 w-4" /> : <MousePointerClick className="mr-2 h-4 w-4 text-muted-foreground" />}
                                    {boardState.areCursorsVisible ? t('fertilization.hideCursors') : t('fertilization.showCursors')}
                                </Button>
                            </>
                        )}
                        {!isModerator && boardState.isSessionActive && (
                            <div className="flex items-center gap-2 border-l pl-4 ml-2">
                                <div className="px-3 py-1 bg-muted rounded-full text-xs font-semibold">
                                    {boardState.votingPhase === 'VOTING' && <span className="text-green-600 flex items-center gap-1"><Play className="h-3 w-3" /> {t('fertilization.votingOpen')}</span>}
                                    {boardState.votingPhase === 'IDLE' && <span className="text-muted-foreground">{t('fertilization.votingClosed')}</span>}
                                    {boardState.votingPhase === 'REVEALED' && <span className="text-blue-600 flex items-center gap-1"><Eye className="h-3 w-3" /> {t('fertilization.resultsRevealed')}</span>}
                                </div>
                            </div>
                        )}

                        {isModerator && (
                            <Button variant={boardState.showAllLinks ? "secondary" : "outline"} size="sm" onClick={() => {
                                const newState = { ...boardState, showAllLinks: !boardState.showAllLinks };
                                saveBoard(newState);
                            }}>
                                {boardState.showAllLinks ? <Unlink className="mr-2 h-4 w-4" /> : <Link className="mr-2 h-4 w-4" />}
                                {boardState.showAllLinks ? t('fertilization.hideLinks') : t('fertilization.showLinks')}
                            </Button>
                        )}

                        <BoardOptions
                            showOfflineVotesPanel={boardState.showOfflineVotesPanel ?? false}
                            onToggleOfflineVotesPanel={(show) => saveBoard({ ...boardState, showOfflineVotesPanel: show })}
                            boardConfig={boardConfig}
                            isModerator={!!isModerator}
                            onPrint={(options) => {
                                if (!boardState) return;
                                const usersById = Object.fromEntries(users.map(u => [u.userId, u.username]));
                                const html = buildBoardPrintHtml({
                                    boardType: 'fertilization',
                                    title: t('fertilization.title'),
                                    columns: boardState.columns.map(col => ({ ...col, title: fertilizationColumnTitle(t, col) })),
                                    cards: boardState.cards,
                                    groups: boardState.groups,
                                    usersById,
                                    includeComments: options.includeComments,
                                    includeAuthors: options.includeAuthors,
                                });
                                printBoardHtml(html, t('fertilization.title'));
                            }}
                        />

                        <BoardHistoryButton
                            boardType="fertilization"
                            currentBoard={boardState}
                            isModerator={!!isModerator}
                            currentUserId={currentUserId}
                            currentUserLabel={currentUserLabel}
                            onRestore={handleRestoreBoard}
                        />
                        <RestartSessionDialog
                            open={restartDialogOpen}
                            onOpenChange={setRestartDialogOpen}
                            boardType="fertilization"
                            currentBoard={boardState}
                            scopeCircleId={scopeId}
                            currentUserId={currentUserId}
                            currentUserLabel={currentUserLabel}
                            onRestart={restartSession}
                        />

                        {!isModerator && boardState.isSessionActive && (
                            <Button variant="outline" size="sm" onClick={becomeModerator}>{t('fertilization.becomeModerator')}</Button>
                        )}
                    </>
                }
                customControls={
                    <>
                        {
                            isModerator && (
                                <div className="flex items-center gap-2">
                                    <span className="text-sm font-medium mr-1">{t('fertilization.defaultVoting')}:</span>
                                    <Select value={boardState.votingMode} onValueChange={(val: VotingMode) => saveBoard({ ...boardState!, votingMode: val, votingPhase: 'IDLE' })} disabled={boardState.votingPhase !== 'IDLE'}>
                                        <SelectTrigger className="w-[180px] h-8"><SelectValue placeholder={t('fertilization.mode')} /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="THUMBS_UP">{votingModeLabel(t, 'THUMBS_UP')}</SelectItem>
                                            <SelectItem value="THUMBS_UD_NEUTRAL">{votingModeLabel(t, 'THUMBS_UD_NEUTRAL')}</SelectItem>
                                            <SelectItem value="POINTS">{votingModeLabel(t, 'POINTS')}</SelectItem>
                                            <SelectItem value="MAJORITY_JUDGMENT">{votingModeLabel(t, 'MAJORITY_JUDGMENT')}</SelectItem>
                                        </SelectContent>
                                    </Select>
                                    <Button size="sm" variant="outline" onClick={() => saveBoard({ ...boardState!, votingPhase: 'REVEALED' })}><Eye className="h-3 w-3 mr-1" /> {t('fertilization.revealAll')}</Button>
                                    <Button size="sm" variant="outline" className="text-destructive border-destructive/50 hover:bg-destructive/10" onClick={resetVotes}><Trash2 className="h-3 w-3 mr-1" /> {t('fertilization.resetAllVotes')}</Button>
                                </div>
                            )
                        }
                    </>
                }
            />

            {/* Linking mode banner */}
            {
                linkingCardId && (
                    <div className="bg-blue-100 dark:bg-blue-900/30 border border-blue-300 dark:border-blue-700 rounded-lg p-3 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                            <Link className="h-4 w-4 text-blue-600" />
                            <span className="text-sm font-medium text-blue-800 dark:text-blue-200">
                                {t('fertilization.linkingMode')}
                            </span>
                        </div>
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setLinkingCardId(null)}
                            className="border-blue-300 text-blue-700 hover:bg-blue-200 dark:border-blue-600 dark:text-blue-300"
                        >
                            <X className="h-4 w-4 mr-1" /> {t('common.cancel')}
                        </Button>
                    </div>
                )
            }

            <div className="flex-grow flex space-x-4 overflow-x-auto relative" ref={boardContainerRef}>
                {/* SVG overlay for link lines */}
                {(linkingCardId || boardState.showAllLinks) && linkLines.length > 0 && (
                    <svg
                        className="pointer-events-none absolute top-0 left-0 w-full h-full"
                        width={boardContainerRef.current?.clientWidth || 0}
                        height={boardContainerRef.current?.clientHeight || 0}
                        style={{ overflow: 'visible', zIndex: 10 }}
                    >
                        <defs>
                            <filter id="link-glow" x="-20%" y="-20%" width="140%" height="140%">
                                <feGaussianBlur stdDeviation="2" result="blur" />
                                <feMerge>
                                    <feMergeNode in="blur" />
                                    <feMergeNode in="SourceGraphic" />
                                </feMerge>
                            </filter>
                        </defs>
                        {linkLines.map((l, i) => (
                            <path
                                key={i}
                                d={`M ${l.x1} ${l.y1} C ${l.x1 + 40} ${l.y1}, ${l.x2 - 40} ${l.y2}, ${l.x2} ${l.y2}`}
                                stroke="rgba(250, 204, 21, 0.55)"
                                strokeWidth="2"
                                strokeDasharray="6 4"
                                strokeLinecap="round"
                                fill="none"
                                filter="url(#link-glow)"
                            />
                        ))}
                    </svg>
                )}

                {boardState.columns.map(column => {
                    const colMode = getColumnVotingMode(column.id);
                    const colPhase = getColumnVotingPhase(column.id);
                    const colMaxPoints = column.maxPointsPerUser ?? boardState.maxPointsPerUser;
                    const colPointsUsed = calculateColumnUserUsedPoints(column.id, currentUserId);
                    const sortedColumnCards = filteredCards.filter(c => c.columnId === column.id);
                    const sortOrder = columnSortOrder[column.id];
                    // Facts order by tag priority here; this is the only column
                    // with a bespoke order. Vote-score and pin ordering for every
                    // column (including pins within facts) are owned by
                    // `buildColumnItems` so the rule has a single implementation.
                    if (sortOrder && sortOrder !== 'none' && column.id === 'facts') {
                        const tagPriority: Record<string, number> = { K: 0, A: 1, P: 2, N: 3 };
                        sortedColumnCards.sort((a, b) => {
                            const aRank = a.factTag && tagPriority[a.factTag] !== undefined ? tagPriority[a.factTag] : 99;
                            const bRank = b.factTag && tagPriority[b.factTag] !== undefined ? tagPriority[b.factTag] : 99;
                            if (aRank !== bRank) {
                                return sortOrder === 'desc' ? bRank - aRank : aRank - bRank;
                            }
                            // Same tag rank: fall back to the vote score so ordering
                            // within a tag bucket still matches the other columns.
                            const scoreA = calculateCardVoteScore(a, column.id);
                            const scoreB = calculateCardVoteScore(b, column.id);
                            return sortOrder === 'desc' ? scoreB - scoreA : scoreA - scoreB;
                        });
                    }

                    const activeSort = columnSortOrder[column.id];
                    const itemSortComparator = activeSort && activeSort !== 'none' && column.id !== 'facts'
                        ? createVoteScoreComparator(
                            (card: FertilizationCard) => calculateCardVoteScore(card, column.id),
                            activeSort
                        )
                        : undefined;
                    const columnItems = buildColumnItems(
                        filteredCards,
                        sortedColumnCards,
                        boardState.groups || [],
                        column.id,
                        itemSortComparator,
                        boardGroupIndex
                    );
                    const colMaxScore = Math.max(1, ...sortedColumnCards.map(c => Math.abs(calculateCardVoteScore(c, column.id))));

                    const renderCardView = (card: FertilizationCard, inGroup = false) => {
                        const cardFactTag = card.factTag;
                        return (
                            <CardView
                                card={card}
                                tags={column.id !== 'facts' && cardFactTag ? [{
                                    label: FACT_TAG_OPTIONS.find(o => o.value === cardFactTag)?.label || cardFactTag,
                                    className: FACT_TAG_OPTIONS.find(o => o.value === cardFactTag)?.className || 'bg-secondary text-secondary-foreground',
                                }] : []}
                                isModerator={!!isModerator}
                                currentUserId={currentUserId}
                                users={users}
                                userSettings={userSettings}
                                hiddenEdition={boardState.hiddenEdition}
                                votingMode={colMode}
                                votingPhase={colPhase}
                                maxPoints={colMaxPoints}
                                userPointsUsed={colPointsUsed}
                                isEditing={editingCardId === card.id}
                                onEditStart={() => {
                                    setEditingCardId(card.id);
                                    setEditingCardContent(card.content);
                                }}
                                onEditEnd={() => setEditingCardId(null)}
                                linkingCardId={linkingCardId}
                                isLinkedToLinkingCard={!!linkingCardId && card.id !== linkingCardId && getLinkedCardIds(linkingCardId).has(card.id)}
                                isDirectlyLinked={!!linkingCardId && card.id !== linkingCardId && (boardState.cards.find(c => c.id === linkingCardId)?.linkedCardIds?.includes(card.id) || false)}
                                onUpdateContent={(content) => updateCardContent(card.id, content)}
                                onUpdateAuthor={(authorId) => updateCardAuthor(card.id, authorId)}
                                onDelete={() => deleteCard(card.id)}
                                onPromote={() => openPromoteDialog(card)}
                                onTogglePin={inGroup ? undefined : () => togglePinCard(card.id)}
                                onVote={(value) => {
                                    if (colMode === 'POINTS') {
                                        voteColumnPoints(card.id, value, column.id);
                                    } else {
                                        voteColumnCard(card.id, value, column.id);
                                    }
                                }}
                                onToggleLink={() => {
                                    if (linkingCardId && card.id !== linkingCardId) {
                                        toggleLinkCards(linkingCardId, card.id);
                                    } else {
                                        setLinkingCardId(linkingCardId === card.id ? null : card.id);
                                    }
                                }}
                                onOfflineVotesChange={updateOfflineVotes}
                                showOfflineVotesPanel={boardState.showOfflineVotesPanel ?? false}
                                isSelected={!inGroup && selectedCardIdSet.has(card.id)}
                                selectedCardCount={inGroup ? 0 : selectedCardIds.length}
                                onToggleSelect={inGroup ? undefined : () => toggleCardSelection(card.id)}
                                onGroupHere={inGroup ? undefined : () => groupHereFromCard(card.id)}
                                onDragStart={(e) => handleDragStart(e, card.id)}
                                isDraggable={(!!isModerator || card.authorId === currentUserId) && !column.isLocked && !linkingCardId && !inGroup}
                                onDropOnCard={inGroup ? undefined : (e) => handleDropOnCard(e, card.id)}
                                onDragEnterCard={() => setDragOverKey(`card-${card.id}`)}
                                onDragLeaveCard={() => setDragOverKey(prev => (prev === `card-${card.id}` ? null : prev))}
                                isDropTarget={!inGroup && dragOverKey === `card-${card.id}`}
                                isLocked={column.isLocked}
                                boardType="fertilization"
                                onAddComment={(content, anonymous) => addCardComment(card.id, content, anonymous)}
                                onUpdateComment={(commentId, content) => editCardComment(card.id, commentId, content)}
                                onDeleteComment={(commentId) => removeCardComment(card.id, commentId)}
                                columnMaxScore={colMaxScore}
                                mjLabels={column.mjLabels}
                                factTagOptions={column.id === 'facts' ? FACT_TAG_OPTIONS : undefined}
                                onUpdateFactTag={(tag) => updateCardFactTag(card.id, tag as FactTag)}
                            />
                        );
                    };

                    return (
                        <BoardColumn
                            key={column.id}
                            column={{ ...column, title: fertilizationColumnTitle(t, column) }}
                            cards={sortedColumnCards}
                            cardCount={columnItems.length}
                            renderCardList={() => columnItems.map(item =>
                                item.kind === 'group' ? (
                                    <CardGroupView
                                        key={item.key}
                                        group={item.group}
                                        cards={item.cards}
                                        columnColor={column.color}
                                        isModerator={!!isModerator}
                                        isDraggable={!!isModerator && !column.isLocked}
                                        isSelected={item.cards.every(c => selectedCardIdSet.has(c.id))}
                                        selectedCardIds={selectedCardIds}
                                        onTogglePin={() => toggleGroupPinById(item.group.id)}
                                        onUngroup={() => requestUngroup(item.group.id)}
                                        onDeleteGroup={() => requestDeleteGroup(item.group.id)}
                                        onPopout={(cardId) => popCardFromGroupById(item.group.id, cardId)}
                                        onToggleSelect={() => toggleGroupSelection(item.cards.map(c => c.id))}
                                        onGroupHere={() => mergeSelectionIntoGroup(item.group.id)}
                                        onDragStart={(e) => handleGroupDragStart(e, item.group.id)}
                                        onDropOnGroup={(e) => handleDropOnGroup(e, item.group.id)}
                                        onDragEnterGroup={() => setDragOverKey(`group-${item.group.id}`)}
                                        onDragLeaveGroup={() => setDragOverKey(prev => (prev === `group-${item.group.id}` ? null : prev))}
                                        isDropTarget={dragOverKey === `group-${item.group.id}`}
                                        renderCard={(card) => renderCardView(card, true)}
                                    />
                                ) : (
                                    <React.Fragment key={item.key}>{renderCardView(item.card)}</React.Fragment>
                                )
                            )}
                            activeColumnId={activeColumnId}
                            onSetActiveColumnId={setActiveColumnId}
                            onAddCard={(content, anonymous, tag) => {
                                setActiveColumnId(column.id); // Context for add
                                addCard(content, anonymous, tag as FactTag);
                            }}
                            tagOptions={column.id === 'facts' ? FACT_TAG_OPTIONS : undefined}
                            tagValue={column.id === 'facts' ? factTag : undefined}
                            onTagChange={(val) => setFactTag(val as FactTag)}
                            isModerator={isModerator}
                            onToggleLock={() => toggleLock(column.id)}
                            onDragOver={handleDragOver}
                            onDrop={(e) => handleDrop(e, column.id)}
                            sortOrder={columnSortOrder[column.id]}
                            onToggleSort={() => toggleColumnSort(column.id)}
                            isEditingTitle={editingColumnId === column.id}
                            editingTitleValue={editingColumnTitle}
                            onEditingTitleChange={setEditingColumnTitle}
                            onEditingTitleCommit={() => {
                                if (editingColumnTitle.trim() && editingColumnTitle.trim() !== column.title) {
                                    updateColumnTitle(column.id, editingColumnTitle.trim());
                                }
                                setEditingColumnId(null);
                            }}
                            onEditingTitleCancel={() => setEditingColumnId(null)}
                            onTitleDoubleClick={() => {
                                setEditingColumnId(column.id);
                                setEditingColumnTitle(column.title);
                            }}
                            onChangeColor={async (color) => {
                                if (!isModerator) return;
                                const newColumns = boardState.columns.map(c => c.id === column.id ? { ...c, color } : c);
                                await saveBoard({ ...boardState, columns: newColumns });
                            }}
                            onColumnDragStart={isModerator ? (e) => handleColumnDragStart(e, column.id) : undefined}
                            onColumnDragOver={(e) => handleColumnDragOver(e, column.id)}
                            onColumnDragLeave={resetColumnDrag}
                            onColumnDrop={(e) => handleColumnDrop(e, column.id)}
                            isColumnDropTarget={columnDropTarget?.id === column.id}
                            columnDropPosition={columnDropTarget?.id === column.id ? columnDropTarget.position : null}
                            votingToolbar={isModerator ? (
                                <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="text-xs font-medium whitespace-nowrap">{votingModeLabel(t, colMode)}</span>
                                    {colMode === 'POINTS' && colPhase === 'VOTING' && (
                                        <span className="text-xs text-primary whitespace-nowrap">
                                            {t('fertilization.budget')}: {colPointsUsed}/{colMaxPoints || 10} {t('fertilization.pts')}
                                        </span>
                                    )}
                                    {colPhase === 'IDLE' && (
                                        <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => startColumnVoting(column.id)}><Play className="h-3 w-3 mr-1" /> {t('fertilization.vote')}</Button>
                                    )}
                                    {colPhase === 'VOTING' && (
                                        <Button size="sm" variant="secondary" className="h-6 px-2 text-xs" onClick={() => setColumnVotingPhase(column.id, 'IDLE')}><Square className="h-3 w-3 mr-1" /> {t('fertilization.stop')}</Button>
                                    )}
                                    {colPhase !== 'REVEALED' && (
                                        <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => setColumnVotingPhase(column.id, 'REVEALED')}><Eye className="h-3 w-3 mr-1" /> {t('fertilization.reveal')}</Button>
                                    )}
                                    {colPhase === 'REVEALED' && (
                                        <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => setColumnVotingPhase(column.id, 'IDLE')}><RotateCcw className="h-3 w-3 mr-1" /> {t('fertilization.revote')}</Button>
                                    )}
                                    <Button size="sm" variant="outline" className="h-6 px-2 text-xs text-destructive border-destructive/50 hover:bg-destructive/10" onClick={() => resetColumnVotes(column.id)}><Trash2 className="h-3 w-3 mr-1" /> {t('fertilization.reset')}</Button>
                                    <Select value={colMode} onValueChange={(val: VotingMode) => setColumnVotingMode(column.id, val)} disabled={colPhase !== 'IDLE'}>
                                        <SelectTrigger className="w-[100px] h-6 text-xs px-1"><SelectValue placeholder={t('fertilization.mode')} /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="THUMBS_UP">{votingModeLabel(t, 'THUMBS_UP')}</SelectItem>
                                            <SelectItem value="THUMBS_UD_NEUTRAL">{t('fertilization.upDown')}</SelectItem>
                                            <SelectItem value="POINTS">{t('fertilization.points')}</SelectItem>
                                            <SelectItem value="MAJORITY_JUDGMENT">{t('fertilization.mj')}</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>
                            ) : (
                                <div className="flex items-center gap-1">
                                    <span className="text-xs text-muted-foreground">{votingModeLabel(t, colMode)}</span>
                                    {colPhase === 'VOTING' && <span className="text-[10px] text-green-600 flex items-center gap-0.5"><Play className="h-2.5 w-2.5" />{t('fertilization.open')}</span>}
                                    {colPhase === 'REVEALED' && <span className="text-[10px] text-blue-600 flex items-center gap-0.5"><Eye className="h-2.5 w-2.5" />{t('fertilization.revealed')}</span>}
                                    {colPhase === 'IDLE' && <span className="text-[10px] text-muted-foreground">{t('fertilization.closed')}</span>}
                                </div>
                            )}
                        />
                    );
                })}
            </div>
        </BoardLayout>
        </FocusModeOverlay>
        </FocusModeProvider>
    );
};
