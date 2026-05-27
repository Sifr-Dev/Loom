import {
  computeSnapshot as computeFromSource,
  ownerAliasesOf,
  type ComputedSnapshot,
  type Logger,
  type RecordedSource,
  type SourceOptions as ComputeSourceOptions,
} from "./compute.ts";
import { diffSnapshots, type DiffResult } from "./diff.ts";
import { LoomError } from "./errors.ts";
import type { FetchLike } from "./github/client.ts";
import { FileCache, MemoryCache, type ResponseCache } from "./github/cache.ts";
import { createFixtureTransport, type FixtureFile, type FixtureTransport } from "./github/fixture.ts";
import { OUTBOX_SCHEMA, type Manifest, type Outbox, type SnapshotStore } from "./store.ts";
import { dispatchTriggers, type PublicTriggerPlan, type TriggerEnv, type TriggerResult } from "./triggers.ts";
import type { Snapshot, SnapshotError, SnapshotStats } from "./types.ts";
import { snapshotStats } from "./types.ts";

export { ownerAliasesOf };
export type { ComputedSnapshot, Logger };

export type SourceOptions = ComputeSourceOptions & {
  /** Directory holding `responses.json`; when set, no network is used. */
  fixtureDir?: string | null;
};

const FIXTURE_FILE = "responses.json";

type FixtureRuntime = {
  file: (path: string) => { exists(): Promise<boolean>; json(): Promise<unknown> };
};

/** Read a recorded fixture from disk. Requires a Bun runtime. */
export async function loadFixture(dir: string): Promise<{ transport: FixtureTransport; baseUrl: string }> {
  const path = dir.endsWith(".json") ? dir : `${dir}/${FIXTURE_FILE}`;
  const runtime = (globalThis as { Bun?: FixtureRuntime }).Bun;
  if (runtime === undefined || typeof runtime.file !== "function") {
    throw new LoomError("usage", "loading a fixture file needs Bun; pass recorded routes to the fixture transport instead", {
      path,
    });
  }
  const file = runtime.file(path);
  if (!(await file.exists())) {
    throw new LoomError("usage", `fixture file not found: ${path}`, { path });
  }
  const parsed = (await file.json()) as FixtureFile & { baseUrl?: string };
  if (!parsed || typeof parsed !== "object" || typeof parsed.routes !== "object") {
    throw new LoomError("usage", `fixture file has no routes: ${path}`, { path });
  }
  return {
    transport: createFixtureTransport(parsed),
    baseUrl: typeof parsed.baseUrl === "string" ? parsed.baseUrl : "https://api.github.com",
  };
}

/**
 * Read the configured source. A `fixtureDir` is read from disk here; callers
 * that already hold recorded responses pass `fixture` directly and stay free of
 * file access.
 */
export async function computeSnapshot(options: SourceOptions): Promise<ComputedSnapshot> {
  const { fixtureDir, ...rest } = options;
  const fixture: RecordedSource | null = fixtureDir ? await loadFixture(fixtureDir) : null;
  return computeFromSource({ ...rest, fixture });
}

export type RunSyncOptions = SourceOptions & {
  store: SnapshotStore;
  dryRun?: boolean;
  /** Dispatch trigger adapters after a committed change. */
  dispatch?: boolean;
  allowMissingTriggers?: boolean;
  env?: TriggerEnv;
  dispatchFetch?: FetchLike;
  clock?: () => Date;
  /** Cross-process store lock; the CLI enables it. */
  lock?: boolean;
};

export type OutboxStatus = {
  pending: boolean;
  snapshot: string | null;
  attempts: number;
  nextAttemptAt: string | null;
};

export type SyncOutcome = {
  status: "created" | "unchanged" | "would-change" | "partial";
  snapshot: Snapshot;
  previous: Snapshot | null;
  diff: DiffResult;
  manifest: Manifest | null;
  stats: SnapshotStats;
  errors: SnapshotError[];
  triggers: { plans: PublicTriggerPlan[]; results: TriggerResult[]; deferred: boolean };
  outbox: OutboxStatus;
  requests: number;
  notModified: number;
  retries: number;
  rateLimitWaits: number;
  durationMs: number;
  fixtureMissing: string[];
};

