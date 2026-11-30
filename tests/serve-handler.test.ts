import { afterEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { loadConfig } from "../src/config.ts";
import { SnapshotStore } from "../src/store.ts";
import { createHandler } from "../src/serve-handler.ts";
import { DeliveryLog } from "../src/webhook/delivery.ts";
import { WebhookReceiver } from "../src/webhook/receiver.ts";
import { signBody } from "../src/webhook/signature.ts";
import type { SyncOutcome } from "../src/pipeline.ts";
import { FIXTURE_DIR, tempDir } from "./helpers.ts";

const SECRET = "serve-test-secret-0123456789";
const dirs: string[] = [];

afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop() as string, { recursive: true, force: true });
});

async function harness(
  options: {
    onSync?: () => Promise<SyncOutcome>;
    onPoll?: () => Promise<SyncOutcome>;
    failFirst?: number;
    queueDepth?: number;
    pollIntervalSeconds?: number;
  } = {},
) {
  const dir = tempDir("loom-serve-");
  dirs.push(dir);
  const config = await loadConfig(null);
  config.repos = ["Sifr-Dev/Stele"];
  config.store = join(dir, "store");
  config.webhook.path = "/webhook";
  config.serve.queueDepth = options.queueDepth ?? 32;
  config.serve.pollIntervalSeconds = options.pollIntervalSeconds ?? 0;

  const store = await SnapshotStore.open(config.store);
  const deliveries = await DeliveryLog.open(join(dir, "webhook-state.json"));
  const receiver = new WebhookReceiver({ secrets: [SECRET], deliveries, branches: ["main"] });

  let syncs = 0;
  let failures = options.failFirst ?? 0;
  const outcome = {
    status: "created",
    snapshot: { id: "sha256:" + "a".repeat(64), payload: {} },
    previous: null,
    diff: {
      schema: "loom/diff@1",
      from: null,
      to: "sha256:" + "a".repeat(64),
      changed: true,
      summary: { added: 1, updated: 0, removed: 0, renamed: 0, total: 1 },
      renames: [],
      events: [],
    },
    manifest: null,
    stats: { repos: 1, releases: 0, languages: 0, errors: 0 },
    triggers: { plans: [], results: [] },
    requests: 1,
    notModified: 0,
    fixtureMissing: [],
  } as unknown as SyncOutcome;

  const handler = createHandler({
    receiver,
    config,
    store,
    onSync: async () => {
      syncs += 1;
      if (failures > 0) {
        failures -= 1;
        throw new Error("sync exploded");
      }
      return options.onSync ? options.onSync() : outcome;
    },
    ...(options.onPoll ? { onPoll: options.onPoll } : {}),
  });

  return {
    handler,
    store,
    syncs: () => syncs,
    base: "http://loom.test",
    fixture: FIXTURE_DIR,
  };
}

function pushRequest(base: string, delivery: string, body: unknown = { repository: { full_name: "Sifr-Dev/Stele" }, ref: "refs/heads/main" }) {
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  return new Request(`${base}/webhook`, {
    method: "POST",
    headers: new Headers({
      "content-type": "application/json",
      "x-github-event": "push",
      "x-github-delivery": delivery,
      "x-hub-signature-256": signBody(SECRET, bytes),
    }),
    body: bytes,
  });
}

