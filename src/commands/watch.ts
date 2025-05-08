import { EXIT } from "../errors.ts";
import { runSync } from "../pipeline.ts";
import type { FlagValue } from "../args.ts";
import { isSet, number, flag, configFrom, fixtureFrom, loggerFor, out, reportFailure, storeFrom, tokenFrom, type CliContext } from "./context.ts";
import { SYNC_FLAGS } from "./sync.ts";

export const WATCH_FLAGS = {
  ...SYNC_FLAGS,
  interval: "number",
  once: "boolean",
  "max-cycles": "number",
} as const;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Poll the source on an interval. Conditional requests make an unchanged cycle
 * cheap: GitHub answers 304 and the snapshot id stays the same, so no commit and
 * no trigger happens.
 */
export async function runWatchCommand(ctx: CliContext, flags: Record<string, FlagValue>): Promise<number> {
  try {
    const { config } = await configFrom(ctx, flags);
    const store = await storeFrom(ctx, flags, config);
    const fixture = fixtureFrom(ctx, flags);
    const intervalSeconds = number(flags, "interval") ?? config.watch.intervalSeconds;
    const once = isSet(flags, "once");
    const maxCycles = once ? 1 : (number(flags, "max-cycles") ?? Number.POSITIVE_INFINITY);
    const logger = loggerFor(ctx, flags);

    let cycle = 0;
    while (cycle < maxCycles) {
      cycle += 1;
      const outcome = await runSync({
        config,
        store,
        fixtureDir: fixture,
        token: tokenFrom(ctx, flags),
        dispatch: isSet(flags, "dispatch"),
        allowMissingTriggers: true,
        tolerateErrors: isSet(flags, "tolerate-errors"),
        env: ctx.env,
        ...(logger ? { logger } : {}),
      });
      out(
        ctx,
        `loom watch: cycle ${cycle} ${outcome.status} ${outcome.snapshot.id} (${outcome.notModified} not-modified, ${outcome.diff.summary.total} events)`,
      );
      const failed = outcome.triggers.results.some((result) => !result.ok && !result.dryRun);
      if (failed) return EXIT.failure;
      if (cycle >= maxCycles) break;
      if (!flag(flags, "once")) await sleep(Math.max(1, intervalSeconds) * 1000);
    }
    return EXIT.ok;
  } catch (error) {
    return reportFailure(ctx, error, isSet(flags, "json"));
  }
}
