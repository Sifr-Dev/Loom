import { configError, LoomError } from "./errors.ts";

export const CONFIG_SCHEMA = "loom/config@1";

export type TriggerConfig =
  | { kind: "vercel"; urlEnv: string }
  | { kind: "github-dispatch"; repo: string; eventType: string; tokenEnv: string }
  | { kind: "webhook"; urlEnv: string; secretEnv: string | null };

export type WebhookConfig = {
  /** HTTP path served by `loom serve`. */
  path: string;
  /** Name of the environment variable holding the HMAC secret. Never the secret. */
  secretEnv: string;
  /** Seconds of clock skew accepted in signed-timestamp mode. */
  toleranceSeconds: number;
  /** Rejected requests above this many bytes. */
  maxBodyBytes: number;
};

export type WatchConfig = {
  intervalSeconds: number;
};

export type ServeConfig = {
  /** Reconciliation poll interval; 0 disables polling and relies on webhooks. */
  pollIntervalSeconds: number;
  /** Maximum webhook syncs waiting behind the active one. */
  queueDepth: number;
  /** Graceful drain deadline on SIGTERM/SIGINT. */
  shutdownTimeoutSeconds: number;
  /** Hard deadline for one queued sync, so a wedged request cannot block the queue. */
  syncTimeoutSeconds: number;
};

/**
 * Automatic public-repository discovery for one or more owners. Discovery is
 * deliberately a policy, not a crawler: only public repositories are eligible,
 * archived/fork entries are excluded unless explicitly allowed, and include/
 * exclude globs make the selected set reviewable and deterministic.
 */
export type DiscoveryConfig = {
  /** GitHub user or organization logins (not repository names). */
  owners: string[];
  /** `owner/name` globs; when non-empty, a repository must match one. */
  include: string[];
  /** `owner/name` globs; a match always wins over include and defaults. */
  exclude: string[];
  includeArchived: boolean;
  includeForks: boolean;
};

/**
 * Opt-in enrichment sources. Each one is bounded, so a high-activity repository
 * cannot make the snapshot (or the generated website module) grow without
 * limit. The default is metadata + languages + releases + latest commit; these
 * add README state, branch heads, comment history, and workflows/CI.
 */
export type CollectConfig = {
  /** README metadata plus a bounded plain-text excerpt. */
  readme: boolean;
  readmeExcerptChars: number;
  /** Full clean markdown, sanitized HTML, heading outline, and summary. */
  readmeRendered: boolean;
  /** Recent commits on the default branch, newest first. */
  commits: boolean;
  commitLimit: number;
  /** Merged-PR list, open-PR count, and default-branch CI conclusion. */
  pullRequests: boolean;
  pullRequestLimit: number;
  /** Branch heads for the default branch and `extraBranches`. */
  branches: boolean;
  branchLimit: number;
  /** Branch names to track in addition to each repository's default branch. */
  extraBranches: string[];
  /** Commit comments, newest first. */
  commitComments: boolean;
  commitCommentLimit: number;
  /** Repository-wide issue/PR comments, newest first. */
  issueComments: boolean;
  issueCommentLimit: number;
  /** Workflow definitions and the latest CI run on the default branch. */
  workflows: boolean;
  workflowLimit: number;
  ciRuns: number;
};

export type LoomConfig = {
  schema: typeof CONFIG_SCHEMA;
  /** Explicit public repositories, `owner/name`. May be empty with discovery. */
  repos: string[];
  /** Branches whose pushes are considered deploy-relevant. */
  branches: string[];
  /** How many releases per repository to include. */
  releases: number;
  includeLatestCommit: boolean;
  /** Old repository id -> new repository id, for renames. */
  aliases: Record<string, string>;
  /**
   * Old GitHub owner login -> current owner login. Applied before repository
   * aliases so an account rename canonicalises every repository under it.
   */
  ownerAliases: Record<string, string>;
  /** Automatic public-owner discovery. */
  discovery: DiscoveryConfig;
  /** Opt-in enrichment sources; every one is bounded. */
  collect: CollectConfig;
  store: string;
  githubBaseUrl: string;
  triggers: TriggerConfig[];
  webhook: WebhookConfig;
  watch: WatchConfig;
  serve: ServeConfig;
};

