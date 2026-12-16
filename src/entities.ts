import { digestOf } from "./digest.ts";
import type { RepoSnapshot, SnapshotPayload } from "./types.ts";

export type EntityKind =
  | "repo"
  | "release"
  | "head"
  | "readme"
  | "branch"
  | "commit-comment"
  | "issue-comment"
  | "workflow"
  | "ci"
  | "commit"
  | "pull-request"
  | "merge-status";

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
  const {
    releases: _releases,
    head: _head,
    readme: _readme,
    branches: _branches,
    commitComments: _commitComments,
    issueComments: _issueComments,
    workflows: _workflows,
    ci: _ci,
    recentCommits: _recentCommits,
    pullRequests: _pullRequests,
    ...fields
  } = repo;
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

export function readmeEntityId(repo: string): string {
  return `readme:${repo.toLowerCase()}`;
}

export function branchEntityId(repo: string, branch: string): string {
  return `branch:${repo.toLowerCase()}@${branch}`;
}

export function commitCommentEntityId(repo: string, id: number | string): string {
  return `commit-comment:${repo.toLowerCase()}@${id}`;
}

export function issueCommentEntityId(repo: string, id: number | string): string {
  return `issue-comment:${repo.toLowerCase()}@${id}`;
}

export function workflowEntityId(repo: string, id: number | string): string {
  return `workflow:${repo.toLowerCase()}@${id}`;
}

export function ciEntityId(repo: string): string {
  return `ci:${repo.toLowerCase()}`;
}

export function commitEntityId(repo: string, sha: string): string {
  return `commit:${repo.toLowerCase()}@${sha}`;
}

export function pullRequestEntityId(repo: string, number: number): string {
  return `pull-request:${repo.toLowerCase()}@${number}`;
}

export function mergeStatusEntityId(repo: string): string {
  return `merge-status:${repo.toLowerCase()}`;
}

const KIND_BY_PREFIX: readonly [string, EntityKind][] = [
  ["commit-comment:", "commit-comment"],
  ["issue-comment:", "issue-comment"],
  ["pull-request:", "pull-request"],
  ["merge-status:", "merge-status"],
  ["release:", "release"],
  ["branch:", "branch"],
  ["workflow:", "workflow"],
  ["readme:", "readme"],
  ["commit:", "commit"],
  ["head:", "head"],
  ["repo:", "repo"],
  ["ci:", "ci"],
];

export function entityKindOf(id: string): EntityKind | null {
  for (const [prefix, kind] of KIND_BY_PREFIX) {
    if (id.startsWith(prefix)) return kind;
  }
  return null;
}

/** Entity kinds whose id carries a `@`-separated discriminator after the repo. */
const AT_KINDS = new Set<EntityKind>([
  "release",
  "branch",
  "commit-comment",
  "issue-comment",
  "workflow",
  "commit",
  "pull-request",
]);

export function repoOfEntityId(id: string): string | null {
  const kind = entityKindOf(id);
  if (kind === null) return null;
  const rest = id.slice(id.indexOf(":") + 1);
  if (AT_KINDS.has(kind)) {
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

    if (repo.readme) {
      out.set(
        readmeEntityId(repo.id),
        entity("readme", readmeEntityId(repo.id), repo.id, { repo: repo.id, ...repo.readme }),
      );
    }

    for (const branch of repo.branches ?? []) {
      out.set(
        branchEntityId(repo.id, branch.name),
        entity("branch", branchEntityId(repo.id, branch.name), repo.id, {
          repo: repo.id,
          ...branch,
        }),
      );
    }

    for (const comment of repo.commitComments ?? []) {
      out.set(
        commitCommentEntityId(repo.id, comment.id),
        entity("commit-comment", commitCommentEntityId(repo.id, comment.id), repo.id, {
          repo: repo.id,
          ...comment,
        }),
      );
    }

    for (const comment of repo.issueComments ?? []) {
      out.set(
        issueCommentEntityId(repo.id, comment.id),
        entity("issue-comment", issueCommentEntityId(repo.id, comment.id), repo.id, {
          repo: repo.id,
          ...comment,
        }),
      );
    }

    for (const workflow of repo.workflows ?? []) {
      out.set(
        workflowEntityId(repo.id, workflow.id),
        entity("workflow", workflowEntityId(repo.id, workflow.id), repo.id, {
          repo: repo.id,
          ...workflow,
        }),
      );
    }

    if (repo.ci) {
      out.set(
        ciEntityId(repo.id),
        entity("ci", ciEntityId(repo.id), repo.id, { repo: repo.id, ...repo.ci }),
      );
    }

    for (const commit of repo.recentCommits ?? []) {
      out.set(
        commitEntityId(repo.id, commit.sha),
        entity("commit", commitEntityId(repo.id, commit.sha), repo.id, {
          repo: repo.id,
          ...commit,
        }),
      );
    }

    if (repo.pullRequests) {
      for (const pr of repo.pullRequests.latestMerged) {
        out.set(
          pullRequestEntityId(repo.id, pr.number),
          entity("pull-request", pullRequestEntityId(repo.id, pr.number), repo.id, {
            repo: repo.id,
            ...pr,
          }),
        );
      }
      out.set(
        mergeStatusEntityId(repo.id),
        entity("merge-status", mergeStatusEntityId(repo.id), repo.id, {
          repo: repo.id,
          openCount: repo.pullRequests.openCount,
          ciConclusion: repo.ci?.conclusion ?? null,
        }),
      );
    } else if (repo.pullRequests === null) {
      out.set(
        mergeStatusEntityId(repo.id),
        entity("merge-status", mergeStatusEntityId(repo.id), repo.id, {
          repo: repo.id,
          openCount: null,
          ciConclusion: repo.ci?.conclusion ?? null,
        }),
      );
    }
  }
  return out;
}
