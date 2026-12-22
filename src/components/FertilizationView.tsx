import React, { useState, useEffect, useCallback, useMemo, useRef, useLayoutEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserSettings } from '@/hooks/useUserSettings';
import { useScope } from '@/hooks/useScope';
import { FertilizationBoardEntity, FertilizationCard, FertilizationColumn, FactTag, CardGroup } from '@/lib/persistence-types';
import { buildBoardGroupIndex, buildColumnItems, createVoteScoreComparator, removeCardFromGroups, removeCardsAndCleanLinks } from '@/lib/board-groups';
import { useCardGroupActions } from '@/hooks/useCardGroupActions';
import { useCardCommentActions } from '@/hooks/useCardCommentActions';
import { useBoardDragAndDrop } from '@/hooks/useBoardDragAndDrop';
import { useBoardColumnActions } from '@/hooks/useBoardColumnActions';
import { useBoardPresence } from '@/hooks/useBoardPresence';
import { usePersistence } from '@/hooks/usePersistence';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Lock, Unlock, Eye, EyeOff, Play, RotateCcw, Link, Unlink, ArrowUpRight, Minus, Clock, Square, Info, Plus, X, Trash2, ThumbsUp, HatGlasses, MousePointer2, MousePointerClick, PartyPopper } from 'lucide-react';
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
import { cardBelongsToUser, isCardAnonymous, isCardOwner, newCardOwnerFields, normalizeBoardCardOwnerFields, reassignedCardOwnerFields } from '@/lib/board-cards';
import { confirmDialog } from '@/lib/confirm-modal';
import { orderColumns } from '@/lib/column-order';
import { syncFertilizationBoardToYjs } from '@/lib/board-yjs-sync';
import { printBoardFromState } from '@/lib/board-print';
import { CURRENT_SCHEMA_VERSION } from '@/lib/schema-version';

// Board Components
import { BoardLayout } from './planView/BoardLayout';
import { BoardHeader, FilterState, ColumnOption } from './planView/BoardHeader';
import { BoardColumn } from './planView/BoardColumn';
import { CardView } from './planView/CardView';
import { CardGroupView } from './planView/CardGroupView';
import { BoardSessionMeta } from './planView/BoardSessionMeta';
import { BoardLinkingBanner } from './planView/BoardLinkingBanner';
import { BoardEmptySession, BoardLoadingState } from './planView/BoardStates';
import { ColumnVotingToolbar, VotingPhaseBadge } from './planView/BoardStatus';

// Imports for collaboration
import { isCollaborationEnabled, initializeCollaboration, yFertilizationState, yFertilizationCards, yFertilizationColumns } from '@/lib/collaboration';
import { PERSISTENCE_CONFIG } from "@/lib/persistence-config";
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { useBoardTimer } from '@/hooks/useBoardTimer';

// Voting Constants
type VotingMode = 'THUMBS_UP' | 'THUMBS_UD_NEUTRAL' | 'POINTS' | 'MAJORITY_JUDGMENT';
type VotingPhase = 'IDLE' | 'VOTING' | 'REVEALED';

import { MJ_SCALE, votingModeLabel, mjGradeLabel, resolveBoardVotingPhase } from './planView/constants';
import { BoardOptions, BoardTypeConfig } from './planView/BoardOptions';
import { BoardHistoryButton } from './boardSnapshot/BoardHistoryDialog';
import { RestartSessionDialog } from './boardSnapshot/RestartSessionDialog';

// Default columns
const DEFAULT_COLUMNS: FertilizationColumn[] = [
    { id: 'facts', title: 'Facts', color: '#FFFFFF', isLocked: false },
    { id: 'satisfactions', title: 'Satisfactions', color: '#FACC15', isLocked: true },
    { id: 'discomfort', title: 'Discomfort', color: '#030303', isLocked: true },
    { id: 'levers', title: 'Levers', color: '#4ADE80', isLocked: true },
    { id: 'priorities', title: 'Priorities', color: '#60A5FA', isLocked: true },
];

