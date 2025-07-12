import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseConfig, type LoomConfig } from "../src/config.ts";
import { createFixtureTransport, type FixtureFile } from "../src/github/fixture.ts";
import { GitHubClient, type GitHubClientOptions } from "../src/github/client.ts";
import { readFileSync } from "node:fs";

export const FIXTURE_DIR = join(import.meta.dir, "..", "fixtures", "github");
export const FIXTURE_FILE = join(FIXTURE_DIR, "responses.json");
export const FIXTURE_ROOT = join(import.meta.dir, "..", "fixtures");

export function fixtureDir(name: string): string {
  return join(FIXTURE_ROOT, name);
}

export function tempDir(prefix = "loom-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function configFor(overrides: Record<string, unknown> = {}): LoomConfig {
  return parseConfig({
    repos: ["Sifr-Dev/Stele", "Sifr-Dev/Loom"],
    releases: 3,
    ...overrides,
  });
}

export type FixtureRoutes = FixtureFile & { baseUrl?: string };

export function readFixture(): FixtureRoutes {
  return JSON.parse(readFileSync(FIXTURE_FILE, "utf8")) as FixtureRoutes;
}

export function readFixtureNamed(name: string): FixtureRoutes {
  return JSON.parse(readFileSync(join(FIXTURE_ROOT, name, "responses.json"), "utf8")) as FixtureRoutes;
}

export function clientForFixture(
  routes: FixtureRoutes = readFixture(),
  options: Partial<GitHubClientOptions> = {},
): { client: GitHubClient; transport: ReturnType<typeof createFixtureTransport> } {
  const transport = createFixtureTransport(routes);
  const client = new GitHubClient({
    fetch: transport.fetch,
    sleep: async () => {},
    ...options,
  });
  return { client, transport };
}

export type MockServer = {
  baseUrl: string;
  requests: { method: string; path: string; headers: Headers }[];
  close: () => void;
};

/** A local HTTP server that behaves like the subset of the GitHub API Loom uses. */
export function startMockServer(
  handler: (request: Request, url: URL) => Response | Promise<Response>,
): MockServer {
  const requests: MockServer["requests"] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const url = new URL(request.url);
      requests.push({ method: request.method, path: `${url.pathname}${url.search}`, headers: request.headers });
      return handler(request, url);
    },
  });
  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    requests,
    close: () => server.stop(true),
  };
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers();
  for (const [key, value] of Object.entries((init.headers ?? {}) as Record<string, string>)) {
    headers.set(key, value);
  }
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { ...init, headers });
}

export function captureContext(cwd: string) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    ctx: {
      cwd,
      env: {} as Record<string, string | undefined>,
      stdout: (line: string) => stdout.push(line),
      stderr: (line: string) => stderr.push(line),
    },
    stdout,
    stderr,
    text: () => [...stdout, ...stderr].join("\n"),
  };
}
