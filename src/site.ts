/**
 * The site-consumer contract.
 *
 * Loom is the sole source of project data for a portfolio site. This module
 * turns a committed snapshot into a deterministic, display-oriented record so
 * the site never reads GitHub, never hand-edits a dossier, and can diff two
 * exports byte-for-byte. The schema is versioned: `loom/site@1` may gain
 * optional fields, but existing fields keep their meaning. A breaking change
 * gets a new `@2` and a migration note.
 */
import { digestOf } from "./digest.ts";
import { resolveRepoAlias } from "./diff.ts";
import { canonicalRepoKey, resolveOwnerAlias } from "./config.ts";
import { byCodeUnit } from "./snapshot.ts";
import type {
  CommitSnapshot,
  HeadSnapshot,
  MergedPullRequestSnapshot,
  ReleaseSnapshot,
  RepoSnapshot,
  Snapshot,
  SnapshotError,
} from "./types.ts";

export const SITE_SCHEMA = "loom/site@1";

export type SiteRelease = {
  tag: string;
  name: string | null;
  publishedAt: string | null;
  prerelease: boolean;
  url: string | null;
};

export type SiteHead = {
  sha: string;
  shortSha: string;
  message: string;
  author: string | null;
  committedAt: string | null;
  url: string;
};

export type SiteReadme = {
  path: string;
  sha: string;
  size: number;
  htmlUrl: string | null;
  downloadUrl: string | null;
  excerpt: string | null;
  /** Clean markdown, present only when rendered README collection is on. */
  markdown?: string;
  /** Sanitized HTML, present only when rendered README collection is on. */
  html?: string;
  /** Heading outline in document order, when rendered collection is on. */
  headings?: { level: number; text: string }[];
  /** Bounded plain-text summary, when rendered collection is on. */
  summary?: string | null;
};

export type SiteCommit = {
  sha: string;
  shortSha: string;
  message: string;
  author: string | null;
  date: string | null;
  url: string;
};

export type SitePullRequest = {
  number: number;
  title: string;
  mergedAt: string | null;
  url: string | null;
};

export type SiteBranch = {
  name: string;
  sha: string;
  shortSha: string;
  protected: boolean;
  default: boolean;
};

export type SiteComment = {
  id: number | string;
  body: string;
  author: string | null;
  createdAt: string | null;
  url: string | null;
};

export type SiteWorkflow = {
  id: number | string;
  name: string;
  path: string;
  state: string;
};

export type SiteCi = {
  workflow: string | null;
  runId: number | string;
  status: string | null;
  conclusion: string | null;
  branch: string | null;
  sha: string | null;
  shortSha: string | null;
  url: string | null;
  updatedAt: string | null;
};

export type SiteProject = {
  /** Stable key: `owner/name` lowercased. */
  id: string;
  /** URL-safe leaf name, `owner` + `name` fields. */
  slug: string;
  owner: string;
  name: string;
  fullName: string;
  description: string | null;
  homepage: string | null;
  topics: string[];
  language: string | null;
  /** Sorted by bytes descending, then name, so the site needs no ordering logic. */
  languages: { name: string; bytes: number }[];
  license: string | null;
  stars: number;
  forks: number;
  watchers: number;
  openIssues: number;
  archived: boolean;
  fork: boolean;
  defaultBranch: string;
  htmlUrl: string;
  createdAt: string | null;
  updatedAt: string | null;
  pushedAt: string | null;
  /** Newest non-draft release, or null. */
  release: SiteRelease | null;
  /** Every exported release, newest first. */
  releases: SiteRelease[];
  head: SiteHead | null;
  /** Present only when the snapshot collected README state. */
  readme?: SiteReadme | null;
  /** Present only when the snapshot collected branches. */
  branches?: SiteBranch[];
  /** Present only when the snapshot collected commit comments. */
  commitComments?: SiteComment[];
  /** Present only when the snapshot collected issue/PR comments. */
  issueComments?: SiteComment[];
  /** Present only when the snapshot collected workflow definitions. */
  workflows?: SiteWorkflow[];
  /** Latest CI run on the default branch, when collected. */
  ci?: SiteCi | null;
  /** Recent commits on the default branch, newest first, when collected. */
  recentCommits?: SiteCommit[];
  /** Latest merged pull requests, newest merged first, when collected. */
  latestMergedPullRequests?: SitePullRequest[];
  /** Number of open pull requests, when PR signals are collected. */
  openPullRequestCount?: number;
  /**
   * Latest CI conclusion on the default branch (`success`, `failure`, ...),
   * `null` when no run exists. Present only when PR signals are collected.
   */
  defaultBranchCiConclusion?: string | null;
};

