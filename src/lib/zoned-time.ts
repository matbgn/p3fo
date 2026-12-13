/**
 * Wall-clock <-> IANA time-zone conversion.
 *
 * Pure and free of React/app imports so it can run on the server (metrics
 * projection) and in browser adapters. Kept in one place so the forecast
 * month bucketing and the sprint day bounds cannot drift apart on DST or the
 * ICU `hour === 24` midnight edge case.
 */

export interface ZonedWallClockParts {
  year: number;
  month: number;
  day: number;
  /** 0–23; ICU's `24` midnight is normalized to `0`. */
  hour: number;
  minute: number;
  second: number;
}

/**
 * Wall-clock calendar fields of `epochMs` in `timeZone`, or `null` when the
 * instant or zone is invalid/unreadable.
 *
 * Single source of truth for the `formatToParts` extraction and the ICU
 * `hour === 24` midnight normalization, so callers that need the raw fields
 * (e.g. building a reference `Date` whose local getters read the user's clock)
 * cannot drift from the offset maths below.
 */
export function getZonedWallClockParts(
  epochMs: number,
  timeZone: string,
): ZonedWallClockParts | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(new Date(epochMs));
    const lookup = (type: string) =>
      Number.parseInt(parts.find((part) => part.type === type)?.value ?? '', 10);
    const year = lookup('year');
    const month = lookup('month');
    const day = lookup('day');
    // Some ICU builds report `24` for midnight at the start of the day.
    const hour = lookup('hour') % 24;
    const minute = lookup('minute');
    const second = lookup('second');
    if (![year, month, day, hour, minute, second].every((value) => Number.isFinite(value))) {
      return null;
    }
    return { year, month, day, hour, minute, second };
  } catch {
    return null;
  }
}

/**
 * Offset (ms) of `timeZone` from UTC at the given instant, i.e.
 * `wallClockInterpretedAsUtc - epochMs`. Positive east of UTC.
 */
function timeZoneOffsetMs(epochMs: number, timeZone: string): number {
  const parts = getZonedWallClockParts(epochMs, timeZone);
  // Unreadable ICU data: throw so `zonedTimeToUtc` can fall back to the naive
  // UTC guess (matching the previous inline behaviour).
  if (!parts) throw new RangeError(`Unreadable wall-clock parts for ${timeZone}`);
  const wallAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return wallAsUtc - epochMs;
}

/**
 * Resolve a wall-clock time in an IANA zone to an epoch (ms).
 *
 * The offset is resolved twice so a DST transition between the naive guess and
 * the real instant is handled. Falls back to the naive UTC guess when the zone
 * is invalid or the ICU data is unreadable.
 */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
  ms = 0,
): number {
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  try {
    const offset = timeZoneOffsetMs(utcGuess, timeZone);
    let epoch = utcGuess - offset;
    const adjustedOffset = timeZoneOffsetMs(epoch, timeZone);
    if (adjustedOffset !== offset) {
      epoch = utcGuess - adjustedOffset;
    }
    return Number.isFinite(epoch) ? epoch : utcGuess;
  } catch {
    return utcGuess;
  }
}
