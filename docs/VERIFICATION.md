# Verification

**English** | [العربية](ar/VERIFICATION.md)

Run these from a checkout after `bun install`. They need no token and no
network: every GitHub response is a recorded fixture.

```bash
bun run typecheck      # tsc --noEmit, strict and noUncheckedIndexedAccess
bun test               # 244 tests, 27 files
bun run build          # dist/index.js, dist/browser.js, dist/cli.js, dist/types
bun run demo:determinism
bun run bench          # conditional-request and deploy measurements
bun run verify         # typecheck, test, build, fixture sync, determinism
```

## Test suite

```console
$ bun test
bun test v1.4.5 (a7733435c)

 244 pass
 0 fail
Ran 244 tests across 27 files. [2.78s]
```

The suite covers:

- canonical JSON and digest stability across key order and process restarts;
- ETag replay, pagination, page-loop refusal, `5xx` retry with jitter, `429`
  `Retry-After` as seconds and as an HTTP date, proactive rate-limit budget, an
  exhausted primary limit, transport retries, and cancellation;
- the public-repository guard, paginated owner discovery, the
  private/archived/fork/include/exclude policy, a new repository appearing, and
  a repository disappearing;
- content-addressed dedupe, atomic writes, tamper detection, a missing object,
  secret refusal, and deterministic repeat syncs;
- diff add, update, remove, and rename aliasing, including releases and alias
  chains;
- webhook signatures (valid, invalid, sha1, malformed), signed timestamps,
  replay, delivery dedupe across restarts, and trigger redaction;
- queue ordering, dedupe, backpressure, outbox crash recovery, cache and outbox
  quarantine, lock contention, migration, doctor, and export determinism;
- real exports against `schema/site@1.json`, a browser build of the data entry,
  a scan of its module graph for environment-specific APIs, a 25-seed order
  fuzz, a 50-cycle soak, and the CLI exit codes.

## Offline sync and store check

```console
$ bun src/cli.ts sync --config fixtures/demo.config.json --fixture fixtures/github --store .loom-doc
loom sync: created sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases, 0 not-modified, 23ms)
  added   head:sifr-dev/loom
  added   head:sifr-dev/stele
  added   release:sifr-dev/loom@v0.1.0
  added   release:sifr-dev/stele@v0.1.0
  added   release:sifr-dev/stele@v0.2.0
  added   release:sifr-dev/stele@v0.3.0-rc.1
  added   repo:sifr-dev/loom
  added   repo:sifr-dev/stele

$ bun src/cli.ts sync --config fixtures/demo.config.json --fixture fixtures/github --store .loom-doc
loom sync: unchanged sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases, 8 not-modified, 13ms)

$ bun src/cli.ts export --store .loom-doc --out site.json
loom export: wrote site.json from sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (sha256:f28846551d82d7357cae43572328b2d82c6681910a44c252b5ba5a033f36fee2)

$ bun src/cli.ts verify --store .loom-doc
loom verify: ok (1 objects, 20 checks)
  ok   manifest-present - found
  ok   manifest-schema - schema=loom/manifest@1
  ok   manifest-snapshot-id - sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad
  ok   snapshot-present - found
  ok   snapshot-bytes - bytes hash to their name
  ok   snapshot-json - parses
  ok   snapshot-canonical - byte-identical to canonical form
  ok   snapshot-schema - schema=loom/snapshot@1
  ok   snapshot-id - sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad
  ok   manifest-stats - expected {"repos":2,"releases":4,"languages":2,"errors":0,"readmes":0,"branches":0,"commitComments":0,"issueComments":0,"workflows":0}
  ok   snapshot-order - repositories sorted by id
  ok   snapshot-releases - releases are non-draft and newest first
  ok   no-secrets - no credential patterns
  ok   objects-addressed - 1 objects verified
  ok   objects-secret-free - clean
  ok   store-version - store v1
  ok   outbox-valid - absent
  ok   outbox-target - absent
  ok   site-record - absent
  ok   site-record-snapshot - absent
```

The second sync reports `8 not-modified`: every conditional request returned
`304` and the snapshot id did not change.

## Determinism

```console
$ bun run demo:determinism
loom determinism: ok sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases)
  store A: created, then unchanged (8 conditional 304s)
  store B: created independently, 1 identical objects in 1 prefix dir(s)
  verify: A 20 checks ok, B 20 checks ok
```

Store A and store B are independent directories. Both read the same fixture and
produce one object with the same name and the same bytes.

## Measured sync cost

```console
$ bun run bench
{"schema":"loom/bench@1","cycles":100,"cold":{"ms":28.69,"status":"created","requests":8,"notModified":0},"warm":{"totalMs":94.87,"perPollMs":0.95,"requests":800,"notModified":800,"commits":0,"triggerCalls":1,"conditionalHitRate":1},"maxRssKb":76640}
```

The warm phase is 100 polls of unchanged state: 800 conditional requests, 800
`304`s, zero commits, and one trigger call for the single change that opened the
phase. The per-poll cost is the first request plus the cached replay, not a full
fetch.

## What the checks do not prove

- The fixtures model GitHub. They cannot reproduce every edge case in the live
  API.
- A snapshot is content-addressed, not signed. `loom verify` detects corruption,
  not a malicious writer with access to the store.
- Secret scanning is pattern-based. It catches the shapes listed in the SDK
  guide, not every possible secret.
- The store lock is local to one host. Two hosts writing the same directory are
  outside the guarantee.
