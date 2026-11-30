import { CancelledError, combineSignals, throwIfAborted } from "../concurrency.ts";
import { LoomError } from "../errors.ts";
import { redactUrl } from "../secrets.ts";
import { USER_AGENT } from "../version.ts";
import type { CacheEntry, ResponseCache } from "./cache.ts";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type RateLimit = {
  limit: number | null;
  remaining: number | null;
  used: number | null;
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
  /** Add randomised jitter so parallel clients do not retry in lockstep. */
  jitter?: boolean;
  random?: () => number;
  /** A rate-limit reset beyond this is reported instead of slept through. */
  maxRateLimitWaitMs?: number;
  /** Start no request when the advertised remaining budget is at or below this. */
  rateLimitReserve?: number;
  requestTimeoutMs?: number;
  perPage?: number;
  maxPages?: number;
  /** Caller-owned cancellation, combined with the per-request timeout. */
  signal?: AbortSignal;
  logger?: (message: string, detail?: Record<string, unknown>) => void;
};

export type GetOptions = {
  /** Accept a 304 without a cached body (returns `null`). */
  allowUncached304?: boolean;
  signal?: AbortSignal;
};

export type GetResult<T> =
  | { status: 200; body: T; etag: string | null; fromCache: false; next: string | null }
  | { status: 304; body: T | null; etag: string | null; fromCache: true; next: string | null };

export type GetAllResult<T> = {
  items: T[];
  pages: number;
  notModified: boolean;
};

const API_VERSION = "2022-11-28";
const DEFAULT_USER_AGENT = USER_AGENT;