export const DEFAULT_CONFIG: LoomConfig = {
  schema: CONFIG_SCHEMA,
  repos: [],
  branches: ["main"],
  releases: 5,
  includeLatestCommit: true,
  aliases: {},
  ownerAliases: {},
  discovery: { owners: [], include: [], exclude: [], includeArchived: false, includeForks: false },
  collect: {
    readme: false,
    readmeExcerptChars: 600,
    readmeRendered: false,
    commits: false,
    commitLimit: 10,
    pullRequests: false,
    pullRequestLimit: 5,
    branches: false,
    branchLimit: 10,
    extraBranches: [],
    commitComments: false,
    commitCommentLimit: 20,
    issueComments: false,
    issueCommentLimit: 20,
    workflows: false,
    workflowLimit: 10,
    ciRuns: 5,
  },
  store: ".loom",
  githubBaseUrl: "https://api.github.com",
  triggers: [],
  webhook: {
    path: "/webhook",
    secretEnv: "LOOM_WEBHOOK_SECRET",
    toleranceSeconds: 300,
    maxBodyBytes: 1_048_576,
  },
  watch: { intervalSeconds: 60 },
  serve: { pollIntervalSeconds: 0, queueDepth: 32, shutdownTimeoutSeconds: 30, syncTimeoutSeconds: 120 },
};

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const GLOB_SEGMENT = /^[A-Za-z0-9._?*-]{1,100}$/;

/** Validates `owner/name` and rejects path tricks. */
export function isRepoName(value: string): boolean {
  if (value.length > 140 || value.includes("..") || value.includes("//")) return false;
  const parts = value.split("/");
  if (parts.length !== 2) return false;
  const [owner, repo] = parts as [string, string];
  return OWNER_PATTERN.test(owner) && REPO_PATTERN.test(repo) && repo !== "." && repo !== "..";
}

/** Validates a discovery include/exclude glob such as `Sifr-Dev/*`. */
export function isRepoGlob(value: string): boolean {
  if (value.length === 0 || value.length > 140 || value.includes("..") || value.includes("//")) return false;
  const parts = value.split("/");
  if (parts.length !== 2) return false;
  const [owner, repo] = parts as [string, string];
  return (
    GLOB_SEGMENT.test(owner) &&
    GLOB_SEGMENT.test(repo) &&
    repo !== "." &&
    repo !== ".." &&
    owner !== "." &&
    owner !== ".."
  );
}

