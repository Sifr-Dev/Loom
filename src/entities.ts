import { digestOf } from "./digest.ts";
import type { RepoSnapshot, SnapshotPayload } from "./types.ts";

export type EntityKind = "repo" | "release" | "head";

export type Entity = {
  /** Stable id across snapshots: `repo:owner/name`, `release:owner/name@tag`, `head:owner/name`. */
  id: string;
  kind: EntityKind;
  /** Repository id the entity belongs to. */
  repo: string;
  /** Content address of `fields`, so updates are detectable without field-level bookkeeping. */
  fingerprint: string;
  fields: Record<string, unknown>;
};

/** Repository metadata without the nested entities that diff separately. */
export function repoFields(repo: RepoSnapshot): Record<string, unknown> {
  const { releases: _releases, head: _head, ...fields } = repo;
  return fields;
}

export function repoEntityId(repo: string): string {
  return `repo:${repo.toLowerCase()}`;
}

export function releaseEntityId(repo: string, tag: string): string {
  return `release:${repo.toLowerCase()}@${tag}`;
}

export function headEntityId(repo: string): string {
  return `head:${repo.toLowerCase()}`;
}

export function entityKindOf(id: string): EntityKind | null {
  if (id.startsWith("repo:")) return "repo";
  if (id.startsWith("release:")) return "release";
  if (id.startsWith("head:")) return "head";
  return null;
}

export function repoOfEntityId(id: string): string | null {
  const kind = entityKindOf(id);
  if (kind === null) return null;
  const rest = id.slice(id.indexOf(":") + 1);
  if (kind === "release") {
    const at = rest.lastIndexOf("@");
    return at === -1 ? rest : rest.slice(0, at);
  }
  return rest;
}

function entity(kind: EntityKind, id: string, repo: string, fields: Record<string, unknown>): Entity {
  return { id, kind, repo, fingerprint: digestOf(fields), fields };
}

/** Flatten a payload into its addressable entities. */
export function entitiesFromSnapshot(payload: SnapshotPayload): Map<string, Entity> {
  const out = new Map<string, Entity>();
  for (const repo of payload.repos) {
    const meta = repoFields(repo);
    out.set(repoEntityId(repo.id), entity("repo", repoEntityId(repo.id), repo.id, meta));

    for (const release of repo.releases) {
      out.set(
        releaseEntityId(repo.id, release.tag),
        entity("release", releaseEntityId(repo.id, release.tag), repo.id, {
          repo: repo.id,
          ...release,
        }),
      );
    }

    if (repo.head) {
      out.set(
        headEntityId(repo.id),
        entity("head", headEntityId(repo.id), repo.id, {
          repo: repo.id,
          ...repo.head,
        }),
      );
    }
  }
  return out;
}
