import type { Task } from '@/hooks/useTasks';
import { MAX_EVERY_DAYS, type Recurrence } from './types';
import { isTerminalTask } from '@/lib/sprint-types';
import { addDays, addDaysToKey, addDaysToTimestamp, combineDateKeyAndTime, normalizeDueTime, parseDateKey, toDateKey } from '@/lib/planner/dates';
import { completionDayKey } from '@/lib/planner/placement';
import { doneRecurrenceSplit, hasRecurrenceRule, isDoneRecurrenceSplitCandidate, isRealDateKey, occurrenceId } from './done-series';

export { occurrenceId };

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
// Hard stop for pathological ranges: expansion must never scan indefinitely.
const MAX_EXPANDED_DAYS = 4000;

/**
 * The usable end of a rule, or null when it has none.
 *
 * `parseStoredRecurrence` keeps an `until` it cannot repair so a later save does
 * not silently drop the end date. That raw value is not a real calendar date, so
 * it must not be used to bound expansion: comparing against it would either stop
 * the series at a nonsense date or (when lexically late) have no effect. Treating
 * it as no bound keeps a legacy series visible and expandable, matching its
 * behaviour before read-side validation tightened.
 */
function effectiveUntil(recurrence: Recurrence): string | null {
  return recurrence.until != null && isRealDateKey(recurrence.until) ? recurrence.until : null;
}

/**
 * Repair a stored `YYYY-MM-DD` key that is shape-valid but names an impossible
 * calendar day (e.g. `2026-02-30`) by clamping the day to the last real day of
 * that month. The planner already clamps monthly rules the same way
 * (`Math.min(day, daysInMonth)`), so a clamped value matches existing semantics.
 *
 * Read-side validation rejects impossible dates, but rows written before it
 * tightened can still carry them. Repairing on read keeps those series visible
 * and expandable instead of dropping their recurrence. Returns `null` when the
 * key is not a date key at all or its month is out of range.
 */
