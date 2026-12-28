/**
 * Recurrence rules are anchored to a planned date. The app's
 * normalizeRecurrence in src/lib/recurrence/engine.ts rejects a rule without
 * an anchor or with an `until` before the anchor; MCP writes must enforce the
 * same cross-field invariants so they cannot create a series that the planner
 * hides but never expands.
 */
import { isRealDateKey } from './task-dates.js';

const DAY_MS = 86_400_000;
const MAX_RECURRENCE_EVERY_DAYS = 365;

function parseDateKey(key: string): number {
  const [year, month, day] = key.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

function addDaysToKey(key: string, days: number): string {
  const date = new Date(parseDateKey(key) + days * DAY_MS);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function daysBetween(a: string, b: string): number {
  return Math.round((parseDateKey(b) - parseDateKey(a)) / DAY_MS);
}

type ParsedRule = { rule: Record<string, unknown> } | { error: string };

/** Single JSON/object parser shared by validation and anchor adjustment. */
function parseRuleInput(recurrence: unknown): ParsedRule {
  if (typeof recurrence === 'string') {
    try {
      const parsed = JSON.parse(recurrence) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? { rule: parsed as Record<string, unknown> }
        : { error: 'Expected a valid recurrence rule' };
    } catch {
      return { error: 'Expected a valid JSON recurrence rule' };
    }
  }

  return recurrence && typeof recurrence === 'object' && !Array.isArray(recurrence)
    ? { rule: recurrence as Record<string, unknown> }
    : { error: 'Expected a valid recurrence rule' };
}

function parseRule(recurrence: unknown): Record<string, unknown> | null {
  const parsed = parseRuleInput(recurrence);
  return 'rule' in parsed ? parsed.rule : null;
}

/**
 * Mirror the planner's `adjustSeriesForAnchorMove` for MCP patches.
 *
 * The app treats a series' planned date as its anchor: moving it shifts the
 * rule's end date, and clearing it clears the rule. Rejecting those patches in
 * MCP would make a series reschedulable from the planner but not from
 * `p3fo_update_task`.
 */
export function adjustRecurrenceForAnchorMove(
  recurrence: unknown,
  previousPlannedDate: unknown,
  nextPlannedDate: unknown,
): unknown {
  if (recurrence === undefined || recurrence === null) return recurrence;
  if (nextPlannedDate === null) return null;
  if (typeof previousPlannedDate !== 'string' || !isRealDateKey(previousPlannedDate)) return recurrence;
  if (typeof nextPlannedDate !== 'string' || !isRealDateKey(nextPlannedDate)) return recurrence;

  const parsed = parseRule(recurrence);
  if (!parsed) return recurrence;

  let adjusted = parsed;
  const until = parsed.until;
  if (typeof until === 'string' && isRealDateKey(until)) {
    const delta = daysBetween(previousPlannedDate, nextPlannedDate);
    if (delta !== 0) adjusted = { ...parsed, until: addDaysToKey(until, delta) };
  }

  // Stored rows may already violate the invariant (legacy or partial writes).
  if (typeof adjusted.until === 'string' && nextPlannedDate > adjusted.until) {
    adjusted = { ...adjusted, until: nextPlannedDate };
  }

  return typeof recurrence === 'string' ? JSON.stringify(adjusted) : adjusted;
}

function validateRuleShape(rule: Record<string, unknown>): string | null {
  const until = rule.until;
  if (until !== undefined && until !== null) {
    if (typeof until !== 'string' || !isRealDateKey(until)) {
      return `recurrence.until (${String(until)}) must be a real calendar date`;
    }
  }

  if (rule.from !== undefined) {
    return 'recurrence.from is not a supported field';
  }

  if (rule.type === 'daily' || rule.type === 'afterCompletion') {
    const every = rule.every;
    if (
      typeof every !== 'number' ||
      !Number.isInteger(every) ||
      every < 1 ||
      every > MAX_RECURRENCE_EVERY_DAYS
    ) {
      return `recurrence.every must be an integer from 1 to ${MAX_RECURRENCE_EVERY_DAYS}`;
    }
    return null;
  }

  if (rule.type === 'weekly') {
    const weekdays = rule.weekdays;
    if (
      !Array.isArray(weekdays) ||
      weekdays.length === 0 ||
      !weekdays.every(
        (day) => typeof day === 'number' && Number.isInteger(day) && day >= 1 && day <= 7,
      )
    ) {
      return 'recurrence.weekdays must be non-empty weekdays from 1 to 7';
    }
    return null;
  }

  if (rule.type === 'monthly') {
    const day = rule.day;
    if (typeof day !== 'number' || !Number.isInteger(day) || day < 1 || day > 31) {
      return 'recurrence.day must be an integer from 1 to 31';
    }
    return null;
  }

  return 'Unsupported recurrence type';
}

/**
 * Shape validation for a recurrence rule, shared by the MCP zod schema and the
 * anchor validator so the two cannot drift. Mirrors normalizeRecurrence in
 * src/lib/recurrence/engine.ts: a rule the app rejects must not be stored.
 */
export function validateRecurrenceShape(recurrence: unknown): string | null {
  const parsed = parseRuleInput(recurrence);
  if ('error' in parsed) return parsed.error;
  return validateRuleShape(parsed.rule);
}

export function validateRecurrenceAnchor(
  plannedDate: unknown,
  recurrence: unknown,
): string | null {
  if (recurrence === undefined || recurrence === null) return null;

  const parsed = parseRuleInput(recurrence);
  if ('error' in parsed) return parsed.error;

  const shapeError = validateRuleShape(parsed.rule);
  if (shapeError) return shapeError;

  if (typeof plannedDate !== 'string' || !isRealDateKey(plannedDate)) {
    return 'recurrence requires a real plannedDate (YYYY-MM-DD)';
  }

  const until = parsed.rule.until;
  if (typeof until === 'string' && until < plannedDate) {
    return `recurrence.until (${until}) must be on or after plannedDate (${plannedDate})`;
  }

  return null;
}
