import type { LoomConfig } from "./config.ts";
import { describeError, LoomError } from "./errors.ts";
import type { SnapshotStore } from "./store.ts";
import type { SyncOutcome } from "./pipeline.ts";
import { Metrics } from "./metrics.ts";
import { SyncQueue, type QueueStats } from "./queue.ts";
import type { WebhookDecision, WebhookReceiver } from "./webhook/receiver.ts";

export const WEBHOOK_RESPONSE_SCHEMA = "loom/webhook-response@1";

export type ServeHandlerDeps = {
  receiver: WebhookReceiver;
  config: LoomConfig;
  store: SnapshotStore;
  onSync: (decision: WebhookDecision) => Promise<SyncOutcome>;
  /** Reconciliation poll; when set, runs on `config.serve.pollIntervalSeconds`. */
  onPoll?: () => Promise<SyncOutcome>;
  logger?: (message: string, detail?: Record<string, unknown>) => void;
  now?: () => number;
  metrics?: Metrics;
  /** Inject a queue for tests; otherwise one is created from config. */
  queue?: SyncQueue;
};

export type ServeHandler = ((request: Request) => Promise<Response>) & {
  readonly metrics: Metrics;
  readonly queue: SyncQueue;
  drain: (timeoutMs?: number) => Promise<{ drained: boolean; stats: QueueStats }>;
  close: () => void;
  stats: () => { queue: QueueStats; startedAt: string };
};

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

function webhookBody(decision: WebhookDecision, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: WEBHOOK_RESPONSE_SCHEMA,
    ok: true,
    kind: decision.kind,
    event: decision.event,
    delivery: decision.delivery,
    ...extra,
  };
}

/**
 * HTTP surface of `loom serve`:
 *   GET  /healthz   liveness, current snapshot, queue depth
 *   GET  /readyz    readiness; 503 while draining or when the store is unreadable
 *   GET  /state     manifest summary
 *   GET  /metrics   Prometheus text
 *   POST <webhook>  verify -> dedupe -> enqueue -> serial sync -> trigger
 *
 * Webhooks return 202 once the sync is accepted by the queue. Backpressure is
 * explicit: a full queue answers 503 with Retry-After so GitHub retries later
 * instead of the process accumulating unbounded work.
 */
