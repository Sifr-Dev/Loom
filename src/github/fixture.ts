import type { FetchLike } from "./client.ts";

export const FIXTURE_SCHEMA = "loom/fixtures@1";

export type FixtureResponse = {
  status?: number;
  body?: unknown;
  etag?: string | null;
  link?: string | null;
  headers?: Record<string, string>;
};

export type FixtureRoute = FixtureResponse | FixtureResponse[];

export type FixtureFile = {
  schema?: string;
  routes: Record<string, FixtureRoute>;
};

export type FixtureTransport = {
  fetch: FetchLike;
  requests: string[];
  /** Paths that were requested but not present in the fixture file. */
  missing: string[];
};

function normaliseKey(key: string): string {
  const [method, target] = key.split(/\s+/, 2);
  return `${method?.toUpperCase() ?? "GET"} ${target ?? ""}`;
}

function searchWithoutPaging(search: string): string {
  const params = new URLSearchParams(search);
  params.delete("per_page");
  params.delete("page");
  const text = params.toString();
  return text.length > 0 ? `?${text}` : "";
}

/**
 * A `fetch` implementation backed by a recorded fixture file. It supports the
 * same conditional semantics as GitHub (If-None-Match -> 304) so offline runs
 * exercise the real client code path, cache included.
 */
export function createFixtureTransport(file: FixtureFile): FixtureTransport {
  const routes = new Map<string, FixtureRoute>();
  for (const [key, value] of Object.entries(file.routes)) {
    routes.set(normaliseKey(key), value);
  }
  const requests: string[] = [];
  const missing: string[] = [];
  const cursors = new Map<string, number>();

  const byPath = new Map<string, string[]>();
  for (const key of routes.keys()) {
    const path = key.split(" ")[1]?.split("?")[0] ?? "";
    const list = byPath.get(path) ?? [];
    list.push(key);
    byPath.set(path, list);
  }

  const resolve = (method: string, url: URL): { key: string; route: FixtureRoute } | null => {
    const exact = `${method} ${url.pathname}${url.search}`;
    const direct = routes.get(exact);
    if (direct !== undefined) return { key: exact, route: direct };

    const loose = `${method} ${url.pathname}${searchWithoutPaging(url.search)}`;
    const looseRoute = routes.get(loose);
    if (looseRoute !== undefined) return { key: loose, route: looseRoute };

    const candidates = byPath.get(url.pathname) ?? [];
    if (candidates.length === 1) {
      const key = candidates[0] as string;
      return { key, route: routes.get(key) as FixtureRoute };
    }
    return null;
  };

  const fetchImpl: FetchLike = async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const url = new URL(input);
    requests.push(`${method} ${url.pathname}${url.search}`);
    const found = resolve(method, url);
    if (!found) {
      missing.push(`${method} ${url.pathname}${url.search}`);
      return new Response(JSON.stringify({ message: "Not Found (fixture)" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }

    let entry: FixtureResponse;
    if (Array.isArray(found.route)) {
      const index = cursors.get(found.key) ?? 0;
      entry = found.route[Math.min(index, found.route.length - 1)] as FixtureResponse;
      cursors.set(found.key, index + 1);
    } else {
      entry = found.route;
    }

    const status = entry.status ?? 200;
    const headers = new Headers({ "content-type": "application/json", ...(entry.headers ?? {}) });
    if (entry.etag) headers.set("etag", entry.etag);
    if (entry.link) headers.set("link", entry.link);

    const requestHeaders = new Headers(init?.headers ?? {});
    const ifNoneMatch = requestHeaders.get("if-none-match");
    if (status === 200 && entry.etag && ifNoneMatch === entry.etag) {
      return new Response(null, { status: 304, headers: entry.etag ? { etag: entry.etag } : {} });
    }

    if (status === 204 || entry.body === undefined) {
      return new Response(null, { status, headers });
    }
    return new Response(JSON.stringify(entry.body), { status, headers });
  };

  return { fetch: fetchImpl, requests, missing };
}
