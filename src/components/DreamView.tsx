import React, { useState, useEffect, useCallback, useMemo, useRef, useLayoutEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { DreamBoardEntity, DreamColumn, TimeFrame, DreamCard, CardGroup } from '@/lib/persistence-types';
import { buildBoardGroupIndex, buildColumnItems, createVoteScoreComparator, readCardDragId, removeCardFromGroups, uniqueIds, writeCardDragData, writeGroupDragData } from '@/lib/board-groups';
import { useCardGroupActions } from '@/hooks/useCardGroupActions';
import { useBoardPresence } from '@/hooks/useBoardPresence';
import { useUserSettings } from '@/hooks/useUserSettings';
import { useScope } from '@/hooks/useScope';
import { usePersistence } from '@/hooks/usePersistence';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Lock, Unlock, Play, RotateCcw, Eye, EyeOff, Maximize2, Minimize2, ArrowUpRight, Plus, Trash2, Clock, Square, Minus, ThumbsUp, Link, Unlink, HatGlasses, MousePointer2, MousePointerClick, X } from 'lucide-react';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import { Label } from '@/components/ui/label';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';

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
import { BoardHeader, FilterState } from './planView/BoardHeader';
import { BoardColumn } from './planView/BoardColumn';
import { CardView } from './planView/CardView';
import { CardGroupView } from './planView/CardGroupView';
import { BoardPresenceRoster } from './planView/BoardPresenceRoster';
import { useBoardTimer } from '@/hooks/useBoardTimer';
import { useTasks } from '@/hooks/useTasks';
import { useUsersContext } from '@/context/UsersContext';

// Imports for collaboration
import { isCollaborationEnabled, initializeCollaboration, transactResource, yDreamState, yDreamCards, yDreamColumns } from '@/lib/collaboration';
import { PERSISTENCE_CONFIG } from "@/lib/persistence-config";

// Voting Constants
type VotingMode = 'THUMBS_UP' | 'THUMBS_UD_NEUTRAL' | 'POINTS' | 'MAJORITY_JUDGMENT';
type VotingPhase = 'IDLE' | 'VOTING' | 'REVEALED';

import { MJ_SCALE, votingModeLabel, mjGradeLabel } from './planView/constants';
import { BoardOptions, BoardTypeConfig } from './planView/BoardOptions';
import { BoardHistoryButton } from './boardSnapshot/BoardHistoryDialog';
import { RestartSessionDialog } from './boardSnapshot/RestartSessionDialog';

// Default columns for Dream Board
const DREAM_COLUMN_IDS = ['dreams', 'strengths', 'threats', 'levers', 'priorities'];

const DEFAULT_DREAM_TITLES: Record<string, string> = {
    dreams: 'Dreams',
    strengths: 'Strengths',
    threats: 'Threats',
    levers: 'Levers',
    priorities: 'Priorities',
};

function dreamColumnTitle(t: (key: string, opts?: Record<string, unknown>) => string, col: { id: string; title: string }): string {
    if (DREAM_COLUMN_IDS.includes(col.id) && (!col.title || col.title === DEFAULT_DREAM_TITLES[col.id])) {
        return t(`dream.column.${col.id}`);
    }
    return col.title;
}

const DEFAULT_DREAM_COLUMNS: DreamColumn[] = [
  { id: 'dreams', title: 'Dreams', color: '#FFFFFF', isLocked: false },
  { id: 'strengths', title: 'Strengths', color: '#FACC15', isLocked: true },
  { id: 'threats', title: 'Threats', color: '#030303', isLocked: true },
  { id: 'levers', title: 'Levers', color: '#4ADE80', isLocked: true },
  { id: 'priorities', title: 'Priorities', color: '#60A5FA', isLocked: true },
];

// Default board state
const DEFAULT_DREAM_BOARD: DreamBoardEntity = {
  moderatorId: null,
  isSessionActive: false,
  columns: DEFAULT_DREAM_COLUMNS,
  columnOrder: DREAM_COLUMN_IDS,
  cards: [],
  groups: [],
  timer: null,
  hiddenEdition: false,
  votingMode: 'THUMBS_UP',
  votingPhase: 'IDLE',
  maxPointsPerUser: undefined,
  isTimelineExpanded: false,

  timeSortDirection: 'nearest',
  areCursorsVisible: true,
  showAllLinks: false,
};

// Column to time frame mapping for expanded mode
const COLUMN_TO_TIMEFRAME: Record<string, TimeFrame> = {
  'dreams': '3mo',
  'strengths': '6mo',
  'threats': '1y',
  'levers': '2y',
  'priorities': '4y',
};

// Time frame to column mapping for expanded mode
const TIMEFRAME_TO_COLUMN: Record<TimeFrame, string> = {
  '3mo': 'dreams',
  '6mo': 'strengths',
  '1y': 'threats',
  '2y': 'levers',
  '4y': 'priorities',
};

// Time frame order for sorting
const TIME_FRAME_ORDER: Record<TimeFrame, number> = {
  '3mo': 1,
  '6mo': 2,
  '1y': 3,
  '2y': 4,
  '4y': 5,
};

const TIME_FRAME_TAG_OPTIONS = [
  { value: '3mo', className: 'bg-blue-400 text-white px-1 rounded font-bold' },
  { value: '6mo', className: 'bg-green-400 text-black px-1 rounded font-bold' },
  { value: '1y', className: 'bg-yellow-400 text-black px-1 rounded font-bold' },
  { value: '2y', className: 'bg-orange-400 text-black px-1 rounded font-bold' },
  { value: '4y', className: 'bg-red-400 text-white px-1 rounded font-bold' },
];

const TIMEFRAME_KEY: Record<TimeFrame, string> = {
  '3mo': 'dream.timeFrame.3mo',
  '6mo': 'dream.timeFrame.6mo',
  '1y': 'dream.timeFrame.1y',
  '2y': 'dream.timeFrame.2y',
  '4y': 'dream.timeFrame.4y',
};

const timeFrameLabel = (t: (key: string) => string, tf: TimeFrame): string => t(TIMEFRAME_KEY[tf]);

// TimeTagBadge component
interface TimeTagBadgeProps {
  timeFrame: TimeFrame;
  onChange: (newTimeFrame: TimeFrame) => void;
  disabled?: boolean;
}

