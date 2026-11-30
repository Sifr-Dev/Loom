import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseConfig, repoGlobMatches } from "../src/config.ts";
import { discoverRepositories } from "../src/github/discovery.ts";
import { runSync } from "../src/pipeline.ts";
import { buildSiteRecord } from "../src/site.ts";
import { SnapshotStore } from "../src/store.ts";
import type { FetchLike } from "../src/github/client.ts";
import { clientForFixture, fixtureDir, readFixtureNamed, tempDir } from "./helpers.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function freshStore(): Promise<SnapshotStore> {
  const dir = tempDir("loom-discovery-");
  cleanups.push(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return SnapshotStore.open(dir);
}

function discoveryConfig(extra: Record<string, unknown> = {}) {
  return parseConfig({
    schema: "loom/config@1",
    repos: [],
    releases: 3,
    discovery: {
      owners: ["Sifr-Dev"],
      exclude: ["Sifr-Dev/Negative"],
      includeArchived: false,
      includeForks: false,
    },
    ...extra,
  });
}

function sink(): { fetch: FetchLike; calls: number } {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    fetch: async () => {
      calls += 1;
      return new Response(null, { status: 200 });
    },
  };
}

describe("public-owner discovery policy", () => {
  test("paginates, filters private/archived/fork/wrong-owner/excluded entries", async () => {
    const { client, transport } = clientForFixture(readFixtureNamed("github-discovery"));
    const result = await discoverRepositories({
      client,
      config: discoveryConfig().discovery,
    });
    expect(result.repos).toEqual(["Sifr-Dev/Loom"]);
    expect(result.counts).toMatchObject({
      selected: 1,
      "not-public": 1,
      archived: 1,
      fork: 1,
      excluded: 1,
      "wrong-owner": 1,
    });
    // owner endpoint + two listing pages; repository collection is separate
    expect(transport.requests).toHaveLength(3);
    expect(result.owners).toEqual(["sifr-dev"]);
  });

  test("include globs narrow the selection without touching explicit repos", async () => {
    const { client } = clientForFixture(readFixtureNamed("github-discovery-obverse"));
    const narrowed = await discoverRepositories({
      client,
      config: discoveryConfig({ discovery: { owners: ["Sifr-Dev"], include: ["Sifr-Dev/Obverse"] } }).discovery,
    });
    expect(narrowed.repos).toEqual(["Sifr-Dev/Obverse"]);
    expect(narrowed.counts["not-included"]).toBeGreaterThan(0);
  });

  test("glob matching is case-insensitive and anchored", () => {
    expect(repoGlobMatches("Sifr-Dev/*", "sifr-dev/obverse")).toBe(true);
    expect(repoGlobMatches("Sifr-Dev/Ob?erse", "Sifr-Dev/Obverse")).toBe(true);
    expect(repoGlobMatches("Sifr-Dev/Obverse", "Sifr-Dev/Obverse-Archive")).toBe(false);
    expect(repoGlobMatches("Sifr-Dev/*", "Other/Repo")).toBe(false);
  });

  test("invalid discovery configuration is a usage error", () => {
    expect(() =>
      parseConfig({ discovery: { owners: ["Sifr-Dev/Repo"] } }),
    ).toThrow();
    expect(() =>
      parseConfig({ discovery: { owners: ["Sifr-Dev"], include: ["not-a-glob"] } }),
    ).toThrow();
    expect(() =>
      parseConfig({ discovery: { owners: ["Sifr-Dev"], exclude: ["../etc"] } }),
    ).toThrow();
  });
});

