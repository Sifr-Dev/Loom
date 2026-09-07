/**
 * Public SDK surface.
 *
 * Loom is a TypeScript framework for synchronising public GitHub repositories
 * into deterministic snapshots. The CLI is a thin consumer of this class; an
 * application embeds the same class directly.
 *
 *   const loom = await Loom.open("loom.config.json", { token: process.env.GITHUB_TOKEN });
 *   const outcome = await loom.sync({ dispatch: true });
 *   const record = loom.siteRecord();
 *   await loom.close();
 */
import { resolve } from "node:path";

import {
  CONFIG_SCHEMA,
  loadConfig,
  parseConfig,
  type CollectConfig,
  type LoomConfig,
} from "./config.ts";
import { runSync, computeSnapshot, loadFixture, ownerAliasesOf, type SyncOutcome } from "./pipeline.ts";
import { SnapshotStore } from "./store.ts";
import { diffSnapshots, type DiffResult } from "./diff.ts";
import { buildSiteRecord, siteDigest, type SiteRecord } from "./site.ts";
import { renderSiteModule, type SiteModuleOptions } from "./site-module.ts";
import { discoverRepositories, type DiscoveryResult } from "./github/discovery.ts";
import { GitHubClient, type FetchLike } from "./github/client.ts";
import { MemoryCache } from "./github/memory-cache.ts";
import type { ResponseCache } from "./github/memory-cache.ts";
import { WebhookReceiver, type WebhookDecision, type WebhookInput } from "./webhook/receiver.ts";
import { DeliveryLog } from "./webhook/delivery.ts";
import type { TriggerEnv, TriggerResult } from "./triggers.ts";
import type { Snapshot, SnapshotError } from "./types.ts";
import { LoomError } from "./errors.ts";

/**
 * Whether a path exists, without assuming a runtime.
 *
 * The SDK runs under Bun, Node 20+, and anything that implements fetch; only
 * the existence check needs the filesystem, so it is resolved on demand and
 * the browser entry never reaches this module.
 */
