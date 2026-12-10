import { afterEach, describe, expect, test } from "bun:test";

import { GitHubClient, nextLink, parseRateLimit } from "../src/github/client.ts";
import { MemoryCache } from "../src/github/cache.ts";
import { isLoomError } from "../src/errors.ts";
import { jsonResponse, startMockServer, type MockServer } from "./helpers.ts";

let server: MockServer | null = null;

afterEach(() => {
  server?.close();
  server = null;
});

function clientFor(mock: MockServer, overrides: Record<string, unknown> = {}): GitHubClient {
  return new GitHubClient({
    baseUrl: mock.baseUrl,
    sleep: async () => {},
    maxRetries: 3,
    retryBaseMs: 1,
    retryMaxMs: 4,
    random: () => 1,
    ...overrides,
  });
}

describe("conditional requests", () => {
  test("stores the ETag and replays the cached body on 304", async () => {
    let calls = 0;
    server = startMockServer((request) => {
      calls += 1;
      if (request.headers.get("if-none-match") === '"v1"') {
        return new Response(null, { status: 304, headers: { etag: '"v1"' } });
      }
      return jsonResponse({ name: "Stele" }, { headers: { etag: '"v1"' } });
    });

    const cache = new MemoryCache();
    const client = clientFor(server, { cache });
    const first = await client.get<{ name: string }>("/repos/Sifr-Dev/Stele");
    const second = await client.get<{ name: string }>("/repos/Sifr-Dev/Stele");

    expect(first.status).toBe(200);
    expect(first.body?.name).toBe("Stele");
    expect(second.status).toBe(304);
    expect(second.body?.name).toBe("Stele");
    expect(calls).toBe(2);
    expect(client.stats.notModified).toBe(1);
    expect(cache.get(`${server.baseUrl}/repos/Sifr-Dev/Stele`)?.etag).toBe('"v1"');
  });

  test("a 304 without a cached body is reported, not guessed", async () => {
    server = startMockServer(() => new Response(null, { status: 304 }));
    const client = clientFor(server);
    await expect(client.get("/repos/x/y")).rejects.toMatchObject({ code: "store_corrupt" });
  });

  test("sends the token, user agent, and API version headers", async () => {
    server = startMockServer(() => jsonResponse({ ok: true }));
    const client = clientFor(server, { token: "ghp_example_token_value", userAgent: "loom-test/1" });
    await client.get("/repos/a/b");

    const request = server.requests[0];
    expect(request?.headers.get("authorization")).toBe("Bearer ghp_example_token_value");
    expect(request?.headers.get("user-agent")).toBe("loom-test/1");
    expect(request?.headers.get("x-github-api-version")).toBe("2022-11-28");
    expect(request?.headers.get("accept")).toBe("application/vnd.github+json");
  });
});

describe("pagination", () => {
  test("follows rel=next until the last page", async () => {
    server = startMockServer((request, url) => {
      const page = url.searchParams.get("page") ?? "1";
      if (page === "1") {
        return jsonResponse([{ id: 1 }, { id: 2 }], {
          headers: {
            link: `<${url.origin}/items?page=2&per_page=100>; rel="next", <${url.origin}/items?page=2&per_page=100>; rel="last"`,
          },
        });
      }
      return jsonResponse([{ id: 3 }]);
    });

    const client = clientFor(server);
    const result = await client.getAll<{ id: number }>("/items");
    expect(result.items.map((item) => item.id)).toEqual([1, 2, 3]);
    expect(result.pages).toBe(2);
    expect(result.notModified).toBe(false);
  });

  test("adds per_page when the caller did not", async () => {
    server = startMockServer(() => jsonResponse([]));
    const client = clientFor(server);
    await client.getAll("/items");
    expect(server.requests[0]?.path).toContain("per_page=100");
  });

  test("reports notModified when every page answers 304", async () => {
    server = startMockServer((request) => {
      if (request.headers.get("if-none-match") === '"page"') {
        return new Response(null, { status: 304, headers: { etag: '"page"' } });
      }
      return jsonResponse([{ id: 1 }], { headers: { etag: '"page"' } });
    });

    const cache = new MemoryCache();
    const client = clientFor(server, { cache });
    await client.getAll("/items");
    const second = await client.getAll("/items");
    expect(second.notModified).toBe(true);
    expect(second.items).toEqual([{ id: 1 }]);
  });

  test("refuses to page past maxPages", async () => {
    server = startMockServer((_request, url) =>
      jsonResponse([], { headers: { link: `<${url.origin}/items?page=99>; rel="next"` } }),
    );
    const client = clientFor(server, { maxPages: 2 });
    await expect(client.getAll("/items")).rejects.toMatchObject({ code: "github_error" });
  });

  test("parses the Link header defensively", () => {
    expect(nextLink('<https://api.github.com/x?page=2>; rel="next"', "https://api.github.com")).toBe(
      "https://api.github.com/x?page=2",
    );
    expect(nextLink('<https://api.github.com/x?page=2>; rel="last"', "https://api.github.com")).toBeNull();
    expect(nextLink(null, "https://api.github.com")).toBeNull();
  });
});

