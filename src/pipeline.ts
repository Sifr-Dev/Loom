import type { LoomConfig } from "./config.ts";
import { diffSnapshots, type DiffResult } from "./diff.ts";
import { LoomError } from "./errors.ts";
import { collectSnapshot } from "./github/collect.ts";
import { GitHubClient, type FetchLike } from "./github/client.ts";
import { FileCache, MemoryCache, type ResponseCache } from "./github/cache.ts";
import { createFixtureTransport, type FixtureFile, type FixtureTransport } from "./github/fixture.ts";
import { buildSnapshot } from "./snapshot.ts";
import type { Manifest, SnapshotStore } from "./store.ts";
import { dispatchTriggers, type PublicTriggerPlan, type TriggerEnv, type TriggerResult } from "./triggers.ts";
import type { Snapshot, SnapshotPayload, SnapshotStats } from "./types.ts";
import { snapshotStats } from "./types.ts";

export type Logger = (message: string, detail?: Record<string, unknown>) => void;

export type SourceOptions = {
  config: LoomConfig;
  /** Directory holding `responses.json`; when set, no network is used. */
  fixtureDir?: string | null;
  token?: string | null;
  cache?: ResponseCache | null;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  logger?: Logger;
  tolerateErrors?: boolean;
};

export type ComputedSnapshot = {
  snapshot: Snapshot;
  payload: SnapshotPayload;
  client: GitHubClient;
  fixture: FixtureTransport | null;
  cache: ResponseCache;
  stats: SnapshotStats;
};

const FIXTURE_FILE = "responses.json";

export async function loadFixture(dir: string): Promise<{ transport: FixtureTransport; baseUrl: string }> {
  const path = dir.endsWith(".json") ? dir : `${dir}/${FIXTURE_FILE}`;
  const file = Bun.file(path);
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

function createClient(options: SourceOptions, cache: ResponseCache, baseUrl: string, fixture: FixtureTransport | null): GitHubClient {
  return new GitHubClient({
    baseUrl,
    token: options.token ?? null,
    cache,
    ...(fixture ? { fetch: fixture.fetch } : options.fetch ? { fetch: options.fetch } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
  });
}

/** Read the configured source into a normalised, content-addressed snapshot. */
export async function computeSnapshot(options: SourceOptions): Promise<ComputedSnapshot> {
  if (options.config.repos.length === 0) {
    throw new LoomError("config_invalid", "no repositories configured; add repos to loom.config.json");
  }

  const fixture = options.fixtureDir ? await loadFixture(options.fixtureDir) : null;
  const cache =
    options.cache === null
      ? new MemoryCache()
      : options.cache ?? new MemoryCache();
  const client = createClient(options, cache, fixture?.baseUrl ?? options.config.githubBaseUrl, fixture?.transport ?? null);

  const payload = await collectSnapshot({
    client,
    repos: options.config.repos,
    releases: options.config.releases,
    includeLatestCommit: options.config.includeLatestCommit,
    ...(options.tolerateErrors ? { tolerateErrors: true } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
  });

  const snapshot = buildSnapshot(payload);
  return {
    snapshot,
    payload: snapshot.payload,
    client,
    fixture: fixture?.transport ?? null,
    cache,
    stats: snapshotStats(snapshot.payload),
  };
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
};

export type SyncOutcome = {
  status: "created" | "unchanged" | "would-change";
  snapshot: Snapshot;
  previous: Snapshot | null;
  diff: DiffResult;
  manifest: Manifest | null;
  stats: SnapshotStats;
  triggers: { plans: PublicTriggerPlan[]; results: TriggerResult[] };
  requests: number;
  notModified: number;
  fixtureMissing: string[];
};

/**
 * One sync:
 * 1. read public state (conditional requests when a cache exists),
 * 2. diff it against the committed head,
 * 3. commit only when something actually changed,
 * 4. dispatch triggers only for committed changes.
 */
export async function runSync(options: RunSyncOptions): Promise<SyncOutcome> {
  const store = options.store;
  let cache: ResponseCache | null | undefined = options.cache;
  if (cache === undefined) {
    // A dry run must not touch the store at all, cache included.
    cache = options.dryRun ? new MemoryCache() : await FileCache.open(store.cachePath);
  }

  const computed = await computeSnapshot({ ...options, cache });
  const previous = await store.head();
  const diff = diffSnapshots(previous, computed.snapshot, { aliases: options.config.aliases });

  let status: SyncOutcome["status"] = "unchanged";
  let manifest: Manifest | null = await store.readManifest();
  let triggers: { plans: PublicTriggerPlan[]; results: TriggerResult[] } = { plans: [], results: [] };

  if (diff.changed) {
    if (options.dryRun) {
      status = "would-change";
      if (options.dispatch) {
        triggers = await dispatchTriggers(options.config.triggers, {
          diff,
          env: options.env ?? process.env,
          dryRun: true,
          ...(options.logger ? { logger: options.logger } : {}),
        });
      }
    } else {
      manifest = await store.commit(computed.snapshot, {
        source: computed.snapshot.payload.source,
        ...(options.clock ? { createdAt: options.clock().toISOString() } : {}),
      });
      status = "created";
      if (options.dispatch) {
        triggers = await dispatchTriggers(options.config.triggers, {
          diff,
          env: options.env ?? process.env,
          dryRun: false,
          allowMissing: options.allowMissingTriggers ?? false,
          ...(options.dispatchFetch ? { fetch: options.dispatchFetch } : {}),
          ...(options.logger ? { logger: options.logger } : {}),
        });
      }
    }
  }

  if (cache && "save" in cache) await cache.save();

  return {
    status,
    snapshot: computed.snapshot,
    previous,
    diff,
    manifest,
    stats: computed.stats,
    triggers,
    requests: computed.client.stats.requests,
    notModified: computed.client.stats.notModified,
    fixtureMissing: computed.fixture?.missing ?? [],
  };
}
