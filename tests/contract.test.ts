import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseConfig } from "../src/config.ts";
import { diffSnapshots } from "../src/diff.ts";
import { LoomError } from "../src/errors.ts";
import { runSync } from "../src/pipeline.ts";
import { buildSiteRecord, siteDigest } from "../src/site.ts";
import { OUTBOX_SCHEMA, SnapshotStore } from "../src/store.ts";
import { WebhookReceiver } from "../src/webhook/receiver.ts";
import { DeliveryLog } from "../src/webhook/delivery.ts";
import { signBody } from "../src/webhook/signature.ts";
import type { FetchLike } from "../src/github/client.ts";
import { fixtureDir, readFixtureNamed, startMockServer, tempDir } from "./helpers.ts";
import { jsonResponse, type MockServer } from "./helpers.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function freshStore(): Promise<SnapshotStore> {
  const dir = tempDir("loom-contract-");
  cleanups.push(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return SnapshotStore.open(dir);
}

function config(repos: string[], extra: Record<string, unknown> = {}) {
  return parseConfig({ repos, releases: 3, ...extra });
}

type Call = { url: string; body: string | null; headers: Headers };
function triggerSink(): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, body: init?.body === undefined ? null : String(init.body), headers: new Headers(init?.headers) });
      return new Response(null, { status: 200 });
    },
  };
}

function dispatchConfig(triggers: unknown[]) {
  return config(["Sifr-Dev/Stele", "Sifr-Dev/Loom"], { triggers });
}

describe("product contract: a new public repository", () => {
  test("produces a new deterministic snapshot and site record without a hand edit", async () => {
    const store = await freshStore();
    const base = await runSync({
      config: config(["Sifr-Dev/Stele", "Sifr-Dev/Loom"]),
      store,
      fixtureDir: fixtureDir("github"),
    });
    expect(base.status).toBe("created");
    expect(base.diff.summary.added).toBeGreaterThan(0);

    const expanded = await runSync({
      config: config(["Sifr-Dev/Stele", "Sifr-Dev/Loom", "Sifr-Dev/SerpApi-Tutorial"]),
      store,
      fixtureDir: fixtureDir("github-with-serpapi"),
    });
    expect(expanded.status).toBe("created");
    expect(expanded.snapshot.id).not.toBe(base.snapshot.id);
    expect(expanded.diff.events.map((event) => event.id)).toEqual([
      "head:sifr-dev/serpapi-tutorial",
      "repo:sifr-dev/serpapi-tutorial",
    ]);

    const recordA = buildSiteRecord(expanded.snapshot);
    const recordB = buildSiteRecord(expanded.snapshot);
    expect(recordA).toEqual(recordB);
    expect(siteDigest(recordA)).toBe(siteDigest(recordB));
       expect(recordA.projects.map((project) => project.id)).toEqual([
      "sifr-dev/loom",
      "sifr-dev/serpapi-tutorial",
      "sifr-dev/stele",
    ]);

    const serp = recordA.projects.find((project) => project.id === "sifr-dev/serpapi-tutorial");
    expect(serp).toBeDefined();
    expect(serp?.defaultBranch).toBe("master");
    expect(serp?.head?.shortSha).toBe("1a2b3c4d5e6f");
    expect(serp?.slug).toBe("serpapi-tutorial");
    expect(serp?.owner).toBe("Sifr-Dev");
    expect(serp?.languages).toEqual([{ name: "Python", bytes: 4096 }]);
  });
});

