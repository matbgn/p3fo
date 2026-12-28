/**
 * Sprint domain types and pure helpers.
 *
 * This module must stay free of React and of any app-only import so it can be
 * reused by the HTTP server's auto-close scheduler.
 */

import { resolveCompletedAtMs } from './metrics.js';
import { zonedTimeToUtc } from './zoned-time.js';

export type SprintStatus = 'draft' | 'active' | 'closed';
export type SprintOutcome = 'done' | 'carried' | 'backlog' | 'dropped';
export type SprintAutoClosePolicy = 'preselected' | 'storyboard' | 'carry-all' | 'backlog-all';

export const DEFAULT_THEORETICAL_THROUGHPUT = 70;
export const DEFAULT_PRACTICE_PCT = 60;
export const DEFAULT_GRACE_HOURS = 24;
export const DEFAULT_WORKING_DAYS = 20;

export interface SprintTaskSource {
  id: string;
  title: string;
  triageStatus: string;
  impact?: boolean;
  category?: string;
  difficulty?: number;
  sprintTarget?: boolean;
  terminationDate?: number | string | null;
  completedAt?: number | string | null;
  createdAt?: number | string | null;
  updatedAt?: number | string | null;
  /** Soft-deleted tombstones are excluded from every sprint calculation. */
  deletedAt?: number | string | null;
  userId?: string | null;
  parentId?: string | null;
  priority?: number | null;
}

export interface SprintTaskLike {
  id: string;
  title: string;
  triageStatus: string;
  impact?: boolean;
  category?: string;
  difficulty?: number;
  sprintTarget?: boolean;
  terminationDate?: number | string | null;
  completedAt?: number | string | null;
  createdAt?: number | string | null;
  updatedAt?: number | string | null;
  userId?: string | null;
  parentId?: string | null;
  children?: string[];
  priority?: number;
}

export interface SprintScopeItem {
  taskId: string;
  title: string;
  points: number;
  userId: string | null;
  statusAtCommit: string;
  outcome?: SprintOutcome;
  pointsAtClose?: number;
  carriedToSprintId?: string | null;
}

export interface SprintImpediment {
  id: string;
  label: string;
  days: number;
  userId?: string;
  source?: 'manual' | 'traveler' | 'holiday';
}

export interface SprintCapacity {
  theoreticalPoints: number;
  practicePct: number;
  eftCount: number;
  workingDays: number;
  impediments: SprintImpediment[];
  impedimentDays: number;
  costPerDayPct: number;
  correctedPct: number;
  targetPoints: number;
}

export interface SprintMetrics {
  committedPoints: number;
  scopeDonePoints: number;
  openPoints: number;
  carriedPoints: number;
  unplannedDonePoints: number;
  achievedPoints: number;
  lastTheoreticalPoints: number;
  errorPct: number;
  velocity: number;
  completionPct: number;
  remainingToTarget: number;
}

export interface SprintWellbeingAggregate {
  count: number;
  meanRaw: number;
  score: number;
  updatedAt: string;
}

export interface SprintWellbeingStatus {
  answered: boolean;
  /** The caller's own answers, only while they are allowed to edit them. */
  answers?: number[];
  /** Whether the contributor may create or edit their response for this sprint. */
  editable: boolean;
  aggregate: SprintWellbeingAggregate | null;
}

export interface SprintRetro {
  /**
   * Legacy shared retro notes, kept for sprints captured before per-person
   * contributions. New entries are stored per user in
   * `SprintRetroContribution`; the closing report shows those and falls back
   * to these shared fields only when no contribution exists.
   */
  /** Glad / Sad / Mad and interactions between people. */
  gladSadMad?: string;
  /** Points that led to schedule or goal deviations, and solutions found. */
  deviations?: string;
  /** Ways to improve comfort and efficiency, tools and processes. */
  improvements?: string;
  /** Particularly appreciated situations. */
  appreciated?: string;
  /** Follow-up actions. */
  todos?: string;
  checklist: Record<string, boolean>;
  wellbeing?: SprintWellbeingAggregate;
}

/** Retro text field key, excluding the separately rendered checklist/wellbeing. */
export type SprintRetroTextField = keyof Omit<SprintRetro, 'checklist' | 'wellbeing'>;

/**
 * Ordered retro text fields. Shared by the editable ceremony and the read-only
 * snapshot so a field added here appears in both; a separate hardcoded list on
 * either surface could silently omit a new field.
 */
export const SPRINT_RETRO_FIELDS: ReadonlyArray<{
  key: SprintRetroTextField;
  label: string;
}> = [
  { key: 'gladSadMad', label: 'Glad–Sad–Mad & interactions between people' },
  {
    key: 'deviations',
    label: 'Points that led to schedule or goal deviations, and solutions found',
  },
  { key: 'improvements', label: 'Ways to improve comfort and efficiency, tools and processes' },
  { key: 'appreciated', label: 'Particularly appreciated situations' },
  { key: 'todos', label: 'Follow-up actions (TODOs)' },
];

/** The five free-text fields one user contributes to a sprint retrospective. */
export type SprintRetroContributionFields = Record<SprintRetroTextField, string>;

/**
 * One user's attributed retrospective contribution for a sprint. The author is
 * resolved to a trigram/username at read time; the raw text is what the user
 * wrote and is only revealed to the team once the sprint is closed.
 */
export type SprintRetroContribution = SprintRetroContributionFields & {
  sprintId: string;
  userId: string;
  trigram?: string | null;
  username?: string | null;
  updatedAt: string;
};

/**
 * One stored contribution as it appears in a workspace backup. The owning scope
 * is carried by the export/import call (backups are scoped), so it is not
 * repeated on every row.
 */
export interface SprintRetroContributionExport {
  sprintId: string;
  userId: string;
  fields: SprintRetroContributionFields;
  updatedAt: string;
}

/** Hard cap per field so a pasted document cannot bloat the sprint store. */
export const RETRO_CONTRIBUTION_MAX_LENGTH = 4000;

/** Trim and bound a contribution payload, keeping every field a string. */
export function normalizeRetroContribution(
  input: Record<string, unknown> | null | undefined,
): SprintRetroContributionFields {
  const result = {} as SprintRetroContributionFields;
  for (const { key } of SPRINT_RETRO_FIELDS) {
    const value = input?.[key];
    result[key] =
      typeof value === 'string' ? value.trim().slice(0, RETRO_CONTRIBUTION_MAX_LENGTH) : '';
  }
  return result;
}

export interface GroupedRetroContribution {
  key: SprintRetroTextField;
  label: string;
  entries: Array<{
    userId: string;
    trigram: string;
    username: string;
    text: string;
    updatedAt: string;
  }>;
}

