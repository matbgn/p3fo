import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { Eye, Play, RotateCcw, Square, Trash2 } from 'lucide-react';
import type { VotingMode, VotingPhase } from '@/lib/persistence-types';
import { votingModeLabel } from './constants';

const PHASE_STYLES: Record<VotingPhase, { dot: string; badge: string }> = {
    VOTING: {
        dot: 'bg-emerald-500',
        badge: 'border-emerald-600/25 bg-emerald-50 text-emerald-800 dark:border-emerald-400/30 dark:bg-emerald-950/40 dark:text-emerald-300',
    },
    REVEALED: {
        dot: 'bg-blue-500',
        badge: 'border-blue-600/25 bg-blue-50 text-blue-800 dark:border-blue-400/30 dark:bg-blue-950/40 dark:text-blue-300',
    },
    IDLE: {
        dot: 'bg-muted-foreground/60',
        badge: 'border-border bg-muted/50 text-muted-foreground',
    },
};

interface VotingPhaseBadgeProps {
    phase: VotingPhase;
    label: string;
    compact?: boolean;
    className?: string;
}

export const VotingPhaseBadge: React.FC<VotingPhaseBadgeProps> = ({
    phase,
    label,
    compact = false,
    className = '',
}) => {
    const styles = PHASE_STYLES[phase];
    return (
        <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border font-medium ${compact ? 'px-1.5 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'} ${styles.badge} ${className}`}
        >
            <span className={`h-1.5 w-1.5 rounded-full ${styles.dot}`} aria-hidden="true" />
            {label}
        </span>
    );
};

const DANGER_OUTLINE = 'border-red-200 text-red-700 hover:bg-red-50 hover:text-red-700 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40';

interface ColumnVotingToolbarProps {
    prefix: 'fertilization' | 'dream';
    mode: VotingMode;
    phase: VotingPhase;
    pointsUsed: number;
    maxPoints: number;
    isModerator: boolean;
    onStartVoting?: () => void;
    onStopVoting?: () => void;
    onReveal?: () => void;
    onRevote?: () => void;
    onResetVotes?: () => void;
    onChangeMode?: (mode: VotingMode) => void;
}

export const ColumnVotingToolbar: React.FC<ColumnVotingToolbarProps> = ({
    prefix,
    mode,
    phase,
    pointsUsed,
    maxPoints,
    isModerator,
    onStartVoting,
    onStopVoting,
    onReveal,
    onRevote,
    onResetVotes,
    onChangeMode,
}) => {
    const { t } = useTranslation();

    if (!isModerator) {
        const phaseLabel = phase === 'VOTING'
            ? t(`${prefix}.open`)
            : phase === 'REVEALED'
                ? t(`${prefix}.revealed`)
                : t(`${prefix}.closed`);
        return (
            <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-medium text-muted-foreground">
                    {votingModeLabel(t, mode)}
                </span>
                <VotingPhaseBadge phase={phase} label={phaseLabel} compact />
            </div>
        );
    }

    return (
        <div className="flex flex-wrap items-center gap-1.5">
            <span className="whitespace-nowrap text-xs font-medium text-foreground/80">
                {votingModeLabel(t, mode)}
            </span>
            {mode === 'POINTS' && phase === 'VOTING' && (
                <span className="whitespace-nowrap text-[11px] font-medium tabular-nums text-primary">
                    {t(`${prefix}.budget`)}: {pointsUsed}/{maxPoints || 10} {t(`${prefix}.pts`)}
                </span>
            )}
            {phase === 'IDLE' && onStartVoting && (
                <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={onStartVoting}>
                    <Play className="mr-1 h-3 w-3" /> {t(`${prefix}.vote`)}
                </Button>
            )}
            {phase === 'VOTING' && onStopVoting && (
                <Button size="sm" variant="secondary" className="h-7 px-2 text-xs" onClick={onStopVoting}>
                    <Square className="mr-1 h-3 w-3" /> {t(`${prefix}.stop`)}
                </Button>
            )}
            {phase !== 'REVEALED' && onReveal && (
                <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={onReveal}>
                    <Eye className="mr-1 h-3 w-3" /> {t(`${prefix}.reveal`)}
                </Button>
            )}
            {phase === 'REVEALED' && onRevote && (
                <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={onRevote}>
                    <RotateCcw className="mr-1 h-3 w-3" /> {t(`${prefix}.revote`)}
                </Button>
            )}
            {onResetVotes && (
                <Button size="sm" variant="outline" className={`h-7 px-2 text-xs ${DANGER_OUTLINE}`} onClick={onResetVotes}>
                    <Trash2 className="mr-1 h-3 w-3" /> {t(`${prefix}.reset`)}
                </Button>
            )}
            {onChangeMode && (
                <Select value={mode} onValueChange={(val: VotingMode) => onChangeMode(val)} disabled={phase !== 'IDLE'}>
                    <SelectTrigger className="h-7 w-[104px] px-2 text-xs">
                        <SelectValue placeholder={t(`${prefix}.mode`)} />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="THUMBS_UP">{votingModeLabel(t, 'THUMBS_UP')}</SelectItem>
                        <SelectItem value="THUMBS_UD_NEUTRAL">{t(`${prefix}.upDown`)}</SelectItem>
                        <SelectItem value="POINTS">{t(`${prefix}.points`)}</SelectItem>
                        <SelectItem value="MAJORITY_JUDGMENT">{t(`${prefix}.mj`)}</SelectItem>
                    </SelectContent>
                </Select>
            )}
        </div>
    );
};
