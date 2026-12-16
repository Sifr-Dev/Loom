/**
 * Proves the determinism claim end to end:
 *   - the same fixture synced into two independent stores yields the same
 *     snapshot id,
 *   - the second sync of unchanged state is a no-op,
 *   - every stored byte matches between the two stores,
 *   - both stores verify,
 *   - the window fixture (rendered README, recent commits, PR/CI signals)
 *     derives byte-identical site records across two independent runs.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { canonicalize } from "../src/canonical.ts";
import { parseConfig } from "../src/config.ts";
import { removeTree } from "../src/fs.ts";
import { computeSnapshot, runSync } from "../src/pipeline.ts";
import { sha256Hex } from "../src/sha256.ts";
import { buildSiteRecord } from "../src/site.ts";
import { SnapshotStore } from "../src/store.ts";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "github");
const WINDOW_FIXTURE = join(import.meta.dir, "..", "fixtures", "github-window");
const ROOT = join(import.meta.dir, "..", ".loom-verify");

const config = parseConfig({
  repos: ["Sifr-Dev/Stele", "Sifr-Dev/Loom"],
  releases: 3,
  store: ".loom",
});

async function objectTexts(store: SnapshotStore): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const digest of await store.listDigests()) {
    out.set(digest, await readFile(store.objectPath(digest), "utf8"));
  }
  return out;
}

function fail(message: string): never {
  console.error(`loom determinism: failed: ${message}`);
  process.exit(1);
}

await removeTree(ROOT);

const storeA = await SnapshotStore.open(join(ROOT, "a"));
const storeB = await SnapshotStore.open(join(ROOT, "b"));

const firstA = await runSync({ config, store: storeA, fixtureDir: FIXTURE });
const secondA = await runSync({ config, store: storeA, fixtureDir: FIXTURE });
const firstB = await runSync({ config, store: storeB, fixtureDir: FIXTURE });

if (firstA.status !== "created") fail(`first sync status was ${firstA.status}`);
if (secondA.status !== "unchanged") fail(`repeat sync status was ${secondA.status}`);
if (firstB.snapshot.id !== firstA.snapshot.id) {
  fail(`store A and B disagree: ${firstA.snapshot.id} vs ${firstB.snapshot.id}`);
}

const objectsA = await objectTexts(storeA);
const objectsB = await objectTexts(storeB);
if (objectsA.size !== objectsB.size) fail(`object count differs: ${objectsA.size} vs ${objectsB.size}`);
for (const [digest, text] of objectsA) {
  if (objectsB.get(digest) !== text) fail(`object bytes differ for ${digest}`);
}

const verifyA = await storeA.verify();
const verifyB = await storeB.verify();
if (!verifyA.ok) fail(`store A failed verification: ${verifyA.problems.join("; ")}`);
if (!verifyB.ok) fail(`store B failed verification: ${verifyB.problems.join("; ")}`);

const entries = await readdir(join(ROOT, "a", "objects"));
console.log(
  `loom determinism: ok ${firstA.snapshot.id} (${firstA.stats.repos} repos, ${firstA.stats.releases} releases)`,
);
console.log(`  store A: created, then unchanged (${secondA.notModified} conditional 304s)`);
console.log(`  store B: created independently, ${objectsA.size} identical objects in ${entries.length} prefix dir(s)`);
console.log(`  verify: A ${verifyA.checks.length} checks ok, B ${verifyB.checks.length} checks ok`);

const windowConfig = parseConfig({
  repos: ["Sifr-Dev/Stele"],
  releases: 2,
  collect: { readme: true, readmeRendered: true, commits: true, pullRequests: true },
});
const windowA = buildSiteRecord(
  (await computeSnapshot({ config: windowConfig, fixtureDir: WINDOW_FIXTURE })).snapshot,
);
const windowB = buildSiteRecord(
  (await computeSnapshot({ config: windowConfig, fixtureDir: WINDOW_FIXTURE })).snapshot,
);
const windowBytesA = canonicalize(windowA);
const windowBytesB = canonicalize(windowB);
if (windowBytesA !== windowBytesB) fail("window site records differ between runs");
const windowHashA = sha256Hex(new TextEncoder().encode(windowBytesA));
const windowHashB = sha256Hex(new TextEncoder().encode(windowBytesB));
if (windowHashA !== windowHashB) fail(`window hashes differ: ${windowHashA} vs ${windowHashB}`);
const windowProject = windowA.projects[0];
console.log(
  `  window (github-window): byte-identical site record sha256:${windowHashA} ` +
    `(${windowProject?.recentCommits?.length ?? 0} commits, ${windowProject?.latestMergedPullRequests?.length ?? 0} merged PRs, ` +
    `${windowProject?.openPullRequestCount ?? 0} open PRs, ci=${windowProject?.defaultBranchCiConclusion ?? "null"})`,
);
