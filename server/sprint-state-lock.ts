const tails = new Map<string, Promise<unknown>>();

/**
 * Serialize sprint state read-modify-write operations for one scope. The
 * auto-close scheduler, manual close/reopen, start, PUT and well-being edits
 * all read-modify-write the same per-scope persisted document, so they must not
 * interleave. Keying the queue by scope keeps a slow write in one circle from
 * blocking sprint writes in every other circle, which a process-wide queue did.
 */
export function withSprintStateLock<T>(
  scopeCircleId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = tails.get(scopeCircleId) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  const settled = run.then(() => undefined, () => undefined);
  tails.set(scopeCircleId, settled);
  // Drop the entry once this run finishes and no newer run replaced it, so
  // scopes that are touched once do not accumulate in memory.
  void settled.then(() => {
    if (tails.get(scopeCircleId) === settled) tails.delete(scopeCircleId);
  });
  return run;
}
