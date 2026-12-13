import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import {
  SPRINT_AUTO_CHECKS,
  SPRINT_CHECKLIST,
  type SprintCurationReport,
} from '@/lib/sprint-types';
import { cn } from '@/lib/utils';

interface SprintCurationPanelProps {
  report: SprintCurationReport;
  checklist: Record<string, boolean>;
  onChecklistChange?: (id: string, checked: boolean) => void;
  readOnly?: boolean;
  className?: string;
}

// Derive the groups from the checklist definition order so a group added to
// `ChecklistItem` and `SPRINT_CHECKLIST` cannot be silently omitted here.
const CHECKLIST_GROUPS = Array.from(
  new Set(SPRINT_CHECKLIST.map((item) => item.group)),
);

export function SprintCurationPanel({
  report,
  checklist,
  onChecklistChange,
  readOnly = false,
  className,
}: SprintCurationPanelProps) {
  const { t } = useTranslation();
  const checksById = new Map(report.checks.map((check) => [check.id, check]));
  const issueCount = report.checks.filter((check) => check.count > 0).length;
  const manualDone = SPRINT_CHECKLIST.filter((item) => checklist[item.id]).length;
  const manualPct = SPRINT_CHECKLIST.length > 0
    ? (manualDone / SPRINT_CHECKLIST.length) * 100
    : 0;

  return (
    <div className={cn('min-w-0 rounded-lg bg-muted/40 p-4', className)}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">
            {t('sprint.curation.dataHealth.title', 'Data health')}
          </h3>
          <p className="text-[11px] text-muted-foreground">
            {t(
              'sprint.curation.dataHealth.help',
              'Computed from task state, live and in snapshots.',
            )}
          </p>
        </div>
        <span
          className={cn(
            'shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium',
            issueCount === 0
              ? 'bg-emerald-600/10 text-emerald-700 dark:text-emerald-300'
              : 'bg-amber-600/10 text-amber-700 dark:text-amber-300',
          )}
        >
          {issueCount === 0
            ? t('sprint.curation.dataHealth.clear', 'All clear')
            : t('sprint.curation.dataHealth.issues', '{{count}} to review', {
                count: issueCount,
              })}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md bg-background/60 px-3 py-2 text-xs">
        <span className="text-muted-foreground">
          {t('sprint.curation.dataHealth.doneInSprint', 'Done in this sprint')}
        </span>
        <span className="font-semibold tabular-nums">
          {report.doneInSprint} · {report.donePointsInSprint} {t('task.pts', 'pts')}
        </span>
      </div>
      <div className="mt-1 text-[11px] text-muted-foreground">
        {t('sprint.curation.dataHealth.doneInWindow', '{{count}} completed in the sprint window', {
          count: report.doneInWindow,
        })}
      </div>

      <div className="mt-3 space-y-1.5">
        {SPRINT_AUTO_CHECKS.map((definition) => {
          const check = checksById.get(definition.id);
          const count = check?.count ?? 0;
          const clear = count === 0;
          return (
            <div key={definition.id} className="rounded-md bg-background/60 p-2">
              <div className="flex items-start gap-2">
                {clear ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-medium leading-snug">
                      {t(
                        `sprint.curation.auto.${definition.id}.label`,
                        definition.label,
                      )}
                    </span>
                    <span
                      className={cn(
                        'shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums',
                        clear
                          ? 'bg-emerald-600/10 text-emerald-700 dark:text-emerald-300'
                          : 'bg-amber-600/10 text-amber-700 dark:text-amber-300',
                      )}
                    >
                      {count}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                    {t(
                      `sprint.curation.auto.${definition.id}.hint`,
                      definition.hint,
                    )}
                  </p>
                  {!clear && check && check.samples.length > 0 && (
                    <p
                      className="mt-1 truncate text-[11px] text-muted-foreground"
                      title={check.samples.map((sample) => sample.title).join(' · ')}
                    >
                      {check.samples.map((sample) => sample.title).join(' · ')}
                      {count > check.samples.length
                        ? ` · +${count - check.samples.length}`
                        : ''}
                    </p>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-4 border-t pt-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">
              {t('sprint.curation.manual.title', 'Curation checklist')}
            </h3>
            <p className="text-[11px] text-muted-foreground">
              {t(
                'sprint.curation.manual.help',
                'General checks that still need a person.',
              )}
            </p>
          </div>
          <span className="shrink-0 text-xs text-muted-foreground">
            {manualDone}/{SPRINT_CHECKLIST.length}
          </span>
        </div>
        <div
          className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-background/60"
          aria-hidden="true"
        >
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-200"
            style={{ width: `${manualPct}%` }}
          />
        </div>
        <div className="mt-3 space-y-2">
          {CHECKLIST_GROUPS.map((group) => {
            const items = SPRINT_CHECKLIST.filter((item) => item.group === group);
            if (items.length === 0) return null;
            return (
              <div key={group}>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {t(`sprint.checklist.group.${group}`, group)}
                </div>
                <div className="space-y-1">
                  {items.map((item) => {
                    const checked = Boolean(checklist[item.id]);
                    return (
                      <label
                        key={item.id}
                        className="flex items-start gap-2 rounded-md px-1 py-1 text-xs hover:bg-background/60"
                      >
                        <Checkbox
                          className="mt-0.5"
                          checked={checked}
                          disabled={readOnly}
                          onCheckedChange={(next) =>
                            onChecklistChange?.(item.id, Boolean(next))
                          }
                        />
                        <span
                          className={checked ? 'text-muted-foreground line-through' : ''}
                        >
                          {t(`sprint.checklist.${item.id}`, item.label)}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
