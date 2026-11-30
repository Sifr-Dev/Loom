# Evidence

Measured, reproducible observations. This file is deliberately small and
numeric; it is not a claim of universal performance or "world-class" status.
Every command runs through the shared build lock on the reference workstation.

## Verification run (2026-11-30)

```console
$ bun run typecheck
tsc --noEmit                                  # clean, strict + noUncheckedIndexedAccess

$ bun test
224 pass, 0 fail, 1109 expect() calls across 23 files

$ bun run build
Bundled 31 modules into dist/index.js (155.6 KB) and 44 into dist/cli.js (109.4 KB); 28 declaration files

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
| New public repo → new snapshot + site record, no hand edit | `tests/discovery.test.ts` “new repo appears…” |
| Discovery policy: private/archived/fork/include/exclude | `tests/discovery.test.ts` policy tests |
| Discovery disappearance is deterministic | “a repository that disappears…” |
| Discovered rename pairs through aliases | “a discovered rename is paired…” |
| Discovery failure is fail-closed | “a discovery failure is fail-closed…” |
| Metadata + release + head changes → precise fields, 1 trigger | `tests/contract.test.ts` “…produce one trigger” |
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

## Live read-only run (2026-11-30, public GitHub)

Configured `Sifr-Dev/Stele` (`main`), `Sifr-Dev/Loom` (`main`), and
`Sifr-Dev/SerpApi-Tutorial` (`master`) with a bearer token supplied from the
local credential store (never printed or stored). Store in a temporary
directory.

```console
$ loom sync --config <temp> --store <temp>/store --json
status=created
snapshot=sha256:fc66b4f5e51ee4e9d19d4714a02f81348d4aa3cd6e7ad8cb212a229a84507a2e
stats={"repos":3,"releases":0,"languages":2,"errors":0}
summary={"added":6,"updated":0,"removed":0,"renamed":0,"total":6}
requests=12 notModified=0

$ loom sync ... (immediately again)
status=unchanged snapshot=<same>
requests=12 notModified=12 durationMs=1907

$ loom export ... --out site.json
schema=loom/site@1 complete=true
projects: sifr-dev/loom (main), sifr-dev/serpapi-tutorial (master),
          sifr-dev/stele (main)

$ loom verify ...
loom verify: ok (1 objects, 20 checks)
```

This exercises the real conditional-request path and proves a `master`-based
repository is discovered and exported without changing the branch config. The
second live poll was 12/12 `304`s, so an unchanged cycle costs no rate-limit
budget and triggers nothing.

## Live read-only SDK proof (2026-11-30, public GitHub)

Run with the local `gh` credential supplied through `GITHUB_TOKEN` (never
printed or stored), no fixture, store in a temporary directory:

```console
$ bun /tmp/loom-live/proof.ts
{"step":"discover","repos":40,"owners":["sifr-dev"],
 "counts":{"selected":40,"not-public":0,"archived":0,"fork":1,
           "excluded":2,"not-included":0,"invalid":0,"wrong-owner":0}}
{"step":"sample","first":["Sifr-Dev/Aegis","Sifr-Dev/Aether","Sifr-Dev/Aion"],
 "last":["Sifr-Dev/Vates","Sifr-Dev/Verdant","Sifr-Dev/Vestige"]}
{"step":"export","schema":"loom/site@1","complete":true,"projects":2,
 "detail":[
   {"id":"sifr-dev/loom","branch":"main","head":"855a2f3cd201",
    "readme":"README.md","branches":2,"workflows":3,"ci":"success"},
   {"id":"sifr-dev/stele","branch":"main","head":"856bda988071",
    "readme":"README.md","branches":1,"workflows":1,"ci":"success"}]}
