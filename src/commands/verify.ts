import { EXIT } from "../errors.ts";
import type { FlagValue } from "../args.ts";
import { isSet, out, reportFailure, storeFrom, configFrom, type CliContext } from "./context.ts";

export const VERIFY_FLAGS = {
  config: "string",
  store: "string",
  json: "boolean",
  help: "boolean",
} as const;

export async function runVerifyCommand(ctx: CliContext, flags: Record<string, FlagValue>): Promise<number> {
  const json = isSet(flags, "json");
  try {
    const { config } = await configFrom(ctx, flags);
    const store = await storeFrom(ctx, flags, config, { create: false });
    const report = await store.verify();

    if (json) {
      out(ctx, JSON.stringify(report));
    } else {
      out(ctx, `loom verify: ${report.ok ? "ok" : "FAILED"} (${report.objects} objects, ${report.checks.length} checks)`);
      for (const check of report.checks) {
        out(ctx, `  ${check.ok ? "ok  " : "FAIL"} ${check.name} — ${check.detail}`);
      }
    }

    return report.ok ? EXIT.ok : EXIT.verifyFailed;
  } catch (error) {
    return reportFailure(ctx, error, json);
  }
}
