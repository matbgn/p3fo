import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import {
  completionNextAfterPending,
  completionPending,
  completionPendingPlannedDate,
  doneTaskRecurrenceConversion,
  isoWeekday,
  nextOccurrenceDate,
  normalizeRecurrence,
  ruleSummary,
} from '@/lib/recurrence/engine';
import type { Recurrence } from '@/lib/recurrence/types';
import { addDaysToKey } from '@/lib/planner/dates';
import { formatDayLabel } from '@/lib/planner/format';
import { useToday } from '@/hooks/useToday';
import type { Task } from '@/hooks/useTasks';

type RepeatPickerProps = {
  anchorDate: string;
  recurrence: Recurrence | null | undefined;
  onApply: (recurrence: Recurrence | null) => void;
  /** The task/series being edited, for the completion-date preview. */
  task?: Task | null;
  /** The series' exception rows, for the completion-date preview. */
  exceptions?: Task[];
};

const WEEKDAYS = [
  { value: 1, label: 'Mon' },
  { value: 2, label: 'Tue' },
  { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' },
  { value: 6, label: 'Sat' },
  { value: 7, label: 'Sun' },
];

type PickerType = 'none' | 'daily' | 'weekly' | 'monthly';

function initialType(recurrence: Recurrence | null | undefined): PickerType {
  if (!recurrence) return 'none';
  return recurrence.type === 'afterCompletion' ? 'daily' : recurrence.type;
}

function initialFrom(recurrence: Recurrence | null | undefined): 'scheduled' | 'completion' {
  if (recurrence?.type === 'afterCompletion') return 'completion';
  if (recurrence?.type === 'daily') return 'scheduled';
  // A new daily repeat counts from completion; existing rules never change.
  return 'completion';
}

function initialEvery(recurrence: Recurrence | null | undefined): number {
  return recurrence?.type === 'daily' || recurrence?.type === 'afterCompletion'
    ? recurrence.every
    : 1;
}

/** One rule builder shared by the apply path and the completion-date preview. */
function buildBaseRule(
  type: Exclude<PickerType, 'none'>,
  from: 'scheduled' | 'completion',
  every: number,
  weekdays: number[],
  day: number,
): Recurrence {
  if (type === 'daily') {
    return from === 'completion'
      ? { type: 'afterCompletion', every }
      : { type: 'daily', every };
  }
  return type === 'weekly'
    ? { type: 'weekly', weekdays }
    : { type: 'monthly', day };
}

export const RepeatPicker: React.FC<RepeatPickerProps> = ({
  anchorDate,
  recurrence,
  onApply,
  task = null,
  exceptions = [],
}) => {
  const { t } = useTranslation();
  const today = useToday();
  const [type, setType] = React.useState<PickerType>(() => initialType(recurrence));
  const [every, setEvery] = React.useState(() => initialEvery(recurrence));
  const [from, setFrom] = React.useState<'scheduled' | 'completion'>(() => initialFrom(recurrence));
  const [weekdays, setWeekdays] = React.useState<number[]>(
    recurrence?.type === 'weekly' ? recurrence.weekdays : [isoWeekday(anchorDate)],
  );
  const [day, setDay] = React.useState(
    recurrence?.type === 'monthly' ? recurrence.day : Number(anchorDate.slice(8, 10)),
  );
  const [until, setUntil] = React.useState(recurrence?.until ?? '');
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setType(initialType(recurrence));
    setEvery(initialEvery(recurrence));
    setFrom(initialFrom(recurrence));
    setWeekdays(recurrence?.type === 'weekly' ? recurrence.weekdays : [isoWeekday(anchorDate)]);
    setDay(recurrence?.type === 'monthly' ? recurrence.day : Number(anchorDate.slice(8, 10)));
    setUntil(recurrence?.until ?? '');
    setError(null);
  }, [anchorDate, recurrence]);

  const apply = () => {
    if (type === 'none') {
      onApply(null);
      return;
    }

    const base = buildBaseRule(type, from, every, weekdays, day);

    try {
      const rule = normalizeRecurrence({ ...base, until: until || null }, anchorDate);
      setError(null);
      onApply(rule);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Invalid recurrence rule.');
    }
  };

  const toggleWeekday = (value: number) => {
    setWeekdays((current) =>
      current.includes(value) ? current.filter((item) => item !== value) : [...current, value].sort(),
    );
  };

  const donePlainTask = Boolean(task && task.triageStatus === 'Done' && !task.seriesId);

  const preview = React.useMemo(() => {
    if (type === 'none' || every < 1) return null;
    try {
      const rule = normalizeRecurrence(
        { ...buildBaseRule(type, from, every, weekdays, day), until: until || null },
        anchorDate,
      );

      if (donePlainTask && task) {
        const conversion = doneTaskRecurrenceConversion(task, rule, anchorDate);
        if (!conversion) return null;
        // Preview the exact series + done occurrence the apply path writes, so
        // the preview cannot drift from the converted task shape.
        const series = { ...task, ...conversion.seriesPatch } as Task;
        const convertedExceptions = [...exceptions, conversion.exception];
        if (rule.type === 'afterCompletion') {
          // The done exception already records the completed occurrence, so the
          // next item is the series' pending occurrence itself, not one more
          // interval after it (which completionNextAfterPending would show).
          const pending = completionPending(series, convertedExceptions);
          return {
            kind: 'completion' as const,
            date: pending ? completionPendingPlannedDate(pending, today) : null,
          };
        }
        // The done exception sits on the anchor, so the next calendar
        // occurrence is the first matching rule date after it.
        return {
          kind: 'done' as const,
          date: nextOccurrenceDate(
            series,
            addDaysToKey(series.plannedDate ?? anchorDate, 1),
            convertedExceptions,
          ),
        };
      }

      if (rule.type !== 'afterCompletion') return null;
      const series = {
        ...(task ?? { id: '', title: '', createdAt: 0 }),
        plannedDate: task?.plannedDate ?? anchorDate,
        triageStatus: task?.triageStatus ?? 'Ready',
        recurrence: rule,
      } as Task;
      return {
        kind: 'completion' as const,
        date: completionNextAfterPending(series, exceptions, today),
      };
    } catch {
      return null;
    }
  }, [anchorDate, day, donePlainTask, every, exceptions, from, task, today, type, until, weekdays]);

  const locale = typeof document !== 'undefined' ? document.documentElement.lang : undefined;

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <p className="text-xs font-medium text-muted-foreground">Repeat</p>
        <span className="text-[10px] text-muted-foreground">{ruleSummary(recurrence)}</span>
      </div>

      <div className="space-y-2 rounded-md border p-2">
        <Select value={type} onValueChange={(value) => setType(value as typeof type)}>
          <SelectTrigger className="h-8">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Does not repeat</SelectItem>
            <SelectItem value="daily">Daily</SelectItem>
            <SelectItem value="weekly">Weekly</SelectItem>
            <SelectItem value="monthly">Monthly</SelectItem>
          </SelectContent>
        </Select>

        {type === 'daily' && (
          <>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              Every
              <Input
                type="number"
                min={1}
                max={365}
                value={every}
                onChange={(event) => setEvery(Math.max(1, Math.min(365, Number(event.target.value) || 1)))}
                className="h-7 w-20"
              />
              day(s)
            </label>
            <div className="space-y-1">
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                {t('planner.repeatFrom')}
                <Select value={from} onValueChange={(value) => setFrom(value as typeof from)}>
                  <SelectTrigger className="h-7 flex-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="scheduled">{t('planner.repeatFromScheduled')}</SelectItem>
                    <SelectItem value="completion">{t('planner.repeatFromCompletion')}</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              {from === 'completion' && (
                <p className="text-[11px] text-muted-foreground">
                  {preview?.date
                    ? t('planner.repeatNextToday', {
                        date: formatDayLabel(preview.date, locale),
                      })
                    : t('planner.repeatAfterDoneHint', { count: every })}
                </p>
              )}
            </div>
          </>
        )}

        {type === 'weekly' && (
          <div className="flex flex-wrap gap-1">
            {WEEKDAYS.map((weekday) => (
              <button
                key={weekday.value}
                type="button"
                className={cn(
                  'h-7 rounded border px-1.5 text-[10px]',
                  weekdays.includes(weekday.value)
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'bg-background text-muted-foreground',
                )}
                onClick={() => toggleWeekday(weekday.value)}
              >
                {weekday.label}
              </button>
            ))}
          </div>
        )}

        {type === 'monthly' && (
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            On day
            <Input
              type="number"
              min={1}
              max={31}
              value={day}
              onChange={(event) => setDay(Math.max(1, Math.min(31, Number(event.target.value) || 1)))}
              className="h-7 w-20"
            />
            of each month
          </label>
        )}

        {type !== 'none' && (
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Until
            <Input
              type="date"
              value={until}
              min={anchorDate}
              onChange={(event) => setUntil(event.target.value)}
              className="h-7 flex-1"
            />
          </label>
        )}

        {donePlainTask && preview?.kind === 'done' && preview.date && (
          <p className="text-[11px] text-muted-foreground">
            {t('planner.repeatNextToday', { date: formatDayLabel(preview.date, locale) })}
          </p>
        )}

        {error && <p className="text-[11px] text-destructive">{error}</p>}

        <div className="flex justify-end gap-1">
          <Button variant="ghost" size="sm" className="h-7" onClick={() => onApply(null)}>
            Clear
          </Button>
          <Button size="sm" className="h-7" onClick={apply}>
            Apply repeat
          </Button>
        </div>
      </div>
    </div>
  );
};
