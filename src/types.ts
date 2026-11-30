export const SNAPSHOT_SCHEMA = "loom/snapshot@1";
export type ReleaseSnapshot = {
  id: number | string;
  tag: string;
  name: string | null;
  publishedAt: string | null;
  prerelease: boolean;
  draft: boolean;
  url: string | null;
};

export type HeadSnapshot = {
  sha: string;
  message: string;
  author: string | null;
  committedAt: string | null;
  url: string;
};

export type RepoSnapshot = {
  /** Canonical, case-insensitive id: `owner/name` lowercased. */
  id: string;
  /** Display name exactly as GitHub reports it. */
  fullName: string;
  description: string | null;
  homepage: string | null;
  topics: string[];
  language: string | null;
  languages: Record<string, number>;
  license: string | null;
  stars: number;
  forks: number;
  watchers: number;
  openIssues: number;
  archived: boolean;
  fork: boolean;
  defaultBranch: string;
  createdAt: string | null;
  updatedAt: string | null;
  pushedAt: string | null;
  htmlUrl: string;
  visibility: "public";
  releases: ReleaseSnapshot[];
  head: HeadSnapshot | null;
};

export type SnapshotError = {
  repo: string;
  code: string;
  message: string;
  /** True when the previous good copy of this repository was kept instead of deletion. */
  retained?: boolean;
};

export type SnapshotSource = {
  kind: "github";
  api: string;
  repos: string[];
  releases: number;
  includeLatestCommit: boolean;
  /** Present when owner discovery contributed to `repos`. */
  discovery?: {
    owners: string[];
    include: string[];
    exclude: string[];
    includeArchived: boolean;
    includeForks: boolean;
    /** Number of repositories selected by discovery (excluding explicit `repos`). */
    selected: number;
  };
};

export type SnapshotPayload = {
  schema: typeof SNAPSHOT_SCHEMA;
  source: SnapshotSource;
  repos: RepoSnapshot[];
  errors: SnapshotError[];
};

export type Snapshot = {
  payload: SnapshotPayload;
  /** Content address of the payload, `sha256:<hex>`. */
  id: string;
};

export type SnapshotStats = {
  repos: number;
  releases: number;
  languages: number;
  errors: number;
};

/** Everything a repo entity owns, excluding the entities modelled separately. */

export function snapshotStats(payload: SnapshotPayload): SnapshotStats {
  let releases = 0;
  const languages = new Set<string>();
  for (const repo of payload.repos) {
    releases += repo.releases.length;
    for (const name of Object.keys(repo.languages)) languages.add(name);
  }
  return {
    repos: payload.repos.length,
    releases,
    languages: languages.size,
    errors: payload.errors.length,
  };
}
