import { afterEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";

import { Loom, createLoom } from "../src/sdk.ts";
import { signBody } from "../src/webhook/signature.ts";
import { fixtureDir, tempDir } from "./helpers.ts";

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop() as string, { recursive: true, force: true });
});

function workspace(): string {
  const dir = tempDir("loom-sdk-");
  dirs.push(dir);
  return dir;
}

function rawConfig(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: "loom/config@1",
    repos: ["Sifr-Dev/Stele", "Sifr-Dev/Loom"],
    releases: 2,
    store: ".loom",
    triggers: [{ kind: "webhook", urlEnv: "SINK_URL", secretEnv: "SINK_SECRET" }],
    ...extra,
  };
}

describe("public SDK", () => {
  test("opens, syncs, exports, emits lifecycle events, and closes cleanly", async () => {
    const cwd = workspace();
    const events: string[] = [];
    const pluginCalls: string[] = [];
    const loom = await Loom.open(rawConfig(), {
      cwd,
      fixtureDir: fixtureDir("github"),
      env: { SINK_URL: "https://sink.test/hook", SINK_SECRET: "sink-secret" },
      dispatchFetch: async () => new Response(null, { status: 200 }),
      plugins: [
        {
          name: "test",
          onSnapshot: () => void pluginCalls.push("snapshot"),
          onDiff: () => void pluginCalls.push("diff"),
          onDeploy: () => void pluginCalls.push("deploy"),
        },
      ],
    });
    loom.subscribe((event) => events.push(event.type));

    const first = await loom.sync({ dispatch: true });
    expect(first.status).toBe("created");
    expect(first.triggers.results).toHaveLength(1);
    expect(pluginCalls).toEqual(["snapshot", "diff", "deploy"]);
    expect(events).toEqual(["deploy", "snapshot", "diff", "sync"]);

    const record = await loom.siteRecord();
    expect(record.schema).toBe("loom/site@1");
    expect(record.complete).toBe(true);
    expect(record.projects.map((project) => project.id)).toEqual(["sifr-dev/loom", "sifr-dev/stele"]);
    expect(await loom.siteDigest()).toMatch(/^sha256:/);
    const module = await loom.siteModule();
    expect(module).toContain("export const PROJECTS");

    const second = await loom.sync();
    expect(second.status).toBe("unchanged");

    await loom.close();
    expect(loom.closed).toBe(true);
    await expect(loom.sync()).rejects.toMatchObject({ code: "cancelled" });
    await loom.close(); // idempotent
  });

  test("createLoom is a promise-returning convenience constructor", async () => {
    const cwd = workspace();
    const loom = await createLoom(rawConfig({ triggers: [] }), { cwd, fixtureDir: fixtureDir("github") });
    expect(loom.config.repos).toEqual(["Sifr-Dev/Stele", "Sifr-Dev/Loom"]);
    await loom.close();
  });

  test("verifies a signed webhook without syncing", async () => {
    const cwd = workspace();
    const secret = "sdk-webhook-secret-0123456789";
    const loom = await Loom.open(rawConfig({ triggers: [] }), { cwd, fixtureDir: fixtureDir("github") });
    const body = new TextEncoder().encode(
      JSON.stringify({ repository: { full_name: "Sifr-Dev/Stele" }, ref: "refs/heads/main" }),
    );
    const headers = new Headers({
      "x-github-event": "push",
      "x-github-delivery": "sdk-delivery-1",
      "x-hub-signature-256": signBody(secret, body),
    });
    const decision = await loom.verifyWebhook({ headers, body }, { secret });
    expect(decision).toMatchObject({ kind: "accepted", action: "sync", repo: "Sifr-Dev/Stele" });

    const bad = await loom.verifyWebhook(
      { headers, body: new TextEncoder().encode("{}") },
      { secret },
    );
    expect(bad.kind).toBe("unauthorized");
    await loom.close();
  });

  test("discovery is exposed without committing", async () => {
    const cwd = workspace();
    const loom = await Loom.open(
      rawConfig({ repos: [], discovery: { owners: ["Sifr-Dev"], exclude: ["Sifr-Dev/Negative"] } }),
      { cwd, fixtureDir: fixtureDir("github-discovery") },
    );
    const result = await loom.discover();
    expect(result.repos).toEqual(["Sifr-Dev/Loom"]);
    expect(await loom.store.head()).toBeNull();
    await loom.close();
  });
});
