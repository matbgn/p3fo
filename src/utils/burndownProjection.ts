import { type BurndownPoint, type SprintEntity, parseDateOnly } from '@/lib/sprint-types';

export interface BurndownProjection {
  /** Index in the burndown series where the projection begins (the live point). */
  startIndex: number;
  /** Projected remaining points for every index from startIndex to the end. */
  values: number[];
  /** Projected remaining points at the end of the sprint. */
  endValue: number;
}

/**
 * Project the observed burn rate from the current actual point to the end of
 * the sprint. This is intentionally not a regression or a mean: it answers
 * "if we keep this pace, where do we land?".
 */
export function computeBurndownProjection(
  points: BurndownPoint[],
  sprint: Pick<SprintEntity, 'status' | 'startDate'>,
  max: number,
  now: Date = new Date(),
): BurndownProjection | null {
  if (sprint.status === 'closed') return null;
  if (points.length < 2) return null;
  const start = parseDateOnly(sprint.startDate);
  if (!start) return null;
  const nowUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const dayOffset = Math.round((nowUtc - start.getTime()) / 86_400_000);
  if (dayOffset < 0) return null;
  const startIndex = Math.min(points.length - 1, dayOffset + 1);
  if (startIndex >= points.length - 1) return null;
  const currentRemaining = points[startIndex]?.remaining ?? max;
  const burned = max - currentRemaining;
  const rate = burned / Math.max(1, startIndex);
  const values: number[] = [];
  let endValue = currentRemaining;
  for (let index = startIndex; index < points.length; index += 1) {
    endValue = Math.max(0, Math.min(max, currentRemaining - rate * (index - startIndex)));
    values.push(endValue);
  }
  return { startIndex, values, endValue };
}
