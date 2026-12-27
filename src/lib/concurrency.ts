/**
 * Run `worker` for each item with at most `limit` invocations in flight.
 * After the first failure no new work is scheduled; in-flight work is allowed to
 * settle before the first error is rethrown.
 */
export async function forEachWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const concurrency = Math.max(1, Math.min(limit, items.length));
  let nextIndex = 0;
  let firstError: unknown;
  let failed = false;

  const run = async (): Promise<void> => {
    while (!failed) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      try {
        await worker(items[index], index);
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
        }
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => run()));
  if (failed) throw firstError;
}

export interface ConcurrencyLimiter {
  /** Run `task` when a slot is free, never exceeding the limiter's shared limit. */
  run<T>(task: () => Promise<T>): Promise<T>;
}

/**
 * Create a limiter whose bound is shared by every caller that holds it. Unlike
 * `forEachWithConcurrency`, which bounds only one call, this keeps total
 * in-flight work bounded when independent callers (e.g. concurrent export
 * scopes and board types) each fan out on their own.
 */
export function createConcurrencyLimiter(limit: number): ConcurrencyLimiter {
  const max = Math.max(1, Math.floor(limit));
  let active = 0;
  const waiting: Array<() => void> = [];

  const release = (): void => {
    const next = waiting.shift();
    if (next) {
      // Hand the slot directly to the next waiter; `active` stays unchanged.
      next();
    } else {
      active -= 1;
    }
  };

  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      if (active < max) {
        active += 1;
      } else {
        await new Promise<void>((resolve) => waiting.push(resolve));
      }
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}
