/**
 * The site-consumer contract.
 *
 * Loom is the sole source of project data for the Negative site. This module
 * turns a committed snapshot into a deterministic, display-oriented record so
 * the site never reads GitHub, never hand-edits a dossier, and can diff two
 * exports byte-for-byte. The schema is versioned: `loom/site@1` may gain
 * optional fields, but existing fields keep their meaning. A breaking change
 * gets a new `@2` and a migration note.
 */
import { digestOf } from "./digest.ts";
import { resolveRepoAlias } from "./diff.ts";
import { byCodeUnit } from "./snapshot.ts";
import type { HeadSnapshot, ReleaseSnapshot, RepoSnapshot, Snapshot, SnapshotError } from "./types.ts";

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
  /** Errors are metadata, never rendered as projects. */
  errors: SnapshotError[];
};

export type SiteRecordOptions = {
  /** Config alias table, so a renamed project keeps a stable consumer mapping. */
  aliases?: Record<string, string>;
};

function splitName(fullName: string): { owner: string; name: string } {
  const slash = fullName.indexOf("/");
  if (slash === -1) return { owner: "", name: fullName };
  return { owner: fullName.slice(0, slash), name: fullName.slice(slash + 1) };
}

function siteRelease(release: ReleaseSnapshot): SiteRelease {
  return {
    tag: release.tag,
    name: release.name,
    publishedAt: release.publishedAt,
    prerelease: release.prerelease,
    url: release.url,
  };
}

function siteHead(head: HeadSnapshot): SiteHead {
  return {
    sha: head.sha,
    shortSha: head.sha.slice(0, 12),
    message: head.message,
    author: head.author,
    committedAt: head.committedAt,
    url: head.url,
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

export function siteProject(repo: RepoSnapshot): SiteProject {
  const { owner, name } = splitName(repo.fullName);
  const releases = repo.releases.map(siteRelease);
  return {
    id: repo.id.toLowerCase(),
    slug: name.toLowerCase(),
    owner,
    name,
    fullName: repo.fullName,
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
    htmlUrl: repo.htmlUrl,
    createdAt: repo.createdAt,
    updatedAt: repo.updatedAt,
    pushedAt: repo.pushedAt,
    release: releases[0] ?? null,
    releases,
    head: repo.head === null ? null : siteHead(repo.head),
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
  };
}

/** Build the site record. No timestamps of its own: same snapshot, same bytes. */
export function buildSiteRecord(snapshot: Snapshot, options: SiteRecordOptions = {}): SiteRecord {
  const projects = snapshot.payload.repos.map(siteProject).sort((a, b) => byCodeUnit(a.id, b.id));
  const errors = [...snapshot.payload.errors].sort(
    (a, b) => byCodeUnit(a.repo, b.repo) || byCodeUnit(a.code, b.code),
  );
  const aliases = Object.keys(options.aliases ?? {})
    .map((from) => ({ from: from.toLowerCase(), to: resolveRepoAlias(from, options.aliases ?? {}) }))
    .filter((entry) => entry.from !== entry.to)
    .sort((a, b) => byCodeUnit(a.from, b.from));
  return {
    schema: SITE_SCHEMA,
    snapshot: snapshot.id,
    complete: errors.every((error) => error.retained === true),
    projects,
    aliases,
    errors,
  };
}

/** Content address of the record, useful as a cache key or deploy dedupe token. */
export function siteDigest(record: SiteRecord): string {
  return digestOf(record);
}
