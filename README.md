# Loom

<img src="assets/mark.svg" alt="Sifr" width="64" height="64">

**English** | [العربية](README.ar.md)

Loom turns public GitHub repositories into the project data a portfolio site
renders. Point it at an owner or an explicit list of repositories; it reads
metadata, languages, releases, README excerpts, branches, and the latest commit,
then derives one deterministic `loom/site@1` record. The same GitHub state
always produces the same bytes, so a site can cache the record, compare it with
the deployed copy, and deploy only when it changed.

[![CI](https://github.com/Sifr-Dev/Loom/actions/workflows/ci.yml/badge.svg)](https://github.com/Sifr-Dev/Loom/actions/workflows/ci.yml)
[![Bun](https://img.shields.io/badge/Bun-1.4-black)](https://bun.sh)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Version](https://img.shields.io/badge/version-0.3.0-black)](CHANGELOG.md)

The name is the loom: many public threads are drawn in, and one cloth comes out.

## What it does

- **Reads public state only.** A token may be supplied to raise the rate limit,
  but a response that is private, `internal`, or for a different repository than
  requested is rejected before anything is stored.
- **Discovers new public repositories.** `discovery.owners` pages the public
  owner listing, applies a deterministic archived/fork/include/exclude policy,
  and unions it with explicit `repos`. A new public repository needs no Loom
  config or site edit; a discovery failure aborts instead of looking like
  deletions.
- **Caches validators, not just bodies.** Every GitHub GET stores its ETag and
  body; the next run sends `If-None-Match` and replays the cached body on `304`.
  An unchanged cycle is cheap and proves itself in the stats (`notModified`).
- **Snapshots by content address.** The payload is canonicalised (sorted keys,
  sorted repositories and releases) and named by its SHA-256. Two runs that see
  the same state produce the same id, byte for byte.
- **Diffs with stable ids.** Entities are `repo:owner/name`,
  `release:owner/name@tag`, and `head:owner/name`. A diff is a sorted list of
  `added`, `updated`, and `removed` events with changed field names.
- **Survives renames.** An alias table maps an old repository id to its new one,
  so a rename is one `updated` event with `previousId`, not a remove plus an add.
  An account rename is handled the same way through `ownerAliases`.
- **Emits the site record.** `loom export` derives a deterministic
  `loom/site@1` record from a snapshot, so the site has no GitHub client and no
  hand-authored project dossier. See [docs/SITE_CONTRACT.md](docs/SITE_CONTRACT.md).
  [docs/SITE_INTEGRATION.md](docs/SITE_INTEGRATION.md) is the step-by-step guide
  for adding the record to a site, with a static browser example.
- **Never loses a deploy.** A changed snapshot writes a durable outbox, then
  commits, then runs triggers; the outbox clears only after acknowledgement. A
  crash or failed trigger retries on the next poll.
- **Serialises webhooks.** `loom serve` verifies HMAC signatures, dedupes
  delivery ids, and runs syncs through one bounded queue with explicit `503`
  backpressure instead of unbounded concurrency.

## Install

Loom runs on Bun 1.1 or newer. The SDK also runs on Node 20 or newer; the CLI
and `loom serve` need Bun. The package is ready for npm but is not on the
registry yet, so install it from the repository:

```sh
git clone https://github.com/Sifr-Dev/Loom.git
cd Loom
bun install
bun run build
```

From another project, depend on the checkout or on a packed tarball:

```sh
# depend on the checkout
bun add ../Loom

# or pack it and depend on the tarball
(cd ../Loom && bun pm pack)
bun add ../Loom/sifr-dev-loom-0.3.0.tgz
```

`bun run build` writes `dist/index.js` (the Bun and Node entry), `dist/browser.js`
(the environment-free data entry), `dist/cli.js`, and the declarations in
`dist/types`. `bun run verify` runs the type check, the tests, the build, an
offline fixture sync, and the determinism proof.

## Quick start

`sync.ts`, five lines, no token needed for public reads:

```ts
import { Loom } from "@sifr-dev/loom";
const loom = await Loom.open({ repos: ["Sifr-Dev/Loom"], store: ".loom" });
const outcome = await loom.sync();
console.log(outcome.status, outcome.snapshot.id);
await loom.close();
```

```console
$ bun sync.ts
created sha256:1e539bf4af57b419f56d1a7c521aaa6c7eb2dd751dde933cdf3d5d9866aaf006
$ bun sync.ts
unchanged sha256:1e539bf4af57b419f56d1a7c521aaa6c7eb2dd751dde933cdf3d5d9866aaf006
```

The first run commits a snapshot; the second reads GitHub with conditional
requests, sees the same state, and commits nothing. `GITHUB_TOKEN=... bun sync.ts`
raises the anonymous 60 requests per hour; it never widens what Loom will store.

The CLI does the same from the checkout, offline, against a recorded fixture:

```bash
bun src/cli.ts sync --config fixtures/demo.config.json --fixture fixtures/github --store .loom-demo
bun src/cli.ts export --store .loom-demo --out site.json
bun src/cli.ts verify --store .loom-demo
```

```console
$ bun src/cli.ts sync --config fixtures/demo.config.json --fixture fixtures/github --store .loom-demo
loom sync: created sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases, 0 not-modified, 22ms)
  added   head:sifr-dev/loom
  added   head:sifr-dev/stele
  added   release:sifr-dev/loom@v0.1.0
  added   release:sifr-dev/stele@v0.1.0
  added   release:sifr-dev/stele@v0.2.0
  added   release:sifr-dev/stele@v0.3.0-rc.1
  added   repo:sifr-dev/loom
  added   repo:sifr-dev/stele

$ bun src/cli.ts export --store .loom-demo --out site.json
loom export: wrote site.json from sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (sha256:f28846551d82d7357cae43572328b2d82c6681910a44c252b5ba5a033f36fee2)
```

## What the site record contains

`loom export` writes canonical JSON, `<snapshot id>` in `snapshot` and
`loom/site@1` in `schema`. The record has seven top-level keys:

```ts
type SiteRecord = {
  schema: "loom/site@1";
  snapshot: string;              // "sha256:<64 hex>", the committed snapshot
  complete: boolean;             // false when a repository had no data and no previous copy
  projects: SiteProject[];       // sorted by id
  aliases: { from: string; to: string }[];        // old repository id -> current id
  ownerAliases: { from: string; to: string }[];   // old owner login -> current login
  errors: { repo: string; code: string; message: string; retained?: true }[];
};
```

Every project carries the metadata GitHub exposes plus the activity a card
needs, with `null` and empty arrays as the explicit absence value:

```ts
type SiteProject = {
  id: string;                    // "owner/name" lowercased, the stable key
  slug: string;                  // URL-safe leaf name
  owner: string;
  name: string;
  fullName: string;              // display casing from GitHub
  description: string | null;
  homepage: string | null;
  topics: string[];              // sorted
  language: string | null;
  languages: { name: string; bytes: number }[];  // bytes desc, then name
  license: string | null;        // SPDX id
  stars: number;
  forks: number;
  watchers: number;
  openIssues: number;
  archived: boolean;
  fork: boolean;
  defaultBranch: string;
  htmlUrl: string;
  createdAt: string | null;
  updatedAt: string | null;
  pushedAt: string | null;
  release: SiteRelease | null;   // newest non-draft release
  releases: SiteRelease[];       // newest first, non-draft only
  head: SiteHead | null;         // latest commit on the default branch

  // Present only when the matching collect flag is on:
  readme?: SiteReadme | null;    // path, sha, size, htmlUrl, bounded excerpt
  branches?: SiteBranch[];
  commitComments?: SiteComment[];
  issueComments?: SiteComment[];
  workflows?: SiteWorkflow[];
  ci?: SiteCi | null;
};
```

One project from a real export, exactly as written to disk:

```json
{
  "id": "sifr-dev/stele",
  "slug": "stele",
  "owner": "Sifr-Dev",
  "name": "Stele",
  "fullName": "Sifr-Dev/Stele",
  "description": "Docs-as-code static site builder with link, anchor, and contract checks",
  "homepage": "https://sifr.is-a.dev/stele",
  "topics": ["bun", "documentation", "static-site"],
  "language": "TypeScript",
  "languages": [{ "bytes": 184320, "name": "TypeScript" }, { "bytes": 9216, "name": "JavaScript" }],
  "license": "MIT",
  "stars": 41,
  "forks": 8,
  "watchers": 4,
  "openIssues": 3,
  "archived": false,
  "fork": false,
  "defaultBranch": "main",
  "htmlUrl": "https://github.com/Sifr-Dev/Stele",
  "createdAt": "2025-01-06T09:00:00Z",
  "updatedAt": "2025-01-06T18:42:00Z",
  "pushedAt": "2025-01-06T18:42:00Z",
  "release": {
    "tag": "v0.3.0-rc.1",
    "name": "Stele 0.3.0 rc1",
    "publishedAt": "2025-01-06T09:00:00Z",
    "prerelease": true,
    "url": "https://github.com/Sifr-Dev/Stele/releases/tag/v0.3.0-rc.1"
  },
  "releases": [
    { "tag": "v0.3.0-rc.1", "name": "Stele 0.3.0 rc1", "publishedAt": "2025-01-06T09:00:00Z", "prerelease": true, "url": "https://github.com/Sifr-Dev/Stele/releases/tag/v0.3.0-rc.1" },
    { "tag": "v0.2.0", "name": "Stele 0.2.0", "publishedAt": "2025-01-06T10:00:00Z", "prerelease": false, "url": "https://github.com/Sifr-Dev/Stele/releases/tag/v0.2.0" },
    { "tag": "v0.1.0", "name": "Stele 0.1.0", "publishedAt": "2025-01-06T16:30:00Z", "prerelease": false, "url": "https://github.com/Sifr-Dev/Stele/releases/tag/v0.1.0" }
  ],
  "head": {
    "sha": "423548f2a1c4c9d0e5b6a7f8091a2b3c4d5e6f70",
    "shortSha": "423548f2a1c4",
    "message": "docs: describe Stele as a Bun program rather than a binary",
    "author": "Mohamed Salahy",
    "committedAt": "2025-01-06T18:41:00Z",
    "url": "https://github.com/Sifr-Dev/Stele/commit/423548f2a1c4c9d0e5b6a7f8091a2b3c4d5e6f70"
  }
}
```

Lists are already ordered: projects by id, releases newest first, topics
alphabetically. The page never sorts. `readme`, `branches`, `commitComments`,
`issueComments`, `workflows`, and `ci` appear only when `collect` enables them.
The shipped JSON Schema is [`schema/site@1.json`](schema/site@1.json), and the
suite validates real exports against it.

Enrichment is the site's job: tagline, category, narrative, and other
hand-written fields stay in the site repository and are merged by `project.id`.
A newly discovered repository renders a generic card on the next export with no
site source edit.

## Use it as a module in a website

`@sifr-dev/loom/browser` is the environment-free half of the SDK. Its module
graph contains no `node:` builtin, no Bun global, and no `Buffer` or `process`
access, so the same import runs in a page, a worker, an edge function, Bun, and
Node. It reads public GitHub state with `fetch` and derives the record in
memory:

```ts
import { collectSite } from "@sifr-dev/loom/browser";
const record = await collectSite({ repos: ["Sifr-Dev/Loom"], releases: 3 });
console.log(record.projects.map((p) => p.id), record.projects[0]?.stars);
```

```console
$ bun site.ts
[ "sifr-dev/loom" ] 0
```

The same entry exports `GitHubClient`, `computeSnapshot`, `diffSnapshots`,
`buildSiteRecord`, `renderSiteModule`, `siteDigest`, the `MemoryCache`, and the
fixture transport, so a site can use one layer instead of the whole call. Pass
`token` to raise the anonymous rate limit and `fetch` to route through a proxy.

A deployed site usually reads the record that CI already published and imports
only the types:

```ts
import type { SiteRecord } from "@sifr-dev/loom/browser";

const record = (await (await fetch("/data/site.json")).json()) as SiteRecord;
if (record.schema !== "loom/site@1") throw new Error(`unsupported ${record.schema}`);
if (!record.complete) throw new Error("refusing to render an incomplete record");
const active = record.projects.filter((project) => !project.archived);
```

For a TypeScript site, `loom export --format ts --package none --out projects.ts`
writes a self-contained module with `PROJECTS`, `CURATED`, `SNAPSHOT`, and
`enrich()`, so the site needs no SDK install at build time. The generated file
uses the same record, and `loom export --check` exits `7` when it is stale.

The package exposes three entry points:

| Specifier | Runtime | Contents |
| --- | --- | --- |
| `@sifr-dev/loom` | Bun or Node | `Loom`, `runSync`, `SnapshotStore`, webhooks, triggers, metrics |
| `@sifr-dev/loom/browser` | any | types, client, caches, diff, site record, module renderer |
| `@sifr-dev/loom/schema/site@1.json` | any | the JSON Schema for a record |

The root entry and the store also run in Node 20 or newer; reading a config file
with `Loom.open("loom.config.json")` and the `serve` command use Bun APIs, so in
Node pass a config object to `Loom.open` and run the HTTP receiver on Bun.

`examples/portfolio-sync` is a runnable consumer that depends on the built
package by name. See [docs/SDK.md](docs/SDK.md) for the full API.

## What it does not do

- **No npm publication yet.** The tarball builds, packs, and installs cleanly;
  publishing is a separate release step with a registry token.
- **Polling, not streaming.** GitHub has no push channel for repository
  metadata; `watch` uses conditional requests, but a run still costs a request
  per configured endpoint. `304` responses do not consume the rate limit.
- **No GitHub App or OAuth.** Authentication is a bearer token from the
  environment. Public reads work anonymously at 60 requests per hour.
- **No private repositories.** A private or internal response is rejected by
  policy before it is stored.
- **One writer per store.** A lock refuses a second writer (exit 8), and stale
  locks are taken over after ten minutes. The lock is host-local, not
  distributed across machines.
- **Trigger delivery is at-least-once.** The outbox and
  `X-Loom-Delivery: <snapshot>` make a retry idempotent; exactly-once is not
  claimed across an arbitrary network partition.
- **Full-set sync per webhook.** A push triggers a sync of every configured
  repository, not just the pushed one.
- **Releases are bounded by config.** `releases` caps exported entries at 100.
- **Aliases are manual for repositories.** A repository rename needs an entry in
  `aliases`; GitHub's redirect metadata is not followed automatically. Discovery
  is owner-scoped, so a repository moved to another owner needs an explicit entry
  or an added discovery owner.
- **Secret scanning is pattern-based.** It catches GitHub, Slack, OpenAI, AWS,
  JWT, private-key, and Vercel hook shapes and refuses to store them. It is a
  guardrail, not a guarantee.
- **Snapshots are not signed.** They are content-addressed, not attributable.
  Integrity checks detect corruption, not a malicious writer.
- **The browser entry does not persist.** It reads and derives. The store,
  webhooks, triggers, and CLI need Bun; a browser keeps the record in memory or
  in whatever storage the site already uses.

## Commands

| Command | What it does | Exit |
| --- | --- | --- |
| `loom sync` | Fetch, diff against HEAD, commit only on change, optionally dispatch triggers | 0, 1, 6 on partial, 8 on busy |
| `loom watch` | Repeat `sync` on an interval using conditional requests | 0, 1, 6 |
| `loom serve` | HTTP webhook receiver; verifies, queues, syncs, dispatches, drains on signal | 0 on clean shutdown |
| `loom export` | Emit `loom/site@1` JSON or a typed module (`--format ts`); `--check` gates a redeploy | 0, 7 stale |
| `loom diff` | Compare `--from` (default `HEAD`) with `--to` (default `remote`) | 0 changed, 7 unchanged |
| `loom verify` | Re-hash every blob, re-check the manifest and order, scan for secrets | 0, 3 on failure |
| `loom snapshot` | Read the source and print or write the snapshot without committing | 0 |
| `loom doctor` | Offline config/store/cache/secret/trigger diagnosis; `--fix` recovers debris | 0, 3 on failed check |
| `loom migrate` | Upgrade an on-disk store schema | 0, 2 unsupported |

Global flags: `--help`, `--version`. Every command accepts `--config <path>`,
`--store <path>`, `--fixture <dir>`, and `--json` where it applies. Data commands
also accept `--log-format text|json`. Unknown flags and extra positionals are
usage errors (exit 2), never silently ignored.

Exit codes: `0` ok, `1` failure, `2` usage, `3` verification failed, `4`
non-public repository, `5` unauthorized webhook, `6` partial snapshot, `7`
unchanged, `8` store busy.

## Configuration

`loom.config.json` is read from the working directory. Secrets are never in it:
it names the environment variable that holds each one.

```json
{
  "schema": "loom/config@1",
  "repos": ["Sifr-Dev/Stele", "Sifr-Dev/Loom"],
  "branches": ["main"],
  "releases": 3,
  "includeLatestCommit": true,
  "aliases": { "Sifr-Dev/OldName": "Sifr-Dev/NewName" },
  "ownerAliases": { "OldLogin": "NewLogin" },
  "discovery": {
    "owners": ["Sifr-Dev"],
    "include": [],
    "exclude": ["Sifr-Dev/Negative", "Sifr-Dev/Negative-Brand"],
    "includeArchived": false,
    "includeForks": false
  },
  "collect": {
    "readme": true, "readmeExcerptChars": 600,
    "branches": true, "branchLimit": 10, "extraBranches": [],
    "commitComments": true, "commitCommentLimit": 20,
    "issueComments": true, "issueCommentLimit": 20,
    "workflows": true, "workflowLimit": 10, "ciRuns": 5
  },
  "store": ".loom",
  "triggers": [
    { "kind": "vercel", "urlEnv": "VERCEL_DEPLOY_HOOK_URL" },
    { "kind": "github-dispatch", "repo": "Sifr-Dev/site", "eventType": "loom-sync", "tokenEnv": "SITE_DISPATCH_TOKEN" },
    { "kind": "webhook", "urlEnv": "SINK_URL", "secretEnv": "SINK_SECRET" }
  ],
  "webhook": { "path": "/webhook", "secretEnv": "LOOM_WEBHOOK_SECRET", "toleranceSeconds": 300, "maxBodyBytes": 1048576 },
  "watch": { "intervalSeconds": 60 },
  "serve": { "pollIntervalSeconds": 300, "queueDepth": 32, "shutdownTimeoutSeconds": 30, "syncTimeoutSeconds": 120 }
}
```

`repos` entries must be `owner/name`; `..`, extra slashes, and control characters
are rejected. `store` must stay inside the project. Aliases are
case-insensitive and chains are followed with cycle protection. `branches` is an
allow-list for webhook pushes; the head is always read from the repository's
GitHub default branch, so a `master` repository is not missed.

`discovery.owners` makes new public repositories appear with no config or site
edit, under a deterministic include/exclude policy. `ownerAliases` keeps an
account rename canonical: the old login is rewritten to the current one before
every request. `collect` is opt-in and bounded, so a high-activity repository
cannot grow the snapshot without limit.

Every key, the alias and discovery rules, the privacy boundary, the collect
limits, and the authentication scopes are documented in
[docs/CONFIGURATION.md](docs/CONFIGURATION.md). The site contract is in
[docs/SITE_CONTRACT.md](docs/SITE_CONTRACT.md).

## Store layout

```
.loom/
  manifest.json            # the only pointer: schema, snapshot id, createdAt, stats, source
  objects/ab/cdef….json    # canonical JSON bytes named by sha256 of those bytes
  cache/http.json          # ETag -> body, so 304s are answered without a payload
  webhook-state.json       # processed delivery ids and signed-payload hashes
  outbox.json              # pending diff whose triggers have not all acknowledged
  loom.lock                # single-writer lock (atomic O_EXCL, stale after 10 min)
```

Writes go through a sibling temp file, `fsync`, `rename`, and a directory
`fsync`. A reader sees the previous snapshot or the next one, never a partial
one, and a crash leaves a complete file. Re-committing the snapshot that is
already `HEAD` is a no-op, so `createdAt` does not churn on every poll.

A corrupt cache, webhook log, or outbox is quarantined as
`*.corrupt-*` rather than crashing the process. `loom doctor --fix` also removes
crash temp files. Content-addressed objects are never deleted by recovery.

The snapshot payload carries no timestamps of its own, only GitHub's, so the
content address is a function of observed state alone. `createdAt` lives in the
manifest and is excluded from the digest on purpose.

## How it works

```
src/
  index.ts                   public entry (typed exports, Bun and Node)
  browser.ts                 environment-free entry: client, diff, site record
  sdk.ts                     Loom class: sync, plugins, events, webhook, lifecycle
  cli.ts, args.ts            command dispatch and strict flag parsing
  config.ts                  schema validation, defaults, alias table, collect policy
  canonical.ts, digest.ts    canonical JSON and content addresses
  sha256.ts                  dependency-free SHA-256 for every runtime
  concurrency.ts             ordered bounded fan-out with cancellation
  secrets.ts                 credential-pattern scanner, log redaction
  log.ts, metrics.ts         structured logs; Prometheus counters/gauges
  queue.ts                   serial, deduping, bounded webhook sync queue
  site.ts                    deterministic loom/site@1 consumer record
  site-module.ts             typed PROJECTS/CURATED module + enrich()
  migrate.ts                 on-disk schema migration
  compute.ts                 read, normalise, and address a snapshot without a store
  github/
    client.ts                conditional GETs, Link pagination, jittered retry, rate budget
    discovery.ts             paginated public-owner discovery + include/exclude policy
    guard.ts                 public-repo-only assertion
    collect.ts               bounded repo collection, retention on failure
    cache.ts                 ETag store with recovery; memory-cache.ts is the pure one
  snapshot.ts, entities.ts   normalisation, stable ids, fingerprints
  diff.ts                    added / updated / removed / renamed events
  store.ts                   content-addressed blobs, manifest, outbox, lock, verify
  webhook/
    signature.ts             HMAC-SHA256, constant-time compare, timestamps
    delivery.ts              durable delivery-id and payload-hash log
    receiver.ts              verification + event classification + branch discovery
  triggers.ts                Vercel / repository_dispatch / signed webhook
  pipeline.ts                compute -> diff -> commit -> outbox -> dispatch
  serve-handler.ts           /healthz, /readyz, /state, /metrics, POST webhook
```

Data flow: `GitHubClient` (conditional, cached) → `collectSnapshot` →
`normalizeSnapshot` → `digestOf` → `SnapshotStore.put` → `diffSnapshots` →
`SnapshotStore.commit` → outbox → `dispatchTriggers` → clear outbox.
`buildSiteRecord` derives `loom/site@1` from the committed snapshot.

Event ids: `repo:owner/name` covers metadata, topics, languages, license,
counts, archived, default branch, and timestamps; `release:owner/name@tag` covers
tag, name, publication time, prerelease flag, and URL; `head:owner/name` covers
SHA, message, author, and commit date. `updated` events list the changed
top-level fields. Events are sorted by id and kind, so two runs over the same
pair of snapshots print identical output.

## Webhooks

`loom serve` binds `127.0.0.1:8787` by default:

| Route | Behaviour |
| --- | --- |
| `GET /healthz` | liveness plus the current snapshot id and queue depth |
| `GET /readyz` | 503 while draining or when the store is unreadable |
| `GET /state` | the manifest, or `null` before the first sync |
| `GET /metrics` | Prometheus counters/gauges for HTTP, sync, triggers, queue |
| `POST /webhook` | GitHub webhook: verify → dedupe → enqueue → serial sync → dispatch |

Deploy-relevant events: `push` to a watched branch or the repository's own
default branch, `repository_dispatch`, `release`
(`published`/`released`/`prereleased`), and `repository`
(`renamed`/`deleted`/`archived`/`unarchived`). `ping` is acknowledged without a
sync. Tag pushes, other branches, `workflow_run`, and release edits are
acknowledged and ignored.

Security properties, tested:

- `X-Hub-Signature-256` is an HMAC of the raw bytes; the header algorithm must
  be `sha256`, the digest must be 64 hex characters, and comparison is
  constant-time.
- A delivery id is persisted only after the sync succeeds, so a failed sync can
  be retried and a successful one cannot be replayed.
- `signed-timestamp` mode signs `<unix-seconds>.<body>` and rejects requests
  outside `toleranceSeconds`.
- Body size is capped before verification; JSON must be an object; repository
  names must be `owner/name`; unwatched repositories are ignored.

```console
$ export LOOM_WEBHOOK_SECRET="$(openssl rand -hex 32)"
$ bun src/cli.ts serve --config fixtures/demo.config.json --fixture fixtures/github --store .loom-demo --port 8787
loom serve: listening on http://127.0.0.1:8787
loom serve: webhook path /webhook, secret from LOOM_WEBHOOK_SECRET
loom serve: 2 watched repositories, 2 triggers

$ curl -s localhost:8787/healthz
{"ok":true,"service":"loom","snapshot":null,"createdAt":null}
```

## Verification

```bash
bun run typecheck      # tsc --noEmit, strict + noUncheckedIndexedAccess
bun test               # 244 tests, 27 files
bun run build          # dist/index.js, dist/browser.js, dist/cli.js, dist/types
bun run demo:determinism
bun run verify         # all of the above plus a fixture sync
```

Determinism on my machine:

```console
$ bun run demo:determinism
loom determinism: ok sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases)
  store A: created, then unchanged (8 conditional 304s)
  store B: created independently, 1 identical objects in 1 prefix dir(s)
  verify: A 20 checks ok, B 20 checks ok
```

The suite covers the site contract, schema validation, a browser build of the
data entry, snapshot and store integrity, fuzz cases, and a 50-cycle soak. The
coverage list and the measured sync numbers are in
[docs/VERIFICATION.md](docs/VERIFICATION.md); operational detail and recovery
steps are in [docs/OPERATIONS.md](docs/OPERATIONS.md).

## License

MIT © Mohamed Salahy