function integer(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Parse GitHub's rate-limit headers. `Retry-After` may be delta-seconds or an
 * HTTP date; both are normalised to seconds so callers do not need to care.
 */
export function parseRateLimit(headers: Headers, nowMs = Date.now()): RateLimit {
  const reset = integer(headers.get("x-ratelimit-reset"));
  const retryAfterRaw = headers.get("retry-after");
  let retryAfterSeconds: number | null = null;
  if (retryAfterRaw !== null) {
    const seconds = Number.parseInt(retryAfterRaw, 10);
    if (Number.isFinite(seconds) && String(seconds) === retryAfterRaw.trim()) {
      retryAfterSeconds = Math.max(0, seconds);
    } else {
      const dateMs = Date.parse(retryAfterRaw);
      if (Number.isFinite(dateMs)) retryAfterSeconds = Math.max(0, Math.ceil((dateMs - nowMs) / 1000));
    }
  }
  return {
    limit: integer(headers.get("x-ratelimit-limit")),
    remaining: integer(headers.get("x-ratelimit-remaining")),
    used: integer(headers.get("x-ratelimit-used")),
    resetAt: reset === null ? null : new Date(reset * 1000).toISOString(),
    retryAfterSeconds,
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

export type ClientStats = {
  requests: number;
  notModified: number;
  retries: number;
  rateLimitWaits: number;
  waitMs: number;
  lastRateLimit: RateLimit | null;
  statuses: Record<string, number>;
};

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
  readonly #jitter: boolean;
  readonly #random: () => number;
  readonly #maxRateLimitWaitMs: number;
  readonly #rateLimitReserve: number;
  readonly #requestTimeoutMs: number;
  readonly #perPage: number;
  readonly #maxPages: number;
  readonly #signal: AbortSignal | undefined;
  readonly #logger: (message: string, detail?: Record<string, unknown>) => void;

  #requests = 0;
  #notModified = 0;
  #retries = 0;
  #rateLimitWaits = 0;
  #waitMs = 0;
  #lastRateLimit: RateLimit | null = null;
  readonly #statuses: Record<string, number> = {};

  constructor(options: GitHubClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "https://api.github.com").replace(/\/+$/, "");
    this.#token = options.token && options.token.length > 0 ? options.token : null;
    this.#userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.#cache = options.cache ?? { get: () => undefined, set: () => {}, save: async () => {}, size: () => 0 };
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#now = options.now ?? (() => Date.now());
    this.#maxRetries = Math.max(0, options.maxRetries ?? 4);
    this.#retryBaseMs = options.retryBaseMs ?? 100;
    this.#retryMaxMs = options.retryMaxMs ?? 2_000;
    this.#jitter = options.jitter ?? true;
    this.#random = options.random ?? Math.random;
    this.#maxRateLimitWaitMs = options.maxRateLimitWaitMs ?? 60_000;
    this.#rateLimitReserve = options.rateLimitReserve ?? 0;
    this.#requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
    this.#perPage = options.perPage ?? 100;
    this.#maxPages = options.maxPages ?? 20;
    this.#signal = options.signal;
    this.#logger = options.logger ?? (() => {});
  }

  get stats(): ClientStats {
    return {
      requests: this.#requests,
      notModified: this.#notModified,
      retries: this.#retries,
      rateLimitWaits: this.#rateLimitWaits,
      waitMs: this.#waitMs,
      lastRateLimit: this.#lastRateLimit,
      statuses: { ...this.#statuses },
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

  /** Exponential ceiling, optionally full-jittered (AWS-style) to avoid herds. */
  #backoff(attempt: number): number {
    const ceiling = Math.min(this.#retryMaxMs, this.#retryBaseMs * 2 ** attempt);
    if (!this.#jitter) return ceiling;
    return Math.max(0, Math.floor(this.#random() * ceiling));
  }

  /** Wait implied by a rate-limit response, or `null` when it is not a rate limit. */
  #rateLimitWaitMs(response: Response): number | null {
    const rate = parseRateLimit(response.headers, this.#now());
    this.#lastRateLimit = rate;
    const retryAfterMs = rate.retryAfterSeconds === null ? null : rate.retryAfterSeconds * 1000;
    const resetMs = rate.resetAt === null ? null : Math.max(0, Date.parse(rate.resetAt) - this.#now());
    if (response.status === 429) {
      return retryAfterMs ?? resetMs ?? this.#backoff(0);
    }
    if (response.status === 403) {
      if (rate.remaining === 0) return resetMs ?? retryAfterMs ?? null;
      if (retryAfterMs !== null) return retryAfterMs;
      // A secondary limit can omit rate headers entirely; a `Retry-After` is
      // the only trustworthy signal then.
      if (rate.remaining === null && resetMs !== null) return resetMs;
    }
    return null;
  }

  async #wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
    throwIfAborted(signal);
    if (ms <= 0) return;
    this.#waitMs += ms;
    if (!signal) {
      await this.#sleep(ms);
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        cleanup();
        reject(new CancelledError("cancelled while waiting"));
      };
      const cleanup = (): void => signal.removeEventListener("abort", onAbort);
      signal.addEventListener("abort", onAbort, { once: true });
      this.#sleep(ms).then(
        () => {
          cleanup();
          resolve();
        },
        (error: unknown) => {
          cleanup();
          reject(error);
        },
      );
    });
  }

  /**
   * Refuse to start a request when the previous response already said the
   * budget is exhausted. Sleeping inside the advertised reset is the right
   * behaviour for a background poller; a long reset is reported instead.
   */
  async #awaitBudget(signal: AbortSignal | undefined): Promise<void> {
    const rate = this.#lastRateLimit;
    if (!rate || rate.remaining === null || rate.remaining > this.#rateLimitReserve) return;
    if (rate.resetAt === null) return;
    const waitMs = Math.max(0, Date.parse(rate.resetAt) - this.#now());
    if (waitMs <= 0) return;
    if (waitMs > this.#maxRateLimitWaitMs) {
      throw new LoomError("rate_limit_exhausted", "GitHub rate limit exhausted before the next request", {
        resetAt: rate.resetAt,
        waitMs,
        remaining: rate.remaining,
      });
    }
    this.#rateLimitWaits += 1;
    this.#logger("rate limit: waiting for reset", { waitMs, resetAt: rate.resetAt });
    await this.#wait(waitMs, signal);
  }

  async #http(url: string, options: GetOptions): Promise<GetResult<unknown>> {
    const cached = this.#cache.get(url);
    let lastError: LoomError | null = null;
    const outer = combineSignals([this.#signal, options.signal]);
    if (outer?.aborted) {
      throw new LoomError("cancelled", `GET ${redactUrl(url)} cancelled`, { url: redactUrl(url) });
    }

    for (let attempt = 0; attempt <= this.#maxRetries; attempt += 1) {
      if (outer?.aborted) {
        throw new LoomError("cancelled", `GET ${redactUrl(url)} cancelled`, { url: redactUrl(url) });
      }
      if (attempt > 0) this.#retries += 1;
      await this.#awaitBudget(outer);

      let response: Response;
      try {
        this.#requests += 1;
        response = await this.#fetch(url, {
          method: "GET",
          headers: this.#headers(url),
          signal: combineSignals([outer, AbortSignal.timeout(this.#requestTimeoutMs)]),
          redirect: "follow",
        });
      } catch (error) {
        if (outer?.aborted || error instanceof CancelledError) {
          throw new LoomError("cancelled", `GET ${redactUrl(url)} cancelled`, { url: redactUrl(url) });
        }
        const aborted = error instanceof Error && error.name === "AbortError";
        lastError = new LoomError(
          "network_error",
          `GET ${redactUrl(url)} failed${aborted ? " (timeout)" : ""}: ${(error as Error).message}`,
          { url: redactUrl(url), attempt, timeout: aborted },
        );
        if (attempt < this.#maxRetries) {
          const wait = this.#backoff(attempt);
          this.#logger("retry: network error", { url: redactUrl(url), attempt, waitMs: wait });
          await this.#wait(wait, outer);
          continue;
        }
        throw lastError;
      }

      this.#statuses[String(response.status)] = (this.#statuses[String(response.status)] ?? 0) + 1;
      this.#lastRateLimit = parseRateLimit(response.headers, this.#now());

      if (response.status === 304) {
        this.#notModified += 1;
        const entry: CacheEntry | undefined = cached;
        if (!entry && !options.allowUncached304) {
          throw new LoomError("store_corrupt", "GitHub answered 304 but no cached body exists", {
            url: redactUrl(url),
          });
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
            throw new LoomError("github_error", `GET ${redactUrl(url)} returned non-JSON`, {
              url: redactUrl(url),
              status: response.status,
            });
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
      if (rateWait !== null && rateWait > 0) {
        if (rateWait <= this.#maxRateLimitWaitMs && attempt < this.#maxRetries) {
          this.#rateLimitWaits += 1;
          this.#logger("retry: rate limited", { url: redactUrl(url), status: response.status, waitMs: rateWait });
          await this.#wait(rateWait, outer);
          continue;
        }
        throw new LoomError("rate_limit_exhausted", "GitHub rate limit exhausted", {
          url: redactUrl(url),
          status: response.status,
          resetAt: this.#lastRateLimit?.resetAt ?? null,
          waitMs: rateWait,
        });
      }

      const transient = response.status >= 500 || response.status === 408 || response.status === 425;
      if (transient && attempt < this.#maxRetries) {
        const retryAfter = this.#lastRateLimit?.retryAfterSeconds;
        const wait = retryAfter !== null && retryAfter !== undefined ? retryAfter * 1000 : this.#backoff(attempt);
        this.#logger("retry: server error", { url: redactUrl(url), status: response.status, waitMs: wait });
        await this.#wait(wait, outer);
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

      throw new LoomError("github_error", `GET ${redactUrl(url)} failed with ${response.status}: ${message}`, {
        url: redactUrl(url),
        status: response.status,
        rateLimit: this.#lastRateLimit,
      });
    }

    throw lastError ?? new LoomError("github_error", `GET ${redactUrl(url)} failed`, { url: redactUrl(url) });
  }

  /** GET a single JSON document, using the ETag cache when present. */
  async get<T>(pathOrUrl: string, options: GetOptions = {}): Promise<GetResult<T>> {
    const url = this.url(pathOrUrl);
    const result = await this.#http(url, options);
    return result as GetResult<T>;
  }

  /**
   * GET every page of a collection by following `Link: rel="next"`.
   * `notModified` is true only when every page answered 304. A repeated or
   * self-referential cursor is a GitHub bug, not an infinite loop: it is
   * reported as an error rather than followed forever.
   */
  async getAll<T>(pathOrUrl: string, options: GetOptions = {}): Promise<GetAllResult<T>> {
    const first = this.url(pathOrUrl);
    const start = new URL(first);
    if (!start.searchParams.has("per_page")) start.searchParams.set("per_page", String(this.#perPage));

    let cursor: string | null = start.toString();
    const seen = new Set<string>();
    const items: T[] = [];
    let pages = 0;
    let allNotModified = true;

    while (cursor !== null) {
      if (pages >= this.#maxPages) {
        throw new LoomError("github_error", `pagination exceeded ${this.#maxPages} pages`, { url: redactUrl(first) });
      }
      if (seen.has(cursor)) {
        throw new LoomError("github_error", `pagination loop at ${redactUrl(cursor)}`, { url: redactUrl(cursor) });
      }
      seen.add(cursor);
      const page: GetResult<unknown> = await this.#http(cursor, options);
      pages += 1;
      if (page.status === 304) {
        if (Array.isArray(page.body)) items.push(...(page.body as T[]));
        else allNotModified = false;
      } else {
        allNotModified = false;
        if (!Array.isArray(page.body)) {
          throw new LoomError("github_error", `expected an array from ${redactUrl(cursor)}`, {
            url: redactUrl(cursor),
          });
        }
        items.push(...(page.body as T[]));
      }
      cursor = page.next;
    }

    return { items, pages, notModified: allNotModified && pages > 0 };
  }
}
