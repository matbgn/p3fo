export const MAX_EVERY_DAYS = 365;

export type Recurrence =
  | { type: 'daily'; every: number; until?: string | null }
  // A distinct `type` (rather than a daily flag) keeps older readers from
  // silently reinterpreting a completion-based series as a fixed schedule.
  | { type: 'afterCompletion'; every: number; until?: string | null }
  | { type: 'weekly'; weekdays: number[]; until?: string | null }
  | { type: 'monthly'; day: number; until?: string | null };
