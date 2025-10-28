# Evidence

Measured, reproducible observations. This file is deliberately small and
numeric; it is not a claim of universal performance or "world-class" status.
Every command runs through the shared build lock on the reference workstation.

## Verification run (2025-01-06)

```console
$ bun run typecheck
tsc --noEmit                                  # clean, strict + noUncheckedIndexedAccess

$ bun test
189 pass, 0 fail, 841 expect() calls across 17 files

$ bun run build
Bundled 41 modules; dist/cli.js ~86 KB

$ bun run demo:determinism
loom determinism: ok — sha256:27ad6635... (2 repos, 4 releases)
  store A: created, then unchanged (8 conditional 304s)
  store B: created independently, 1 identical object in 1 prefix dir
  verify: A 20 checks ok, B 20 checks ok
```

## Sync cost and reliability (`bun run bench`, 100 unchanged polls)

```json
{"schema":"loom/bench@1","cycles":100,
 "cold":{"ms":39.65,"status":"created","requests":8,"notModified":0},
 "warm":{"totalMs":138.42,"perPollMs":1.38,"requests":800,"notModified":800,
          "commits":0,"triggerCalls":1,"conditionalHitRate":1},
 "maxRssKb":73364}
```

Interpretation:

- **Unchanged polls are conditional-only.** 800/800 requests were `304`; no
  payload was re-read from GitHub and the primary rate limit is not charged.
- **Unchanged polls do not deploy.** 0 commits and 0 additional trigger calls
  over 100 polls. The single trigger call is the initial creation.
- **One trigger per change**, not one per poll: the outbox clears after
  acknowledgement and is not replayed.
- **Wall cost** is ~1.4 ms per warm poll (0.6–1.4 ms across runs) for two repositories with local
  fixtures; the production cost is dominated by GitHub round-trips, not Loom.

## Product-contract tests (recorded fixtures)

| Contract | Test |
| --- | --- |
| New public repo → new snapshot + site record, no hand edit | `tests/contract.test.ts` “produces a new deterministic snapshot…” |
| Metadata + release + head changes → precise fields, 1 trigger | “…produce one trigger” |
| Unchanged poll → 8/8 304s, no trigger | “an unchanged poll is cheap…” |
| Rename → aliased updates, release tags preserved, 1 trigger | “a rename is one aliased update…” |
| Delete → deterministic removes of head/releases/repo | “removing a repository removes…” |
| Failed fetch → retained copy, no false deletion, no deploy | “a transient repository failure retains…” |
| Crash after commit → outbox retried exactly once | “a commit that crashes before dispatch…” |
| `master` default branch → webhook accepted | “a push to the repository default branch…” |
| Webhook replay/dedupe/order/backpressure | `tests/webhook.test.ts`, `tests/queue.test.ts`, `tests/serve-handler.test.ts` |
| Corrupt cache/webhook/outbox, stale lock, missing object | `tests/integrity.test.ts`, `tests/operator.test.ts` |
| Fuzz invariants (25 deterministic seeds) | `tests/fuzz.test.ts` |
| 50-cycle soak | `tests/soak.test.ts` |