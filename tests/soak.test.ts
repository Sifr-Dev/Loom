import { afterEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";

import { parseConfig } from "../src/config.ts";
import { runSync } from "../src/pipeline.ts";
import { SnapshotStore } from "../src/store.ts";
import type { FetchLike } from "../src/github/client.ts";
import { fixtureDir, tempDir } from "./helpers.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function freshStore(): Promise<SnapshotStore> {
  const dir = tempDir("loom-soak-");
  cleanups.push(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return SnapshotStore.open(dir);
}

function sink(): { fetch: FetchLike; calls: number } {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    fetch: async () => {
      calls += 1;
      return new Response(null, { status: 200 });
    },
  };
}

describe("soak: 50 polls over an unchanged source", () => {
  test("commits and deploys only when the observed state changes", async () => {
    const store = await freshStore();
    const hooks = sink();
    const config = parseConfig({
      repos: ["Sifr-Dev/Stele", "Sifr-Dev/Loom"],
      releases: 3,
      triggers: [{ kind: "webhook", urlEnv: "SINK_URL", secretEnv: "SINK_SECRET" }],
    });
    const env = { SINK_URL: "https://sink.test/hook", SINK_SECRET: "sink-secret" };
    const started = Date.now();

    const first = await runSync({
      config,
      store,
      fixtureDir: fixtureDir("github"),
      dispatch: true,
      env,
      dispatchFetch: hooks.fetch,
    });
    expect(first.status).toBe("created");
    expect(hooks.calls).toBe(1);

    let notModifiedTotal = 0;
    let requestsTotal = 0;
    for (let cycle = 0; cycle < 25; cycle += 1) {
      const outcome = await runSync({
        config,
        store,
        fixtureDir: fixtureDir("github"),
        dispatch: true,
        env,
        dispatchFetch: hooks.fetch,
      });
      expect(outcome.status).toBe("unchanged");
      expect(outcome.snapshot.id).toBe(first.snapshot.id);
      expect(outcome.triggers.results).toEqual([]);
      notModifiedTotal += outcome.notModified;
      requestsTotal += outcome.requests;
    }
    expect(hooks.calls).toBe(1);

    const changed = await runSync({
      config,
      store,
      fixtureDir: fixtureDir("github-changed"),
      dispatch: true,
      env,
      dispatchFetch: hooks.fetch,
    });
    expect(changed.status).toBe("created");
    expect(hooks.calls).toBe(2);

    for (let cycle = 0; cycle < 25; cycle += 1) {
      const outcome = await runSync({
        config,
        store,
        fixtureDir: fixtureDir("github-changed"),
        dispatch: true,
        env,
        dispatchFetch: hooks.fetch,
      });
      expect(outcome.status).toBe("unchanged");
    }
    expect(hooks.calls).toBe(2);

    // Each unchanged poll makes exactly the eight conditional requests and
    // every one of them is a 304.
    expect(requestsTotal).toBe(8 * 25);
    expect(notModifiedTotal).toBe(8 * 25);
    expect(Date.now() - started).toBeLessThan(10_000);

    const manifest = await store.readManifest();
    expect(manifest?.snapshot).toBe(changed.snapshot.id);
    expect(await store.readOutbox()).toBeNull();
  });
});
