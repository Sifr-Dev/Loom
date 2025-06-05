import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { buildSnapshot } from "../snapshot.ts";
import { describeEvent, diffSnapshots } from "../diff.ts";
import { isDigest } from "../digest.ts";
import { LoomError, EXIT } from "../errors.ts";
import { computeSnapshot } from "../pipeline.ts";
import type { SnapshotStore } from "../store.ts";
import { SNAPSHOT_SCHEMA, type Snapshot, type SnapshotPayload } from "../types.ts";
import type { FlagValue } from "../args.ts";
import type { LoomConfig } from "../config.ts";
import { isSet, flag, configFrom, fixtureFrom, loggerFor, out, reportFailure, storeFrom, tokenFrom, type CliContext } from "./context.ts";

export const DIFF_FLAGS = {
  config: "string",
  store: "string",
  fixture: "string",
  "token-env": "string",
  from: "string",
  to: "string",
  json: "boolean",
  quiet: "boolean",
  help: "boolean",
} as const;

function coercePayload(value: unknown): SnapshotPayload | null {
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record["schema"] === SNAPSHOT_SCHEMA && Array.isArray(record["repos"])) {
    return value as SnapshotPayload;
  }
  const nested = record["payload"];
  if (nested !== null && typeof nested === "object") return coercePayload(nested);
  return null;
}

/** Read a snapshot by reference: `HEAD`, a digest, or `file:<path>`. */
export async function loadSnapshotRef(store: SnapshotStore, reference: string, cwd: string): Promise<Snapshot> {
  if (reference === "HEAD") {
    const head = await store.head();
    if (head === null) {
      throw new LoomError("snapshot_missing", "store has no snapshot yet; run `loom sync` first", {
        store: store.root,
      });
    }
    return head;
  }
  if (isDigest(reference)) {
    return store.getSnapshot(reference);
  }
  if (reference.startsWith("file:")) {
    const path = resolve(cwd, reference.slice("file:".length));
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(path, "utf8"));
    } catch (error) {
      throw new LoomError("usage", `cannot read snapshot file ${path}: ${(error as Error).message}`, { path });
    }
    const payload = coercePayload(raw);
    if (payload === null) {
      throw new LoomError("usage", `file is not a Loom snapshot: ${path}`, { path });
    }
    return buildSnapshot(payload);
  }
  throw new LoomError("usage", `unknown snapshot reference: ${reference}`, { reference });
}

async function snapshotFor(
  ctx: CliContext,
  flags: Record<string, FlagValue>,
  config: LoomConfig,
  store: SnapshotStore,
  reference: string,
): Promise<Snapshot | null> {
  if (reference === "none") return null;
  if (reference === "remote" || reference === "fresh") {
    const computed = await computeSnapshot({
      config,
      fixtureDir: fixtureFrom(ctx, flags),
      token: tokenFrom(ctx, flags),
      ...(loggerFor(ctx, flags) ? { logger: loggerFor(ctx, flags) } : {}),
    });
    return computed.snapshot;
  }
  return loadSnapshotRef(store, reference, ctx.cwd);
}

export async function runDiffCommand(ctx: CliContext, flags: Record<string, FlagValue>): Promise<number> {
  const json = isSet(flags, "json");
  try {
    const { config } = await configFrom(ctx, flags);
    const store = await storeFrom(ctx, flags, config, { create: false });
    const fromRef = flag(flags, "from") ?? "HEAD";
    const toRef = flag(flags, "to") ?? "remote";

    const from = await snapshotFor(ctx, flags, config, store, fromRef);
    const to = await snapshotFor(ctx, flags, config, store, toRef);
    if (to === null) {
      throw new LoomError("usage", "--to cannot be none", { to: toRef });
    }

    const diff = diffSnapshots(from, to, { aliases: config.aliases });

    if (json) {
      out(ctx, JSON.stringify({ ok: true, ...diff, fromRef, toRef }));
    } else {
      out(
        ctx,
        `loom diff: ${from?.id ?? "none"} -> ${to.id} (${diff.summary.total} events: ${diff.summary.added} added, ${diff.summary.updated} updated, ${diff.summary.removed} removed, ${diff.summary.renamed} renamed)`,
      );
      for (const event of diff.events) out(ctx, `  ${describeEvent(event)}`);
    }

    return diff.changed ? EXIT.ok : EXIT.unchanged;
  } catch (error) {
    return reportFailure(ctx, error, json);
  }
}