/** Group attributed contributions by prompt, dropping empty entries. */
export function groupRetroContributions(
  contributions: SprintRetroContribution[],
): GroupedRetroContribution[] {
  return SPRINT_RETRO_FIELDS.map(({ key, label }) => ({
    key,
    label,
    entries: contributions
      .map((contribution) => ({
        userId: contribution.userId,
        trigram: contribution.trigram?.trim() || '',
        username: contribution.username?.trim() || '',
        text: (contribution[key] ?? '').trim(),
        updatedAt: contribution.updatedAt,
      }))
      .filter((entry) => entry.text.length > 0)
      .sort((left, right) =>
        (left.trigram || left.username).localeCompare(right.trigram || right.username),
      ),
  }));
}

/** The per-viewer retrospective state returned by `getSprintRetro`. */
export interface SprintRetroStatus {
  /** The caller's own draft; editable while the sprint is active. */
  mine: SprintRetroContribution | null;
  /** Every contributor's notes; populated only once the sprint is closed. */
  contributions: SprintRetroContribution[];
}

/** A stored contribution row before trigram/username attribution. */
export interface SprintRetroContributionRecordLike {
  userId: string;
  fields: Record<string, string>;
  updatedAt: string;
}

/** The author attribution resolved for one contributor. */
export interface SprintRetroAuthor {
  trigram?: string | null;
  username?: string | null;
}

/** Attach the sprint, author and bounded fields to a stored contribution row. */
export function toSprintRetroContribution(
  sprintId: string,
  record: SprintRetroContributionRecordLike,
  author: SprintRetroAuthor | null | undefined,
): SprintRetroContribution {
  return {
    sprintId,
    userId: record.userId,
    trigram: author?.trigram ?? null,
    username: author?.username ?? null,
    ...normalizeRetroContribution(record.fields),
    updatedAt: record.updatedAt,
  };
}

/**
 * Whether every contributor's attributed notes are revealed for this status.
 * The closing report reveals everyone's notes only once the sprint is closed;
 * before that only the caller's own draft is visible. Kept as one predicate so
 * the status builder, the HTTP route's author resolution and the browser adapter
 * cannot disagree about when the reveal happens.
 */
export function isRetroRevealed(status: SprintStatus): boolean {
  return status === 'closed';
}

/**
 * Compose the per-viewer retro status from stored contributions. The reveal
 * rule — the caller's own draft at any time, everyone's attributed notes only
 * once the sprint is closed — lives here so the HTTP route and the browser
 * adapter cannot drift and leak pre-close notes.
 */
export function buildSprintRetroStatus(params: {
  sprintId: string;
  status: SprintStatus;
  viewerId: string;
  records: readonly SprintRetroContributionRecordLike[];
  authors: ReadonlyMap<string, SprintRetroAuthor | null | undefined>;
}): SprintRetroStatus {
  const { sprintId, status, viewerId, records, authors } = params;
  const mineRecord = records.find((record) => record.userId === viewerId);
  return {
    mine: mineRecord
      ? toSprintRetroContribution(sprintId, mineRecord, authors.get(viewerId))
      : null,
    contributions:
      isRetroRevealed(status)
        ? records.map((record) =>
            toSprintRetroContribution(sprintId, record, authors.get(record.userId)),
          )
        : [],
  };
}

export const WHO5_QUESTIONS = [
  'I have felt cheerful and in good spirits',
  'I have felt calm and relaxed',
  'I have felt active and vigorous',
  'I woke up feeling fresh and rested',
  'My daily life has been filled with things that interest me',
] as const;

export const WHO5_OPTIONS: { value: number; label: string }[] = [
  { value: 5, label: 'All of the time' },
  { value: 4, label: 'Most of the time' },
  { value: 3, label: 'More than half of the time' },
  { value: 2, label: 'Less than half of the time' },
  { value: 1, label: 'Some of the time' },
  { value: 0, label: 'At no time' },
];

export function who5RawScore(answers: number[]): number {
  return answers.reduce((acc, value) => acc + (Number(value) || 0), 0);
}

/**
 * Whether a WHO-5 response may be created or edited for a sprint status. A
 * first submission is still accepted on a closed sprint, but an existing
 * response can no longer be changed once the sprint closes. Kept as one
 * predicate so the HTTP route, the browser adapter and the ceremony overlay
 * cannot disagree about when an edit is rejected.
 */
export function canEditWellbeingResponse(
  status: SprintStatus,
  hasExistingResponse: boolean,
): boolean {
  return !hasExistingResponse || status !== 'closed';
}

/**
 * Aggregate anonymous WHO-5 answers. The result is all the team sees; a user's
 * own answers are returned to that contributor only so they can edit them
 * before close. A single respondent is enough (a solo team's score is still
 * meaningful); the result is `null` only when nobody has answered.
 */
export function buildWellbeingAggregate(
  answersByUser: number[][],
): SprintWellbeingAggregate | null {
  if (answersByUser.length === 0) return null;
  const aggregate = aggregateWellbeing(answersByUser);
  return aggregate.count === 0 ? null : aggregate;
}

/**
 * Compose the per-caller well-being status. The exposure rule lives here so the
 * HTTP routes and the browser adapter cannot drift: the aggregate is always
 * team-level, and a caller's own answers are returned only while an existing
 * response is still editable (a first submission on a closed sprint is accepted
 * but never echoed back as editable).
 */
export function buildWellbeingStatus(params: {
  status: SprintStatus;
  hasResponse: boolean;
  ownAnswers?: number[];
  allAnswers: number[][];
}): SprintWellbeingStatus {
  const answersEditable = params.hasResponse && canEditWellbeingResponse(params.status, true);
  return {
    answered: params.hasResponse,
    ...(answersEditable && params.ownAnswers ? { answers: [...params.ownAnswers] } : {}),
    editable: canEditWellbeingResponse(params.status, params.hasResponse),
    aggregate: buildWellbeingAggregate(params.allAnswers),
  };
}

export function aggregateWellbeing(
  answersByUser: number[][],
  updatedAt = new Date().toISOString(),
): SprintWellbeingAggregate {
  const valid = answersByUser.filter((answers) => answers.length === WHO5_QUESTIONS.length);
  if (valid.length === 0) {
    return { count: 0, meanRaw: 0, score: 0, updatedAt };
  }
  const meanRaw =
    valid.reduce((acc, answers) => acc + who5RawScore(answers), 0) / valid.length;
  return {
    count: valid.length,
    meanRaw: Math.round(meanRaw * 100) / 100,
    score: Math.round(meanRaw * 4 * 10) / 10,
    updatedAt,
  };
}

