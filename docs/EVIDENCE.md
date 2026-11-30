# Evidence

Measured, reproducible observations. This file is deliberately small and
numeric; it is not a claim of universal performance or "world-class" status.
Every command runs through the shared build lock on the reference workstation.

## Verification run (2026-11-30)

```console
$ bun run typecheck
tsc --noEmit                                  # clean, strict + noUncheckedIndexedAccess

$ bun test
176 pass, 0 fail, 796 expect() calls across 16 files

$ bun run build
Bundled 41 modules; dist/cli.js ~86 KB

$ bun run demo:determinism
loom determinism: ok — sha256:27ad6635... (2 repos, 4 releases)
  store A: created, then unchanged (8 conditional 304s)
  store B: created independently, 1 identical object in 1 prefix dir
  verify: A 18 checks ok, B 18 checks ok
```

## Sync cost and reliability (`bun run bench`, 100 unchanged polls)

```json
{"schema":"loom/bench@1","cycles":100,
 "cold":{"ms":46.53,"status":"created","requests":8,"notModified":0},
 "warm":{"totalMs":124.25,"perPollMs":1.24,"requests":800,"notModified":800,
          "commits":0,"triggerCalls":1,"conditionalHitRate":1},
 "maxRssKb":72992}
```

Interpretation:

- **Unchanged polls are conditional-only.** 800/800 requests were `304`; no
  payload was re-read from GitHub and the primary rate limit is not charged.
- **Unchanged polls do not deploy.** 0 commits and 0 additional trigger calls
  over 100 polls. The single trigger call is the initial creation.
- **One trigger per change**, not one per poll: the outbox clears after
  acknowledgement and is not replayed.
- **Wall cost** is ~1.2 ms per warm poll for two repositories with local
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

## What is not proven

- No live GitHub run is claimed here; the default CI path is fixture-backed.
  A token-enabled `loom sync --json` is the live check.
- No long-duration (hours/days) soak or multi-host distributed lock.
- Trigger delivery is at-least-once with an idempotency key, not exactly-once
  under arbitrary partitions.
- Fixture transport models GitHub; it does not reproduce every GitHub edge case.