export function repairDateKey(key: string): string | null {
  if (!DATE_KEY.test(key)) return null;
  // Cast to unknown so the type guard's false branch does not collapse the
  // already-string key to never.
  if (isRealDateKey(key as unknown)) return key;
  const month = Number(key.slice(5, 7));
  if (month < 1 || month > 12) return null;
  const year = Number(key.slice(0, 4));
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${key.slice(0, 8)}${String(lastDay).padStart(2, '0')}`;
}

/**
 * Resolve a stored series anchor date, repairing an impossible calendar day so
 * a legacy series keeps expanding from a real date instead of vanishing under
 * read-side validation. Non-template rows keep their planned date untouched.
 * Shared by both task load paths (`convertEntitiesToTasks` and
 * `normalizeYjsTask`) so the repair rule cannot drift between them.
 */
export function resolveSeriesAnchorDate(
  plannedDate: string | null | undefined,
  seriesId: string | null | undefined,
  recurrence: Recurrence | null,
): string | null {
  if (isSeriesTemplate({ recurrence, seriesId }) && typeof plannedDate === 'string') {
    return repairDateKey(plannedDate) ?? plannedDate;
  }
  return plannedDate ?? null;
}

/**
 * Split an `<seriesId>:<date>` occurrence id. Series ids never contain a
 * colon, so the date is the last segment; reject anything that is not a
 * well-formed date key.
 */
export function parseOccurrenceId(id: string): { seriesId: string; date: string } | null {
  const separator = id.lastIndexOf(':');
  if (separator <= 0) return null;
  const seriesId = id.slice(0, separator);
  const date = id.slice(separator + 1);
  if (!seriesId || !isRealDateKey(date)) return null;
  return { seriesId, date };
}

export function isSeriesTemplate(task: Pick<Task, 'recurrence' | 'seriesId'>): boolean {
  return Boolean(task.recurrence) && !task.seriesId;
}

function utcDay(key: string): number {
  const [year, month, day] = key.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((utcDay(b) - utcDay(a)) / 86_400_000);
}

export function isoWeekday(key: string): number {
  const day = parseDateKey(key).getDay();
  return day === 0 ? 7 : day;
}

export function dayOfMonth(key: string): number {
  return Number(key.slice(8, 10));
}

export function daysInMonth(key: string): number {
  const date = parseDateKey(key);
  return new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
}

export function isValidEvery(value: unknown): value is number {
  return (
    Number.isInteger(value) &&
    (value as number) >= 1 &&
    (value as number) <= MAX_EVERY_DAYS
  );
}

export type CompletionRecurrence = Extract<Recurrence, { type: 'afterCompletion' }>;

export function countsFromCompletion(
  recurrence: Recurrence | null | undefined,
): recurrence is CompletionRecurrence {
  return recurrence?.type === 'afterCompletion';
}

export function normalizeRecurrence(recurrence: Recurrence, anchorDate: string): Recurrence {
  const until = recurrence.until ?? null;

  if (until !== null && (!isRealDateKey(until) || until < anchorDate)) {
    throw new Error(`Invalid until date: ${until}.`);
  }

  const end = until === null ? {} : { until };

  // Reject the retired `from` field so a row in that shape is rejected rather
  // than silently reinterpreted as a scheduled daily series.
  if ('from' in recurrence && (recurrence as { from?: unknown }).from !== undefined) {
    throw new Error('Unknown recurrence field: from.');
  }

  if (recurrence.type === 'daily' || recurrence.type === 'afterCompletion') {
    if (!isValidEvery(recurrence.every)) {
      throw new Error(`A repeating rule needs a number of days from 1 to ${MAX_EVERY_DAYS}.`);
    }
    return { type: recurrence.type, every: recurrence.every, ...end };
  }

  if (recurrence.type === 'weekly') {
    const weekdays = [...new Set(recurrence.weekdays)].sort((a, b) => a - b);
    if (weekdays.length === 0 || weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) {
      throw new Error('A weekly rule needs ISO weekdays from 1 to 7.');
    }
    return { type: 'weekly', weekdays, ...end };
  }

  if (!Number.isInteger(recurrence.day) || recurrence.day < 1 || recurrence.day > 31) {
    throw new Error('A monthly rule needs a day from 1 to 31.');
  }

  return { type: 'monthly', day: recurrence.day, ...end };
}

/**
 * Parse a recurrence value that came from persistence, Yjs, MCP or an import.
 * Returns null for malformed values so UI code can fall back safely instead of
 * crashing on e.g. a weekly rule without weekdays.
 */
export function parseStoredRecurrence(value: unknown): Recurrence | null {
  let candidate: unknown = value;

  if (typeof value === 'string') {
    try {
      candidate = JSON.parse(value);
    } catch {
      return null;
    }
  }

  if (!candidate || typeof candidate !== 'object') return null;

  let normalized = candidate as { type?: unknown; until?: unknown };
  // Kept verbatim when `until` cannot be repaired. Dropping it would turn a
  // bounded series into an unbounded one on the next unrelated save, so the
  // original value is preserved instead (see below).
  let unrepairableUntil: string | null = null;

  const type = normalized.type;
  if (type !== 'daily' && type !== 'afterCompletion' && type !== 'weekly' && type !== 'monthly') {
    return null;
  }

  // Read-side validation rejects impossible dates, but rows written before it
  // tightened can carry a shape-valid but impossible `until` (e.g. 2026-02-30).
  // Repair it instead of discarding the whole rule: returning null here would
  // erase the recurrence on the next edit. When it cannot be repaired at all
  // (e.g. month out of range), keep the original value so a later save cannot
  // silently drop the end date and make the series unbounded.
  if (typeof normalized.until === 'string' && !isRealDateKey(normalized.until)) {
    const repaired = repairDateKey(normalized.until);
    if (repaired) {
      normalized = { ...normalized, until: repaired };
    } else if (DATE_KEY.test(normalized.until)) {
      // Shape-valid but impossible (its month is out of range): keep it verbatim
      // so a later save cannot silently drop the end date and make the series
      // unbounded. Expansion ignores it (see `effectiveUntil`) so the series
      // stays visible instead of being hidden by read-side validation.
      unrepairableUntil = normalized.until;
      normalized = { ...normalized, until: undefined };
    } else {
      // Not even a date key. Treating this as a rule would turn a row that was
      // previously a plain, visible task into a recurring series; keep the old
      // behaviour of rejecting the malformed rule.
      return null;
    }
  }

  try {
    // A very old anchor keeps the `until` validation from rejecting stored rules
    // while still validating the rule shape itself.
    const rule = normalizeRecurrence(normalized as Recurrence, '1970-01-01');
    return unrepairableUntil === null ? rule : { ...rule, until: unrepairableUntil };
  } catch {
    return null;
  }
}

export function matchesRule(recurrence: Recurrence, anchor: string, date: string): boolean {
  // A completion-based series only has a fixed date when it has no exceptions
  // yet: its first occurrence, on the anchor.
  if (countsFromCompletion(recurrence)) return date === anchor;

  if (recurrence.type === 'daily') {
    const days = daysBetween(anchor, date);
    return days >= 0 && days % recurrence.every === 0;
  }

  if (recurrence.type === 'weekly') {
    return recurrence.weekdays.includes(isoWeekday(date));
  }

  return dayOfMonth(date) === Math.min(recurrence.day, daysInMonth(date));
}

/**
 * True when `series` is an active, well-formed template that can produce
 * occurrences. This is the single eligibility rule shared by
 * `isOccurrenceDate`, `completionPending`, `expandSeriesForRange` and the
 * planner's carry-over so the rules cannot drift.
 */
export function isSeriesExpandable<
  T extends Pick<Task, 'recurrence' | 'plannedDate' | 'triageStatus' | 'deletedAt'>,
>(series: T): series is T & { recurrence: Recurrence; plannedDate: string } {
  const { recurrence, plannedDate } = series;
  if (!recurrence || !plannedDate) return false;
  // A finished or deleted series has no occurrences.
  if (series.deletedAt || isTerminalTask(series)) return false;
  if (!isRealDateKey(plannedDate)) return false;
  // An unrepairable stored `until` is ignored for expansion (see `effectiveUntil`)
  // rather than treated as a reason to hide the whole series.
  return true;
}

/**
 * True when `date` is a real occurrence of the series rule: a valid date key
 * on or after the anchor, on the rule, and not past `until`. Used before
 * materialising an occurrence from an arbitrary (untrusted) id such as a
 * shared deep link.
 */
export function isOccurrenceDate(
  series: Pick<Task, 'id' | 'recurrence' | 'plannedDate' | 'triageStatus' | 'deletedAt'>,
  date: string,
  exceptions: Task[] = [],
): boolean {
  if (!isSeriesExpandable(series)) return false;
  if (!isRealDateKey(date)) return false;
  const { recurrence, plannedDate } = series;
  if (countsFromCompletion(recurrence)) {
    const pending = completionPending(series, exceptions);
    return pending !== null && pending.kind === 'occurrence' && pending.occurrenceDate === date;
  }
  if (date < plannedDate) return false;
  const until = effectiveUntil(recurrence);
  if (until != null && date > until) return false;
  return matchesRule(recurrence, plannedDate, date);
}

type CompletionSeriesLike = Pick<
  Task,
  'recurrence' | 'plannedDate' | 'triageStatus' | 'deletedAt'
> & { id?: string } & Partial<Task>;

export type CompletionPending = {
  /** A virtual occurrence on the next date, or the live exception row itself. */
  task: Task;
  occurrenceDate: string;
  kind: 'occurrence' | 'exception';
};

/**
 * The newest exception row of each occurrence date of a series. Two rows can
 * share an occurrence date (e.g. two offline devices materialised it); the
 * latest `updatedAt` wins, matching the expansion rule.
 */
export function winningSeriesExceptions(seriesId: string, exceptions: Task[]): Map<string, Task> {
  const byDate = new Map<string, Task>();
  for (const row of exceptions) {
    if (row.seriesId !== seriesId || !row.occurrenceDate || !isRealDateKey(row.occurrenceDate)) {
      continue;
    }
    const current = byDate.get(row.occurrenceDate);
    if (!current || (row.updatedAt ?? 0) >= (current.updatedAt ?? 0)) {
      byDate.set(row.occurrenceDate, row);
    }
  }
  return byDate;
}

function isFinishedRow(row: Task): boolean {
  return row.deletedAt != null || isTerminalTask(row);
}

/**
 * The day a done or skipped exception counts from: a done occurrence counts
 * from the local day it was completed (even when deleted later); a skipped one
 * from its occurrence date.
 */
function completionBaseDay(row: Task, occurrenceDate: string): string {
  if (row.triageStatus === 'Done') {
    return completionDayKey(row) ?? occurrenceDate;
  }
  return occurrenceDate;
}

/**
 * The one item still to do of a daily series that counts from completion, or
 * null when the series is over. It follows from the series' exception rows:
 *
 * - The live undone exception with the earliest occurrence date, wherever it
 *   was moved (including Unscheduled or past `until`).
 * - Otherwise a virtual occurrence `every` days after the latest day one was
 *   done (or skipped: its own date). That can be before the anchor when the
 *   first one was done early. The first one is on the anchor.
 */
function completionPendingFromWinners(
  series: CompletionSeriesLike,
  winners: Map<string, Task>,
): CompletionPending | null {
  if (!countsFromCompletion(series.recurrence) || !isSeriesExpandable(series)) return null;

  let undone: Task | null = null;
  let undoneDate: string | null = null;
  let last: string | null = null;

  for (const [occurrenceDate, row] of winners) {
    if (isFinishedRow(row)) {
      const day = completionBaseDay(row, occurrenceDate);
      if (last === null || day > last) last = day;
    } else if (undone === null || occurrenceDate < (undoneDate as string)) {
      undone = row;
      undoneDate = occurrenceDate;
    }
  }

  if (undone !== null && undoneDate !== null) {
    return { task: undone, occurrenceDate: undoneDate, kind: 'exception' };
  }

  const { every } = series.recurrence;
  const until = effectiveUntil(series.recurrence);
  if (last !== null && until === series.plannedDate) return null;

  let next = last === null ? series.plannedDate : addDaysToKey(last, every);
  while (winners.has(next)) next = addDaysToKey(next, 1);
  if (until !== null && next > until) return null;

  return {
    task: makeVirtualOccurrence(series, next),
    occurrenceDate: next,
    kind: 'occurrence',
  };
}

export function completionPending(
  series: CompletionSeriesLike,
  exceptions: Task[],
): CompletionPending | null {
  if (!countsFromCompletion(series.recurrence) || !isSeriesExpandable(series)) return null;
  return completionPendingFromWinners(
    series,
    winningSeriesExceptions(series.id ?? '', exceptions),
  );
}

/**
 * The date a completion series' pending item is shown on: an overdue pending
 * item is shown on `today`; otherwise it keeps its own date. Shared by
 * expansion, materialisation and automatic carry-over so all agree.
 */
export function completionPendingPlannedDate(
  pending: CompletionPending,
  today?: string,
): string {
  const planned = pending.task.plannedDate ?? pending.occurrenceDate;
  if (today && planned < today) return today;
  return planned;
}

/**
 * The next date of a completion series after `occurrenceDate` is done at
 * `completedAt`. Simulates the completed row on top of the exception history;
 * shared by the picker preview and the planner's "Done. Next" toast so both
 * compute the same next date.
 */
function completionNextPendingAfterDone(
  series: CompletionSeriesLike,
  winners: Map<string, Task>,
  occurrence: Task,
  occurrenceDate: string,
  completedAt: number,
): CompletionPending | null {
  const seriesId = series.id ?? '';
  const doneRow: Task = {
    ...occurrence,
    id: occurrenceId(seriesId, occurrenceDate),
    // Preserve an empty draft id so the simulated row still matches the series.
    seriesId,
    occurrenceDate,
    recurrence: null,
    triageStatus: 'Done',
    completedAt,
    deletedAt: undefined,
  };
  const simulated = new Map(winners);
  if (isRealDateKey(occurrenceDate)) simulated.set(occurrenceDate, doneRow);
  return completionPendingFromWinners(series, simulated);
}

export function completionNextAfterDone(
  series: CompletionSeriesLike,
  exceptions: Task[],
  occurrence: Task,
  occurrenceDate: string,
  completedAt: number,
): string | null {
  if (!countsFromCompletion(series.recurrence) || !series.plannedDate) return null;
  const winners = winningSeriesExceptions(series.id ?? '', exceptions);
  const next = completionNextPendingAfterDone(
    series,
    winners,
    occurrence,
    occurrenceDate,
    completedAt,
  );
  if (!next) return null;
  return next.task.plannedDate ?? next.occurrenceDate;
}

/**
 * The day a pending completion item counts from when it is completed: the day
 * it is shown on. An overdue (or unscheduled) item counts from today; a future
 * item counts from its planned date so projections stay after it and never
 * announce a date before the pending card. Shared by the picker preview and
 * planner projections so they cannot disagree.
 */
export function completionPendingCompletionDay(
  pending: CompletionPending,
  today?: string,
): string {
  const unscheduled = pending.kind === 'exception' && pending.task.plannedDate == null;
  if (unscheduled) return today ?? pending.occurrenceDate;
  return completionPendingPlannedDate(pending, today);
}

/**
 * The date that would come after the pending occurrence if it were completed
 * on the day it is shown (today when overdue, its planned date when future).
 * Used by the repeat picker preview. Returns null when the series ends or the
 * rule is not a completion rule.
 */
export function completionNextAfterPending(
  series: CompletionSeriesLike,
  exceptions: Task[],
  today: string,
): string | null {
  if (!countsFromCompletion(series.recurrence) || !series.plannedDate) return null;
  const winners = winningSeriesExceptions(series.id ?? '', exceptions);
  const pending = completionPendingFromWinners(series, winners);
  if (!pending) return null;
  const completionDay = completionPendingCompletionDay(pending, today);
  const next = completionNextPendingAfterDone(
    series,
    winners,
    pending.task,
    pending.occurrenceDate,
    combineDateKeyAndTime(completionDay, '12:00'),
  );
  if (!next) return null;
  return next.task.plannedDate ?? next.occurrenceDate;
}

/**
 * Group recurrence exception rows by series id in one pass. Shared by every
 * caller that feeds exception history into the recurrence engine so the
 * grouping filter cannot drift between views, carry-over and materialisation.
 */
/**
 * What a recurrence rule does to a plain Done task: the row becomes the series
 * template (not done) and a new exception on its anchor date keeps what was
 * done, with its completion timestamp untouched. Returns null for tasks that
 * are not plain Done rows or when the anchor is not a real date key.
 *
 * A Done row that already carries a recurrence rule is a stopped/legacy series
 * template, not a plain Done task: converting it would reopen the stopped
 * series and could overwrite an existing occurrence, so it stays as-is (matching
 * the server PATCH guard).
 *
 * The series keeps the task's id so it is the same card, and the exception id
 * is the regular `<seriesId>:<anchor>` occurrence id.
 */
export function doneTaskRecurrenceConversion(
  task: Task,
  recurrence: Recurrence,
  anchorDate: string,
): { seriesPatch: Partial<Task>; exception: Task } | null {
  if (hasRecurrenceRule(task.recurrence)) return null;
  if (
    !isDoneRecurrenceSplitCandidate({
      triageStatus: task.triageStatus,
      seriesId: task.seriesId,
      deletedAt: task.deletedAt,
      recurrence,
    })
  ) {
    return null;
  }
  if (!isRealDateKey(anchorDate)) return null;

  const split = doneRecurrenceSplit(task, {
    recurrence,
    anchorDate,
    now: Date.now(),
  });
  // Preserve the completion timestamp as-is. A legacy Done row without one
  // counts from its occurrence date, matching `completionBaseDay`.
  const exception: Task = {
    ...task,
    ...(split.exceptionPatch as unknown as Partial<Task>),
  };
  const seriesPatch = split.seriesPatch as unknown as Partial<Task>;

  return { seriesPatch, exception };
}

export function groupExceptionsBySeries(exceptions: Task[]): Map<string, Task[]> {
  const map = new Map<string, Task[]>();
  for (const row of exceptions) {
    if (!row.seriesId || !row.occurrenceDate) continue;
    const list = map.get(row.seriesId);
    if (list) list.push(row);
    else map.set(row.seriesId, [row]);
  }
  return map;
}

export function firstRuleDate(
  rule: Recurrence,
  anchor: string,
  searchStart: string = anchor,
): string | null {
  let date = searchStart > anchor ? searchStart : anchor;
  const until = effectiveUntil(rule);

  for (let index = 0; index <= MAX_EVERY_DAYS; index++) {
    if (until !== null && date > until) return null;
    if (matchesRule(rule, anchor, date)) return date;
    date = addDaysToKey(date, 1);
  }
  return null;
}

/** Next date on which this series occurs on or after `from`. */
export function nextOccurrenceDate(
  series: Pick<Task, 'recurrence' | 'plannedDate' | 'triageStatus'> & { id?: string },
  from: string,
  exceptions: Task[] = [],
): string | null {
  if (!series.recurrence || !series.plannedDate || isTerminalTask(series)) return null;
  if (countsFromCompletion(series.recurrence)) {
    const pending = completionPending(series, exceptions);
    if (!pending) return null;
    return pending.task.plannedDate ?? pending.occurrenceDate;
  }
  const start = series.plannedDate > from ? series.plannedDate : from;
  return firstRuleDate(series.recurrence, series.plannedDate, start);
}

/**
 * Offset in days between a series' planned date and its deadline. Exposed so
 * range padding (calendar) and generated due dates share one rule.
 */
export function dueOffsetForSeries(series: Pick<Task, 'plannedDate' | 'dueDate'>): number | undefined {
  if (!series.dueDate || !series.plannedDate) return undefined;
  const offset = daysBetween(series.plannedDate, toDateKey(new Date(series.dueDate)));
  return Number.isFinite(offset) ? offset : undefined;
}

export function dueDateForOccurrence(series: Task, date: string): number | undefined {
  if (!series.dueDate || !series.plannedDate) return undefined;
  const offset = dueOffsetForSeries(series);
  if (offset === undefined) return undefined;
  // Start from the occurrence date + offset, then restore the series deadline's
  // wall-clock time (or midnight for an all-day deadline) so timed deadlines
  // are preserved across DST instead of rebuilding from an ISO string.
  const occurrenceDue = addDays(parseDateKey(date), offset);
  const dueTime = normalizeDueTime(series.dueTime, series.dueDate);
  return combineDateKeyAndTime(toDateKey(occurrenceDue), dueTime);
}

/**
 * Keep a series coherent when its anchor (plannedDate) moves.
 *
 * The rule's end date and the deadline offset are both relative to the anchor;
 * moving the anchor without moving them would flip the due offset or leave a
 * rule whose `until` is before its anchor. Clearing the anchor clears the rule:
 * a recurrence without a planned date can never expand and the workflow filter
 * would hide the template permanently.
 */
export function adjustSeriesForAnchorMove(
  series: Pick<Task, 'plannedDate' | 'dueDate'>,
  recurrence: Recurrence,
  nextPlannedDate: string | null,
): { recurrence: Recurrence | null; dueDate: number | undefined } {
  if (!nextPlannedDate) {
    return { recurrence: null, dueDate: series.dueDate ?? undefined };
  }

  let adjusted = recurrence;
  let dueDate = series.dueDate ?? undefined;

  if (series.plannedDate) {
    const deltaDays = daysBetween(series.plannedDate, nextPlannedDate);
    if (Number.isFinite(deltaDays) && deltaDays !== 0) {
      if (adjusted.until) {
        adjusted = { ...adjusted, until: addDaysToKey(adjusted.until, deltaDays) };
      }
      if (dueDate !== undefined) {
        dueDate = addDaysToTimestamp(dueDate, deltaDays);
      }
    }
  }

  // Stored rows may already violate the invariant (legacy or partial writes).
  if (adjusted.until && nextPlannedDate > adjusted.until) {
    adjusted = { ...adjusted, until: nextPlannedDate };
  }

  return { recurrence: adjusted, dueDate };
}

function makeVirtualOccurrence(series: Task | CompletionSeriesLike, date: string): Task {
  const id = series.id ?? '';
  const full = series as Task;
  return {
    ...full,
    id: occurrenceId(id, date),
    plannedDate: date,
    plannedPosition: null,
    recurrence: series.recurrence,
    seriesId: id,
    occurrenceDate: date,
    triageStatus: 'Ready',
    completedAt: undefined,
    terminationDate: undefined,
    dueDate: dueDateForOccurrence(full, date),
    parentId: null,
    children: [],
  };
}

export type ExpandSeriesOptions = {
  /** Today's date key: an overdue completion repeat is shown on today. */
  today?: string;
  /** Also project later dates of completion series (view-only rows). */
  projectFrom?: string;
};

export function expandSeriesForRange(
  series: Task,
  exceptions: Task[],
  rangeStart: string,
  rangeEnd: string,
  options: ExpandSeriesOptions = {},
): Task[] {
  if (!isSeriesExpandable(series)) return [];

  if (!isRealDateKey(rangeStart) || !isRealDateKey(rangeEnd)) {
    return [];
  }

  const byDate = winningSeriesExceptions(series.id, exceptions);
  const items: Task[] = [];
  const recurrence = series.recurrence;

  if (countsFromCompletion(recurrence)) {
    // A completion-based series has one pending item derived from its
    // exception history; it never expands as a fixed calendar grid.
    const pending = completionPendingFromWinners(series, byDate);
    if (pending) {
      // Anchor both the displayed pending item and its projections on the date
      // it is actually shown on (an overdue item is shown on today), so the
      // projected dates match completionNextAfterPending and never duplicate
      // the pending card on its own day. A pending exception moved to
      // Unscheduled keeps its null plannedDate and stays out of day columns.
      const pendingIsUnscheduled =
        pending.kind === 'exception' && pending.task.plannedDate == null;
      const pendingDate = completionPendingPlannedDate(pending, options.today);
      if (
        !pendingIsUnscheduled &&
        pendingDate >= rangeStart &&
        pendingDate <= rangeEnd
      ) {
        items.push({ ...pending.task, plannedDate: pendingDate });
      }

      if (options.projectFrom) {
        const until = effectiveUntil(recurrence);
        const last = until !== null && until < rangeEnd ? until : rangeEnd;
        // The first projected date is the one the picker preview announces (and
        // the toast when the pending item is completed on the day it is shown),
        // so derive it from the already-resolved pending state instead of
        // recomputing the exception history; later projections follow the same
        // `every` cadence from it.
        const completionDay = completionPendingCompletionDay(pending, options.today);
        const next = completionNextPendingAfterDone(
          series,
          byDate,
          pending.task,
          pending.occurrenceDate,
          combineDateKeyAndTime(completionDay, '12:00'),
        );
        let date = next ? next.task.plannedDate ?? next.occurrenceDate : null;
        if (date !== null) {
          if (date < options.projectFrom) {
            const steps = Math.max(
              1,
              Math.ceil(daysBetween(date, options.projectFrom) / recurrence.every),
            );
            date = addDaysToKey(date, steps * recurrence.every);
          }
          if (date < rangeStart) {
            const steps = Math.max(
              1,
              Math.ceil(daysBetween(date, rangeStart) / recurrence.every),
            );
            date = addDaysToKey(date, steps * recurrence.every);
          }
          let guard = 0;
          for (; date <= last; date = addDaysToKey(date, recurrence.every)) {
            if (++guard > MAX_EXPANDED_DAYS) break;
            // Projections are always later dates: never emit a row at or before
            // the pending occurrence. An unscheduled pending exception is not
            // shown on a day, so its stale occurrence date must not suppress
            // projections computed from completing it today.
            if ((!pendingIsUnscheduled && date <= pendingDate) || byDate.has(date)) continue;
            items.push({
              ...makeVirtualOccurrence(series, date),
              plannedDate: date,
              projected: true,
              pendingId: pending.task.id,
            });
          }
        }
      }
    }
  } else {
    const first = series.plannedDate > rangeStart ? series.plannedDate : rangeStart;
    const until = effectiveUntil(recurrence);
    const last = until !== null && until < rangeEnd ? until : rangeEnd;

    let guard = 0;
    for (let date = first; date <= last; date = addDaysToKey(date, 1)) {
      if (++guard > MAX_EXPANDED_DAYS) break;
      if (!matchesRule(recurrence, series.plannedDate, date)) continue;
      // An exception replaces only its own occurrence (by occurrenceDate). A moved
      // exception keeps the target date's regular occurrence intact, so do not
      // suppress rule dates that merely equal some exception's plannedDate.
      if (byDate.has(date)) continue;
      items.push(makeVirtualOccurrence(series, date));
    }
  }

  for (const exception of byDate.values()) {
    if (exception.deletedAt || !exception.plannedDate) continue;
    if (exception.plannedDate < rangeStart || exception.plannedDate > rangeEnd) continue;
    if (!items.some((item) => item.id === exception.id)) items.push(exception);
  }

  return items;
}

export function ruleSummary(recurrence: Recurrence | null | undefined): string {
  if (!recurrence) return 'Does not repeat';

  if (countsFromCompletion(recurrence)) {
    return recurrence.every === 1
      ? 'Every day after completion'
      : `Every ${recurrence.every} days after completion`;
  }

  if (recurrence.type === 'daily') {
    return recurrence.every === 1 ? 'Every day' : `Every ${recurrence.every} days`;
  }

  if (recurrence.type === 'weekly') {
    const labels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    return `Every ${recurrence.weekdays.map((day) => labels[day - 1]).join(', ')}`;
  }

  return `Monthly on day ${recurrence.day}`;
}


export function filterWorkflowTasks(tasks: Task[]): Task[] {
  const unique = uniqueTasksById(tasks);
  const hidden = new Set<string>();

  for (const task of unique) {
    if (task.deletedAt || (task.recurrence && !task.seriesId)) hidden.add(task.id);
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const task of unique) {
      if (task.parentId && hidden.has(task.parentId) && !hidden.has(task.id)) {
        hidden.add(task.id);
        changed = true;
      }
    }
  }

  return unique.filter((task) => !hidden.has(task.id));
}


export function uniqueTasksById(tasks: Task[]): Task[] {
  const byId = new Map<string, Task>();
  for (const task of tasks) byId.set(task.id, task);
  return Array.from(byId.values());
}
