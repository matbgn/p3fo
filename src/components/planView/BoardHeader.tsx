import React, { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MultiSelect } from '@/components/ui/multi-select';
import { UserFilterSelector } from '@/components/UserFilterSelector';
import { ChevronDown, ChevronRight, Search, X } from 'lucide-react';
import { useFocusMode } from '@/hooks/useFocusMode';
import { FocusModeBar } from './FocusModeBar';

export interface FilterState {
    searchText: string;
    userId: string | null;
    columns: string[];
    minLikes: number;
    tags: string[];
}

export interface ColumnOption {
    value: string;
    label: string;
}

export interface TagOption {
    value: string;
    label: string;
    className?: string;
}

const countActiveFilters = (filterState: FilterState) =>
    (filterState.searchText.trim() !== '' ? 1 : 0) +
    (filterState.userId !== null ? 1 : 0) +
    (filterState.columns.length > 0 ? 1 : 0) +
    (filterState.minLikes > 0 ? 1 : 0) +
    (filterState.tags.length > 0 ? 1 : 0);

interface FilterPanelProps {
    filterState: FilterState;
    onFilterChange: (newState: FilterState) => void;
    columnOptions: ColumnOption[];
    tagOptions?: TagOption[];
    className?: string;
}

const FilterPanel: React.FC<FilterPanelProps> = ({
    filterState,
    onFilterChange,
    columnOptions,
    tagOptions,
    className = '',
}) => {
    const { t } = useTranslation();
    const id = useId();
    const searchId = `${id}-search`;
    const minLikesId = `${id}-min-likes`;
    const hasActiveFilters = countActiveFilters(filterState) > 0;

    const updateFilter = (key: keyof FilterState, value: FilterState[keyof FilterState]) => {
        onFilterChange({ ...filterState, [key]: value });
    };

    const clearFilters = () => {
        onFilterChange({
            searchText: '',
            userId: null,
            columns: [],
            minLikes: 0,
            tags: [],
        });
    };

    return (
        <div className={`flex flex-wrap items-center gap-x-4 gap-y-3 ${className}`}>
            <div className="flex items-center gap-2">
                <Label htmlFor={searchId} className="whitespace-nowrap">{t('board.search')}</Label>
                <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        id={searchId}
                        placeholder={t('board.searchPlaceholder')}
                        value={filterState.searchText}
                        onChange={(e) => updateFilter('searchText', e.target.value)}
                        className="h-9 w-44 pl-8"
                    />
                </div>
            </div>

            <div className="hidden h-6 border-l border-border md:block" aria-hidden="true" />

            <div className="flex items-center gap-2">
                <UserFilterSelector
                    className="w-44"
                    selectedUserId={filterState.userId}
                    onUserChange={(id) => updateFilter('userId', id)}
                />
            </div>

            <div className="hidden h-6 border-l border-border md:block" aria-hidden="true" />

            <div className="flex items-center gap-2">
                <Label className="whitespace-nowrap">{t('board.column')}</Label>
                <MultiSelect
                    options={columnOptions}
                    selected={filterState.columns}
                    onChange={(cols) => updateFilter('columns', cols)}
                    placeholder={t('board.columnPlaceholder')}
                    className="w-44"
                />
            </div>

            <div className="hidden h-6 border-l border-border md:block" aria-hidden="true" />

            <div className="flex items-center gap-2">
                <Label htmlFor={minLikesId} className="whitespace-nowrap">{t('board.minLikes')}</Label>
                <Input
                    id={minLikesId}
                    type="number"
                    min={0}
                    value={filterState.minLikes}
                    onChange={(e) => updateFilter('minLikes', Math.max(0, parseInt(e.target.value) || 0))}
                    className="h-9 w-16"
                />
            </div>

            {tagOptions && tagOptions.length > 0 && (
                <>
                    <div className="hidden h-6 border-l border-border md:block" aria-hidden="true" />
                    <div className="flex items-center gap-2">
                        <Label className="whitespace-nowrap">{t('board.tags')}</Label>
                        <MultiSelect
                            options={tagOptions}
                            selected={filterState.tags}
                            onChange={(tags) => updateFilter('tags', tags)}
                            placeholder={t('board.tagsPlaceholder')}
                            className="w-44"
                        />
                    </div>
                </>
            )}

            {hasActiveFilters && (
                <>
                    <div className="hidden h-6 border-l border-border md:block" aria-hidden="true" />
                    <Button variant="outline" size="sm" className="h-9" onClick={clearFilters}>
                        <X className="mr-2 h-4 w-4" />
                        {t('board.clearFilters')}
                    </Button>
                </>
            )}
        </div>
    );
};