export function createHandler(deps: ServeHandlerDeps): ServeHandler {
  const log = deps.logger ?? (() => {});
  const metrics = deps.metrics ?? new Metrics();
  const startedAt = new Date().toISOString();
  let closing = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  const queue =
    deps.queue ??
    new SyncQueue({
      maxDepth: deps.config.serve.queueDepth,
      onDepth: (depth, active) => {
        metrics.gauge("loom_queue_depth", depth);
        metrics.gauge("loom_queue_active", active);
      },
    });

  const runJob = async (decision: WebhookDecision, producer: () => Promise<SyncOutcome>): Promise<SyncOutcome> => {
    const started = Date.now();
    const trigger = decision.delivery.startsWith("poll:") ? "poll" : "webhook";
    try {
      const outcome = await producer();
      metrics.increment("loom_sync_total", {
        trigger,
        status: outcome.status,
        changed: String(outcome.diff.changed),
      });
      metrics.gauge("loom_sync_duration_milliseconds", Date.now() - started);
      metrics.gauge("loom_snapshot_repositories", outcome.stats.repos, { snapshot: outcome.snapshot.id });
      return outcome;
    } catch (error) {
      metrics.increment("loom_sync_total", { trigger, status: "failed", changed: "unknown" });
      throw error;
    }
  };

  const runSync = (decision: WebhookDecision): Promise<SyncOutcome> =>
    runJob(decision, () => deps.onSync(decision));

  const handler = (async (request: Request): Promise<Response> => {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/healthz") {
      try {
        const manifest = await deps.store.readManifest();
        metrics.increment("loom_http_requests_total", { route: "/healthz", status: 200 });
        return json(200, {
          ok: true,
          service: "loom",
          closing,
          snapshot: manifest?.snapshot ?? null,
          createdAt: manifest?.createdAt ?? null,
          queue: queue.stats,
        });
      } catch (error) {
        const failure = describeError(error);
        metrics.increment("loom_http_requests_total", { route: "/healthz", status: 503 });
        return json(503, { ok: false, service: "loom", error: failure.code, message: failure.message });
      }
    }

    if (request.method === "GET" && url.pathname === "/readyz") {
      if (closing) {
        metrics.increment("loom_http_requests_total", { route: "/readyz", status: 503 });
        return json(503, { ok: false, closing: true });
      }
      try {
        await deps.store.readManifest();
        metrics.increment("loom_http_requests_total", { route: "/readyz", status: 200 });
        return json(200, { ok: true, queue: queue.stats });
      } catch (error) {
        const failure = describeError(error);
        metrics.increment("loom_http_requests_total", { route: "/readyz", status: 503 });
        return json(503, { ok: false, error: failure.code, message: failure.message });
      }
    }

    if (request.method === "GET" && url.pathname === "/state") {
      try {
        const manifest = await deps.store.readManifest();
        metrics.increment("loom_http_requests_total", { route: "/state", status: 200 });
        return json(200, { ok: true, manifest });
      } catch (error) {
        const failure = describeError(error);
        metrics.increment("loom_http_requests_total", { route: "/state", status: 503 });
        return json(503, { ok: false, error: failure.code, message: failure.message });
      }
    }

    if (request.method === "GET" && url.pathname === "/metrics") {
      metrics.gauge("loom_queue_depth", queue.stats.depth);
      metrics.gauge("loom_queue_active", queue.stats.active);
      metrics.increment("loom_http_requests_total", { route: "/metrics", status: 200 });
      return new Response(metrics.render(), {
        status: 200,
        headers: { "content-type": "text/plain; version=0.0.4; charset=utf-8", "cache-control": "no-store" },
      });
    }

    if (url.pathname !== deps.config.webhook.path) {
      metrics.increment("loom_http_requests_total", { route: "not_found", status: 404 });
      return json(404, { ok: false, error: "not_found" });
    }
    if (request.method !== "POST") {
      metrics.increment("loom_http_requests_total", { route: "webhook", status: 405 });
      return json(405, { ok: false, error: "method_not_allowed" }, { allow: "POST" });
    }

    const declared = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > deps.config.webhook.maxBodyBytes) {
      metrics.increment("loom_http_requests_total", { route: "webhook", status: 413 });
      return json(413, { ok: false, error: "payload_too_large" });
    }

    let body: Uint8Array;
    try {
      const buffer = new Uint8Array(await request.arrayBuffer());
      if (buffer.length > deps.config.webhook.maxBodyBytes) {
        metrics.increment("loom_http_requests_total", { route: "webhook", status: 413 });
        return json(413, { ok: false, error: "payload_too_large" });
      }
      body = buffer;
    } catch {
      metrics.increment("loom_http_requests_total", { route: "webhook", status: 400 });
      return json(400, { ok: false, error: "unreadable_body" });
    }

    let decision: WebhookDecision;
    try {
      decision = await deps.receiver.handle({ headers: request.headers, body });
    } catch (error) {
      const failure = describeError(error);
      log("webhook handler failed", { code: failure.code });
      metrics.increment("loom_http_requests_total", { route: "webhook", status: 500 });
      return json(500, { ok: false, error: failure.code });
    }

    if (decision.kind === "unauthorized") {
      metrics.increment("loom_webhook_total", { kind: decision.kind, event: decision.event });
      metrics.increment("loom_http_requests_total", { route: "webhook", status: 401 });
      return json(401, webhookBody(decision, { ok: false, reason: decision.reason }));
    }
    if (decision.kind === "invalid") {
      metrics.increment("loom_webhook_total", { kind: decision.kind, event: decision.event });
      metrics.increment("loom_http_requests_total", { route: "webhook", status: 400 });
      return json(400, webhookBody(decision, { ok: false, reason: decision.reason }));
    }
    if (decision.kind === "duplicate") {
      metrics.increment("loom_webhook_total", { kind: decision.kind, event: decision.event });
      metrics.increment("loom_http_requests_total", { route: "webhook", status: 202 });
      return json(202, webhookBody(decision, { reason: decision.reason }));
    }

    if (decision.kind === "ignored" || decision.action !== "sync") {
      await deps.receiver.markDelivered(decision);
      metrics.increment("loom_webhook_total", { kind: decision.kind, event: decision.event });
      metrics.increment("loom_http_requests_total", { route: "webhook", status: 202 });
      return json(202, webhookBody(decision, { reason: decision.reason, action: decision.action }));
    }

    if (closing) {
      metrics.increment("loom_http_requests_total", { route: "webhook", status: 503 });
      return json(503, webhookBody(decision, { ok: false, reason: "shutting down" }), { "retry-after": "5" });
    }

    const key = decision.delivery;
    const enqueued = queue.enqueue(key, async () => {
      const outcome = await runSync(decision);
      await deps.receiver.markDelivered(decision);
      return outcome;
    });

    if (enqueued.state === "full") {
      metrics.increment("loom_queue_rejected_total");
      metrics.increment("loom_http_requests_total", { route: "webhook", status: 503 });
      log("webhook rejected: queue full", { delivery: decision.delivery, depth: queue.stats.depth });
      return json(
        503,
        webhookBody(decision, {
          ok: false,
          error: "queue_full",
          reason: "sync queue is full; retry later",
          queue: queue.stats,
        }),
        { "retry-after": "5" },
      );
    }
    if (enqueued.state === "duplicate") {
      metrics.increment("loom_webhook_total", { kind: "duplicate", event: decision.event });
      metrics.increment("loom_http_requests_total", { route: "webhook", status: 202 });
      return json(202, webhookBody(decision, { kind: "duplicate", reason: "delivery already queued" }));
    }
    if (enqueued.state === "closed") {
      metrics.increment("loom_http_requests_total", { route: "webhook", status: 503 });
      return json(503, webhookBody(decision, { ok: false, reason: "shutting down" }), { "retry-after": "5" });
    }

    metrics.increment("loom_webhook_total", { kind: "accepted", event: decision.event });
    try {
      const outcome = await enqueued.promise;
      metrics.increment("loom_deploy_total", { changed: String(outcome.diff.changed) });
      metrics.increment("loom_http_requests_total", { route: "webhook", status: 202 });
      return json(
        202,
        webhookBody(decision, {
          action: "sync",
          repo: decision.repo,
          ref: decision.ref,
          changed: outcome.diff.changed,
          snapshot: outcome.snapshot.id,
          status: outcome.status,
          events: outcome.diff.summary,
          triggers: outcome.triggers.results.map((result) => ({
            kind: result.kind,
            ok: result.ok,
            status: result.status,
            skipped: result.skipped,
          })),
          outbox: outcome.outbox,
        }),
      );
    } catch (error) {
      const failure = describeError(error);
      const retryable =
        error instanceof LoomError &&
        (error.code === "rate_limit_exhausted" || error.code === "cancelled" || error.code === "lock_busy");
      const status = retryable ? 503 : 500;
      log("sync failed; delivery not recorded", { code: failure.code, delivery: decision.delivery });
      metrics.increment("loom_http_requests_total", { route: "webhook", status });
      return json(
        status,
        webhookBody(decision, { ok: false, error: failure.code, message: failure.message, hint: failure.hint }),
        status === 503 ? { "retry-after": "30" } : {},
      );
    }
  }) as ServeHandler;

  if (deps.onPoll && deps.config.serve.pollIntervalSeconds > 0) {
    const intervalMs = deps.config.serve.pollIntervalSeconds * 1000;
    pollTimer = setInterval(() => {
      if (closing) return;
      const decision: WebhookDecision = {
        kind: "accepted",
        event: "schedule",
        delivery: `poll:${Date.now()}`,
        action: "sync",
        repo: null,
        ref: null,
        payloadHash: "",
        reason: "reconciliation poll",
      };
      const enqueued = queue.enqueue(decision.delivery, () =>
        deps.onPoll
          ? runJob(decision, deps.onPoll)
          : runSync(decision),
      );
      if (enqueued.state === "full") {
        metrics.increment("loom_queue_rejected_total");
        log("poll skipped: queue full", { depth: queue.stats.depth });
      } else if (enqueued.state === "accepted") {
        enqueued.promise.catch((error: unknown) => {
          log("poll sync failed", { code: describeError(error).code });
        });
      }
    }, intervalMs);
    // A poller must not keep the process alive on its own; the server does.
    pollTimer.unref?.();
  }

  const close = (): void => {
    closing = true;
    if (pollTimer !== null) clearInterval(pollTimer);
    pollTimer = null;
    queue.close();
  };

  Object.defineProperty(handler, "metrics", { value: metrics });
  Object.defineProperty(handler, "queue", { value: queue });
  Object.defineProperty(handler, "drain", {
    value: (timeoutMs?: number) =>
      queue.drain(timeoutMs ?? deps.config.serve.shutdownTimeoutSeconds * 1000),
  });
  Object.defineProperty(handler, "close", { value: close });
  Object.defineProperty(handler, "stats", {
    value: () => ({ queue: queue.stats, startedAt }),
  });
  return handler;
}
