/**
 * Normalizes preferred working days to a map of day index (0-6) -> capacity (0-1).
 * Handles legacy number[] format.
 *
 * Empty input (undefined) means "not configured" and defaults to Mon-Fri.
 * An explicitly empty object `{}` is preserved as the intentional
 * "no preferred working days" state (callers must guard their divisions).
 *
 * Lives in `lib` (rather than `utils/scheduler-utils`) so the holiday/projection
 * maths can be imported by the server without pulling React task types.
 */
export const normalizePreferredDays = (input?: number[] | Record<string, number>): Record<number, number> => {
    const result: Record<number, number> = {};

    if (input === undefined) {
        // Default Mon-Fri full capacity
        [1, 2, 3, 4, 5].forEach(d => { result[d] = 1; });
        return result;
    }

    if (Array.isArray(input)) {
        // Legacy: array of day indices
        if (input.length === 0) {
            // Empty array = same as undefined, default to Mon-Fri
            [1, 2, 3, 4, 5].forEach(d => { result[d] = 1; });
            return result;
        }
        input.forEach(d => { result[d] = 1; });
    } else {
        // New: map of day -> capacity.
        // Empty object is preserved: it is the explicit "no working days" state.
        Object.entries(input).forEach(([day, capacity]) => {
            result[parseInt(day, 10)] = capacity;
        });
    }

    return result;
};
