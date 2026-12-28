/**
 * Workload percentages may have at most two decimal places. Whole values are
 * displayed without decimals (60 -> "60"), while fractional values keep their
 * precision (11.75 -> "11.75").
 */
export function roundWorkloadPercentage(value: number): number {
  return Math.round(value * 100) / 100;
}

export function formatWorkloadPercentage(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  return String(roundWorkloadPercentage(value));
}

/**
 * Parse a workload percentage input, returning null when it is empty, not a
 * number, or outside the 0..100 range. Values are rounded to two decimals.
 */
export function parseWorkloadPercentage(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) return null;
  return roundWorkloadPercentage(parsed);
}