export type SiteRecord = {
  schema: typeof SITE_SCHEMA;
  /** Content address of the snapshot this record was derived from. */
  snapshot: string;
  /** False when some configured repository had no data (partial failure). */
  complete: boolean;
  /** Stable ordering by project id. */
  projects: SiteProject[];
  /** Old repository id -> current id, resolved through alias chains. */
  aliases: { from: string; to: string }[];
  /** Old owner login -> current login, applied before repository aliases. */
  ownerAliases: { from: string; to: string }[];
  /** Errors are metadata, never rendered as projects. */
  errors: SnapshotError[];
};

export type SiteRecordOptions = {
  /** Config alias table, so a renamed project keeps a stable consumer mapping. */
  aliases?: Record<string, string>;
  /** Owner alias table, so an account rename canonicalises every project. */
  ownerAliases?: Record<string, string>;
};

function splitName(fullName: string): { owner: string; name: string } {
  const slash = fullName.indexOf("/");
  if (slash === -1) return { owner: "", name: fullName };
  return { owner: fullName.slice(0, slash), name: fullName.slice(slash + 1) };
}

function rewriteOwnerInUrl(url: string | null, ownerAliases: Record<string, string>): string | null {
  if (url === null) return null;
  let out = url;
  for (const [from, to] of Object.entries(ownerAliases)) {
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`/${escaped}/`, "gi"), `/${to}/`);
  }
  return out;
}

function siteRelease(release: ReleaseSnapshot, ownerAliases: Record<string, string>): SiteRelease {
  return {
    tag: release.tag,
    name: release.name,
    publishedAt: release.publishedAt,
    prerelease: release.prerelease,
    url: rewriteOwnerInUrl(release.url, ownerAliases),
  };
}

function siteHead(head: HeadSnapshot, ownerAliases: Record<string, string>): SiteHead {
  return {
    sha: head.sha,
    shortSha: head.sha.slice(0, 12),
    message: head.message,
    author: head.author,
    committedAt: head.committedAt,
    url: rewriteOwnerInUrl(head.url, ownerAliases) ?? "",
  };
}

function languagesOf(repo: RepoSnapshot): { name: string; bytes: number }[] {
  return Object.entries(repo.languages)
    .map(([name, bytes]) => ({ name, bytes }))
    .sort((a, b) => b.bytes - a.bytes || byCodeUnit(a.name, b.name));
}

function siteBranches(repo: RepoSnapshot): SiteBranch[] {
  return (repo.branches ?? [])
    .map((branch) => ({
      name: branch.name,
      sha: branch.sha,
      shortSha: branch.sha.slice(0, 12),
      protected: branch.protected,
      default: branch.default,
    }))
    .sort((a, b) => Number(b.default) - Number(a.default) || byCodeUnit(a.name, b.name));
}

function siteComments(
  comments: readonly { id: number | string; body: string; author: string | null; createdAt: string | null; url: string | null }[],
): SiteComment[] {
  return comments
    .map((comment) => ({
      id: comment.id,
      body: comment.body,
      author: comment.author,
      createdAt: comment.createdAt,
      url: comment.url,
    }))
    .sort((a, b) => byCodeUnit(b.createdAt ?? "", a.createdAt ?? "") || byCodeUnit(String(a.id), String(b.id)));
}

function siteCommit(commit: CommitSnapshot, ownerAliases: Record<string, string>): SiteCommit {
  return {
    sha: commit.sha,
    shortSha: commit.sha.slice(0, 12),
    message: commit.message,
    author: commit.author,
    date: commit.date,
    url: rewriteOwnerInUrl(commit.url, ownerAliases) ?? "",
  };
}

function siteCommits(repo: RepoSnapshot, ownerAliases: Record<string, string>): SiteCommit[] {
  return (repo.recentCommits ?? [])
    .map((commit) => siteCommit(commit, ownerAliases))
    .sort(
      (a, b) =>
        byCodeUnit(b.date ?? "", a.date ?? "") || byCodeUnit(a.sha, b.sha),
    );
}

function sitePullRequest(pr: MergedPullRequestSnapshot, ownerAliases: Record<string, string>): SitePullRequest {
  return {
    number: pr.number,
    title: pr.title,
    mergedAt: pr.mergedAt,
    url: rewriteOwnerInUrl(pr.url, ownerAliases),
  };
}

function sitePullRequests(repo: RepoSnapshot, ownerAliases: Record<string, string>): SitePullRequest[] {
  return (repo.pullRequests?.latestMerged ?? [])
    .map((pr) => sitePullRequest(pr, ownerAliases))
    .sort((a, b) => byCodeUnit(b.mergedAt ?? "", a.mergedAt ?? "") || b.number - a.number);
}

function siteCi(repo: RepoSnapshot): SiteCi | null {
  if (!repo.ci) return null;
  return {
    workflow: repo.ci.workflow,
    runId: repo.ci.runId,
    status: repo.ci.status,
    conclusion: repo.ci.conclusion,
    branch: repo.ci.branch,
    sha: repo.ci.sha,
    shortSha: repo.ci.sha === null ? null : repo.ci.sha.slice(0, 12),
    url: repo.ci.url,
    updatedAt: repo.ci.updatedAt,
  };
}

