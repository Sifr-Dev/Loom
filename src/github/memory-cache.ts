/**
 * The response cache contract and an in-memory implementation.
 *
 * Kept separate from `cache.ts` because that module persists to disk through
 * `node:fs`; the browser-safe data path imports only this file.
 */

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

export interface ResponseCache {
  get(key: string): CacheEntry | undefined;
  set(key: string, entry: CacheEntry): void;
  save(): Promise<void>;
  size(): number;
}

/**
 * A cache that lives for one process or one page view. It still answers `304`
 * responses with the previous body, so a repeated read inside one session is
 * cheap without any storage permission.
 */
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
