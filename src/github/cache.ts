import { canonicalize } from "../canonical.ts";
import { quarantineFile, readJsonIfExists, readTextIfExists, writeFileAtomic } from "../fs.ts";

export const CACHE_SCHEMA = "loom/http-cache@1";
/** Read-only compatibility with the pre-release layout. */
export const LEGACY_CACHE_SCHEMAS = ["loom/http-cache@0"] as const;

export type CacheEntry = {
  /** Strong ETag from GitHub. */
  etag: string;
  /** Parsed response body, replayed on 304. */
  body: unknown;
  /** ISO timestamp of the fetch that produced the entry. */
  fetchedAt: string;
  /** Next-page URL from the Link header, so a 304 can continue pagination. */
  next?: string | null;
};

export type CacheFile = {
  schema: string;
  entries: Record<string, CacheEntry>;
};

export type CacheOpenResult = {
  cache: FileCache;
  recovered: boolean;
  quarantined: string | null;
};

export interface ResponseCache {
  get(key: string): CacheEntry | undefined;
  set(key: string, entry: CacheEntry): void;
  save(): Promise<void>;
  size(): number;
}

export class MemoryCache implements ResponseCache {
  readonly #entries = new Map<string, CacheEntry>();

  get(key: string): CacheEntry | undefined {
    return this.#entries.get(key);
  }

  set(key: string, entry: CacheEntry): void {
    this.#entries.set(key, entry);
  }

  async save(): Promise<void> {
    /* nothing durable */
  }

  size(): number {
    return this.#entries.size;
  }
}

function isEntry(value: unknown): value is CacheEntry {
  if (value === null || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return typeof entry["etag"] === "string" && entry["etag"].length > 0 && "body" in entry;
}

/**
 * ETag cache persisted as one JSON file. Keys are URLs, values are the last
 * body and its validator, so a 304 can be answered without a network payload.
 *
 * A cache is an optimisation, never a source of truth. A corrupt or unreadable
 * file is quarantined and replaced with an empty cache, which costs one full
 * fetch and never blocks a sync. Schema misses are treated the same way, but
 * only after `loom migrate` has had a chance to run.
 */
export class FileCache implements ResponseCache {
  readonly #path: string;
  readonly #entries: Map<string, CacheEntry>;
  #dirty = false;

  private constructor(path: string, entries: Map<string, CacheEntry>) {
    this.#path = path;
    this.#entries = entries;
  }

  static async open(path: string): Promise<FileCache> {
    return (await FileCache.openWithRecovery(path)).cache;
  }

  static async openWithRecovery(path: string): Promise<CacheOpenResult> {
    const text = await readTextIfExists(path);
    if (text === null) {
      return { cache: new FileCache(path, new Map()), recovered: false, quarantined: null };
    }
    let file: CacheFile | null = null;
    try {
      file = JSON.parse(text) as CacheFile;
    } catch {
      file = null;
    }
    const knownSchema =
      file !== null &&
      typeof file.schema === "string" &&
      (file.schema === CACHE_SCHEMA || (LEGACY_CACHE_SCHEMAS as readonly string[]).includes(file.schema));
    if (file === null || !knownSchema || file.entries === null || typeof file.entries !== "object") {
      const quarantined = await quarantineFile(path, "corrupt-cache");
      return { cache: new FileCache(path, new Map()), recovered: true, quarantined };
    }

    const entries = new Map<string, CacheEntry>();
    let dropped = 0;
    for (const [key, entry] of Object.entries(file.entries)) {
      if (isEntry(entry)) entries.set(key, entry);
      else dropped += 1;
    }
    const cache = new FileCache(path, entries);
    if (file.schema !== CACHE_SCHEMA || dropped > 0) {
      cache.#dirty = true;
      await cache.save();
    }
    return { cache, recovered: file.schema !== CACHE_SCHEMA || dropped > 0, quarantined: null };
  }

  get(key: string): CacheEntry | undefined {
    return this.#entries.get(key);
  }

  set(key: string, entry: CacheEntry): void {
    const previous = this.#entries.get(key);
    if (previous && previous.etag === entry.etag && canonicalize(previous.body) === canonicalize(entry.body)) {
      return;
    }
    this.#entries.set(key, entry);
    this.#dirty = true;
  }

  delete(key: string): boolean {
    const removed = this.#entries.delete(key);
    if (removed) this.#dirty = true;
    return removed;
  }

  async save(): Promise<void> {
    if (!this.#dirty) return;
    const entries: Record<string, CacheEntry> = {};
    for (const key of [...this.#entries.keys()].sort()) {
      const entry = this.#entries.get(key);
      if (entry) entries[key] = entry;
    }
    const payload: CacheFile = { schema: CACHE_SCHEMA, entries };
    await writeFileAtomic(this.#path, `${JSON.stringify(payload, null, 2)}\n`);
    this.#dirty = false;
  }

  size(): number {
    return this.#entries.size;
  }

  /** Drop entries whose validators are older than `maxAgeMs`. */
  prune(maxAgeMs: number, nowMs = Date.now()): number {
    let removed = 0;
    for (const [key, entry] of this.#entries) {
      const fetched = Date.parse(entry.fetchedAt);
      if (Number.isFinite(fetched) && nowMs - fetched > maxAgeMs) {
        this.#entries.delete(key);
        this.#dirty = true;
        removed += 1;
      }
    }
    return removed;
  }

  /** Read without creating a cache instance; used by `loom doctor`. */
  static async inspect(path: string): Promise<{ present: boolean; valid: boolean; entries: number; schema: string | null }> {
    const text = await readTextIfExists(path);
    if (text === null) return { present: false, valid: false, entries: 0, schema: null };
    try {
      const file = JSON.parse(text) as CacheFile;
      const valid =
        typeof file.schema === "string" &&
        (file.schema === CACHE_SCHEMA || (LEGACY_CACHE_SCHEMAS as readonly string[]).includes(file.schema)) &&
        file.entries !== null &&
        typeof file.entries === "object";
      return {
        present: true,
        valid,
        entries: valid ? Object.values(file.entries).filter(isEntry).length : 0,
        schema: typeof file.schema === "string" ? file.schema : null,
      };
    } catch {
      return { present: true, valid: false, entries: 0, schema: null };
    }
  }
}

export { readJsonIfExists };