describe("serve handler", () => {
  test("healthz reports the current snapshot", async () => {
    const { handler, base } = await harness();
    const response = await handler(new Request(`${base}/healthz`));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; snapshot: string | null };
    expect(body.ok).toBe(true);
    expect(body.snapshot).toBeNull();
  });

  test("readyz is 200 when healthy, 503 when the store is unreadable, 503 while draining", async () => {
    const { handler, base, store } = await harness();
    const healthy = await handler(new Request(`${base}/readyz`));
    expect(healthy.status).toBe(200);
    expect(((await healthy.json()) as { ok: boolean }).ok).toBe(true);

    const original = store.readManifest.bind(store);
    store.readManifest = async () => {
      throw new Error("store unreadable");
    };
    const unreadable = await handler(new Request(`${base}/readyz`));
    expect(unreadable.status).toBe(503);
    expect(((await unreadable.json()) as { ok: boolean }).ok).toBe(false);
    store.readManifest = original;

    handler.close();
    const draining = await handler(new Request(`${base}/readyz`));
    expect(draining.status).toBe(503);
    expect(((await draining.json()) as { closing: boolean }).closing).toBe(true);
  });

  test("unknown paths are 404 and GET on the webhook path is 405", async () => {
    const { handler, base } = await harness();
    expect((await handler(new Request(`${base}/nope`))).status).toBe(404);
    expect((await handler(new Request(`${base}/webhook`))).status).toBe(405);
  });

  test("an unsigned request is 401 and never syncs", async () => {
    const { handler, base, syncs } = await harness();
    const request = new Request(`${base}/webhook`, {
      method: "POST",
      headers: new Headers({ "x-github-event": "push", "x-github-delivery": "d-unsigned" }),
      body: "{}",
    });
    expect((await handler(request)).status).toBe(401);
    expect(syncs()).toBe(0);
  });

  test("an accepted push syncs once and returns 202", async () => {
    const { handler, base, syncs } = await harness();
    const response = await handler(pushRequest(base, "d-1"));
    expect(response.status).toBe(202);
    const body = (await response.json()) as { ok: boolean; changed: boolean; status: string };
    expect(body.ok).toBe(true);
    expect(body.changed).toBe(true);
    expect(body.status).toBe("created");
    expect(syncs()).toBe(1);
  });

  test("a redelivered delivery id does not sync again", async () => {
    const { handler, base, syncs } = await harness();
    await handler(pushRequest(base, "d-repeat"));
    const second = await handler(pushRequest(base, "d-repeat"));
    expect(second.status).toBe(202);
    const body = (await second.json()) as { kind: string };
    expect(body.kind).toBe("duplicate");
    expect(syncs()).toBe(1);
  });

  test("a failed sync is not recorded, so GitHub can retry it", async () => {
    const { handler, base, syncs } = await harness({ failFirst: 1 });
    expect((await handler(pushRequest(base, "d-retry"))).status).toBe(500);
    expect((await handler(pushRequest(base, "d-retry"))).status).toBe(202);
    expect(syncs()).toBe(2);
  });

  test("an ignored event is acknowledged without a sync", async () => {
    const { handler, base, syncs } = await harness();
    const bytes = new TextEncoder().encode(JSON.stringify({ repository: { full_name: "Sifr-Dev/Stele" } }));
    const request = new Request(`${base}/webhook`, {
      method: "POST",
      headers: new Headers({
        "x-github-event": "workflow_run",
        "x-github-delivery": "d-ignored",
        "x-hub-signature-256": signBody(SECRET, bytes),
      }),
      body: bytes,
    });
    const response = await handler(request);
    expect(response.status).toBe(202);
    expect(((await response.json()) as { kind: string }).kind).toBe("ignored");
    expect(syncs()).toBe(0);
  });

  test("state exposes the manifest", async () => {
    const { handler, base } = await harness();
    const response = await handler(new Request(`${base}/state`));
    expect(response.status).toBe(200);
    expect(((await response.json()) as { ok: boolean }).ok).toBe(true);
  });

  test("metrics expose counters, queue depth, and snapshot gauges", async () => {
    const { handler, base } = await harness();
    await handler(pushRequest(base, "d-metrics"));
    const response = await handler(new Request(`${base}/metrics`));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain("loom_http_requests_total");
    expect(text).toContain("loom_sync_total");
    expect(text).toContain("loom_queue_depth");
    expect(text).toContain("loom_snapshot_repositories");
    expect(text).toContain('route="webhook"');
  });

  test("a full queue answers 503 with backpressure instead of unbounded work", async () => {
    let release!: () => void;
    const blocker = new Promise<void>((resolve) => {
      release = resolve;
    });
    let runs = 0;
    const { handler, base } = await harness({
      queueDepth: 1,
      onSync: async () => {
        runs += 1;
        await blocker;
        return {
          status: "created",
          snapshot: { id: "sha256:" + "b".repeat(64), payload: {} },
          previous: null,
          diff: {
            schema: "loom/diff@1",
            from: null,
            to: "sha256:" + "b".repeat(64),
            changed: true,
            summary: { added: 1, updated: 0, removed: 0, renamed: 0, total: 1 },
            renames: [],
            events: [],
          },
          manifest: null,
          stats: { repos: 1, releases: 0, languages: 0, errors: 0 },
          errors: [],
          triggers: { plans: [], results: [], deferred: false },
          outbox: { pending: false, snapshot: null, attempts: 0, nextAttemptAt: null },
          requests: 1,
          notModified: 0,
          retries: 0,
          rateLimitWaits: 0,
          durationMs: 1,
          fixtureMissing: [],
        } as unknown as SyncOutcome;
      },
    });

    const first = handler(pushRequest(base, "d-block-1"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = handler(pushRequest(base, "d-block-2"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const third = await handler(pushRequest(base, "d-block-3"));
    expect(third.status).toBe(503);
    expect(third.headers.get("retry-after")).toBe("5");
    release();
    expect((await first).status).toBe(202);
    expect((await second).status).toBe(202);
    expect(runs).toBe(2);
  });

  test("reconciliation polling enqueues a sync when webhooks are missed", async () => {
    let polls = 0;
    const outcome = {
      status: "unchanged",
      snapshot: { id: "sha256:" + "c".repeat(64), payload: {} },
      previous: null,
      diff: {
        schema: "loom/diff@1",
        from: null,
        to: "sha256:" + "c".repeat(64),
        changed: false,
        summary: { added: 0, updated: 0, removed: 0, renamed: 0, total: 0 },
        renames: [],
        events: [],
      },
      manifest: null,
      stats: { repos: 0, releases: 0, languages: 0, errors: 0 },
      errors: [],
      triggers: { plans: [], results: [], deferred: false },
      outbox: { pending: false, snapshot: null, attempts: 0, nextAttemptAt: null },
      requests: 0,
      notModified: 0,
      retries: 0,
      rateLimitWaits: 0,
      durationMs: 1,
      fixtureMissing: [],
    } as unknown as SyncOutcome;
    const { handler } = await harness({
      pollIntervalSeconds: 0.01,
      onPoll: async () => {
        polls += 1;
        return outcome;
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    handler.close();
    await handler.drain(1000);
    expect(polls).toBeGreaterThanOrEqual(1);
    expect(handler.stats().queue.enqueued).toBeGreaterThanOrEqual(1);
  });
});