function nextAttempt(nowMs: number, attempts: number): string {
  const delay = Math.min(5 * 60_000, 5_000 * 2 ** Math.max(0, attempts - 1));
  return new Date(nowMs + delay).toISOString();
}

/**
 * One sync:
 * 1. read public state (conditional requests when a cache exists),
 * 2. diff it against the committed head,
 * 3. commit only when something actually changed and every repository is known,
 * 4. write a durable outbox before dispatching, and clear it only after every
 *    trigger acknowledges. A crash between outbox, commit, and dispatch
 *    retries on the next run instead of silently losing the deploy.
 */
export async function runSync(options: RunSyncOptions): Promise<SyncOutcome> {
  const startedAt = Date.now();
  const store = options.store;
  const lock = options.lock ? await store.acquireLock() : null;
  try {
    let cache: ResponseCache | null | undefined = options.cache;
    if (cache === undefined) {
      if (options.dryRun) {
        // A dry run must not touch the store at all, cache included.
        cache = new MemoryCache();
      } else {
        const opened = await FileCache.openWithRecovery(store.cachePath);
        cache = opened.cache;
        if (opened.quarantined) {
          options.logger?.("http cache quarantined", { path: opened.quarantined });
        }
      }
    }

    const previous = await store.head();
    const computed = await computeSnapshot({ ...options, cache, previous: previous?.payload ?? null });
    const diff = diffSnapshots(previous, computed.snapshot, {
      aliases: options.config.aliases,
      ownerAliases: ownerAliasesOf(computed.snapshot),
    });

    let status: SyncOutcome["status"] = "unchanged";
    let manifest: Manifest | null = await store.readManifest();
    let committed = false;
    let triggers: SyncOutcome["triggers"] = { plans: [], results: [], deferred: false };
    let outbox: OutboxStatus = {
      pending: false,
      snapshot: null,
      attempts: 0,
      nextAttemptAt: null,
    };

    const failedWithoutCopy = computed.payload.errors.some((error) => error.retained !== true);
    const blocked = !options.dryRun && failedWithoutCopy && computed.payload.errors.length > 0;

    if (blocked) {
      // Fail closed: one configured repository has no data and no previous
      // copy. Committing now would deploy a hole, so keep the previous head and
      // report a partial outcome. A pending deploy stays pending.
      status = "partial";
      const pending = await store.readOutbox();
      if (pending) {
        outbox = {
          pending: true,
          snapshot: pending.snapshot,
          attempts: pending.attempts,
          nextAttemptAt: pending.nextAttemptAt,
        };
      }
    } else if (diff.changed && options.dryRun) {
      status = "would-change";
      if (options.dispatch) {
        triggers = {
          ...(await dispatchTriggers(options.config.triggers, {
            diff,
            env: options.env ?? process.env,
            dryRun: true,
            ...(options.signal ? { signal: options.signal } : {}),
            ...(options.logger ? { logger: options.logger } : {}),
          })),
          deferred: false,
        };
      }
    } else if (diff.changed) {
      // The outbox is written before the manifest move. A crash on either side
      // then leaves a reconcilable record: the next run either re-commits the
      // same diff and dispatches it, or finds the manifest already current.
      let pending: Outbox | null = null;
      if (options.dispatch) {
        const nowMs = options.now?.() ?? Date.now();
        pending = {
          schema: OUTBOX_SCHEMA,
          snapshot: computed.snapshot.id,
          previous: diff.from,
          createdAt: new Date(nowMs).toISOString(),
          attempts: 0,
          nextAttemptAt: new Date(nowMs).toISOString(),
          diff,
        };
        await store.writeOutbox(pending);
      }
      manifest = await store.commit(computed.snapshot, {
        source: computed.snapshot.payload.source,
        ...(options.clock ? { createdAt: options.clock().toISOString() } : {}),
      });
      status = "created";
      committed = true;

      if (pending) {
        const result = await dispatchPendingOutbox(store, pending, options);
        triggers = result.triggers;
        outbox = result.outbox;
      }
    } else if (options.dispatch) {
      // Unchanged state can still have a pending deploy from a crash or a
      // failed trigger. Reconcile it without committing anything new. Compare
      // against the committed head, not the candidate: a retained fetch error
      // changes the candidate id but not what the store actually holds.
      const headId = previous?.id ?? computed.snapshot.id;
      const pending = await store.readOutbox();
      if (pending && pending.snapshot === headId) {
        const result = await dispatchPendingOutbox(store, pending, options);
        triggers = result.triggers;
        outbox = result.outbox;
      } else if (pending) {
        options.logger?.("dropping stale outbox for a superseded snapshot", {
          outbox: pending.snapshot,
          head: headId,
        });
        await store.clearOutbox();
      }
    } else {
      const pending = await store.readOutbox();
      if (pending) {
        outbox = {
          pending: true,
          snapshot: pending.snapshot,
          attempts: pending.attempts,
          nextAttemptAt: pending.nextAttemptAt,
        };
      }
    }

    if (cache && "save" in cache) await cache.save();

    const resultSnapshot =
      committed || status === "would-change" ? computed.snapshot : (previous ?? computed.snapshot);

    return {
      status,
      snapshot: resultSnapshot,
      previous,
      diff,
      manifest,
      stats: snapshotStats(resultSnapshot.payload),
      errors: computed.payload.errors,
      triggers,
      outbox,
      requests: computed.client.stats.requests,
      notModified: computed.client.stats.notModified,
      retries: computed.client.stats.retries,
      rateLimitWaits: computed.client.stats.rateLimitWaits,
      durationMs: Date.now() - startedAt,
      fixtureMissing: computed.fixture?.missing ?? [],
    };
  } finally {
    await lock?.release();
  }
}