```

This exercises the SDK directly (`Loom.open` → `discover`/`snapshot`/
`siteRecord`) against live GitHub: discovery paginates the public owner
listing and applies the fork/exclude policy, and the enriched record carries
README state, branch heads, workflow definitions, and a successful CI
conclusion with no hand-authored fields. `Sifr-Dev/Obverse` is still not
public (`404`), so the recorded `github-discovery-obverse` fixture remains the
deterministic proof of a repository appearing.

## Live public-owner discovery (2026-11-30, public GitHub)

Same token, `repos: []`, `discovery.owners: ["Sifr-Dev"]`,
`exclude: ["Sifr-Dev/Negative","Sifr-Dev/Negative-Brand","Sifr-Dev/register"]`,
archived/fork excluded, store in a temporary directory:

```console
$ loom sync --config <discovery> --store <temp>/store --json
status=created
snapshot=sha256:c4f50fcbe16d56a9e4a46b063353cbdceaab46bd382b0fbfa9fd1ebfe45fc779
stats={"repos":40,"releases":14,"languages":26,"errors":0}
requests=164 notModified=0

$ loom sync ... (immediately again)
status=unchanged snapshot=<same> requests=164 notModified=164 durationMs=28750

$ loom export ...
schema=loom/site@1 complete=true projects=40
sifr-dev/aperture  defaultBranch=main    head=91b82328d8a3
sifr-dev/flux      defaultBranch=master  head=78118f36111c
```

Discovery selected 40 public repositories from the owner listing, including
`Aperture` and `Flux` that were absent from the old hand-maintained config, and
recognised `Flux`'s `master` default branch. Private/archived/fork entries were
excluded by policy. The second poll was 164/164 `304`s with no commit.
`Obverse` was not public at this run (`GET /repos/Sifr-Dev/Obverse` → 404); the
recorded `github-discovery-obverse` fixture is the deterministic proof for that
appearance, and the live path will pick it up with no config change once public.

## Live scheduled workflow and dispatch (2026-11-30)

`gh workflow run site-sync.yml -R Sifr-Dev/Loom` completed successfully as run
`46480857925` on `4f82925` (workflow_dispatch). It used the configured
`SITE_REPO=Sifr-Dev/Negative` variable and the `SITE_DISPATCH_TOKEN` secret, and
`LOOM_GITHUB_TOKEN` is now present for full-rate live reads (presence verified;
values never printed).

- published `site.json` (131,501 bytes, 40 projects, `complete=true`) and the
  typed `projects.ts` (169,406 bytes) on `loom-data` at commit `98fa840`;
- every step succeeded, including `Export the site record and typed module`,
  `Publish the record`, and `Dispatch exactly one site redeploy`;
- dispatched exactly one site run, `46481012879` in `Sifr-Dev/Negative`
  (`repository_dispatch`, title `loom-sync`), which completed successfully;
- the earlier run `46435282515` published the JSON record only; this run proves
  the typed-module path too.

Important boundary: the site workflow that received the dispatch still uses its
own hardcoded 38-repository config and did not consume the 40-project
`loom-data` record. The Loom side is automatic; the site receiver update is
tracked with worker2 in `Sifr-Dev/Negative#1`. This is a remaining integration
limitation, not a claim that the site already renders the new repositories.

## SDK and packaging (2026-11-30)

```console
$ bun run build
tsc -p tsconfig.build.json && bun scripts/rewrite-declarations.ts
rewrote declarations: 28 file(s)
Bundled 31 modules → dist/index.js (155.60 KB)
Bundled 44 modules → dist/cli.js (109.42 KB)

$ bun src/cli.ts export --store .loom-ci --format ts --out projects.ts
loom export: wrote projects.ts from sha256:27ad6635… (sha256:86371f4d…)
$ bun src/cli.ts export --store .loom-ci --format ts --out projects.ts --check
loom export: up-to-date projects.ts
```

The typed module is byte-stable and `--check` exits `7` when it is stale, the
same gate as the JSON record. `package.json` exposes `dist/index.js` plus
`dist/types`; the release workflow emits `SHA256SUMS`, attests build provenance,
and publishes with `--provenance` only when `NPM_TOKEN` is configured.

## Account-rename and self-contained export (2026-11-30)

Recorded fixtures prove the rename path without touching any real account:

