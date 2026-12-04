import React, { useEffect } from "react";
import { useTranslation } from 'react-i18next';
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MultiSelect } from "@/components/ui/multi-select";
import { TriageStatus, Category } from "@/hooks/useTasks";
import { useWorkspaceTaxonomy } from "@/hooks/useWorkspaceTaxonomy";
import { saveFiltersToSessionStorage, clearFiltersFromSessionStorage } from "@/lib/filter-storage";
import { getDefaultFilters } from "@/lib/filter-merge";
import { UserFilterSelector } from "@/components/UserFilterSelector";
import { RoleFilterSelector } from "@/components/RoleFilterSelector";
import { CircleFilterSelector } from "@/components/CircleFilterSelector";

export type Filters = {
  showUrgent: boolean;
  showImpact: boolean;
  showMajorIncident: boolean;
  showSprintTarget: boolean;
  status: TriageStatus[];
  showDone?: boolean;
  searchText?: string;
  difficulty: number[];
  category: Category[];
  selectedUserId?: string | null; // For multi-user filtering
  roleId?: string | null; // Tasks linked to this role
  circleId?: string | null; // Tasks linked to roles inside this circle subtree
  projectIds?: string[]; // Top-level task (project) filter, used by Timetable
};

interface FilterControlsProps {
  filters: Filters;
  setFilters: React.Dispatch<React.SetStateAction<Filters>>;
  includeDoneFilter?: boolean;
  defaultFilters?: Partial<Filters>;
}

export const FilterControls: React.FC<FilterControlsProps> = ({
  filters,
  setFilters,
  includeDoneFilter,
  defaultFilters
}) => {
  const { t } = useTranslation();
  const { options: categoryOptions } = useWorkspaceTaxonomy();
  // Update state and persist to session storage
  const updateAndPersistFilters = (newFilters: Filters) => {
    setFilters(newFilters);
    saveFiltersToSessionStorage(newFilters);
  };

  const getResetFilters = (): Filters => {
    // Start with base defaults (includes selectedUserId: null)
    const baseResetFilters = getDefaultFilters();

    // If defaultFilters is provided, use it to override the base reset filters
    if (defaultFilters) {
      return {
        ...baseResetFilters,
        ...defaultFilters,
        // Ensure difficulty and category are always arrays
        difficulty: defaultFilters.difficulty || [],
        category: defaultFilters.category || []
      };
    }

    return baseResetFilters;
  };

  const handleClearFilters = () => {
    const resetFilters = getResetFilters();
    updateAndPersistFilters(resetFilters);
    clearFiltersFromSessionStorage();
  };

  return (
    <React.Fragment>
      <div className="flex items-center space-x-2">
        <Input
          type="text"
          placeholder={t('filters.searchPlaceholder')}
          value={filters.searchText || ""}
          onChange={(e) => updateAndPersistFilters({ ...filters, searchText: e.target.value })}
          className="w-40"
        />
      </div>

      <UserFilterSelector
        selectedUserId={filters.selectedUserId}
        onUserChange={(userId) => updateAndPersistFilters({ ...filters, selectedUserId: userId })}
      />

      <RoleFilterSelector
        selectedRoleId={filters.roleId}
        onRoleChange={(roleId) => updateAndPersistFilters({ ...filters, roleId })}
      />

      <CircleFilterSelector
        selectedCircleId={filters.circleId}
        onCircleChange={(circleId) => updateAndPersistFilters({ ...filters, circleId })}
      />

      <div className="flex items-center space-x-2">
        <Checkbox
          id="show-urgent"
          checked={filters.showUrgent}
          onCheckedChange={(checked) => updateAndPersistFilters({ ...filters, showUrgent: !!checked })}
        />
        <Label htmlFor="show-urgent">{t('filters.urgent')}</Label>
      </div>

      <div className="flex items-center space-x-2">
        <Checkbox
          id="show-impact"
          checked={filters.showImpact}
          onCheckedChange={(checked) => updateAndPersistFilters({ ...filters, showImpact: !!checked })}
        />
        <Label htmlFor="show-impact">{t('filters.highImpact')}</Label>
      </div>

      <div className="flex items-center space-x-2">
        <Checkbox
          id="show-major-incident"
          checked={filters.showMajorIncident}
          onCheckedChange={(checked) => updateAndPersistFilters({ ...filters, showMajorIncident: !!checked })}
        />
        <Label htmlFor="show-major-incident">{t('filters.incidentOnDelivery')}</Label>
      </div>

      <div className="flex items-center space-x-2">
        <Checkbox
          id="show-sprint-target"
          checked={filters.showSprintTarget}
          onCheckedChange={(checked) => updateAndPersistFilters({ ...filters, showSprintTarget: !!checked })}
        />
        <Label htmlFor="show-sprint-target">{t('filters.sprintTarget')}</Label>
      </div>

      <div className="flex items-center space-x-2">
        <Label>{t('filters.status')}</Label>
        <MultiSelect
          options={[
            { value: "Backlog", label: t('status.backlog') },
            { value: "Ready", label: t('status.ready') },
            { value: "WIP", label: t('status.wip') },
            { value: "Blocked", label: t('status.blocked') },
            { value: "Done", label: t('status.done') },
            { value: "Dropped", label: t('status.dropped') },
            { value: "Archived", label: t('status.archived') }
          ]}
          selected={filters.status || []}
          onChange={(selected) => updateAndPersistFilters({ ...filters, status: selected as TriageStatus[] })}
          placeholder={t('filters.statusPlaceholder')}
          className="w-40"
        />
      </div>
      {includeDoneFilter && (
        <div className="flex items-center space-x-2">
          <Checkbox
            id="show-done"
            checked={!!filters.showDone}
            onCheckedChange={(checked) => updateAndPersistFilters({ ...filters, showDone: !!checked })}
          />
          <Label htmlFor="show-done">{t('filters.done')}</Label>
        </div>
      )}
      <div className="flex items-center space-x-2">
        <Label>{t('filters.difficulty')}</Label>
        <MultiSelect
          options={[
            { value: "0.5", label: "0.5" },
            { value: "1", label: "1" },
            { value: "2", label: "2" },
            { value: "3", label: "3" },
            { value: "5", label: "5" },
            { value: "8", label: "8" }
          ]}
          selected={filters.difficulty?.map(String) || []}
          onChange={(selected) => updateAndPersistFilters({ ...filters, difficulty: selected?.map(Number) || [] })}
          placeholder={t('filters.difficultyPlaceholder')}
          className="w-40"
        />
      </div>
      <div className="flex items-center space-x-2">
        <Label>{t('filters.category')}</Label>
        <MultiSelect
          options={[
            { value: "Uncategorized", label: t('filters.uncategorized') },
            ...categoryOptions.map(c => ({ value: c, label: c }))
          ]}
          selected={filters.category || []}
          onChange={(selected) => updateAndPersistFilters({ ...filters, category: (selected as Category[]) || [] })}
          placeholder={t('filters.categoryPlaceholder')}
          className="w-40"
        />
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={handleClearFilters}
      >
        {t('filters.clearAll')}
      </Button>
    </React.Fragment>
  );
};