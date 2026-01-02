import { afterEach, describe, expect, test } from "bun:test";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { runCli } from "../src/cli.ts";
import { EXIT } from "../src/errors.ts";
import { SnapshotStore } from "../src/store.ts";
import { buildSnapshot } from "../src/snapshot.ts";
import { SNAPSHOT_SCHEMA } from "../src/types.ts";
import type { SnapshotPayload } from "../src/types.ts";
import { FIXTURE_DIR, FIXTURE_ROOT, captureContext, tempDir } from "./helpers.ts";

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop() as string, { recursive: true, force: true });
});

async function workspace(): Promise<string> {
  const dir = tempDir("loom-operator-");
  dirs.push(dir);
  await writeFile(
    join(dir, "loom.config.json"),
    JSON.stringify({ schema: "loom/config@1", repos: ["Sifr-Dev/Stele", "Sifr-Dev/Loom"], releases: 3, store: ".loom" }),
    "utf8",
  );
  return dir;
}

function cli(cwd: string, env: Record<string, string | undefined> = {}) {
  const captured = captureContext(cwd);
  captured.ctx.env = env;
  return { ...captured, run: (argv: string[]) => runCli(argv, captured.ctx) };
}

function fixturePayload(): SnapshotPayload {
  return {
    schema: SNAPSHOT_SCHEMA,
    source: { kind: "github" as const, api: "https://api.github.com", repos: ["sifr-dev/stele"], releases: 0, includeLatestCommit: false },
    repos: [
      {
        id: "sifr-dev/stele",
        fullName: "Sifr-Dev/Stele",
        description: null,
        homepage: null,
        topics: [],
        language: "TypeScript",
        languages: { TypeScript: 10 },
        license: null,
        stars: 1,
        forks: 0,
        watchers: 0,
        openIssues: 0,
        archived: false,
        fork: false,
        defaultBranch: "main",
        createdAt: null,
        updatedAt: null,
        pushedAt: null,
        htmlUrl: "https://github.com/Sifr-Dev/Stele",
        visibility: "public" as const,
        releases: [],
        head: null,
      },
    ],
    errors: [],
  };
}

describe("export command", () => {
  test("writes a byte-stable record and --check detects a stale file", async () => {
    const dir = await workspace();
    const { run, text } = cli(dir);
    expect(await run(["sync", "--fixture", FIXTURE_DIR])).toBe(EXIT.ok);
    expect(await run(["export", "--out", "site.json"])).toBe(EXIT.ok);
    const first = await readFile(join(dir, "site.json"), "utf8");
    expect(first).toContain('"schema":"loom/site@1"');

    expect(await run(["export", "--out", "site.json", "--check"])).toBe(EXIT.ok);

    await writeFile(join(dir, "site.json"), first.replace('"stars":41', '"stars":9999'), "utf8");
    expect(await run(["export", "--out", "site.json", "--check"])).toBe(EXIT.unchanged);
    expect(text()).toContain("stale");

    await run(["export", "--out", "site.json"]);
    const second = await readFile(join(dir, "site.json"), "utf8");
    expect(second).toBe(first);
  });

  test("fails actionably when there is no snapshot", async () => {
    const dir = await workspace();
    const { run, text } = cli(dir);
    expect(await run(["export", "--out", "site.json"])).toBe(EXIT.failure);
    expect(text()).toContain("loom sync");
  });

  test("writes a typed website module and gates it with --check", async () => {
    const dir = await workspace();
    const { run } = cli(dir);
    expect(await run(["sync", "--fixture", FIXTURE_DIR])).toBe(EXIT.ok);
    expect(await run(["export", "--format", "ts", "--out", "projects.ts"])).toBe(EXIT.ok);
    const module = await readFile(join(dir, "projects.ts"), "utf8");
    expect(module).toContain("export const PROJECTS");
    expect(module).toContain("export type ProjectId");
    expect(await run(["export", "--format", "ts", "--out", "projects.ts", "--check"])).toBe(EXIT.ok);

    await writeFile(join(dir, "projects.ts"), `${module}\n// hand edit\n`, "utf8");
    expect(await run(["export", "--format", "ts", "--out", "projects.ts", "--check"])).toBe(EXIT.unchanged);

    await writeFile(
      join(dir, "curated.json"),
      JSON.stringify({ "Sifr-Dev/Stele": { tagline: "Docs as code" } }),
      "utf8",
    );
    expect(
      await run(["export", "--format", "ts", "--curated", "curated.json", "--out", "projects.ts"]),
    ).toBe(EXIT.ok);
    expect(await readFile(join(dir, "projects.ts"), "utf8")).toContain('"tagline": "Docs as code"');
  });
});

