import { assertRepoRequest, assertPublicRepo } from "./guard.ts";
import { decodeBase64 } from "../base64.ts";
import type { GitHubClient } from "./client.ts";
import { renderReadme } from "../readme-render.ts";
import type {
  BranchSnapshot,
  CiSnapshot,
  CommitCommentSnapshot,
  CommitSnapshot,
  HeadSnapshot,
  IssueCommentSnapshot,
  MergedPullRequestSnapshot,
  PullRequestSnapshot,
  ReadmeSnapshot,
  ReleaseSnapshot,
  RepoSnapshot,
  SnapshotError,
  SnapshotPayload,
  SnapshotSource,
  WorkflowSnapshot,
} from "../types.ts";
import type { CollectConfig } from "../config.ts";
import { canonicalRepoDisplay, repoKey, splitRepoName } from "../config.ts";
import { LoomError, describeError } from "../errors.ts";
import { SNAPSHOT_SCHEMA } from "../types.ts";
import { CancelledError, mapLimitSettled } from "../concurrency.ts";

export type CollectOptions = {
  client: GitHubClient;
  repos: readonly string[];
  /** Releases per repository; zero disables the releases endpoint. */
  releases?: number;
  includeLatestCommit?: boolean;
  /** Opt-in enrichment sources; every list is bounded by its limit. */
  collect?: CollectConfig;
  /** Old owner login -> current login, applied before any request. */
  ownerAliases?: Record<string, string>;
  /** Authenticated login when `discovery.owners` contained `me`. */
  identity?: string | null;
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

/** Fetch a resource that may legitimately be absent (no README, no issues). */
async function optional<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof LoomError && (error.detail["status"] === 404 || error.detail["status"] === 410)) {
      return null;
    }
    throw error;
  }
}

function parseReadme(
  value: unknown,
  excerptChars: number,
  rendered: boolean,
  context: { fullName: string; defaultBranch: string },
): ReadmeSnapshot | null {
  const raw = record(value);
  if (!raw) return null;
  const path = text(raw["path"]) ?? text(raw["name"]);
  const sha = text(raw["sha"]);
  if (!path || !sha) return null;
  const encoding = text(raw["encoding"]);
  let excerpt: string | null = null;
  let renderedFields: Pick<ReadmeSnapshot, "markdown" | "html" | "headings" | "summary"> = {};
  const content = text(raw["content"]);
  if (content && rendered) {
    try {
      const decoded = decodeBase64(content);
      const slash = path.lastIndexOf("/");
      const dir = slash === -1 ? "" : path.slice(0, slash + 1);
      const base = dir.length > 0 ? `${context.fullName}/${dir}` : context.fullName;
      const renderedReadme = renderReadme(decoded, {
        linkBaseUrl: `https://github.com/${base}/blob/${context.defaultBranch}/`,
        imageBaseUrl: `https://raw.githubusercontent.com/${base}/${context.defaultBranch}/`,
      });
      renderedFields = renderedReadme;
      if (excerptChars > 0) {
        excerpt = decoded.slice(0, excerptChars).replace(/\s+$/u, "");
        if (excerpt.length === 0) excerpt = null;
      }
    } catch {
      excerpt = null;
      renderedFields = {};
    }
  } else if (content && excerptChars > 0) {
    // Decode only as much as the excerpt needs: base64 is ~4/3 of the raw size.
    const encodedSlice = content.slice(0, Math.ceil((excerptChars * 4) / 3) + 8);
    try {
      const decoded = decodeBase64(encodedSlice);
      excerpt = decoded.slice(0, excerptChars).replace(/\s+$/u, "");
      if (excerpt.length === 0) excerpt = null;
    } catch {
      excerpt = null;
    }
  }
  return {
    path,
    sha,
    size: count(raw["size"]),
    encoding,
    htmlUrl: text(raw["html_url"]),
    downloadUrl: text(raw["download_url"]),
    excerpt,
    ...renderedFields,
  };
}

function parseCommit(value: unknown): CommitSnapshot | null {
  const raw = record(value);
  if (!raw) return null;
  const sha = text(raw["sha"]);
  if (!sha) return null;
  const commit = record(raw["commit"]) ?? {};
  const author = record(commit["author"]) ?? {};
  const user = record(raw["author"]) ?? {};
  return {
    sha,
    message: text(commit["message"]) ?? "",
    author: text(author["name"]) ?? text(user["login"]),
    date: text(author["date"]),
    url: text(raw["html_url"]) ?? "",
  };
}