- `github-owner-old` -> `github-owner-new` produces **0 added, 0 removed,
  4 renamed** events (two repos x repo+head ids), each with `previousId`; the
  site record lists `ownerAliases: [{from:"oldowner",to:"newowner"}]`, projects
  are `newowner/*`, and stale old-owner links are rewritten.
- `github-owner-redirect` records `OldOwner -> NewOwner` from the `/users`
  response; `github-owner-404` succeeds via `ownerAliases` without requesting
  the dead login; an unknown 404 fails closed.
- `github-me` resolves `discovery.owners: ["me"]` through `GET /user`.
- `loom doctor` fails on an owner/repo alias cycle.

Self-contained website module:

```console
$ bun src/cli.ts export --store .loom-demo2 --format ts --package none --out projects.ts
loom export: wrote projects.ts … (sha256:b71457da…)
$ grep -c "export type SiteRecord" projects.ts   # 1
$ grep -c "@sifr-dev/loom" projects.ts            # 0
```

The generated file typechecks in a clean project with no `@sifr-dev/loom`
installed (a test runs `tsc` in a temp directory).

## Publish status (2026-11-30)

```console
$ bun pm pack
sifr-dev-loom-0.3.0.tgz   103 files, 201.4 KB packed, 0.73 MB unpacked
sha256 5f0769703e6e783604c6c2961146e97c554ca6540c625108bf6b68c14e9e660b
```

The tarball contains `dist/index.js`, `dist/cli.js`, `dist/types` (declarations
rewritten to `.js` specifiers), `docs/`, `schema/site@1.json`, and the source.
It installs into a clean project and `import { Loom, VERSION }` works.

`npm whoami` is `ENEEDAUTH` and no `NPM_TOKEN` repository secret is configured,
so `npm publish` was **not** attempted. The release workflow is ready to publish
with `--provenance` and an attested checksum once the token exists.

## Baseline versus now

| Property | Before (v0.1.0) | After (v0.2.0) |
| --- | --- | --- |
| Tests | 122 in 8 files | 224 in 23 files |
| Repository source | explicit only | explicit + paginated public-owner discovery |
| New public repo | manual config edit | automatic snapshot + generic site record |
| Repository fan-out | sequential | bounded (default 4), ordered |
| Release pagination | one page, 100 cap | `Link: rel=next` with loop/max guard |
| Retry delay | fixed exponential | full jitter; `Retry-After` seconds or HTTP date |
| Rate budget | reactive only | proactive wait/report on advertised reset |
| Cancellation | none | client/collect/pipeline signal, per-job serve timeout |
| Deploy durability | trigger failure lost the deploy | outbox written before commit, retried with backoff |
| Webhook concurrency | unbounded per delivery | serial queue, dedupe, 503 backpressure |
| Poll reconciliation | none | optional `serve.pollIntervalSeconds` |
| Site data | none | deterministic `loom/site@1` + `--check` |
| SDK | none (CLI only) | `Loom` class, typed exports, plugins, lifecycle |
| Website data | JSON only | JSON + typed `PROJECTS`/`enrich()` module |
| Enrichment | metadata/releases/head | + README, branches, comments, workflows, CI (bounded) |
| Store recovery | corrupt cache/log could throw | quarantine + recover, lock, temp cleanup |
| Partial failure | could look like deletion | retain previous copy or fail closed (exit 6) |
| Schema handling | no migration path | `loom migrate`, `schema_unsupported` |
| Diagnostics | exit codes only | `loom doctor`, hints, `/metrics`, JSON logs |
| Unchanged poll cost | 8 requests/8 × 304 expected | measured 800/800 × 304 over 100 polls |

## What is not proven

- No live GitHub run is claimed here; the default CI path is fixture-backed.
  A token-enabled `loom sync --json` is the live check.
- No long-duration (hours/days) soak or multi-host distributed lock.
- Trigger delivery is at-least-once with an idempotency key, not exactly-once
  under arbitrary partitions.
- Fixture transport models GitHub; it does not reproduce every GitHub edge case.