export interface SprintAutoClose {
  enabled: boolean;
  graceHours: number;
  dueAt: number;
  policy: SprintAutoClosePolicy;
  createNextDraft: boolean;
  notify: boolean;
  /** Capacity policy captured when the sprint was armed, used for the next draft. */
  nextDraftCapacity?: SprintCapacity;
  armedBy: string;
  armedAt: string;
  status: 'armed' | 'skipped' | 'applied';
  lastRunAt?: string;
  lastRunBy?: 'auto' | string;
}

export interface SprintEntity {
  id: string;
  name: string;
  goal: string;
  status: SprintStatus;
  startDate: string;
  endDate: string;
  createdAt: string;
  updatedAt: string;
  closedAt?: string;
  closedBy?: 'manual' | 'auto';
  scope: SprintScopeItem[];
  capacity: SprintCapacity;
  metrics: SprintMetrics;
  retro?: SprintRetro;
  autoClose?: SprintAutoClose;
  /** Immutable artifacts captured when the sprint closes. */
  snapshot?: SprintSnapshot;
  /** Driving-metrics record captured at close. */
  drivingMetrics?: SprintDrivingMetrics;
}

export interface SprintStateEntity {
  scopeCircleId?: string | null;
  activeSprintId: string | null;
  draftSprintId: string | null;
  sprints: SprintEntity[];
  updatedAt?: string;
}

export interface BurndownPoint {
  date: string;
  remaining: number;
  ideal: number;
}

export type SprintCurationAutoCheckId =
  | 'doneOpenSubtasks'
  | 'blocked'
  | 'stale'
  | 'backlog'
  | 'overEightPoints'
  | 'outsideSprintTargets'
  | 'missingPriority'
  | 'missingPoints';

export interface SprintCurationSample {
  id: string;
  title: string;
}

export interface SprintCurationCheck {
  id: SprintCurationAutoCheckId;
  count: number;
  samples: SprintCurationSample[];
}

export interface SprintCurationReport {
  capturedAt: string;
  checks: SprintCurationCheck[];
  /** Tasks marked done inside the sprint scope. */
  doneInSprint: number;
  donePointsInSprint: number;
  /** Tasks completed in the sprint window, including unplanned work. */
  doneInWindow: number;
}

export interface SprintSnapshot {
  capturedAt: string;
  burndown: BurndownPoint[];
  curation: SprintCurationReport;
}

/**
 * One row of the Driving Metrics record (DX Core 4 / DORA / WHO-5). Captured
 * when a sprint closes so history shows the numbers as they stood that day.
 */
export interface SprintDrivingMetrics {
  capturedAt: string;
  /** High-impact task achievement per EFT per week. */
  speed: number;
  speedGoal: number;
  completedHighImpactTasks?: number;
  /** Change failure rate (incidents on delivery). */
  quality: number;
  qualityGoal: number;
  /** Team effectiveness score (QLI / DXI). */
  effectiveness: number | null;
  effectivenessGoal: number;
  /** Share of tracked time spent on new capabilities. */
  impact: number;
  impactGoal: number;
  /** Team WHO-5 aggregate; null when nobody answered. */
  who5: number | null;
  who5Count?: number;
  /** `close` = computed by P3Fo; `driving-metrics` = imported from an external metrics report. */
  source?: 'close' | 'driving-metrics';
}

/** A manually entered historical Driving Metrics report, stored in app settings. */
export interface ManualDrivingMetricsReport extends SprintDrivingMetrics {
  id: string;
  label?: string;
}

export interface ChecklistItem {
  id: string;
  group: 'curation' | 'goal';
  label: string;
}

export const SPRINT_CURATION_STALE_DAYS = 30;
export const SPRINT_CURATION_MAX_POINTS = 8;
export const SPRINT_CURATION_SAMPLE_LIMIT = 3;

export const SPRINT_AUTO_CHECKS: {
  id: SprintCurationAutoCheckId;
  label: string;
  hint: string;
}[] = [
  {
    id: 'doneOpenSubtasks',
    label: 'Done cards with open sub-tasks',
    hint: 'Close or move the remaining sub-tasks before archiving.',
  },
  {
    id: 'blocked',
    label: 'Blocked cards',
    hint: 'Unblock, split, or move them to the backlog.',
  },
  {
    id: 'stale',
    label: `Cards without updates for ${SPRINT_CURATION_STALE_DAYS} days`,
    hint: 'Re-plan or close cards that no longer move.',
  },
  {
    id: 'backlog',
    label: 'Backlog cards',
    hint: 'Cure or postpone the backlog before the next planning.',
  },
  {
    id: 'overEightPoints',
    label: 'Cards over 8 points',
    hint: 'Split them into outcomes that fit one sprint.',
  },
  {
    id: 'outsideSprintTargets',
    label: 'Sprint targets outside this sprint',
    hint: 'Clear stale sprint labels from the Storyboard.',
  },
  {
    id: 'missingPriority',
    label: 'Cards without priority',
    hint: 'Run the Storyboard prioritization.',
  },
  {
    id: 'missingPoints',
    label: 'Cards without points',
    hint: 'Set points and labels before planning.',
  },
];

export const SPRINT_CHECKLIST: ChecklistItem[] = [
  { id: 'curation.retro', group: 'curation', label: 'Introduce retro follow-ups in the kanban or backlog' },
  { id: 'curation.externalIssues', group: 'curation', label: 'Import external issues that need tracking cards' },
  { id: 'curation.prs', group: 'curation', label: 'Cure stuck pull requests' },
  { id: 'curation.celebration', group: 'curation', label: 'Add done sprint goals to Celebration' },
  { id: 'goal.connect', group: 'goal', label: 'Connect to Strategies and Priorities' },
  { id: 'goal.prioritization', group: 'goal', label: 'Update Storyboard prioritization' },
  { id: 'goal.points', group: 'goal', label: 'Update Storyboard points and labels' },
  { id: 'goal.set', group: 'goal', label: 'Set Sprint Goals from Storyboard and company priorities' },
  { id: 'goal.resources', group: 'goal', label: 'Check Resources until the next planning' },
  { id: 'goal.backlog', group: 'goal', label: 'Add cards from unassigned Backlog if needed' },
];

/**
 * Persisted checklist ids that were genuinely renamed. Only these are migrated;
 * removed ids are never positionally remapped onto a surviving item, because a
 * checked removed item would otherwise silently transfer to an unrelated check.
 */
const LEGACY_CHECKLIST_ID_RENAMES: Record<string, string> = {
  // `curation.zammad` was renamed when the import moved off Zammad.
  'curation.zammad': 'curation.externalIssues',
};

/**
 * Keep persisted sprint checklists stable when item ids change. Only explicit
 * renames are migrated; unknown ids (removed items) are left untouched rather
 * than guessed, so removing a checklist item cannot move a checked state onto
 * another item.
 */
