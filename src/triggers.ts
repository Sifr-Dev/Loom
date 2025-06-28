import type { TriggerConfig } from "./config.ts";
import type { DiffResult } from "./diff.ts";
import { LoomError } from "./errors.ts";
import { redactUrl } from "./secrets.ts";
import { signBody } from "./webhook/signature.ts";
import type { FetchLike } from "./github/client.ts";
import { combineSignals } from "./concurrency.ts";

export const TRIGGER_SCHEMA = "loom/trigger@1";
export const TRIGGER_EVENT_HEADER = "X-Loom-Event";
export const TRIGGER_SIGNATURE_HEADER = "X-Loom-Signature-256";
export const TRIGGER_DELIVERY_HEADER = "X-Loom-Delivery";
export const TRIGGER_ATTEMPT_HEADER = "X-Loom-Attempt";

export type TriggerEnv = Record<string, string | undefined>;

export type TriggerContext = {
  diff: DiffResult;
  env?: TriggerEnv;
  dryRun: boolean;
  fetch?: FetchLike;
  timeoutMs?: number;
  /** Stable per-snapshot key so a consumer can make dispatches idempotent. */
  idempotencyKey?: string;
  attempt?: number;
  signal?: AbortSignal;
  logger?: (message: string, detail?: Record<string, unknown>) => void;
};

export type TriggerPlan = {
  index: number;
  kind: TriggerConfig["kind"];
  /** Real URL. Never logged; use `publicPlan` when reporting. */
  url: string | null;
  /** Redacted target, safe to log and serialise. */
  target: string;
  method: "POST";
  headers: Record<string, string>;
  body: string | null;
  /** Environment variable that must be set; when missing the trigger cannot run. */
  requiresEnv: string | null;
  ready: boolean;
  skipReason: string | null;
};

export type PublicTriggerPlan = Omit<TriggerPlan, "url">;

export type TriggerResult = {
  index: number;
  kind: TriggerConfig["kind"];
  target: string;
  ok: boolean;
  status: number | null;
  dryRun: boolean;
  skipped: boolean;
  error: string | null;
};

const MAX_EVENTS = 50;

/** Strip the secret-bearing URL from a plan before it is printed. */
export function publicPlan(plan: TriggerPlan): PublicTriggerPlan {
  const { url: _url, ...rest } = plan;
  return rest;
}

export function triggerPayload(diff: DiffResult, context: Partial<TriggerContext> = {}): Record<string, unknown> {
  return {
    schema: TRIGGER_SCHEMA,
    delivery: context.idempotencyKey ?? null,
    attempt: context.attempt ?? null,
    snapshot: diff.to,
    previousSnapshot: diff.from,
    changed: diff.changed,
    summary: diff.summary,
    events: diff.events.slice(0, MAX_EVENTS),
    truncated: diff.events.length > MAX_EVENTS,
  };
}

