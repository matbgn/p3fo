import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { ChevronDown, ChevronRight, Minimize2 } from 'lucide-react';
import { useFocusMode } from '@/hooks/useFocusMode';

interface FocusModeBarProps {
    title?: string;
    leftContent?: React.ReactNode;
    rightContent?: React.ReactNode;
    hasActiveFilters?: boolean;
    filterDropdownContent?: React.ReactNode;
    moderatorDropdownContent?: React.ReactNode;
}

export const FocusModeBar: React.FC<FocusModeBarProps> = ({
    title = '',
    leftContent,
    rightContent,
    hasActiveFilters = false,
    filterDropdownContent,
    moderatorDropdownContent,
}) => {
    const { t } = useTranslation();
    const [isFiltersOpen, setIsFiltersOpen] = useState(false);
    const [isModeratorOpen, setIsModeratorOpen] = useState(false);
    const { exitFocusMode } = useFocusMode();

    return (
        <div className="shrink-0">
            <div className="flex flex-col gap-2 border-b bg-background px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {title && (
                        <span className="truncate text-sm font-semibold text-muted-foreground">{title}</span>
                    )}
                    {leftContent}
                </div>
                <div className="flex flex-wrap items-center gap-1 sm:shrink-0 sm:justify-end">
                    {rightContent}
                    {filterDropdownContent && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-8 gap-1.5 px-2 text-sm font-medium text-muted-foreground hover:text-foreground"
                            onClick={() => {
                                setIsFiltersOpen((open) => !open);
                                setIsModeratorOpen(false);
                            }}
                            aria-expanded={isFiltersOpen}
                        >
                            {isFiltersOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                            {t('board.filters')}
                            {hasActiveFilters && (
                                <span className="ml-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none tabular-nums text-primary-foreground">
                                    !
                                </span>
                            )}
                        </Button>
                    )}
                    {moderatorDropdownContent && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-8 gap-1.5 px-2 text-sm font-medium text-muted-foreground hover:text-foreground"
                            onClick={() => {
                                setIsModeratorOpen((open) => !open);
                                setIsFiltersOpen(false);
                            }}
                            aria-expanded={isModeratorOpen}
                        >
                            {isModeratorOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                            {t('board.controls')}
                        </Button>
                    )}
                    <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
                        onClick={exitFocusMode}
                        title={t('board.exitFocusTitle')}
                        aria-label={t('board.exitFocusTitle')}
                    >
                        <Minimize2 className="mr-1 h-3 w-3" />
                        {t('board.exitFocus')}
                    </Button>
                </div>
            </div>

            {isFiltersOpen && filterDropdownContent && (
                <div className="relative z-[102] flex flex-wrap items-center gap-4 rounded-b-lg border-x border-b bg-background p-3 shadow-lg animate-in fade-in slide-in-from-top-1">
                    {filterDropdownContent}
                </div>
            )}

            {isModeratorOpen && moderatorDropdownContent && (
                <div className="relative z-[102] flex flex-wrap items-center gap-4 rounded-b-lg border-x border-b bg-background p-3 shadow-lg animate-in fade-in slide-in-from-top-1">
                    {moderatorDropdownContent}
                </div>
            )}
        </div>
    );
};
