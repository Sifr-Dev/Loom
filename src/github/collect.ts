import { assertRepoRequest, assertPublicRepo } from "./guard.ts";
import type { GitHubClient } from "./client.ts";
import type { HeadSnapshot, ReleaseSnapshot, RepoSnapshot, SnapshotError, SnapshotPayload } from "../types.ts";
import { LoomError, describeError } from "../errors.ts";
import { SNAPSHOT_SCHEMA } from "../types.ts";

export type CollectOptions = {
  client: GitHubClient;
  repos: readonly string[];
  /** Releases per repository; zero disables the releases endpoint. */
  releases?: number;
  includeLatestCommit?: boolean;
  /** Keep going when a repository fails, recording the failure in `errors`. */
  tolerateErrors?: boolean;
  logger?: (message: string, detail?: Record<string, unknown>) => void;
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown, fallback: string | null = null): string | null {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function flag(value: unknown): boolean {
  return value === true;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function languageMap(value: unknown): Record<string, number> {
  const raw = record(value) ?? {};
  const out: Record<string, number> = {};
  for (const [name, bytes] of Object.entries(raw)) {
    if (typeof bytes === "number" && Number.isFinite(bytes) && bytes >= 0) out[name] = bytes;
  }
  return out;
}

function parseRelease(value: unknown): ReleaseSnapshot | null {
  const raw = record(value);
  if (!raw) return null;
  const tag = text(raw["tag_name"]);
  if (!tag) return null;
  const id = typeof raw["id"] === "number" ? raw["id"] : tag;
  return {
    id,
    tag,
    name: text(raw["name"]),
    publishedAt: text(raw["published_at"] ?? raw["created_at"]),
    prerelease: flag(raw["prerelease"]),
    draft: flag(raw["draft"]),
    url: text(raw["html_url"]),
  };
}

function parseHead(value: unknown): HeadSnapshot | null {
  const raw = record(value);
  if (!raw) return null;
  const sha = text(raw["sha"]);
  if (!sha) return null;
  const commit = record(raw["commit"]) ?? {};
  const author = record(commit["author"]) ?? {};
  return {
    sha,
    message: text(commit["message"]) ?? "",
    author: text(author["name"]),
    committedAt: text(author["date"]),
    url: text(raw["html_url"]) ?? "",
  };
}

async function collectRepo(options: CollectOptions, requested: string): Promise<RepoSnapshot> {
  const { client } = options;
  const metaResponse = await client.get<unknown>(`/repos/${requested}`);
  if (metaResponse.status !== 200 && metaResponse.body === null) {
    throw new LoomError("github_error", `no repository metadata for ${requested}`, { repo: requested });
  }
  const meta = record(metaResponse.body);
  if (!meta) {
    throw new LoomError("github_error", `repository metadata for ${requested} is not an object`, {
      repo: requested,
    });
  }
  const identity = assertPublicRepo(requested, meta);
  const defaultBranch = text(meta["default_branch"], "main") ?? "main";

  const languagesResponse = await client.get<unknown>(`/repos/${requested}/languages`);
  const languages = languageMap(languagesResponse.body);

  const releases: ReleaseSnapshot[] = [];
  const wanted = Math.max(0, Math.min(100, options.releases ?? 0));
  if (wanted > 0) {
    const response = await client.get<unknown>(`/repos/${requested}/releases?per_page=${wanted}`);
    for (const entry of list(response.body)) {
      const release = parseRelease(entry);
      if (release && !release.draft) releases.push(release);
    }
    releases.sort((a, b) => {
      const left = a.publishedAt ?? "";
      const right = b.publishedAt ?? "";
      if (left !== right) return left > right ? -1 : 1;
      return a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0;
    });
    releases.splice(wanted);
  }

  let head: HeadSnapshot | null = null;
  if (options.includeLatestCommit !== false) {
    const response = await client.get<unknown>(
      `/repos/${requested}/commits?per_page=1&sha=${encodeURIComponent(defaultBranch)}`,
    );
    head = parseHead(list(response.body)[0]);
  }

  const licenseRecord = record(meta["license"]);
  return {
    id: identity.fullName.toLowerCase(),
    fullName: identity.fullName,
    description: text(meta["description"]),
    homepage: text(meta["homepage"]),
    topics: list(meta["topics"]).filter((topic): topic is string => typeof topic === "string"),
    language: text(meta["language"]),
    languages,
    license: licenseRecord ? text(licenseRecord["spdx_id"]) : null,
    stars: count(meta["stargazers_count"]),
    forks: count(meta["forks_count"]),
    watchers: count(meta["subscribers_count"] ?? meta["watchers_count"]),
    openIssues: count(meta["open_issues_count"]),
    archived: flag(meta["archived"]),
    fork: flag(meta["fork"]),
    defaultBranch,
    createdAt: text(meta["created_at"]),
    updatedAt: text(meta["updated_at"]),
    pushedAt: text(meta["pushed_at"]),
    htmlUrl: text(meta["html_url"]) ?? `https://github.com/${identity.fullName}`,
    visibility: "public",
    releases,
    head,
  };
}

/** Read public GitHub state for every configured repository into one payload. */
export async function collectSnapshot(options: CollectOptions): Promise<SnapshotPayload> {
  const repos: RepoSnapshot[] = [];
  const errors: SnapshotError[] = [];
  const requests = options.repos.map((repo) => assertRepoRequest(repo));

  for (const repo of requests) {
    try {
      repos.push(await collectRepo(options, repo));
    } catch (error) {
      const failure = describeError(error);
      if (!options.tolerateErrors) throw error;
      errors.push({ repo: repo.toLowerCase(), code: failure.code, message: failure.message });
      options.logger?.("repo failed; recorded and skipped", { repo, code: failure.code });
    }
  }

  return {
    schema: SNAPSHOT_SCHEMA,
    source: {
      kind: "github",
      api: options.client.baseUrl,
      repos: requests,
      releases: options.releases ?? 0,
      includeLatestCommit: options.includeLatestCommit !== false,
    },
    repos,
    errors,
  };
}
