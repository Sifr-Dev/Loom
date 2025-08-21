import { afterEach, describe, expect, test } from "bun:test";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { parseConfig } from "../src/config.ts";
import { FileCache } from "../src/github/cache.ts";
import { writeFileAtomic } from "../src/fs.ts";
import { runSync } from "../src/pipeline.ts";
import { SnapshotStore } from "../src/store.ts";
import { DeliveryLog } from "../src/webhook/delivery.ts";
import { buildSnapshot } from "../src/snapshot.ts";
import { SNAPSHOT_SCHEMA } from "../src/types.ts";
import type { SnapshotPayload } from "../src/types.ts";
import { isLoomError } from "../src/errors.ts";
import { fixtureDir, tempDir } from "./helpers.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function freshStore(): Promise<SnapshotStore> {
  const dir = tempDir("loom-integrity-");
  cleanups.push(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return SnapshotStore.open(dir);
}

function fixturePayload(repos = ["sifr-dev/stele"]): SnapshotPayload {
  return {
    schema: SNAPSHOT_SCHEMA,
    source: { kind: "github" as const, api: "https://api.github.com", repos, releases: 3, includeLatestCommit: true },
    repos: repos.map((id) => ({
      id,
      fullName: id,
      description: null,
      homepage: null,
      topics: [],
      language: null,
      languages: {},
      license: null,
      stars: 0,
      forks: 0,
      watchers: 0,
      openIssues: 0,
      archived: false,
      fork: false,
      defaultBranch: "main",
      createdAt: null,
      updatedAt: null,
      pushedAt: null,
      htmlUrl: `https://github.com/${id}`,
      visibility: "public" as const,
      releases: [],
      head: null,
    })),
    errors: [],
  };
}

describe("crash-safe recovery", () => {
  test("a corrupt HTTP cache is quarantined and the sync still succeeds", async () => {
    const store = await freshStore();
    await writeFileAtomic(store.cachePath, "{ definitely not json");
    const outcome = await runSync({
      config: parseConfig({ repos: ["Sifr-Dev/Stele"], releases: 0 }),
      store,
      fixtureDir: fixtureDir("github"),
    });
    expect(outcome.status).toBe("created");
    const cacheFiles = await readdir(join(store.root, "cache"));
    expect(cacheFiles.some((name) => name.includes("corrupt-cache"))).toBe(true);
    expect(cacheFiles.includes("http.json")).toBe(true);
  });

  test("invalid cache entries are dropped, valid ones survive", async () => {
    const store = await freshStore();
    await writeFileAtomic(
      store.cachePath,
      JSON.stringify({
        schema: "loom/http-cache@1",
        entries: {
          "https://api.github.com/good": { etag: '"a"', body: { ok: true }, fetchedAt: new Date().toISOString() },
          "https://api.github.com/bad": { etag: 42, body: {} },
        },
      }),
    );
    const opened = await FileCache.openWithRecovery(store.cachePath);
    expect(opened.cache.size()).toBe(1);
    expect(opened.recovered).toBe(true);
    expect(opened.cache.get("https://api.github.com/good")?.etag).toBe('"a"');
  });

  test("a corrupt webhook state is quarantined instead of crash-looping", async () => {
    const store = await freshStore();
    await writeFile(store.webhookStatePath, "not json at all", "utf8");
    const opened = await DeliveryLog.openWithRecovery(store.webhookStatePath);
    expect(opened.recovered).toBe(true);
    expect(opened.quarantined).toBeTruthy();
    expect(opened.log.size).toBe(0);
  });

  test("a corrupt outbox is quarantined and reported", async () => {
    const store = await freshStore();
    await writeFile(store.outboxPath, JSON.stringify({ schema: "loom/outbox@0" }), "utf8");
    expect(await store.readOutbox()).toBeNull();
    expect(store.warnings.join(" ")).toContain("outbox");
  });

  test("recover removes crash temp files but never an object", async () => {
    const store = await freshStore();
    const snapshot = buildSnapshot(fixturePayload());
    await store.commit(snapshot, { source: snapshot.payload.source });
    const objectPath = store.objectPath(snapshot.id);
    await writeFile(`${objectPath}.12345.1.tmp`, "partial", "utf8");
    const report = await store.recover();
    expect(report.tempFilesRemoved).toBeGreaterThanOrEqual(1);
    await expect(readFile(objectPath, "utf8")).resolves.toContain('"schema"');
    const report2 = await store.verify();
    expect(report2.ok).toBe(true);
  });

  test("an interrupted manifest write leaves the previous snapshot readable", async () => {
    const store = await freshStore();
    const snapshot = buildSnapshot(fixturePayload());
    await store.commit(snapshot, { source: snapshot.payload.source });
    await writeFile(`${store.manifestPath}.999.1.tmp`, "{", "utf8");
    expect((await store.head())?.id).toBe(snapshot.id);
    await store.recover();
    expect((await store.head())?.id).toBe(snapshot.id);
  });
});

describe("single-writer lock", () => {
  test("a second acquisition fails fast and stale locks are taken over", async () => {
    const store = await freshStore();
    const lock = await store.acquireLock();
    let caught: unknown;
    try {
      await store.acquireLock();
    } catch (error) {
      caught = error;
    }
    expect(isLoomError(caught)).toBe(true);
    expect((caught as { code: string }).code).toBe("lock_busy");
    await lock.release();

    await writeFile(
      store.lockPath,
      JSON.stringify({ pid: 999999, acquiredAt: new Date(Date.now() - 60_000).toISOString() }),
      "utf8",
    );
    const taken = await store.acquireLock({ staleMs: 1000 });
    expect(taken.path).toBe(store.lockPath);
    await taken.release();
  });
});

describe("verify is truthful", () => {
  test("reports a missing manifest as a failed check, not a crash", async () => {
    const store = await freshStore();
    const report = await store.verify();
    expect(report.ok).toBe(false);
    expect(report.checks.find((check) => check.name === "manifest-present")?.ok).toBe(false);
  });

  test("detects a manifest pointing at a missing object", async () => {
    const store = await freshStore();
    const snapshot = buildSnapshot(fixturePayload());
    await store.commit(snapshot, { source: snapshot.payload.source });
    await writeFile(store.objectPath(snapshot.id), "", "utf8");
    const report = await store.verify();
    expect(report.ok).toBe(false);
    expect(report.problems.join(" ")).toContain("snapshot-bytes");
  });

  test("flags an outbox aimed at a superseded snapshot", async () => {
    const store = await freshStore();
    const snapshot = buildSnapshot(fixturePayload());
    await store.commit(snapshot, { source: snapshot.payload.source });
    await writeFileAtomic(
      store.outboxPath,
      JSON.stringify({
        schema: "loom/outbox@1",
        snapshot: `sha256:${"0".repeat(64)}`,
        previous: null,
        createdAt: new Date().toISOString(),
        attempts: 0,
        nextAttemptAt: new Date().toISOString(),
        diff: { events: [] },
      }),
    );
    const report = await store.verify();
    expect(report.ok).toBe(false);
    expect(report.problems.join(" ")).toContain("outbox-target");
  });

  test("flags a site record from a previous snapshot", async () => {
    const store = await freshStore();
    const snapshot = buildSnapshot(fixturePayload());
    await store.commit(snapshot, { source: snapshot.payload.source });
    await writeFileAtomic(
      store.sitePath,
      JSON.stringify({ schema: "loom/site@1", snapshot: `sha256:${"1".repeat(64)}`, projects: [] }),
    );
    const report = await store.verify();
    expect(report.ok).toBe(false);
    expect(report.problems.join(" ")).toContain("site-record-snapshot");
  });
});
