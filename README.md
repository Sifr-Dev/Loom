# Loom

<img src="assets/negative-mark.svg" alt="Negative" width="64" height="64">

**English** | [العربية](README.ar.md)

TypeScript framework for synchronising public GitHub repositories into
deterministic, content-addressed snapshots. Loom emits a stable site-consumer
record (JSON or a typed module) and triggers a rebuild only when that state
actually changed. Use it as an SDK or through the CLI.

[![CI](https://github.com/Sifr-Dev/Loom/actions/workflows/ci.yml/badge.svg)](https://github.com/Sifr-Dev/Loom/actions/workflows/ci.yml)
[![Bun](https://img.shields.io/badge/Bun-1.4-black)](https://bun.sh)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Version](https://img.shields.io/badge/version-0.3.0-black)](CHANGELOG.md)

A website that renders repository cards, releases, and last-commit lines has a
choice: poll every N minutes and redeploy on a timer, or know exactly when the
public surface changed. Loom is the second option. It stores what it observed,
compares the new observation to the old one, and only commits a snapshot and
fires deploy hooks when the comparison is non-empty.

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
- **Emits the site record.** `loom export` derives a deterministic
  `loom/site@1` record from a snapshot, so the site has no GitHub client and no
  hand-authored project dossier. See [docs/SITE_CONTRACT.md](docs/SITE_CONTRACT.md).
- **Never loses a deploy.** A changed snapshot writes a durable outbox, then
  commits, then runs triggers; the outbox clears only after acknowledgement. A
  crash or failed trigger retries on the next poll.
- **Serialises webhooks.** `loom serve` verifies HMAC signatures, dedupes
  delivery ids, and runs syncs through one bounded queue with explicit `503`
  backpressure instead of unbounded concurrency.
- **Triggers only on change.** Vercel deploy hook, GitHub `repository_dispatch`,
  or a generic signed webhook, with a dry-run mode that shows the exact plan and
  never opens a socket.

## Quick start

Offline, from the recorded fixture — no token, no network:

```bash
bun install
bun run demo:sync
bun src/cli.ts diff --config fixtures/demo.config.json --fixture fixtures/github --store .loom-demo
bun src/cli.ts export --store .loom-demo --out site.json
bun src/cli.ts verify --store .loom-demo
bun src/cli.ts doctor --store .loom-demo
```

Observed:

```console
$ bun src/cli.ts sync --config fixtures/demo.config.json --fixture fixtures/github --store .loom-demo
loom sync: created sha256:27ad6635ae60ecfd2b1ad4167a17109f971d8870090c0e8656d35507fbd61e62 (2 repos, 4 releases, 0 not-modified)
  added   head:sifr-dev/loom
  added   head:sifr-dev/stele
  added   release:sifr-dev/loom@v0.1.0
  added   release:sifr-dev/stele@v0.1.0
  added   release:sifr-dev/stele@v0.2.0
  added   release:sifr-dev/stele@v0.3.0-rc.1
  added   repo:sifr-dev/loom
  added   repo:sifr-dev/stele

$ bun src/cli.ts sync --config fixtures/demo.config.json --fixture fixtures/github --store .loom-demo
loom sync: unchanged sha256:27ad6635ae60ecfd2b1ad4167a17109f971d8870090c0e8656d35507fbd61e62 (2 repos, 4 releases, 8 not-modified)

$ bun src/cli.ts verify --store .loom-demo
loom verify: ok (1 objects, 20 checks)
  ok   manifest-present — found
  ok   manifest-schema — schema=loom/manifest@1
  ok   manifest-snapshot-id — sha256:27ad6635ae60ecfd2b1ad4167a17109f971d8870090c0e8656d35507fbd61e62
  ok   snapshot-present — found
  ok   snapshot-bytes — bytes hash to their name
  ok   snapshot-json — parses
  ok   snapshot-canonical — byte-identical to canonical form
  ok   snapshot-schema — schema=loom/snapshot@1
  ok   snapshot-id — sha256:27ad6635ae60ecfd2b1ad4167a17109f971d8870090c0e8656d35507fbd61e62
  ok   manifest-stats — expected {"repos":2,"releases":4,"languages":2,"errors":0}
  ok   snapshot-order — repositories sorted by id
  ok   no-secrets — no credential patterns
  ok   objects-addressed — 1 objects verified
  ok   objects-secret-free — clean
  ok   store-version — store v1
```

Against GitHub:

```bash
export GITHUB_TOKEN=...          # optional; public reads work without it
bun src/cli.ts sync --json
bun src/cli.ts sync --dispatch    # fire configured triggers if the snapshot changed
```

## Use it as an SDK

```ts
import { Loom } from "@sifr-dev/loom";

const loom = await Loom.open("loom.config.json", { token: process.env.GITHUB_TOKEN });
loom.subscribe((event) => {
  if (event.type === "sync") console.log(event.outcome.status, event.outcome.diff.summary);
});
const outcome = await loom.sync({ dispatch: true });
const record = await loom.siteRecord();       // loom/site@1
const module = await loom.siteModule();        // typed PROJECTS + enrich()
await loom.close();
```

Plugins, lifecycle/shutdown, `verifyWebhook`, PAT scopes, polled-vs-webhook
coverage, and a separate-repository example are in [docs/SDK.md](docs/SDK.md).
`bun run examples/consumer.ts` is a runnable consumer.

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

`discovery.owners` makes new **public** repositories appear with no config or
site edit. The owner listing is paginated; private/internal entries,
archived repositories, and forks are excluded by default; `include`/`exclude`
globs (`Sifr-Dev/*`, `Sifr-Dev/Ob?erse`) narrow the set deterministically.
Explicit `repos` remain supported and bypass discovery policy. A discovery
failure aborts the sync, so a partial list can never look like deletions.

`ownerAliases` keeps an **account rename** canonical: old login -> current login
is applied before every request, so repository ids, diffs, and site data use the
new login and an old owner never appears in project data. Use
`discovery.owners: ["me"]` to track the authenticated account via `GET /user`;
a redirect from the old login is detected automatically, while a hard `404`
needs an explicit alias (doctor reports alias cycles). See
[docs/MIGRATION-ACCOUNT-RENAME.md](docs/MIGRATION-ACCOUNT-RENAME.md) for the
one-time human/CLI checklist; Loom cannot rename the account or rewrite
arbitrary source.

Privacy boundary: discovery reads the public owner/repository endpoints, filters
any `private: true` or non-`public` visibility entry before it is even fetched,
and the public guard runs again on every repository response. A token only
raises the rate limit; it never widens what Loom will store. The site record is
therefore a public-surface record, not an account dump.

Required data versus curated enrichment: Loom emits every required generic
project field (identity, description, topics, languages, counts, branch, URLs,
timestamps, newest release, head). Site-only enrichment (tagline, category,
maturity, flagship, narrative, capabilities, benchmarks) is never invented or
required by Loom; the site overlays it by `project.id` and must render a generic
card when no enrichment exists. See
[docs/SITE_CONTRACT.md](docs/SITE_CONTRACT.md#required-data-versus-curated-enrichment).

`collect` is opt-in and bounded: README state (with a truncated excerpt), branch
heads (default plus `extraBranches`), commit comments, issue/PR comments,
workflow definitions, and the latest CI run. Each list has its own limit, so a
high-activity repository cannot make the snapshot or the website module grow
without bound. With every flag false the snapshot keeps the minimal shape.

Authentication: public reads work anonymously at 60 requests/hour. **Live sync
should use a PAT** (or GitHub App token) in `GITHUB_TOKEN` (override with
`--token-env`); Loom only ever reads it by name and never writes it to config,
snapshots, or logs. Fine-grained read access to public repositories is enough;
private/internal repositories are rejected by policy. See
[docs/SDK.md](docs/SDK.md#authentication-and-pat-scopes).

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

The snapshot payload carries no timestamps of its own — only GitHub's — so the
content address is a function of observed state alone. `createdAt` lives in the
manifest and is excluded from the digest on purpose.

## Architecture

```
src/
  index.ts                   public SDK entry point (typed exports)
  sdk.ts                     Loom class: sync, plugins, events, webhook, lifecycle
  cli.ts, args.ts            command dispatch and strict flag parsing
  config.ts                  schema validation, defaults, alias table, collect policy
  canonical.ts, digest.ts    canonical JSON + sha256 content addresses
  concurrency.ts             ordered bounded fan-out with cancellation
  secrets.ts                 credential-pattern scanner, log redaction
  log.ts, metrics.ts         structured logs; Prometheus counters/gauges
  queue.ts                   serial, deduping, bounded webhook sync queue
  site.ts                    deterministic loom/site@1 consumer record
  site-module.ts             typed PROJECTS/CURATED module + enrich()
  migrate.ts                 on-disk schema migration
  github/
    client.ts                conditional GETs, Link pagination, jittered retry, rate budget
    discovery.ts             paginated public-owner discovery + include/exclude policy
    guard.ts                 public-repo-only assertion
    collect.ts               bounded repo collection, retention on failure
    cache.ts, fixture.ts     ETag store with recovery; recorded-response transport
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

## Event model

| Entity id | Fingerprint covers |
| --- | --- |
| `repo:owner/name` | metadata, topics, languages, license, counts, archived, default branch, timestamps |
| `release:owner/name@tag` | tag, name, publication time, prerelease flag, URL |
| `head:owner/name` | SHA, message, author, commit date |

`updated` events list the changed top-level fields. A rename produces
`kind: "updated"`, `previousId`, and an entry in `renames`; release ids keep
their tag while the repository part is rewritten. Events are sorted by id and
kind, so two runs over the same pair of snapshots print identical output.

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

Syncs run through one queue. A duplicate delivery while queued is answered
`202 duplicate`; a full queue is `503` with `Retry-After: 5`. SIGTERM/SIGINT
stop accepting work, drain accepted jobs within `shutdownTimeoutSeconds`, then
close the listener.

Security properties, tested:

- `X-Hub-Signature-256` is an HMAC of the **raw bytes**; the header algorithm
  must be `sha256`, the digest must be 64 hex characters, and comparison is
  constant-time.
- A delivery id is persisted only **after** the sync succeeds. A failed sync can
  be retried by GitHub; a successful one cannot be replayed.
- `signed-timestamp` mode signs `<unix-seconds>.<body>` and rejects requests
  outside `toleranceSeconds`, so a captured request expires. The same body hash
  inside the window is a duplicate.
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
bun test               # 224 tests, 23 files
bun run build          # bundles src/cli.ts to dist/cli.js
bun run demo:determinism
bun run bench          # measured conditional-request / deploy evidence
bun run verify         # all of the above plus a fixture sync
```

Observed determinism proof:

```console
$ bun run demo:determinism
loom determinism: ok — sha256:27ad6635ae60ecfd2b1ad4167a17109f971d8870090c0e8656d35507fbd61e62 (2 repos, 4 releases)
  store A: created, then unchanged (8 conditional 304s)
  store B: created independently, 1 identical objects in 1 prefix dir(s)
  verify: A 20 checks ok, B 20 checks ok
```

The test suite covers, among others: canonical JSON and digest stability, ETag
`304` replay, pagination and page-loop refusal, `5xx` retry with jitter, `429`
`Retry-After` as seconds and HTTP date, proactive rate-limit budget, an exhausted
primary limit, transport retries, cancellation, the public-repo guard,
paginated public-owner discovery with private/archived/fork/include/exclude
policy, new-repository appearance/disappearance, generic site records without a
dossier, content-addressed dedupe, atomic writes, tamper and missing-object
detection, secret refusal, deterministic repeat syncs, diff add/update/remove,
rename aliasing (including releases and chains), signature valid/invalid/sha1/
malformed, signed timestamps and replay, delivery dedupe across restarts,
trigger dry-run without network, trigger signing and redaction, queue
ordering/dedupe/backpressure, outbox crash recovery, cache/webhook/outbox
quarantine, lock contention, migration, doctor, export determinism, 25-seed
order fuzz, a 50-cycle soak, and CLI exit codes.

Measured evidence (full run in [docs/EVIDENCE.md](docs/EVIDENCE.md)):

```console
$ bun run bench
{"schema":"loom/bench@1","cycles":100,
 "cold":{"ms":39.65,"status":"created","requests":8,"notModified":0},
 "warm":{"totalMs":138.42,"perPollMs":1.38,"requests":800,"notModified":800,
          "commits":0,"triggerCalls":1,"conditionalHitRate":1}}
```

100 unchanged polls: 800/800 conditional `304`s, 0 commits, 0 extra deploy
triggers, ~1.4 ms per warm poll (0.6–1.4 ms across runs) in the fixture harness.

Live discovery measured on 2026-11-30: 40 public repositories selected,
164 cold requests, then 164/164 `304`s with no commit on the immediate second
poll; `Aperture` and `Flux` appeared without a config edit, and `Flux`'s
`master` branch was read correctly.

## Limitations

Honest boundaries of the current implementation:

- **Polling, not streaming.** GitHub has no push channel for repository
  metadata; `watch` uses conditional requests, but a run still costs a request
  per configured endpoint. `304` responses do not consume the rate limit.
- **No GitHub App / OAuth.** Authentication is a bearer token from the
  environment. Public reads work anonymously at 60 requests/hour.
- **One writer per store.** A lock refuses a second writer (exit 8), and stale
  locks are taken over after ten minutes. The lock is host-local, not
  distributed across machines.
- **Trigger delivery is at-least-once.** The outbox and
  `X-Loom-Delivery: <snapshot>` make a retry idempotent; exactly-once is not
  claimed across an arbitrary network partition.
- **Full-set sync per webhook.** A push triggers a sync of every configured
  repository, not just the pushed one. That is correct but not minimal.
- **Releases are bounded by config.** `releases` caps exported entries at 100;
  pagination is followed only up to that requested count.
- **Aliases are manual.** Repository renames must be added to `aliases`;
  GitHub's redirect metadata is not followed automatically. Discovery is
  owner-scoped: a repository moved to another owner needs an explicit entry or
  an added discovery owner.
- **Secret scanning is pattern-based.** It catches GitHub, Slack, OpenAI, AWS,
  JWT, private-key, and Vercel hook shapes, and refuses to store them. It is a
  guardrail, not a guarantee.
- **Snapshots are not signed.** They are content-addressed, not attributable.
  Integrity checks detect corruption, not a malicious writer.
- **`verify` requires a committed snapshot.** An empty store fails
  `manifest-present` by design; "nothing to verify" is not "verified".
- **Fixture transport is a model.** It replays recorded GitHub responses with
  ETag semantics; it cannot reproduce every GitHub edge case.
- **No long-duration soak is claimed.** The soak test covers 50 cycles; an
  hours/days soak and multi-host failover remain operational work.

Operational detail, recovery steps, and metrics are in
[docs/OPERATIONS.md](docs/OPERATIONS.md). The site integration contract is in
[docs/SITE_CONTRACT.md](docs/SITE_CONTRACT.md).

## License

MIT © Mohamed Salahi