export function reconcileChecklist(
  checklist: Record<string, boolean> | undefined,
): Record<string, boolean> {
  if (!checklist) return {};

  const next = { ...checklist };
  for (const [legacyId, target] of Object.entries(LEGACY_CHECKLIST_ID_RENAMES)) {
    if (!(legacyId in next)) continue;
    // A current value already at the target wins over the legacy rename.
    if (!(target in next)) next[target] = next[legacyId];
    delete next[legacyId];
  }

  return next;
}

export function sprintNameFor(startDate: string, endDate: string): string {
  return `Sprint ${startDate} → ${endDate}`;
}

export function createEmptySprintState(scopeCircleId?: string | null): SprintStateEntity {
  return { scopeCircleId: scopeCircleId ?? null, activeSprintId: null, draftSprintId: null, sprints: [] };
}

export function createEmptyMetrics(): SprintMetrics {
  return {
    committedPoints: 0,
    scopeDonePoints: 0,
    openPoints: 0,
    carriedPoints: 0,
    unplannedDonePoints: 0,
    achievedPoints: 0,
    lastTheoreticalPoints: 0,
    errorPct: 0,
    velocity: 0,
    completionPct: 0,
    remainingToTarget: 0,
  };
}

export function roundPoints(value: number): number {
  return Math.round(value * 100) / 100;
}

export function indexTasks(tasks: SprintTaskLike[]): Map<string, SprintTaskLike> {
  return new Map(tasks.map((task) => [task.id, task]));
}

/**
 * Project one task row onto the pure sprint shape. `children` is supplied by the
 * caller because it is derived from the whole list (`parentId` is the source of
 * truth). Every field is normalized here so the persistence projection
 * (`buildSprintTasks`) and the live client projection (`toSprintTask` in
 * `useSprints`) cannot drift and make the ceremony and closed-sprint numbers
 * disagree.
 */
export function toSprintTask(
  source: SprintTaskSource,
  children: string[] = [],
): SprintTaskLike {
  return {
    id: source.id,
    title: source.title,
    triageStatus: source.triageStatus,
    impact: source.impact,
    category: source.category,
    difficulty: source.difficulty,
    sprintTarget: source.sprintTarget,
    terminationDate: toMillis(source.terminationDate),
    completedAt: toMillis(source.completedAt),
    createdAt: toMillis(source.createdAt),
    updatedAt: toMillis(source.updatedAt),
    userId: source.userId ?? null,
    parentId: source.parentId ?? null,
    children,
    // Unset priority is the app-wide default 0, so browser and server ordering
    // (sortByStoryboard) agree instead of treating null as +Infinity.
    priority: source.priority ?? 0,
  };
}

/**
 * Build the pure sprint view of persistence entities. Shared by the server
 * scheduler and the browser adapter so both see the same task graph.
 */
export function buildSprintTasks(entities: SprintTaskSource[]): SprintTaskLike[] {
  // Soft-deleted tombstones stay in persistence for recurrence, but they are not
  // part of any sprint graph (scope, burndown, curation, metrics).
  const active = entities.filter((entity) => !entity.deletedAt);
  const childrenByParent = new Map<string, string[]>();
  active.forEach((entity) => {
    if (!entity.parentId) return;
    const list = childrenByParent.get(entity.parentId) ?? [];
    list.push(entity.id);
    childrenByParent.set(entity.parentId, list);
  });
  return active.map((entity) =>
    toSprintTask(entity, childrenByParent.get(entity.id) ?? []),
  );
}

/** Recursive points for a task, counting its children's points instead of its own. */
export function totalPoints(taskId: string, byId: Map<string, SprintTaskLike>, seen = new Set<string>()): number {
  if (seen.has(taskId)) return 0;
  seen.add(taskId);
  const task = byId.get(taskId);
  if (!task) return 0;
  if (task.children && task.children.length > 0) {
    return task.children.reduce((acc, childId) => acc + totalPoints(childId, byId, seen), 0);
  }
  return task.difficulty ?? 0;
}

export function buildScopeSnapshot(
  taskIds: string[],
  tasks: SprintTaskLike[],
): SprintScopeItem[] {
  const byId = indexTasks(tasks);
  const selected = new Set(taskIds);
  return taskIds
    .map((id) => byId.get(id))
    .filter((task): task is SprintTaskLike => Boolean(task))
    .filter((task) => {
      if (!task.parentId) return true;
      return !selected.has(task.parentId);
    })
    .map((task) => ({
      taskId: task.id,
      title: task.title,
      points: roundPoints(totalPoints(task.id, byId)),
      userId: task.userId ?? null,
      statusAtCommit: task.triageStatus,
    }));
}

export function sumScopePoints(scope: SprintScopeItem[]): number {
  return roundPoints(scope.reduce((acc, item) => acc + (item.points || 0), 0));
}

/**
 * Default outcome for a closed scope item without an explicit outcome. Older
 * (reconstructed) sprints predate per-item outcomes, so a task already Done at
 * commit is treated as done rather than silently carried. The history counters
 * and the per-item labels share this resolver so they cannot disagree.
 */
export function resolveScopeOutcome(item: SprintScopeItem): SprintOutcome {
  return item.outcome ?? (item.statusAtCommit === 'Done' ? 'done' : 'carried');
}

/**
 * Map a closed sprint scope to the derived task `sprintTarget` flags. A task is
 * a sprint target only while its final outcome is `carried` into the next
 * sprint. Every close path — manual HTTP close, auto-close sweep, browser close
 * and the closed-sprint repair — derives the flags through this one function so
 * the outcome → flag rule cannot drift between writers.
 */
export function scopeSprintTargetUpdates(
  scope: SprintScopeItem[],
): { id: string; sprintTarget: boolean }[] {
  return scope.map((item) => ({
    id: item.taskId,
    // Share the history view's resolver so a legacy item without an explicit
    // outcome is not shown as carried while its derived flag says otherwise.
    sprintTarget: resolveScopeOutcome(item) === 'carried',
  }));
}

export function computeImpedimentSummary(
  impediments: SprintImpediment[],
  practicePct: number,
  eftCount: number,
  workingDays: number,
): { impedimentDays: number; costPerDayPct: number; correctedPct: number } {
  const days = roundPoints(impediments.reduce((acc, item) => acc + (Number(item.days) || 0), 0));
  const safeEft = Math.max(eftCount, 0.01);
  const safeDays = Math.max(workingDays, 1);
  const costPerDayPct = practicePct / safeEft / safeDays;
  const correctedPct = Math.max(0, practicePct - days * costPerDayPct);
  return {
    impedimentDays: days,
    costPerDayPct,
    correctedPct,
  };
}

