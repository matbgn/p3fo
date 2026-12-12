export type MetricTone = 'success' | 'warning' | 'danger' | 'neutral';

/** Higher is better. Within 30% below the goal is a warning. */
export function metricToneForValue(value: number, goal: number): MetricTone {
  if (value >= goal) return 'success';
  if (goal > 0 && ((value - goal) / goal) * 100 >= -30) return 'warning';
  return 'danger';
}

/** Lower is better. Up to twice the goal is a warning. */
export function metricToneForFailure(value: number, goal: number): MetricTone {
  if (value <= goal) return 'success';
  if (goal > 0 && ((value - goal) / goal) * 100 <= 100) return 'warning';
  return 'danger';
}