const FERTILIZATION_COLUMN_IDS = DEFAULT_COLUMNS.map(col => col.id);
const DEFAULT_FERTILIZATION_TITLES: Record<string, string> = Object.fromEntries(
    DEFAULT_COLUMNS.map(col => [col.id, col.title]),
);

function fertilizationColumnTitle(t: (key: string, opts?: Record<string, unknown>) => string, col: { id: string; title: string }): string {
    if (FERTILIZATION_COLUMN_IDS.includes(col.id) && (!col.title || col.title === DEFAULT_FERTILIZATION_TITLES[col.id])) {
        return t(`fertilization.column.${col.id}`);
    }
    return col.title;
}

interface FertilizationViewProps {
    onClose?: () => void;
    onPromoteToKanban?: (taskId: string) => void;
    /** Whether the outer board view is the visible kept-alive tab. */
    isActive?: boolean;
}

export const FertilizationView: React.FC<FertilizationViewProps> = ({ onClose, onPromoteToKanban, isActive = true }) => {
    const { t } = useTranslation();
    const persistence = usePersistence();
    const { scopeId } = useScope();
    const { userId: currentUserId, userSettings } = useUserSettings();
    const { createTask, createTasksBatch } = useTasks();
    const { users } = useUsersContext();
    const presenceParticipants = useBoardPresence('fertilization', isActive);

    const [boardState, setBoardState] = useState<FertilizationBoardEntity | null>(null);
    const [loading, setLoading] = useState(true);
    const [activeColumnId, setActiveColumnId] = useState<string | null>(null);
    const [selectedCardIds, setSelectedCardIds] = useState<string[]>([]);
    const selectedCardIdSet = useMemo(() => new Set(selectedCardIds), [selectedCardIds]);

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
        { value: 'K', label: t('fertilization.factTag.K'), letter: 'K', className: 'bg-white text-black border border-border px-1 rounded font-bold' },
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

    // Reconstruct state from Yjs
    const reconstructStateFromYjs = useCallback((): FertilizationBoardEntity => {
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
        const cards = normalizeBoardCardOwnerFields(
            Array.from(yFertilizationCards.values()) as FertilizationCard[],
        );

        return {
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
    }, []);

    // Sync state to Yjs
    const syncBoardToYjs = useCallback((state: FertilizationBoardEntity) => {
        syncFertilizationBoardToYjs(state);
    }, []);

    // Observer for Yjs updates
    useEffect(() => {
        if (!isCollaborationEnabled()) return;

        const observer = () => {
            if (yFertilizationColumns.size === 0) return;
            setBoardState(reconstructStateFromYjs());
        };

        yFertilizationState.observe(observer);
        yFertilizationCards.observe(observer);
        yFertilizationColumns.observe(observer);

        return () => {
            yFertilizationState.unobserve(observer);
            yFertilizationCards.unobserve(observer);
            yFertilizationColumns.unobserve(observer);
        };
    }, [reconstructStateFromYjs]);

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
                const finalColumns = orderColumns(savedState.columns, DEFAULT_COLUMNS, savedState.columnOrder);
                savedState = {
                    ...savedState,
                    columns: finalColumns,
                    columnOrder: finalColumns.map(c => c.id),
                    cards: normalizeBoardCardOwnerFields(savedState.cards || []),
                };
                setBoardState(savedState);

                // Then check for collaboration override
                if (isCollaborationEnabled()) {
                    // If Yjs has data, use it
                    if (yFertilizationColumns.size > 0) {
                        const newState = reconstructStateFromYjs();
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
    }, [persistence, reconstructStateFromYjs, syncBoardToYjs, scopeId]);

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

    const { updateColumnTitle, updateColumnColor } = useBoardColumnActions<
        FertilizationColumn,
        FertilizationBoardEntity
    >({
        boardState,
        saveBoard,
        isModerator: !!isModerator,
    });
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
            const columns = orderColumns(boardData.columns ?? DEFAULT_COLUMNS, DEFAULT_COLUMNS, boardData.columnOrder);
            const nextBoard = { ...boardData, columns, columnOrder: columns.map(c => c.id), cards } as FertilizationBoardEntity;
            await saveBoard(nextBoard);
            if (isCollaborationEnabled()) {
                syncBoardToYjs(nextBoard);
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
            ...newCardOwnerFields(anonymous, currentUserId),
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

        // Clean up links. If cardId was in any other card's linkedCardIds, remove it.
        const cleanedCards = removeCardsAndCleanLinks(boardState.cards, [cardId]);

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
    const [editingCardId, setEditingCardId] = useState<string | null>(null);
    const [editingCardContent, setEditingCardContent] = useState('');

    const isCardLocked = useCallback((cardId: string): boolean => {
        const card = boardState?.cards.find(c => c.id === cardId);
        return !!card && isColumnLocked(card.columnId);
    }, [boardState, isColumnLocked]);

    const updateCardContent = async (cardId: string, content: string) => {
        if (!boardState || isCardLocked(cardId)) return;
        const newCards = boardState.cards.map(c => c.id === cardId ? { ...c, content } : c);
        await saveBoard({ ...boardState, cards: newCards });
    };

    const updateCardAuthor = async (cardId: string, authorId: string | null) => {
        if (!boardState || isCardLocked(cardId)) return;
        const newCards = boardState.cards.map(c =>
            c.id === cardId
                ? { ...c, ...reassignedCardOwnerFields(authorId) }
                : c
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
        requestUngroup,
        requestDeleteGroup,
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
        isColumnLocked,
        relocateCards: relocateGroupMembers,
        promoteCards: promoteGroupCards,
    });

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

    const { addCardComment, editCardComment, removeCardComment } = useCardCommentActions<
        FertilizationCard,
        FertilizationBoardEntity
    >({
        boardState,
        saveBoard,
        currentUserId,
        isModerator: !!isModerator,
        isCardLocked: card => isCardLocked(card.id),
    });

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

    const {
        columnDropTarget,
        handleDragStart,
        handleGroupDragStart,
        handleDragOver,
        handleDropOnCard,
        handleDropOnGroup,
        handleDrop,
        handleColumnDragStart,
        handleColumnDragOver,
        clearColumnDropTarget,
        resetColumnDrag,
        handleColumnDrop,
    } = useBoardDragAndDrop<FertilizationCard, FertilizationColumn, FertilizationBoardEntity>({
        boardState,
        isModerator: !!isModerator,
        currentUserId,
        selectedCardIds,
        selectedCardIdSet,
        isColumnLocked,
        getColumnId: card => card.columnId,
        relocateCards: relocateGroupMembers,
        promoteCards: promoteGroupCards,
        saveBoard,
        moveGroupToColumnById,
        groupCardsWithAnchor,
        skipSameColumnDrop: true,
    });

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

    if (loading) return <BoardLoadingState />;

    if (!boardState?.isSessionActive) {
        return (
            <BoardEmptySession
                title={t('fertilization.title')}
                description={t('fertilization.noModerator')}
                actionLabel={t('fertilization.startSession')}
                onStart={startSession}
                icon={<PartyPopper className="h-5 w-5" aria-hidden="true" />}
            />
        );
    }

    const effectiveVotingPhase = resolveBoardVotingPhase(boardState.columns, boardState.votingPhase);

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
                        <BoardSessionMeta
                            participants={presenceParticipants}
                            cards={boardState.cards}
                            users={users}
                            hiddenEdition={boardState.hiddenEdition}
                            currentUserId={currentUserId}
                            timeLabel={formatTime(timeLeft)}
                            timerWarning={!!boardState.timer?.isRunning && timeLeft <= 10}
                        />
                        <VotingPhaseBadge
                            phase={effectiveVotingPhase}
                            label={
                                effectiveVotingPhase === 'VOTING'
                                    ? t('fertilization.votingOpen')
                                    : effectiveVotingPhase === 'REVEALED'
                                        ? t('fertilization.resultsRevealed')
                                        : t('fertilization.votingClosed')
                            }
                        />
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
                                <Button
                                    variant="outline"
                                    size="sm"
                                    className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-700 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40"
                                    onClick={() => setRestartDialogOpen(true)}
                                >
                                    <RotateCcw className="mr-2 h-4 w-4" /> {t('fertilization.restartSession')}
                                </Button>
                                <Button variant="outline" size="sm" onClick={() => saveBoard({ ...boardState, areCursorsVisible: !boardState.areCursorsVisible })}>
                                    {boardState.areCursorsVisible ? <MousePointer2 className="mr-2 h-4 w-4" /> : <MousePointerClick className="mr-2 h-4 w-4 text-muted-foreground" />}
                                    {boardState.areCursorsVisible ? t('fertilization.hideCursors') : t('fertilization.showCursors')}
                                </Button>
                            </>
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
                                printBoardFromState({
                                    boardType: 'fertilization',
                                    title: t('fertilization.title'),
                                    columns: boardState.columns.map(col => ({ ...col, title: fertilizationColumnTitle(t, col) })),
                                    board: boardState,
                                    users,
                                    viewerId: currentUserId,
                                    ...options,
                                });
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
                                    <Button size="sm" variant="outline" className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-700 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40" onClick={resetVotes}><Trash2 className="h-3 w-3 mr-1" /> {t('fertilization.resetAllVotes')}</Button>
                                </div>
                            )
                        }
                    </>
                }
            />

            {/* Linking mode banner */}
            {linkingCardId && (
                <BoardLinkingBanner
                    message={t('fertilization.linkingMode')}
                    onCancel={() => setLinkingCardId(null)}
                />
            )}

            <div className="board-scroll relative flex min-h-0 flex-1 gap-4 overflow-x-auto pb-1" ref={boardContainerRef}>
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
                                isDraggable={(!!isModerator || isCardOwner(card, currentUserId)) && !column.isLocked && !linkingCardId && !inGroup}
                                onDropOnCard={isModerator && !inGroup ? (e) => handleDropOnCard(e, card.id) : undefined}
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
                                        onDropOnGroup={isModerator ? (e) => handleDropOnGroup(e, item.group.id) : undefined}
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
                            onChangeColor={(color) => updateColumnColor(column.id, color)}
                            onColumnDragStart={isModerator ? (e) => handleColumnDragStart(e, column.id) : undefined}
                            onColumnDragOver={(e) => handleColumnDragOver(e, column.id)}
                            onColumnDragLeave={clearColumnDropTarget}
                            onColumnDragEnd={resetColumnDrag}
                            onColumnDrop={(e) => handleColumnDrop(e, column.id)}
                            isColumnDropTarget={columnDropTarget?.id === column.id}
                            columnDropPosition={columnDropTarget?.id === column.id ? columnDropTarget.position : null}
                            votingToolbar={
                                <ColumnVotingToolbar
                                    prefix="fertilization"
                                    mode={colMode}
                                    phase={colPhase}
                                    pointsUsed={colPointsUsed}
                                    maxPoints={colMaxPoints || 10}
                                    isModerator={!!isModerator}
                                    onStartVoting={() => startColumnVoting(column.id)}
                                    onStopVoting={() => setColumnVotingPhase(column.id, 'IDLE')}
                                    onReveal={() => setColumnVotingPhase(column.id, 'REVEALED')}
                                    onRevote={() => setColumnVotingPhase(column.id, 'IDLE')}
                                    onResetVotes={() => resetColumnVotes(column.id)}
                                    onChangeMode={(mode) => setColumnVotingMode(column.id, mode)}
                                />
                            }
                        />
                    );
                })}
            </div>
        </BoardLayout>
        </FocusModeOverlay>
        </FocusModeProvider>
    );
};
