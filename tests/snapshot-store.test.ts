import { afterEach, describe, expect, test } from "bun:test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { buildSnapshot, normalizeSnapshot } from "../src/snapshot.ts";
import { SnapshotStore, MANIFEST_SCHEMA } from "../src/store.ts";
import { collectSnapshot } from "../src/github/collect.ts";
import { computeSnapshot, runSync } from "../src/pipeline.ts";
import { isLoomError } from "../src/errors.ts";
import type { RepoSnapshot, SnapshotPayload } from "../src/types.ts";
import { SNAPSHOT_SCHEMA } from "../src/types.ts";
import { FIXTURE_DIR, clientForFixture, configFor, tempDir } from "./helpers.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

function repo(overrides: Partial<RepoSnapshot> = {}): RepoSnapshot {
  return {
    id: "sifr-dev/stele",
    fullName: "Sifr-Dev/Stele",
    description: "Docs-as-code builder",
    homepage: null,
    topics: ["docs"],
    language: "TypeScript",
    languages: { TypeScript: 100 },
    license: "MIT",
    stars: 10,
    forks: 2,
    watchers: 1,
    openIssues: 0,
    archived: false,
    fork: false,
    defaultBranch: "main",
    createdAt: "2026-11-20T09:00:00Z",
    updatedAt: "2026-11-27T18:42:00Z",
    pushedAt: "2026-11-27T18:42:00Z",
    htmlUrl: "https://github.com/Sifr-Dev/Stele",
    visibility: "public",
    releases: [],
    head: null,
    ...overrides,
  };
}

function payload(repos: RepoSnapshot[], extra: Partial<SnapshotPayload> = {}): SnapshotPayload {
  return {
    schema: SNAPSHOT_SCHEMA,
    source: {
      kind: "github",
      api: "https://api.github.com",
      repos: repos.map((entry) => entry.id),
      releases: 3,
      includeLatestCommit: true,
    },
    repos,
    errors: [],
    ...extra,
  };
}

async function freshStore(): Promise<SnapshotStore> {
  const dir = tempDir("loom-store-");
  cleanups.push(async () => {
    const { rm } = await import("node:fs/promises");
    await rm(dir, { recursive: true, force: true });
  });
  return SnapshotStore.open(dir);
}

