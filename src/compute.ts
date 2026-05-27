/**
 * Reading public state without a store.
 *
 * `computeSnapshot` is the read half of a sync: discovery, conditional
 * collection, normalisation, and the content address. It never touches the
 * filesystem and never imports a Node builtin, so the same function runs in a
 * worker, in a browser page, and in the CLI. `pipeline.ts` adds the store,
 * outbox, and trigger dispatch around it.
 */
import type { LoomConfig } from "./config.ts";
import { canonicalRepoDisplay, canonicalRepoKey } from "./config.ts";
import { LoomError } from "./errors.ts";
import { collectSnapshot } from "./github/collect.ts";
import { discoverRepositories } from "./github/discovery.ts";
import { GitHubClient, type FetchLike } from "./github/client.ts";
import { MemoryCache, type ResponseCache } from "./github/memory-cache.ts";
import type { FixtureTransport } from "./github/fixture.ts";
import { buildSnapshot } from "./snapshot.ts";
import type { Snapshot, SnapshotPayload, SnapshotSource, SnapshotStats } from "./types.ts";
import { snapshotStats } from "./types.ts";

export type Logger = (message: string, detail?: Record<string, unknown>) => void;

/** Owner aliases recorded in a snapshot source, as a lookup table. */
export function ownerAliasesOf(snapshot: Snapshot): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of snapshot.payload.source.ownerAliases ?? []) out[entry.from] = entry.to;
  return out;
}

/** A recorded transport and the base URL its routes were recorded against. */
export type RecordedSource = {
  transport: FixtureTransport;
  baseUrl: string;
};

export type SourceOptions = {
  config: LoomConfig;
  /** Recorded responses; when set, no network is used. */
  fixture?: RecordedSource | null;
  token?: string | null;
  cache?: ResponseCache | null;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  logger?: Logger;
  tolerateErrors?: boolean;
  /** Previous payload for partial-failure retention. */
  previous?: SnapshotPayload | null;
  /** Repository fan-out bound. */
  concurrency?: number;
  signal?: AbortSignal;
};

export type ComputedSnapshot = {
  snapshot: Snapshot;
  payload: SnapshotPayload;
  client: GitHubClient;
  fixture: FixtureTransport | null;
  cache: ResponseCache;
  stats: SnapshotStats;
};

function createClient(
  options: SourceOptions,
  cache: ResponseCache,
  baseUrl: string,
  fixture: FixtureTransport | null,
): GitHubClient {
  return new GitHubClient({
    baseUrl,
    token: options.token ?? null,
    cache,
    ...(fixture ? { fetch: fixture.fetch } : options.fetch ? { fetch: options.fetch } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

/** Read the configured source into a normalised, content-addressed snapshot. */
export async function computeSnapshot(options: SourceOptions): Promise<ComputedSnapshot> {
  const explicit = options.config.repos;
  const discovery = options.config.discovery;
  if (explicit.length === 0 && discovery.owners.length === 0) {
    throw new LoomError(
      "config_invalid",
      "no repositories configured; add repos or discovery.owners to loom.config.json",
    );
  }

  const fixture = options.fixture ?? null;
  const cache = options.cache === null ? new MemoryCache() : (options.cache ?? new MemoryCache());
  const client = createClient(options, cache, fixture?.baseUrl ?? options.config.githubBaseUrl, fixture?.transport ?? null);

  let discovered: string[] = [];
  let discoverySource: SnapshotSource["discovery"] | undefined;
  let identity: string | null = null;
  const ownerAliases: Record<string, string> = { ...options.config.ownerAliases };
  if (discovery.owners.length > 0) {
    const result = await discoverRepositories({
      client,
      config: discovery,
      ownerAliases,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.logger ? { logger: options.logger } : {}),
    });
    discovered = result.repos;
    identity = result.identity;
    for (const alias of result.ownerAliases) ownerAliases[alias.from] = alias.to;
    discoverySource = {
      owners: result.owners,
      include: [...discovery.include].sort(),
      exclude: [...discovery.exclude].sort(),
      includeArchived: discovery.includeArchived,
      includeForks: discovery.includeForks,
      selected: result.repos.length,
    };
  }

  const seen = new Set<string>();
  const requests: string[] = [];
  const explicitCanonical = explicit.map((repo) => canonicalRepoDisplay(repo, ownerAliases));
  for (const repo of [...explicitCanonical, ...discovered]) {
    const key = canonicalRepoKey(repo, ownerAliases);
    if (seen.has(key)) continue;
    seen.add(key);
    requests.push(canonicalRepoDisplay(repo, ownerAliases));
  }
  if (requests.length === 0) {
    throw new LoomError("config_invalid", "discovery selected no repositories; refusing an empty snapshot");
  }

  const payload = await collectSnapshot({
    client,
    repos: requests,
    releases: options.config.releases,
    includeLatestCommit: options.config.includeLatestCommit,
    collect: options.config.collect,
    ownerAliases,
    ...(identity ? { identity } : {}),
    ...(options.tolerateErrors ? { tolerateErrors: true } : {}),
    ...(options.previous ? { previous: options.previous } : {}),
    ...(options.concurrency ? { concurrency: options.concurrency } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(discoverySource ? { discovery: discoverySource } : {}),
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
