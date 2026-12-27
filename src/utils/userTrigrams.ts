/**
 * Utility for generating 3-letter user trigrams.
 */

const ALPHANUMERIC = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/**
 * Splits a "First Last" username into normalized first and last name parts.
 * Used consistently wherever a username has to be mapped to trigram inputs.
 */
export const splitUsername = (username: string): { firstName: string; lastName: string } => {
    const parts = username.trim().split(/\s+/);
    return {
        firstName: parts[0] || "",
        lastName: parts.slice(1).join(" "),
    };
};

/**
 * Generates a single trigram for a user given the context of already taken trigrams.
 * 
 * Policy:
 * 1. Base: First letter of First Name + First letter of Last Name + Second letter of Last Name.
 * 2. Exception 1: Composed first name (e.g. Pierre-Antoine) -> First of First + First of Second Name + First of Last Name (PAB).
 * 3. Exception 2: Collision -> Use next letter of family name.
 *    - If FLL (First-Last-Last[1]) is taken, try FLL[Last] (Last char)
 *    - Then try FLL[2], FLL[3], etc.
 * 
 * @param firstName User's first name
 * @param lastName User's last name
 * @param takenTrigrams Set of trigrams that are already in use
 * @returns A unique 3-letter trigram
 */
export const generateTrigram = (
    firstName: string,
    lastName: string,
    takenTrigrams: Set<string> = new Set()
): string => {
    const cleanFirst = firstName.trim().toUpperCase();
    const cleanLast = lastName.trim().toUpperCase();

    // Helper to check and return if available
    const tryTrigram = (t: string): string | null => {
        if (t.length !== 3) return null;
        if (!takenTrigrams.has(t)) return t;
        return null;
    };

    // Scan the full alphanumeric space for a verified-free trigram.
    // Throws only if the entire space is exhausted.
    const findAnyFreeTrigram = (): string => {
        for (const a of ALPHANUMERIC) {
            for (const b of ALPHANUMERIC) {
                for (const c of ALPHANUMERIC) {
                    const candidate = tryTrigram(a + b + c);
                    if (candidate) return candidate;
                }
            }
        }
        throw new Error("Trigram space exhausted: no free 3-character alphanumeric trigram available");
    };

    // Shared collision fallback for a fixed 2-char prefix: try every alphanumeric
    // 3rd character (0-9, A-Z), then scan the full alphanumeric space.
    const fallbackWithPrefix = (prefix: string): string => {
        const p = prefix.substring(0, 2);
        for (const ch of ALPHANUMERIC) {
            const candidate = tryTrigram(p + ch);
            if (candidate) return candidate;
        }
        return findAnyFreeTrigram();
    };

    // Empty first name (e.g. blank/whitespace username): use the "???" sentinel
    // only while it is untaken, otherwise fall back to a verified-free trigram.
    if (!cleanFirst) {
        const placeholder = tryTrigram("???");
        if (placeholder) return placeholder;
        return findAnyFreeTrigram();
    }

    // Single-name fallback (e.g. only a first name was provided)
    if (!cleanLast) {
        const base = cleanFirst.replace(/[^A-Z0-9]/g, '') || cleanFirst;
        const first = base.charAt(0);
        const second = base.charAt(1) || first;

        const res = tryTrigram(base.slice(0, 3).padEnd(3, second));
        if (res) return res;

        for (let i = 2; i < base.length; i++) {
            const candidate = tryTrigram(first + second + base.charAt(i));
            if (candidate) return candidate;
        }

        return fallbackWithPrefix(first + second);
    }

    const f = cleanFirst.charAt(0);
    const l = cleanLast.charAt(0);


    // 1. Check for Composed First Name (e.g. Pierre-Antoine)
    // Split by hyphen or space
    const firstParts = cleanFirst.split(/[- ]+/);
    if (firstParts.length > 1) {
        const p1 = firstParts[0].charAt(0);
        const p2 = firstParts[1].charAt(0);
        const candidate = p1 + p2 + l;
        const res = tryTrigram(candidate);
        if (res) return res;
    }

    // 2. Standard Pattern: F + L + L[1]
    // If last name has at least 2 chars
    if (cleanLast.length >= 2) {
        const candidate = f + l + cleanLast.charAt(1);
        const res = tryTrigram(candidate);
        if (res) return res;
    } else {
        // Fallback for 1-letter surname: F + L + L (duplicate)? Or just pad?
        // Let's treat it as collision scenarios below will handle it if we consider 'padding' or just 
        // duplicate the last char if needed. But strictly following "Second letter of family name":
        // If undefined, maybe duplication is better than nothing?
        const candidate = f + l + l;
        const res = tryTrigram(candidate);
        if (res) return res;
    }

    // 3. Collision Handling
    // Rule: "instead of second letter of the familiy name, use the last one"
    if (cleanLast.length > 0) {
        const lastChar = cleanLast.charAt(cleanLast.length - 1);
        const candidate = f + l + lastChar;
        const res = tryTrigram(candidate);
        if (res) return res;
    }

    // Rule: "If above rule leads again to an already used trigram take the third letter of the familiy name and so on"
    // We start from index 2 since index 1 was the standard attempt.
    // We already tried the "last one" separately.
    // So we iterate k=2 to length-1 (excluding last one as we tried it, but trying it again won't hurt if loop covers it)
    // The "last one" check above is explicit as per requirements.
    // The loop "third letter and so on" implies indices 2, 3, 4...

    for (let i = 2; i < cleanLast.length; i++) {
        // Optimization: checking the last char again is redundant but safe.
        const candidate = f + l + cleanLast.charAt(i);
        const res = tryTrigram(candidate);
        if (res) return res;
    }

    // If completely exhausted (e.g. "Li"), and still colliding, fall back to
    // alphanumeric suffixes and finally the ultimate 'X' fallback.
    return fallbackWithPrefix(f + l);
};

/**
 * Assigns trigrams to a list of users.
 * To ensure stability, users updates should ideally be deterministic.
 * However, since this runs on the client, if the list order changes, trigrams might flip for colliding users.
 * Ideally, we sort users by ID or creation date before assigning to maximize stability.
 */
export const assignTrigrams = (users: { userId: string; username: string; trigram?: string }[]): Record<string, string> => {
    // Sort logic to ensure stability
    // We assume userId is stable.
    const sorted = [...users].sort((a, b) => a.userId.localeCompare(b.userId));

    const mapping: Record<string, string> = {};
    const taken = new Set<string>();

    // Pass 1: Reserve existing persisted trigrams
    for (const u of sorted) {
        if (u.trigram) {
            mapping[u.userId] = u.trigram;
            taken.add(u.trigram);
        }
    }

    // Pass 2: Assign trigrams to users who don't have one yet
    for (const u of sorted) {
        if (mapping[u.userId]) continue; // Already handled in Pass 1

        // Extract names. Assumption: username is "First Last"
        const { firstName, lastName } = splitUsername(u.username);

        const trigram = generateTrigram(firstName, lastName, taken);
        mapping[u.userId] = trigram;
        taken.add(trigram);
    }

    return mapping;
};