/** Case-insensitive `*`/`?` glob over `owner/name`. Deterministic by construction. */
export function repoGlobMatches(pattern: string, repo: string): boolean {
  const source = pattern
    .toLowerCase()
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${source}$`).test(repo.toLowerCase());
}

/** Normalises `owner/name` for case-insensitive comparison (GitHub names are case-insensitive). */
export function repoKey(value: string): string {
  return value.toLowerCase();
}

/** Follow an owner-alias chain, stopping on cycles or after eight hops. */
export function resolveOwnerAlias(owner: string, aliases: Record<string, string>): string {
  const map = new Map<string, string>();
  for (const [from, to] of Object.entries(aliases)) map.set(from.toLowerCase(), to);
  let current = owner;
  const seen = new Set<string>([owner.toLowerCase()]);
  for (let depth = 0; depth < 8; depth += 1) {
    const next = map.get(current.toLowerCase());
    if (!next || seen.has(next.toLowerCase())) return current;
    seen.add(next.toLowerCase());
    current = next;
  }
  return current;
}

/** Split `owner/name`, returning `null` when it is not a repository name. */
export function splitRepoName(fullName: string): { owner: string; name: string } | null {
  if (!isRepoName(fullName)) return null;
  const slash = fullName.indexOf("/");
  return { owner: fullName.slice(0, slash), name: fullName.slice(slash + 1) };
}

/** Apply owner aliases to the owner part, preserving the repository name. */
export function canonicalRepoKey(fullName: string, ownerAliases: Record<string, string>): string {
  const parts = splitRepoName(fullName);
  if (!parts) return fullName.toLowerCase();
  return `${resolveOwnerAlias(parts.owner, ownerAliases)}/${parts.name}`.toLowerCase();
}

/** Display-cased form of `canonicalRepoKey`, using the alias target's casing. */
export function canonicalRepoDisplay(fullName: string, ownerAliases: Record<string, string>): string {
  const parts = splitRepoName(fullName);
  if (!parts) return fullName;
  const owner = resolveOwnerAlias(parts.owner, ownerAliases);
  return owner === parts.owner ? fullName : `${owner}/${parts.name}`;
}

/** Aliases that form a cycle, for `loom doctor`. Empty when the table is sound. */
export function aliasCycles(aliases: Record<string, string>): string[][] {
  const map = new Map<string, string>();
  for (const [from, to] of Object.entries(aliases)) map.set(from.toLowerCase(), to.toLowerCase());
  const cycles: string[][] = [];
  const done = new Set<string>();
  for (const start of map.keys()) {
    const path: string[] = [];
    const index = new Map<string, number>();
    let current: string | undefined = start;
    while (current !== undefined && map.has(current) && !done.has(current)) {
      const at = index.get(current);
      if (at !== undefined) {
        cycles.push([...path.slice(at), current]);
        break;
      }
      index.set(current, path.length);
      path.push(current);
      current = map.get(current);
    }
    for (const node of path) done.add(node);
  }
  return cycles;
}

function expectObject(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw configError(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

function expectString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw configError(`${path} must be a non-empty string`);
  }
  return value;
}

function expectBoolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") throw configError(`${path} must be a boolean`);
  return value;
}

function expectInt(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw configError(`${path} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function parseTriggers(value: unknown): TriggerConfig[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw configError("triggers must be an array");
  return value.map((raw, index) => {
    const path = `triggers[${index}]`;
    const item = expectObject(raw, path);
    const kind = expectString(item["kind"], `${path}.kind`);
    switch (kind) {
      case "vercel":
        return { kind, urlEnv: expectString(item["urlEnv"], `${path}.urlEnv`) };
      case "github-dispatch": {
        const repo = expectString(item["repo"], `${path}.repo`);
        if (!isRepoName(repo)) throw configError(`${path}.repo must be owner/name`);
        return {
          kind,
          repo,
          eventType: expectString(item["eventType"] ?? "loom-sync", `${path}.eventType`),
          tokenEnv: expectString(item["tokenEnv"] ?? "GITHUB_TOKEN", `${path}.tokenEnv`),
        };
      }
      case "webhook": {
        const secretEnv = item["secretEnv"];
        if (secretEnv !== undefined && secretEnv !== null && typeof secretEnv !== "string") {
          throw configError(`${path}.secretEnv must be a string or null`);
        }
        return {
          kind,
          urlEnv: expectString(item["urlEnv"], `${path}.urlEnv`),
          secretEnv: typeof secretEnv === "string" && secretEnv.length > 0 ? secretEnv : null,
        };
      }
      default:
        throw configError(`${path}.kind is unknown: ${kind}`);
    }
  });
}

function parseDiscovery(value: unknown): DiscoveryConfig {
  if (value === undefined) {
    return { owners: [], include: [], exclude: [], includeArchived: false, includeForks: false };
  }
  const root = expectObject(value, "discovery");
  const owners: string[] = [];
  if (root["owners"] !== undefined) {
    if (!Array.isArray(root["owners"])) throw configError("discovery.owners must be an array of GitHub logins");
    const seen = new Set<string>();
    for (const [index, entry] of root["owners"].entries()) {
      const owner = expectString(entry, `discovery.owners[${index}]`);
      if (!OWNER_PATTERN.test(owner)) throw configError(`discovery.owners[${index}] is not a GitHub login: ${owner}`);
      const key = owner.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      owners.push(owner);
    }
  }

  const globs = (name: string): string[] => {
    const raw = root[name];
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) throw configError(`discovery.${name} must be an array of owner/name globs`);
    const out: string[] = [];
    for (const [index, entry] of raw.entries()) {
      const pattern = expectString(entry, `discovery.${name}[${index}]`);
      if (!isRepoGlob(pattern)) throw configError(`discovery.${name}[${index}] is not an owner/name glob: ${pattern}`);
      out.push(pattern);
    }
    return out;
  };

  return {
    owners,
    include: globs("include"),
    exclude: globs("exclude"),
    includeArchived:
      root["includeArchived"] === undefined
        ? false
        : expectBoolean(root["includeArchived"], "discovery.includeArchived"),
    includeForks:
      root["includeForks"] === undefined
        ? false
        : expectBoolean(root["includeForks"], "discovery.includeForks"),
  };
}

