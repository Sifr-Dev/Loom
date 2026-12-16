import { digestOf } from "./digest.ts";
import {
  SNAPSHOT_SCHEMA,
  snapshotStats,
  type SnapshotError,
  type SnapshotPayload,
  type SnapshotStats,
  type Snapshot,
} from "./types.ts";

function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Force a payload into its canonical shape: repositories and releases sorted by
 * stable ids, topics and error lists sorted, duplicate repos collapsed. The
 * digest is taken over the result, so input order never changes the snapshot id.
 */
export function normalizeSnapshot(payload: SnapshotPayload): SnapshotPayload {
  const repos = [...payload.repos]
    .map((repo) => ({
      ...repo,
      topics: [...new Set(repo.topics)].sort(byCodeUnit),
      releases: [...repo.releases]
        .filter((release) => !release.draft)
        .sort((a, b) => {
          const left = a.publishedAt ?? "";
          const right = b.publishedAt ?? "";
          if (left !== right) return left > right ? -1 : 1;
          return byCodeUnit(a.tag, b.tag);
        }),
      ...(repo.branches
        ? {
            branches: [...repo.branches].sort(
              (a, b) => Number(b.default) - Number(a.default) || byCodeUnit(a.name, b.name),
            ),
          }
        : {}),
      ...(repo.commitComments
        ? {
            commitComments: [...repo.commitComments].sort(
              (a, b) =>
                byCodeUnit(b.createdAt ?? "", a.createdAt ?? "") || byCodeUnit(String(a.id), String(b.id)),
            ),
          }
        : {}),
      ...(repo.issueComments
        ? {
            issueComments: [...repo.issueComments].sort(
              (a, b) =>
                byCodeUnit(b.createdAt ?? "", a.createdAt ?? "") || byCodeUnit(String(a.id), String(b.id)),
            ),
          }
        : {}),
      ...(repo.workflows
        ? { workflows: [...repo.workflows].sort((a, b) => byCodeUnit(String(a.id), String(b.id))) }
        : {}),
      ...(repo.recentCommits
        ? {
            recentCommits: [...repo.recentCommits].sort((a, b) => {
              const left = a.date ?? "";
              const right = b.date ?? "";
              if (left !== right) return left > right ? -1 : 1;
              return byCodeUnit(a.sha, b.sha);
            }),
          }
        : {}),
      ...(repo.pullRequests
        ? {
            pullRequests: {
              openCount: repo.pullRequests.openCount,
              latestMerged: [...repo.pullRequests.latestMerged].sort((a, b) => {
                const left = a.mergedAt ?? "";
                const right = b.mergedAt ?? "";
                if (left !== right) return left > right ? -1 : 1;
                return b.number - a.number;
              }),
            },
          }
        : {}),
    }))
    .sort((a, b) => byCodeUnit(a.id, b.id));

  const seen = new Set<string>();
  const unique = repos.filter((repo) => {
    if (seen.has(repo.id)) return false;
    seen.add(repo.id);
    return true;
  });

  const errors: SnapshotError[] = [...payload.errors].sort(
    (a, b) => byCodeUnit(a.repo, b.repo) || byCodeUnit(a.code, b.code),
  );

  return {
    schema: SNAPSHOT_SCHEMA,
    source: {
      ...payload.source,
      repos: [...new Set(payload.source.repos.map((repo) => repo.toLowerCase()))].sort(byCodeUnit),
      ...(payload.source.ownerAliases
        ? {
            ownerAliases: [...new Map(
              payload.source.ownerAliases.map((entry) => [entry.from.toLowerCase(), entry]),
            ).values()].sort((a, b) => byCodeUnit(a.from.toLowerCase(), b.from.toLowerCase())),
          }
        : {}),
      ...(payload.source.discovery
        ? {
            discovery: {
              ...payload.source.discovery,
              owners: [...new Set(payload.source.discovery.owners.map((owner) => owner.toLowerCase()))].sort(
                byCodeUnit,
              ),
              include: [...new Set(payload.source.discovery.include)].sort(byCodeUnit),
              exclude: [...new Set(payload.source.discovery.exclude)].sort(byCodeUnit),
            },
          }
        : {}),
    },
    repos: unique,
    errors,
  };
}

/** Normalise a payload and compute its content address. */
export function buildSnapshot(payload: SnapshotPayload): Snapshot {
  const normalized = normalizeSnapshot(payload);
  return { payload: normalized, id: digestOf(normalized) };
}

/** Recompute the id of an already-normalised payload. */
export function snapshotId(payload: SnapshotPayload): string {
  return digestOf(payload);
}

export function snapshotSummary(payload: SnapshotPayload): SnapshotStats {
  return snapshotStats(payload);
}

/** Look up a repository by case-insensitive id. */
export function findRepo(payload: SnapshotPayload, repo: string): SnapshotPayload["repos"][number] | null {
  const key = repo.toLowerCase();
  return payload.repos.find((candidate) => candidate.id === key) ?? null;
}

export { byCodeUnit };
