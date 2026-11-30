import { resolve } from "node:path";

import { EXIT, LoomError } from "../errors.ts";
import { canonicalize } from "../canonical.ts";
import { readTextIfExists, writeFileAtomic } from "../fs.ts";
import { computeSnapshot } from "../pipeline.ts";
import { buildSiteRecord, siteDigest } from "../site.ts";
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
  check: "boolean",
  json: "boolean",
  quiet: "boolean",
  "log-format": "string",
  help: "boolean",
} as const;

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

    const record = buildSiteRecord(snapshot, { aliases: config.aliases });
    const digest = siteDigest(record);
    const bytes = `${canonicalize(record)}\n`;

    const outPath = flag(flags, "out");
    if (isSet(flags, "check")) {
      if (outPath === null) throw new LoomError("usage", "--check requires --out <path>");
      const path = resolve(ctx.cwd, outPath);
      const existing = await readTextIfExists(path);
      const same = existing !== null && existing.trim() === bytes.trim();
      if (!json) {
        out(ctx, `loom export: ${same ? "up-to-date" : "stale"} ${path} (${digest})`);
      }
      return same ? EXIT.ok : EXIT.unchanged;
    }

    if (outPath !== null) {
      const path = resolve(ctx.cwd, outPath);
      await writeFileAtomic(path, bytes);
      if (!json) out(ctx, `loom export: wrote ${path} from ${snapshot.id} (${digest})`);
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
