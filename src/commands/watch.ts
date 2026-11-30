import { EXIT } from "../errors.ts";
import { runSync } from "../pipeline.ts";
import type { FlagValue } from "../args.ts";
import {
  isSet,
  number,
  configFrom,
  fixtureFrom,
  loggerFor,
  out,
  reportFailure,
  storeFrom,
  tokenFrom,
  type CliContext,
} from "./context.ts";
import { SYNC_FLAGS } from "./sync.ts";

export const WATCH_FLAGS = {
  ...SYNC_FLAGS,
  interval: "number",
  once: "boolean",
  "max-cycles": "number",
} as const;

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

/**
 * Poll the source on an interval. Conditional requests make an unchanged cycle
 * cheap: GitHub answers 304 and the snapshot id stays the same, so no commit and
 * no trigger happens. SIGINT/SIGTERM finish the current cycle, then exit 0.
 */
export async function runWatchCommand(ctx: CliContext, flags: Record<string, FlagValue>): Promise<number> {
  const controller = new AbortController();
  const onSignal = (): void => controller.abort();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    const { config } = await configFrom(ctx, flags);
    const store = await storeFrom(ctx, flags, config);
    const fixture = fixtureFrom(ctx, flags);
    const intervalSeconds = number(flags, "interval") ?? config.watch.intervalSeconds;
    const once = isSet(flags, "once");
    const maxCycles = once ? 1 : (number(flags, "max-cycles") ?? Number.POSITIVE_INFINITY);
    const logger = loggerFor(ctx, flags);

    let cycle = 0;
    let partial = false;
    while (cycle < maxCycles && !controller.signal.aborted) {
      cycle += 1;
      const outcome = await runSync({
        config,
        store,
        fixtureDir: fixture,
        token: tokenFrom(ctx, flags),
        dispatch: isSet(flags, "dispatch"),
        allowMissingTriggers: true,
        tolerateErrors: true,
        concurrency: number(flags, "concurrency") ?? undefined,
        lock: true,
        env: ctx.env,
        signal: controller.signal,
        ...(logger ? { logger } : {}),
      });
      if (outcome.status === "partial") partial = true;
      out(
        ctx,
        `loom watch: cycle ${cycle} ${outcome.status} ${outcome.snapshot.id} (${outcome.notModified} not-modified, ${outcome.diff.summary.total} events, ${outcome.errors.length} errors)`,
      );
      if (outcome.outbox.pending) {
        out(
          ctx,
          `loom watch: deploy pending for ${outcome.outbox.snapshot} (attempt ${outcome.outbox.attempts}, next ${outcome.outbox.nextAttemptAt})`,
        );
      }
      const failed = outcome.triggers.results.some(
        (result) => !result.ok && !result.dryRun && !result.skipped,
      );
      if (failed) return EXIT.failure;
      if (cycle >= maxCycles) break;
      if (!controller.signal.aborted) await sleep(Math.max(1, intervalSeconds) * 1000, controller.signal);
    }
    if (controller.signal.aborted) out(ctx, `loom watch: stopped after ${cycle} cycle(s)`);
    return partial ? EXIT.partial : EXIT.ok;
  } catch (error) {
    return reportFailure(ctx, error, isSet(flags, "json"));
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  }
}
