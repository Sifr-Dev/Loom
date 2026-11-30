import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { EXIT } from "../errors.ts";
import { computeSnapshot } from "../pipeline.ts";
import type { FlagValue } from "../args.ts";
import { isSet, flag, configFrom, fixtureFrom, loggerFor, out, reportFailure, storeFrom, tokenFrom, type CliContext } from "./context.ts";

export const SNAPSHOT_FLAGS = {
  config: "string",
  store: "string",
  fixture: "string",
  "token-env": "string",
  out: "string",
  write: "boolean",
  json: "boolean",
  quiet: "boolean",
  help: "boolean",
} as const;

/** Read the source and print or write the snapshot without committing it. */
export async function runSnapshotCommand(ctx: CliContext, flags: Record<string, FlagValue>): Promise<number> {
  const json = isSet(flags, "json");
  try {
    const { config } = await configFrom(ctx, flags);
    const logger = loggerFor(ctx, flags);
    const computed = await computeSnapshot({
      config,
      fixtureDir: fixtureFrom(ctx, flags),
      token: tokenFrom(ctx, flags),
      tolerateErrors: isSet(flags, "tolerate-errors"),
      ...(logger ? { logger } : {}),
    });

    const outPath = flag(flags, "out");
    if (outPath) {
      const path = resolve(ctx.cwd, outPath);
      await writeFile(path, `${JSON.stringify(computed.payload, null, 2)}\n`, "utf8");
      out(ctx, `loom snapshot: wrote ${path}`);
    }

    if (isSet(flags, "write")) {
      const store = await storeFrom(ctx, flags, config);
      const lock = await store.acquireLock();
      try {
        const manifest = await store.commit(computed.snapshot, { source: computed.snapshot.payload.source });
        out(ctx, `loom snapshot: committed ${manifest.snapshot} -> ${store.manifestPath}`);
      } finally {
        await lock.release();
      }
    }

    if (json) {
      out(ctx, JSON.stringify(computed.payload));
    } else if (!outPath) {
      out(
        ctx,
        `loom snapshot: ${computed.snapshot.id} (${computed.stats.repos} repos, ${computed.stats.releases} releases, ${computed.stats.languages} languages)`,
      );
      out(ctx, JSON.stringify(computed.payload, null, 2));
    }

    return EXIT.ok;
  } catch (error) {
    return reportFailure(ctx, error, json);
  }
}
