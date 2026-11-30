import { repoGlobMatches, repoKey, isRepoName, type DiscoveryConfig } from "../config.ts";
import { LoomError } from "../errors.ts";
import type { GitHubClient } from "./client.ts";

export type DiscoverySkipReason =
  | "not-public"
  | "archived"
  | "fork"
  | "excluded"
  | "not-included"
  | "invalid"
  | "wrong-owner";

export type DiscoveryResult = {
  /** Selected `owner/name` values, sorted and de-duplicated. */
  repos: string[];
  owners: string[];
  /** Per-owner policy counters, useful in logs and tests. */
  counts: Record<DiscoverySkipReason | "selected", number>;
};

export type DiscoveryOptions = {
  client: GitHubClient;
  config: DiscoveryConfig;
  signal?: AbortSignal;
  logger?: (message: string, detail?: Record<string, unknown>) => void;
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function skipReason(
  value: unknown,
  owner: string,
  config: DiscoveryConfig,
): { fullName: string | null; reason: DiscoverySkipReason | null } {
  const raw = record(value);
  if (!raw) return { fullName: null, reason: "invalid" };
  const fullName = raw["full_name"];
  if (typeof fullName !== "string" || !isRepoName(fullName)) return { fullName: null, reason: "invalid" };

  // The endpoint is public, but a token can surface private entries for an
  // owner. Both flags and the later public guard are enforced; discovery never
  // trusts the listing alone.
  if (raw["private"] === true) return { fullName, reason: "not-public" };
  const visibility = raw["visibility"];
  if (typeof visibility === "string" && visibility !== "public") {
    return { fullName, reason: "not-public" };
  }

  const ownerRecord = record(raw["owner"]);
  const login = ownerRecord && typeof ownerRecord["login"] === "string" ? ownerRecord["login"] : null;
  const listedOwner = fullName.slice(0, fullName.indexOf("/"));
  if (repoKey(login ?? listedOwner) !== repoKey(owner)) return { fullName, reason: "wrong-owner" };

  if (raw["archived"] === true && !config.includeArchived) return { fullName, reason: "archived" };
  if (raw["fork"] === true && !config.includeForks) return { fullName, reason: "fork" };
  if (config.exclude.some((pattern) => repoGlobMatches(pattern, fullName))) {
    return { fullName, reason: "excluded" };
  }
  if (config.include.length > 0 && !config.include.some((pattern) => repoGlobMatches(pattern, fullName))) {
    return { fullName, reason: "not-included" };
  }
  return { fullName, reason: null };
}

async function ownerKind(client: GitHubClient, owner: string): Promise<"users" | "orgs"> {
  const response = await client.get<unknown>(`/users/${encodeURIComponent(owner)}`);
  const body = record(response.body);
  if (!body) {
    throw new LoomError("github_error", `owner metadata for ${owner} is not an object`, { owner });
  }
  if (body["type"] === "Organization") return "orgs";
  if (body["type"] === "User") return "users";
  throw new LoomError("github_error", `owner ${owner} has an unknown account type`, {
    owner,
    type: body["type"],
  });
}

/**
 * Discover every public repository for the configured owners.
 *
 * The listing is paginated by the shared client (Link: rel="next", loop and
 * page guards, conditional requests). Any owner/listing failure aborts the
 * whole discovery: a partial list would look like repositories disappeared and
 * must never cause a deletion commit.
 */
export async function discoverRepositories(options: DiscoveryOptions): Promise<DiscoveryResult> {
  const { client, config } = options;
  const counts: DiscoveryResult["counts"] = {
    selected: 0,
    "not-public": 0,
    archived: 0,
    fork: 0,
    excluded: 0,
    "not-included": 0,
    invalid: 0,
    "wrong-owner": 0,
  };
  const selected: string[] = [];

  for (const owner of config.owners) {
    const kind = await ownerKind(client, owner);
    const listing = await client.getAll<unknown>(`/${kind}/${encodeURIComponent(owner)}/repos?type=public`);
    for (const entry of listing.items) {
      const verdict = skipReason(entry, owner, config);
      if (verdict.reason !== null || verdict.fullName === null) {
        counts[verdict.reason ?? "invalid"] += 1;
        continue;
      }
      selected.push(verdict.fullName);
    }
    options.logger?.("discovery owner scanned", {
      owner,
      kind,
      listed: listing.items.length,
      pages: listing.pages,
      notModified: listing.notModified,
    });
  }

  const unique = new Map<string, string>();
  for (const repo of selected) {
    const key = repoKey(repo);
    if (!unique.has(key)) unique.set(key, repo);
  }
  const repos = [...unique.values()].sort((a, b) => {
    const left = a.toLowerCase();
    const right = b.toLowerCase();
    return left < right ? -1 : left > right ? 1 : 0;
  });
  counts.selected = repos.length;

  options.logger?.("discovery complete", { ...counts });

  return {
    repos,
    owners: config.owners.map((owner) => owner.toLowerCase()).sort(),
    counts,
  };
}
