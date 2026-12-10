import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseConfig } from "../src/config.ts";
import { runSync } from "../src/pipeline.ts";
import { buildSiteRecord } from "../src/site.ts";
import { SnapshotStore } from "../src/store.ts";
import { fixtureDir, tempDir } from "./helpers.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function freshStore(): Promise<SnapshotStore> {
  const dir = tempDir("loom-enrich-");
  cleanups.push(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return SnapshotStore.open(dir);
}

const collectAll = {
  readme: true,
  readmeExcerptChars: 200,
  branches: true,
  branchLimit: 10,
  extraBranches: ["next"],
  commitComments: true,
  commitCommentLimit: 20,
  issueComments: true,
  issueCommentLimit: 20,
  workflows: true,
  workflowLimit: 10,
  ciRuns: 5,
};

function config(collect: Record<string, unknown> = {}) {
  return parseConfig({
    repos: ["Sifr-Dev/Stele"],
    releases: 2,
    collect: { ...collectAll, ...collect },
  });
}

describe("bounded enrichment collection", () => {
  test("reads README state, branches, comments, workflows, and CI", async () => {
    const store = await freshStore();
    const outcome = await runSync({ config: config(), store, fixtureDir: fixtureDir("github-rich") });
    expect(outcome.status).toBe("created");

    const repo = outcome.snapshot.payload.repos[0];
    expect(repo?.readme?.path).toBe("README.md");
    expect(repo?.readme?.excerpt?.startsWith("# Stele")).toBe(true);
    expect(repo?.branches?.map((branch) => branch.name)).toEqual(["main", "next"]);
    expect(repo?.branches?.[0]).toMatchObject({ default: true, protected: true });
    expect(repo?.commitComments?.map((comment) => comment.id)).toEqual([70002, 70001]);
    expect(repo?.issueComments?.[0]).toMatchObject({ issueNumber: 1, author: "user1" });
    expect(repo?.workflows?.[0]).toMatchObject({ id: 5001, name: "CI", state: "active" });
    expect(repo?.ci).toMatchObject({ conclusion: "success", branch: "main" });

    expect(outcome.snapshot.payload.source.collect).toMatchObject({
      readme: true,
      branches: true,
      extraBranches: ["next"],
      commitComments: true,
      issueComments: true,
      workflows: true,
    });
    expect(outcome.stats.readmes).toBe(1);
    expect(outcome.stats.branches).toBe(2);
    expect(outcome.stats.commitComments).toBe(2);
    expect(outcome.stats.workflows).toBe(1);

    const site = buildSiteRecord(outcome.snapshot);
    const project = site.projects[0];
    expect(project?.readme?.path).toBe("README.md");
    expect(project?.branches?.map((branch) => branch.name)).toEqual(["main", "next"]);
    expect(project?.ci?.shortSha).toBe("111111111111");
  });

  test("a second identical poll is conditional and commits nothing", async () => {
    const store = await freshStore();
    const cfg = config();
    const first = await runSync({ config: cfg, store, fixtureDir: fixtureDir("github-rich") });
    const second = await runSync({ config: cfg, store, fixtureDir: fixtureDir("github-rich") });
    expect(second.status).toBe("unchanged");
    expect(second.snapshot.id).toBe(first.snapshot.id);
    expect(second.notModified).toBe(second.requests);
    expect(second.notModified).toBeGreaterThan(0);
  });

  test("limits bound the history so a module cannot grow without limit", async () => {
    const store = await freshStore();
    const outcome = await runSync({
      config: config({ commitCommentLimit: 1, issueCommentLimit: 1, branchLimit: 1, workflowLimit: 1 }),
      store,
      fixtureDir: fixtureDir("github-rich"),
    });
    const repo = outcome.snapshot.payload.repos[0];
    expect(repo?.commitComments).toHaveLength(1);
    expect(repo?.issueComments).toHaveLength(1);
    expect(repo?.branches).toHaveLength(1);
    expect(repo?.workflows).toHaveLength(1);
  });

  test("a CI conclusion change is one precise entity update", async () => {
    const store = await freshStore();
    const cfg = config();
    const first = await runSync({ config: cfg, store, fixtureDir: fixtureDir("github-rich") });
    expect(first.status).toBe("created");

    const dir = mkdtempSync(join(tmpdir(), "loom-rich-changed-"));
    cleanups.push(async () => {
      await rm(dir, { recursive: true, force: true });
    });
    const routes = JSON.parse(readFileSync(join(fixtureDir("github-rich"), "responses.json"), "utf8"));
    const key = "GET /repos/Sifr-Dev/Stele/actions/runs?branch=main&per_page=5";
    routes.routes[key] = {
      etag: '"stele-ci-runs-2"',
      body: {
        total_count: 1,
        workflow_runs: [
          {
            id: 6001,
            name: "CI",
            status: "completed",
            conclusion: "failure",
            head_branch: "main",
            head_sha: "1111111111111111111111111111111111111111",
            html_url: "https://github.com/Sifr-Dev/Stele/actions/runs/6001",
            updated_at: "2026-11-27T19:00:00Z",
          },
        ],
      },
    };
    writeFileSync(join(dir, "responses.json"), JSON.stringify(routes));

    const changed = await runSync({ config: cfg, store, fixtureDir: dir });
    expect(changed.status).toBe("created");
    expect(changed.diff.events.map((event) => event.id)).toEqual(["ci:sifr-dev/stele"]);
    expect(changed.diff.events[0]?.fields).toContain("conclusion");
    expect(changed.diff.summary).toMatchObject({ added: 0, removed: 0, updated: 1 });
  });
});

