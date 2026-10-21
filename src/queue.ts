/**
 * Serial, bounded job queue for webhook-triggered syncs.
 *
 * GitHub can deliver a burst: a push, a release, and a repository event for
 * one change. Each would otherwise start a full sync. The queue gives Loom:
 *
 * - **ordering** - jobs run in arrival order, so the last observation wins;
 * - **dedupe** - one delivery id or one coalescing key is never queued twice;
 * - **backpressure** - a full queue rejects with `queue_full` (HTTP 503)
 *   instead of growing without bound;
 * - **drain** - shutdown waits for accepted work, within a deadline.
 */
import { LoomError } from "./errors.ts";

export type QueueState = "accepted" | "duplicate" | "full" | "closed";

export type QueueEnqueue<T> = {
  state: QueueState;
  /** Resolves with the job result; rejects with the job error. */
  promise: Promise<T>;
};

export type QueueStats = {
  depth: number;
  active: number;
  enqueued: number;
  completed: number;
  failed: number;
  rejectedFull: number;
  deduped: number;
  closed: boolean;
};

type Entry<T> = {
  key: string;
  job: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
};

export type QueueOptions = {
  maxDepth?: number;
  onDepth?: (depth: number, active: number) => void;
};

export class SyncQueue {
  readonly #maxDepth: number;
  readonly #onDepth: ((depth: number, active: number) => void) | undefined;
  readonly #entries: Entry<unknown>[] = [];
  readonly #known = new Map<string, Promise<unknown>>();
  #active: { key: string; promise: Promise<unknown> } | null = null;
  #running = false;
  #closed = false;
  #enqueued = 0;
  #completed = 0;
  #failed = 0;
  #rejectedFull = 0;
  #deduped = 0;

  constructor(options: QueueOptions = {}) {
    this.#maxDepth = Math.max(0, options.maxDepth ?? 32);
    this.#onDepth = options.onDepth;
  }

  get stats(): QueueStats {
    return {
      depth: this.#entries.length,
      active: this.#active === null ? 0 : 1,
      enqueued: this.#enqueued,
      completed: this.#completed,
      failed: this.#failed,
      rejectedFull: this.#rejectedFull,
      deduped: this.#deduped,
      closed: this.#closed,
    };
  }

  #emit(): void {
    this.#onDepth?.(this.#entries.length, this.#active === null ? 0 : 1);
  }

  enqueue<T>(key: string, job: () => Promise<T>): QueueEnqueue<T> {
    if (this.#closed) {
      const promise = Promise.reject<T>(new LoomError("queue_full", "sync queue is closed"));
      promise.catch(() => {});
      return { state: "closed", promise };
    }
    const existing = this.#known.get(key);
    if (existing) {
      this.#deduped += 1;
      return { state: "duplicate", promise: existing as Promise<T> };
    }
    if (this.#entries.length >= this.#maxDepth) {
      this.#rejectedFull += 1;
      const promise = Promise.reject<T>(
        new LoomError("queue_full", "sync queue is full", { depth: this.#entries.length, maxDepth: this.#maxDepth }),
      );
      promise.catch(() => {});
      return { state: "full", promise };
    }

    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const entry: Entry<T> = { key, job, resolve, reject };
    this.#entries.push(entry as Entry<unknown>);
    this.#known.set(key, promise as Promise<unknown>);
    this.#enqueued += 1;
    this.#emit();
    void this.#pump();
    return { state: "accepted", promise };
  }

  async #pump(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      for (;;) {
        const entry = this.#entries.shift();
        if (!entry) break;
        this.#active = { key: entry.key, promise: Promise.resolve() };
        this.#emit();
        try {
          const value = await entry.job();
          this.#completed += 1;
          entry.resolve(value);
        } catch (error) {
          this.#failed += 1;
          entry.reject(error);
        } finally {
          this.#known.delete(entry.key);
          this.#active = null;
          this.#emit();
        }
      }
    } finally {
      this.#running = false;
    }
  }

  /** Wait until every accepted job settles, or the deadline expires. */
  async drain(timeoutMs = 30_000): Promise<{ drained: boolean; stats: QueueStats }> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (this.#entries.length > 0 || this.#active !== null) {
      if (Date.now() >= deadline) return { drained: false, stats: this.stats };
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return { drained: true, stats: this.stats };
  }

  /** Stop accepting new work; queued work still runs. */
  close(): void {
    this.#closed = true;
    this.#emit();
  }
}
