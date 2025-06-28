/**
 * Small concurrency primitives.
 *
 * Loom talks to one origin (GitHub) whose limits are per-token, not per-socket.
 * Every fan-out therefore passes through a bound and every job can be
 * cancelled. The helpers keep result order stable so a concurrent collection
 * still normalises to the same content address as a sequential one.
 */

export class CancelledError extends Error {
  override name = "CancelledError";
  constructor(message = "operation cancelled") {
    super(message);
  }
}

/** Throw a cancellation error when the caller's signal has fired. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    const reason = signal.reason;
    throw new CancelledError(reason instanceof Error ? reason.message : "operation cancelled");
  }
}

/** A signal that fires when either input fires, without leaking listeners. */
export function combineSignals(signals: readonly (AbortSignal | undefined)[]): AbortSignal | undefined {
  const present = signals.filter((signal): signal is AbortSignal => signal !== undefined);
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  return AbortSignal.any(present);
}

export type SettledResult<T> = { ok: true; value: T } | { ok: false; error: unknown };

/**
 * Run `worker` over `items` with at most `limit` in flight, preserving input
 * order. Failures are returned, not thrown, so one bad repository cannot abort
 * the rest of a tolerated collection. Cancellation rejects the whole pool.
 */
export async function mapLimitSettled<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<SettledResult<R>[]> {
  const results: SettledResult<R>[] = new Array(items.length);
  if (items.length === 0) return results;
  const bound = Math.max(1, Math.min(Math.floor(limit), items.length));
  let cursor = 0;

  const run = async (): Promise<void> => {
    for (;;) {
      throwIfAborted(signal);
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      try {
        results[index] = { ok: true, value: await worker(items[index] as T, index) };
      } catch (error) {
        results[index] = { ok: false, error };
      }
    }
  };

  await Promise.all(Array.from({ length: bound }, () => run()));
  throwIfAborted(signal);
  return results;
}

/** Like {@link mapLimitSettled}, but rejects on the first failure. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const results = await mapLimitSettled(items, limit, worker, signal);
  return results.map((result) => {
    if (!result.ok) throw result.error;
    return result.value;
  });
}
