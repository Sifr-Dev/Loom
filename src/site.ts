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
