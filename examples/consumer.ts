/**
 * Minimal SDK consumer.
 *
 *   GITHUB_TOKEN=… bun run examples/consumer.ts
 *
 * Reads public repositories for the configured owner, commits a snapshot only
 * when something changed, and prints the deploy intent. No site source edit is
 * needed when a new public repository appears.
 */
import { Loom } from "../src/index.ts";

const loom = await Loom.open(
  {
    schema: "loom/config@1",
    repos: [],
    discovery: { owners: ["Sifr-Dev"], include: [], exclude: [], includeArchived: false, includeForks: false },
    store: ".loom-example",
  },
  { token: process.env.GITHUB_TOKEN ?? null },
);

loom.subscribe((event) => {
  if (event.type === "sync") {
    console.log(JSON.stringify({ status: event.outcome.status, diff: event.outcome.diff.summary }));
  }
});

try {
  const outcome = await loom.sync();
  console.log(outcome.status, outcome.snapshot.id);
  const record = await loom.siteRecord();
  console.log(`${record.projects.length} projects, complete=${record.complete}`);
} finally {
  await loom.close();
}