function compareCommits(a: CommitSnapshot, b: CommitSnapshot): number {
  const left = a.date ?? "";
  const right = b.date ?? "";
  if (left !== right) return left > right ? -1 : 1;
  return a.sha < b.sha ? -1 : a.sha > b.sha ? 1 : 0;
}

function parseMergedPullRequest(value: unknown): MergedPullRequestSnapshot | null {
  const raw = record(value);
  if (!raw) return null;
  const number = raw["number"];
  const mergedAt = text(raw["merged_at"]);
  if (typeof number !== "number" || !Number.isInteger(number) || mergedAt === null) return null;
  return {
    number,
    title: text(raw["title"]) ?? "",
    mergedAt,
    url: text(raw["html_url"]),
  };
}

function compareMergedPullRequests(a: MergedPullRequestSnapshot, b: MergedPullRequestSnapshot): number {
  const left = a.mergedAt ?? "";
  const right = b.mergedAt ?? "";
  if (left !== right) return left > right ? -1 : 1;
  return b.number - a.number;
}

function parseBranch(value: unknown, defaultBranch: string): BranchSnapshot | null {
  const raw = record(value);
  if (!raw) return null;
  const name = text(raw["name"]);
  const commit = record(raw["commit"]) ?? {};
  const sha = text(commit["sha"]);
  if (!name || !sha) return null;
  return { name, sha, protected: flag(raw["protected"]), default: name === defaultBranch };
}

function parseCommitComment(value: unknown): CommitCommentSnapshot | null {
  const raw = record(value);
  if (!raw) return null;
  const id = typeof raw["id"] === "number" || typeof raw["id"] === "string" ? raw["id"] : null;
  if (id === null) return null;
  const user = record(raw["user"]) ?? {};
  return {
    id,
    body: text(raw["body"]) ?? "",
    author: text(user["login"]),
    createdAt: text(raw["created_at"]),
    url: text(raw["html_url"]),
    commitSha: text(raw["commit_id"]),
  };
}

function parseIssueComment(value: unknown): IssueCommentSnapshot | null {
  const raw = record(value);
  if (!raw) return null;
  const id = typeof raw["id"] === "number" || typeof raw["id"] === "string" ? raw["id"] : null;
  if (id === null) return null;
  const user = record(raw["user"]) ?? {};
  const issueUrl = text(raw["issue_url"]);
  const issueNumber = issueUrl === null ? null : Number.parseInt(issueUrl.slice(issueUrl.lastIndexOf("/") + 1), 10);
  return {
    id,
    body: text(raw["body"]) ?? "",
    author: text(user["login"]),
    createdAt: text(raw["created_at"]),
    url: text(raw["html_url"]),
    issueNumber: Number.isFinite(issueNumber) ? issueNumber : null,
  };
}

function parseWorkflow(value: unknown): WorkflowSnapshot | null {
  const raw = record(value);
  if (!raw) return null;
  const id = typeof raw["id"] === "number" || typeof raw["id"] === "string" ? raw["id"] : null;
  const name = text(raw["name"]);
  const path = text(raw["path"]);
  if (id === null || !name || !path) return null;
  return { id, name, path, state: text(raw["state"]) ?? "unknown" };
}

function parseCi(value: unknown): CiSnapshot | null {
  const raw = record(value);
  if (!raw) return null;
  const id = typeof raw["id"] === "number" || typeof raw["id"] === "string" ? raw["id"] : null;
  if (id === null) return null;
  return {
    workflow: text(raw["name"]),
    runId: id,
    status: text(raw["status"]),
    conclusion: text(raw["conclusion"]),
    branch: text(raw["head_branch"]),
    sha: text(raw["head_sha"]),
    url: text(raw["html_url"]),
    updatedAt: text(raw["updated_at"]),
  };
}