function parseCollect(value: unknown): CollectConfig {
  const defaults = structuredClone(DEFAULT_CONFIG.collect);
  if (value === undefined) return defaults;
  const root = expectObject(value, "collect");
  const bool = (name: keyof typeof defaults): boolean => {
    const raw = root[name as string];
    if (raw === undefined) return defaults[name] as boolean;
    return expectBoolean(raw, `collect.${String(name)}`);
  };
  const int = (name: keyof typeof defaults, min: number, max: number): number => {
    const raw = root[name as string];
    if (raw === undefined) return defaults[name] as number;
    return expectInt(raw, `collect.${String(name)}`, min, max);
  };
  const extraBranches: string[] = [];
  if (root["extraBranches"] !== undefined) {
    if (!Array.isArray(root["extraBranches"])) throw configError("collect.extraBranches must be an array");
    const seen = new Set<string>();
    for (const [index, entry] of root["extraBranches"].entries()) {
      const branch = expectString(entry, `collect.extraBranches[${index}]`);
      if (branch.startsWith("refs/") || branch.includes("..") || branch.includes(" ")) {
        throw configError(`collect.extraBranches[${index}] must be a plain branch name`);
      }
      if (seen.has(branch)) continue;
      seen.add(branch);
      extraBranches.push(branch);
    }
  }
  return {
    readme: bool("readme"),
    readmeExcerptChars: int("readmeExcerptChars", 0, 20_000),
    readmeRendered: bool("readmeRendered"),
    commits: bool("commits"),
    commitLimit: int("commitLimit", 0, 100),
    pullRequests: bool("pullRequests"),
    pullRequestLimit: int("pullRequestLimit", 0, 100),
    branches: bool("branches"),
    branchLimit: int("branchLimit", 1, 100),
    extraBranches,
    commitComments: bool("commitComments"),
    commitCommentLimit: int("commitCommentLimit", 0, 100),
    issueComments: bool("issueComments"),
    issueCommentLimit: int("issueCommentLimit", 0, 100),
    workflows: bool("workflows"),
    workflowLimit: int("workflowLimit", 0, 100),
    ciRuns: int("ciRuns", 1, 100),
  };
}