async function dispatchPendingOutbox(
  store: SnapshotStore,
  pending: Outbox,
  options: RunSyncOptions,
): Promise<{ triggers: SyncOutcome["triggers"]; outbox: OutboxStatus }> {
  const nowMs = options.now?.() ?? Date.now();
  const next = Date.parse(pending.nextAttemptAt);
  if (Number.isFinite(next) && next > nowMs) {
    return {
      triggers: { plans: [], results: [], deferred: true },
      outbox: {
        pending: true,
        snapshot: pending.snapshot,
        attempts: pending.attempts,
        nextAttemptAt: pending.nextAttemptAt,
      },
    };
  }

  const result = await dispatchTriggers(options.config.triggers, {
    diff: pending.diff,
    env: options.env ?? process.env,
    dryRun: false,
    allowMissing: options.allowMissingTriggers ?? false,
    idempotencyKey: pending.snapshot,
    attempt: pending.attempts + 1,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.dispatchFetch ? { fetch: options.dispatchFetch } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
  });

  // A skipped trigger means a configured deploy target was not ready (for
  // example a missing environment variable). Treat it as a failure so the
  // outbox stays pending and the gap is visible instead of silently clearing.
  const failed = result.results.some((entry) => !entry.ok && !entry.dryRun);
  if (!failed) {
    await store.clearOutbox();
    return {
      triggers: { ...result, deferred: false },
      outbox: { pending: false, snapshot: null, attempts: 0, nextAttemptAt: null },
    };
  }

  const attempts = pending.attempts + 1;
  const retry: Outbox = {
    ...pending,
    attempts,
    nextAttemptAt: nextAttempt(nowMs, attempts),
  };
  await store.writeOutbox(retry);
  return {
    triggers: { ...result, deferred: true },
    outbox: {
      pending: true,
      snapshot: pending.snapshot,
      attempts,
      nextAttemptAt: retry.nextAttemptAt,
    },
  };
}
