import { canonicalize } from "./canonical.ts";
import { canonicalRepoKey, resolveOwnerAlias } from "./config.ts";
import { entitiesFromSnapshot, repoOfEntityId, type Entity, type EntityKind } from "./entities.ts";
import { byCodeUnit } from "./snapshot.ts";
import type { Snapshot } from "./types.ts";

export const DIFF_SCHEMA = "loom/diff@1";

export type DiffEventKind = "added" | "updated" | "removed";

export type DiffEvent = {
  id: string;
  kind: DiffEventKind;
  entity: EntityKind;
  repo: string;
  /** Top-level field names that changed; empty for added and removed. */
  fields: string[];
  /** Set when the entity id changed because the repository was renamed. */
  previousId?: string;
  fingerprint: string | null;
  previousFingerprint: string | null;
};

export type DiffSummary = {
  added: number;
  updated: number;
  removed: number;
  renamed: number;
  total: number;
};

export type DiffResult = {
  schema: typeof DIFF_SCHEMA;
  from: string | null;
  to: string;
  changed: boolean;
  summary: DiffSummary;
  renames: { from: string; to: string }[];
  events: DiffEvent[];
};

export type DiffOptions = {
  /** Old repository id -> new repository id. Keys are compared case-insensitively. */
  aliases?: Record<string, string>;
  /** Old owner login -> current owner login, applied before `aliases`. */
  ownerAliases?: Record<string, string>;
};

function normalizeAliases(aliases: Record<string, string>, ownerAliases: Record<string, string>): Map<string, string> {
  const map = new Map<string, string>();
  for (const [from, to] of Object.entries(aliases)) {
    map.set(canonicalRepoKey(from, ownerAliases), canonicalRepoKey(to, ownerAliases));
  }
  return map;
}

/**
 * Follow an alias chain, stopping on cycles. Owner aliases are applied first,
 * so a repository under a renamed account reaches its canonical owner before
 * any repository-level alias is consulted.
 */
export function resolveRepoAlias(
  repo: string,
  aliases: Record<string, string>,
  ownerAliases: Record<string, string> = {},
): string {
  const map = normalizeAliases(aliases, ownerAliases);
  let current = canonicalRepoKey(repo, ownerAliases);
  const seen = new Set<string>([current]);
  for (let depth = 0; depth < 8; depth += 1) {
    const next = map.get(current);
    if (!next || seen.has(next)) return current;
    seen.add(next);
    current = next;
  }
  return current;
}

/**
 * Rewrite an entity id through the alias table. A release keeps its tag while
 * its repository part is renamed, so `release:old@v1` becomes `release:new@v1`.
 * Every id kind that carries an `@` discriminator is rewritten the same way.
 */
export function rewriteEntityId(
  id: string,
  aliases: Record<string, string>,
  ownerAliases: Record<string, string> = {},
): string {
  const repo = repoOfEntityId(id);
  if (repo === null) return id;
  const resolved = resolveRepoAlias(repo, aliases, ownerAliases);
  if (resolved === repo) return id;
  const colon = id.indexOf(":");
  const rest = id.slice(colon + 1);
  const at = rest.lastIndexOf("@");
  return at === -1 ? `${id.slice(0, colon)}:${resolved}` : `${id.slice(0, colon)}:${resolved}@${rest.slice(at + 1)}`;
}

function changedFields(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changed: string[] = [];
  for (const key of keys) {
    const left = key in before ? canonicalize(before[key]) : "";
    const right = key in after ? canonicalize(after[key]) : "";
    if (left !== right) changed.push(key);
  }
  return changed.sort(byCodeUnit);
}

function eventFor(entity: Entity, kind: DiffEventKind, previous?: Entity): DiffEvent {
  const base = {
    id: entity.id,
    kind,
    entity: entity.kind,
    repo: entity.repo,
    fingerprint: kind === "removed" ? null : entity.fingerprint,
    previousFingerprint:
      kind === "added" ? null : kind === "removed" ? entity.fingerprint : (previous?.fingerprint ?? null),
  };
  if (kind === "updated" && previous) {
    return {
      ...base,
      fields: changedFields(previous.fields, entity.fields),
      ...(previous.id !== entity.id ? { previousId: previous.id } : {}),
    };
  }
  return { ...base, fields: [] };
}

function compareEvents(a: DiffEvent, b: DiffEvent): number {
  return byCodeUnit(a.id, b.id) || byCodeUnit(a.kind, b.kind);
}

/** Diff two snapshots into added / updated / removed events with stable ids. */
export function diffSnapshots(from: Snapshot | null, to: Snapshot, options: DiffOptions = {}): DiffResult {
  const aliases = options.aliases ?? {};
  const ownerAliases = options.ownerAliases ?? {};
  const before = from === null ? new Map<string, Entity>() : entitiesFromSnapshot(from.payload);
  const after = entitiesFromSnapshot(to.payload);

  const events: DiffEvent[] = [];
  const renames: { from: string; to: string }[] = [];
  const pairedOldIds = new Set<string>();

  const addedIds = [...after.keys()].filter((id) => !before.has(id)).sort(byCodeUnit);
  const removedIds = [...before.keys()].filter((id) => !after.has(id)).sort(byCodeUnit);

  // Pair additions with removals whose id survives the alias table.
  const pairedNewIds = new Set<string>();
  for (const oldId of removedIds) {
    const rewritten = rewriteEntityId(oldId, aliases, ownerAliases);
    if (rewritten === oldId || !after.has(rewritten) || before.has(rewritten)) continue;
    if (pairedNewIds.has(rewritten)) continue;
    const previous = before.get(oldId) as Entity;
    const next = after.get(rewritten) as Entity;
    if (previous.kind !== next.kind) continue;
    pairedOldIds.add(oldId);
    pairedNewIds.add(rewritten);
    events.push(eventFor(next, "updated", previous));
    renames.push({ from: oldId, to: rewritten });
  }

  for (const id of addedIds) {
    if (pairedNewIds.has(id)) continue;
    events.push(eventFor(after.get(id) as Entity, "added"));
  }

  for (const id of removedIds) {
    if (pairedOldIds.has(id)) continue;
    events.push(eventFor(before.get(id) as Entity, "removed"));
  }

  const commonIds = [...after.keys()].filter((id) => before.has(id)).sort(byCodeUnit);
  for (const id of commonIds) {
    const previous = before.get(id) as Entity;
    const next = after.get(id) as Entity;
    if (previous.fingerprint !== next.fingerprint) {
      events.push(eventFor(next, "updated", previous));
    }
  }

  events.sort(compareEvents);

  const summary: DiffSummary = {
    added: events.filter((event) => event.kind === "added").length,
    updated: events.filter((event) => event.kind === "updated").length,
    removed: events.filter((event) => event.kind === "removed").length,
    renamed: events.filter((event) => event.previousId !== undefined).length,
    total: events.length,
  };

  return {
    schema: DIFF_SCHEMA,
    from: from?.id ?? null,
    to: to.id,
    changed: events.length > 0,
    summary,
    renames,
    events,
  };
}

/** One-line description used by the CLI and by trigger payloads. */
export function describeEvent(event: DiffEvent): string {
  const suffix = event.previousId ? ` (renamed from ${event.previousId})` : "";
  const fields = event.fields.length > 0 ? ` [${event.fields.join(", ")}]` : "";
  return `${event.kind.padEnd(7)} ${event.id}${fields}${suffix}`;
}
