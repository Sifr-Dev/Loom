import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { aliasCycles, parseConfig } from "../src/config.ts";
import { discoverRepositories } from "../src/github/discovery.ts";
import { runSync, ownerAliasesOf } from "../src/pipeline.ts";
import { buildSiteRecord, siteDigest } from "../src/site.ts";
import { renderSiteModule } from "../src/site-module.ts";
import { SnapshotStore } from "../src/store.ts";
import { runCli } from "../src/cli.ts";
import { captureContext, clientForFixture, fixtureDir, readFixtureNamed, tempDir } from "./helpers.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function freshStore(): Promise<SnapshotStore> {
  const dir = tempDir("loom-owner-");
  cleanups.push(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return SnapshotStore.open(dir);
}

function renameConfig(ownerAliases: Record<string, string>) {
  return parseConfig({
    repos: ["OldOwner/Alpha", "OldOwner/Beta"],
    releases: 0,
    ownerAliases,
    triggers: [{ kind: "webhook", urlEnv: "SINK_URL", secretEnv: "SINK_SECRET" }],
  });
}

function sink(): { fetch: (input: string, init?: RequestInit) => Promise<Response>; calls: number } {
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

function siteFor(snapshot: Parameters<typeof buildSiteRecord>[0], config: ReturnType<typeof renameConfig>) {
  return buildSiteRecord(snapshot, {
    aliases: config.aliases,
    ownerAliases: { ...config.ownerAliases, ...ownerAliasesOf(snapshot) },
  });
}

describe("owner identity aliasing", () => {
  test("an account rename is one updated event per repository, never add+remove", async () => {
    const store = await freshStore();
    const before = await runSync({
      config: renameConfig({}),
      store,
      fixtureDir: fixtureDir("github-owner-old"),
    });
    expect(before.snapshot.payload.repos.map((repo) => repo.id)).toEqual([
      "oldowner/alpha",
      "oldowner/beta",
    ]);

    const hooks = sink();
    const config = renameConfig({ OldOwner: "NewOwner" });
    const renamed = await runSync({
      config,
      store,
      fixtureDir: fixtureDir("github-owner-new"),
      dispatch: true,
      env: { SINK_URL: "https://sink.test/hook", SINK_SECRET: "sink-secret" },
      dispatchFetch: hooks.fetch,
    });
    expect(renamed.status).toBe("created");
    expect(renamed.diff.summary).toMatchObject({ added: 0, removed: 0, renamed: 4 });
    expect(hooks.calls).toBe(1);
    expect(renamed.outbox.pending).toBe(false);
    const repoEvents = renamed.diff.events.filter((event) => event.entity === "repo");
    expect(repoEvents.map((event) => ({ kind: event.kind, id: event.id, previousId: event.previousId }))).toEqual([
      { kind: "updated", id: "repo:newowner/alpha", previousId: "repo:oldowner/alpha" },
      { kind: "updated", id: "repo:newowner/beta", previousId: "repo:oldowner/beta" },
    ]);
    expect(renamed.snapshot.payload.source.ownerAliases).toEqual([{ from: "OldOwner", to: "NewOwner" }]);
    expect((await store.head())?.payload.repos.map((repo) => repo.id)).toEqual([
      "newowner/alpha",
      "newowner/beta",
    ]);

    const site = siteFor(renamed.snapshot, config);
    expect(site.ownerAliases).toEqual([{ from: "oldowner", to: "newowner" }]);
    expect(site.projects.map((project) => project.id)).toEqual(["newowner/alpha", "newowner/beta"]);
    const alpha = site.projects[0];
    expect(alpha?.owner).toBe("NewOwner");
    expect(alpha?.fullName).toBe("NewOwner/Alpha");
    expect(alpha?.htmlUrl).toBe("https://github.com/NewOwner/Alpha");
    // The fixture deliberately returns stale old-owner links; the record rewrites them.
    expect(alpha?.head?.url).toBe("https://github.com/NewOwner/Alpha/commit/old");
    expect(JSON.stringify(alpha)).not.toContain("OldOwner");

    const digest = siteDigest(site);
    const replay = await runSync({ config, store, fixtureDir: fixtureDir("github-owner-new") });
    expect(replay.status).toBe("unchanged");
    const replaySite = siteFor(replay.snapshot, config);
    expect(siteDigest(replaySite)).toBe(digest);
    expect(replaySite.projects.map((project) => project.id)).toEqual(["newowner/alpha", "newowner/beta"]);
  });

  test("a redirect at the old owner records the alias automatically", async () => {
    const { client, transport } = clientForFixture(readFixtureNamed("github-owner-redirect"));
    const result = await discoverRepositories({
      client,
      config: parseConfig({ discovery: { owners: ["OldOwner"] } }).discovery,
    });
    expect(result.identity).toBeNull();
    expect(result.owners).toEqual(["newowner"]);
    expect(result.ownerAliases).toEqual([{ from: "OldOwner", to: "NewOwner" }]);
    expect(result.repos).toEqual(["NewOwner/Alpha"]);
    expect(transport.requests.some((path) => path.includes("/users/OldOwner"))).toBe(true);
  });

  test("a 404 old owner is routed by config ownerAliases without the old request", async () => {
    const { client, transport } = clientForFixture(readFixtureNamed("github-owner-404"));
    const result = await discoverRepositories({
      client,
      config: parseConfig({ discovery: { owners: ["OldOwner"] } }).discovery,
      ownerAliases: { OldOwner: "NewOwner" },
    });
    expect(result.repos).toEqual(["NewOwner/Alpha"]);
    expect(result.owners).toEqual(["newowner"]);
    expect(transport.requests.some((path) => path.includes("/users/OldOwner"))).toBe(false);
  });

  test("an unknown 404 owner fails closed with an actionable hint", async () => {
    const { client } = clientForFixture(readFixtureNamed("github-owner-404"));
    await expect(
      discoverRepositories({ client, config: parseConfig({ discovery: { owners: ["OldOwner"] } }).discovery }),
    ).rejects.toMatchObject({ code: "github_error" });
  });

  test("me resolves to the authenticated login through the PAT-backed /user", async () => {
    const { client, transport } = clientForFixture(readFixtureNamed("github-me"));
    const result = await discoverRepositories({
      client,
      config: parseConfig({ discovery: { owners: ["me"] } }).discovery,
    });
    expect(result.identity).toBe("Sifr-Dev");
    expect(result.owners).toEqual(["sifr-dev"]);
    expect(result.repos).toEqual(["Sifr-Dev/Loom"]);
    expect(transport.requests[0]).toContain("/user");
  });

  test("aliases form cycles that doctor reports", () => {
    expect(aliasCycles({ A: "B", B: "C" })).toEqual([]);
    const cycles = aliasCycles({ A: "B", B: "A" });
    expect(cycles.length).toBe(1);
    expect(new Set(cycles[0])).toEqual(new Set(["a", "b"]));
  });

  test("doctor fails a config with an owner-alias cycle", async () => {
    const dir = tempDir("loom-owner-doctor-");
    cleanups.push(async () => {
      await rm(dir, { recursive: true, force: true });
    });
    writeFileSync(
      join(dir, "loom.config.json"),
      JSON.stringify({
        schema: "loom/config@1",
        repos: [],
        discovery: { owners: ["A"] },
        ownerAliases: { A: "B", B: "A" },
        store: ".loom",
      }),
      "utf8",
    );
    const captured = captureContext(dir);
    const code = await runCli(["doctor"], captured.ctx);
    expect(code).toBe(3);
    expect(captured.text()).toContain("cycle");
    expect(captured.text()).toContain("owner-aliases");
  });

  test("the generated module carries canonical projects and no stale owner in project data", async () => {
    const store = await freshStore();
    const before = await runSync({ config: renameConfig({}), store, fixtureDir: fixtureDir("github-owner-old") });
    void before;
    const config = renameConfig({ OldOwner: "NewOwner" });
    const renamed = await runSync({ config, store, fixtureDir: fixtureDir("github-owner-new") });
    const module = renderSiteModule(siteFor(renamed.snapshot, config), { packageName: "none" });
    const projects = module.slice(module.indexOf("export const PROJECTS"), module.indexOf("export const CURATED"));
    expect(projects).not.toContain("OldOwner");
    expect(projects).not.toContain("oldowner");
    expect(projects).toContain('"owner": "NewOwner"');
    expect(module).toContain("OWNER_ALIASES");
  });
});
