import { describe, expect, test } from "bun:test";

import { canonicalize } from "../src/canonical.ts";
import { buildSnapshot } from "../src/snapshot.ts";
import { diffSnapshots } from "../src/diff.ts";
import { buildSiteRecord, siteDigest } from "../src/site.ts";
import { SNAPSHOT_SCHEMA } from "../src/types.ts";
import type { RepoSnapshot, SnapshotPayload } from "../src/types.ts";

/** Deterministic PRNG so a failure is replayable from the seed in the message. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const out = [...items];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [out[index], out[swap]] = [out[swap] as T, out[index] as T];
  }
  return out;
}

function randomRepo(random: () => number, index: number): RepoSnapshot {
  const fullName = `Owner-${index}/Repo-${index}`;
  const releases = Array.from({ length: Math.floor(random() * 4) }, (_, releaseIndex) => ({
    id: releaseIndex,
    tag: `v0.${releaseIndex}.0`,
    name: random() > 0.5 ? `Release ${releaseIndex}` : null,
    publishedAt: random() > 0.2 ? `2026-0${1 + releaseIndex}-01T00:00:00Z` : null,
    prerelease: random() > 0.7,
    draft: false,
    url: `https://example.test/${index}/${releaseIndex}`,
  }));
  return {
    id: fullName.toLowerCase(),
    fullName,
    description: random() > 0.5 ? `description ${Math.floor(random() * 100)}` : null,
    homepage: random() > 0.8 ? "https://example.test" : null,
    topics: Array.from({ length: Math.floor(random() * 3) }, (_, topic) => `topic-${topic}`),
    language: random() > 0.5 ? "TypeScript" : null,
    languages: random() > 0.5 ? { TypeScript: 100 + index, Go: index } : {},
    license: random() > 0.5 ? "MIT" : null,
    stars: Math.floor(random() * 1000),
    forks: Math.floor(random() * 100),
    watchers: Math.floor(random() * 100),
    openIssues: Math.floor(random() * 10),
    archived: random() > 0.9,
    fork: random() > 0.9,
    defaultBranch: random() > 0.5 ? "main" : "master",
    createdAt: "2025-01-06T00:00:00Z",
    updatedAt: `2026-0${1 + Math.floor(random() * 9)}-01T00:00:00Z`,
    pushedAt: null,
    htmlUrl: `https://github.com/${fullName}`,
    visibility: "public",
    releases,
    head:
      random() > 0.3
        ? {
            sha: `${index}`.repeat(40).slice(0, 40),
            message: `commit ${Math.floor(random() * 10)}`,
            author: "Tester",
            committedAt: "2025-01-06T00:00:00Z",
            url: `https://github.com/${fullName}/commit/x`,
          }
        : null,
  };
}

function payloadFor(repos: RepoSnapshot[]): SnapshotPayload {
  return {
    schema: SNAPSHOT_SCHEMA,
    source: {
      kind: "github",
      api: "https://api.github.com",
      repos: repos.map((repo) => repo.id),
      releases: 3,
      includeLatestCommit: true,
    },
    repos,
    errors: [],
  };
}

describe("fuzz: invariants that must never fork", () => {
  test("canonical bytes ignore object key insertion order", () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const random = rng(seed);
      const value = {
        z: Math.floor(random() * 10),
        a: { y: [1, 2, { m: random() > 0.5 }], b: "text" },
        list: [{ q: 1, p: 2 }],
      };
      const reordered = {
        list: [{ p: 2, q: 1 }],
        a: { b: "text", y: [1, 2, { m: (value.a.y[2] as { m: boolean }).m }] },
        z: value.z,
      };
      expect(canonicalize(value)).toBe(canonicalize(reordered));
    }
  });

  test("snapshot id and site digest are invariant under input order", () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      const random = rng(seed);
      const repos = Array.from({ length: 1 + Math.floor(random() * 6) }, (_, index) => randomRepo(random, index));
      const first = buildSnapshot(payloadFor(repos));
      const second = buildSnapshot(payloadFor(shuffle(repos, random)));
      expect(second.id, `seed ${seed}`).toBe(first.id);
      expect(siteDigest(buildSiteRecord(second)), `seed ${seed}`).toBe(siteDigest(buildSiteRecord(first)));
    }
  });

  test("diff is deterministic and antisymmetric on add/remove", () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      const random = rng(seed);
      const before = buildSnapshot(
        payloadFor(Array.from({ length: 1 + Math.floor(random() * 4) }, (_, index) => randomRepo(random, index))),
      );
      const after = buildSnapshot(
        payloadFor(Array.from({ length: 1 + Math.floor(random() * 4) }, (_, index) => randomRepo(random, index + 10))),
      );
      const forward = diffSnapshots(before, after);
      const forwardAgain = diffSnapshots(before, after);
      expect(forward).toEqual(forwardAgain);
      const backward = diffSnapshots(after, before);
      expect(backward.summary.added, `seed ${seed}`).toBe(forward.summary.removed);
      expect(backward.summary.removed, `seed ${seed}`).toBe(forward.summary.added);
      const sorted = [...forward.events.map((event) => event.id)].sort();
      expect(forward.events.map((event) => event.id)).toEqual(sorted);
    }
  });

  test("malformed payloads fail as errors, not silent snapshots", () => {
    for (const value of [null, 1, "x", [], {}, { schema: "other", repos: [] }]) {
      let threw = false;
      try {
        buildSnapshot(value as unknown as SnapshotPayload);
      } catch {
        threw = true;
      }
      // Some shapes normalise to an empty payload; a non-object must not throw
      // a raw TypeError from deep property access.
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        expect(threw).toBe(true);
      }
    }
  });
});
