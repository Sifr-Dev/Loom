# Operations

This is the runbook for deploying and keeping Loom honest. It describes the
guarantees the code actually implements, the signals to watch, and the exact
recovery actions.

## Processes

| Process | Purpose | Writer? |
| --- | --- | --- |
| `loom sync` | one fetch → diff → commit → dispatch | yes (store lock) |
| `loom watch` | repeat `sync` with conditional requests | yes (store lock per cycle) |
| `loom serve` | webhook receiver + serial sync queue + optional poll | yes (serial queue) |
| `loom export` | read committed snapshot → site record | no |
| `loom diff` / `loom verify` / `loom doctor` | read-only diagnostics | no |
| `loom migrate` | upgrade on-disk schema | yes |

Run **one writer**. A store lock (`loom.lock`, atomic `O_EXCL`) refuses a second
writer with exit `8` (`lock_busy`); a lock older than ten minutes is treated as
stale and taken over. `serve` serialises all webhook and poll work through one
queue, so a burst cannot interleave commits.

## Environment

| Variable | Used by | Required |
| --- | --- | --- |
| `GITHUB_TOKEN` (or `--token-env NAME`) | `sync`, `serve`, `export --source remote` | no; anonymous is 60 req/h |
| `LOOM_WEBHOOK_SECRET` (or `webhook.secretEnv`) | `serve` | yes, ≥16 chars |
| `VERCEL_DEPLOY_HOOK_URL` | Vercel trigger | when configured |
| `LOOM_WEBHOOK_URL`, `LOOM_WEBHOOK_SECRET` | generic signed trigger | when configured |
| `SITE_DISPATCH_TOKEN` (workflow secret) | site-sync workflow | for automatic site dispatch |
| `SITE_REPO` (workflow variable) | site-sync workflow | for automatic site dispatch |

Secrets are named in config, never stored in it. Tokens and credential-shaped
text are redacted from errors, trigger plans, JSON logs, and the store.

## Privacy boundary

Loom is a public-surface tool. Discovery uses the public owner/repository
endpoints, filters any `private: true` or non-`public` visibility entry before it
is fetched, and re-asserts public visibility in the collection guard. A token
only raises the rate limit; it is never treated as permission to snapshot private
or internal repositories. The site record therefore contains public repository
metadata only, plus any curated prose the site itself owns.

## Observability

`GET /metrics` on `loom serve` exposes Prometheus text:

| Metric | Meaning |
| --- | --- |
| `loom_http_requests_total{route,status}` | HTTP surface, including 401/413/503 |
| `loom_webhook_total{kind,event}` | accepted / ignored / duplicate / invalid / unauthorized |
| `loom_sync_total{trigger,status,changed}` | sync outcomes by trigger and status |
| `loom_deploy_total{changed}` | deploy-relevant completions |
| `loom_queue_depth`, `loom_queue_active` | backpressure state |
| `loom_queue_rejected_total` | 503 backpressure events |
| `loom_sync_duration_milliseconds` | last sync duration |
| `loom_snapshot_repositories{snapshot}` | size of the current snapshot |

`--log-format json` emits one redacted object per line:
`{"ts","level","component","msg",...detail}`. `--log-format text` is the local
default. `--quiet` suppresses logs, not command output.

## Exit codes

| Code | Meaning | Action |
| --- | --- | --- |
| 0 | ok | — |
| 1 | failure | read the hint; retry transient failures |
| 2 | usage/config | fix flags or `loom.config.json` |
| 3 | verification failed | never deploy; restore or re-sync |
| 4 | non-public repository | remove it from `repos` |
| 5 | unauthorized webhook | check the secret and raw body |
| 6 | partial snapshot | a repo has no data and no previous copy; fix access |
| 7 | unchanged (diff/export --check) | no redeploy needed |
| 8 | store busy | another writer owns the lock; retry |

## Sync loop

1. `githubBaseUrl` + conditional GET per endpoint, ETag cache replayed on 304.
2. When `discovery.owners` is non-empty, Loom asks `/users/{owner}` for the
   account type, then pages `/users|orgs/{owner}/repos?type=public`. Only public
   entries are eligible; private/internal, archived, and fork entries are
   dropped unless policy includes them, then `include`/`exclude` globs narrow
   the set. Explicit `repos` are always included. A discovery error aborts the
   sync before any commit, so a partial page can never look like a deletion.
3. Repositories collected with bounded fan-out (default 4; `--concurrency`).
   Releases paginate through `Link: rel="next"` up to `maxPages` with loop
   detection.
4. Transient failures (5xx, 408, 425, 429, transport) retry with full jitter.
   `Retry-After` accepts seconds or an HTTP date. Before the next request Loom
   honours an advertised `x-ratelimit-remaining: 0`; a reset beyond
   `maxRateLimitWaitMs` is reported as `rate_limit_exhausted`, never slept for
   an hour.
