import { afterEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { DeliveryLog } from "../src/webhook/delivery.ts";
import { WebhookReceiver } from "../src/webhook/receiver.ts";
import {
  signBody,
  timingSafeHexEqual,
  verifySignature,
} from "../src/webhook/signature.ts";
import { readFileSync } from "node:fs";
import { tempDir } from "./helpers.ts";

const SECRET = "test-secret-value-0123456789";
const paths: string[] = [];

afterEach(async () => {
  while (paths.length > 0) await rm(paths.pop() as string, { recursive: true, force: true });
});

function tempState(): string {
  const dir = tempDir("loom-hook-");
  paths.push(dir);
  return join(dir, "webhook-state.json");
}

const pushPayload = () => JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures", "webhook", "push-main.json"), "utf8"));
const renamePayload = () => JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures", "webhook", "repository-renamed.json"), "utf8"));

function encode(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

function signedHeaders(body: Uint8Array, event: string, delivery: string, secret = SECRET): Headers {
  return new Headers({
    "x-github-event": event,
    "x-github-delivery": delivery,
    "x-hub-signature-256": signBody(secret, body),
  });
}

async function receiver(options: { secrets?: string[]; branches?: string[]; repoAllowed?: (repo: string) => boolean } = {}) {
  const log = await DeliveryLog.open(tempState());
  return new WebhookReceiver({
    secrets: options.secrets ?? [SECRET],
    deliveries: log,
    ...(options.branches ? { branches: options.branches } : {}),
    ...(options.repoAllowed ? { repoAllowed: options.repoAllowed } : {}),
  });
}

describe("HMAC signatures", () => {
  test("accepts a valid sha256 signature", () => {
    const body = encode({ hello: "world" });
    const result = verifySignature({ secret: SECRET, body, signature: signBody(SECRET, body) });
    expect(result.valid).toBe(true);
  });

  test("rejects a signature made with another secret", () => {
    const body = encode({ hello: "world" });
    const result = verifySignature({ secret: SECRET, body, signature: signBody("other-secret", body) });
    expect(result).toEqual({ valid: false, reason: "signature mismatch" });
  });

  test("rejects a modified body", () => {
    const body = encode({ hello: "world" });
    const tampered = encode({ hello: "world!" });
    expect(verifySignature({ secret: SECRET, body: tampered, signature: signBody(SECRET, body) }).valid).toBe(false);
  });

  test("rejects missing and malformed headers", () => {
    const body = encode({});
    expect(verifySignature({ secret: SECRET, body, signature: null }).valid).toBe(false);
    expect(verifySignature({ secret: SECRET, body, signature: "sha256=nothex" }).valid).toBe(false);
    expect(verifySignature({ secret: SECRET, body, signature: "garbage" }).valid).toBe(false);
  });

  test("rejects sha1 signatures", () => {
    const body = encode({});
    const sha1 = `sha1=${"a".repeat(40)}`;
    const result = verifySignature({ secret: SECRET, body, signature: sha1 });
    expect(result.valid).toBe(false);
    expect(result.valid === false && result.reason).toContain("unsupported algorithm");
  });

  test("signed-timestamp mode binds the timestamp into the MAC", () => {
    const body = encode({ ok: true });
    const now = 1_764_000_000_000;
    const timestamp = String(Math.floor(now / 1000));
    const message = new TextEncoder().encode(`${timestamp}.`);
    const combined = new Uint8Array(message.length + body.length);
    combined.set(message, 0);
    combined.set(body, message.length);
    const signature = signBody(SECRET, combined);

    expect(
      verifySignature({ secret: SECRET, body, signature, mode: "signed-timestamp", timestamp, nowMs: now }).valid,
    ).toBe(true);
    expect(
      verifySignature({
        secret: SECRET,
        body,
        signature,
        mode: "signed-timestamp",
        timestamp,
        nowMs: now + 600_000,
      }).valid,
    ).toBe(false);
    expect(
      verifySignature({ secret: SECRET, body, signature, mode: "signed-timestamp", timestamp: null, nowMs: now }).valid,
    ).toBe(false);
  });

  test("constant-time hex comparison behaves like equality", () => {
    expect(timingSafeHexEqual("abcd", "abcd")).toBe(true);
    expect(timingSafeHexEqual("abcd", "abce")).toBe(false);
    expect(timingSafeHexEqual("abcd", "abcdef")).toBe(false);
    expect(timingSafeHexEqual("zzzz", "zzzz")).toBe(false);
  });
});

describe("webhook receiver", () => {
  test("accepts a ping without a rebuild", async () => {
    const hook = await receiver();
    const body = encode({ zen: "Keep it simple." });
    const decision = await hook.handle({ headers: signedHeaders(body, "ping", "d-ping"), body });
    expect(decision.kind).toBe("accepted");
    expect(decision.action).toBe("none");
  });

  test("a push to a watched branch triggers a sync", async () => {
    const hook = await receiver({ branches: ["main"] });
    const body = encode(pushPayload());
    const decision = await hook.handle({ headers: signedHeaders(body, "push", "d-push"), body });
    expect(decision.kind).toBe("accepted");
    expect(decision.action).toBe("sync");
    expect(decision.repo).toBe("Sifr-Dev/Stele");
    expect(decision.ref).toBe("refs/heads/main");
  });

  test("a push to another branch is ignored", async () => {
    const hook = await receiver({ branches: ["main"] });
    const payload = { ...pushPayload(), ref: "refs/heads/feature/x" };
    const body = encode(payload);
    const decision = await hook.handle({ headers: signedHeaders(body, "push", "d-branch"), body });
    expect(decision.kind).toBe("ignored");
    expect(decision.action).toBe("none");
  });

  test("a tag push is ignored; releases arrive as release events", async () => {
    const hook = await receiver();
    const payload = { ...pushPayload(), ref: "refs/tags/v1.0.0" };
    const body = encode(payload);
    const decision = await hook.handle({ headers: signedHeaders(body, "push", "d-tag"), body });
    expect(decision.kind).toBe("ignored");
  });

  test("repository_dispatch triggers a sync", async () => {
    const hook = await receiver();
    const body = encode({ action: "nightly", repository: pushPayload().repository });
    const decision = await hook.handle({ headers: signedHeaders(body, "repository_dispatch", "d-dispatch"), body });
    expect(decision.kind).toBe("accepted");
    expect(decision.action).toBe("sync");
  });

  test("a published release triggers a sync, an edited one does not", async () => {
    const hook = await receiver();
    const published = encode({ action: "published", repository: pushPayload().repository });
    const edited = encode({ action: "edited", repository: pushPayload().repository });

    expect((await hook.handle({ headers: signedHeaders(published, "release", "d-rel-1"), body: published })).action).toBe(
      "sync",
    );
    expect((await hook.handle({ headers: signedHeaders(edited, "release", "d-rel-2"), body: edited })).action).toBe(
      "none",
    );
  });

  test("a repository rename triggers a sync", async () => {
    const hook = await receiver();
    const body = encode(renamePayload());
    const decision = await hook.handle({ headers: signedHeaders(body, "repository", "d-rename"), body });
    expect(decision.kind).toBe("accepted");
    expect(decision.action).toBe("sync");
  });

  test("an unknown event is acknowledged but ignored", async () => {
    const hook = await receiver();
    const body = encode({ repository: pushPayload().repository });
    const decision = await hook.handle({ headers: signedHeaders(body, "workflow_run", "d-wf"), body });
    expect(decision.kind).toBe("ignored");
  });

  test("a bad signature is unauthorized", async () => {
    const hook = await receiver();
    const body = encode(pushPayload());
    const headers = new Headers({
      "x-github-event": "push",
      "x-github-delivery": "d-bad",
      "x-hub-signature-256": signBody("wrong-secret", body),
    });
    const decision = await hook.handle({ headers, body });
    expect(decision.kind).toBe("unauthorized");
  });

  test("missing event or delivery headers are invalid", async () => {
    const hook = await receiver();
    const body = encode({});
    const noEvent = new Headers({ "x-github-delivery": "d1", "x-hub-signature-256": signBody(SECRET, body) });
    const noDelivery = new Headers({ "x-github-event": "ping", "x-hub-signature-256": signBody(SECRET, body) });
    expect((await hook.handle({ headers: noEvent, body })).kind).toBe("invalid");
    expect((await hook.handle({ headers: noDelivery, body })).kind).toBe("invalid");
  });

  test("a delivery is deduplicated after it is marked delivered", async () => {
    const hook = await receiver();
    const body = encode(pushPayload());
    const headers = signedHeaders(body, "push", "d-once");
    const first = await hook.handle({ headers, body });
    await hook.markDelivered(first);

    const second = await hook.handle({ headers, body });
    expect(second.kind).toBe("duplicate");
  });

  test("dedupe survives a receiver restart", async () => {
    const statePath = tempState();
    const body = encode(pushPayload());

    const firstLog = await DeliveryLog.open(statePath);
    const first = new WebhookReceiver({ secrets: [SECRET], deliveries: firstLog });
    const decision = await first.handle({ headers: signedHeaders(body, "push", "d-restart"), body });
    await first.markDelivered(decision);

    const secondLog = await DeliveryLog.open(statePath);
    const second = new WebhookReceiver({ secrets: [SECRET], deliveries: secondLog });
    const replay = await second.handle({ headers: signedHeaders(body, "push", "d-restart"), body });
    expect(replay.kind).toBe("duplicate");
    expect((await secondLog.toJSON()).deliveries).toHaveLength(1);
  });

  test("an unwatched repository is ignored", async () => {
    const hook = await receiver({ repoAllowed: (repo) => repo === "Sifr-Dev/Other" });
    const body = encode(pushPayload());
    const decision = await hook.handle({ headers: signedHeaders(body, "push", "d-other"), body });
    expect(decision.kind).toBe("ignored");
    expect(decision.reason).toContain("not watched");
  });

  test("an oversize body is rejected before verification", async () => {
    const log = await DeliveryLog.open(tempState());
    const hook = new WebhookReceiver({ secrets: [SECRET], deliveries: log, maxBodyBytes: 32 });
    const body = encode(pushPayload());
    const decision = await hook.handle({ headers: signedHeaders(body, "push", "d-big"), body });
    expect(decision.kind).toBe("invalid");
    expect(decision.reason).toContain("exceeds");
  });

  test("valid JSON that is not an object is invalid", async () => {
    const hook = await receiver();
    const body = new TextEncoder().encode("[1,2,3]");
    const decision = await hook.handle({ headers: signedHeaders(body, "push", "d-array"), body });
    expect(decision.kind).toBe("invalid");
  });

  test("signed-timestamp replay inside the window is a duplicate", async () => {
    const statePath = tempState();
    const log = await DeliveryLog.open(statePath);
    const now = Date.now();
    const timestamp = String(Math.floor(now / 1000));
    const hook = new WebhookReceiver({
      secrets: [SECRET],
      deliveries: log,
      mode: "signed-timestamp",
      toleranceSeconds: 300,
      now: () => now,
    });
    const body = encode(pushPayload());
    const prefix = new TextEncoder().encode(`${timestamp}.`);
    const combined = new Uint8Array(prefix.length + body.length);
    combined.set(prefix, 0);
    combined.set(body, prefix.length);
    const headers = new Headers({
      "x-github-event": "push",
      "x-github-delivery": "d-ts-1",
      "x-hub-signature-256": signBody(SECRET, combined),
      "x-loom-timestamp": timestamp,
    });

    const first = await hook.handle({ headers, body });
    expect(first.kind).toBe("accepted");
    await hook.markDelivered(first);

    const replayHeaders = new Headers(headers);
    replayHeaders.set("x-github-delivery", "d-ts-2");
    const replay = await hook.handle({ headers: replayHeaders, body });
    expect(replay.kind).toBe("duplicate");
  });
});
