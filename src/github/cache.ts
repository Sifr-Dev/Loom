import { canonicalize } from "../canonical.ts";
import { readJsonIfExists, writeFileAtomic } from "../fs.ts";

export const CACHE_SCHEMA = "loom/http-cache@1";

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
  schema: typeof CACHE_SCHEMA;
  entries: Record<string, CacheEntry>;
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

/**
 * ETag cache persisted as one canonical JSON file. Keys are URLs, values are
 * the last body and its validator, so a 304 can be answered without network
 * payload and without a second request.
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
    const file = await readJsonIfExists<CacheFile>(path);
    const entries = new Map<string, CacheEntry>();
    if (file && file.schema === CACHE_SCHEMA && file.entries) {
      for (const [key, entry] of Object.entries(file.entries)) {
        if (entry && typeof entry.etag === "string" && "body" in entry) entries.set(key, entry);
      }
    }
    return new FileCache(path, entries);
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
}