export function computeCapacity(input: {
  theoreticalPoints?: number;
  practicePct?: number;
  eftCount?: number;
  workingDays?: number;
  impediments?: SprintImpediment[];
}): SprintCapacity {
  const theoreticalPoints = input.theoreticalPoints ?? DEFAULT_THEORETICAL_THROUGHPUT;
  const rawPracticePct = input.practicePct ?? DEFAULT_PRACTICE_PCT;
  // Accept both 0.6 and 60 from older drafts; the UI always edits full points.
  const practicePct = rawPracticePct > 0 && rawPracticePct <= 1 ? rawPracticePct * 100 : rawPracticePct;
  // EFT is a count, not a percentage. Legacy percentage conversion belongs in
  // the import/migration path; guessing here corrupts teams with more than 5 EFT.
  const eftCount = Math.max(input.eftCount ?? 1, 0.01);
  const workingDays = Math.max(input.workingDays ?? DEFAULT_WORKING_DAYS, 1);
  const impediments = input.impediments ?? [];
  const summary = computeImpedimentSummary(impediments, practicePct, eftCount, workingDays);
  return {
    theoreticalPoints,
    practicePct,
    eftCount,
    workingDays,
    impediments,
    ...summary,
    targetPoints: roundPoints((theoreticalPoints * summary.correctedPct) / 100),
  };
}

/** Count weekdays in an inclusive YYYY-MM-DD range. Server-safe fallback. */
export function countWeekdays(startDate: string, endDate: string): number {
  const start = parseDateOnly(startDate);
  const end = parseDateOnly(endDate);
  if (!start || !end || end < start) return 0;
  let count = 0;
  const cursor = new Date(start.getTime());
  while (cursor <= end) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) count += 1;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return count;
}

export function parseDateOnly(value: string | null | undefined): Date | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return null;
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