export function siteProject(repo: RepoSnapshot, ownerAliases: Record<string, string> = {}): SiteProject {
  const split = splitName(repo.fullName);
  const owner = resolveOwnerAlias(split.owner, ownerAliases);
  const fullName = owner === split.owner ? repo.fullName : `${owner}/${split.name}`;
  const htmlUrl =
    rewriteOwnerInUrl(repo.htmlUrl, ownerAliases) ?? `https://github.com/${fullName}`;
  const releases = repo.releases.map((release) => siteRelease(release, ownerAliases));
  return {
    id: `${owner}/${split.name}`.toLowerCase(),
    slug: split.name.toLowerCase(),
    owner,
    name: split.name,
    fullName,
    description: repo.description,
    homepage: repo.homepage,
    topics: [...repo.topics],
    language: repo.language,
    languages: languagesOf(repo),
    license: repo.license,
    stars: repo.stars,
    forks: repo.forks,
    watchers: repo.watchers,
    openIssues: repo.openIssues,
    archived: repo.archived,
    fork: repo.fork,
    defaultBranch: repo.defaultBranch,
    htmlUrl,
    createdAt: repo.createdAt,
    updatedAt: repo.updatedAt,
    pushedAt: repo.pushedAt,
    release: releases[0] ?? null,
    releases,
    head: repo.head === null ? null : siteHead(repo.head, ownerAliases),
    ...(repo.readme !== undefined
      ? {
          readme:
            repo.readme === null
              ? null
              : {
                  path: repo.readme.path,
                  sha: repo.readme.sha,
                  size: repo.readme.size,
                  htmlUrl: repo.readme.htmlUrl,
                  downloadUrl: repo.readme.downloadUrl,
                  excerpt: repo.readme.excerpt,
                  ...(repo.readme.markdown !== undefined
                    ? {
                        markdown: repo.readme.markdown,
                        html: repo.readme.html,
                        headings: (repo.readme.headings ?? []).map((heading) => ({
                          level: heading.level,
                          text: heading.text,
                        })),
                        summary: repo.readme.summary ?? null,
                      }
                    : {}),
                },
        }
      : {}),
    ...(repo.branches ? { branches: siteBranches(repo) } : {}),
    ...(repo.commitComments ? { commitComments: siteComments(repo.commitComments) } : {}),
    ...(repo.issueComments ? { issueComments: siteComments(repo.issueComments) } : {}),
    ...(repo.workflows
      ? {
          workflows: [...repo.workflows]
            .map((workflow) => ({
              id: workflow.id,
              name: workflow.name,
              path: workflow.path,
              state: workflow.state,
            }))
            .sort((a, b) => byCodeUnit(String(a.id), String(b.id))),
        }
      : {}),
    ...(repo.ci !== undefined ? { ci: siteCi(repo) } : {}),
    ...(repo.recentCommits ? { recentCommits: siteCommits(repo, ownerAliases) } : {}),
    ...(repo.pullRequests
      ? {
          latestMergedPullRequests: sitePullRequests(repo, ownerAliases),
          openPullRequestCount: repo.pullRequests.openCount,
        }
      : {}),
    ...(repo.pullRequests !== undefined
      ? { defaultBranchCiConclusion: repo.ci?.conclusion ?? null }
      : {}),
  };
}

/** Build the site record. No timestamps of its own: same snapshot, same bytes. */
export function buildSiteRecord(snapshot: Snapshot, options: SiteRecordOptions = {}): SiteRecord {
  const ownerAliases = options.ownerAliases ?? {};
  const repoAliases = options.aliases ?? {};
  const projects = snapshot.payload.repos
    .map((repo) => siteProject(repo, ownerAliases))
    .sort((a, b) => byCodeUnit(a.id, b.id));
  const errors = [...snapshot.payload.errors].sort(
    (a, b) => byCodeUnit(a.repo, b.repo) || byCodeUnit(a.code, b.code),
  );
  const ownerAliasList = Object.keys(ownerAliases)
    .map((from) => ({
      from: from.toLowerCase(),
      to: resolveOwnerAlias(from, ownerAliases).toLowerCase(),
    }))
    .filter((entry) => entry.from !== entry.to)
    .sort((a, b) => byCodeUnit(a.from, b.from));
  const aliases = Object.keys(repoAliases)
    .map((from) => ({
      from: canonicalRepoKey(from, ownerAliases),
      to: resolveRepoAlias(from, repoAliases, ownerAliases),
    }))
    .filter((entry) => entry.from !== entry.to)
    .sort((a, b) => byCodeUnit(a.from, b.from));
  return {
    schema: SITE_SCHEMA,
    snapshot: snapshot.id,
    complete: errors.every((error) => error.retained === true),
    projects,
    aliases,
    ownerAliases: ownerAliasList,
    errors,
  };
}

/** Content address of the record, useful as a cache key or deploy dedupe token. */
export function siteDigest(record: SiteRecord): string {
  return digestOf(record);
}