5. The payload is normalised (sorted repositories, releases, topics, errors) and
   content-addressed. Unchanged state produces the same id and no commit.
6. A changed snapshot writes the durable outbox, then commits, then runs
   triggers. The outbox clears only after all configured triggers succeed.
7. `site.json` is exported by the site workflow from the committed snapshot.

The default branch comes from GitHub metadata, not from `branches`. A repository
whose default branch is `master` is watched correctly; `branches` is an
additional allow-list for webhook pushes. `branchDiscovery` can be disabled only
in code, not silently by configuration.

## Partial failures

- `sync` (default): any repository failure aborts before commit. Nothing is
  deployed and the previous snapshot remains current.
- `sync --tolerate-errors`: a failed repository with a previous copy is
  **retained**; `errors[].retained` is set, `diff` is empty, nothing is
  committed or deployed.
- A failed repository with no previous copy is **fail-closed**: `sync` does not
  commit, does not dispatch, keeps the previous head, and exits `6` (`partial`).
  A dry-run/remote export of that candidate has `complete: false`. Do not deploy
  it; fix access and re-run.

## Crash recovery

| Symptom | Recovery |
| --- | --- |
| Process killed mid-write | atomic rename means the old or new file, never a mix; leftover `*.tmp` files are removed by `loom doctor --fix` |
| Killed after commit, before dispatch | `outbox.json` remains; next `sync --dispatch` retries the same snapshot once and clears it |
| Trigger returned 5xx | outbox keeps `attempts`/`nextAttemptAt`; next poll retries with capped backoff |
| `cache/http.json` unreadable | quarantined as `*.corrupt-cache-*`; sync continues with a cold cache |
| `webhook-state.json` unreadable | quarantined as `*.corrupt-webhook-state-*`; dedupe restarts empty (a retry may re-run once, which is safe because sync is idempotent) |
| `outbox.json` unreadable | quarantined as `*.corrupt-outbox-*`; the deploy for that snapshot cannot be proven, so run `loom sync --dispatch` after inspecting |
| manifest points at a missing object | `loom verify` fails `snapshot-present`; restore the object from a backup or re-sync |

`loom doctor` is offline and reports config, store verification, cache, webhook
secret, token, trigger envs, and outbox state. `loom doctor --fix` additionally
quarantines corrupt cache/webhook/outbox files and removes temp debris. It never
deletes a content-addressed object.

## Webhooks

- Verify `X-Hub-Signature-256` over the raw body; `sha256` only, constant-time.
- Delivery ids are persisted **after** a successful sync, so GitHub retries a
  failure and a replay after success is inert.
- Accepted syncs are queued serially. A duplicate delivery while queued returns
  `202 duplicate`. A full queue returns `503` with `Retry-After: 5`. One job is
  bounded by `serve.syncTimeoutSeconds` (default 120) so a wedged request cannot
  block the queue forever.
- A configured trigger whose environment is missing is recorded as `skipped`
  and keeps the outbox pending; it is never reported as a successful deploy.
- `ping`, tag pushes, unhandled branches, release edits, and unrelated events are
  acknowledged and ignored.
- Set `serve.pollIntervalSeconds > 0` (or `--poll-interval`) to reconcile a
  missed webhook. Every accepted job is a normal idempotent sync.

## Rate limits and cost

- Anonymous GitHub: 60 requests/hour. Authenticated: 5,000/hour.
- Each repository costs four requests cold (metadata, languages, releases,
  head) and four conditional requests when unchanged. Conditional 304 responses
  do not consume the primary rate limit.
- Repositories are collected with bounded concurrency; releases paginate; a
  page loop or `maxPages` overflow fails loudly.
- Trigger retries use the same outbox; they are not unbounded in-process loops.

## Backups and integrity

Only `manifest.json` is a pointer; objects are immutable and named by SHA-256.
Back up the whole store directory. `loom verify` re-hashes every object,
re-canonicalises the current payload, re-checks order/stats, and scans for
credential patterns. A failed verify is a deploy blocker.

## Schema migration

`loom migrate` upgrades `loom/manifest@0` to `@1` by reading the snapshot it
points at. Cache and webhook state are validated and rewritten or quarantined.
An unknown future schema fails with `schema_unsupported`; the tool never guesses
at a newer layout.

## Known limits

- Polling, not streaming: GitHub has no push channel for repository metadata.
- Bearer token, not a GitHub App; public reads only by design.
- One writer per store; the lock is process-host local (not a distributed lock).
- Trigger delivery is at-least-once with an idempotency key, not exactly-once
  across an arbitrary network partition.
- Secret scanning is pattern-based and is a guardrail, not a proof.
- Fixtures model GitHub; they cannot reproduce every edge case.
- `loom export --check` compares bytes; a pretty-printed file will be reported
  as stale by design.