/** Parse configuration, filling defaults and validating every field. */
export function parseConfig(raw: unknown): LoomConfig {
  const root = expectObject(raw, "config");
  const merged: LoomConfig = structuredClone(DEFAULT_CONFIG);

  if (root["schema"] !== undefined && root["schema"] !== CONFIG_SCHEMA) {
    throw configError(`config.schema must be "${CONFIG_SCHEMA}"`, { found: root["schema"] });
  }

  if (root["repos"] !== undefined) {
    if (!Array.isArray(root["repos"])) throw configError("repos must be an array of owner/name strings");
    const seen = new Set<string>();
    const repos: string[] = [];
    for (const [index, entry] of root["repos"].entries()) {
      const repo = expectString(entry, `repos[${index}]`);
      if (!isRepoName(repo)) {
        throw new LoomError("repo_invalid", `repos[${index}] is not a valid public repository name: ${repo}`);
      }
      const key = repoKey(repo);
      if (seen.has(key)) continue;
      seen.add(key);
      repos.push(repo);
    }
    merged.repos = repos;
  }

  if (root["branches"] !== undefined) {
    if (!Array.isArray(root["branches"]) || root["branches"].length === 0) {
      throw configError("branches must be a non-empty array");
    }
    merged.branches = root["branches"].map((entry, index) => {
      const branch = expectString(entry, `branches[${index}]`);
      if (branch.startsWith("refs/") || branch.includes("..")) {
        throw configError(`branches[${index}] must be a branch name without refs/ prefix`);
      }
      return branch;
    });
  }

  if (root["releases"] !== undefined) merged.releases = expectInt(root["releases"], "releases", 0, 100);
  if (root["includeLatestCommit"] !== undefined) {
    merged.includeLatestCommit = expectBoolean(root["includeLatestCommit"], "includeLatestCommit");
  }
  if (root["store"] !== undefined) {
    const store = expectString(root["store"], "store");
    if (store.startsWith("/") || store.includes("..")) {
      throw configError("store must be a relative path inside the project");
    }
    merged.store = store;
  }
  if (root["githubBaseUrl"] !== undefined) {
    const url = expectString(root["githubBaseUrl"], "githubBaseUrl");
    const parsed = URL.canParse(url) ? new URL(url) : null;
    if (!parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
      throw configError("githubBaseUrl must be an http(s) URL");
    }
    merged.githubBaseUrl = url.replace(/\/$/, "");
  }

  if (root["aliases"] !== undefined) {
    const aliases = expectObject(root["aliases"], "aliases");
    const out: Record<string, string> = {};
    for (const [from, to] of Object.entries(aliases)) {
      if (!isRepoName(from)) throw configError(`aliases key is not owner/name: ${from}`);
      const target = expectString(to, `aliases.${from}`);
      if (!isRepoName(target)) throw configError(`aliases.${from} is not owner/name: ${target}`);
      if (repoKey(from) === repoKey(target)) throw configError(`aliases.${from} points at itself`);
      out[from] = target;
    }
    merged.aliases = out;
  }

  if (root["ownerAliases"] !== undefined) {
    const ownerAliases = expectObject(root["ownerAliases"], "ownerAliases");
    const out: Record<string, string> = {};
    for (const [from, to] of Object.entries(ownerAliases)) {
      if (!OWNER_PATTERN.test(from)) throw configError(`ownerAliases key is not a GitHub login: ${from}`);
      const target = expectString(to, `ownerAliases.${from}`);
      if (!OWNER_PATTERN.test(target)) throw configError(`ownerAliases.${from} is not a GitHub login: ${target}`);
      if (from.toLowerCase() === target.toLowerCase()) {
        throw configError(`ownerAliases.${from} points at itself`);
      }
      out[from] = target;
    }
    merged.ownerAliases = out;
  }

  merged.discovery = parseDiscovery(root["discovery"]);

  merged.collect = parseCollect(root["collect"]);

  merged.triggers = parseTriggers(root["triggers"]);

  if (root["webhook"] !== undefined) {
    const webhook = expectObject(root["webhook"], "webhook");
    if (webhook["path"] !== undefined) {
      const path = expectString(webhook["path"], "webhook.path");
      if (!path.startsWith("/")) throw configError("webhook.path must start with /");
      merged.webhook.path = path;
    }
    if (webhook["secretEnv"] !== undefined) {
      merged.webhook.secretEnv = expectString(webhook["secretEnv"], "webhook.secretEnv");
    }
    if (webhook["toleranceSeconds"] !== undefined) {
      merged.webhook.toleranceSeconds = expectInt(webhook["toleranceSeconds"], "webhook.toleranceSeconds", 0, 3600);
    }
    if (webhook["maxBodyBytes"] !== undefined) {
      merged.webhook.maxBodyBytes = expectInt(webhook["maxBodyBytes"], "webhook.maxBodyBytes", 1024, 10_485_760);
    }
  }

  if (root["watch"] !== undefined) {
    const watch = expectObject(root["watch"], "watch");
    if (watch["intervalSeconds"] !== undefined) {
      merged.watch.intervalSeconds = expectInt(watch["intervalSeconds"], "watch.intervalSeconds", 1, 86_400);
    }
  }

  if (root["serve"] !== undefined) {
    const serve = expectObject(root["serve"], "serve");
    if (serve["pollIntervalSeconds"] !== undefined) {
      merged.serve.pollIntervalSeconds = expectInt(
        serve["pollIntervalSeconds"],
        "serve.pollIntervalSeconds",
        0,
        86_400,
      );
    }
    if (serve["queueDepth"] !== undefined) {
      merged.serve.queueDepth = expectInt(serve["queueDepth"], "serve.queueDepth", 1, 10_000);
    }
    if (serve["shutdownTimeoutSeconds"] !== undefined) {
      merged.serve.shutdownTimeoutSeconds = expectInt(
        serve["shutdownTimeoutSeconds"],
        "serve.shutdownTimeoutSeconds",
        1,
        600,
      );
    }
    if (serve["syncTimeoutSeconds"] !== undefined) {
      merged.serve.syncTimeoutSeconds = expectInt(serve["syncTimeoutSeconds"], "serve.syncTimeoutSeconds", 1, 3600);
    }
  }

  return merged;
}

/** The one Bun global this module uses, looked up at call time. */
type FileRuntime = { file: (path: string) => { exists(): Promise<boolean>; text(): Promise<string> } };

/** Load and validate a config file. A missing file yields defaults. */
export async function loadConfig(path: string | null): Promise<LoomConfig> {
  if (path === null) return structuredClone(DEFAULT_CONFIG);
  const runtime = (globalThis as { Bun?: FileRuntime }).Bun;
  if (runtime === undefined || typeof runtime.file !== "function") {
    throw configError(
      "loadConfig needs Bun file access; in a browser pass a config object to parseConfig instead",
      { path },
    );
  }
  const file = runtime.file(path);
  if (!(await file.exists())) {
    if (path === "loom.config.json") return structuredClone(DEFAULT_CONFIG);
    throw configError(`config file not found: ${path}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(await file.text());
  } catch (error) {
    throw configError(`config is not valid JSON: ${path}`, { reason: (error as Error).message });
  }
  return parseConfig(raw);
}
