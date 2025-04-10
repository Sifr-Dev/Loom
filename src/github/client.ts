import { LoomError } from "../errors.ts";
import type { CacheEntry, ResponseCache } from "./cache.ts";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type RateLimit = {
  limit: number | null;
  remaining: number | null;
  resetAt: string | null;
  retryAfterSeconds: number | null;
};

export type GitHubClientOptions = {
  baseUrl?: string;
  /** Optional; public reads work without it. Never logged or stored. */
  token?: string | null;
  userAgent?: string;
  cache?: ResponseCache;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Retries after the first attempt, for 5xx, rate limits, and transport errors. */
  maxRetries?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  /** A rate-limit reset beyond this is reported instead of slept through. */
  maxRateLimitWaitMs?: number;
  requestTimeoutMs?: number;
  perPage?: number;
  maxPages?: number;
  logger?: (message: string, detail?: Record<string, unknown>) => void;
};

export type GetOptions = {
  /** Accept a 304 without a cached body (returns `null`). */
  allowUncached304?: boolean;
};

export type GetResult<T> =
  | { status: 200; body: T; etag: string | null; fromCache: false; next: string | null }
  | { status: 304; body: T | null; etag: string | null; fromCache: true; next: string | null };

export type GetAllResult<T> = {
  items: T[];
  pages: number;
  notModified: boolean;
};

const API_VERSION = "2025-01-06";
const DEFAULT_USER_AGENT = "loom-sync/0.1 (+https://github.com/Sifr-Dev/Loom)";

export function parseRateLimit(headers: Headers): RateLimit {
  const int = (name: string): number | null => {
    const raw = headers.get(name);
    if (raw === null) return null;
    const value = Number.parseInt(raw, 10);
    return Number.isFinite(value) ? value : null;
  };
  const reset = int("x-ratelimit-reset");
  const retryAfterRaw = headers.get("retry-after");
  const retryAfter = retryAfterRaw === null ? null : Number.parseInt(retryAfterRaw, 10);
  return {
    limit: int("x-ratelimit-limit"),
    remaining: int("x-ratelimit-remaining"),
    resetAt: reset === null ? null : new Date(reset * 1000).toISOString(),
    retryAfterSeconds: retryAfter !== null && Number.isFinite(retryAfter) ? retryAfter : null,
  };
}

/** Extract and absolutise the `rel="next"` URL from a GitHub Link header. */
export function nextLink(header: string | null, baseUrl: string): string | null {
  if (!header) return null;
  for (const part of header.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="?([a-z]+)"?/.exec(part.trim());
    if (match && match[2] === "next" && match[1]) {
      try {
        return new URL(match[1], baseUrl).toString();
      } catch {
        return null;
      }
    }
  }
  return null;
}

export class GitHubClient {
  readonly baseUrl: string;
  readonly #token: string | null;
  readonly #userAgent: string;
  readonly #cache: ResponseCache;
  readonly #fetch: FetchLike;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #now: () => number;
  readonly #maxRetries: number;
  readonly #retryBaseMs: number;
  readonly #retryMaxMs: number;
  readonly #maxRateLimitWaitMs: number;
  readonly #requestTimeoutMs: number;
  readonly #perPage: number;
  readonly #maxPages: number;
  readonly #logger: (message: string, detail?: Record<string, unknown>) => void;

  #requests = 0;
  #notModified = 0;
  #retries = 0;
  #lastRateLimit: RateLimit | null = null;