describe("product contract: precise diffs and exactly one deploy", () => {
  test("metadata, release, and head changes produce one trigger", async () => {
    const store = await freshStore();
    const sink = triggerSink();
    const cfg = dispatchConfig([{ kind: "webhook", urlEnv: "SINK_URL", secretEnv: "SINK_SECRET" }]);
    const env = { SINK_URL: "https://sink.test/hook", SINK_SECRET: "sink-secret" };

    await runSync({ config: cfg, store, fixtureDir: fixtureDir("github") });
    expect(sink.calls).toHaveLength(0);

    const changed = await runSync({
      config: cfg,
      store,
      fixtureDir: fixtureDir("github-changed"),
      dispatch: true,
      env,
      dispatchFetch: sink.fetch,
    });

    expect(changed.status).toBe("created");
    expect(changed.diff.summary.added).toBe(1);
    expect(changed.diff.summary.updated).toBe(3);
    expect(changed.diff.events.find((event) => event.id === "release:sifr-dev/stele@v0.4.0")?.kind).toBe("added");
    const repoEvent = changed.diff.events.find((event) => event.id === "repo:sifr-dev/stele");
    expect(repoEvent?.fields).toContain("description");
    expect(repoEvent?.fields).toContain("stars");
    const headEvent = changed.diff.events.find((event) => event.id === "head:sifr-dev/stele");
    expect(headEvent?.fields).toContain("sha");
    expect(sink.calls).toHaveLength(1);
    expect(changed.outbox.pending).toBe(false);

    // A replay of the same observation must not deploy again.
    const again = await runSync({
      config: cfg,
      store,
      fixtureDir: fixtureDir("github-changed"),
      dispatch: true,
      env,
      dispatchFetch: sink.fetch,
    });
    expect(again.status).toBe("unchanged");
    expect(again.triggers.results).toEqual([]);
    expect(sink.calls).toHaveLength(1);
    expect(sink.calls[0]?.headers.get("x-loom-delivery")).toBe(changed.snapshot.id);
  });

  test("an unchanged poll is cheap and does not deploy", async () => {
    const store = await freshStore();
    const sink = triggerSink();
    const cfg = dispatchConfig([{ kind: "webhook", urlEnv: "SINK_URL", secretEnv: "SINK_SECRET" }]);
    const env = { SINK_URL: "https://sink.test/hook", SINK_SECRET: "sink-secret" };

    const first = await runSync({ config: cfg, store, fixtureDir: fixtureDir("github") });
    const second = await runSync({
      config: cfg,
      store,
      fixtureDir: fixtureDir("github"),
      dispatch: true,
      env,
      dispatchFetch: sink.fetch,
    });

    expect(second.status).toBe("unchanged");
    expect(second.snapshot.id).toBe(first.snapshot.id);
    expect(second.notModified).toBe(8);
    expect(second.requests).toBe(8);
    expect(second.diff.events).toEqual([]);
    expect(sink.calls).toHaveLength(0);
  });
});

describe("product contract: rename and deletion", () => {
  test("a rename is one aliased update, not a remove plus an add", async () => {
    const store = await freshStore();
    await runSync({
      config: config(["Sifr-Dev/Stele", "Sifr-Dev/Loom"]),
      store,
      fixtureDir: fixtureDir("github"),
    });

    const sink = triggerSink();
    const renamedConfig = config(["Sifr-Dev/Stele-Archive", "Sifr-Dev/Loom"], {
      aliases: { "Sifr-Dev/Stele": "Sifr-Dev/Stele-Archive" },
      triggers: [{ kind: "webhook", urlEnv: "SINK_URL", secretEnv: "SINK_SECRET" }],
    });
    const renamed = await runSync({
      config: renamedConfig,
      store,
      fixtureDir: fixtureDir("github-renamed"),
      dispatch: true,
      env: { SINK_URL: "https://sink.test/hook", SINK_SECRET: "sink-secret" },
      dispatchFetch: sink.fetch,
    });

    expect(renamed.status).toBe("created");
    expect(renamed.diff.summary.added).toBe(0);
    expect(renamed.diff.summary.removed).toBe(0);
    expect(renamed.diff.summary.renamed).toBeGreaterThanOrEqual(5);
    const repoEvent = renamed.diff.events.find((event) => event.id === "repo:sifr-dev/stele-archive");
    expect(repoEvent?.kind).toBe("updated");
    expect(repoEvent?.previousId).toBe("repo:sifr-dev/stele");
    expect(renamed.diff.renames.map((rename) => rename.to)).toContain("release:sifr-dev/stele-archive@v0.2.0");
    expect(sink.calls).toHaveLength(1);

    const site = buildSiteRecord(renamed.snapshot, { aliases: renamedConfig.aliases });
    expect(site.projects.some((project) => project.id === "sifr-dev/stele-archive")).toBe(true);
    expect(site.projects.some((project) => project.id === "sifr-dev/stele")).toBe(false);
    expect(site.aliases).toContainEqual({ from: "sifr-dev/stele", to: "sifr-dev/stele-archive" });
  });

  test("removing a repository removes its head and releases deterministically", async () => {
    const store = await freshStore();
    const previous = await runSync({
      config: config(["Sifr-Dev/Stele", "Sifr-Dev/Loom"]),
      store,
      fixtureDir: fixtureDir("github"),
    });
    const next = await runSync({
      config: config(["Sifr-Dev/Loom"]),
      store,
      fixtureDir: fixtureDir("github"),
    });
    const removed = next.diff.events.filter((event) => event.kind === "removed").map((event) => event.id);
    expect(removed).toContain("repo:sifr-dev/stele");
    expect(removed).toContain("head:sifr-dev/stele");
    expect(removed).toContain("release:sifr-dev/stele@v0.2.0");
    expect(next.snapshot.id).not.toBe(previous.snapshot.id);
    expect(buildSiteRecord(next.snapshot).projects.map((project) => project.id)).toEqual(["sifr-dev/loom"]);
  });
});

