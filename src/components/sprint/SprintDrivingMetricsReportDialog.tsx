import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, History, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CompactDrivingMetricSummary, DrivingMetricGrid } from './DrivingMetricGrid';
import { useSettingsContext } from '@/context/SettingsContext';
import { useUsersContext } from '@/context/UsersContext';
import { useUserSettings } from '@/hooks/useUserSettings';
import { toast } from 'sonner';
import { formatSnapshotTimestamp } from '@/lib/board-snapshots';
import type {
  ManualDrivingMetricsReport,
  SprintDrivingMetrics,
  SprintEntity,
  SprintWellbeingAggregate,
} from '@/lib/sprint-types';
import { buildDrivingMetricsGoals, resolveWho5 } from '@/lib/driving-metrics';
import { cn } from '@/lib/utils';

interface ReportRecord {
  key: string;
  kind: 'sprint' | 'manual';
  label: string;
  startDate?: string;
  endDate?: string;
  metrics: SprintDrivingMetrics;
  manual?: ManualDrivingMetricsReport;
  /** Retro/live team aggregate used as the WHO-5 fallback, matching history. */
  wellbeing?: SprintWellbeingAggregate | null;
}

interface ReportDraft {
  id?: string;
  date: string;
  label: string;
  speed: string;
  quality: string;
  effectiveness: string;
  impact: string;
  who5: string;
}

interface SprintDrivingMetricsReportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sprints: SprintEntity[];
  liveMetrics: SprintDrivingMetrics | null;
  liveSprintName?: string;
  liveSprintDates?: string;
}

function sourceLabel(source: SprintDrivingMetrics['source'], t: (key: string, fallback: string) => string): string {
  return source === 'driving-metrics'
    ? t('sprint.report.fromPage', 'Imported report')
    : t('sprint.report.fromApp', 'P3Fo close');
}

/**
 * A manual report's `capturedAt` is stored at UTC midnight of the picked date,
 * so render it with a date-only formatter in UTC. Formatting it as a local
 * timestamp would show the previous day for negative-offset timezones (and a
 * meaningless time of day everywhere).
 */
