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

export type ReadmeHeadingSnapshot = {
  level: number;
  text: string;
};

/**
 * README state: identity plus a bounded plain-text excerpt. The rendered
 * fields (`markdown`, `html`, `headings`, `summary`) are present only when
 * `collect.readmeRendered` is enabled.
 */
export type ReadmeSnapshot = {
  path: string;
  sha: string;
  size: number;
  /** Original encoding advertised by GitHub (usually "base64"). */
  encoding: string | null;
  htmlUrl: string | null;
  downloadUrl: string | null;
  /** First `collect.readmeExcerptChars` characters of the decoded text. */
  excerpt: string | null;
  /** Clean markdown (line endings normalised), when rendered collection is on. */
  markdown?: string;
  /** Sanitized HTML rendered from the markdown, when rendered collection is on. */
  html?: string;
  /** Heading outline in document order, when rendered collection is on. */
  headings?: ReadmeHeadingSnapshot[];
  /** Bounded plain-text summary, when rendered collection is on. */
  summary?: string | null;
};

export type CommitSnapshot = {
  sha: string;
  message: string;
  author: string | null;
  date: string | null;
  url: string;
};

export type MergedPullRequestSnapshot = {
  number: number;
  title: string;
  mergedAt: string | null;
  url: string | null;
};

export type PullRequestSnapshot = {
  /** Number of currently open pull requests. */
  openCount: number;
  /** Latest merged pull requests, newest merged first. */
  latestMerged: MergedPullRequestSnapshot[];
};

export type BranchSnapshot = {
  name: string;
  sha: string;
  protected: boolean;
  /** True for the repository's default branch. */
  default: boolean;
};

export type CommitCommentSnapshot = {
  id: number | string;
  body: string;
  author: string | null;
  createdAt: string | null;
  url: string | null;
  commitSha: string | null;
};

export type IssueCommentSnapshot = {
  id: number | string;
  body: string;
  author: string | null;
  createdAt: string | null;
  url: string | null;
  issueNumber: number | null;
};

export type WorkflowSnapshot = {
  id: number | string;
  name: string;
  path: string;
  state: string;
};

export type CiSnapshot = {
  workflow: string | null;
  runId: number | string;
  status: string | null;
  conclusion: string | null;
  branch: string | null;
  sha: string | null;
  url: string | null;
  updatedAt: string | null;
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
  /** Present only when `collect.readme` is enabled. */
  readme?: ReadmeSnapshot | null;
  /** Present only when `collect.branches` is enabled. */
  branches?: BranchSnapshot[];
  /** Present only when `collect.commitComments` is enabled. */
  commitComments?: CommitCommentSnapshot[];
  /** Present only when `collect.issueComments` is enabled. */
  issueComments?: IssueCommentSnapshot[];
  /** Present only when `collect.workflows` is enabled. */
  workflows?: WorkflowSnapshot[];
  /** Latest CI run on the default branch, when `collect.workflows` is enabled. */
  ci?: CiSnapshot | null;
  /** Recent commits on the default branch, when `collect.commits` is enabled. */
  recentCommits?: CommitSnapshot[];
  /**
   * Merge/PR signals, when `collect.pullRequests` is enabled. The latest
   * default-branch CI run is carried in `ci` alongside these signals.
   */
  pullRequests?: PullRequestSnapshot | null;
};

export type SnapshotError = {
  repo: string;
  code: string;
  message: string;
  /** True when the previous good copy of this repository was kept instead of deletion. */
  retained?: boolean;
};

export type SnapshotSourceCollect = {
  readme: boolean;
  readmeRendered?: boolean;
  commits?: boolean;
  commitLimit?: number;
  pullRequests?: boolean;
  pullRequestLimit?: number;
  branches: boolean;
  extraBranches: string[];
  branchLimit: number;
  commitComments: boolean;
  commitCommentLimit: number;
  issueComments: boolean;
  issueCommentLimit: number;
  workflows: boolean;
  workflowLimit: number;
  ciRuns: number;
};

export type SnapshotSource = {
  kind: "github";
  api: string;
  repos: string[];
  releases: number;
  includeLatestCommit: boolean;
  /** Present when at least one opt-in `collect` source was enabled. */
  collect?: SnapshotSourceCollect;
  /** Old owner login -> current login used to canonicalise this snapshot. */
  ownerAliases?: { from: string; to: string }[];
  /** Authenticated login when `discovery.owners` contained `me`. */
  identity?: string | null;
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
  readmes: number;
  branches: number;
  commitComments: number;
  issueComments: number;
  workflows: number;
  commits: number;
  mergedPullRequests: number;
};

/** Everything a repo entity owns, excluding the entities modelled separately. */

export function snapshotStats(payload: SnapshotPayload): SnapshotStats {
  let releases = 0;
  let readmes = 0;
  let branches = 0;
  let commitComments = 0;
  let issueComments = 0;
  let workflows = 0;
  let commits = 0;
  let mergedPullRequests = 0;
  const languages = new Set<string>();
  for (const repo of payload.repos) {
    releases += repo.releases.length;
    if (repo.readme) readmes += 1;
    branches += repo.branches?.length ?? 0;
    commitComments += repo.commitComments?.length ?? 0;
    issueComments += repo.issueComments?.length ?? 0;
    workflows += repo.workflows?.length ?? 0;
    commits += repo.recentCommits?.length ?? 0;
    mergedPullRequests += repo.pullRequests?.latestMerged.length ?? 0;
    for (const name of Object.keys(repo.languages)) languages.add(name);
  }
  return {
    repos: payload.repos.length,
    releases,
    languages: languages.size,
    errors: payload.errors.length,
    readmes,
    branches,
    commitComments,
    issueComments,
    workflows,
    commits,
    mergedPullRequests,
  };
}
