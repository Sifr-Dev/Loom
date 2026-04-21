import { EXIT, describeError, LoomError } from "../errors.ts";
import { aliasCycles } from "../config.ts";
import { FileCache } from "../github/cache.ts";
import type { SnapshotStore } from "../store.ts";
import { DeliveryLog } from "../webhook/delivery.ts";
import type { FlagValue } from "../args.ts";
import {
  isSet,
  configFrom,
  out,
  reportFailure,
  storeFrom,
  tokenFrom,
  type CliContext,
} from "./context.ts";

export const DOCTOR_FLAGS = {
  config: "string",
  store: "string",
  "token-env": "string",
  fix: "boolean",
  json: "boolean",
  quiet: "boolean",
  "log-format": "string",
  help: "boolean",
} as const;

type Check = { name: string; status: "ok" | "warn" | "fail"; detail: string };

function envName(key: string): string | null {
  return key.length > 0 ? key : null;
}

/**
 * Offline, actionable diagnostics. `doctor` never contacts GitHub; it reports
 * what a deployment would fail on and what merely deserves attention. With
 * `--fix` it quarantines corrupt caches and removes crash debris, never a
 * content-addressed object.
 */
export async function runDoctorCommand(ctx: CliContext, flags: Record<string, FlagValue>): Promise<number> {
  const json = isSet(flags, "json");
  const checks: Check[] = [];
  const add = (name: string, status: Check["status"], detail: string): void => {
    checks.push({ name, status, detail });
  };

  try {
    let config;
    try {
      const loaded = await configFrom(ctx, flags);
      config = loaded.config;
      add("config", "ok", loaded.path === null ? "defaults (no loom.config.json)" : loaded.path);
    } catch (error) {
      add("config", "fail", describeError(error).message);
      throw error;
    }

    const configured = config.repos.length + config.discovery.owners.length;
    add(
      "repositories",
      configured > 0 ? "ok" : "fail",
      configured > 0
        ? `${config.repos.length} explicit, ${config.discovery.owners.length} discovery owner(s): ${[
            ...config.repos,
            ...config.discovery.owners.map((owner) => `${owner}/*`),
          ].join(", ")}`
        : "none configured; add repos or discovery.owners",
    );
    add(
      "branches",
      "ok",
      `${config.branches.join(", ")} plus each repository's discovered default branch`,
    );

    const repoCycles = aliasCycles(config.aliases);
    add(
      "repo-aliases",
      repoCycles.length === 0 ? "ok" : "fail",
      repoCycles.length === 0
        ? `${Object.keys(config.aliases).length} entr${Object.keys(config.aliases).length === 1 ? "y" : "ies"}`
        : `cycle: ${repoCycles.map((cycle) => cycle.join(" -> ")).join("; ")}`,
    );
    const ownerCycles = aliasCycles(config.ownerAliases);
    add(
      "owner-aliases",
      ownerCycles.length === 0 ? "ok" : "fail",
      ownerCycles.length === 0
        ? `${Object.keys(config.ownerAliases).length} entr${Object.keys(config.ownerAliases).length === 1 ? "y" : "ies"}`
        : `cycle: ${ownerCycles.map((cycle) => cycle.join(" -> ")).join("; ")}`,
    );

    const store = await storeFrom(ctx, flags, config, { create: false });

    let recovery: Awaited<ReturnType<SnapshotStore["recover"]>> | null = null;
    if (isSet(flags, "fix")) {
      recovery = await store.recover();
    }

    let hasManifest = false;
    try {
      const manifest = await store.readManifest();
      hasManifest = manifest !== null;
      add("manifest", manifest === null ? "warn" : "ok", manifest === null ? "no snapshot yet; run `loom sync`" : manifest.snapshot);
    } catch (error) {
      add("manifest", "fail", describeError(error).message);
    }

    const verify = await store.verify();
    add(
      "store",
      verify.ok ? "ok" : hasManifest ? "fail" : "warn",
      verify.ok
        ? `${verify.objects} objects verified`
        : hasManifest
          ? verify.problems.join("; ")
          : "empty store; run `loom sync`",
    );

    const cache = await FileCache.inspect(store.cachePath);
    add(
      "http-cache",
      !cache.present ? "warn" : cache.valid ? "ok" : "fail",
      !cache.present
        ? "absent; the first sync pays full requests"
        : cache.valid
          ? `${cache.entries} validators`
          : "corrupt; `loom doctor --fix` will quarantine it",
    );

    const webhookSecretEnv = envName(config.webhook.secretEnv);
    if (webhookSecretEnv !== null) {
      const secret = ctx.env[webhookSecretEnv];
      add(
        "webhook-secret",
        secret && secret.length >= 16 ? "ok" : "warn",
        secret ? `${webhookSecretEnv} is set` : `${webhookSecretEnv} is not set; \`loom serve\` will refuse to start`,
      );
    }

    const token = tokenFrom(ctx, flags);
    add(
      "github-token",
      token ? "ok" : "warn",
      token ? "token present (redacted)" : "anonymous: 60 requests/hour; set GITHUB_TOKEN",
    );

    for (const [index, trigger] of config.triggers.entries()) {
      const required =
        trigger.kind === "vercel"
          ? [trigger.urlEnv]
          : trigger.kind === "github-dispatch"
            ? [trigger.tokenEnv]
            : [trigger.urlEnv, ...(trigger.secretEnv ? [trigger.secretEnv] : [])];
      const missing = required.filter((name) => !ctx.env[name]);
      add(
        `trigger[${index}:${trigger.kind}]`,
        missing.length === 0 ? "ok" : "warn",
        missing.length === 0 ? "environment ready" : `missing ${missing.join(", ")}`,
      );
    }

    try {
      const outbox = await store.readOutbox();
      add(
        "outbox",
        outbox === null ? "ok" : "warn",
        outbox === null
          ? "empty"
          : `pending ${outbox.snapshot} (attempt ${outbox.attempts}, next ${outbox.nextAttemptAt})`,
      );
    } catch (error) {
      add("outbox", "fail", describeError(error).message);
    }

    if (recovery !== null) {
      add(
        "recovery",
        recovery.warnings.length === 0 ? "ok" : "warn",
        recovery.warnings.length === 0
          ? `no action needed (${recovery.tempFilesRemoved} temp file(s) removed)`
          : `${recovery.warnings.join("; ")} (${recovery.tempFilesRemoved} temp file(s) removed)`,
      );
    }

    if (json) {
      out(ctx, JSON.stringify({ ok: checks.every((check) => check.status !== "fail"), checks }));
    } else {
      out(ctx, `loom doctor: ${checks.every((check) => check.status !== "fail") ? "ok" : "FAILED"}`);
      for (const check of checks) {
        const mark = check.status === "ok" ? "ok  " : check.status === "warn" ? "warn" : "FAIL";
        out(ctx, `  ${mark} ${check.name} — ${check.detail}`);
      }
    }

    return checks.some((check) => check.status === "fail") ? EXIT.verifyFailed : EXIT.ok;
  } catch (error) {
    if (json) {
      out(
        ctx,
        JSON.stringify({
          ok: false,
          checks,
          ...describeError(error),
        }),
      );
      return error instanceof LoomError ? error.exitCode : EXIT.failure;
    }
    return reportFailure(ctx, error, false);
  }
}
