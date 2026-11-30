import { repoGlobMatches, repoKey, isRepoName, resolveOwnerAlias, type DiscoveryConfig } from "../config.ts";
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
  /** Canonical owner logins that produced the selection. */
  owners: string[];
  /** Old owner login -> resolved login, including a redirect after a rename. */
  ownerAliases: { from: string; to: string }[];
  /** Login resolved from `GET /user` when `discovery.owners` contained `me`. */
  identity: string | null;
  /** Per-owner policy counters, useful in logs and tests. */
  counts: Record<DiscoverySkipReason | "selected", number>;
};

export type DiscoveryOptions = {
  client: GitHubClient;
  config: DiscoveryConfig;
  /** Configured owner aliases, applied before any request. */
  ownerAliases?: Record<string, string>;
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

type OwnerIdentity = {
  /** Canonical login used for the listing. */
  login: string;
  kind: "users" | "orgs";
  /** Old login -> canonical login, when they differ beyond case. */
  alias: { from: string; to: string } | null;
};

async function ownerIdentity(
  client: GitHubClient,
  owner: string,
  ownerAliases: Record<string, string>,
): Promise<OwnerIdentity> {
  let requested = owner;
  let candidate = owner;

  if (owner.toLowerCase() === "me") {
    // `me` is a sentinel for the authenticated account; it needs a token.
    const self = await client.get<unknown>("/user");
    const login = record(self.body)?.["login"];
    if (typeof login !== "string" || !login) {
      throw new LoomError("github_error", "GET /user did not return a login", { owner });
    }
    candidate = login;
  } else {
    candidate = resolveOwnerAlias(owner, ownerAliases);
  }

  let response;
  try {
    response = await client.get<unknown>(`/users/${encodeURIComponent(candidate)}`);
  } catch (error) {
    if (error instanceof LoomError && error.detail["status"] === 404) {
      throw new LoomError(
        "github_error",
        `owner ${requested} no longer exists; add ownerAliases["${requested}"] = "<current login>"`,
        { owner: requested, canonical: candidate },
      );
    }
    throw error;
  }
  const body = record(response.body);
  if (!body) {
    throw new LoomError("github_error", `owner metadata for ${candidate} is not an object`, { owner: candidate });
  }
  const login = typeof body["login"] === "string" && body["login"].length > 0 ? body["login"] : candidate;
  const type = body["type"];
  const kind = type === "Organization" ? "orgs" : "users";
  // A redirect after an account rename returns the canonical login. Record it
  // so snapshots, diffs, and the site record can canonicalise old data.
  const alias =
    requested.toLowerCase() !== "me" && requested.toLowerCase() !== login.toLowerCase()
      ? { from: requested, to: login }
      : null;
  return { login, kind, alias };
}

/**
 * Discover every public repository for the configured owners.
 *
 * `me` resolves through `GET /user` (PAT required); a renamed owner is
 * canonicalised through `ownerAliases` or the redirect/login in `/users/{old}`,
 * and the old->new mapping is returned for the snapshot and site record.
 *
 * The listing is paginated by the shared client (Link: rel="next", loop and
 * page guards, conditional requests). Any owner/listing failure aborts the
 * whole discovery: a partial list would look like repositories disappeared and
 * must never cause a deletion commit.
 */
export async function discoverRepositories(options: DiscoveryOptions): Promise<DiscoveryResult> {
  const { client, config } = options;
  const configuredAliases = options.ownerAliases ?? {};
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
  const canonicalOwners: string[] = [];
  const aliases = new Map<string, { from: string; to: string }>();
  let identity: string | null = null;

  for (const owner of config.owners) {
    const resolved = await ownerIdentity(client, owner, configuredAliases);
    if (owner.toLowerCase() === "me") identity = resolved.login;
    if (resolved.alias) aliases.set(resolved.alias.from.toLowerCase(), resolved.alias);
    canonicalOwners.push(resolved.login);

    const listing = await client.getAll<unknown>(`/${resolved.kind}/${encodeURIComponent(resolved.login)}/repos?type=public`);
    for (const entry of listing.items) {
      const verdict = skipReason(entry, resolved.login, config);
      if (verdict.reason !== null || verdict.fullName === null) {
        counts[verdict.reason ?? "invalid"] += 1;
        continue;
      }
      selected.push(verdict.fullName);
    }
    options.logger?.("discovery owner scanned", {
      owner: resolved.login,
      kind: resolved.kind,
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
    owners: [...new Set(canonicalOwners.map((owner) => owner.toLowerCase()))].sort(),
    ownerAliases: [...aliases.values()].sort((a, b) =>
      a.from.toLowerCase() < b.from.toLowerCase() ? -1 : a.from.toLowerCase() > b.from.toLowerCase() ? 1 : 0,
    ),
    identity,
    counts,
  };
}
