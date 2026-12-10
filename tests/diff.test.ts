import { describe, expect, test } from "bun:test";

import { buildSnapshot } from "../src/snapshot.ts";
import { diffSnapshots, resolveRepoAlias, rewriteEntityId } from "../src/diff.ts";
import { SNAPSHOT_SCHEMA, type RepoSnapshot, type SnapshotPayload } from "../src/types.ts";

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

function payload(repos: RepoSnapshot[]): SnapshotPayload {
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
  };
}

const snapshot = (repos: RepoSnapshot[]) => buildSnapshot(payload(repos));

describe("diff engine", () => {
  test("the first snapshot is all additions", () => {
    const diff = diffSnapshots(null, snapshot([repo()]));
    expect(diff.changed).toBe(true);
    expect(diff.summary.added).toBe(1);
    expect(diff.events[0]?.kind).toBe("added");
    expect(diff.events[0]?.id).toBe("repo:sifr-dev/stele");
  });

  test("identical snapshots produce no events", () => {
    const left = snapshot([repo()]);
    const right = snapshot([repo()]);
    const diff = diffSnapshots(left, right);
    expect(diff.changed).toBe(false);
    expect(diff.summary.total).toBe(0);
  });

  test("a changed field is an update with the field name", () => {
    const diff = diffSnapshots(snapshot([repo()]), snapshot([repo({ description: "New description" })]));
    expect(diff.summary.updated).toBe(1);
    expect(diff.events[0]?.fields).toEqual(["description"]);
  });

  test("a new commit updates the head entity only", () => {
    const before = snapshot([
      repo({ head: { sha: "a".repeat(40), message: "old", author: "M", committedAt: "2026-01-01", url: "u" } }),
    ]);
    const after = snapshot([
      repo({ head: { sha: "b".repeat(40), message: "new", author: "M", committedAt: "2026-02-01", url: "u" } }),
    ]);
    const diff = diffSnapshots(before, after);
    expect(diff.summary.updated).toBe(1);
    expect(diff.events[0]?.id).toBe("head:sifr-dev/stele");
    expect(diff.events[0]?.fields.sort()).toEqual(["committedAt", "message", "sha"]);
  });

  test("a new release is a release addition", () => {
    const release = {
      id: 1,
      tag: "v0.2.0",
      name: "0.2.0",
      publishedAt: "2026-11-26T10:00:00Z",
      prerelease: false,
      draft: false,
      url: "https://example.test",
    };
    const diff = diffSnapshots(snapshot([repo()]), snapshot([repo({ releases: [release] })]));
    expect(diff.summary.added).toBe(1);
    expect(diff.events[0]?.id).toBe("release:sifr-dev/stele@v0.2.0");
  });

  test("a deleted release is a removal", () => {
    const release = {
      id: 1,
      tag: "v0.2.0",
      name: null,
      publishedAt: null,
      prerelease: false,
      draft: false,
      url: null,
    };
    const diff = diffSnapshots(snapshot([repo({ releases: [release] })]), snapshot([repo()]));
    expect(diff.summary.removed).toBe(1);
    expect(diff.events[0]?.previousFingerprint).toStartWith("sha256:");
  });

  test("a removed repository takes its head and releases with it", () => {
    const diff = diffSnapshots(
      snapshot([
        repo({
          head: { sha: "a".repeat(40), message: "m", author: null, committedAt: null, url: "u" },
          releases: [{ id: 1, tag: "v1", name: null, publishedAt: null, prerelease: false, draft: false, url: null }],
        }),
      ]),
      snapshot([]),
    );
    expect(diff.summary.removed).toBe(3);
    expect(diff.events.map((event) => event.id)).toEqual([
      "head:sifr-dev/stele",
      "release:sifr-dev/stele@v1",
      "repo:sifr-dev/stele",
    ]);
  });

  test("a rename with an alias is one update, not add plus remove", () => {
    const before = snapshot([repo()]);
    const after = snapshot([repo({ id: "sifr-dev/stele-archive", fullName: "Sifr-Dev/Stele-Archive" })]);
    const diff = diffSnapshots(before, after, { aliases: { "Sifr-Dev/Stele": "Sifr-Dev/Stele-Archive" } });

    expect(diff.changed).toBe(true);
    expect(diff.summary.added).toBe(0);
    expect(diff.summary.removed).toBe(0);
    expect(diff.summary.updated).toBe(1);
    expect(diff.summary.renamed).toBe(1);
    expect(diff.events[0]?.previousId).toBe("repo:sifr-dev/stele");
    expect(diff.events[0]?.id).toBe("repo:sifr-dev/stele-archive");
    expect(diff.renames).toEqual([
      { from: "repo:sifr-dev/stele", to: "repo:sifr-dev/stele-archive" },
    ]);
  });

  test("a renamed repository keeps its release tags", () => {
    const release = {
      id: 1,
      tag: "v1.0.0",
      name: null,
      publishedAt: null,
      prerelease: false,
      draft: false,
      url: null,
    };
    const before = snapshot([repo({ releases: [release] })]);
    const after = snapshot([
      repo({
        id: "sifr-dev/stele-archive",
        fullName: "Sifr-Dev/Stele-Archive",
        releases: [release],
      }),
    ]);
    const diff = diffSnapshots(before, after, { aliases: { "sifr-dev/stele": "sifr-dev/stele-archive" } });
    const releaseEvent = diff.events.find((event) => event.entity === "release");
    expect(releaseEvent?.previousId).toBe("release:sifr-dev/stele@v1.0.0");
    expect(releaseEvent?.id).toBe("release:sifr-dev/stele-archive@v1.0.0");
  });

  test("aliases are case-insensitive and follow chains", () => {
    expect(resolveRepoAlias("Sifr-Dev/Old", { "sifr-dev/old": "SIFR-DEV/Mid" })).toBe("sifr-dev/mid");
    expect(
      resolveRepoAlias("sifr-dev/old", {
        "sifr-dev/old": "sifr-dev/mid",
        "sifr-dev/mid": "sifr-dev/new",
      }),
    ).toBe("sifr-dev/new");
    expect(rewriteEntityId("head:Sifr-Dev/Old", { "sifr-dev/old": "sifr-dev/new" })).toBe("head:sifr-dev/new");
  });

  test("a cycle in aliases does not loop", () => {
    expect(
      resolveRepoAlias("a/a", { "a/a": "b/b", "b/b": "a/a" }),
    ).toBe("b/b");
  });

  test("events are ordered by id then kind", () => {
    const diff = diffSnapshots(
      snapshot([repo()]),
      snapshot([
        repo({ description: "changed" }),
        repo({ id: "sifr-dev/loom", fullName: "Sifr-Dev/Loom" }),
      ]),
    );
    const ids = diff.events.map((event) => event.id);
    expect([...ids].sort()).toEqual(ids);
  });

  test("summary counts match the events", () => {
    const diff = diffSnapshots(null, snapshot([repo(), repo({ id: "a/a", fullName: "A/A" })]));
    expect(diff.summary.total).toBe(2);
    expect(diff.summary.added).toBe(2);
    expect(diff.summary.updated).toBe(0);
    expect(diff.summary.removed).toBe(0);
  });

  test("removing a release and renaming the repo at once pairs both", () => {
    const old = {
      id: 1,
      tag: "v1",
      name: null,
      publishedAt: null,
      prerelease: false,
      draft: false,
      url: null,
    };
    const before = snapshot([repo({ releases: [old] })]);
    const after = snapshot([repo({ id: "sifr-dev/new", fullName: "Sifr-Dev/New" })]);
    const diff = diffSnapshots(before, after, { aliases: { "sifr-dev/stele": "sifr-dev/new" } });
    expect(diff.summary.added).toBe(0);
    expect(diff.summary.removed).toBe(1);
    expect(diff.events.find((event) => event.kind === "removed")?.id).toBe("release:sifr-dev/stele@v1");
  });

  test("an alias that points at an unchanged id changes nothing by itself", () => {
    const diff = diffSnapshots(snapshot([repo()]), snapshot([repo()]), {
      aliases: { "sifr-dev/stele": "sifr-dev/stele" },
    });
    expect(diff.changed).toBe(false);
  });
});

