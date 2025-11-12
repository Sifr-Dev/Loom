import { assertRepoRequest, assertPublicRepo } from "./guard.ts";
import type { GitHubClient } from "./client.ts";
import type {
  HeadSnapshot,
  ReleaseSnapshot,
  RepoSnapshot,
  SnapshotError,
  SnapshotPayload,
  SnapshotSource,
} from "../types.ts";
import { LoomError, describeError } from "../errors.ts";
import { SNAPSHOT_SCHEMA } from "../types.ts";
import { CancelledError, mapLimitSettled } from "../concurrency.ts";

export type CollectOptions = {
  client: GitHubClient;
  repos: readonly string[];
  /** Releases per repository; zero disables the releases endpoint. */
  releases?: number;
  includeLatestCommit?: boolean;
  /** Keep going when a repository fails, recording the failure in `errors`. */
  tolerateErrors?: boolean;
  /** Previous payload, used to retain a good copy when a fetch fails. */
  previous?: SnapshotPayload | null;
  /** Maximum repository fan-out. GitHub limits are per token, not per socket. */
  concurrency?: number;
  signal?: AbortSignal;
  /** Provenance for owner discovery, when it contributed to `repos`. */
  discovery?: SnapshotSource["discovery"];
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
  if (metaResponse.body === null) {
    throw new LoomError("github_error", `no repository metadata for ${requested}`, { repo: requested });
  }
  const meta = record(metaResponse.body);
  if (!meta) {
    throw new LoomError("github_error", `repository metadata for ${requested} is not an object`, {
      repo: requested,
    });
  }
  const identity = assertPublicRepo(requested, meta);
  // The default branch is authoritative. A repository that uses `master` must
  // not silently miss head updates just because the config lists `main`.
  const defaultBranch = text(meta["default_branch"], "main") ?? "main";

  const languagesResponse = await client.get<unknown>(`/repos/${requested}/languages`);
  const languages = languageMap(languagesResponse.body);

  const releases: ReleaseSnapshot[] = [];
  const wanted = Math.max(0, Math.min(100, options.releases ?? 0));
  if (wanted > 0) {
    const response = await client.getAll<unknown>(`/repos/${requested}/releases?per_page=${wanted}`);
    for (const entry of response.items) {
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

/**
 * Read public GitHub state for every configured repository into one payload.
 *
 * Failure is per repository. With tolerance enabled, a failed repository is
 * either carried forward from the previous good payload (so a transient 502 is
 * never mistaken for a deletion) or reported as missing. Without a previous
 * copy the error is recorded and the repository is omitted; the pipeline sees
 * no diff and therefore commits and deploys nothing.
 */
export async function collectSnapshot(options: CollectOptions): Promise<SnapshotPayload> {
  const requests = options.repos.map((repo) => assertRepoRequest(repo));
  const previous = new Map<string, RepoSnapshot>();
  for (const repo of options.previous?.repos ?? []) previous.set(repo.id.toLowerCase(), repo);

  const settled = await mapLimitSettled(
    requests,
    options.concurrency ?? 4,
    (repo) => collectRepo(options, repo),
    options.signal,
  ).catch((error: unknown) => {
    if (error instanceof CancelledError) {
      throw new LoomError("cancelled", "repository collection cancelled", { cancelled: true });
    }
    throw error;
  });

  const repos: RepoSnapshot[] = [];
  const errors: SnapshotError[] = [];
  let hardFailure: LoomError | null = null;

  settled.forEach((result, index) => {
    const requested = requests[index] as string;
    const key = requested.toLowerCase();
    if (result.ok) {
      repos.push(result.value);
      return;
    }
    const failure = describeError(result.error);
    if (!options.tolerateErrors) {
      hardFailure ??=
        result.error instanceof LoomError ? result.error : new LoomError("github_error", failure.message);
      return;
    }
    const retained = previous.get(key);
    if (retained) repos.push(structuredClone(retained));
    errors.push({
      repo: key,
      code: failure.code,
      message: failure.message,
      ...(retained ? { retained: true } : {}),
    });
    options.logger?.("repo failed; recorded", {
      repo: requested,
      code: failure.code,
      retained: Boolean(retained),
    });
  });

  if (hardFailure) throw hardFailure;

  // Keep the declared order so `source.repos` stays a function of config, not
  // of which request happened to finish first.
  return {
    schema: SNAPSHOT_SCHEMA,
    source: {
      kind: "github",
      api: options.client.baseUrl,
      repos: requests,
      releases: options.releases ?? 0,
      includeLatestCommit: options.includeLatestCommit !== false,
      ...(options.discovery ? { discovery: options.discovery } : {}),
    },
    repos,
    errors,
  };
}
