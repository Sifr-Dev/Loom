# Loom

<img src="assets/negative-mark.svg" alt="Negative" width="64" height="64">

**English** | [العربية](README.ar.md)

Public-repository synchronization engine. Loom reads public GitHub state into a
deterministic, content-addressed snapshot and triggers a rebuild only when that
state actually changed.

[![CI](https://github.com/Sifr-Dev/Loom/actions/workflows/ci.yml/badge.svg)](https://github.com/Sifr-Dev/Loom/actions/workflows/ci.yml)
[![Bun](https://img.shields.io/badge/Bun-1.4-black)](https://bun.sh)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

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
- **Verifies signed webhooks.** HMAC-SHA256 over the raw body, constant-time
  comparison, delivery-id dedupe, and an optional signed-timestamp mode with a
  tolerance window for non-GitHub senders.
- **Triggers only on change.** Vercel deploy hook, GitHub `repository_dispatch`,
  or a generic signed webhook, with a dry-run mode that shows the exact plan and
  never opens a socket.

## Quick start

Offline, from the recorded fixture — no token, no network:

```bash
bun install
bun run demo:sync
bun src/cli.ts diff --fixture fixtures/github --store .loom-demo
bun src/cli.ts verify --store .loom-demo
```

Observed:

```console
$ bun src/cli.ts sync --fixture fixtures/github --store .loom-demo
loom sync: created sha256:27ad6635ae60ecfd2b1ad4167a17109f971d8870090c0e8656d35507fbd61e62 (2 repos, 4 releases, 0 not-modified)
  added   head:sifr-dev/loom
  added   head:sifr-dev/stele
  added   release:sifr-dev/loom@v0.1.0
  added   release:sifr-dev/stele@v0.1.0
  added   release:sifr-dev/stele@v0.2.0
  added   release:sifr-dev/stele@v0.3.0-rc.1
  added   repo:sifr-dev/loom
  added   repo:sifr-dev/stele

$ bun src/cli.ts sync --fixture fixtures/github --store .loom-demo
loom sync: unchanged sha256:27ad6635ae60ecfd2b1ad4167a17109f971d8870090c0e8656d35507fbd61e62 (2 repos, 4 releases, 8 not-modified)

$ bun src/cli.ts verify --store .loom-demo
loom verify: ok (1 objects, 15 checks)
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

## Commands

| Command | What it does | Exit |
| --- | --- | --- |
| `loom sync` | Fetch, diff against HEAD, commit only on change, optionally dispatch triggers | 0, 1 on trigger failure |
| `loom watch` | Repeat `sync` on an interval using conditional requests | 0 |
| `loom serve` | HTTP webhook receiver; verifies, dedupes, syncs, dispatches | 0 on start |
| `loom diff` | Compare `--from` (default `HEAD`) with `--to` (default `remote`) | 0 changed, 7 unchanged |
| `loom verify` | Re-hash every blob, re-check the manifest and order, scan for secrets | 0, 3 on failure |
| `loom snapshot` | Read the source and print or write the snapshot without committing | 0 |

Global flags: `--help`, `--version`. Every command accepts `--config <path>`,
`--store <path>`, `--fixture <dir>`, and `--json` where it applies. Unknown
flags and extra positionals are usage errors (exit 2), never silently ignored.

Exit codes: `0` ok, `1` failure, `2` usage, `3` verification failed, `4`
non-public repository, `5` unauthorized webhook, `7` unchanged diff.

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
  "store": ".loom",
  "triggers": [
    { "kind": "vercel", "urlEnv": "VERCEL_DEPLOY_HOOK_URL" },
    { "kind": "github-dispatch", "repo": "Sifr-Dev/site", "eventType": "loom-sync", "tokenEnv": "SITE_DISPATCH_TOKEN" },
    { "kind": "webhook", "urlEnv": "SINK_URL", "secretEnv": "SINK_SECRET" }
  ],
  "webhook": { "path": "/webhook", "secretEnv": "LOOM_WEBHOOK_SECRET", "toleranceSeconds": 300, "maxBodyBytes": 1048576 },
  "watch": { "intervalSeconds": 60 }
}
```

`repos` entries must be `owner/name`; `..`, extra slashes, and control characters
are rejected. `store` must stay inside the project. Aliases are
case-insensitive and chains are followed with cycle protection.

## Store layout

```
.loom/
  manifest.json            # the only pointer: schema, snapshot id, createdAt, stats, source
  objects/ab/cdef….json    # canonical JSON bytes named by sha256 of those bytes
  cache/http.json          # ETag -> body, so 304s are answered without a payload
  webhook-state.json       # processed delivery ids and signed-payload hashes
```

Writes go through a sibling temp file, `fsync`, `rename`, and a directory
`fsync`. A reader sees the previous snapshot or the next one, never a partial
one, and a crash leaves a complete file. Re-committing the snapshot that is
already `HEAD` is a no-op, so `createdAt` does not churn on every poll.

The snapshot payload carries no timestamps of its own — only GitHub's — so the
content address is a function of observed state alone. `createdAt` lives in the
manifest and is excluded from the digest on purpose.

## Architecture

```
src/
  cli.ts, args.ts            command dispatch and strict flag parsing
  config.ts                  schema validation, defaults, alias table
  canonical.ts, digest.ts    canonical JSON + sha256 content addresses
  secrets.ts                 credential-pattern scanner and log redaction
  github/
    client.ts                conditional GETs, Link pagination, retry, rate limits
    guard.ts                 public-repo-only assertion
    collect.ts               repos, languages, releases, head commit -> payload
    cache.ts, fixture.ts     ETag store; recorded-response fetch transport
  snapshot.ts, entities.ts   normalisation, stable ids, fingerprints
  diff.ts                    added / updated / removed / renamed events
  store.ts                   content-addressed blobs, manifest, verify
  webhook/
    signature.ts             HMAC-SHA256, constant-time compare, timestamps
    delivery.ts              durable delivery-id and payload-hash log
    receiver.ts              verification + event classification
  triggers.ts                Vercel / repository_dispatch / generic webhook
  pipeline.ts                compute -> diff -> commit -> dispatch
  serve-handler.ts           /healthz, /state, POST webhook
```

Data flow: `GitHubClient` (conditional, cached) → `collectSnapshot` →
`normalizeSnapshot` → `digestOf` → `SnapshotStore.put` → `diffSnapshots` →
`SnapshotStore.commit` → `dispatchTriggers`.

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
| `GET /healthz` | liveness plus the current snapshot id |
| `GET /state` | the manifest, or `null` before the first sync |
| `POST /webhook` | GitHub webhook: verify → dedupe → classify → sync → dispatch |

Deploy-relevant events: `push` to a watched branch, `repository_dispatch`,
`release` (`published`/`released`/`prereleased`), and `repository`
(`renamed`/`deleted`/`archived`/`unarchived`). `ping` is acknowledged without a
sync. Tag pushes, other branches, `workflow_run`, and release edits are
acknowledged and ignored.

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
$ bun src/cli.ts serve --fixture fixtures/github --store .loom-demo --port 8787
loom serve: listening on http://127.0.0.1:8787
loom serve: webhook path /webhook, secret from LOOM_WEBHOOK_SECRET
loom serve: 2 watched repositories, 2 triggers

$ curl -s localhost:8787/healthz
{"ok":true,"service":"loom","snapshot":null,"createdAt":null}
```

## Verification

```bash
bun run typecheck      # tsc --noEmit, strict + noUncheckedIndexedAccess
bun test               # 122 tests, 8 files
bun run build          # bundles src/cli.ts to dist/cli.js
bun run demo:determinism
bun run verify         # all of the above plus a fixture sync
```

Observed determinism proof:

```console
$ bun run demo:determinism
loom determinism: ok — sha256:27ad6635ae60ecfd2b1ad4167a17109f971d8870090c0e8656d35507fbd61e62 (2 repos, 4 releases)
  store A: created, then unchanged (8 conditional 304s)
  store B: created independently, 1 identical objects in 1 prefix dir(s)
  verify: A 15 checks ok, B 15 checks ok
```

The test suite covers, among others: canonical JSON and digest stability, ETag
`304` replay, pagination, `5xx` retry with backoff, `429` `Retry-After`, an
exhausted primary rate limit, transport retries, the public-repo guard,
content-addressed dedupe, atomic writes, tamper and missing-object detection,
secret refusal, deterministic repeat syncs, diff add/update/remove, rename
aliasing (including releases and chains), signature valid/invalid/sha1/
malformed, signed timestamps and replay, delivery dedupe across restarts,
trigger dry-run without network, trigger signing and redaction, and CLI exit
codes.

## Limitations

Honest boundaries of the current implementation:

- **Polling, not streaming.** GitHub has no push channel for repository
  metadata; `watch` uses conditional requests, but a run still costs a request
  per configured endpoint. `304` responses do not consume the rate limit.
- **No GitHub App / OAuth.** Authentication is a bearer token from the
  environment. Public reads work anonymously at 60 requests/hour.
- **One process owns the store.** Delivery dedupe is durable, but two `serve`
  processes on one store race on the manifest and delivery log. Run one writer.
- **Full-set sync per webhook.** A push triggers a sync of every configured
  repository, not just the pushed one. That is correct but not minimal.
- **Releases are one page.** `releases` fetches at most 100 entries (the
  configured count, capped) and does not paginate further.
- **Aliases are manual.** Repository renames must be added to `aliases`;
  GitHub's redirect metadata is not followed automatically.
- **Secret scanning is pattern-based.** It catches GitHub, Slack, OpenAI, AWS,
  JWT, private-key, and Vercel hook shapes, and refuses to store them. It is a
  guardrail, not a guarantee.
- **Snapshots are not signed.** They are content-addressed, not attributable.
  Integrity checks detect corruption, not a malicious writer.
- **`verify` requires a committed snapshot.** An empty store fails
  `manifest-present` by design; "nothing to verify" is not "verified".
- **Fixture transport is a model.** It replays recorded GitHub responses with
  ETag semantics; it cannot reproduce every GitHub edge case.
- **Trigger retries are not queued.** A failed dispatch is reported and makes
  the command exit 1; a durable outbox is future work.

## License

MIT © Mohamed Salahi