interface BoardHeaderProps {
    title?: string;
    titleContent?: React.ReactNode; // Extra content in title (e.g. Budget)
    hideTitle?: boolean; // When an outer shell already renders the title
    filterState: FilterState;
    onFilterChange: (newState: FilterState) => void;
    columnOptions: ColumnOption[];
    tagOptions?: TagOption[];
    sessionControls?: React.ReactNode;
    customControls?: React.ReactNode; // e.g., Moderator controls
    focusModeLeftContent?: React.ReactNode; // Extra content on the left of focus mode bar (next to title)
    focusModeRightExtra?: React.ReactNode; // Extra content on the right of focus mode bar (before Filters)
}

export const BoardHeader: React.FC<BoardHeaderProps> = ({
    title = '',
    titleContent,
    hideTitle = false,
    filterState,
    onFilterChange,
    columnOptions,
    tagOptions,
    sessionControls,
    customControls,
    focusModeLeftContent,
    focusModeRightExtra,
}) => {
    const { t } = useTranslation();
    const filterPanelId = useId();
    const [isFiltersCollapsed, setIsFiltersCollapsed] = useState(true);
    const [isModeratorControlsOpen, setIsModeratorControlsOpen] = useState(false);
    const { isFocusMode } = useFocusMode();

    // Collapse filters by default when entering focus mode
    React.useEffect(() => {
        if (isFocusMode) {
            setIsFiltersCollapsed(true);
            setIsModeratorControlsOpen(false);
        }
    }, [isFocusMode]);

    const activeFilterCount = countActiveFilters(filterState);

    if (isFocusMode) {
        const filterDropdown = (
            <FilterPanel
                filterState={filterState}
                onFilterChange={onFilterChange}
                columnOptions={columnOptions}
                tagOptions={tagOptions}
            />
        );
        const moderatorDropdown = (
            <>
                {sessionControls}
                {customControls}
            </>
        );
        return (
            <FocusModeBar
                title={title}
                leftContent={<>{titleContent}{focusModeLeftContent}</>}
                rightContent={focusModeRightExtra}
                hasActiveFilters={activeFilterCount > 0}
                filterDropdownContent={filterDropdown}
                moderatorDropdownContent={(sessionControls || customControls) ? moderatorDropdown : undefined}
            />
        );
    }

    const showTitle = !hideTitle && !!title;
    const showTopRow = showTitle || !!titleContent || !!sessionControls;

    return (
        <div className="flex flex-col gap-3">
            {showTopRow && (
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        {showTitle && (
                            <h1 className="truncate text-xl font-semibold tracking-tight">{title}</h1>
                        )}
                        {titleContent}
                    </div>
                    {sessionControls && (
                        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
                            {sessionControls}
                        </div>
                    )}
                </div>
            )}

            {/* Filters toggle (left) + custom controls (right) row */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="-ml-2 h-8 gap-1.5 px-2 text-sm font-medium text-muted-foreground hover:text-foreground"
                    onClick={() => setIsFiltersCollapsed((collapsed) => !collapsed)}
                    aria-expanded={!isFiltersCollapsed}
                    aria-controls={filterPanelId}
                >
                    {isFiltersCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                    {t('board.filtersAndControls')}
                    {activeFilterCount > 0 && (
                        <span className="ml-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none tabular-nums text-primary-foreground">
                            {activeFilterCount}
                        </span>
                    )}
                </Button>
                {customControls && (
                    <div className="flex flex-wrap items-center gap-2">
                        {customControls}
                    </div>
                )}
            </div>

            {/* Collapsible Filter Panel */}
            {!isFiltersCollapsed && (
                <div
                    id={filterPanelId}
                    className="rounded-lg border bg-muted/20 p-3 animate-in fade-in slide-in-from-top-2"
                >
                    <FilterPanel
                        filterState={filterState}
                        onFilterChange={onFilterChange}
                        columnOptions={columnOptions}
                        tagOptions={tagOptions}
                    />
                </div>
            )}
        </div>
    );
};