const TimeTagBadge: React.FC<TimeTagBadgeProps> = ({ timeFrame, onChange, disabled }) => {
  const TIME_FRAME_COLORS: Record<TimeFrame, string> = {
    '3mo': '#60A5FA', // blue
    '6mo': '#4ADE80', // green
    '1y': '#FACC15',  // yellow
    '2y': '#FB923C',  // orange
    '4y': '#F87171',  // red
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="px-2 py-0.5 rounded text-xs font-medium text-white hover:opacity-80 transition-opacity"
          style={{ backgroundColor: TIME_FRAME_COLORS[timeFrame] }}
          disabled={disabled}
          onClick={(e) => e.stopPropagation()}
        >
          {timeFrame}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-2">
        <div className="flex gap-1">
          {(['3mo', '6mo', '1y', '2y', '4y'] as TimeFrame[]).map((tf) => (
            <Button
              key={tf}
              variant={timeFrame === tf ? 'default' : 'outline'}
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                onChange(tf);
              }}
            >
              {tf}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
};

interface DreamViewProps {
  onClose?: () => void;
  onPromoteToKanban?: (taskId: string) => void;
  focusModeHeaderContent?: React.ReactNode;
}

export const DreamView: React.FC<DreamViewProps> = ({ onClose, onPromoteToKanban, focusModeHeaderContent }) => {
  const { t } = useTranslation();
  const persistence = usePersistence();
  const { scopeId } = useScope();
  const { userId: currentUserId, userSettings } = useUserSettings();
  const { users } = useUsersContext();
  const { createTask } = useTasks();
  const presenceParticipants = useBoardPresence('dream');

  const [boardState, setBoardState] = useState<DreamBoardEntity | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeColumnId, setActiveColumnId] = useState<string | null>(null);
  const [selectedCardIds, setSelectedCardIds] = useState<string[]>([]);
  const selectedCardIdSet = useMemo(() => new Set(selectedCardIds), [selectedCardIds]);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);

  // Card Editing State
  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [editingCardContent, setEditingCardContent] = useState('');

  // Column editing/reordering state
  const [editingColumnId, setEditingColumnId] = useState<string | null>(null);
  const [editingColumnTitle, setEditingColumnTitle] = useState('');
  const [columnDragId, setColumnDragId] = useState<string | null>(null);
  const [columnDropTarget, setColumnDropTarget] = useState<{ id: string; position: ColumnDropPosition } | null>(null);

  // Filter state
  const [filterState, setFilterState] = useState<FilterState>({
    searchText: '',
    columns: [],
    userId: null,
    minLikes: 0,
    tags: [],
  });

  // Column sort by vote score (none / desc / asc)
  const [columnSortOrder, setColumnSortOrder] = useState<Record<string, 'none' | 'desc' | 'asc'>>({});

  const toggleColumnSort = (columnId: string) => {
    setColumnSortOrder(prev => {
      const currentOrder = prev[columnId] || 'none';
      const nextOrder = currentOrder === 'none' ? 'desc' : currentOrder === 'desc' ? 'asc' : 'none';
      return { ...prev, [columnId]: nextOrder };
    });
  };

  // Timer State


  // Points Voting State
  const [pointsConfigOpen, setPointsConfigOpen] = useState(false);
  const [pointsConfigValue, setPointsConfigValue] = useState(10);

  // Linking State
  const [linkingCardId, setLinkingCardId] = useState<string | null>(null);
  const [restartDialogOpen, setRestartDialogOpen] = useState(false);

  // Promotion State
  const [promoteDialogOpen, setPromoteDialogOpen] = useState(false);
  const [cardToPromote, setCardToPromote] = useState<DreamCard | null>(null);

  // Link Visualization State
  const [linkLines, setLinkLines] = useState<Array<{ x1: number; y1: number; x2: number; y2: number }>>([]);
  const boardContainerRef = useRef<HTMLDivElement | null>(null);

  // Track collaboration active state
  const [isCollabActive, setIsCollabActive] = useState(false);

  // Per-Column Points Voting State
  const [pointsConfigColumnId, setPointsConfigColumnId] = useState<string | null>(null);

  // Per-Column MJ Labels State
  const [mjConfigColumnId, setMjConfigColumnId] = useState<string | null>(null);
  const [mjLabelInputs, setMjLabelInputs] = useState<Record<number, string>>({});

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

  // Resolve the column a card actually renders and participates in. Group
  // membership wins (a group lives in its own display column), then the
  // timeline view maps every card by its time frame, otherwise the native
  // column is authoritative. Derived at render time so displaying the board
  // never rewrites persisted placement.
  const groupByCardId = useMemo(() => {
    const map = new Map<string, CardGroup>();
    for (const group of boardState?.groups || []) {
      for (const id of group.cardIds) map.set(id, group);
    }
    return map;
  }, [boardState?.groups]);

  const effectiveColumnForCard = useCallback((card: DreamCard): string => {
    const group = groupByCardId.get(card.id);
    if (group) return group.columnId;
    if (!boardState?.isTimelineExpanded) return card.columnId;
    return TIMEFRAME_TO_COLUMN[card.timeFrame] ?? card.columnId;
  }, [boardState?.isTimelineExpanded, groupByCardId]);

  const isColumnLocked = useCallback((columnId: string): boolean => {
    if (boardState?.isTimelineExpanded) return false;
    return !!boardState?.columns.find(c => c.id === columnId)?.isLocked;
  }, [boardState]);

  // Reset votes for a specific column only
  const resetColumnVotes = async (columnId: string) => {
    if (!boardState || !isModerator) return;
    const confirmed = await confirmDialog({
      title: t('board.confirmResetTitle'),
      description: t('dream.resetColumnVotesConfirm', { column: dreamColumnTitle(t, boardState.columns.find(c => c.id === columnId) ?? { id: columnId, title: columnId }) }),
      confirmLabel: t('board.reset'),
      cancelLabel: t('common.cancel'),
    });
    if (!confirmed) return;
    const newCards = boardState.cards.map(c =>
      effectiveColumnForCard(c) === columnId ? { ...c, votes: {}, offlineVotes: {} } : c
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
      .filter(c => effectiveColumnForCard(c) === columnId)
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

  // Voting Handlers

  // Initialize collaboration
  useEffect(() => {
    // FIX: Check config directly, do not rely on isCollaborationEnabled() which depends on this running first
    if (!PERSISTENCE_CONFIG.FORCE_BROWSER) {
      initializeCollaboration();
      setIsCollabActive(true);
    }
  }, []);

  // Helper: Reconstruct state from Yjs
  const reconstructStateFromYjs = useCallback((): DreamBoardEntity => {
    const moderatorId = yDreamState.get('moderatorId') as string | null;
    const isSessionActive = yDreamState.get('isSessionActive') as boolean;
    const columns = Array.from(yDreamColumns.values()) as DreamColumn[];
    const cards = Array.from(yDreamCards.values()) as DreamCard[];
    const timer = yDreamState.get('timer') as unknown as { isRunning: boolean; startTime: number; duration: number; } | null;
    const hiddenEdition = yDreamState.get('hiddenEdition') as boolean;
    const votingMode = (yDreamState.get('votingMode') as VotingMode) || 'THUMBS_UP';
    const votingPhase = (yDreamState.get('votingPhase') as VotingPhase) || 'IDLE';
    const maxPointsPerUser = yDreamState.get('maxPointsPerUser') as number | undefined;
    const isTimelineExpanded = yDreamState.get('isTimelineExpanded') as boolean ?? false;
    const timeSortDirection = (yDreamState.get('timeSortDirection') as 'nearest' | 'farthest') || 'nearest';
    const areCursorsVisible = yDreamState.get('areCursorsVisible') as boolean ?? true;
    const showAllLinks = yDreamState.get('showAllLinks') as boolean ?? false;
    const showOfflineVotesPanel = yDreamState.get('showOfflineVotesPanel') as boolean | undefined;
    const mjLabels = yDreamState.get('mjLabels') as Record<number, string> | undefined;
    const groups = yDreamState.get('groups') as CardGroup[] | undefined;
    const columnOrder = yDreamState.get('columnOrder') as string[] | undefined;

    // Preserve saved/reordered columns and append any missing defaults.
    const finalColumns = orderColumns(columns, DEFAULT_DREAM_COLUMNS, columnOrder);


    return {
      moderatorId: moderatorId ?? null,
      isSessionActive: isSessionActive ?? false,
      columns: finalColumns,
      columnOrder: finalColumns.map(c => c.id),
      cards: cards,
      groups: groups || [],
      timer: timer ?? null,
      hiddenEdition: hiddenEdition ?? false,
      votingMode,
      votingPhase,
      maxPointsPerUser,
      isTimelineExpanded,
      timeSortDirection,
      areCursorsVisible,
      showAllLinks,
      showOfflineVotesPanel,
      mjLabels
    };
  }, []);

  // Sync state to Yjs
  const syncBoardToYjs = useCallback((state: DreamBoardEntity) => {
    if (!isCollaborationEnabled()) return;

    transactResource('dream', () => {
      // Sync State
      yDreamState.set('moderatorId', state.moderatorId);
      yDreamState.set('isSessionActive', state.isSessionActive);
      yDreamState.set('timer', state.timer);
      yDreamState.set('hiddenEdition', state.hiddenEdition);
      yDreamState.set('votingMode', state.votingMode);
      yDreamState.set('votingPhase', state.votingPhase);
      yDreamState.set('areCursorsVisible', state.areCursorsVisible);
      yDreamState.set('isTimelineExpanded', state.isTimelineExpanded);
      yDreamState.set('timeSortDirection', state.timeSortDirection);
      yDreamState.set('showAllLinks', state.showAllLinks);
      if (state.showOfflineVotesPanel !== undefined) yDreamState.set('showOfflineVotesPanel', state.showOfflineVotesPanel);
      if (state.maxPointsPerUser !== undefined) yDreamState.set('maxPointsPerUser', state.maxPointsPerUser);
      if (state.mjLabels !== undefined) yDreamState.set('mjLabels', state.mjLabels);
      yDreamState.set('groups', state.groups || []);
      yDreamState.set('columnOrder', state.columnOrder ?? state.columns.map(c => c.id));

      // Sync Columns
      state.columns.forEach(col => {
        yDreamColumns.set(col.id, col);
      });

      // Sync Cards
      const currentYCardIds = Array.from(yDreamCards.keys());
      const newCardIds = state.cards.map(c => c.id);

      // Remove deleted cards
      currentYCardIds.forEach(id => {
        if (!newCardIds.includes(id as string)) {
          yDreamCards.delete(id as string);
        }
      });

      // Add/Update cards
      state.cards.forEach(card => {
        const existingCard = yDreamCards.get(card.id) as DreamCard;
        if (!existingCard || JSON.stringify(existingCard) !== JSON.stringify(card)) {
          yDreamCards.set(card.id, card);
        }
      });
    });
  }, []);

  // Load board state
  useEffect(() => {
    const loadBoard = async () => {
      try {
        // ALWAYS try to load from local persistence first for immediate display (Offline-First)
        const savedState = await persistence.getDreamBoardState(scopeId);
        if (savedState) {
          setBoardState(savedState);
        } else {
          setBoardState(DEFAULT_DREAM_BOARD);
        }

        // Then, if collaboration is enabled and has data, override/sync
        if (isCollaborationEnabled()) {
          // If Yjs has data, use it (it's the truth in collab mode)
          if (yDreamColumns.size > 0 || yDreamCards.size > 0) {
            const newState = reconstructStateFromYjs();
            setBoardState(newState);
            // We should also update local persistence with latest cloud state
            persistence.updateDreamBoardState(newState, scopeId);
          } else if (savedState) {
            // If Yjs is empty but we have local state, initialize Yjs from local
            syncBoardToYjs(savedState);
          }
        }
      } catch (error) {
        console.error('Error loading dream board:', error);
        setBoardState(DEFAULT_DREAM_BOARD);
      } finally {
        setLoading(false);
      }
    };
    loadBoard();
  }, [persistence, reconstructStateFromYjs, syncBoardToYjs, isCollabActive, scopeId]);

  // Observer for Yjs updates
  useEffect(() => {
    if (!isCollaborationEnabled()) return;

    const observer = () => {
      // Reconstruct state from Yjs
      const newState = reconstructStateFromYjs();
      setBoardState(newState);
    };
    yDreamState.observe(observer);
    yDreamCards.observe(observer);
    yDreamColumns.observe(observer);

    return () => {
      yDreamState.unobserve(observer);
      yDreamCards.unobserve(observer);
      yDreamColumns.unobserve(observer);
    };
  }, [reconstructStateFromYjs]);


  // Sync cursor visibility to CursorOverlay
  useEffect(() => {
    if (boardState) {
      const event = new CustomEvent('setCursorVisibility', {
        detail: { visible: boardState.areCursorsVisible ?? true }
      });
      window.dispatchEvent(event);
    }
    return () => {
      // Reset to visible when unmounting or leaving view
      const event = new CustomEvent('setCursorVisibility', { detail: { visible: true } });
      window.dispatchEvent(event);
    };
  }, [boardState?.areCursorsVisible]); // eslint-disable-line react-hooks/exhaustive-deps




  const saveBoard = useCallback(async (newState: DreamBoardEntity) => {
    setBoardState(newState);
    syncBoardToYjs(newState);
    await persistence.updateDreamBoardState(newState, scopeId);
  }, [persistence, syncBoardToYjs, scopeId]);

  const isModerator = boardState?.moderatorId === currentUserId || boardState?.moderatorId === null;

  const currentUserLabel = userSettings?.username?.trim() || currentUserId;

  const handleRestoreBoard = useCallback(async (next: DreamBoardEntity) => {
    setSelectedCardIds([]);
    setLinkingCardId(null);
    setActiveColumnId(null);
    await saveBoard(next);
  }, [saveBoard]);

  const handleRestartSession = async () => {
    if (!boardState) return;
    const newState: DreamBoardEntity = {
      ...boardState,
      isSessionActive: false,
      moderatorId: null,
      cards: [],
      groups: [],
      columns: DEFAULT_DREAM_COLUMNS,
      columnOrder: DREAM_COLUMN_IDS,
      timer: null,
      votingPhase: 'IDLE' as VotingPhase,
      areCursorsVisible: true,
    };
    setSelectedCardIds([]);
    await saveBoard(newState);
  };

  const boardConfig: BoardTypeConfig = {
    type: 'dream',
    exportData: () => boardState ? {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      boardType: 'dream',
      ...boardState,
      cards: [...boardState.cards].sort((a, b) => {
        const aP = a.pinnedAt != null ? 1 : 0;
        const bP = b.pinnedAt != null ? 1 : 0;
        if (aP !== bP) return bP - aP;
        if (aP && bP) return (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
        return 0;
      }),
    } : { schemaVersion: CURRENT_SCHEMA_VERSION, boardType: 'dream' },
    importData: async (data: Record<string, unknown>) => {
      const boardData = data as unknown as DreamBoardEntity;
      const cards = (boardData.cards || []).map((c: DreamCard & { offlineVotes?: number | Record<string, number> }) => ({
        ...c,
        offlineVotes: typeof c.offlineVotes === 'number'
          ? c.offlineVotes > 0 ? { offline_1: c.offlineVotes } : {}
          : (c.offlineVotes || {}),
      }));
      await saveBoard({ ...boardData, cards } as DreamBoardEntity);
      if (isCollaborationEnabled()) {
        syncBoardToYjs({ ...boardData, cards } as DreamBoardEntity);
      }
    },
  };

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
  } = useBoardTimer(boardState, saveBoard, !!isModerator);

  // Voting Handlers
  const handleStartVoting = async () => {
    if (!boardState || !isModerator) return;
    if (boardState.votingMode === 'POINTS') {
      setPointsConfigOpen(true);
    } else {
      await saveBoard({ ...boardState, votingPhase: 'VOTING' as VotingPhase, areCursorsVisible: false });
    }
  };

  const confirmPointsConfig = async () => {
    if (!boardState || !isModerator) return;
    await saveBoard({ ...boardState, votingPhase: 'VOTING' as VotingPhase, maxPointsPerUser: pointsConfigValue, areCursorsVisible: false });
    setPointsConfigOpen(false);
  };

  const calculateUserUsedPoints = (userId: string): number => {
    if (!boardState) return 0;
    let used = 0;
    boardState.cards.forEach(card => {
      if (card.votes && card.votes[userId]) {
        used += card.votes[userId];
      }
    });
    return used;
  };

  const voteCard = async (cardId: string, value: number) => {
    if (!boardState) return;
    if (boardState.votingPhase !== 'VOTING') return;

    const newCards = boardState.cards.map(c => {
      if (c.id === cardId) {
        const currentVote = c.votes[currentUserId];
        const newVotes = { ...c.votes };

        if (boardState.votingMode !== 'MAJORITY_JUDGMENT' && currentVote === value) {
          // Toggle off if same value (except MJ where you pick a grade)
          delete newVotes[currentUserId];
        } else {
          newVotes[currentUserId] = value;
        }
        return { ...c, votes: newVotes };
      }
      return c;
    });
    const newState = { ...boardState, cards: newCards };
    await saveBoard(newState);
  };

  const votePoints = async (cardId: string, delta: number) => {
    if (!boardState) return;
    if (boardState.votingPhase !== 'VOTING') return;

    const card = boardState.cards.find(c => c.id === cardId);
    if (!card) return;

    const currentPoints = card.votes[currentUserId] || 0;
    const newPoints = currentPoints + delta;

    if (newPoints < 0) return; // Cannot have negative points on a card

    const usedPoints = calculateUserUsedPoints(currentUserId);
    const maxPoints = boardState.maxPointsPerUser || 10;

    // If adding points, check budget
    if (delta > 0 && usedPoints + delta > maxPoints) return;

    const newVotes = { ...card.votes };
    if (newPoints === 0) {
      delete newVotes[currentUserId];
    } else {
      newVotes[currentUserId] = newPoints;
    }

    const newCards = boardState.cards.map(c => c.id === cardId ? { ...c, votes: newVotes } : c);
    const newState = { ...boardState, cards: newCards };
    await saveBoard(newState);
  };

  const resetVotes = async () => {
    if (!boardState || !isModerator) return;
    const confirmed = await confirmDialog({
      title: t('board.confirmResetTitle'),
      description: t('dream.resetAllVotesConfirm'),
      confirmLabel: t('board.reset'),
      cancelLabel: t('common.cancel'),
    });
    if (!confirmed) return;
    const newCards = boardState.cards.map(c => ({ ...c, votes: {}, offlineVotes: {} }));
    await saveBoard({ ...boardState, cards: newCards, votingPhase: 'IDLE' as VotingPhase });
  };

  const calculateCardVoteScore = (card: DreamCard, columnId?: string): number => {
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

  const getMJMedian = (votes: Record<string, number>) => {
    const values = Object.values(votes).sort((a, b) => a - b);
    if (values.length === 0) return null;
    const midIndex = Math.ceil(values.length / 2) - 1;
    return values[Math.max(0, midIndex)];
  };

  const renderMJDistribution = (votes: Record<string, number>) => {
    const totalVotes = Object.keys(votes).length;
    if (totalVotes === 0) return <div className="text-sm text-muted-foreground p-2">{t('dream.noVotesCastYet')}</div>;

    const medianValue = getMJMedian(votes);

    return (
      <div className="p-2 space-y-2">
        <div className="text-xs font-semibold mb-2">
          {t('dream.medianGrade')} {medianValue !== null ? mjGradeLabel(t, medianValue) : 'N/A'}
          <span className="ml-1 text-muted-foreground">{t('dream.votesCount', { n: totalVotes })}</span>
        </div>
        <div className="space-y-1">
          {MJ_SCALE.map(grade => {
            const count = Object.values(votes).filter(v => v === grade.value).length;
            const percentage = Math.round((count / totalVotes) * 100);
            return (
              <div key={grade.value} className="flex items-center text-[10px] gap-2">
                <div className="w-20 truncate" title={mjGradeLabel(t, grade.value)}>{grade.icon} {mjGradeLabel(t, grade.value)}</div>
                <div className="flex-1 h-2 bg-secondary rounded-full overflow-hidden">
                  <div className={`h-full ${grade.color}`} style={{ width: `${percentage}%` }} />
                </div>
                <div className="w-8 text-right text-muted-foreground">{count}</div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  // Handlers
  const toggleLock = async (columnId: string) => {
    if (!boardState || !isModerator) return;
    const newColumns = boardState.columns.map(col =>
      col.id === columnId ? { ...col, isLocked: !col.isLocked } : col
    );
    const newState = { ...boardState, columns: newColumns };
    await saveBoard(newState);
  };

  const updateColumnTitle = useCallback(async (columnId: string, title: string) => {
    if (!boardState || !isModerator) return;
    const trimmed = title.trim();
    if (!trimmed) return;
    const newColumns = boardState.columns.map(col => col.id === columnId ? { ...col, title: trimmed } : col);
    await saveBoard({ ...boardState, columns: newColumns });
  }, [boardState, isModerator, saveBoard]);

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

  const addCard = useCallback(async (content: string, anonymous: boolean) => {
    if (!boardState) return;
    if (activeColumnId && isColumnLocked(activeColumnId)) return;

    let targetTimeFrame: TimeFrame = '3mo';
    // Default to 'dreams' if collapsed and no specific logic, OR activeColumnId if collapsed
    // If expanded, targetColumnId is technically 'dreams' separated by timeframe, OR we use the logic below.

    // START FIX: 
    // If collapsed, use activeColumnId if valid, else 'dreams'.
    // If expanded, 'dreams' is the only real column, so we default to 'dreams' but set timeframe based on the "visual" column (which maps to timeframe).

    let targetColumnId = 'dreams';

    if (boardState.isTimelineExpanded) {
      // Expanded mode: Visual columns are timeframes. activeColumnId is likely one of 'dreams', 'strengths' etc. acting as timeframe buckets.
      // The card strictly belongs to 'dreams' (as per schema) but has a timeframe.
      targetColumnId = 'dreams';
      if (activeColumnId && COLUMN_TO_TIMEFRAME[activeColumnId]) {
        targetTimeFrame = COLUMN_TO_TIMEFRAME[activeColumnId];
      }
    } else {
      // Collapsed mode: Use the actual active column.
      targetColumnId = activeColumnId || 'dreams';
      // Timeframe default is 3mo, or maybe we want to keep it synonymous with the column if that column HAD a timeframe mapping?
      // But in collapsed mode, 'Strengths' doesn't necessarily imply '6mo' unless we enforce it?
      // The original code implies COLUMN_TO_TIMEFRAME logic was only for expanded.
      // However, 'Strengths' column always exists.
      // Let's check if the user wants 'Strengths' column to imply '6mo' even in collapsed? 
      // The request says "Adding a card in strength add it in Dreams columns why?". 
      // This implies they expect it to stay in 'Strengths'.
      // My fix: set targetColumnId = activeColumnId.
    }

    const newCard = {
      id: `card-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      columnId: targetColumnId,
      content,
      authorId: currentUserId,
      isAnonymous: anonymous || undefined,
      votes: {},
      offlineVotes: {},
      isRevealed: true,
      timeFrame: targetTimeFrame,
    };

    const newState = { ...boardState, cards: [...boardState.cards, newCard] };
    await saveBoard(newState);
    // setActiveColumnId(null); // Keep open for bulk insert
  }, [boardState, currentUserId, activeColumnId, isColumnLocked, saveBoard]);

  const deleteCard = useCallback(async (cardId: string) => {
    if (!boardState) return;
    const targetCard = boardState.cards.find(c => c.id === cardId);
    if (targetCard && isColumnLocked(effectiveColumnForCard(targetCard))) return;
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

    const newState = {
      ...boardState,
      cards: cleanedCards,
      groups: removeCardFromGroups(boardState.groups || [], cardId),
    };
    setSelectedCardIds(prev => prev.filter(id => id !== cardId));
    await saveBoard(newState);
  }, [boardState, effectiveColumnForCard, isColumnLocked, saveBoard, t]);

  const updateCardContent = useCallback(async (cardId: string, content: string) => {
    if (!boardState) return;
    const card = boardState.cards.find(c => c.id === cardId);
    if (card && isColumnLocked(effectiveColumnForCard(card))) return;
    const newState = { ...boardState, cards: boardState.cards.map(c => c.id === cardId ? { ...c, content } : c) };
    await saveBoard(newState);
  }, [boardState, effectiveColumnForCard, isColumnLocked, saveBoard]);

  const updateCardTimeFrame = useCallback(async (cardId: string, timeFrame: TimeFrame) => {
    if (!boardState) return;
    const card = boardState.cards.find(c => c.id === cardId);
    if (card && isColumnLocked(effectiveColumnForCard(card))) return;
    const newState = { ...boardState, cards: boardState.cards.map(c => c.id === cardId ? { ...c, timeFrame } : c) };
    await saveBoard(newState);
  }, [boardState, effectiveColumnForCard, isColumnLocked, saveBoard]);

  const updateCardAuthor = useCallback(async (cardId: string, authorId: string | null) => {
    if (!boardState) return;
    const card = boardState.cards.find(c => c.id === cardId);
    if (card && isColumnLocked(effectiveColumnForCard(card))) return;
    const newState = {
      ...boardState,
      cards: boardState.cards.map(c =>
        c.id === cardId ? { ...c, authorId, isAnonymous: authorId === null ? true : false } : c
      ),
    };
    await saveBoard(newState);
  }, [boardState, effectiveColumnForCard, isColumnLocked, saveBoard]);

  const togglePinCard = useCallback(async (cardId: string) => {
    if (!boardState || !isModerator) return;
    const card = boardState.cards.find(c => c.id === cardId);
    if (card && isColumnLocked(effectiveColumnForCard(card))) return;
    const newState = {
      ...boardState,
      cards: boardState.cards.map(c => {
        if (c.id !== cardId) return c;
        const isPinned = c.pinnedAt != null;
        return { ...c, pinnedAt: isPinned ? null : Date.now() };
      }),
    };
    await saveBoard(newState);
  }, [boardState, effectiveColumnForCard, isColumnLocked, saveBoard, isModerator]);

  // ---- Grouping ----
  // Group placement lives on the group (`group.columnId`), resolved by
  // `effectiveColumnForCard`. Members keep their native column/timeFrame, so
  // grouping never rewrites persisted card placement and ungrouping restores
  // each card to where it came from.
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
  } = useCardGroupActions<DreamCard, DreamBoardEntity>({
    boardState,
    isModerator: !!isModerator,
    saveBoard,
    selectedCardIds,
    setSelectedCardIds,
    getColumnId: card => effectiveColumnForCard(card),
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

  const addCardComment = useCallback(async (cardId: string, content: string, anonymous: boolean) => {
    if (!boardState) return;
    const card = boardState.cards.find(c => c.id === cardId);
    if (!card || isColumnLocked(effectiveColumnForCard(card))) return;
    const comment = createCardComment({ content, authorId: currentUserId, anonymous });
    if (!comment.content) return;
    await saveBoard({
      ...boardState,
      cards: boardState.cards.map(c => (c.id === cardId ? addCommentToCard(c, comment) : c)),
    });
  }, [boardState, currentUserId, effectiveColumnForCard, isColumnLocked, saveBoard]);

  const editCardComment = useCallback(async (cardId: string, commentId: string, content: string) => {
    if (!boardState) return;
    const card = boardState.cards.find(c => c.id === cardId);
    if (!card || isColumnLocked(effectiveColumnForCard(card))) return;
    const comment = card.comments?.find(c => c.id === commentId);
    if (!comment || !canMutateComment(comment, currentUserId, !!isModerator)) return;
    await saveBoard({
      ...boardState,
      cards: boardState.cards.map(c =>
        c.id === cardId ? updateCardComment(c, commentId, content) : c
      ),
    });
  }, [boardState, currentUserId, effectiveColumnForCard, isColumnLocked, isModerator, saveBoard]);

  const removeCardComment = useCallback(async (cardId: string, commentId: string) => {
    if (!boardState) return;
    const card = boardState.cards.find(c => c.id === cardId);
    if (!card || isColumnLocked(effectiveColumnForCard(card))) return;
    const comment = card.comments?.find(c => c.id === commentId);
    if (!comment || !canMutateComment(comment, currentUserId, !!isModerator)) return;
    await saveBoard({
      ...boardState,
      cards: boardState.cards.map(c =>
        c.id === cardId ? deleteCardComment(c, commentId) : c
      ),
    });
  }, [boardState, currentUserId, effectiveColumnForCard, isColumnLocked, isModerator, saveBoard]);

  const updateOfflineVotes = async (cardId: string, newValue: Record<string, number>) => {
    if (!boardState || !isModerator) return;
    const card = boardState.cards.find(c => c.id === cardId);
    if (card && isColumnLocked(effectiveColumnForCard(card))) return;
    const newCards = boardState.cards.map(c =>
      c.id === cardId ? { ...c, offlineVotes: newValue } : c
    );
    await saveBoard({ ...boardState, cards: newCards });
  };

  const toggleTimelineExpansion = useCallback(async () => {
    if (!boardState) return;
    // The timeline is a pure render mode: expand/collapse only flips the flag.
    // Cards keep their native column/timeFrame and the expanded view derives
    // each card's bucket from `effectiveColumnForCard`, so toggling the view
    // never rewrites persisted placement.
    await saveBoard({ ...boardState, isTimelineExpanded: !boardState.isTimelineExpanded });
  }, [boardState, saveBoard]);

  const toggleTimeSortDirection = useCallback(async () => {
    if (!boardState) return;
    const newDirection: 'nearest' | 'farthest' = boardState.timeSortDirection === 'nearest' ? 'farthest' : 'nearest';
    const newState = { ...boardState, timeSortDirection: newDirection };
    await saveBoard(newState);
  }, [boardState, saveBoard]);

  const startSession = useCallback(async () => {
    if (!boardState) return;
    const newState = { ...boardState, isSessionActive: true, moderatorId: currentUserId };
    await saveBoard(newState);
  }, [boardState, currentUserId, saveBoard]);

  // Drag & Drop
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
    const targetColumnId = effectiveColumnForCard(targetCard);
    if (isColumnLocked(targetColumnId)) return;
    const draggedIds = draggedIdsFromTransfer(e, targetCardId);
    if (!draggedIds.some(id => id !== targetCardId)) return;
    await groupCardsWithAnchor(targetCardId, draggedIds);
  };

  const handleDropOnGroup = async (e: React.DragEvent, groupId: string) => {
    if (!boardState) return;
    setDragOverKey(null);
    if (!isModerator) return;
    const group = (boardState.groups || []).find(g => g.id === groupId);
    if (!group || isColumnLocked(group.columnId)) return;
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
      if (isColumnLocked(targetColumnId)) return;
      await moveGroupToColumnById(groupId, targetColumnId);
      return;
    }

    const cardId = readCardDragId(e.dataTransfer);
    if (!cardId) return;
    const card = boardState.cards.find(c => c.id === cardId);
    if (!card) return;
    if (!isModerator && card.authorId !== currentUserId) return;
    if (isColumnLocked(targetColumnId)) return;

    const draggedIds = draggedIdsForMove(e, cardId);
    const idsToMove = draggedIds.filter(id => boardState.cards.some(c => c.id === id));
    if (idsToMove.length === 0) return;

    const newState = {
      ...boardState,
      // Dropping cards individually detaches them from any group, so a card
      // that a filter exposed outside its group cannot remain a hidden member.
      groups: idsToMove.reduce((groups, id) => removeCardFromGroups(groups, id), boardState.groups || []),
      // In the timeline view a drop changes only the card's time frame, never
      // its native column, so collapsing the view restores its category.
      cards: boardState.cards.map(card => {
        if (!idsToMove.includes(card.id)) return card;
        if (boardState.isTimelineExpanded) {
          const timeFrame = COLUMN_TO_TIMEFRAME[targetColumnId];
          return timeFrame ? { ...card, timeFrame } : card;
        }
        return { ...card, columnId: targetColumnId };
      }),
    };
    await saveBoard(newState);
  };

  function draggedIdsForMove(e: React.DragEvent, cardId: string): string[] {
    if (!isModerator) return [cardId];
    return draggedCardIdsFor(e, cardId);
  }

  // Filter Logic
  const filteredCards = useMemo(() => {
    if (!boardState) return [];
    let cards = [...boardState.cards];

    if (filterState.columns.length > 0) cards = cards.filter(c => filterState.columns.includes(c.columnId));
    if (filterState.userId) {
      if (filterState.userId === 'UNASSIGNED') cards = cards.filter(c => isCardAnonymous(c));
      else cards = cards.filter(c => cardBelongsToUser(c, filterState.userId!));
    }
    if (filterState.minLikes > 0) {
      cards = cards.filter(c => Object.values(c.votes || {}).filter(v => v > 0).length + Object.values(c.offlineVotes || {}).filter(v => v > 0).length >= filterState.minLikes);
    }
    if (filterState.tags.length > 0) {
      cards = cards.filter(c =>
        !(c as DreamCard).timeFrame || filterState.tags.includes((c as DreamCard).timeFrame)
      );
    }
    if (filterState.searchText.trim()) {
      const results = aStarTextSearch(filterState.searchText, cards.map(c => ({ id: c.id, title: c.content })));
      const ids = new Set(results.map(r => r.taskId));
      cards = cards.filter(c => ids.has(c.id));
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

  // Linking Helpers
  const getLinkedCardIds = useCallback((sourceId: string): Set<string> => {
    if (!boardState) return new Set();
    const visited = new Set<string>();
    const toVisit = [sourceId];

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
    visited.delete(sourceId); // Remove self
    return visited;
  }, [boardState]);

  const toggleLinkCards = async (sourceId: string, targetId: string) => {
    if (!boardState) return;
    const card1 = boardState.cards.find(c => c.id === sourceId);
    const card2 = boardState.cards.find(c => c.id === targetId);
    if (!card1 || !card2) return;
    if (isColumnLocked(effectiveColumnForCard(card1)) || isColumnLocked(effectiveColumnForCard(card2))) return;

    const card1Links = card1.linkedCardIds || [];
    const card2Links = card2.linkedCardIds || [];
    // Check if linked in EITHER direction to be safe, but usually just check source
    const isLinked = card1Links.includes(targetId);

    const newCards = boardState.cards.map(c => {
      if (c.id === sourceId) {
        return {
          ...c,
          linkedCardIds: isLinked ? card1Links.filter(id => id !== targetId) : [...card1Links, targetId]
        };
      }
      if (c.id === targetId) {
        return {
          ...c,
          linkedCardIds: isLinked ? card2Links.filter(id => id !== sourceId) : [...card2Links, sourceId]
        };
      }
      return c;
    });

    const newState = { ...boardState, cards: newCards };
    await saveBoard(newState);
  };

  // Promotion Helpers
  const openPromoteDialog = (card: DreamCard) => {
    if (isColumnLocked(effectiveColumnForCard(card))) return;
    setCardToPromote(card);
    setPromoteDialogOpen(true);
  };



  // Link Visualization Logic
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

      // Calculate path (simplified logic from FertilizationView)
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
  }, [linkingCardId, boardState, getLinkedCardIds]); // include getLinkedCardIds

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


  const promoteToBacklog = async () => {
    if (cardToPromote && onPromoteToKanban) {
      // Create a new task from the dream card content
      const newTaskId = await createTask(cardToPromote.content, null, currentUserId);
      onPromoteToKanban(newTaskId);
      setPromoteDialogOpen(false);
      setCardToPromote(null);
    }
  };

  if (loading) return <div>{t('common.loading')}</div>;
  if (!boardState) return <div>{t('dream.errorLoadingBoard')}</div>;

  // Base card order specific to DreamView. Vote-score and pin ordering are
  // owned by `buildColumnItems` so the rule has a single implementation; here
  // we only apply the time-frame pre-sort that has no shared equivalent.
  const getSortedCardsForColumn = (columnId: string) => {
    // Group membership and the timeline mapping are resolved by
    // `effectiveColumnForCard`, so the same rule drives rendering, dragging
    // and the column-scoped vote budget.
    const cardsInColumn: DreamCard[] = filteredCards.filter(
      c => effectiveColumnForCard(c) === columnId
    );

    // In collapsed mode the Dreams column is ordered by time frame.
    if (!boardState.isTimelineExpanded && columnId === 'dreams') {
      cardsInColumn.sort((a, b) => {
        const orderA = TIME_FRAME_ORDER[a.timeFrame];
        const orderB = TIME_FRAME_ORDER[b.timeFrame];
        return boardState.timeSortDirection === 'nearest' ? orderA - orderB : orderB - orderA;
      });
    }

    return cardsInColumn;
  };


  if (!boardState?.isSessionActive) {
    return (
      <div className="flex flex-col items-center justify-center h-full space-y-4">
        <h2 className="text-2xl font-bold">{t('dream.title')}</h2>
        <p className="text-muted-foreground">{t('dream.noModerator')}</p>
        <Button onClick={startSession}>{t('dream.startSession')}</Button>
      </div>
    );
  }

  return (
    <div className="h-full w-full">
        <BoardLayout>
          {/* Dialogs */}
          <Dialog open={promoteDialogOpen} onOpenChange={setPromoteDialogOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t('dream.promote.title')}</DialogTitle>
                <DialogDescription>
                  {t('dream.promote.description')}
                </DialogDescription>
              </DialogHeader>
              <div className="flex justify-end space-x-2">
                <Button variant="outline" onClick={() => setPromoteDialogOpen(false)}>{t('common.cancel')}</Button>
                <Button onClick={promoteToBacklog}>{t('dream.promote.confirm')}</Button>
              </div>
            </DialogContent>
          </Dialog>

          {/* Points Config Dialog */}
          <Dialog open={pointsConfigColumnId !== null} onOpenChange={(open) => !open && setPointsConfigColumnId(null)}>
            <DialogContent className="sm:max-w-sm">
              <DialogHeader><DialogTitle>{t('dream.pointsConfig.title')}</DialogTitle></DialogHeader>
              <div className="flex items-center gap-4 py-4">
                <Label className="text-right">{t('dream.pointsConfig.maxPoints')}</Label>
                <Input type="number" value={pointsConfigValue} onChange={(e) => setPointsConfigValue(Math.max(1, parseInt(e.target.value) || 0))} className="col-span-3" />
              </div>
              <Button onClick={confirmColumnPointsConfig}>{t('dream.pointsConfig.start')}</Button>
            </DialogContent>
          </Dialog>

          {/* MJ Labels Config Dialog */}
          <Dialog open={mjConfigColumnId !== null} onOpenChange={(open) => !open && setMjConfigColumnId(null)}>
            <DialogContent className="sm:max-w-md">
              <DialogHeader><DialogTitle>{t('dream.mjConfig.title')}</DialogTitle></DialogHeader>
              <div className="space-y-3 py-2">
                {MJ_SCALE.map(grade => (
                  <div key={grade.value} className="flex items-center gap-3">
                    <span className={`flex items-center justify-center w-6 h-6 rounded ${grade.color} text-[10px]`}>{grade.icon}</span>
                    <Input
                      value={mjLabelInputs[grade.value] ?? mjGradeLabel(t, grade.value)}
                      onChange={(e) => setMjLabelInputs(prev => ({ ...prev, [grade.value]: e.target.value }))}
                      className="flex-1"
                      placeholder={t('dream.mjConfig.labelPlaceholder', { n: grade.value })}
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
              }}>{t('dream.mjConfig.saveAndStart')}</Button>
            </DialogContent>
          </Dialog>

          <BoardHeader
            title={t('dream.title')}
            focusModeRightExtra={focusModeHeaderContent}
            titleContent={
            boardState?.votingMode === 'POINTS' && boardState.votingPhase === 'VOTING' && (
              <div className="text-sm font-normal px-3 py-1 bg-primary/10 rounded-full border border-primary/20 text-primary">
                {t('dream.budget')}: <span className="font-bold">{calculateUserUsedPoints(currentUserId)}</span> / {boardState.maxPointsPerUser || 10} {t('dream.pts')}
              </div>
            )
          }
          filterState={filterState}
          onFilterChange={setFilterState}
          columnOptions={boardState.columns.map(c => ({ label: dreamColumnTitle(t, c), value: c.id }))}
          tagOptions={TIME_FRAME_TAG_OPTIONS.map(o => ({ value: o.value, label: timeFrameLabel(t, o.value as TimeFrame) }))}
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
                      <Square className="mr-2 h-4 w-4" /> {t('dream.timer.stop')}
                    </Button>
                  ) : (
                    <Dialog open={isTimerDialogOpen} onOpenChange={setIsTimerDialogOpen}>
                      <DialogTrigger asChild>
                        <Button variant="outline" size="sm">
                          <Clock className="mr-2 h-4 w-4" /> {t('dream.timer.set')}
                        </Button>
                      </DialogTrigger>
                      <DialogContent className="sm:max-w-md">
                        <DialogHeader>
                          <DialogTitle>{t('dream.timer.dialogTitle')}</DialogTitle>
                          <DialogDescription>{t('dream.timer.dialogDescription')}</DialogDescription>
                        </DialogHeader>
                        <div className="flex justify-center gap-4 py-4">
                          <div className="flex flex-col items-center">
                            <span className="text-sm text-muted-foreground mb-2">{t('dream.timer.minutes')}</span>
                            <div className="flex items-center gap-2">
                              <Input type="number" min={0} max={60} value={timerMinutes} onChange={(e) => setTimerMinutes(Math.min(60, Math.max(0, parseInt(e.target.value) || 0)))} className="w-16 text-center" />
                              <div className="flex flex-col">
                                <Button variant="secondary" size="icon" className="h-6 w-6" onClick={() => adjustMinutes(-1)}><Minus className="h-3 w-3" /></Button>
                                <Button variant="secondary" size="icon" className="h-6 w-6 mt-1" onClick={() => adjustMinutes(1)}><Plus className="h-3 w-3" /></Button>
                              </div>
                            </div>
                          </div>
                          <div className="flex flex-col items-center">
                            <span className="text-sm text-muted-foreground mb-2">{t('dream.timer.seconds')}</span>
                            <div className="flex items-center gap-2">
                              <Input type="number" min={0} max={59} value={timerSeconds} onChange={(e) => setTimerSeconds(Math.min(59, Math.max(0, parseInt(e.target.value) || 0)))} className="w-16 text-center" />
                              <div className="flex flex-col">
                                <Button variant="secondary" size="icon" className="h-6 w-6" onClick={() => adjustSeconds(-10)}><Minus className="h-3 w-3" /></Button>
                                <Button variant="secondary" size="icon" className="h-6 w-6 mt-1" onClick={() => adjustSeconds(10)}><Plus className="h-3 w-3" /></Button>
                              </div>
                            </div>
                          </div>
                        </div>
                        <Button onClick={startTimerWithDuration} className="w-full">{t('dream.timer.start')}</Button>
                      </DialogContent>
                    </Dialog>
                  )}

                  <Button variant="outline" size="sm" onClick={() => {
                    const newState = { ...boardState, hiddenEdition: !boardState.hiddenEdition };
                    saveBoard(newState);
                  }}>
                    {boardState.hiddenEdition ? <EyeOff className="mr-2 h-4 w-4" /> : <Eye className="mr-2 h-4 w-4" />}
                    {boardState.hiddenEdition ? t('dream.hiddenMode') : t('dream.visibleMode')}
                  </Button>
                  <Button variant="destructive" size="sm" onClick={() => setRestartDialogOpen(true)}>
                    <RotateCcw className="mr-2 h-4 w-4" /> {t('dream.restartSession')}
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => {
                    const newState = { ...boardState, areCursorsVisible: !boardState.areCursorsVisible };
                    saveBoard(newState);
                    // Force dispatch to ensure immediate UI update
                    const event = new CustomEvent('setCursorVisibility', { detail: { visible: newState.areCursorsVisible } });
                    window.dispatchEvent(event);
                  }}>
                    {boardState.areCursorsVisible ? <MousePointer2 className="mr-2 h-4 w-4" /> : <MousePointerClick className="mr-2 h-4 w-4 text-muted-foreground" />}
                    {boardState.areCursorsVisible ? t('dream.hideCursors') : t('dream.showCursors')}
                  </Button>

                  <Button variant={boardState.showAllLinks ? "secondary" : "outline"} size="sm" onClick={() => {
                    const newState = { ...boardState, showAllLinks: !boardState.showAllLinks };
                    saveBoard(newState);
                  }}>
                    {boardState.showAllLinks ? <Unlink className="mr-2 h-4 w-4" /> : <Link className="mr-2 h-4 w-4" />}
                    {boardState.showAllLinks ? t('dream.hideLinks') : t('dream.showLinks')}
                  </Button>

                  <BoardOptions
                    showOfflineVotesPanel={boardState.showOfflineVotesPanel ?? false}
                    onToggleOfflineVotesPanel={(show) => saveBoard({ ...boardState, showOfflineVotesPanel: show })}
                    boardConfig={boardConfig}
                    isModerator={!!isModerator}
                    onPrint={(options) => {
                      if (!boardState) return;
                      const usersById = Object.fromEntries(users.map(u => [u.userId, u.username]));
                      const html = buildBoardPrintHtml({
                        boardType: 'dream',
                        title: t('dream.title'),
                        columns: boardState.columns.map(col => ({ ...col, title: dreamColumnTitle(t, col) })),
                        cards: boardState.cards,
                        groups: boardState.groups,
                        usersById,
                        isTimelineExpanded: boardState.isTimelineExpanded,
                        includeComments: options.includeComments,
                        includeAuthors: options.includeAuthors,
                      });
                      printBoardHtml(html, t('dream.title'));
                    }}
                  />
                </>
              )}

              <BoardHistoryButton
                boardType="dream"
                currentBoard={boardState}
                isModerator={!!isModerator}
                currentUserId={currentUserId}
                currentUserLabel={currentUserLabel}
                onRestore={handleRestoreBoard}
              />
              <RestartSessionDialog
                open={restartDialogOpen}
                onOpenChange={setRestartDialogOpen}
                boardType="dream"
                currentBoard={boardState}
                scopeCircleId={scopeId}
                currentUserId={currentUserId}
                currentUserLabel={currentUserLabel}
                onRestart={handleRestartSession}
              />

              {!isModerator && boardState.isSessionActive && (
                <div className="flex items-center gap-2 border-l pl-4 ml-2">
                  <div className="px-3 py-1 bg-muted rounded-full text-xs font-semibold">
                    {boardState.votingPhase === 'VOTING' && <span className="text-green-600 flex items-center gap-1"><Play className="h-3 w-3" /> {t('dream.votingOpen')}</span>}
                    {boardState.votingPhase === 'IDLE' && <span className="text-muted-foreground">{t('dream.votingClosed')}</span>}
                    {boardState.votingPhase === 'REVEALED' && <span className="text-blue-600 flex items-center gap-1"><Eye className="h-3 w-3" /> {t('dream.resultsRevealed')}</span>}
                  </div>
                </div>
              )}

              {boardState.moderatorId !== currentUserId && (
                <Button size="sm" variant="outline" onClick={async () => {
                  const confirmed = await confirmDialog({
                    title: t('dream.becomeModerator'),
                    description: t('dream.becomeModeratorConfirm'),
                    confirmLabel: t('dream.becomeModerator'),
                    cancelLabel: t('common.cancel'),
                  });
                  if (confirmed) {
                    const newState = { ...boardState, moderatorId: currentUserId };
                    saveBoard(newState);
                  }
                }}>{t('dream.becomeModerator')}</Button>
              )}
            </>
          }
          customControls={
            <>
              {isModerator && (
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium mr-1">{t('dream.votingLabel')}</span>
                  <Select value={boardState.votingMode} onValueChange={(val: VotingMode) => saveBoard({ ...boardState!, votingMode: val, votingPhase: 'IDLE' as VotingPhase })} disabled={boardState.votingPhase !== 'IDLE'}>
                    <SelectTrigger className="w-[180px] h-8"><SelectValue placeholder={t('dream.mode')} /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="THUMBS_UP">{votingModeLabel(t, 'THUMBS_UP')}</SelectItem>
                      <SelectItem value="THUMBS_UD_NEUTRAL">{votingModeLabel(t, 'THUMBS_UD_NEUTRAL')}</SelectItem>
                      <SelectItem value="POINTS">{votingModeLabel(t, 'POINTS')}</SelectItem>
                      <SelectItem value="MAJORITY_JUDGMENT">{votingModeLabel(t, 'MAJORITY_JUDGMENT')}</SelectItem>
                    </SelectContent>
                  </Select>
                  <Button size="sm" variant="outline" onClick={() => saveBoard({ ...boardState!, votingPhase: 'REVEALED' as VotingPhase })}><Eye className="h-3 w-3 mr-1" /> {t('dream.revealAll')}</Button>
                  <Button size="sm" variant="outline" className="text-destructive border-destructive/50 hover:bg-destructive/10" onClick={resetVotes}><Trash2 className="h-3 w-3 mr-1" /> {t('dream.resetAllVotes')}</Button>
                </div>
              )}
              
            </>
          }
        />

        {/* Linking mode banner */}
        {linkingCardId && (
          <div className="bg-blue-100 dark:bg-blue-900/30 border border-blue-300 dark:border-blue-700 rounded-lg p-3 flex items-center justify-between mb-2 mx-4">
            <div className="flex items-center gap-2">
              <Link className="h-4 w-4 text-blue-600" />
              <span className="text-sm font-medium text-blue-800 dark:text-blue-200">
                {t('dream.linkingMode')}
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
        )}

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
            // Determine width class
            // Determine width class
            let widthClass = "min-w-[300px] w-1/5";
            if (boardState.isTimelineExpanded) {
              widthClass = "min-w-[300px] w-1/5"; // All equal in expanded
            }

            // Header action for Dreams column (Timeline toggle)
            let headerActions = null;
            if (column.id === 'dreams') {
              headerActions = (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  onClick={toggleTimelineExpansion}
                  title={boardState.isTimelineExpanded ? t('dream.collapseTimeline') : t('dream.expandTimeline')}
                >
                  {boardState.isTimelineExpanded ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
                </Button>
              );
            }

            // When timeline is expanded, change column titles to time frame labels, unlock them, and set generic color
            const displayColumn = boardState.isTimelineExpanded && COLUMN_TO_TIMEFRAME[column.id]
              ? {
                ...column,
                 title: timeFrameLabel(t, COLUMN_TO_TIMEFRAME[column.id]),
                isLocked: false,
                color: '#FFFFFF'
              }
              : { ...column, title: dreamColumnTitle(t, column) };

            const colMode = getColumnVotingMode(column.id);
            const colPhase = getColumnVotingPhase(column.id);
            const colMaxPoints = column.maxPointsPerUser ?? boardState.maxPointsPerUser;
            const colPointsUsed = calculateColumnUserUsedPoints(column.id, currentUserId);
            const sortedColumnCards = getSortedCardsForColumn(column.id);
            const activeSort = columnSortOrder[column.id];
            const itemSortComparator = activeSort && activeSort !== 'none'
              ? createVoteScoreComparator(
                  (card: DreamCard) => calculateCardVoteScore(card, column.id),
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

            const renderCardView = (card: DreamCard, inGroup = false) => {
              return (
                <CardView
                  card={card}
                  onOfflineVotesChange={updateOfflineVotes}
                  showOfflineVotesPanel={boardState.showOfflineVotesPanel ?? false}
                  tags={(!boardState.isTimelineExpanded && card.columnId === 'dreams') ? [{
                    label: timeFrameLabel(t, card.timeFrame),
                    className: (() => {
                      const colId = TIMEFRAME_TO_COLUMN[card.timeFrame];
                      if (colId === 'dreams') return "bg-white text-black border border-gray-200";
                      if (colId === 'strengths') return "bg-yellow-400 text-black";
                      if (colId === 'threats') return "bg-black text-white";
                      if (colId === 'levers') return "bg-green-400 text-black";
                      if (colId === 'priorities') return "bg-blue-400 text-white";
                      return "bg-secondary text-secondary-foreground";
                    })(),
                    icon: <Clock className="h-3 w-3" />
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
                  isSelected={!inGroup && selectedCardIdSet.has(card.id)}
                  selectedCardCount={inGroup ? 0 : selectedCardIds.length}
                  onToggleSelect={inGroup ? undefined : () => toggleCardSelection(card.id)}
                  onGroupHere={inGroup ? undefined : () => groupHereFromCard(card.id)}
                  onDragStart={(e) => handleDragStart(e, card.id)}
                  isDraggable={(!!isModerator || card.authorId === currentUserId) && !displayColumn.isLocked && !linkingCardId && !inGroup}
                  onDropOnCard={inGroup ? undefined : (e) => handleDropOnCard(e, card.id)}
                  onDragEnterCard={() => setDragOverKey(`card-${card.id}`)}
                  onDragLeaveCard={() => setDragOverKey(prev => (prev === `card-${card.id}` ? null : prev))}
                  isDropTarget={!inGroup && dragOverKey === `card-${card.id}`}
                  isLocked={displayColumn.isLocked}
                  boardType="dream"
                  onAddComment={(content, anonymous) => addCardComment(card.id, content, anonymous)}
                  onUpdateComment={(commentId, content) => editCardComment(card.id, commentId, content)}
                  onDeleteComment={(commentId) => removeCardComment(card.id, commentId)}
                  columnMaxScore={colMaxScore}
                  mjLabels={column.mjLabels}
                />
              );
            };

            return (
              <BoardColumn
                key={column.id}
                column={displayColumn}
                cards={sortedColumnCards}
                cardCount={columnItems.length}
                renderCardList={() => columnItems.map(item =>
                  item.kind === 'group' ? (
                    <CardGroupView
                      key={item.key}
                      group={item.group}
                      cards={item.cards}
                      columnColor={displayColumn.color}
                      isModerator={!!isModerator}
                      isDraggable={!!isModerator && !displayColumn.isLocked}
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
                onAddCard={(content, anonymous) => addCard(content, anonymous)}
                isModerator={!!isModerator}
                onToggleLock={boardState.isTimelineExpanded && COLUMN_TO_TIMEFRAME[column.id] ? undefined : () => toggleLock(column.id)}
                onDragOver={handleDragOver}
                onDrop={(e) => handleDrop(e, column.id)}
                headerActions={headerActions}
                sortOrder={columnSortOrder[column.id]}
                onToggleSort={() => toggleColumnSort(column.id)}
                onChangeColor={boardState.isTimelineExpanded ? undefined : async (color) => {
                  const newColumns = boardState.columns.map(c => c.id === column.id ? { ...c, color } : c);
                  const newState = { ...boardState, columns: newColumns };
                  await saveBoard(newState);
                }}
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
                onTitleDoubleClick={boardState.isTimelineExpanded ? undefined : () => {
                  setEditingColumnId(column.id);
                  setEditingColumnTitle(column.title);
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
                        {t('dream.budget')}: {colPointsUsed}/{colMaxPoints || 10} {t('dream.pts')}
                      </span>
                    )}
                    {colPhase === 'IDLE' && (
                      <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => startColumnVoting(column.id)}><Play className="h-3 w-3 mr-1" /> {t('dream.vote')}</Button>
                    )}
                    {colPhase === 'VOTING' && (
                      <Button size="sm" variant="secondary" className="h-6 px-2 text-xs" onClick={() => setColumnVotingPhase(column.id, 'IDLE')}><Square className="h-3 w-3 mr-1" /> {t('dream.stop')}</Button>
                    )}
                    {colPhase !== 'REVEALED' && (
                      <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => setColumnVotingPhase(column.id, 'REVEALED')}><Eye className="h-3 w-3 mr-1" /> {t('dream.reveal')}</Button>
                    )}
                    {colPhase === 'REVEALED' && (
                      <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => setColumnVotingPhase(column.id, 'IDLE')}><RotateCcw className="h-3 w-3 mr-1" /> {t('dream.revote')}</Button>
                    )}
                    <Button size="sm" variant="outline" className="h-6 px-2 text-xs text-destructive border-destructive/50 hover:bg-destructive/10" onClick={() => resetColumnVotes(column.id)}><Trash2 className="h-3 w-3 mr-1" /> {t('dream.reset')}</Button>
                    <Select value={colMode} onValueChange={(val: VotingMode) => setColumnVotingMode(column.id, val)} disabled={colPhase !== 'IDLE'}>
                      <SelectTrigger className="w-[100px] h-6 text-xs px-1"><SelectValue placeholder={t('dream.mode')} /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="THUMBS_UP">{votingModeLabel(t, 'THUMBS_UP')}</SelectItem>
                        <SelectItem value="THUMBS_UD_NEUTRAL">{t('dream.upDown')}</SelectItem>
                        <SelectItem value="POINTS">{t('dream.points')}</SelectItem>
                        <SelectItem value="MAJORITY_JUDGMENT">{t('dream.mj')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                ) : (
                  <div className="flex items-center gap-1">
                    <span className="text-xs text-muted-foreground">{votingModeLabel(t, colMode)}</span>
                    {colPhase === 'VOTING' && <span className="text-[10px] text-green-600 flex items-center gap-0.5"><Play className="h-2.5 w-2.5" />{t('dream.open')}</span>}
                    {colPhase === 'REVEALED' && <span className="text-[10px] text-blue-600 flex items-center gap-0.5"><Eye className="h-2.5 w-2.5" />{t('dream.revealed')}</span>}
                    {colPhase === 'IDLE' && <span className="text-[10px] text-muted-foreground">{t('dream.closed')}</span>}
                  </div>
                )}
              />
            );
          })}
        </div>
      </BoardLayout >
    </div >
  );
};