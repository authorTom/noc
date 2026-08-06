/** Runs `worker` over `items` with a bounded number of in-flight promises. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!, index);
    }
  });

  await Promise.all(runners);
  return results;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Repeats `fn` every `intervalMs` until aborted. Runs immediately, never
 * overlaps, and never lets a thrown error kill the loop.
 */
export function every(intervalMs: number, signal: AbortSignal, fn: () => Promise<void>, onError?: (e: unknown) => void): void {
  void (async () => {
    while (!signal.aborted) {
      const startedAt = Date.now();
      try {
        await fn();
      } catch (err) {
        onError?.(err);
      }
      const remaining = intervalMs - (Date.now() - startedAt);
      if (remaining > 0) await sleep(remaining, signal);
    }
  })();
}
