import { describeEvent } from "../diff.ts";
import { isSet, flag, configFrom, fixtureFrom, loggerFor, out, reportFailure, storeFrom, tokenFrom, type CliContext } from "./context.ts";
import { runSync } from "../pipeline.ts";
import { EXIT } from "../errors.ts";
import type { FlagValue } from "../args.ts";

export const SYNC_FLAGS = {
  config: "string",
  store: "string",
  fixture: "string",
  "token-env": "string",
  "dry-run": "boolean",
  dispatch: "boolean",
  json: "boolean",
  quiet: "boolean",
  "tolerate-errors": "boolean",
  help: "boolean",
} as const;

export async function runSyncCommand(ctx: CliContext, flags: Record<string, FlagValue>): Promise<number> {
  const json = isSet(flags, "json");
  try {
    const { config } = await configFrom(ctx, flags);
    const dryRun = isSet(flags, "dry-run");
    const store = await storeFrom(ctx, flags, config, { create: !dryRun });
    const fixture = fixtureFrom(ctx, flags);

    const outcome = await runSync({
      config,
      store,
      fixtureDir: fixture,
      token: tokenFrom(ctx, flags),
      dryRun,
      dispatch: isSet(flags, "dispatch"),
      tolerateErrors: isSet(flags, "tolerate-errors"),
      env: ctx.env,
      ...(loggerFor(ctx, flags) ? { logger: loggerFor(ctx, flags) } : {}),
    });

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
          requests: outcome.requests,
          notModified: outcome.notModified,
          triggers: outcome.triggers,
          fixtureMissing: outcome.fixtureMissing,
        }),
      );
    } else {
      const label =
        outcome.status === "unchanged"
          ? "unchanged"
          : outcome.status === "would-change"
            ? "dry run: would change"
            : "created";
      out(
        ctx,
        `loom sync: ${label} ${outcome.snapshot.id} (${outcome.stats.repos} repos, ${outcome.stats.releases} releases, ${outcome.notModified} not-modified)`,
      );
      for (const event of outcome.diff.events) out(ctx, `  ${describeEvent(event)}`);
      for (const result of outcome.triggers.results) {
        const mark = result.dryRun ? "plan" : result.ok ? "sent" : "fail";
        out(ctx, `  trigger ${mark} ${result.kind} ${result.target}${result.error ? ` — ${result.error}` : ""}`);
      }
      if (outcome.fixtureMissing.length > 0) {
        out(ctx, `  fixture routes missing: ${outcome.fixtureMissing.join(", ")}`);
      }
    }

    const triggerFailure = outcome.triggers.results.some((result) => !result.ok && !result.dryRun);
    return triggerFailure ? EXIT.failure : EXIT.ok;
  } catch (error) {
    return reportFailure(ctx, error, json);
  }
}

void flag;
