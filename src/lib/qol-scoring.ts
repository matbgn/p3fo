/**
 * Quality-of-Life Index (QLI) aggregation.
 *
 * The QLI is the only thing derived from the per-user wellbeing survey that the
 * metrics dashboard needs. Computing it from a shared helper (instead of
 * shipping every user's raw answers to the browser) keeps the server, the
 * browser adapter and the metric card from drifting, and lets the server return
 * an aggregate to `metrics:read` holders while raw answers stay restricted.
 *
 * Free of React and DOM dependencies on purpose: this module is bundled into
 * the server build. Unlike the WHO-5 wellbeing aggregate (which keeps its
 * small-sample suppression in `sprint-types`), the QLI keeps the historical
 * dashboard behavior and reports a score even when a single respondent has
 * answered, because the dashboard compares the team index against a goal.
 */

/** A single user's stored survey answers (question -> answer string). */
export type QolAnswers = Record<string, unknown> | null | undefined;

export interface QliAggregate {
  /** Number of users with a stored survey row. */
  totalResponses: number;
  favorableResponses: number;
  validResponses: number;
  rawScore: number;
  score: number;
}

const FAVORABLE = new Set(['satisfied', 'verySatisfied', 'Satisfied', 'Very satisfied']);
const INVALID = new Set(['noAnswer', 'No answer']);

/**
 * Aggregate survey answers into the QLI. Returns `null` only when there are no
 * responses or no valid answers. The QLI deliberately aggregates even a single
 * respondent, matching the pre-RBAC dashboard; the WHO-5 wellbeing aggregate
 * keeps its separate small-sample suppression.
 */
export function computeQliAggregate(
  responses: Record<string, QolAnswers>,
): QliAggregate | null {
  const users = Object.values(responses);
  if (users.length === 0) return null;

  let favorableResponses = 0;
  let validResponses = 0;
  for (const userResponses of users) {
    if (!userResponses) continue;
    for (const answer of Object.values(userResponses)) {
      if (!answer || INVALID.has(answer as string)) continue;
      validResponses += 1;
      if (FAVORABLE.has(answer as string)) favorableResponses += 1;
    }
  }

  if (validResponses === 0) return null;

  const rawScore = (favorableResponses / validResponses) * 100;
  return {
    totalResponses: users.length,
    favorableResponses,
    validResponses,
    rawScore,
    score: Math.round(rawScore),
  };
}