  constructor(options: GitHubClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "https://api.github.com").replace(/\/+$/, "");
    this.#token = options.token && options.token.length > 0 ? options.token : null;
    this.#userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.#cache = options.cache ?? { get: () => undefined, set: () => {}, save: async () => {}, size: () => 0 };
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#now = options.now ?? (() => Date.now());
    this.#maxRetries = options.maxRetries ?? 4;
    this.#retryBaseMs = options.retryBaseMs ?? 100;
    this.#retryMaxMs = options.retryMaxMs ?? 2_000;
    this.#maxRateLimitWaitMs = options.maxRateLimitWaitMs ?? 60_000;
    this.#requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
    this.#perPage = options.perPage ?? 100;
    this.#maxPages = options.maxPages ?? 20;
    this.#logger = options.logger ?? (() => {});
  }

  get stats(): { requests: number; notModified: number; retries: number; lastRateLimit: RateLimit | null } {
    return {
      requests: this.#requests,
      notModified: this.#notModified,
      retries: this.#retries,
      lastRateLimit: this.#lastRateLimit,
    };
  }

  url(pathOrUrl: string): string {
    if (/^https?:\/\//.test(pathOrUrl)) return pathOrUrl;
    const path = pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`;
    return `${this.baseUrl}${path}`;
  }

  #headers(url: string): Headers {
    const headers = new Headers({
      accept: "application/vnd.github+json",
      "x-github-api-version": API_VERSION,
      "user-agent": this.#userAgent,
    });
    if (this.#token) headers.set("authorization", `Bearer ${this.#token}`);
    const cached = this.#cache.get(url);
    if (cached) headers.set("if-none-match", cached.etag);
    return headers;
  }

  #backoff(attempt: number): number {
    return Math.min(this.#retryMaxMs, this.#retryBaseMs * 2 ** attempt);
  }

  /** Wait implied by a rate-limit response, or `null` when it is not a rate limit. */
  #rateLimitWaitMs(response: Response): number | null {
    const rate = parseRateLimit(response.headers);
    this.#lastRateLimit = rate;
    const retryAfterMs = rate.retryAfterSeconds === null ? null : rate.retryAfterSeconds * 1000;
    const resetMs = rate.resetAt === null ? null : Math.max(0, Date.parse(rate.resetAt) - this.#now());
    if (response.status === 429) {
      return retryAfterMs ?? resetMs ?? this.#backoff(0);
    }
    if (response.status === 403) {
      const secondary = response.headers.get("x-ratelimit-remaining") === null;
      if (rate.remaining === 0) return resetMs ?? retryAfterMs ?? null;
      if (retryAfterMs !== null) return retryAfterMs;
      if (secondary && resetMs !== null) return resetMs;
    }
    return null;
  }

  async #http(url: string, options: GetOptions): Promise<GetResult<unknown>> {
    const cached = this.#cache.get(url);
    let lastError: LoomError | null = null;

    for (let attempt = 0; attempt <= this.#maxRetries; attempt += 1) {
      if (attempt > 0) this.#retries += 1;
      let response: Response;
      try {
        this.#requests += 1;
        response = await this.#fetch(url, {
          method: "GET",
          headers: this.#headers(url),
          signal: AbortSignal.timeout(this.#requestTimeoutMs),
          redirect: "follow",
        });
      } catch (error) {
        lastError = new LoomError("network_error", `GET ${url} failed: ${(error as Error).message}`, {
          url,
          attempt,
        });
        if (attempt < this.#maxRetries) {
          const wait = this.#backoff(attempt);
          this.#logger("retry: network error", { url, attempt, waitMs: wait });
          await this.#sleep(wait);
          continue;
        }
        throw lastError;
      }

      this.#lastRateLimit = parseRateLimit(response.headers);

      if (response.status === 304) {
        this.#notModified += 1;
        const entry: CacheEntry | undefined = cached;
        if (!entry && !options.allowUncached304) {
          throw new LoomError("store_corrupt", "GitHub answered 304 but no cached body exists", { url });
        }
        return {
          status: 304,
          body: (entry?.body ?? null) as unknown,
          etag: entry?.etag ?? response.headers.get("etag"),
          fromCache: true,
          next: entry?.next ?? null,
        };
      }

      if (response.status >= 200 && response.status < 300) {
        const text = await response.text();
        let body: unknown = null;
        if (text.length > 0) {
          try {
            body = JSON.parse(text);
          } catch {
            throw new LoomError("github_error", `GET ${url} returned non-JSON`, { url, status: response.status });
          }
        }
        const etag = response.headers.get("etag");
        const next = nextLink(response.headers.get("link"), url);
        if (etag) {
          this.#cache.set(url, { etag, body, fetchedAt: new Date(this.#now()).toISOString(), next });
        }
        return { status: 200, body, etag, fromCache: false, next };
      }

      const rateWait = this.#rateLimitWaitMs(response);
      if (rateWait !== null) {
        if (rateWait <= this.#maxRateLimitWaitMs && attempt < this.#maxRetries) {
          this.#logger("retry: rate limited", { url, status: response.status, waitMs: rateWait });
          await this.#sleep(rateWait);
          continue;
        }
        throw new LoomError("rate_limit_exhausted", "GitHub rate limit exhausted", {
          url,
          status: response.status,
          resetAt: this.#lastRateLimit?.resetAt ?? null,
          waitMs: rateWait,
        });
      }

      if (response.status >= 500 && attempt < this.#maxRetries) {
        const wait = this.#backoff(attempt);
        this.#logger("retry: server error", { url, status: response.status, waitMs: wait });
        await this.#sleep(wait);
        continue;
      }

      const text = await response.text();
      let message = text.slice(0, 300);
      let body: unknown = null;
      try {
        body = JSON.parse(text);
        if (body && typeof body === "object" && typeof (body as { message?: unknown }).message === "string") {
          message = (body as { message: string }).message;
        }
      } catch {
        /* keep the text excerpt */
      }

      throw new LoomError("github_error", `GET ${url} failed with ${response.status}: ${message}`, {
        url,
        status: response.status,
        rateLimit: this.#lastRateLimit,
      });
    }

    throw lastError ?? new LoomError("github_error", `GET ${url} failed`, { url });
  }

  /** GET a single JSON document, using the ETag cache when present. */
  async get<T>(pathOrUrl: string, options: GetOptions = {}): Promise<GetResult<T>> {
    const url = this.url(pathOrUrl);
    const result = await this.#http(url, options);
    return result as GetResult<T>;
  }

  /**
   * GET every page of a collection by following `Link: rel="next"`.
   * `notModified` is true only when every page answered 304.
   */
  async getAll<T>(pathOrUrl: string): Promise<GetAllResult<T>> {
    const first = this.url(pathOrUrl);
    const start = new URL(first);
    if (!start.searchParams.has("per_page")) start.searchParams.set("per_page", String(this.#perPage));

    let cursor: string | null = start.toString();
    const items: T[] = [];
    let pages = 0;
    let allNotModified = true;

    while (cursor !== null) {
      if (pages >= this.#maxPages) {
        throw new LoomError("github_error", `pagination exceeded ${this.#maxPages} pages`, { url: first });
      }
      const page: GetResult<unknown> = await this.#http(cursor, {});
      pages += 1;
      if (page.status === 304) {
        if (Array.isArray(page.body)) items.push(...(page.body as T[]));
        else allNotModified = false;
      } else {
        allNotModified = false;
        if (!Array.isArray(page.body)) {
          throw new LoomError("github_error", `expected an array from ${cursor}`, { url: cursor });
        }
        items.push(...(page.body as T[]));
      }
      cursor = page.next;
    }

    return { items, pages, notModified: allNotModified && pages > 0 };
  }
}
