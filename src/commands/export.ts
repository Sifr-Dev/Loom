import { isAbsolute, relative, resolve } from "node:path";

import { EXIT, LoomError } from "../errors.ts";
import { canonicalize } from "../canonical.ts";
import { readTextIfExists, writeFileAtomic } from "../fs.ts";
import { computeSnapshot, ownerAliasesOf } from "../pipeline.ts";
import { buildSiteRecord, siteDigest } from "../site.ts";
import { renderSiteModule, type CuratedEntry } from "../site-module.ts";
import type { FlagValue } from "../args.ts";
import {
  isSet,
  flag,
  configFrom,
  fixtureFrom,
  loggerFor,
  out,
  reportFailure,
  storeFrom,
  tokenFrom,
  type CliContext,
} from "./context.ts";

export const EXPORT_FLAGS = {
  config: "string",
  store: "string",
  fixture: "string",
  "token-env": "string",
  source: "string",
  out: "string",
  /** `json` (default, the loom/site@1 wire record) or `ts` (typed module). */
  format: "string",
  /** Optional curated-enrichment JSON keyed by project id, for `--format ts`. */
  curated: "string",
  /** Import specifier written into a `--format ts` module. */
  package: "string",
  check: "boolean",
  json: "boolean",
  quiet: "boolean",
  "log-format": "string",
  help: "boolean",
} as const;

/** Print a path the way the operator typed it when it stays inside the cwd. */
function displayPath(cwd: string, path: string): string {
  const inside = relative(cwd, path);
  return inside.length > 0 && !inside.startsWith("..") && !isAbsolute(inside) ? inside : path;
}

async function readCurated(path: string): Promise<Record<string, CuratedEntry>> {
  const file = Bun.file(path);
  if (!(await file.exists())) throw new LoomError("usage", `curated file not found: ${path}`, { path });
  let parsed: unknown;
  try {
    parsed = await file.json();
  } catch (error) {
    throw new LoomError("usage", `curated file is not valid JSON: ${path}`, { reason: (error as Error).message });
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new LoomError("usage", "curated file must be an object keyed by project id");
  }
  const result: Record<string, CuratedEntry> = {};
  for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new LoomError("usage", `curated["${id}"] must be an object`, { id });
    }
    result[id] = entry as CuratedEntry;
  }
  return result;
}

/**
 * Emit the deterministic site-consumer record (`loom/site@1`).
 *
 * Default source is the committed snapshot (`head`), so a deploy job can export
 * without touching GitHub. `--source remote` recomputes from GitHub/fixture
 * without committing anything. `--check` exits 7 when the file on disk differs
 * from the current snapshot, which is the CI signal that a redeploy is due.
 */
export async function runExportCommand(ctx: CliContext, flags: Record<string, FlagValue>): Promise<number> {
  const json = isSet(flags, "json");
  try {
    const { config } = await configFrom(ctx, flags);
    const store = await storeFrom(ctx, flags, config, { create: false });
    const source = flag(flags, "source") ?? "head";
    const logger = loggerFor(ctx, flags);

    let snapshot;
    if (source === "head" || source === "HEAD") {
      snapshot = await store.head();
      if (snapshot === null) {
        throw new LoomError("snapshot_missing", "store has no snapshot; run `loom sync` first", {
          store: store.root,
        });
      }
    } else if (source === "remote" || source === "fresh") {
      const computed = await computeSnapshot({
        config,
        fixtureDir: fixtureFrom(ctx, flags),
        token: tokenFrom(ctx, flags),
        ...(logger ? { logger } : {}),
      });
      snapshot = computed.snapshot;
    } else {
      throw new LoomError("usage", `unknown export source: ${source}`, { source, allowed: ["head", "remote"] });
    }

    const record = buildSiteRecord(snapshot, {
      aliases: config.aliases,
      ownerAliases: { ...config.ownerAliases, ...ownerAliasesOf(snapshot) },
    });
    const digest = siteDigest(record);
    const format = (flag(flags, "format") ?? "json").toLowerCase();
    let bytes: string;
    if (format === "ts" || format === "module") {
      const curatedPath = flag(flags, "curated");
      const curated = curatedPath === null ? undefined : await readCurated(resolve(ctx.cwd, curatedPath));
      bytes = renderSiteModule(record, {
        ...(curated ? { curated } : {}),
        ...(flag(flags, "package") !== null ? { packageName: flag(flags, "package") as string } : {}),
      });
    } else if (format === "json") {
      bytes = `${canonicalize(record)}\n`;
    } else {
      throw new LoomError("usage", `unknown export format: ${format}`, { format, allowed: ["json", "ts"] });
    }

    const outPath = flag(flags, "out");
    if (isSet(flags, "check")) {
      if (outPath === null) throw new LoomError("usage", "--check requires --out <path>");
      const path = resolve(ctx.cwd, outPath);
      const existing = await readTextIfExists(path);
      const same = existing !== null && existing.trim() === bytes.trim();
      if (!json) {
        out(ctx, `loom export: ${same ? "up-to-date" : "stale"} ${displayPath(ctx.cwd, path)} (${digest})`);
      }
      return same ? EXIT.ok : EXIT.unchanged;
    }

    if (outPath !== null) {
      const path = resolve(ctx.cwd, outPath);
      await writeFileAtomic(path, bytes);
      if (!json) out(ctx, `loom export: wrote ${displayPath(ctx.cwd, path)} from ${snapshot.id} (${digest})`);
    }

    if (json) {
      out(ctx, bytes.trimEnd());
    } else if (outPath === null) {
      out(ctx, bytes.trimEnd());
    }
    if (!record.complete) {
      out(ctx, `loom export: warning: ${record.errors.length} repository error(s); record is incomplete`);
    }
    return EXIT.ok;
  } catch (error) {
    return reportFailure(ctx, error, json);
  }
}