describe("snapshot identity", () => {
  test("the same fixture produces the same id twice", async () => {
    const config = configFor();
    const first = await computeSnapshot({ config, fixtureDir: FIXTURE_DIR });
    const second = await computeSnapshot({ config, fixtureDir: FIXTURE_DIR });
    expect(first.snapshot.id).toBe(second.snapshot.id);
    expect(first.snapshot.id).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  test("input order does not affect the id", () => {
    const a = buildSnapshot(payload([repo(), repo({ id: "sifr-dev/loom", fullName: "Sifr-Dev/Loom" })]));
    const b = buildSnapshot(payload([repo({ id: "sifr-dev/loom", fullName: "Sifr-Dev/Loom" }), repo()]));
    expect(a.id).toBe(b.id);
    expect(a.payload.repos.map((entry) => entry.id)).toEqual(["sifr-dev/loom", "sifr-dev/stele"]);
  });

  test("topics and errors are normalised", () => {
    const snapshot = normalizeSnapshot(
      payload([repo({ topics: ["b", "a", "b"] })], {
        errors: [
          { repo: "z/z", code: "b", message: "x" },
          { repo: "a/a", code: "a", message: "y" },
        ],
      }),
    );
    expect(snapshot.repos[0]?.topics).toEqual(["a", "b"]);
    expect(snapshot.errors.map((entry) => entry.repo)).toEqual(["a/a", "z/z"]);
  });

  test("a changed field changes the id", () => {
    const before = buildSnapshot(payload([repo()]));
    const after = buildSnapshot(payload([repo({ stars: 11 })]));
    expect(before.id).not.toBe(after.id);
  });

  test("drafts are excluded and releases are ordered newest first", () => {
    const snapshot = buildSnapshot(
      payload([
        repo({
          releases: [
            { id: 1, tag: "v0.1.0", name: null, publishedAt: "2026-01-01T00:00:00Z", prerelease: false, draft: false, url: null },
            { id: 3, tag: "v0.3.0", name: null, publishedAt: null, prerelease: false, draft: true, url: null },
            { id: 2, tag: "v0.2.0", name: null, publishedAt: "2026-02-01T00:00:00Z", prerelease: false, draft: false, url: null },
          ],
        }),
      ]),
    );
    expect(snapshot.payload.repos[0]?.releases.map((release) => release.tag)).toEqual(["v0.2.0", "v0.1.0"]);
  });
});

describe("snapshot store", () => {
  test("put is content addressed and idempotent", async () => {
    const store = await freshStore();
    const first = await store.put({ b: 2, a: 1 });
    const second = await store.put({ a: 1, b: 2 });
    expect(first.digest).toBe(second.digest);
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(await store.get(first.digest)).toEqual({ a: 1, b: 2 });
  });

  test("objects are canonical bytes with no temp files left behind", async () => {
    const store = await freshStore();
    const put = await store.put({ z: 1, a: 2 });
    const text = await readFile(put.path, "utf8");
    expect(text).toBe('{"a":2,"z":1}');
    const files = await readdir(join(store.root, "objects", put.digest.slice(7, 9)));
    expect(files).toEqual([`${put.digest.slice(9)}.json`]);
  });

  test("head is null on a fresh store", async () => {
    const store = await freshStore();
    expect(await store.head()).toBeNull();
    expect(await store.readManifest()).toBeNull();
  });

  test("commit writes the manifest and is idempotent for the same snapshot", async () => {
    const store = await freshStore();
    const snapshot = buildSnapshot(payload([repo()]));
    const first = await store.commit(snapshot, {
      source: snapshot.payload.source,
      createdAt: "2026-11-29T00:00:00.000Z",
    });
    const second = await store.commit(snapshot, {
      source: snapshot.payload.source,
      createdAt: "2026-11-30T00:00:00.000Z",
    });
    expect(first.schema).toBe(MANIFEST_SCHEMA);
    expect(first.createdAt).toBe("2026-11-29T00:00:00.000Z");
    expect(second.createdAt).toBe(first.createdAt);
    expect((await store.head())?.id).toBe(snapshot.id);
  });

  test("verify passes on a committed store", async () => {
    const store = await freshStore();
    const snapshot = buildSnapshot(payload([repo()]));
    await store.commit(snapshot, { source: snapshot.payload.source });
    const report = await store.verify();
    expect(report.ok).toBe(true);
    expect(report.snapshot).toBe(snapshot.id);
    expect(report.objects).toBe(1);
    expect(report.checks.every((check) => check.ok)).toBe(true);
  });

  test("verify detects a tampered object", async () => {
    const store = await freshStore();
    const snapshot = buildSnapshot(payload([repo()]));
    await store.commit(snapshot, { source: snapshot.payload.source });
    const path = store.objectPath(snapshot.id);
    const text = await readFile(path, "utf8");
    await writeFile(path, text.replace('"stars":10', '"stars":999'), "utf8");

    const report = await store.verify();
    expect(report.ok).toBe(false);
    expect(report.problems.join(" ")).toContain("snapshot-bytes");
    expect(report.problems.join(" ")).toContain("objects-addressed");
  });

  test("verify detects a missing object", async () => {
    const store = await freshStore();
    const snapshot = buildSnapshot(payload([repo()]));
    await store.commit(snapshot, { source: snapshot.payload.source });
    const { rm } = await import("node:fs/promises");
    await rm(store.objectPath(snapshot.id));

    const report = await store.verify();
    expect(report.ok).toBe(false);
    expect(report.problems.join(" ")).toContain("snapshot-present");
  });

  test("verify reports a structurally invalid payload instead of throwing", async () => {
    const store = await freshStore();
    const snapshot = buildSnapshot(payload([repo()]));
    await store.commit(snapshot, { source: snapshot.payload.source });
    await writeFile(store.objectPath(snapshot.id), '{"tampered":true}', "utf8");

    const report = await store.verify();
    expect(report.ok).toBe(false);
    expect(report.problems.join(" ")).toContain("snapshot-schema");
    expect(report.problems.join(" ")).toContain("snapshot-order");
  });

  test("refuses to store credential-shaped values", async () => {
    const store = await freshStore();
    let caught: unknown;
    try {
      await store.put({ leaked: `ghp_${"a".repeat(36)}` });
    } catch (error) {
      caught = error;
    }
    expect(isLoomError(caught)).toBe(true);
    expect((caught as { code: string }).code).toBe("secret_detected");
  });

  test("no token reaches the store during a sync", async () => {
    const store = await freshStore();
    const token = `ghp_${"token".repeat(8)}`;
    const outcome = await runSync({
      config: configFor(),
      store,
      fixtureDir: FIXTURE_DIR,
      token,
    });
    expect(outcome.status).toBe("created");

    const files: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else files.push(full);
      }
    };
    await walk(store.root);
    for (const file of files) {
      expect(await readFile(file, "utf8")).not.toContain(token);
    }
  });
});

