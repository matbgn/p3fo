import * as React from 'react';

import { Card } from '@/components/ui/card';
import type { MetricTone } from '@/lib/metric-tone';
import { cn } from '@/lib/utils';

const TONE_STYLES: Record<
  MetricTone,
  { card: string; text: string; muted: string; chip: string }
> = {
  success: {
    card: 'border-emerald-300 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/40',
    text: 'text-emerald-950 dark:text-emerald-50',
    muted: 'text-emerald-800/80 dark:text-emerald-200/75',
    chip: 'bg-emerald-600/10 text-emerald-800 dark:bg-emerald-400/10 dark:text-emerald-200',
  },
  warning: {
    card: 'border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40',
    text: 'text-amber-950 dark:text-amber-50',
    muted: 'text-amber-800/80 dark:text-amber-200/75',
    chip: 'bg-amber-600/10 text-amber-900 dark:bg-amber-400/10 dark:text-amber-200',
  },
  danger: {
    card: 'border-rose-300 bg-rose-50 dark:border-rose-900 dark:bg-rose-950/40',
    text: 'text-rose-950 dark:text-rose-50',
    muted: 'text-rose-800/80 dark:text-rose-200/75',
    chip: 'bg-rose-600/10 text-rose-900 dark:bg-rose-400/10 dark:text-rose-200',
  },
  neutral: {
    card: 'border-border bg-card',
    text: 'text-card-foreground',
    muted: 'text-muted-foreground',
    chip: 'bg-muted text-muted-foreground',
  },
};

interface MetricStatusCardProps {
  title: string;
  value: React.ReactNode;
  description: React.ReactNode;
  tone: MetricTone;
  statusLabel?: string;
}

export function MetricStatusCard({
  title,
  value,
  description,
  tone,
  statusLabel,
}: MetricStatusCardProps) {
  const styles = TONE_STYLES[tone];

  return (
    <Card className={cn('h-full border p-4', styles.card)}>
      <div className={cn('flex h-full flex-col', styles.text)}>
        <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
          <h3 className="text-sm font-medium leading-snug">{title}</h3>
          {statusLabel && (
            <span
              className={cn(
                'whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium',
                styles.chip,
              )}
            >
              {statusLabel}
            </span>
          )}
        </div>
        <div className="mt-3 text-2xl font-semibold tabular-nums">{value}</div>
        <p className={cn('mt-1 text-xs', styles.muted)}>{description}</p>
      </div>
    </Card>
  );
}