async function fileExists(path: string): Promise<boolean> {
  const runtime = globalThis as { Bun?: { file(input: string): { exists(): Promise<boolean> } } };
  if (runtime.Bun?.file) return runtime.Bun.file(path).exists();
  try {
    const { access } = await import("node:fs/promises");
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export type Logger = (message: string, detail?: Record<string, unknown>) => void;

/** Lifecycle hooks. A plugin is awaited in order; a throw aborts the sync. */
export type LoomPluginContext = {
  config: LoomConfig;
  storeRoot: string;
  now: Date;
};

export type LoomPlugin = {
  name: string;
  onSnapshot?: (snapshot: Snapshot, context: LoomPluginContext) => void | Promise<void>;
  onDiff?: (diff: DiffResult, context: LoomPluginContext) => void | Promise<void>;
  onDeploy?: (results: TriggerResult[], context: LoomPluginContext) => void | Promise<void>;
  onError?: (error: unknown, context: LoomPluginContext) => void;
};

export type LoomEvent =
  | { type: "sync"; outcome: SyncOutcome }
  | { type: "snapshot"; snapshot: Snapshot }
  | { type: "diff"; diff: DiffResult }
  | { type: "deploy"; results: TriggerResult[] }
  | { type: "error"; error: unknown };

export type LoomListener = (event: LoomEvent) => void;

export type LoomOptions = {
  /** Working directory for a relative config/store path. */
  cwd?: string;
  /** GitHub PAT or App token. Read from `tokenEnv` when omitted. */
  token?: string | null;
  /** Environment variable holding the token. Defaults to `GITHUB_TOKEN`. */
  tokenEnv?: string;
  /** Injected fetch for tests, proxies, or an enterprise base URL. */
  fetch?: FetchLike;
  /** Injected fetch for deploy triggers (tests, proxies). */
  dispatchFetch?: FetchLike;
  /** Recorded fixture directory; when set, no network is used. */
  fixtureDir?: string | null;
  /** Cache override; `null` forces an in-memory cache. */
  cache?: ResponseCache | null;
  /** Environment used for trigger secrets. Defaults to `process.env`. */
  env?: TriggerEnv;
  logger?: Logger;
  now?: () => number;
  plugins?: readonly LoomPlugin[];
  signal?: AbortSignal;
  concurrency?: number;
  tolerateErrors?: boolean;
  /** Open the store for writing (default true). */
  createStore?: boolean;
};

export type LoomSyncOptions = {
  dryRun?: boolean;
  dispatch?: boolean;
  allowMissingTriggers?: boolean;
  signal?: AbortSignal;
  env?: TriggerEnv;
  /** Cross-process store lock. Defaults to true unless dryRun. */
  lock?: boolean;
  tolerateErrors?: boolean;
  concurrency?: number;
};

export type SiteExportOptions = SiteModuleOptions & {
  /** `json` (default) returns the canonical wire record; `ts` a typed module. */
  format?: "json" | "ts";
};

const RECOGNISED: readonly string[] = [CONFIG_SCHEMA];

/**
 * A stateful Loom instance. It owns nothing global: two instances with two
 * stores can run in one process. `close()` aborts in-flight work and drains the
 * store lock, so a server can shut down deterministically.
 */
export class Loom {
  readonly config: LoomConfig;
  readonly store: SnapshotStore;
  readonly #options: LoomOptions;
  readonly #plugins: LoomPlugin[];
  readonly #listeners = new Set<LoomListener>();
  readonly #controller = new AbortController();
  readonly #inflight = new Set<Promise<unknown>>();
  #receiver: WebhookReceiver | null = null;
  #closed = false;

  private constructor(config: LoomConfig, store: SnapshotStore, options: LoomOptions) {
    this.config = config;
    this.store = store;
    this.#options = options;
    this.#plugins = [...(options.plugins ?? [])];
  }

  /**
   * Resolve a config from a path, a raw object, or nothing (defaults), then
   * open its store. `input` may be a `LoomConfig`, a raw config object, or a
   * path; `undefined` uses `loom.config.json` when present.
   */
  static async open(input?: LoomConfig | Record<string, unknown> | string | null, options: LoomOptions = {}): Promise<Loom> {
    const cwd = options.cwd ?? process.cwd();
    let config: LoomConfig;
    if (typeof input === "string") {
      config = await loadConfig(resolve(cwd, input));
    } else if (input === undefined || input === null) {
      const candidate = resolve(cwd, "loom.config.json");
      config = (await fileExists(candidate)) ? await loadConfig(candidate) : await loadConfig(null);
    } else {
      config = parseConfig(input);
    }
    const root = resolve(cwd, config.store);
    const store = await SnapshotStore.open(root, { create: options.createStore !== false });
    return new Loom(config, store, options);
  }

  /** Wrap an already-opened store (used by the CLI). */
  static attach(config: LoomConfig, store: SnapshotStore, options: LoomOptions = {}): Loom {
    return new Loom(config, store, options);
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Effective token: explicit option, then the configured env var. Never logged. */
  get token(): string | null {
    if (this.#options.token !== undefined) {
      return this.#options.token && this.#options.token.length > 0 ? this.#options.token : null;
    }
    const name = this.#options.tokenEnv ?? "GITHUB_TOKEN";
    const value = (this.#options.env ?? process.env)[name];
    return value && value.length > 0 ? value : null;
  }

  #signal(extra?: AbortSignal): AbortSignal {
    if (!extra) return this.#controller.signal;
    // `AbortSignal.any` composes without adding a listener per sync, so a
    // long-lived server instance cannot accumulate listeners on the root signal.
    return AbortSignal.any([this.#controller.signal, extra]);
  }

  #guard(): void {
    if (this.#closed) throw new LoomError("cancelled", "Loom instance is closed", { closed: true });
  }

  #track<T>(promise: Promise<T>): Promise<T> {
    this.#inflight.add(promise);
    promise.finally(() => this.#inflight.delete(promise)).catch(() => {});
    return promise;
  }

  #emit(event: LoomEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch {
        /* a listener must never break a sync */
      }
    }
  }

  #pluginContext(): LoomPluginContext {
    return { config: this.config, storeRoot: this.store.root, now: new Date(this.#options.now?.() ?? Date.now()) };
  }

  /** Subscribe to sync lifecycle events. Returns an unsubscribe function. */
  subscribe(listener: LoomListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Add a plugin after construction; returns the instance for chaining. */
  use(plugin: LoomPlugin): this {
    this.#plugins.push(plugin);
    return this;
  }

  /** Discover public repositories for `config.discovery.owners` without committing. */
  async discover(options: { signal?: AbortSignal } = {}): Promise<DiscoveryResult> {
    this.#guard();
    const client = await this.#client();
    return discoverRepositories({
      client,
      config: this.config.discovery,
      ...(this.#options.logger ? { logger: this.#options.logger } : {}),
      signal: this.#signal(options.signal),
    });
  }

  async #client(): Promise<GitHubClient> {
    const cache = this.#options.cache === null ? new MemoryCache() : (this.#options.cache ?? new MemoryCache());
    const fixture = this.#options.fixtureDir ? await loadFixture(this.#options.fixtureDir) : null;
    return new GitHubClient({
      baseUrl: fixture?.baseUrl ?? this.config.githubBaseUrl,
      token: this.token,
      cache,
      ...(fixture ? { fetch: fixture.transport.fetch } : this.#options.fetch ? { fetch: this.#options.fetch } : {}),
      ...(this.#options.now ? { now: this.#options.now } : {}),
      ...(this.#options.logger ? { logger: this.#options.logger } : {}),
    });
  }

  /**
   * One synchronisation. Reads public state, diffs it against the committed
   * head, commits only on change, and dispatches the durable outbox. Plugins
   * and subscribers observe the outcome before the promise resolves.
   */
  async sync(options: LoomSyncOptions = {}): Promise<SyncOutcome> {
    this.#guard();
    const dryRun = options.dryRun === true;
    const env = options.env ?? this.#options.env ?? process.env;
    const run = (async (): Promise<SyncOutcome> => {
      const outcome = await runSync({
        config: this.config,
        store: this.store,
        token: this.token,
        dryRun,
        dispatch: options.dispatch === true,
        allowMissingTriggers: options.allowMissingTriggers === true,
        tolerateErrors: options.tolerateErrors ?? this.#options.tolerateErrors ?? false,
        lock: options.lock ?? !dryRun,
        env,
        signal: this.#signal(options.signal),
        ...(this.#options.fixtureDir ? { fixtureDir: this.#options.fixtureDir } : {}),
        ...(this.#options.dispatchFetch ? { dispatchFetch: this.#options.dispatchFetch } : {}),
        ...((options.concurrency ?? this.#options.concurrency) !== undefined
          ? { concurrency: options.concurrency ?? this.#options.concurrency }
          : {}),
        ...(this.#options.now ? { now: this.#options.now } : {}),
        ...(this.#options.logger ? { logger: this.#options.logger } : {}),
      });
      return outcome;
    })();

    try {
      const outcome = await this.#track(run);
      const context = this.#pluginContext();
      for (const plugin of this.#plugins) await plugin.onSnapshot?.(outcome.snapshot, context);
      for (const plugin of this.#plugins) await plugin.onDiff?.(outcome.diff, context);
      if (outcome.triggers.results.length > 0) {
        for (const plugin of this.#plugins) await plugin.onDeploy?.(outcome.triggers.results, context);
        this.#emit({ type: "deploy", results: outcome.triggers.results });
      }
      this.#emit({ type: "snapshot", snapshot: outcome.snapshot });
      this.#emit({ type: "diff", diff: outcome.diff });
      this.#emit({ type: "sync", outcome });
      return outcome;
    } catch (error) {
      const context = this.#pluginContext();
      for (const plugin of this.#plugins) {
        try {
          plugin.onError?.(error, context);
        } catch {
          /* ignore plugin errors */
        }
      }
      this.#emit({ type: "error", error });
      throw error;
    }
  }

  /** Compute the current snapshot without committing it. */
  async snapshot(): Promise<Snapshot> {
    this.#guard();
    const computed = await computeSnapshot({
      config: this.config,
      token: this.token,
      ...(this.#options.fixtureDir ? { fixtureDir: this.#options.fixtureDir } : {}),
      ...(this.#options.fetch ? { fetch: this.#options.fetch } : {}),
      ...(this.#options.now ? { now: this.#options.now } : {}),
      ...(this.#options.logger ? { logger: this.#options.logger } : {}),
      tolerateErrors: this.#options.tolerateErrors ?? false,
      ...(this.#options.concurrency !== undefined ? { concurrency: this.#options.concurrency } : {}),
    });
    return computed.snapshot;
  }

  /** Diff the committed head against another snapshot, or the committed state against a fresh read. */
  async diff(options: { from?: Snapshot | null; to?: Snapshot } = {}): Promise<DiffResult> {
    this.#guard();
    const from = options.from === undefined ? await this.store.head() : options.from;
    const to = options.to ?? (await this.store.head());
    if (to === null) throw new LoomError("snapshot_missing", "store has no snapshot to diff");
    return diffSnapshots(from, to, { aliases: this.config.aliases });
  }

  /** Build the site record from a snapshot (defaults to the committed head). */
  async siteRecord(snapshot?: Snapshot): Promise<SiteRecord> {
    const source = snapshot ?? (await this.store.head());
    if (source === null) throw new LoomError("snapshot_missing", "store has no snapshot; run sync first");
    return buildSiteRecord(source, {
      aliases: this.config.aliases,
      ownerAliases: { ...this.config.ownerAliases, ...ownerAliasesOf(source) },
    });
  }

  /** Render the typed website module from a record. */
  async siteModule(options: SiteModuleOptions = {}): Promise<string> {
    return renderSiteModule(await this.siteRecord(), options);
  }

  /** Content address of the site record, usable as a cache/deploy key. */
  async siteDigest(): Promise<string> {
    return siteDigest(await this.siteRecord());
  }

  /**
   * Open the signed-webhook receiver for this store. The secret comes from the
   * configured environment variable unless `secret` is given explicitly.
   */
  async receiver(options: { secret?: string; secrets?: string[] } = {}): Promise<WebhookReceiver> {
    this.#guard();
    if (this.#receiver) return this.#receiver;
    const env = this.#options.env ?? process.env;
    const fromEnv = env[this.config.webhook.secretEnv];
    const secrets = options.secrets ?? (options.secret ? [options.secret] : fromEnv ? [fromEnv] : []);
    if (secrets.length === 0) {
      throw new LoomError("secret_missing", `webhook secret ${this.config.webhook.secretEnv} is not set`, {
        env: this.config.webhook.secretEnv,
      });
    }
    const deliveries = await DeliveryLog.open(this.store.webhookStatePath);
    this.#receiver = new WebhookReceiver({
      secrets,
      deliveries,
      branches: this.config.branches,
      branchDiscovery: true,
      toleranceSeconds: this.config.webhook.toleranceSeconds,
      maxBodyBytes: this.config.webhook.maxBodyBytes,
    });
    return this.#receiver;
  }

  /** Verify a raw webhook request against the configured secret. */
  async verifyWebhook(input: WebhookInput, options: { secret?: string } = {}): Promise<WebhookDecision> {
    return (await this.receiver(options)).handle(input);
  }

  /** Abort in-flight work and wait for it to settle. Idempotent. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#controller.abort();
    await Promise.allSettled([...this.#inflight]);
    this.#listeners.clear();
  }

  /** Alias for `close()` used by servers that drain before exiting. */
  async drain(): Promise<void> {
    return this.close();
  }

  /** Programmatic errors, mirrors `SnapshotError`. */
  static describeError(error: unknown): SnapshotError | { code: string; message: string } {
    if (error instanceof LoomError) return { repo: "", code: error.code, message: error.message };
    return { code: "unexpected", message: error instanceof Error ? error.message : String(error) };
  }
}

/** Convenience constructor: `createLoom(config, options)`. */
export function createLoom(
  input?: LoomConfig | Record<string, unknown> | string | null,
  options: LoomOptions = {},
): Promise<Loom> {
  return Loom.open(input, options);
}

/** A ready-made GitHub client for callers that only need raw reads. */
export function createGitHubClient(config: LoomConfig, options: Omit<LoomOptions, "config"> = {}): GitHubClient {
  const env = options.env ?? process.env;
  const token = options.token !== undefined ? options.token : (env[options.tokenEnv ?? "GITHUB_TOKEN"] ?? null);
  return new GitHubClient({
    baseUrl: config.githubBaseUrl,
    token,
    cache: options.cache === null ? new MemoryCache() : (options.cache ?? new MemoryCache()),
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
  });
}

/** Exported so consumers can type their own collection policy. */
export type { CollectConfig, LoomConfig };

/** Error classes a consumer may catch. */
export { LoomError };

/** Recognised config schemas, for forward-compatible consumers. */
export const SUPPORTED_CONFIG_SCHEMAS: readonly string[] = RECOGNISED;
