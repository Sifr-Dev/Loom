import type { LoomConfig } from "./config.ts";
import { describeError, LoomError } from "./errors.ts";
import type { SnapshotStore } from "./store.ts";
import type { SyncOutcome } from "./pipeline.ts";
import type { WebhookDecision, WebhookReceiver } from "./webhook/receiver.ts";

export const WEBHOOK_RESPONSE_SCHEMA = "loom/webhook-response@1";

export type ServeHandlerDeps = {
  receiver: WebhookReceiver;
  config: LoomConfig;
  store: SnapshotStore;
  onSync: (decision: WebhookDecision) => Promise<SyncOutcome>;
  logger?: (message: string, detail?: Record<string, unknown>) => void;
  now?: () => number;
};

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

/**
 * HTTP surface of `loom serve`:
 *   GET  /healthz   liveness and current snapshot
 *   GET  /state     manifest summary
 *   POST <webhook>  GitHub webhook: verify, dedupe, sync, trigger
 */
export function createHandler(deps: ServeHandlerDeps): (request: Request) => Promise<Response> {
  const inFlight = new Set<string>();
  const log = deps.logger ?? (() => {});

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/healthz") {
      const manifest = await deps.store.readManifest();
      return json(200, {
        ok: true,
        service: "loom",
        snapshot: manifest?.snapshot ?? null,
        createdAt: manifest?.createdAt ?? null,
      });
    }

    if (request.method === "GET" && url.pathname === "/state") {
      const manifest = await deps.store.readManifest();
      return json(200, { ok: true, manifest });
    }

    if (url.pathname !== deps.config.webhook.path) {
      return json(404, { ok: false, error: "not_found" });
    }
    if (request.method !== "POST") {
      return json(405, { ok: false, error: "method_not_allowed" }, { allow: "POST" });
    }

    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > deps.config.webhook.maxBodyBytes) {
      return json(413, { ok: false, error: "payload_too_large" });
    }

    let body: Uint8Array;
    try {
      body = new Uint8Array(await request.arrayBuffer());
    } catch {
      return json(400, { ok: false, error: "unreadable_body" });
    }

    let decision: WebhookDecision;
    try {
      decision = await deps.receiver.handle({ headers: request.headers, body });
    } catch (error) {
      const failure = describeError(error);
      log("webhook handler failed", { code: failure.code });
      return json(500, { ok: false, error: failure.code });
    }

    if (decision.kind === "unauthorized") {
      return json(401, {
        schema: WEBHOOK_RESPONSE_SCHEMA,
        ok: false,
        kind: decision.kind,
        event: decision.event,
        delivery: decision.delivery,
        reason: decision.reason,
      });
    }
    if (decision.kind === "invalid") {
      return json(400, {
        schema: WEBHOOK_RESPONSE_SCHEMA,
        ok: false,
        kind: decision.kind,
        event: decision.event,
        delivery: decision.delivery,
        reason: decision.reason,
      });
    }
    if (decision.kind === "duplicate") {
      return json(202, {
        schema: WEBHOOK_RESPONSE_SCHEMA,
        ok: true,
        kind: decision.kind,
        event: decision.event,
        delivery: decision.delivery,
        reason: decision.reason,
      });
    }
    if (decision.kind === "ignored") {
      await deps.receiver.markDelivered(decision);
      return json(202, {
        schema: WEBHOOK_RESPONSE_SCHEMA,
        ok: true,
        kind: decision.kind,
        event: decision.event,
        delivery: decision.delivery,
        reason: decision.reason,
      });
    }

    // Accepted. Sync only when the event is deploy-relevant.
    if (decision.action !== "sync") {
      await deps.receiver.markDelivered(decision);
      return json(200, {
        schema: WEBHOOK_RESPONSE_SCHEMA,
        ok: true,
        kind: decision.kind,
        event: decision.event,
        delivery: decision.delivery,
        action: decision.action,
        reason: decision.reason,
      });
    }

    if (inFlight.has(decision.delivery)) {
      return json(202, {
        schema: WEBHOOK_RESPONSE_SCHEMA,
        ok: true,
        kind: "duplicate",
        event: decision.event,
        delivery: decision.delivery,
        reason: "delivery already in flight",
      });
    }

    inFlight.add(decision.delivery);
    try {
      const outcome = await deps.onSync(decision);
      await deps.receiver.markDelivered(decision);
      return json(202, {
        schema: WEBHOOK_RESPONSE_SCHEMA,
        ok: true,
        kind: "accepted",
        event: decision.event,
        delivery: decision.delivery,
        action: "sync",
        repo: decision.repo,
        ref: decision.ref,
        changed: outcome.diff.changed,
        snapshot: outcome.snapshot.id,
        status: outcome.status,
        events: outcome.diff.summary,
      });
    } catch (error) {
      const failure = describeError(error);
      const status = error instanceof LoomError && error.code === "rate_limit_exhausted" ? 503 : 500;
      log("sync failed; delivery not recorded", { code: failure.code, delivery: decision.delivery });
      return json(status, {
        schema: WEBHOOK_RESPONSE_SCHEMA,
        ok: false,
        kind: "accepted",
        event: decision.event,
        delivery: decision.delivery,
        error: failure.code,
        message: failure.message,
      });
    } finally {
      inFlight.delete(decision.delivery);
    }
  };
}
