import { EXIT } from "../errors.ts";
import { migrateStore } from "../migrate.ts";
import type { FlagValue } from "../args.ts";
import { isSet, configFrom, out, reportFailure, storeFrom, type CliContext } from "./context.ts";

export const MIGRATE_FLAGS = {
  config: "string",
  store: "string",
  json: "boolean",
  help: "boolean",
} as const;

export async function runMigrateCommand(ctx: CliContext, flags: Record<string, FlagValue>): Promise<number> {
  const json = isSet(flags, "json");
  try {
    const { config } = await configFrom(ctx, flags);
    const store = await storeFrom(ctx, flags, config, { create: false });
    const report = await migrateStore(store);
    if (json) {
      out(ctx, JSON.stringify(report));
    } else {
      out(ctx, `loom migrate: ${report.ok ? "ok" : "FAILED"} ${report.store}`);
      for (const step of report.steps) {
        out(ctx, `  ${step.action.padEnd(10)} ${step.component} ${step.from} -> ${step.to}`);
      }
    }
    return report.ok ? EXIT.ok : EXIT.failure;
  } catch (error) {
    return reportFailure(ctx, error, json);
  }
}