async function collectRepo(options: CollectOptions, requested: string): Promise<RepoSnapshot> {
  const { client } = options;
  const ownerAliases = options.ownerAliases ?? {};
  // Canonicalise the owner before the request so an old login never reaches a
  // 404/redirect in the first place, and the canonical login is what we store.
  const target = canonicalRepoDisplay(requested, ownerAliases);
  const metaResponse = await client.get<unknown>(`/repos/${target}`);
  if (metaResponse.body === null) {
    throw new LoomError("github_error", `no repository metadata for ${target}`, { repo: target });
  }
  const meta = record(metaResponse.body);
  if (!meta) {
    throw new LoomError("github_error", `repository metadata for ${target} is not an object`, {
      repo: target,
    });
  }
  const identity = assertPublicRepo(target, meta);
  const fullName = canonicalRepoDisplay(identity.fullName, ownerAliases);
  // The default branch is authoritative. A repository that uses `master` must
  // not silently miss head updates just because the config lists `main`.
  const defaultBranch = text(meta["default_branch"], "main") ?? "main";

  const languagesResponse = await client.get<unknown>(`/repos/${fullName}/languages`);
  const languages = languageMap(languagesResponse.body);

  const releases: ReleaseSnapshot[] = [];
  const wanted = Math.max(0, Math.min(100, options.releases ?? 0));
  if (wanted > 0) {
    const response = await client.getAll<unknown>(`/repos/${fullName}/releases?per_page=${wanted}`);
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
      `/repos/${fullName}/commits?per_page=1&sha=${encodeURIComponent(defaultBranch)}`,
    );
    head = parseHead(list(response.body)[0]);
  }

  // Opt-in, bounded enrichment. Only present keys are emitted so a snapshot
  // produced with the defaults is byte-identical to the pre-SDK shape.
  const collect = options.collect;
  const extra: Pick<
    RepoSnapshot,
    | "readme"
    | "branches"
    | "commitComments"
    | "issueComments"
    | "workflows"
    | "ci"
    | "recentCommits"
    | "pullRequests"
  > = {};

  if (collect?.readme || collect?.readmeRendered) {
    const response = await optional(() => client.get<unknown>(`/repos/${fullName}/readme`));
    extra.readme = response?.body
      ? parseReadme(response.body, collect?.readme ? collect.readmeExcerptChars : 0, collect?.readmeRendered === true, {
          fullName,
          defaultBranch,
        })
      : null;
  }

  if (collect?.commits && collect.commitLimit > 0) {
    const response = await optional(() =>
      client.get<unknown>(
        `/repos/${fullName}/commits?per_page=${collect.commitLimit}&sha=${encodeURIComponent(defaultBranch)}`,
      ),
    );
    extra.recentCommits = list(response?.body)
      .map(parseCommit)
      .filter((commit): commit is CommitSnapshot => commit !== null)
      .sort(compareCommits)
      .slice(0, collect.commitLimit);
  }

  if (collect?.branches) {
    const response = await optional(() =>
      client.get<unknown>(`/repos/${fullName}/branches?per_page=${collect.branchLimit}`),
    );
    const branches: BranchSnapshot[] = [];
    for (const entry of list(response?.body)) {
      const branch = parseBranch(entry, defaultBranch);
      if (branch) branches.push(branch);
    }
    // Opted-in branches can sit beyond the first page; fetch each bounded
    // request individually so a branch is never silently missing.
    for (const name of collect.extraBranches) {
      if (branches.length >= collect.branchLimit) break;
      if (branches.some((branch) => branch.name === name)) continue;
      const one = await optional(() =>
        client.get<unknown>(`/repos/${fullName}/branches/${encodeURIComponent(name)}`),
      );
      const branch = one?.body ? parseBranch(one.body, defaultBranch) : null;
      if (branch) branches.push(branch);
    }
    if (!branches.some((branch) => branch.default) && branches.length < collect.branchLimit) {
      const one = await optional(() =>
        client.get<unknown>(`/repos/${fullName}/branches/${encodeURIComponent(defaultBranch)}`),
      );
      const branch = one?.body ? parseBranch(one.body, defaultBranch) : null;
      if (branch) branches.push(branch);
    }
    extra.branches = branches.slice(0, collect.branchLimit);
  }

  if (collect?.commitComments && collect.commitCommentLimit > 0) {
    const response = await optional(() =>
      client.get<unknown>(`/repos/${fullName}/comments?per_page=${collect.commitCommentLimit}`),
    );
    extra.commitComments = list(response?.body)
      .map(parseCommitComment)
      .filter((comment): comment is CommitCommentSnapshot => comment !== null)
      .slice(0, collect.commitCommentLimit);
  }

  if (collect?.issueComments && collect.issueCommentLimit > 0) {
    const response = await optional(() =>
      client.get<unknown>(`/repos/${fullName}/issues/comments?per_page=${collect.issueCommentLimit}`),
    );
    extra.issueComments = list(response?.body)
      .map(parseIssueComment)
      .filter((comment): comment is IssueCommentSnapshot => comment !== null)
      .slice(0, collect.issueCommentLimit);
  }

  if (collect?.workflows) {
    const definitions = await optional(() =>
      client.get<unknown>(`/repos/${fullName}/actions/workflows?per_page=${collect.workflowLimit}`),
    );
    const definitionBody = record(definitions?.body) ?? {};
    extra.workflows = list(definitionBody["workflows"])
      .map(parseWorkflow)
      .filter((workflow): workflow is WorkflowSnapshot => workflow !== null)
      .slice(0, collect.workflowLimit);
  }

  // The latest default-branch CI run backs both the workflow view (`ci`) and
  // the PR status signal. Fetch it once, at the widest bound any consumer set.
  if (collect?.workflows || collect?.pullRequests) {
    const runsPerPage = collect?.workflows ? collect.ciRuns : 1;
    const runs = await optional(() =>
      client.get<unknown>(
        `/repos/${fullName}/actions/runs?branch=${encodeURIComponent(defaultBranch)}&per_page=${runsPerPage}`,
      ),
    );
    const runBody = record(runs?.body) ?? {};
    extra.ci = parseCi(list(runBody["workflow_runs"])[0]);
  }

  if (collect?.pullRequests) {
    const limit = collect.pullRequestLimit;
    const closedPerPage = Math.min(100, Math.max(limit * 3, limit));
    const [closed, open] = await Promise.all([
      optional(() =>
        client.get<unknown>(
          `/repos/${fullName}/pulls?state=closed&sort=created&direction=desc&per_page=${closedPerPage}`,
        ),
      ),
      optional(() => client.getAll<unknown>(`/repos/${fullName}/pulls?state=open&per_page=100`)),
    ]);
    if (closed?.body || open) {
      const latestMerged = list(closed?.body)
        .map(parseMergedPullRequest)
        .filter((pr): pr is MergedPullRequestSnapshot => pr !== null)
        .sort(compareMergedPullRequests)
        .slice(0, limit);
      const signals: PullRequestSnapshot = { openCount: open?.items.length ?? 0, latestMerged };
      extra.pullRequests = signals;
    } else {
      extra.pullRequests = null;
    }
  }

  const licenseRecord = record(meta["license"]);
  const metaHtmlUrl = text(meta["html_url"]);
  const htmlUrlIsCanonical =
    metaHtmlUrl !== null && metaHtmlUrl.toLowerCase().endsWith(`/${fullName.toLowerCase()}`);
  return {
    id: fullName.toLowerCase(),
    fullName,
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
    htmlUrl: htmlUrlIsCanonical ? (metaHtmlUrl as string) : `https://github.com/${fullName}`,
    visibility: "public",
    releases,
    head,
    ...extra,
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
  const detectedAliases = new Map<string, string>();
  let hardFailure: LoomError | null = null;

  settled.forEach((result, index) => {
    const requested = requests[index] as string;
    const key = requested.toLowerCase();
    if (result.ok) {
      // A redirect after an owner rename returns the canonical full name. Keep
      // the old->new owner mapping so the diff can pair, not add plus remove.
      const actual = result.value.fullName;
      if (repoKey(requested) !== repoKey(actual)) {
        const before = splitRepoName(requested);
        const after = splitRepoName(actual);
        if (before && after && before.name.toLowerCase() === after.name.toLowerCase()) {
          detectedAliases.set(before.owner, after.owner);
        }
      }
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

  const collect = options.collect;
  const collectSource =
    collect &&
    (collect.readme ||
      collect.readmeRendered ||
      collect.commits ||
      collect.pullRequests ||
      collect.branches ||
      collect.commitComments ||
      collect.issueComments ||
      collect.workflows)
      ? {
          readme: collect.readme,
          readmeRendered: collect.readmeRendered,
          commits: collect.commits,
          commitLimit: collect.commitLimit,
          pullRequests: collect.pullRequests,
          pullRequestLimit: collect.pullRequestLimit,
          branches: collect.branches,
          extraBranches: [...collect.extraBranches].sort(),
          branchLimit: collect.branchLimit,
          commitComments: collect.commitComments,
          commitCommentLimit: collect.commitCommentLimit,
          issueComments: collect.issueComments,
          issueCommentLimit: collect.issueCommentLimit,
          workflows: collect.workflows,
          workflowLimit: collect.workflowLimit,
          ciRuns: collect.ciRuns,
        }
      : undefined;

  const mergedOwnerAliases: Record<string, string> = { ...(options.ownerAliases ?? {}) };
  for (const [from, to] of detectedAliases) {
    if (!(from.toLowerCase() in mergedOwnerAliases)) mergedOwnerAliases[from] = to;
  }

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
      ...(Object.keys(mergedOwnerAliases).length > 0
        ? {
            ownerAliases: Object.entries(mergedOwnerAliases)
              .map(([from, to]) => ({ from, to }))
              .sort((a, b) => (a.from.toLowerCase() < b.from.toLowerCase() ? -1 : 1)),
          }
        : {}),
      ...(options.identity ? { identity: options.identity } : {}),
      ...(collectSource ? { collect: collectSource } : {}),
      ...(options.discovery ? { discovery: options.discovery } : {}),
    },
    repos,
    errors,
  };
}
