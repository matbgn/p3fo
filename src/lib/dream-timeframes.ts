import type { CardGroup, TimeFrame } from './persistence-types';

/** Dream board column id for each expanded timeline time frame. */
export const DREAM_TIMEFRAME_TO_COLUMN: Record<TimeFrame, string> = {
  '3mo': 'dreams',
  '6mo': 'strengths',
  '1y': 'threats',
  '2y': 'levers',
  '4y': 'priorities',
};

/** Inverse of {@link DREAM_TIMEFRAME_TO_COLUMN}, used when adding/dropping cards. */
export const DREAM_COLUMN_TO_TIMEFRAME: Record<string, TimeFrame> = {
  dreams: '3mo',
  strengths: '6mo',
  threats: '1y',
  levers: '2y',
  priorities: '4y',
};

/**
 * Resolve the column a card actually renders in: group membership wins, then
 * the expanded Dream timeline maps by time frame, otherwise the card's native
 * column is authoritative. Shared by DreamView and board printing so the two
 * cannot diverge.
 */
export function resolveEffectiveColumn(
  card: { id: string; columnId: string; timeFrame?: string },
  groupByCardId: Map<string, CardGroup>,
  isTimelineExpanded: boolean,
): string {
  const group = groupByCardId.get(card.id);
  if (group) return group.columnId;
  if (!isTimelineExpanded || !card.timeFrame) return card.columnId;
  return DREAM_TIMEFRAME_TO_COLUMN[card.timeFrame as TimeFrame] ?? card.columnId;
}
