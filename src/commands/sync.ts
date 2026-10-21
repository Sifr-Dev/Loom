import { describeEvent } from "../diff.ts";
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
import { Loom } from "../sdk.ts";
import { EXIT } from "../errors.ts";
import type { FlagValue } from "../args.ts";

export const SYNC_FLAGS = {
  config: "string",
  store: "string",
  fixture: "string",
  "token-env": "string",
  concurrency: "number",
  "dry-run": "boolean",
  dispatch: "boolean",
  json: "boolean",
  quiet: "boolean",
  "tolerate-errors": "boolean",
  "log-format": "string",
  help: "boolean",
} as const;

export async function runSyncCommand(ctx: CliContext, flags: Record<string, FlagValue>): Promise<number> {
  const json = isSet(flags, "json");
  try {
    const { config } = await configFrom(ctx, flags);
    const dryRun = isSet(flags, "dry-run");
    const store = await storeFrom(ctx, flags, config, { create: !dryRun });
    const fixture = fixtureFrom(ctx, flags);
    const logger = loggerFor(ctx, flags);

    const loom = Loom.attach(config, store, {
      token: tokenFrom(ctx, flags),
      env: ctx.env,
      fixtureDir: fixture,
      ...(logger ? { logger } : {}),
    });
    let outcome: Awaited<ReturnType<Loom["sync"]>>;
    try {
      outcome = await loom.sync({
        dryRun,
        dispatch: isSet(flags, "dispatch"),
        tolerateErrors: isSet(flags, "tolerate-errors"),
        lock: !dryRun,
        env: ctx.env,
        concurrency: number(flags, "concurrency") ?? undefined,
      });
    } finally {
      await loom.close();
    }

    if (json) {
      out(
        ctx,
        JSON.stringify({
          ok: true,
          dryRun,
          status: outcome.status,
          snapshot: outcome.snapshot.id,
          previous: outcome.previous?.id ?? null,
          changed: outcome.diff.changed,
          summary: outcome.diff.summary,
          events: outcome.diff.events,
          stats: outcome.stats,
          errors: outcome.errors,
          requests: outcome.requests,
          notModified: outcome.notModified,
          retries: outcome.retries,
          rateLimitWaits: outcome.rateLimitWaits,
          durationMs: outcome.durationMs,
          triggers: outcome.triggers,
          outbox: outcome.outbox,
          fixtureMissing: outcome.fixtureMissing,
        }),
      );
    } else {
      const label =
        outcome.status === "unchanged"
          ? "unchanged"
          : outcome.status === "would-change"
            ? "dry run: would change"
            : outcome.status === "partial"
              ? "created (partial)"
              : "created";
      out(
        ctx,
        `loom sync: ${label} ${outcome.snapshot.id} (${outcome.stats.repos} repos, ${outcome.stats.releases} releases, ${outcome.notModified} not-modified, ${outcome.durationMs}ms)`,
      );
      for (const event of outcome.diff.events) out(ctx, `  ${describeEvent(event)}`);
      for (const failure of outcome.errors) {
        out(
          ctx,
          `  repo ${failure.retained ? "retained (fetch failed)" : "missing"}: ${failure.repo} - ${failure.code}: ${failure.message}`,
        );
      }
      for (const result of outcome.triggers.results) {
        const mark = result.dryRun ? "plan" : result.skipped ? "skip" : result.ok ? "sent" : "fail";
        out(ctx, `  trigger ${mark} ${result.kind} ${result.target}${result.error ? ` - ${result.error}` : ""}`);
      }
      if (outcome.outbox.pending) {
        out(
          ctx,
          `  outbox pending for ${outcome.outbox.snapshot} (attempt ${outcome.outbox.attempts}, next ${outcome.outbox.nextAttemptAt})`,
        );
      }
      if (outcome.fixtureMissing.length > 0) {
        out(ctx, `  fixture routes missing: ${outcome.fixtureMissing.join(", ")}`);
      }
    }

    const triggerFailure = outcome.triggers.results.some(
      (result) => !result.ok && !result.dryRun && !result.skipped,
    );
    if (triggerFailure) return EXIT.failure;
    if (outcome.status === "partial") return EXIT.partial;
    return EXIT.ok;
  } catch (error) {
    return reportFailure(ctx, error, json);
  }
}