describe("retries and rate limits", () => {
  test("retries 5xx with exponential backoff", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    server = startMockServer(() => {
      calls += 1;
      return calls < 3 ? jsonResponse({ message: "boom" }, { status: 502 }) : jsonResponse({ ok: true });
    });
    const client = clientFor(server, { sleep: async (ms: number) => sleeps.push(ms) });
    const result = await client.get<{ ok: boolean }>("/x");
    expect(result.body?.ok).toBe(true);
    expect(sleeps).toEqual([1, 2]);
    expect(client.stats.retries).toBe(2);
  });

  test("full jitter never exceeds the exponential ceiling", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    server = startMockServer(() => {
      calls += 1;
      return calls < 4 ? jsonResponse({ message: "boom" }, { status: 503 }) : jsonResponse({ ok: true });
    });
    const client = clientFor(server, {
      sleep: async (ms: number) => sleeps.push(ms),
      random: () => 0.5,
      retryBaseMs: 2,
      retryMaxMs: 100,
    });
    await client.get("/x");
    expect(sleeps).toEqual([1, 2, 4]);
  });

  test("fails after the retry budget is spent", async () => {
    server = startMockServer(() => jsonResponse({ message: "still broken" }, { status: 500 }));
    const client = clientFor(server, { maxRetries: 2 });
    let caught: unknown;
    try {
      await client.get("/x");
    } catch (error) {
      caught = error;
    }
    expect(isLoomError(caught)).toBe(true);
    expect((caught as { detail: { status: number } }).detail.status).toBe(500);
    expect(server.requests).toHaveLength(3);
  });

  test("retries 429 after Retry-After", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    server = startMockServer(() => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({ message: "slow down" }, { status: 429, headers: { "retry-after": "2" } });
      }
      return jsonResponse({ ok: true });
    });
    const client = clientFor(server, { sleep: async (ms: number) => sleeps.push(ms) });
    const result = await client.get<{ ok: boolean }>("/x");
    expect(result.status).toBe(200);
    expect(sleeps).toEqual([2000]);
  });

  test("retries 429 after a Retry-After HTTP date", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const now = 1_764_000_000_000;
    server = startMockServer(() => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse(
          { message: "slow down" },
          { status: 429, headers: { "retry-after": new Date(now + 3_000).toUTCString() } },
        );
      }
      return jsonResponse({ ok: true });
    });
    const client = clientFor(server, { sleep: async (ms: number) => sleeps.push(ms), now: () => now });
    const result = await client.get<{ ok: boolean }>("/x");
    expect(result.status).toBe(200);
    expect(sleeps).toEqual([3000]);
  });

  test("waits for the advertised reset before starting another request", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    let now = 1_764_000_000_000;
    server = startMockServer(() => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse(
          { ok: true },
          {
            headers: {
              "x-ratelimit-limit": "60",
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": String(Math.floor(now / 1000) + 2),
            },
          },
        );
      }
      return jsonResponse({ ok: true });
    });
    const client = clientFor(server, {
      now: () => now,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        now += ms;
      },
    });
    await client.get("/one");
    await client.get("/two");
    expect(sleeps).toEqual([2000]);
    expect(client.stats.rateLimitWaits).toBe(1);
    expect(server.requests).toHaveLength(2);
  });

  test("reports a reset beyond the wait budget instead of sleeping", async () => {
    let calls = 0;
    const now = 1_764_000_000_000;
    server = startMockServer(() => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse(
          { ok: true },
          {
            headers: {
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": String(Math.floor(now / 1000) + 3600),
            },
          },
        );
      }
      return jsonResponse({ ok: true });
    });
    const client = clientFor(server, { now: () => now, maxRateLimitWaitMs: 1000, sleep: async () => {} });
    await client.get("/one");
    await expect(client.get("/two")).rejects.toMatchObject({ code: "rate_limit_exhausted" });
    expect(calls).toBe(1);
  });

  test("cancellation surfaces as a cancelled error", async () => {
    const controller = new AbortController();
    const client = new GitHubClient({
      baseUrl: "https://api.github.com",
      sleep: async () => {},
      signal: controller.signal,
      fetch: async () => new Response(null, { status: 200 }),
    });
    controller.abort();
    await expect(client.get("/x")).rejects.toMatchObject({ code: "cancelled" });
  });

  test("a pagination loop is refused instead of followed forever", async () => {
    server = startMockServer((_request, url) =>
      jsonResponse([], { headers: { link: `<${url.origin}/items?page=1>; rel="next"` } }),
    );
    const client = clientFor(server);
    await expect(client.getAll("/items?page=1")).rejects.toMatchObject({ code: "github_error" });
  });

  test("reports an exhausted primary rate limit instead of sleeping for an hour", async () => {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    server = startMockServer(() =>
      jsonResponse(
        { message: "API rate limit exceeded" },
        {
          status: 403,
          headers: {
            "x-ratelimit-limit": "60",
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(reset),
          },
        },
      ),
    );
    const client = clientFor(server, { maxRateLimitWaitMs: 1000 });
    let caught: unknown;
    try {
      await client.get("/x");
    } catch (error) {
      caught = error;
    }
    expect(isLoomError(caught)).toBe(true);
    expect((caught as { code: string }).code).toBe("rate_limit_exhausted");
    expect((caught as { detail: { resetAt: string } }).detail.resetAt).toBe(
      new Date(reset * 1000).toISOString(),
    );
  });

  test("parses rate-limit headers", () => {
    const headers = new Headers({
      "x-ratelimit-limit": "5000",
      "x-ratelimit-remaining": "4998",
      "x-ratelimit-reset": "1764000000",
    });
    expect(parseRateLimit(headers)).toEqual({
      limit: 5000,
      remaining: 4998,
      used: null,
      resetAt: new Date(1764000000 * 1000).toISOString(),
      retryAfterSeconds: null,
    });
  });

  test("retries transport failures", async () => {
    let calls = 0;
    const client = new GitHubClient({
      baseUrl: "https://api.github.com",
      sleep: async () => {},
      maxRetries: 2,
      retryBaseMs: 1,
      random: () => 1,
      fetch: async () => {
        calls += 1;
        if (calls === 1) throw new Error("connection reset");
        return jsonResponse({ ok: true }, { headers: { etag: '"ok"' } });
      },
    });
    const result = await client.get<{ ok: boolean }>("/x");
    expect(result.status).toBe(200);
    expect(client.stats.retries).toBe(1);
  });
});

describe("errors", () => {
  test("surfaces the GitHub error message and status", async () => {
    server = startMockServer(() => jsonResponse({ message: "Not Found" }, { status: 404 }));
    const client = clientFor(server, { maxRetries: 0 });
    let caught: unknown;
    try {
      await client.get("/repos/missing/repo");
    } catch (error) {
      caught = error;
    }
    expect((caught as { code: string }).code).toBe("github_error");
    expect((caught as { detail: { status: number } }).detail.status).toBe(404);
    expect((caught as { message: string }).message).toContain("Not Found");
  });

  test("does not treat 401 as a rate limit", async () => {
    server = startMockServer(() => jsonResponse({ message: "Bad credentials" }, { status: 401 }));
    const client = clientFor(server, { maxRetries: 0 });
    await expect(client.get("/x")).rejects.toMatchObject({ code: "github_error" });
  });
});