export function toDateOnly(value: Date | number | string): string {
  const date = value instanceof Date ? value : new Date(value);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDaysToDateOnly(value: string, days: number): string {
  const date = parseDateOnly(value);
  if (!date) return value;
  date.setUTCDate(date.getUTCDate() + days);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function nextWorkingDay(value: string): string {
  let candidate = addDaysToDateOnly(value, 1);
  for (let i = 0; i < 14; i += 1) {
    const date = parseDateOnly(candidate);
    if (date && date.getUTCDay() !== 0 && date.getUTCDay() !== 6) return candidate;
    candidate = addDaysToDateOnly(candidate, 1);
  }
  return candidate;
}

export function daysBetweenInclusive(startDate: string, endDate: string): number {
  const start = parseDateOnly(startDate);
  const end = parseDateOnly(endDate);
  if (!start || !end) return 0;
  return Math.floor((end.getTime() - start.getTime()) / 86_400_000) + 1;
}

function toMillis(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

export function isDoneInRange(
  task: SprintTaskLike,
  startMs: number,
  endMs: number,
): boolean {
  if (task.triageStatus !== 'Done') return false;
  // Shared completion-time rule; a Done task without a completion timestamp
  // carries no achievement time and is excluded.
  const doneAt = resolveCompletedAtMs(task);
  if (doneAt === undefined) return false;
  return doneAt >= startMs && doneAt <= endMs;
}

/** A terminal task cannot be carried into another sprint. */
export function isTerminalTask(
  task: Pick<SprintTaskLike, 'triageStatus'> | undefined,
): boolean {
  if (!task) return false;
  return (
    task.triageStatus === 'Done' ||
    task.triageStatus === 'Dropped' ||
    task.triageStatus === 'Archived'
  );
}

export function rangeBounds(
  startDate: string,
  endDate: string,
  timeZone = 'Europe/Zurich',
): { startMs: number; endMs: number } {
  const start = parseDateOnly(startDate);
  const end = parseDateOnly(endDate);
  if (!start || !end) return { startMs: 0, endMs: 0 };
  const startMs = zonedTimeToUtc(
    start.getUTCFullYear(),
    start.getUTCMonth() + 1,
    start.getUTCDate(),
    0,
    0,
    0,
    timeZone,
  );
  const endMs =
    zonedTimeToUtc(
      end.getUTCFullYear(),
      end.getUTCMonth() + 1,
      end.getUTCDate(),
      23,
      59,
      59,
      timeZone,
    ) + 999;
  return { startMs, endMs };
}

/**
 * Scope items whose task is marked Done inside the sprint window. Shared by the
 * sprint metrics and the curation report so "done in this sprint" cannot drift.
 */
export function scopeDoneInWindow(
  sprint: SprintEntity,
  byId: Map<string, SprintTaskLike>,
  startMs: number,
  endMs: number,
): SprintScopeItem[] {
  return sprint.scope.filter((item) => {
    const task = byId.get(item.taskId);
    return task ? isDoneInRange(task, startMs, endMs) : false;
  });
}

export function computeSprintMetrics(
  sprint: SprintEntity,
  tasks: SprintTaskLike[],
  previousTargetPoints = 0,
  timeZone = 'Europe/Zurich',
): SprintMetrics {
  const byId = indexTasks(tasks);
  const { startMs, endMs } = rangeBounds(sprint.startDate, sprint.endDate, timeZone);
  const committedPoints = sumScopePoints(sprint.scope);

  const scopeIds = new Set(sprint.scope.map((item) => item.taskId));
  let scopeDonePoints = 0;
  scopeDoneInWindow(sprint, byId, startMs, endMs).forEach((item) => {
    scopeDonePoints += item.points;
  });

  const achievedPoints = roundPoints(
    tasks
      .filter((task) => !task.parentId)
      .filter((task) => task.impact === true)
      .filter((task) => (task.category ?? '') !== 'Admin')
      .filter((task) => isDoneInRange(task, startMs, endMs))
      .reduce((acc, task) => acc + totalPoints(task.id, byId), 0),
  );

  const unplannedDonePoints = roundPoints(
    tasks
      .filter((task) => !task.parentId)
      .filter((task) => !scopeIds.has(task.id))
      .filter((task) => isDoneInRange(task, startMs, endMs))
      .reduce((acc, task) => acc + totalPoints(task.id, byId), 0),
  );

  const carriedPoints = roundPoints(
    sprint.scope
      .filter((item) =>
        // Only a closed sprint can default a missing outcome to `carried`; an
        // open/draft sprint without an explicit outcome has not been carried.
        // Share the resolver so this cannot disagree with the flags/labels.
        (sprint.status === 'closed' ? resolveScopeOutcome(item) : item.outcome) === 'carried',
      )
      .reduce((acc, item) => acc + (item.pointsAtClose ?? item.points), 0),
  );

  const openPoints = roundPoints(Math.max(0, committedPoints - scopeDonePoints));
  const eftCount = Math.max(sprint.capacity.eftCount, 0.01);
  const lastTheoreticalPoints = previousTargetPoints;
  const errorPct = lastTheoreticalPoints > 0
    ? ((achievedPoints - lastTheoreticalPoints) / lastTheoreticalPoints) * 100
    : 0;

  return {
    committedPoints,
    scopeDonePoints: roundPoints(scopeDonePoints),
    openPoints,
    carriedPoints,
    unplannedDonePoints,
    achievedPoints,
    lastTheoreticalPoints,
    errorPct: Math.round(errorPct * 10) / 10,
    velocity: roundPoints(achievedPoints / eftCount),
    completionPct: committedPoints > 0 ? Math.round((scopeDonePoints / committedPoints) * 1000) / 10 : 0,
    remainingToTarget: roundPoints(Math.max(0, sprint.capacity.targetPoints - achievedPoints)),
  };
}

export function buildBurndown(
  sprint: SprintEntity,
  tasks: SprintTaskLike[],
  timeZone = 'Europe/Zurich',
): BurndownPoint[] {
  const byId = indexTasks(tasks);
  const start = parseDateOnly(sprint.startDate);
  const end = parseDateOnly(sprint.endDate);
  if (!start || !end || end < start) return [];
  const { startMs } = rangeBounds(sprint.startDate, sprint.endDate, timeZone);
  const total = Math.max(sprint.capacity.targetPoints, 1);
  const impactTasks = tasks
    .filter((task) => !task.parentId)
    .filter((task) => task.impact === true)
    .filter((task) => (task.category ?? '') !== 'Admin');
  const totalDays = Math.max(1, Math.round((end.getTime() - start.getTime()) / 86_400_000));

  // Start at the target on the first sprint day. Work completed on a day is
  // subtracted from the next day, so the line never opens below the target.
  const points: BurndownPoint[] = [
    { date: sprint.startDate, remaining: total, ideal: total },
  ];
  for (let offset = 1; offset <= totalDays + 1; offset += 1) {
    const dateOnly = addDaysToDateOnly(sprint.startDate, offset);
    const cursor = parseDateOnly(dateOnly);
    if (!cursor) continue;
    const cutoff = zonedTimeToUtc(
      cursor.getUTCFullYear(),
      cursor.getUTCMonth() + 1,
      cursor.getUTCDate(),
      0,
      0,
      0,
      timeZone,
    );
    const done = impactTasks.reduce((acc, task) => {
      if (task.triageStatus !== 'Done') return acc;
      const doneAt = resolveCompletedAtMs(task);
      if (doneAt === undefined || doneAt < startMs || doneAt >= cutoff) return acc;
      return acc + totalPoints(task.id, byId);
    }, 0);
    points.push({
      date: dateOnly,
      remaining: roundPoints(Math.max(0, total - done)),
      ideal: roundPoints(Math.max(0, total - (total / totalDays) * offset)),
    });
  }
  return points;
}

function curationSample(tasks: SprintTaskLike[]): SprintCurationSample[] {
  return tasks
    .slice(0, SPRINT_CURATION_SAMPLE_LIMIT)
    .map((task) => ({ id: task.id, title: task.title }));
}

function curationCheck(
  id: SprintCurationAutoCheckId,
  tasks: SprintTaskLike[],
): SprintCurationCheck {
  return { id, count: tasks.length, samples: curationSample(tasks) };
}

/**
 * Deterministic data-health report used by the live retro checklist and stored
 * in the sprint snapshot. Anything that can be derived from task state is
 * computed here so the manual checklist can stay general.
 */
export function buildSprintCurationReport(
  sprint: SprintEntity,
  tasks: SprintTaskLike[],
  timeZone = 'Europe/Zurich',
  now = new Date(),
): SprintCurationReport {
  const nowMs = now.getTime();
  const scopeIds = new Set(sprint.scope.map((item) => item.taskId));
  const byId = indexTasks(tasks);
  // Derive the parent/child links from the same list. The curation report is a
  // pure function that callers may feed raw rows; a missing `children` field
  // must not make a parent look childless (which would mis-size its points).
  const childrenByParent = new Map<string, string[]>();
  for (const task of tasks) {
    if (!task.parentId) continue;
    const list = childrenByParent.get(task.parentId) ?? [];
    list.push(task.id);
    childrenByParent.set(task.parentId, list);
  }
  for (const [id, children] of childrenByParent) {
    const task = byId.get(id);
    if (task && (!task.children || task.children.length === 0)) {
      byId.set(id, { ...task, children });
    }
  }
  const active = tasks.filter((task) => !isTerminalTask(task));
  const activeNotBacklog = active.filter((task) => task.triageStatus !== 'Backlog');
  const staleCutoff = nowMs - SPRINT_CURATION_STALE_DAYS * 86_400_000;

  // A Done card is flagged when any of its children is still open. Index the
  // parents once so the check is O(n) instead of scanning every task per card.
  const parentsWithOpenChildren = new Set<string>();
  for (const child of tasks) {
    if (child.parentId && !isTerminalTask(child)) {
      parentsWithOpenChildren.add(child.parentId);
    }
  }
  const doneOpenSubtasks = tasks.filter(
    (task) => task.triageStatus === 'Done' && parentsWithOpenChildren.has(task.id),
  );
  const blocked = active.filter((task) => task.triageStatus === 'Blocked');
  const stale = activeNotBacklog.filter((task) => {
    if (task.triageStatus === 'Blocked') return false;
    const stamp = toMillis(task.updatedAt) ?? toMillis(task.createdAt);
    return stamp !== null && stamp < staleCutoff;
  });
  const backlog = active.filter((task) => task.triageStatus === 'Backlog');
  // Sprint scope, burndown and metrics all size a card by its rolled-up points,
  // so the curation checks must use the same definition. A leaf is capped at 8
  // points in the task model; only a parent whose children sum above 8 can be
  // oversized. Likewise a parent derives its points from its children and must
  // not be reported as "missing points" for the empty field it does not need.
  const overEightPoints = activeNotBacklog.filter(
    (task) => totalPoints(task.id, byId) > SPRINT_CURATION_MAX_POINTS,
  );
  const outsideSprintTargets = active.filter(
    (task) => task.sprintTarget === true && !scopeIds.has(task.id),
  );
  const missingPriority = activeNotBacklog.filter((task) => (task.priority ?? 0) === 0);
  const missingPoints = activeNotBacklog.filter((task) => {
    const indexed = byId.get(task.id);
    if ((indexed?.children?.length ?? 0) > 0) return false;
    return !task.difficulty || task.difficulty <= 0;
  });

  const { startMs, endMs } = rangeBounds(sprint.startDate, sprint.endDate, timeZone);
  // Same completed-scope definition as computeSprintMetrics, so the snapshot's
  // "Goal done" stat and the curation panel cannot show conflicting numbers.
  const doneScope = scopeDoneInWindow(sprint, byId, startMs, endMs);
  // A non-Done task mirrors its due date into `terminationDate`, so only Done
  // tasks count as completions in the window.
  const doneInWindow = tasks.filter((task) =>
    isDoneInRange(task, startMs, endMs),
  ).length;

  // Compute each check into a typed map and drive the report from the shared
  // `SPRINT_AUTO_CHECKS` registry, the same list the panel renders. A check can
  // no longer be listed in one and silently missing from the other (which the
  // panel would render as "all clear"), and the `Record` type makes adding a
  // new `SprintCurationAutoCheckId` a compile error until it is computed here.
  const checksByTask: Record<SprintCurationAutoCheckId, SprintTaskLike[]> = {
    doneOpenSubtasks,
    blocked,
    stale,
    backlog,
    overEightPoints,
    outsideSprintTargets,
    missingPriority,
    missingPoints,
  };

  return {
    capturedAt: now.toISOString(),
    checks: SPRINT_AUTO_CHECKS.map((definition) =>
      curationCheck(definition.id, checksByTask[definition.id]),
    ),
    doneInSprint: doneScope.length,
    donePointsInSprint: roundPoints(
      doneScope.reduce((acc, item) => acc + (item.points ?? 0), 0),
    ),
    doneInWindow,
  };
}

export function buildSprintSnapshot(
  sprint: SprintEntity,
  tasks: SprintTaskLike[],
  timeZone = 'Europe/Zurich',
  now = new Date().toISOString(),
): SprintSnapshot {
  return {
    capturedAt: now,
    burndown: buildBurndown(sprint, tasks, timeZone),
    curation: buildSprintCurationReport(sprint, tasks, timeZone, new Date(now)),
  };
}

export function resolveAutoCloseDueAt(
  endDate: string,
  graceHours = DEFAULT_GRACE_HOURS,
  timezone = 'Europe/Zurich',
): number {
  const date = parseDateOnly(endDate);
  if (!date) return Date.now();
  const wholeDays = Math.floor(Math.max(0, graceHours) / 24);
  const extraHours = Math.max(0, graceHours) % 24;
  const base = addDaysToDateOnly(endDate, wholeDays);
  const baseDate = parseDateOnly(base) ?? date;
  const endOfBase = zonedTimeToUtc(
    baseDate.getUTCFullYear(),
    baseDate.getUTCMonth() + 1,
    baseDate.getUTCDate(),
    23,
    59,
    59,
    timezone,
  );
  return endOfBase + extraHours * 3_600_000;
}

/** Resolve a wall-clock time in an IANA zone to an epoch. */
export { zonedTimeToUtc } from './zoned-time.js';

export function sortByStoryboard<T extends { taskId: string; points: number }>(
  items: T[],
  byId: Map<string, SprintTaskLike>,
): T[] {
  return [...items].sort((a, b) => {
    const taskA = byId.get(a.taskId);
    const taskB = byId.get(b.taskId);
    const priorityA = taskA?.priority ?? Number.POSITIVE_INFINITY;
    const priorityB = taskB?.priority ?? Number.POSITIVE_INFINITY;
    if (priorityA !== priorityB) return priorityA - priorityB;
    const titleA = taskA?.title ?? '';
    const titleB = taskB?.title ?? '';
    return titleA.localeCompare(titleB);
  });
}

export interface AutoClosePlan {
  outcomes: Record<string, SprintOutcome>;
  carriedTaskIds: string[];
  carriedPoints: number;
  backlogPoints: number;
}

export function planAutoClose(
  sprint: SprintEntity,
  tasks: SprintTaskLike[],
  options: { policy?: SprintAutoClosePolicy; timeZone?: string } = {},
): AutoClosePlan {
  const byId = indexTasks(tasks);
  const open = sprint.scope.filter((item) => {
    const task = byId.get(item.taskId);
    // Missing tasks stay open conservatively; terminal tasks never carry.
    return !(task && isTerminalTask(task));
  });
  const policy = options.policy ?? sprint.autoClose?.policy ?? 'preselected';
  const outcomes: Record<string, SprintOutcome> = {};
  const carriedTaskIds: string[] = [];
  let carriedPoints = 0;
  let backlogPoints = 0;

  const carry = (item: SprintScopeItem) => {
    outcomes[item.taskId] = 'carried';
    carriedTaskIds.push(item.taskId);
    carriedPoints += item.points;
  };
  const toBacklog = (item: SprintScopeItem) => {
    outcomes[item.taskId] = 'backlog';
    backlogPoints += item.points;
  };

  if (policy === 'carry-all') {
    open.forEach(carry);
  } else if (policy === 'backlog-all') {
    open.forEach(toBacklog);
  } else if (policy === 'storyboard') {
    sortByStoryboard(open, byId).forEach(carry);
  } else {
    open.forEach((item) => {
      const prepared = item.outcome;
      if (prepared === 'backlog' || prepared === 'dropped' || prepared === 'done') {
        outcomes[item.taskId] = prepared;
        if (prepared === 'backlog') backlogPoints += item.points;
      } else {
        carry(item);
      }
    });
  }

  return {
    outcomes,
    carriedTaskIds,
    carriedPoints: roundPoints(carriedPoints),
    backlogPoints: roundPoints(backlogPoints),
  };
}

export function applyClose(
  sprint: SprintEntity,
  tasks: SprintTaskLike[],
  outcomes: Record<string, SprintOutcome>,
  previousTargetPoints: number,
  closedBy: 'manual' | 'auto',
  now = new Date().toISOString(),
  timeZone = 'Europe/Zurich',
): SprintEntity {
  const byId = indexTasks(tasks);
  const { startMs, endMs } = rangeBounds(sprint.startDate, sprint.endDate, timeZone);
  const scope = sprint.scope.map((item) => {
    const task = byId.get(item.taskId);
    let outcome: SprintOutcome;
    if (task && isDoneInRange(task, startMs, endMs)) {
      outcome = 'done';
    } else if (task && isTerminalTask(task)) {
      // Done outside the window still counts as done; Dropped/Archived drop.
      outcome = task.triageStatus === 'Done' ? 'done' : 'dropped';
    } else {
      outcome = outcomes[item.taskId] ?? 'carried';
    }
    return {
      ...item,
      outcome,
      pointsAtClose: item.points,
    };
  });
  const closed: SprintEntity = {
    ...sprint,
    scope,
    status: 'closed',
    closedAt: now,
    closedBy,
    updatedAt: now,
    autoClose: sprint.autoClose
      ? {
          ...sprint.autoClose,
          status: closedBy === 'auto' ? 'applied' : 'skipped',
          lastRunAt: now,
          lastRunBy: closedBy,
        }
      : sprint.autoClose,
  };
  return {
    ...closed,
    metrics: computeSprintMetrics(closed, tasks, previousTargetPoints, timeZone),
    snapshot: buildSprintSnapshot(closed, tasks, timeZone, now),
  };
}

export function startSprint(
  sprint: SprintEntity,
  scope: SprintScopeItem[],
  tasks: SprintTaskLike[] = [],
  previousTargetPoints = 0,
  now = new Date().toISOString(),
  timeZone = 'Europe/Zurich',
): SprintEntity {
  const started: SprintEntity = {
    ...sprint,
    scope,
    status: 'active',
    updatedAt: now,
    // Keep an armed auto-close configuration: the ceremony flow arms it on the
    // draft, and starting the sprint must not silently disable the feature.
    autoClose: sprint.autoClose ? { ...sprint.autoClose } : undefined,
  };
  return {
    ...started,
    metrics: computeSprintMetrics(started, tasks, previousTargetPoints, timeZone),
  };
}

/** Why a sprint cannot be reopened, or `null` when it can. */
export function reopenBlockedReason(
  state: SprintStateEntity,
  sprint: SprintEntity,
): string | null {
  if (sprint.status !== 'closed') return 'Only a closed sprint can be reopened';
  // Reopening an earlier sprint would rewrite targeting that a later sprint
  // already owns. Drafts do not own task flags yet, so a newer draft is fine.
  const laterStarted = state.sprints.some(
    (candidate) =>
      candidate.id !== sprint.id &&
      candidate.startDate > sprint.startDate &&
      candidate.status !== 'draft',
  );
  if (laterStarted) {
    return 'A later sprint has already started; cannot reopen an earlier sprint';
  }
  if (state.activeSprintId && state.activeSprintId !== sprint.id) {
    return 'Another sprint is already active; close it before reopening this sprint';
  }
  return null;
}

/**
 * Reverse a close so the sprint can be closed again — for example to recapture
 * a WHO-5 aggregate that changed after the close. Clears the immutable close
 * artifacts (`drivingMetrics`, `snapshot`) and the derived scope outcomes so the
 * next close recomputes them, and leaves auto-close disarmed (`skipped`) so a
 * reopened sprint cannot be auto-closed again immediately.
 *
 * Callers must validate {@link reopenBlockedReason} and restore the task
 * `sprintTarget` flags for the reopened sprint's scope.
 */
export function applyReopen(
  sprint: SprintEntity,
  tasks: SprintTaskLike[] = [],
  previousTargetPoints = 0,
  now = new Date().toISOString(),
  timeZone = 'Europe/Zurich',
): SprintEntity {
  const {
    closedAt: _closedAt,
    closedBy: _closedBy,
    drivingMetrics: _drivingMetrics,
    snapshot: _snapshot,
    ...rest
  } = sprint;
  const scope = sprint.scope.map(
    ({ outcome: _outcome, pointsAtClose: _pointsAtClose, ...item }) => item,
  );
  const reopened: SprintEntity = {
    ...rest,
    scope,
    status: 'active',
    updatedAt: now,
    ...(sprint.autoClose
      ? {
          autoClose: {
            ...sprint.autoClose,
            status: 'skipped' as const,
            lastRunAt: undefined,
            lastRunBy: undefined,
          },
        }
      : {}),
  };
  return {
    ...reopened,
    metrics: computeSprintMetrics(reopened, tasks, previousTargetPoints, timeZone),
  };
}

/**
 * Build the next sprint draft from a closed sprint. The capacity policy is
 * supplied by the caller so auto-close and the manual ceremony share one
 * construction path instead of drifting apart.
 */
export function buildNextDraft(
  closedSprint: SprintEntity,
  carriedTaskIds: string[],
  tasks: SprintTaskLike[],
  capacity: SprintCapacity,
  now = new Date().toISOString(),
  timeZone = 'Europe/Zurich',
): SprintEntity | null {
  if (carriedTaskIds.length === 0) return null;
  const byId = indexTasks(tasks);
  // Defensive: callers may hand over stale IDs for tasks that finished since
  // the close plan was computed, so never seed a draft with terminal tasks.
  const carryableTaskIds = carriedTaskIds.filter((id) => !isTerminalTask(byId.get(id)));
  if (carryableTaskIds.length === 0) return null;
  const startDate = nextWorkingDay(closedSprint.endDate);
  const duration = Math.max(1, daysBetweenInclusive(closedSprint.startDate, closedSprint.endDate));
  const endDate = addDaysToDateOnly(startDate, duration - 1);
  const scope = buildScopeSnapshot(carryableTaskIds, tasks);
  const base: SprintEntity = {
    id: `${closedSprint.id}-next-${Date.now()}`,
    name: sprintNameFor(startDate, endDate),
    goal: '',
    status: 'draft',
    startDate,
    endDate,
    createdAt: now,
    updatedAt: now,
    scope,
    capacity,
    metrics: createEmptyMetrics(),
  };
  return {
    ...base,
    metrics: computeSprintMetrics(base, tasks, closedSprint.capacity.targetPoints, timeZone),
  };
}

export function previousClosedTargetPoints(
  state: SprintStateEntity,
  sprint: SprintEntity,
): number {
  const closed = state.sprints
    .filter((candidate) => candidate.status === 'closed' && candidate.id !== sprint.id)
    .sort((a, b) => (a.endDate < b.endDate ? 1 : -1));
  return closed[0]?.capacity.targetPoints ?? 0;
}

/**
 * Attach the caller-captured driving metrics to the sprints that the close
 * sweep just closed. `closedSprintIds` is the sweep's own result, so this helper
 * never re-derives "which sprint closed" from a status diff and cannot drift
 * from the sweep. Shared by the HTTP scheduler and the browser catch-up sweep.
 *
 * `capture` is invoked once per freshly closed sprint. A rejection propagates to
 * the caller, which is expected to log it and keep the close without metrics.
 */
export async function attachDrivingMetricsToNewlyClosed(
  next: SprintStateEntity,
  closedSprintIds: readonly string[],
  capture: (sprint: SprintEntity) => Promise<SprintDrivingMetrics | null>,
): Promise<SprintStateEntity> {
  if (closedSprintIds.length === 0) return next;
  const closedIds = new Set(closedSprintIds);
  const newlyClosed = next.sprints.filter(
    (sprint) => sprint.status === 'closed' && closedIds.has(sprint.id),
  );
  if (newlyClosed.length === 0) return next;

  const captured = new Map(
    await Promise.all(
      newlyClosed.map(async (sprint) => [sprint.id, await capture(sprint)] as const),
    ),
  );
  return {
    ...next,
    sprints: next.sprints.map((sprint) => {
      const drivingMetrics = captured.get(sprint.id);
      return drivingMetrics ? { ...sprint, drivingMetrics } : sprint;
    }),
  };
}
