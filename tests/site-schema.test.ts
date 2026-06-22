import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { runCli } from "../src/cli.ts";
import { parseConfig } from "../src/config.ts";
import { computeSnapshot } from "../src/pipeline.ts";
import { buildSiteRecord } from "../src/site.ts";
import { captureContext, FIXTURE_DIR, fixtureDir, tempDir } from "./helpers.ts";
import { validate } from "./support/json-schema.ts";

const schema = JSON.parse(readFileSync(join(import.meta.dir, "..", "schema", "site@1.json"), "utf8")) as Record<
  string,
  unknown
>;

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop() as string, { recursive: true, force: true });
});

function fullConfig() {
  return parseConfig({
    repos: ["Sifr-Dev/Stele"],
    releases: 3,
    collect: {
      readme: true,
      branches: true,
      commitComments: true,
      issueComments: true,
      workflows: true,
      ciRuns: 3,
      branchLimit: 5,
      commitCommentLimit: 5,
      issueCommentLimit: 5,
      workflowLimit: 5,
    },
  });
}

describe("the shipped schema accepts what the code emits", () => {
  test("a record with every optional collect field validates", async () => {
    const computed = await computeSnapshot({ config: fullConfig(), fixtureDir: fixtureDir("github-rich") });
    const record = buildSiteRecord(computed.snapshot);
    const project = record.projects[0];
    expect(project?.readme).toBeDefined();
    expect(project?.branches).toBeDefined();
    expect(project?.commitComments).toBeDefined();
    expect(project?.issueComments).toBeDefined();
    expect(project?.workflows).toBeDefined();
    expect(validate(record, schema)).toEqual([]);
  });

  test("a minimal record validates too", async () => {
    const computed = await computeSnapshot({
      config: parseConfig({ repos: ["Sifr-Dev/Stele"], releases: 1 }),
      fixtureDir: fixtureDir("github"),
    });
    const record = buildSiteRecord(computed.snapshot);
    expect(validate(record, schema)).toEqual([]);
  });

  test("what `loom export` writes validates byte for byte", async () => {
    const dir = tempDir("loom-export-schema-");
    dirs.push(dir);
    await writeFile(
      join(dir, "loom.config.json"),
      JSON.stringify({
        schema: "loom/config@1",
        repos: ["Sifr-Dev/Stele", "Sifr-Dev/Loom"],
        releases: 3,
        store: ".loom",
        collect: { readme: true, branches: true, workflows: true },
      }),
      "utf8",
    );

    const captured = captureContext(dir);
    expect(await runCli(["sync", "--fixture", FIXTURE_DIR], captured.ctx)).toBe(0);
    expect(await runCli(["export", "--out", "site.json"], captured.ctx)).toBe(0);
    expect(captured.stdout.join("\n")).toContain("loom export: wrote site.json from");

    const text = await readFile(join(dir, "site.json"), "utf8");
    const record = JSON.parse(text) as Record<string, unknown>;
    expect(validate(record, schema)).toEqual([]);
    // Canonical JSON: the exported bytes are the digest input without whitespace.
    expect(text.trim()).toBe(JSON.stringify(record));
  });

  test("the schema rejects records the code would never emit", () => {
    const cases: Record<string, unknown>[] = [
      { complete: true },
      { ...baseRecord(), snapshot: "sha256:not-hex" },
      { ...baseRecord(), extra: true },
      { ...baseRecord(), projects: [{ id: "x" }] },
      { ...baseRecord(), projects: [{ ...baseProject(), stars: "many" }] },
      { ...baseRecord(), projects: [{ ...baseProject(), unknownField: 1 }] },
      { ...baseRecord(), errors: [{ repo: "a/b", code: "x", message: "y", retained: false }] },
    ];
    for (const value of cases) {
      expect(validate(value, schema).length).toBeGreaterThan(0);
    }
  });
});

function baseRecord(): Record<string, unknown> {
  return {
    schema: "loom/site@1",
    snapshot: `sha256:${"a".repeat(64)}`,
    complete: true,
    projects: [baseProject()],
    aliases: [],
    ownerAliases: [],
    errors: [],
  };
}

function baseProject(): Record<string, unknown> {
  return {
    id: "acme/one",
    slug: "one",
    owner: "Acme",
    name: "One",
    fullName: "Acme/One",
    description: null,
    homepage: null,
    topics: [],
    language: null,
    languages: [],
    license: null,
    stars: 0,
    forks: 0,
    watchers: 0,
    openIssues: 0,
    archived: false,
    fork: false,
    defaultBranch: "main",
    htmlUrl: "https://github.com/Acme/One",
    createdAt: null,
    updatedAt: null,
    pushedAt: null,
    release: null,
    releases: [],
    head: null,
  };
}