describe("collection and the public-repo guard", () => {
  test("collects fixture repositories into a stable payload", async () => {
    const { client } = clientForFixture();
    const collected = await collectSnapshot({
      client,
      repos: ["Sifr-Dev/Stele", "Sifr-Dev/Loom"],
      releases: 3,
      includeLatestCommit: true,
    });
    expect(collected.repos.map((entry) => entry.id).sort()).toEqual(["sifr-dev/loom", "sifr-dev/stele"]);
    const stele = collected.repos.find((entry) => entry.id === "sifr-dev/stele");
    expect(stele?.languages["TypeScript"]).toBe(184320);
    expect(stele?.head?.sha).toStartWith("423548f");
    expect(collected.errors).toEqual([]);
  });

  test("rejects a private repository", async () => {
    const { client } = clientForFixture({
      routes: {
        "GET /repos/Acme/Private": {
          body: { id: 1, full_name: "Acme/Private", private: true, visibility: "private" },
        },
      },
    });
    let caught: unknown;
    try {
      await collectSnapshot({ client, repos: ["Acme/Private"] });
    } catch (error) {
      caught = error;
    }
    expect((caught as { code: string }).code).toBe("repo_not_public");
  });

  test("rejects an internal repository even without the private flag", async () => {
    const { client } = clientForFixture({
      routes: {
        "GET /repos/Acme/Internal": {
          body: { id: 2, full_name: "Acme/Internal", private: false, visibility: "internal" },
        },
      },
    });
    await expect(collectSnapshot({ client, repos: ["Acme/Internal"] })).rejects.toMatchObject({
      code: "repo_not_public",
    });
  });

  test("rejects a response for a different repository", async () => {
    const { client } = clientForFixture({
      routes: {
        "GET /repos/Acme/One": { body: { id: 3, full_name: "Acme/Two", private: false } },
      },
    });
    await expect(collectSnapshot({ client, repos: ["Acme/One"] })).rejects.toMatchObject({ code: "github_error" });
  });

  test("records per-repo failures when tolerance is enabled", async () => {
    const { client } = clientForFixture({ routes: {} });
    const collected = await collectSnapshot({
      client,
      repos: ["Acme/Missing"],
      tolerateErrors: true,
    });
    expect(collected.repos).toEqual([]);
    expect(collected.errors[0]?.code).toBe("github_error");
  });

  test("rejects malformed repository names before any request", async () => {
    const { client } = clientForFixture({ routes: {} });
    await expect(collectSnapshot({ client, repos: ["../../etc/passwd"] })).rejects.toMatchObject({
      code: "repo_invalid",
    });
  });
});

describe("repeat sync", () => {
  test("a second sync of unchanged state commits nothing", async () => {
    const store = await freshStore();
    const config = configFor();
    const first = await runSync({ config, store, fixtureDir: FIXTURE_DIR });
    const second = await runSync({ config, store, fixtureDir: FIXTURE_DIR });
    expect(first.status).toBe("created");
    expect(second.status).toBe("unchanged");
    expect(second.snapshot.id).toBe(first.snapshot.id);
    expect(second.diff.events).toEqual([]);
    expect(second.notModified).toBeGreaterThan(0);
  });
});