function formatManualReportDate(iso: string, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeZone: 'UTC',
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

function formatRecordTimestamp(record: ReportRecord, locale: string): string {
  return record.kind === 'manual'
    ? formatManualReportDate(record.metrics.capturedAt, locale)
    : formatSnapshotTimestamp(record.metrics.capturedAt, locale);
}

function who5FallbackFor(
  record: ReportRecord | null | undefined,
): { score: number | null; count: number } | undefined {
  return record?.wellbeing
    ? { score: record.wellbeing.score, count: record.wellbeing.count }
    : undefined;
}

export function SprintDrivingMetricsReportDialog({
  open,
  onOpenChange,
  sprints,
  liveMetrics,
  liveSprintName,
  liveSprintDates,
}: SprintDrivingMetricsReportDialogProps) {
  const { t, i18n } = useTranslation();
  const { settings } = useSettingsContext();
  const { userId, userSettings } = useUserSettings();
  const { updateUser } = useUsersContext();
  const manualReports = userSettings.drivingMetricsReports;
  const [draft, setDraft] = React.useState<ReportDraft | null>(null);
  const [saving, setSaving] = React.useState(false);
  // Only the expanded record renders the full five-card grid; the list itself
  // stays compact so its cost does not grow with every historical sprint.
  const [expandedKey, setExpandedKey] = React.useState<string | null>(null);

  const records = React.useMemo<ReportRecord[]>(() => {
    const sprintRecords: ReportRecord[] = sprints
      .filter((sprint) => sprint.status === 'closed' && sprint.drivingMetrics)
      .map((sprint) => ({
        key: `sprint:${sprint.id}`,
        kind: 'sprint',
        label: sprint.name,
        startDate: sprint.startDate,
        endDate: sprint.endDate,
        metrics: sprint.drivingMetrics!,
        wellbeing: sprint.retro?.wellbeing ?? null,
      }));
    const manualRecords: ReportRecord[] = (manualReports ?? []).map((report) => ({
      key: `manual:${report.id}`,
      kind: 'manual',
      label: report.label ?? report.capturedAt.slice(0, 10),
      metrics: report,
      manual: report,
    }));
    return [...sprintRecords, ...manualRecords].sort((a, b) =>
      b.metrics.capturedAt.localeCompare(a.metrics.capturedAt),
    );
  }, [sprints, manualReports]);

  const latest = records[0] ?? null;
  const latestPrevious = records[1] ?? null;
  const current = liveMetrics ?? latest?.metrics ?? null;
  const currentLabel = liveMetrics
    ? t('sprint.report.current', 'Current (live)')
    : t('sprint.report.latest', 'Latest recorded');
  const currentName = liveMetrics
    ? liveSprintName ?? t('sprint.report.current', 'Current (live)')
    : latest?.label;
  const currentDates = liveMetrics
    ? liveSprintDates
    : latest?.startDate && latest.endDate
      ? `${latest.startDate} → ${latest.endDate}`
      : undefined;
  const comparison = liveMetrics ? latest?.metrics ?? null : latestPrevious?.metrics ?? null;
  const comparisonRecord = liveMetrics ? latest : latestPrevious;

  const startAdd = () =>
    setDraft({
      date: new Date().toISOString().slice(0, 10),
      label: '',
      speed: '',
      quality: '',
      effectiveness: '',
      impact: '',
      who5: '',
    });

  const startEdit = (report: ManualDrivingMetricsReport) =>
    setDraft({
      id: report.id,
      date: report.capturedAt.slice(0, 10),
      label: report.label ?? '',
      speed: String(report.speed),
      quality: String(report.quality),
      effectiveness: report.effectiveness === null ? '' : String(report.effectiveness),
      impact: String(report.impact),
      who5: report.who5 === null ? '' : String(report.who5),
    });

  const saveDraft = async () => {
    if (!draft) return;
    const speed = draft.speed.trim() === '' ? Number.NaN : Number(draft.speed);
    const quality = draft.quality.trim() === '' ? Number.NaN : Number(draft.quality);
    const impact = draft.impact.trim() === '' ? Number.NaN : Number(draft.impact);
    const effectiveness = draft.effectiveness.trim() === '' ? null : Number(draft.effectiveness);
    const who5 = draft.who5.trim() === '' ? null : Number(draft.who5);
    if (
      !draft.date ||
      !Number.isFinite(speed) ||
      !Number.isFinite(quality) ||
      !Number.isFinite(impact) ||
      (effectiveness !== null && !Number.isFinite(effectiveness)) ||
      (who5 !== null && !Number.isFinite(who5))
    ) {
      toast.error(t('sprint.report.invalid', 'Enter a date and valid numbers.'));
      return;
    }

    const id =
      draft.id ??
      (typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `manual-${Date.now()}`);
    // Reuse the single settings → goals mapping so manual reports and
    // close-captured reports cannot disagree when a goal/default changes.
    const goals = buildDrivingMetricsGoals(settings);
    const report: ManualDrivingMetricsReport = {
      id,
      capturedAt: new Date(`${draft.date}T00:00:00.000Z`).toISOString(),
      label: draft.label.trim() || draft.date,
      speed,
      speedGoal: goals.speed,
      quality,
      qualityGoal: goals.quality,
      effectiveness,
      effectivenessGoal: goals.effectiveness,
      impact,
      impactGoal: goals.impact,
      who5,
      source: 'driving-metrics',
    };
    const next = draft.id
      ? (manualReports ?? []).map((entry) => (entry.id === draft.id ? report : entry))
      : [...(manualReports ?? []), report];

    setSaving(true);
    try {
      if (!userId) throw new Error('No current user');
      await updateUser(userId, { drivingMetricsReports: next });
      setDraft(null);
      toast.success(t('sprint.report.saved', 'Driving-metrics report saved'));
    } catch (error) {
      console.error('Error saving driving-metrics report:', error);
      toast.error(t('sprint.report.saveError', 'Could not save the report'));
    } finally {
      setSaving(false);
    }
  };

  const deleteReport = async (id: string) => {
    if (
      typeof window !== 'undefined' &&
      !window.confirm(t('sprint.report.confirmDelete', 'Delete this driving-metrics report?'))
    ) {
      return;
    }
    setSaving(true);
    try {
      if (!userId) throw new Error('No current user');
      await updateUser(userId, {
        drivingMetricsReports: (manualReports ?? []).filter((entry) => entry.id !== id),
      });
      toast.success(t('sprint.report.deleted', 'Driving-metrics report deleted'));
    } catch (error) {
      console.error('Error deleting driving-metrics report:', error);
      toast.error(t('sprint.report.deleteError', 'Could not delete the report'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-6xl overflow-y-auto p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>{t('sprint.report.title', 'Driving metrics report')}</DialogTitle>
          <DialogDescription>
            {t(
              'sprint.report.description',
              'Current month against the last recorded driving-metrics report.',
            )}
          </DialogDescription>
        </DialogHeader>

        {current ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <div className="text-sm font-semibold">{currentLabel}</div>
                <div className="text-[11px] text-muted-foreground">
                  {currentName}
                  {currentDates ? ` · ${currentDates}` : ''}
                </div>
              </div>
              {liveMetrics ? (
                <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
                  {t('sprint.report.live', 'Live')}
                </span>
              ) : (
                <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {t('sprint.report.latest', 'Latest recorded')}
                </span>
              )}
            </div>

            <DrivingMetricGrid
              metrics={current}
              previous={comparison}
              who5Fallback={liveMetrics ? undefined : who5FallbackFor(latest)}
            />

            <div className="flex flex-wrap items-baseline justify-between gap-2 text-[11px] text-muted-foreground">
              <span>
                {comparisonRecord
                  ? t('sprint.report.previous', 'Previous report') +
                    ` · ${comparisonRecord.label}`
                  : t('sprint.report.noPrevious', 'No previous driving-metrics report yet.')}
              </span>
              {comparisonRecord && (
                <span>
                  {t('sprint.report.capturedAt', 'Captured {{date}}', {
                    date: formatRecordTimestamp(comparisonRecord, i18n.language),
                  })}
                </span>
              )}
            </div>

            <p className="rounded-md bg-muted/40 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
              {t(
                'sprint.report.basisNote',
                'Deltas compare reports from the same source; WHO-5 is always comparable.',
              )}
            </p>
          </div>
        ) : (
          <div className="rounded-lg bg-muted/40 p-8 text-center">
            <History className="mx-auto h-6 w-6 text-muted-foreground" />
            <p className="mt-2 text-sm font-medium">
              {t('sprint.report.noRecords', 'No driving-metrics records yet.')}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                'sprint.report.noRecordsHelp',
                'Close a sprint or add a past report to start comparing months.',
              )}
            </p>
          </div>
        )}

        <section className="mt-6">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold">
              {t('sprint.report.recorded', 'Recorded reports')}
            </h4>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1"
              onClick={startAdd}
              disabled={saving}
            >
              <Plus className="h-3.5 w-3.5" />
              {t('sprint.report.addPast', 'Add past report')}
            </Button>
          </div>

          {draft && (
            <div className="mb-3 rounded-lg border bg-card p-3">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                <h5 className="text-xs font-semibold">
                  {draft.id
                    ? t('sprint.report.editPast', 'Edit past report')
                    : t('sprint.report.addPast', 'Add past report')}
                </h5>
                <span className="text-[11px] text-muted-foreground">
                  {t(
                    'sprint.report.manualHint',
                    'Enter the historical metric values.',
                  )}
                </span>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <Label className="space-y-1 text-xs">
                  <span>{t('sprint.report.date', 'Report date')}</span>
                  <Input
                    type="date"
                    value={draft.date}
                    onChange={(event) =>
                      setDraft((previous) =>
                        previous ? { ...previous, date: event.target.value } : previous,
                      )
                    }
                  />
                </Label>
                <Label className="space-y-1 text-xs">
                  <span>{t('sprint.report.label', 'Label')}</span>
                  <Input
                    value={draft.label}
                    placeholder={t('sprint.report.labelPlaceholder', 'e.g. November 2026')}
                    onChange={(event) =>
                      setDraft((previous) =>
                        previous ? { ...previous, label: event.target.value } : previous,
                      )
                    }
                  />
                </Label>
                <Label className="space-y-1 text-xs">
                  <span>{t('sprint.driving.speedShort', 'Speed')}</span>
                  <Input
                    type="number"
                    step="0.01"
                    value={draft.speed}
                    onChange={(event) =>
                      setDraft((previous) =>
                        previous ? { ...previous, speed: event.target.value } : previous,
                      )
                    }
                  />
                </Label>
                <Label className="space-y-1 text-xs">
                  <span>{t('sprint.driving.qualityShort', 'CFR')}</span>
                  <Input
                    type="number"
                    step="0.01"
                    value={draft.quality}
                    onChange={(event) =>
                      setDraft((previous) =>
                        previous ? { ...previous, quality: event.target.value } : previous,
                      )
                    }
                  />
                </Label>
                <Label className="space-y-1 text-xs">
                  <span>{t('sprint.driving.effectivenessShort', 'DXI')}</span>
                  <Input
                    type="number"
                    step="0.01"
                    value={draft.effectiveness}
                    onChange={(event) =>
                      setDraft((previous) =>
                        previous
                          ? { ...previous, effectiveness: event.target.value }
                          : previous,
                      )
                    }
                  />
                </Label>
                <Label className="space-y-1 text-xs">
                  <span>{t('sprint.driving.impactShort', 'Impact')}</span>
                  <Input
                    type="number"
                    step="0.01"
                    value={draft.impact}
                    onChange={(event) =>
                      setDraft((previous) =>
                        previous ? { ...previous, impact: event.target.value } : previous,
                      )
                    }
                  />
                </Label>
                <Label className="space-y-1 text-xs">
                  <span>{t('sprint.driving.who5Short', 'WHO-5')}</span>
                  <Input
                    type="number"
                    step="0.01"
                    value={draft.who5}
                    onChange={(event) =>
                      setDraft((previous) =>
                        previous ? { ...previous, who5: event.target.value } : previous,
                      )
                    }
                  />
                </Label>
              </div>
              <div className="mt-3 flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setDraft(null)}
                  disabled={saving}
                >
                  {t('common.cancel', 'Cancel')}
                </Button>
                <Button type="button" size="sm" onClick={() => void saveDraft()} disabled={saving}>
                  {t('sprint.report.save', 'Save report')}
                </Button>
              </div>
            </div>
          )}

          {records.length === 0 ? (
            <p className="rounded-lg bg-muted/40 p-4 text-xs text-muted-foreground">
              {t('sprint.report.noRecords', 'No driving-metrics records yet.')}
            </p>
          ) : (
            <div className="space-y-3">
              {records.map((record, index) => {
                const previous = records[index + 1]?.metrics ?? null;
                const source = sourceLabel(record.metrics.source, t);
                const expanded = expandedKey === record.key;
                const { score: who5 } = resolveWho5(record.metrics, record.wellbeing);
                return (
                  <div key={record.key} className="rounded-lg bg-muted/40 p-3">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setExpandedKey(expanded ? null : record.key)}
                        aria-expanded={expanded}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <ChevronDown
                            className={cn(
                              'h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform',
                              !expanded && '-rotate-90',
                            )}
                          />
                          <span className="text-xs font-semibold">{record.label}</span>
                          <span
                            className={cn(
                              'rounded-full px-2 py-0.5 text-[9px] font-medium',
                              record.metrics.source === 'driving-metrics'
                                ? 'bg-sky-600/10 text-sky-700 dark:text-sky-300'
                                : 'bg-emerald-600/10 text-emerald-700 dark:text-emerald-300',
                            )}
                          >
                            {source}
                          </span>
                          {record.kind === 'manual' && (
                            <span className="rounded-full bg-muted px-2 py-0.5 text-[9px] font-medium text-muted-foreground">
                              {t('sprint.report.personal', 'Personal')}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[10px] text-muted-foreground">
                          {record.startDate && record.endDate
                            ? `${record.startDate} → ${record.endDate} · `
                            : ''}
                          {formatRecordTimestamp(record, i18n.language)}
                        </div>
                        <CompactDrivingMetricSummary metrics={record.metrics} who5Override={who5} />
                      </button>
                      {record.kind === 'manual' && record.manual && (
                        <div className="flex flex-wrap items-center gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            aria-label={t('sprint.report.editPast', 'Edit past report')}
                            onClick={() => startEdit(record.manual!)}
                            disabled={saving}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-destructive hover:text-destructive"
                            aria-label={t('sprint.report.delete', 'Delete report')}
                            onClick={() => void deleteReport(record.manual!.id)}
                            disabled={saving}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      )}
                    </div>
                    {expanded && (
                      <div className="mt-2">
                        <DrivingMetricGrid
                          metrics={record.metrics}
                          previous={previous}
                          who5Fallback={who5FallbackFor(record)}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}
