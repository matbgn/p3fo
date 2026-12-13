import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  type BurndownPoint,
  type SprintEntity,
} from '@/lib/sprint-types';
import { computeBurndownProjection } from '@/utils/burndownProjection';
import { cn } from '@/lib/utils';

interface BurndownChartProps {
  sprint: SprintEntity;
  points: BurndownPoint[];
  showHeader?: boolean;
  expanded?: boolean;
  allowExpand?: boolean;
  className?: string;
}

function useElementWidth<T extends HTMLElement>() {
  const ref = React.useRef<T | null>(null);
  const [width, setWidth] = React.useState(0);

  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setWidth(element.getBoundingClientRect().width);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return [ref, width] as const;
}

export function BurndownChart({
  sprint,
  points,
  showHeader = true,
  expanded = false,
  allowExpand = true,
  className,
}: BurndownChartProps) {
  const { t } = useTranslation();
  const [chartRef, chartWidth] = useElementWidth<HTMLDivElement>();
  const [open, setOpen] = React.useState(false);

  if (points.length === 0) return null;

  const width = Math.max(chartWidth || 600, 260);
  const height = expanded
    ? Math.max(260, Math.min(440, Math.round(width * 0.62)))
    : Math.max(200, Math.min(360, Math.round(width * 0.55)));
  const labelSize = expanded ? (width > 480 ? 14 : 13) : width > 700 ? 14 : width > 480 ? 12 : 11;
  const chartRight = width - 70;
  const chartTop = labelSize + 8;
  const chartBottom = height - 35;
  const max = Math.max(sprint.capacity.targetPoints, 1);
  const x = (index: number) =>
    44 + (index / Math.max(1, points.length - 1)) * (chartRight - 44);
  const y = (value: number) =>
    chartTop + (1 - value / max) * (chartBottom - chartTop);
  const polyline = points
    .map((point, index) => `${x(index)},${y(point.remaining)}`)
    .join(' ');
  const ideal = points
    .map((point, index) => `${x(index)},${y(point.ideal)}`)
    .join(' ');

  // Projection from the current actual point to the end of the sprint, at the
  // observed burn rate since the start. This is intentionally not a regression
  // or a mean: it answers "if we keep this pace, where do we land?".
  const projectionData = computeBurndownProjection(points, sprint, max);
  const projection = projectionData
    ? {
        line: projectionData.values
          .map(
            (value, offset) =>
              `${x(projectionData.startIndex + offset)},${y(value)}`,
          )
          .join(' '),
        endValue: projectionData.endValue,
      }
    : null;

  const projectionLabel = projection
    ? `≈ ${Math.round(projection.endValue)} pts`
    : '';
  const projectionLabelY = projection
    ? Math.min(height - 30, Math.max(18, y(projection.endValue) - 10))
    : 0;
  const projectionLabelWidth = projectionLabel.length * labelSize * 0.54 + 12;
  const projectionLabelX = width - 12 - projectionLabelWidth;

  const panel = (
    <div className={cn('min-w-0 rounded-lg bg-muted/40 p-3', className)}>
      {showHeader && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="font-medium">
            {t('sprint.burndown.title', 'Impact burndown')}
          </span>
          <div className="flex items-center gap-1">
            <span className="text-[11px] text-muted-foreground sm:text-xs">
              {sprint.startDate} → {sprint.endDate}
            </span>
            {allowExpand && !expanded && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="relative h-7 w-7 after:absolute after:-inset-2 after:content-['']"
                aria-label={t('sprint.burndown.expand', 'Expand burndown')}
                onClick={() => setOpen(true)}
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </div>
      )}
      <div ref={chartRef} className="w-full">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full"
          role="img"
          aria-label={t('sprint.burndown.label', 'Sprint burndown chart')}
        >
          <line x1="44" y1={chartTop} x2="44" y2={chartBottom} stroke="hsl(var(--border))" />
          <line x1="44" y1={chartBottom} x2={chartRight} y2={chartBottom} stroke="hsl(var(--border))" />
          <polyline points={ideal} fill="none" stroke="hsl(var(--border))" strokeDasharray="5 5" strokeWidth="1.5" />
          <polyline points={polyline} fill="none" stroke="hsl(var(--primary))" strokeWidth="2.5" strokeLinejoin="round" />
          {projection && (
            <>
              <polyline
                points={projection.line}
                fill="none"
                stroke="#f59e0b"
                strokeWidth="2"
                strokeDasharray="4 4"
                strokeLinejoin="round"
              />
              <rect
                x={projectionLabelX}
                y={projectionLabelY - labelSize}
                width={projectionLabelWidth}
                height={labelSize + 6}
                rx={3}
                fill="hsl(var(--card))"
                stroke="#f59e0b"
                strokeOpacity={0.55}
              />
              <text
                x={width - 16}
                y={projectionLabelY + 1}
                fontSize={labelSize}
                fontWeight={600}
                textAnchor="end"
                fill="hsl(var(--foreground))"
              >
                {projectionLabel}
              </text>
            </>
          )}
          <text x="46" y={labelSize + 4} fontSize={labelSize} fill="hsl(var(--muted-foreground))">{max}</text>
          <text x="38" y={height - 31} fontSize={labelSize} textAnchor="end" fill="hsl(var(--muted-foreground))">0</text>
          <text x={width - 10} y={height - 22} fontSize={labelSize} textAnchor="end" fill="hsl(var(--muted-foreground))">
            {points[points.length - 1].remaining} left
          </text>
        </svg>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded-full" style={{ background: 'hsl(var(--primary))' }} />
          {t('sprint.burndown.actual', 'Actual')}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-0 w-4" style={{ borderTop: '1.5px dashed hsl(var(--border))' }} />
          {t('sprint.burndown.ideal', 'Ideal')}
        </span>
        {projection && (
          <span className="flex items-center gap-1.5">
            <span className="h-0 w-4" style={{ borderTop: '1.5px dashed #f59e0b' }} />
            {t('sprint.burndown.projected', 'Projected')}
          </span>
        )}
      </div>
      <div className="mt-1 text-[11px] text-muted-foreground">
        {t('sprint.burndown.hint', 'All Impact Done tasks · target {{target}} pts', {
          target: sprint.capacity.targetPoints,
        })}
      </div>
    </div>
  );

  if (expanded) return panel;

  return (
    <>
      {panel}
      {allowExpand && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-none overflow-auto p-4 sm:max-w-4xl sm:p-6">
            <DialogHeader>
              <DialogTitle>{t('sprint.burndown.title', 'Impact burndown')}</DialogTitle>
              <DialogDescription>{sprint.name}</DialogDescription>
            </DialogHeader>
            <BurndownChart
              sprint={sprint}
              points={points}
              expanded
              showHeader={false}
              allowExpand={false}
            />
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