function envValue(env: TriggerEnv, name: string): string | null {
  const value = env[name];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function deliveryHeaders(context: TriggerContext): Record<string, string> {
  const headers: Record<string, string> = {};
  if (context.idempotencyKey) headers[TRIGGER_DELIVERY_HEADER] = context.idempotencyKey;
  if (context.attempt !== undefined) headers[TRIGGER_ATTEMPT_HEADER] = String(context.attempt);
  return headers;
}

/**
 * Resolve triggers into concrete requests without performing them. Secrets are
 * read from the environment by name and never copied into the returned plan.
 */
export function planTriggers(configs: readonly TriggerConfig[], context: TriggerContext): TriggerPlan[] {
  const env = context.env ?? process.env;
  const body = JSON.stringify(triggerPayload(context.diff, context));
  const delivery = deliveryHeaders(context);

  return configs.map((config, index) => {
    const base = { index, kind: config.kind, method: "POST" as const, body };

    switch (config.kind) {
      case "vercel": {
        const url = envValue(env, config.urlEnv);
        return {
          ...base,
          url,
          target: url ? redactUrl(url) : `<${config.urlEnv}>`,
          headers: { "content-type": "application/json", ...delivery },
          body: null,
          requiresEnv: config.urlEnv,
          ready: url !== null,
          skipReason: url === null ? `missing environment variable ${config.urlEnv}` : null,
        };
      }
      case "github-dispatch": {
        const token = envValue(env, config.tokenEnv);
        return {
          ...base,
          url: `https://api.github.com/repos/${config.repo}/dispatches`,
          target: `https://api.github.com/repos/${config.repo}/dispatches`,
          headers: {
            "content-type": "application/json",
            accept: "application/vnd.github+json",
            authorization: token ? "Bearer <redacted>" : "<missing>",
            "x-github-api-version": "2025-01-06",
            ...delivery,
          },
          body: JSON.stringify({
            event_type: config.eventType,
            client_payload: triggerPayload(context.diff, context),
          }),
          requiresEnv: config.tokenEnv,
          ready: token !== null,
          skipReason: token === null ? `missing environment variable ${config.tokenEnv}` : null,
        };
      }
      case "webhook": {
        const url = envValue(env, config.urlEnv);
        const secret = config.secretEnv ? envValue(env, config.secretEnv) : null;
        const headers: Record<string, string> = {
          "content-type": "application/json",
          "user-agent": "loom-sync/0.1",
          [TRIGGER_EVENT_HEADER]: "loom.snapshot",
          ...delivery,
        };
        if (secret) headers[TRIGGER_SIGNATURE_HEADER] = signBody(secret, body);
        const missing = url === null ? config.urlEnv : config.secretEnv && secret === null ? config.secretEnv : null;
        return {
          ...base,
          url,
          target: url ? redactUrl(url) : `<${config.urlEnv}>`,
          headers,
          requiresEnv: missing,
          ready: missing === null,
          skipReason: missing === null ? null : `missing environment variable ${missing}`,
        };
      }
    }
  });
}

/** Execute a plan. In dry-run mode nothing leaves the process. */
export async function dispatchPlan(plans: readonly TriggerPlan[], context: TriggerContext): Promise<TriggerResult[]> {
  const doFetch: FetchLike = context.fetch ?? ((input, init) => fetch(input, init));
  const env = context.env ?? process.env;
  const results: TriggerResult[] = [];

  for (const plan of plans) {
    if (context.dryRun) {
      results.push({
        index: plan.index,
        kind: plan.kind,
        target: plan.target,
        ok: true,
        status: null,
        dryRun: true,
        skipped: false,
        error: null,
      });
      continue;
    }
    if (!plan.ready || plan.url === null) {
      results.push({
        index: plan.index,
        kind: plan.kind,
        target: plan.target,
        ok: false,
        status: null,
        dryRun: false,
        skipped: true,
        error: plan.skipReason,
      });
      continue;
    }

    const headers = new Headers(plan.headers);
    if (plan.kind === "github-dispatch") {
      const token = plan.requiresEnv ? envValue(env, plan.requiresEnv) : null;
      if (!token) {
        results.push({
          index: plan.index,
          kind: plan.kind,
          target: plan.target,
          ok: false,
          status: null,
          dryRun: false,
          skipped: true,
          error: `missing environment variable ${plan.requiresEnv ?? "token"}`,
        });
        continue;
      }
      headers.set("authorization", `Bearer ${token}`);
    }

    try {
      const response = await doFetch(plan.url, {
        method: "POST",
        headers,
        body: plan.body,
        signal: combineSignals([context.signal, AbortSignal.timeout(context.timeoutMs ?? 15_000)]),
      });
      const ok = response.status >= 200 && response.status < 300;
      context.logger?.("trigger dispatched", { kind: plan.kind, target: plan.target, status: response.status });
      results.push({
        index: plan.index,
        kind: plan.kind,
        target: plan.target,
        ok,
        status: response.status,
        dryRun: false,
        skipped: false,
        error: ok ? null : `HTTP ${response.status}`,
      });
    } catch (error) {
      context.logger?.("trigger failed", { kind: plan.kind, target: plan.target, error: (error as Error).message });
      results.push({
        index: plan.index,
        kind: plan.kind,
        target: plan.target,
        ok: false,
        status: null,
        dryRun: false,
        skipped: false,
        error: (error as Error).message,
      });
    }
  }

  return results;
}

/**
 * Run every configured trigger. Dry-run plans are reported but never sent.
 * A missing secret is a hard error unless `allowMissing` is set.
 */
export async function dispatchTriggers(
  configs: readonly TriggerConfig[],
  context: TriggerContext & { allowMissing?: boolean },
): Promise<{ plans: PublicTriggerPlan[]; results: TriggerResult[] }> {
  const plans = planTriggers(configs, context);
  if (!context.allowMissing && !context.dryRun) {
    const missing = plans.filter((plan) => !plan.ready);
    if (missing.length > 0) {
      throw new LoomError("secret_missing", missing[0]?.skipReason ?? "trigger is not configured", {
        targets: missing.map((plan) => plan.kind),
      });
    }
  }
  const results = await dispatchPlan(plans, context);
  return { plans: plans.map(publicPlan), results };
}