describe("discovery export end to end", () => {
  test("a newly public repository is exported with no config or dossier edit", async () => {
    const dir = tempDir("loom-operator-discovery-");
    dirs.push(dir);
    // No explicit `repos`: the owner listing is the only source. The newly
    // public Obverse is selected by policy, not by an edit to this file.
    await writeFile(
      join(dir, "loom.config.json"),
      JSON.stringify({
        schema: "loom/config@1",
        repos: [],
        releases: 3,
        discovery: { owners: ["Sifr-Dev"], exclude: ["Sifr-Dev/Negative"] },
        store: ".loom",
      }),
      "utf8",
    );
    const { run } = cli(dir);
    const fixture = join(FIXTURE_ROOT, "github-discovery-obverse");
    expect(await run(["sync", "--fixture", fixture])).toBe(EXIT.ok);
    expect(await run(["export", "--out", "site.json"])).toBe(EXIT.ok);
    expect(await run(["export", "--out", "site.json", "--check"])).toBe(EXIT.ok);

    const record = JSON.parse(await readFile(join(dir, "site.json"), "utf8")) as {
      schema: string;
      complete: boolean;
      projects: Record<string, unknown>[];
    };
    expect(record.schema).toBe("loom/site@1");
    expect(record.complete).toBe(true);
    expect(record.projects.map((project) => project["id"])).toEqual(["sifr-dev/loom", "sifr-dev/obverse"]);

    const obverse = record.projects.find((project) => project["id"] === "sifr-dev/obverse");
    expect(obverse).toMatchObject({
      owner: "Sifr-Dev",
      name: "Obverse",
      defaultBranch: "master",
      release: { tag: "v0.1.0" },
    });
    for (const curated of ["tagline", "category", "maturity", "flagship", "narrative", "benchmarks"]) {
      expect(obverse).not.toHaveProperty(curated);
    }
  });
});

describe("doctor", () => {
  test("a discovery-only config counts as configured", async () => {
    const dir = await workspace();
    await writeFile(
      join(dir, "loom.config.json"),
      JSON.stringify({
        schema: "loom/config@1",
        repos: [],
        discovery: { owners: ["Sifr-Dev"], exclude: ["Sifr-Dev/Negative"] },
        store: ".loom",
      }),
      "utf8",
    );
    const { run, text } = cli(dir);
    expect(await run(["doctor"])).toBe(EXIT.ok);
    expect(text()).toContain("1 discovery owner");
  });

  test("an empty store is a warning, not a failure", async () => {
    const dir = await workspace();
    const { run, text } = cli(dir);
    expect(await run(["doctor"])).toBe(EXIT.ok);
    expect(text()).toContain("empty store");
  });

  test("reports warnings without failing a healthy store", async () => {
    const dir = await workspace();
    const { run, text } = cli(dir);
    await run(["sync", "--fixture", FIXTURE_DIR]);
    expect(await run(["doctor"])).toBe(EXIT.ok);
    expect(text()).toContain("loom doctor: ok");
    expect(text()).toContain("http-cache — 8 validators");
  });

  test("--fix quarantines a corrupt cache and reports it", async () => {
    const dir = await workspace();
    const { run, text } = cli(dir);
    await run(["sync", "--fixture", FIXTURE_DIR]);
    await writeFile(join(dir, ".loom", "cache", "http.json"), "garbage", "utf8");
    expect(await run(["doctor", "--fix"])).toBe(EXIT.ok);
    expect(text()).toContain("quarantined");
  });
});

describe("migrate", () => {
  test("upgrades a loom/manifest@0 manifest", async () => {
    const dir = await workspace();
    const store = await SnapshotStore.open(join(dir, ".loom"));
    const snapshot = buildSnapshot(fixturePayload());
    await store.commit(snapshot, { source: snapshot.payload.source });
    const legacy = JSON.parse(await readFile(store.manifestPath, "utf8"));
    legacy.schema = "loom/manifest@0";
    await writeFile(store.manifestPath, JSON.stringify(legacy), "utf8");

    const { run, text } = cli(dir);
    expect(await run(["migrate"])).toBe(EXIT.ok);
    expect(text()).toContain("manifest loom/manifest@0 -> loom/manifest@1");
    const migrated = JSON.parse(await readFile(store.manifestPath, "utf8"));
    expect(migrated.schema).toBe("loom/manifest@1");
    expect(migrated.snapshot).toBe(snapshot.id);
  });

  test("refuses an unknown manifest schema", async () => {
    const dir = await workspace();
    const store = await SnapshotStore.open(join(dir, ".loom"));
    await writeFile(store.manifestPath, JSON.stringify({ schema: "loom/manifest@99" }), "utf8");
    const { run, text } = cli(dir);
    expect(await run(["migrate"])).toBe(EXIT.usage);
    expect(text()).toContain("schema_unsupported");
  });
});

describe("structured diagnostics", () => {
  test("an invalid --log-format is a usage error", async () => {
    const dir = await workspace();
    const { run, text } = cli(dir);
    expect(await run(["sync", "--fixture", FIXTURE_DIR, "--log-format", "xml"])).toBe(EXIT.usage);
    expect(text()).toContain("--log-format must be text or json");
  });

  test("a rate-limit error never leaks the token", async () => {
    const dir = await workspace();
    const token = `ghp_${"a".repeat(36)}`;
    const { run, text } = cli(dir, { GITHUB_TOKEN: token });
    await run(["sync", "--fixture", FIXTURE_DIR, "--token-env", "GITHUB_TOKEN", "--json"]);
    expect(text()).not.toContain(token);
  });
});
