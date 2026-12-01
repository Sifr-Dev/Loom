# Verification

Run from a checkout after `bun install`:

```bash
bun run typecheck      # tsc --noEmit, strict + noUncheckedIndexedAccess
bun test               # 244 tests, 27 files
bun run build          # dist/index.js, dist/browser.js, dist/cli.js, dist/types
bun run demo:determinism
bun run bench          # conditional-request and deploy measurements
bun run verify         # all of the above plus a fixture sync
```

## Offline sync and store check

```console
$ bun src/cli.ts sync --config fixtures/demo.config.json --fixture fixtures/github --store .loom-demo
loom sync: created sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases, 0 not-modified)
  added   head:sifr-dev/loom
  added   head:sifr-dev/stele
  added   release:sifr-dev/loom@v0.1.0
  added   release:sifr-dev/stele@v0.1.0
  added   release:sifr-dev/stele@v0.2.0
  added   release:sifr-dev/stele@v0.3.0-rc.1
  added   repo:sifr-dev/loom
  added   repo:sifr-dev/stele

$ bun src/cli.ts sync --config fixtures/demo.config.json --fixture fixtures/github --store .loom-demo
loom sync: unchanged sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases, 8 not-modified)

$ bun src/cli.ts verify --store .loom-demo
loom verify: ok (1 objects, 20 checks)
  ok   manifest-present — found
  ok   manifest-schema — schema=loom/manifest@1
  ok   manifest-snapshot-id — sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad
  ok   snapshot-present — found
  ok   snapshot-bytes — bytes hash to their name
  ok   snapshot-json — parses
  ok   snapshot-canonical — byte-identical to canonical form
  ok   snapshot-schema — schema=loom/snapshot@1
  ok   snapshot-id — sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad
  ok   manifest-stats — expected {"repos":2,"releases":4,"languages":2,"errors":0}
  ok   snapshot-order — repositories sorted by id
  ok   no-secrets — no credential patterns
  ok   objects-addressed — 1 objects verified
  ok   objects-secret-free — clean
  ok   store-version — store v1
```

## Determinism

```console
$ bun run demo:determinism
loom determinism: ok sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases)
  store A: created, then unchanged (8 conditional 304s)
  store B: created independently, 1 identical objects in 1 prefix dir(s)
  verify: A 20 checks ok, B 20 checks ok
```

## Test coverage

The suite covers canonical JSON and digest stability, ETag `304` replay,
pagination and page-loop refusal, `5xx` retry with jitter, `429` `Retry-After`
as seconds and HTTP date, proactive rate-limit budget, an exhausted primary
limit, transport retries, cancellation, the public-repo guard, paginated
public-owner discovery with the private/archived/fork/include/exclude policy,
new-repository appearance and disappearance, generic site records without a
dossier, content-addressed dedupe, atomic writes, tamper and missing-object
detection, secret refusal, deterministic repeat syncs, diff add/update/remove,
rename aliasing (including releases and chains), signature valid/invalid/sha1/
malformed, signed timestamps and replay, delivery dedupe across restarts,
trigger dry-run without network, trigger signing and redaction, queue
ordering/dedupe/backpressure, outbox crash recovery, cache/webhook/outbox
quarantine, lock contention, migration, doctor, and export determinism.

It also validates real exports against `schema/site@1.json`, builds the browser
entry for a browser target and scans its module graph for environment-specific
APIs, runs a 25-seed order fuzz, a 50-cycle soak, and the CLI exit codes.

## Measured evidence

```console
$ bun run bench
{"schema":"loom/bench@1","cycles":100,
 "cold":{"ms":27.84,"status":"created","requests":8,"notModified":0},
 "warm":{"totalMs":96.29,"perPollMs":0.96,"requests":800,"notModified":800,
          "commits":0,"triggerCalls":1,"conditionalHitRate":1},
 "maxRssKb":77112}
```

100 unchanged polls: 800/800 conditional `304`s, 0 commits, 0 extra deploy
triggers, under 1 ms per warm poll in the fixture harness.

Live discovery on 2026-11-30 selected 40 public repositories and made 164 cold
requests; the immediate second poll returned 164/164 `304`s with no commit.
`Aperture` and `Flux` appeared without a config edit, and `Flux`'s `master`
branch was read correctly.

The wider evidence log is in [EVIDENCE.md](EVIDENCE.md).
