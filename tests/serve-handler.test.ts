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