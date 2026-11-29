import { guardError, LoomError } from "../errors.ts";
import { isRepoName, repoKey } from "../config.ts";

export type PublicRepo = {
  id: number;
  fullName: string;
  private: boolean;
  visibility?: string;
  archived: boolean;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Loom reads public state only. A token may be present to raise the rate limit,
 * but a response that is private (or not explicitly public) is never stored.
 */
export function assertPublicRepo(requested: string, payload: unknown): PublicRepo {
  const record = asRecord(payload);
  if (!record) {
    throw new LoomError("github_error", `repository payload for ${requested} is not an object`, { repo: requested });
  }
  const fullName = record["full_name"];
  if (typeof fullName !== "string" || fullName.length === 0) {
    throw new LoomError("github_error", `repository payload for ${requested} has no full_name`, { repo: requested });
  }
  if (repoKey(fullName) !== repoKey(requested)) {
    throw new LoomError("github_error", `requested ${requested} but GitHub returned ${fullName}`, {
      repo: requested,
      returned: fullName,
    });
  }
  if (record["private"] === true) {
    throw guardError(`refusing to snapshot private repository ${fullName}`, { repo: fullName });
  }
  const visibility = record["visibility"];
  if (typeof visibility === "string" && visibility !== "public") {
    throw guardError(`refusing to snapshot ${visibility} repository ${fullName}`, { repo: fullName });
  }
  const id = record["id"];
  if (typeof id !== "number") {
    throw new LoomError("github_error", `repository payload for ${requested} has no numeric id`, { repo: requested });
  }
  return {
    id,
    fullName,
    private: false,
    ...(typeof visibility === "string" ? { visibility } : {}),
    archived: record["archived"] === true,
  };
}

/** True when `owner/name` is syntactically acceptable as a public repo target. */
export function assertRepoRequest(value: string): string {
  if (!isRepoName(value)) {
    throw new LoomError("repo_invalid", `not a valid owner/name repository: ${value}`, { repo: value });
  }
  return value;
}
