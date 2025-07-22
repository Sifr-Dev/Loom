/**
 * Measured reliability/performance evidence for the sync loop.
 *
 * Runs a cold fixture sync, then N unchanged polls with a synthetic trigger
 * sink, and prints only numbers the test/CI run can reproduce. No network.
 */
import { join } from "node:path";

import { parseConfig } from "../src/config.ts";
import { removeTree } from "../src/fs.ts";
import { runSync } from "../src/pipeline.ts";
import { SnapshotStore } from "../src/store.ts";
import type { FetchLike } from "../src/github/client.ts";

const CYCLES = Number(process.env.LOOM_BENCH_CYCLES ?? "100");
const FIXTURE = join(import.meta.dir, "..", "fixtures", "github");
const ROOT = join(import.meta.dir, "..", ".loom-bench");

await removeTree(ROOT);

const config = parseConfig({
  repos: ["Sifr-Dev/Stele", "Sifr-Dev/Loom"],
  releases: 3,
  triggers: [{ kind: "webhook", urlEnv: "SINK_URL", secretEnv: "SINK_SECRET" }],
});
const env = { SINK_URL: "https://sink.test/hook", SINK_SECRET: "sink-secret" };
let triggerCalls = 0;
const sink: FetchLike = async () => {
  triggerCalls += 1;
  return new Response(null, { status: 200 });
};

const store = await SnapshotStore.open(ROOT);
const coldStart = performance.now();
const cold = await runSync({ config, store, fixtureDir: FIXTURE, dispatch: true, env, dispatchFetch: sink });
const coldMs = performance.now() - coldStart;

let requests = 0;
let notModified = 0;
let commits = 0;
const warmStart = performance.now();
for (let cycle = 0; cycle < CYCLES; cycle += 1) {
  const outcome = await runSync({
    config,
    store,
    fixtureDir: FIXTURE,
    dispatch: true,
    env,
    dispatchFetch: sink,
  });
  if (outcome.status === "created") commits += 1;
  requests += outcome.requests;
  notModified += outcome.notModified;
}
const warmMs = performance.now() - warmStart;

const result = {
  schema: "loom/bench@1",
  cycles: CYCLES,
  cold: { ms: Number(coldMs.toFixed(2)), status: cold.status, requests: cold.requests, notModified: cold.notModified },
  warm: {
    totalMs: Number(warmMs.toFixed(2)),
    perPollMs: Number((warmMs / CYCLES).toFixed(2)),
    requests,
    notModified,
    commits,
    triggerCalls,
    conditionalHitRate: requests === 0 ? 0 : Number((notModified / requests).toFixed(4)),
  },
  maxRssKb: process.memoryUsage().rss / 1024,
};

console.log(`${JSON.stringify(result)}\n`);
await store.verify();
await removeTree(ROOT);