describe("product contract: failure is not deletion", () => {
  test("a transient repository failure retains the previous copy and deploys nothing", async () => {
    const store = await freshStore();
    const baseConfig = config(["Sifr-Dev/Stele", "Sifr-Dev/Loom"]);
    const first = await runSync({ config: baseConfig, store, fixtureDir: fixtureDir("github") });

    const routes = readFixtureNamed("github");
    routes.routes["GET /repos/Sifr-Dev/Stele"] = {
      status: 502,
      body: { message: "bad gateway" },
    };
    const dir = mkdtempSync(join(tmpdir(), "loom-failing-"));
    cleanups.push(async () => {
      await rm(dir, { recursive: true, force: true });
    });
    writeFileSync(join(dir, "responses.json"), JSON.stringify(routes));

    const sink = triggerSink();
    const outcome = await runSync({
      config: config(["Sifr-Dev/Stele", "Sifr-Dev/Loom"], {
        triggers: [{ kind: "webhook", urlEnv: "SINK_URL", secretEnv: "SINK_SECRET" }],
      }),
      store,
      fixtureDir: dir,
      tolerateErrors: true,
      dispatch: true,
      env: { SINK_URL: "https://sink.test/hook", SINK_SECRET: "sink-secret" },
      dispatchFetch: sink.fetch,
    });

    expect(outcome.status).toBe("unchanged");
    expect(outcome.diff.changed).toBe(false);
    expect(outcome.errors).toHaveLength(1);
    expect(outcome.errors[0]?.retained).toBe(true);
    expect(sink.calls).toHaveLength(0);
    expect((await store.head())?.id).toBe(first.snapshot.id);
    expect(buildSiteRecord(outcome.snapshot).projects).toHaveLength(2);
  });

  test("without tolerance the sync fails before committing", async () => {
    const store = await freshStore();
    const base = await runSync({ config: config(["Sifr-Dev/Loom"]), store, fixtureDir: fixtureDir("github") });
    const routes = readFixtureNamed("github");
    routes.routes["GET /repos/Sifr-Dev/Stele"] = { status: 500, body: { message: "boom" } };
    const dir = mkdtempSync(join(tmpdir(), "loom-failing-"));
    cleanups.push(async () => {
      await rm(dir, { recursive: true, force: true });
    });
    writeFileSync(join(dir, "responses.json"), JSON.stringify(routes));

    let caught: unknown;
    try {
      await runSync({
        config: config(["Sifr-Dev/Loom", "Sifr-Dev/Stele"]),
        store,
        fixtureDir: dir,
        dispatch: true,
        env: {},
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(LoomError);
    expect((caught as LoomError).code).toBe("github_error");
    expect((await store.head())?.id).toBe(base.snapshot.id);
    expect(await store.readOutbox()).toBeNull();
  });

  test("a new repository with no data fails closed instead of committing a hole", async () => {
    const store = await freshStore();
    const base = await runSync({ config: config(["Sifr-Dev/Loom"]), store, fixtureDir: fixtureDir("github") });

    const sink = triggerSink();
    const outcome = await runSync({
      config: config(["Sifr-Dev/Loom", "Sifr-Dev/Missing"], {
        triggers: [{ kind: "webhook", urlEnv: "SINK_URL", secretEnv: "SINK_SECRET" }],
      }),
      store,
      fixtureDir: fixtureDir("github"),
      tolerateErrors: true,
      dispatch: true,
      env: { SINK_URL: "https://sink.test/hook", SINK_SECRET: "sink-secret" },
      dispatchFetch: sink.fetch,
    });

    expect(outcome.status).toBe("partial");
    expect(outcome.errors[0]?.repo).toBe("sifr-dev/missing");
    expect(outcome.errors[0]?.retained).toBeUndefined();
    expect((await store.head())?.id).toBe(base.snapshot.id);
    expect(sink.calls).toHaveLength(0);
    expect(outcome.snapshot.id).toBe(base.snapshot.id);
  });

  test("a 429 with Retry-After is retried inside the sync", async () => {
    let metadataCalls = 0;
    let server: MockServer | null = null;
    try {
      server = startMockServer((request, url) => {
        if (url.pathname === "/repos/Acme/One") {
          metadataCalls += 1;
          if (metadataCalls === 1) {
            return jsonResponse({ message: "slow down" }, { status: 429, headers: { "retry-after": "0" } });
          }
          return jsonResponse({
            id: 1,
            full_name: "Acme/One",
            private: false,
            visibility: "public",
            default_branch: "main",
          });
        }
        if (url.pathname === "/repos/Acme/One/languages") return jsonResponse({ TypeScript: 10 });
        if (url.pathname === "/repos/Acme/One/releases") return jsonResponse([]);
        if (url.pathname === "/repos/Acme/One/commits") return jsonResponse([]);
        return jsonResponse({ message: "not found" }, { status: 404 });
      });
      const store = await freshStore();
      const outcome = await runSync({
        config: parseConfig({ repos: ["Acme/One"], releases: 3, githubBaseUrl: server.baseUrl }),
        store,
        sleep: async () => {},
      });
      expect(outcome.status).toBe("created");
      expect(outcome.retries).toBe(1);
      expect(metadataCalls).toBe(2);
    } finally {
      server?.close();
    }
  });

  test("an exhausted rate limit aborts before any commit", async () => {
    let server: MockServer | null = null;
    try {
      const reset = Math.floor(Date.now() / 1000) + 3600;
      server = startMockServer(() =>
        jsonResponse(
          { message: "API rate limit exceeded" },
          {
            status: 403,
            headers: {
              "x-ratelimit-limit": "60",
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": String(reset),
            },
          },
        ),
      );
      const store = await freshStore();
      let caught: unknown;
      try {
        await runSync({
          config: parseConfig({ repos: ["Acme/One"], releases: 3, githubBaseUrl: server.baseUrl }),
          store,
          sleep: async () => {},
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(LoomError);
      expect((caught as LoomError).code).toBe("rate_limit_exhausted");
      expect(await store.head()).toBeNull();
      expect(await store.readOutbox()).toBeNull();
    } finally {
      server?.close();
    }
  });
});

describe("product contract: crash recovery and idempotency", () => {
  test("a commit that crashes before dispatch is retried once on the next poll", async () => {
    const store = await freshStore();
    const cfg = dispatchConfig([{ kind: "webhook", urlEnv: "SINK_URL", secretEnv: "SINK_SECRET" }]);
    const env = { SINK_URL: "https://sink.test/hook", SINK_SECRET: "sink-secret" };
    const sink = triggerSink();

    const first = await runSync({ config: cfg, store, fixtureDir: fixtureDir("github") });
    // Simulate a crash after commit, before any trigger was sent.
    const diff = diffSnapshots(null, first.snapshot);
    await store.writeOutbox({
      schema: OUTBOX_SCHEMA,
      snapshot: first.snapshot.id,
      previous: null,
      createdAt: new Date().toISOString(),
      attempts: 0,
      nextAttemptAt: new Date(Date.now() - 1000).toISOString(),
      diff,
    });

    const recovered = await runSync({
      config: cfg,
      store,
      fixtureDir: fixtureDir("github"),
      dispatch: true,
      env,
      dispatchFetch: sink.fetch,
    });
    expect(recovered.status).toBe("unchanged");
    expect(sink.calls).toHaveLength(1);
    expect(recovered.outbox.pending).toBe(false);
    expect(await store.readOutbox()).toBeNull();

    const after = await runSync({
      config: cfg,
      store,
      fixtureDir: fixtureDir("github"),
      dispatch: true,
      env,
      dispatchFetch: sink.fetch,
    });
    expect(after.status).toBe("unchanged");
    expect(sink.calls).toHaveLength(1);
  });

  test("a pending deploy survives a run that retains a failed repository", async () => {
    const store = await freshStore();
    const cfg = dispatchConfig([{ kind: "webhook", urlEnv: "SINK_URL", secretEnv: "SINK_SECRET" }]);
    const env = { SINK_URL: "https://sink.test/hook", SINK_SECRET: "sink-secret" };
    const sink = triggerSink();
    const first = await runSync({ config: cfg, store, fixtureDir: fixtureDir("github") });
    const diff = diffSnapshots(null, first.snapshot);
    await store.writeOutbox({
      schema: OUTBOX_SCHEMA,
      snapshot: first.snapshot.id,
      previous: null,
      createdAt: new Date().toISOString(),
      attempts: 0,
      nextAttemptAt: new Date(Date.now() - 1000).toISOString(),
      diff,
    });

    const routes = readFixtureNamed("github");
    routes.routes["GET /repos/Sifr-Dev/Stele"] = { status: 502, body: { message: "bad gateway" } };
    const dir = mkdtempSync(join(tmpdir(), "loom-failing-"));
    cleanups.push(async () => {
      await rm(dir, { recursive: true, force: true });
    });
    writeFileSync(join(dir, "responses.json"), JSON.stringify(routes));

    const outcome = await runSync({
      config: cfg,
      store,
      fixtureDir: dir,
      tolerateErrors: true,
      dispatch: true,
      env,
      dispatchFetch: sink.fetch,
    });
    expect(outcome.status).toBe("unchanged");
    expect(outcome.errors[0]?.retained).toBe(true);
    expect(outcome.snapshot.id).toBe(first.snapshot.id);
    expect(sink.calls).toHaveLength(1);
    expect(await store.readOutbox()).toBeNull();
  });

  test("a skipped trigger keeps the deploy pending instead of pretending success", async () => {
    const store = await freshStore();
    const cfg = dispatchConfig([{ kind: "webhook", urlEnv: "SINK_URL", secretEnv: "SINK_SECRET" }]);
    const outcome = await runSync({
      config: cfg,
      store,
      fixtureDir: fixtureDir("github"),
      dispatch: true,
      allowMissingTriggers: true,
      env: {},
    });
    expect(outcome.status).toBe("created");
    expect(outcome.triggers.results[0]?.skipped).toBe(true);
    expect(outcome.outbox.pending).toBe(true);
    expect(await store.readOutbox()).not.toBeNull();
  });

  test("a failed trigger stays in the outbox and is retried later", async () => {
    const store = await freshStore();
    const cfg = dispatchConfig([{ kind: "webhook", urlEnv: "SINK_URL", secretEnv: "SINK_SECRET" }]);
    const env = { SINK_URL: "https://sink.test/hook", SINK_SECRET: "sink-secret" };
    let calls = 0;
    const failing: FetchLike = async () => {
      calls += 1;
      return new Response(null, { status: 500 });
    };

    const first = await runSync({
      config: cfg,
      store,
      fixtureDir: fixtureDir("github"),
      dispatch: true,
      env,
      dispatchFetch: failing,
    });
    expect(first.status).toBe("created");
    expect(first.outbox.pending).toBe(true);
    expect(calls).toBe(1);

    // Before the backoff deadline the poll does not hammer the sink.
    const early = await runSync({
      config: cfg,
      store,
      fixtureDir: fixtureDir("github"),
      dispatch: true,
      env,
      dispatchFetch: failing,
    });
    expect(early.status).toBe("unchanged");
    expect(early.triggers.deferred).toBe(true);
    expect(calls).toBe(1);
  });
});

describe("product contract: master-based branches", () => {
  test("a push to the repository default branch is watched even when config says main", async () => {
    const log = await DeliveryLog.open(join(tempDir("loom-hook-"), "state.json"));
    const receiver = new WebhookReceiver({ secrets: ["contract-secret-0123456789"], deliveries: log, branches: ["main"] });
    const payload = JSON.parse(
      readFileSync(join(import.meta.dir, "..", "fixtures", "webhook", "push-master-serpapi.json"), "utf8"),
    );
    const body = new TextEncoder().encode(JSON.stringify(payload));
    const decision = await receiver.handle({
      headers: new Headers({
        "x-github-event": "push",
        "x-github-delivery": "d-master",
        "x-hub-signature-256": signBody("contract-secret-0123456789", body),
      }),
      body,
    });
    expect(decision.kind).toBe("accepted");
    expect(decision.action).toBe("sync");
    expect(decision.ref).toBe("refs/heads/master");
  });

  test("branch discovery still ignores a non-default branch", async () => {
    const log = await DeliveryLog.open(join(tempDir("loom-hook-"), "state.json"));
    const receiver = new WebhookReceiver({ secrets: ["contract-secret-0123456789"], deliveries: log, branches: ["main"] });
    const payload = JSON.parse(
      readFileSync(join(import.meta.dir, "..", "fixtures", "webhook", "push-master-serpapi.json"), "utf8"),
    );
    payload.ref = "refs/heads/feature/x";
    const body = new TextEncoder().encode(JSON.stringify(payload));
    const decision = await receiver.handle({
      headers: new Headers({
        "x-github-event": "push",
        "x-github-delivery": "d-feature",
        "x-hub-signature-256": signBody("contract-secret-0123456789", body),
      }),
      body,
    });
    expect(decision.kind).toBe("ignored");
  });
});