describe("discovery end to end: a repository becomes public", () => {
  test("new repo appears, exports a generic record, and triggers exactly once", async () => {
    const store = await freshStore();
    const hooks = sink();
    const config = discoveryConfig({
      triggers: [{ kind: "webhook", urlEnv: "SINK_URL", secretEnv: "SINK_SECRET" }],
    });
    const env = { SINK_URL: "https://sink.test/hook", SINK_SECRET: "sink-secret" };

    const initial = await runSync({ config, store, fixtureDir: fixtureDir("github-discovery") });
    expect(initial.status).toBe("created");
    expect(initial.snapshot.payload.source.repos).toEqual(["sifr-dev/loom"]);
    expect(initial.snapshot.payload.source.discovery).toMatchObject({
      owners: ["sifr-dev"],
      selected: 1,
      includeArchived: false,
      includeForks: false,
    });
    expect(initial.requests).toBe(7);
    expect(initial.notModified).toBe(0);

    const unchanged = await runSync({ config, store, fixtureDir: fixtureDir("github-discovery") });
    expect(unchanged.status).toBe("unchanged");
    expect(unchanged.notModified).toBe(7);
    expect(hooks.calls).toBe(0);

    // The only change is GitHub state: the repository became public.
    const appeared = await runSync({
      config,
      store,
      fixtureDir: fixtureDir("github-discovery-obverse"),
      dispatch: true,
      env,
      dispatchFetch: hooks.fetch,
    });
    expect(appeared.status).toBe("created");
    expect(appeared.diff.summary.added).toBe(3); // repo, head, release
    expect(appeared.diff.summary.removed).toBe(0);
    expect(appeared.diff.events.map((event) => event.id)).toEqual([
      "head:sifr-dev/obverse",
      "release:sifr-dev/obverse@v0.1.0",
      "repo:sifr-dev/obverse",
    ]);
    expect(hooks.calls).toBe(1);
    expect(appeared.outbox.pending).toBe(false);

    const site = buildSiteRecord(appeared.snapshot, { aliases: config.aliases });
    const obverse = site.projects.find((project) => project.id === "sifr-dev/obverse");
    expect(obverse).toBeDefined();
    expect(obverse).toMatchObject({
      slug: "obverse",
      owner: "Sifr-Dev",
      name: "Obverse",
      description: "A newly public repository with no hand-authored dossier",
      defaultBranch: "master",
      language: "Rust",
      license: "MIT",
      stars: 0,
      release: { tag: "v0.1.0" },
      head: { shortSha: "abcdef123456" },
    });
    expect(obverse?.languages).toEqual([{ name: "Rust", bytes: 4096 }]);
    expect(obverse?.topics).toEqual(["new", "systems"]);
    for (const curated of [
      "tagline",
      "category",
      "maturity",
      "flagship",
      "morphology",
      "capabilities",
      "benchmarks",
      "identityAndPurpose",
      "limitationsAndTradeoffs",
    ]) {
      expect(obverse as unknown as Record<string, unknown>).not.toHaveProperty(curated);
    }

    const replay = await runSync({
      config,
      store,
      fixtureDir: fixtureDir("github-discovery-obverse"),
      dispatch: true,
      env,
      dispatchFetch: hooks.fetch,
    });
    expect(replay.status).toBe("unchanged");
    expect(hooks.calls).toBe(1);
  });

  test("a repository that disappears is removed deterministically", async () => {
    const store = await freshStore();
    const config = discoveryConfig();
    await runSync({ config, store, fixtureDir: fixtureDir("github-discovery-obverse") });
    const head = await store.head();
    expect(head?.payload.repos.map((repo) => repo.id)).toEqual(["sifr-dev/loom", "sifr-dev/obverse"]);

    const disappeared = await runSync({ config, store, fixtureDir: fixtureDir("github-discovery") });
    expect(disappeared.status).toBe("created");
    expect(disappeared.diff.events.filter((event) => event.kind === "removed").map((event) => event.id)).toEqual([
      "head:sifr-dev/obverse",
      "release:sifr-dev/obverse@v0.1.0",
      "repo:sifr-dev/obverse",
    ]);
    expect((await store.head())?.payload.repos.map((repo) => repo.id)).toEqual(["sifr-dev/loom"]);
    expect(buildSiteRecord(disappeared.snapshot).projects.map((project) => project.id)).toEqual(["sifr-dev/loom"]);
  });

  test("a discovered rename is paired through aliases, not add plus remove", async () => {
    const store = await freshStore();
    const config = discoveryConfig({
      aliases: { "Sifr-Dev/Obverse": "Sifr-Dev/Obverse-Archive" },
    });
    await runSync({ config, store, fixtureDir: fixtureDir("github-discovery-obverse") });

    const routes = readFixtureNamed("github-discovery-obverse");
    const renamed = JSON.parse(JSON.stringify(routes).replaceAll("Obverse", "Obverse-Archive"));
    const dir = mkdtempSync(join(tmpdir(), "loom-discovery-rename-"));
    cleanups.push(async () => {
      await rm(dir, { recursive: true, force: true });
    });
    writeFileSync(join(dir, "responses.json"), JSON.stringify(renamed));

    const outcome = await runSync({ config, store, fixtureDir: dir, cache: null });
    expect(outcome.status).toBe("created");
    expect(outcome.diff.summary.added).toBe(0);
    expect(outcome.diff.summary.removed).toBe(0);
    expect(outcome.diff.summary.renamed).toBeGreaterThanOrEqual(3);
    const repoEvent = outcome.diff.events.find((event) => event.id === "repo:sifr-dev/obverse-archive");
    expect(repoEvent?.kind).toBe("updated");
    expect(repoEvent?.previousId).toBe("repo:sifr-dev/obverse");
    expect(buildSiteRecord(outcome.snapshot, { aliases: config.aliases }).aliases).toContainEqual({
      from: "sifr-dev/obverse",
      to: "sifr-dev/obverse-archive",
    });
  });

  test("a discovery failure is fail-closed and never looks like deletions", async () => {
    const store = await freshStore();
    const config = discoveryConfig();
    const before = await runSync({ config, store, fixtureDir: fixtureDir("github-discovery-obverse") });

    let caught: unknown;
    try {
      await runSync({ config, store, fixtureDir: fixtureDir("github-discovery-broken") });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as { code?: string }).code).toBe("github_error");
    expect((await store.head())?.id).toBe(before.snapshot.id);
    expect(await store.readOutbox()).toBeNull();
  });
});
