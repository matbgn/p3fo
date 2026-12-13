import { cn } from '@/lib/utils';
import type { MetricTone } from '@/lib/metric-tone';

const TONE_CHIP: Record<MetricTone, string> = {
  success: 'bg-emerald-600/10 text-emerald-700 dark:text-emerald-300',
  warning: 'bg-amber-600/10 text-amber-700 dark:text-amber-300',
  danger: 'bg-rose-600/10 text-rose-700 dark:text-rose-300',
  neutral: 'bg-muted text-muted-foreground',
};

interface DrivingMetricCardProps {
  label: string;
  value: string;
  goal?: string;
  hint?: string;
  previous?: string;
  tone: MetricTone;
  status?: string;
  delta?: { text: string; tone: MetricTone; label?: string };
}

export function DrivingMetricCard({
  label,
  value,
  goal,
  hint,
  previous,
  tone,
  status,
  delta,
}: DrivingMetricCardProps) {
  return (
    <div className="min-w-0 rounded-md bg-muted/40 p-2">
      <div className="flex items-start justify-between gap-1">
        <div className="text-[10px] font-medium uppercase leading-tight tracking-wide text-muted-foreground">
          {label}
        </div>
        {status && (
          <span className={cn('shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-semibold', TONE_CHIP[tone])}>
            {status}
          </span>
        )}
      </div>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        <span className="text-xl font-semibold tabular-nums">{value}</span>
        {delta && (
          <span
            className={cn(
              'rounded-full px-1.5 py-0.5 text-[9px] font-semibold',
              TONE_CHIP[delta.tone],
            )}
          >
            {delta.text}
            {delta.label ? ` ${delta.label}` : ''}
          </span>
        )}
      </div>
      {goal && <div className="text-[10px] text-muted-foreground">{goal}</div>}
      {hint && <div className="mt-0.5 text-[10px] text-muted-foreground">{hint}</div>}
      {previous && <div className="mt-0.5 text-[10px] text-muted-foreground">{previous}</div>}
    </div>
  );
}
