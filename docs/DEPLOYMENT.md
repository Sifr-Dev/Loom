# Deployment

**English** | [العربية](ar/DEPLOYMENT.md)

This page covers running Loom as the data producer for a site: the artifacts it
publishes, the CI job that produces them, the webhook service, and the recovery
steps for a failed deploy. The wire format itself is in
[SITE_CONTRACT.md](SITE_CONTRACT.md).

## Artifacts

A deployment needs two deterministic files, both derived from the committed
snapshot:

| Artifact | Command | Content |
| --- | --- | --- |
| `site.json` | `loom export --out site.json` | canonical JSON, `loom/site@1` |
| `projects.ts` | `loom export --format ts --package none --out projects.ts` | self-contained TypeScript module |

Both files contain no timestamp, run id, or random value. The same snapshot
always produces the same bytes. A build can publish them to a static host, a
release asset, a CDN, or a data branch. The consumer only needs a stable URL.

`loom export --check` exits `7` when the file on disk is stale. A CI job can use
that to refuse a redeploy without diffing the JSON itself.

The store is the only state that must survive between runs. It holds the
manifest, content-addressed objects, the ETag cache, the webhook log, and the
outbox:

```
.loom/
  manifest.json            # schema, snapshot id, createdAt, stats, source
  objects/ab/cdef....json  # canonical JSON named by sha256 of those bytes
  cache/http.json          # ETag to body, so 304s replay without a payload
  webhook-state.json       # processed delivery ids and signed payload hashes
  outbox.json              # pending diff whose triggers have not all acknowledged
  loom.lock                # single-writer lock
```

Cache the whole directory in CI, keyed by branch and restored with a prefix
match. Without the cache a run still works, but every request is cold.

## Build and package

```bash
bun install --frozen-lockfile
bun run verify
bun pm pack
```

`bun run verify` runs the type check, the full test suite, the build, a fixture
sync, and the determinism proof. The packed tarball carries `dist`, `schema`,
the five consumer documents, the licence, and the changelog. It contains no
source, tests, fixtures, or examples.

To install the packed artifact into a clean project:

```bash
bun add ./sifr-dev-loom-1.0.0.tgz
```

The registry package name is `@sifr-dev/loom`. The release workflow in
`.github/workflows/release.yml` runs on a `v*` tag, checks that the tag matches
`package.json`, runs `bun run verify`, packs, installs the tarball in a clean
directory, attests the build, publishes with provenance, and attaches the
tarball and `SHA256SUMS` to the GitHub release. A tag push without `NPM_TOKEN`
fails instead of pretending a version was published.

## CI that publishes a site

A producer job has five steps:

1. restore the `.loom` cache;
2. run `loom sync --json` and stop on any non-zero exit;
3. export `site.json` and `projects.ts`;
4. publish the two files only when their bytes changed;
5. dispatch the site once when `status == "created"`.

A complete job inside a checkout of Loom, using a data branch as the publish
target:

```yaml
name: Site sync
on:
  schedule:
    - cron: "17,47 * * * *"
  workflow_dispatch:

permissions:
  contents: write

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0

      - uses: oven-sh/setup-bun@v2
        with:
          bun-version: "1.4.5"

      - run: bun install --frozen-lockfile

      - uses: actions/cache@v6
        with:
          path: .loom
          key: loom-store-${{ github.run_id }}
          restore-keys: loom-store-

      - name: Poll public state
        id: sync
        env:
          GITHUB_TOKEN: ${{ secrets.LOOM_GITHUB_TOKEN || github.token }}
        run: |
          bun src/cli.ts sync --json > sync.json
          cat sync.json
          echo "status=$(jq -r .status sync.json)" >> "$GITHUB_OUTPUT"
          echo "snapshot=$(jq -r .snapshot sync.json)" >> "$GITHUB_OUTPUT"

      - name: Export
        run: |
          bun src/cli.ts export --out site.json
          bun src/cli.ts export --format ts --package none --out projects.ts

      - name: Publish the data branch
        run: |
          worktree="$(mktemp -d)/data"
          if git ls-remote --exit-code --heads origin loom-data >/dev/null 2>&1; then
            git worktree add "$worktree" loom-data
          else
            git worktree add --detach "$worktree"
            git -C "$worktree" checkout --orphan loom-data
            git -C "$worktree" rm -rf . >/dev/null 2>&1 || true
          fi
          cp site.json projects.ts "$worktree/"
          git -C "$worktree" config user.name "Loom"
          git -C "$worktree" config user.email "loom@users.noreply.github.com"
          git -C "$worktree" add site.json projects.ts
          if git -C "$worktree" diff --cached --quiet; then
            echo "site artifacts are byte-identical"
          else
            git -C "$worktree" commit -m "data: site record for ${{ steps.sync.outputs.snapshot }}"
            git -C "$worktree" push origin HEAD:loom-data
          fi

      - name: Dispatch the site
        if: steps.sync.outputs.status == 'created' && vars.SITE_REPO != ''
        env:
          GH_TOKEN: ${{ secrets.SITE_DISPATCH_TOKEN }}
          SITE_REPO: ${{ vars.SITE_REPO }}
        run: |
          gh api "repos/${SITE_REPO}/dispatches" \
            -f event_type="loom-sync" \
            -f "client_payload[snapshot]=${{ steps.sync.outputs.snapshot }}" \
            -f "client_payload[site_record]=https://raw.githubusercontent.com/${GITHUB_REPOSITORY}/loom-data/site.json"
```

A data branch is one option. A release asset, an object store, or a static host
works the same way as long as the consumer has a stable URL and validates
`complete` before deploying.

The deployment event is `repository_dispatch` with `event_type: loom-sync`:

```json
{
  "snapshot": "sha256:<64 hex>",
  "site_record": "https://example.invalid/site.json",
  "site_module": "https://example.invalid/projects.ts"
}
```

A consumer must dedupe by `snapshot`. Loom guarantees at-least-once delivery
with a stable key; exactly-once requires the receiver to ignore a repeated
snapshot.

## Webhook service

`loom serve` receives GitHub webhooks, verifies the signature, dedupes delivery
ids, and runs syncs through one bounded queue. It binds `127.0.0.1:8787` by
default.

| Route | Behaviour |
| --- | --- |
| `GET /healthz` | liveness, the current snapshot id, and queue depth |
| `GET /readyz` | `503` while draining or when the store is unreadable |
| `GET /state` | the manifest, or `null` before the first sync |
| `GET /metrics` | Prometheus counters and gauges for HTTP, sync, triggers, queue |
| `POST /webhook` | verify, dedupe, enqueue, serial sync, dispatch |

Deploy-relevant events: `push` to a watched branch or the repository's default
branch, `repository_dispatch`, `release` (`published`, `released`,
`prereleased`), and `repository` (`renamed`, `deleted`, `archived`,
`unarchived`). `ping` is acknowledged without a sync. Tag pushes, other
branches, `workflow_run`, and release edits are acknowledged and ignored.

The receiver needs a secret of at least 16 characters in the environment
variable named by `webhook.secretEnv`, default `LOOM_WEBHOOK_SECRET`. With the
recorded fixture, the service starts and reports its state:

```console
$ LOOM_WEBHOOK_SECRET=0123456789abcdef0123456789abcdef \
    bun src/cli.ts serve --config fixtures/demo.config.json \
    --fixture fixtures/github --store .loom-doc --port 8791
loom serve: listening on http://127.0.0.1:8791
loom serve: webhook path /webhook, secret from LOOM_WEBHOOK_SECRET
loom serve: 2 watched repositories, 0 triggers, queue depth 32

$ curl -sS localhost:8791/healthz
{"ok":true,"service":"loom","closing":false,"snapshot":"sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad","createdAt":"2026-12-02T04:14:06.706Z","queue":{"depth":0,"active":0,"enqueued":0,"completed":0,"failed":0,"rejectedFull":0,"deduped":0,"closed":false}}
```

Run one writer. `loom sync`, `loom watch`, and `loom serve` all write the store.
A second writer is refused with exit `8` while the lock is held; a lock older
than ten minutes is treated as stale and taken over. The lock is local to one
host, not distributed.

## Environment

| Variable | Used by | Required |
| --- | --- | --- |
| `GITHUB_TOKEN` (or `--token-env NAME`) | `sync`, `serve`, `export --source remote` | no; anonymous is 60 requests per hour |
| `LOOM_WEBHOOK_SECRET` (or `webhook.secretEnv`) | `serve` | yes, at least 16 characters |
| `VERCEL_DEPLOY_HOOK_URL` | Vercel trigger | when configured |
| `LOOM_WEBHOOK_URL`, `LOOM_WEBHOOK_SECRET` | generic signed trigger | when configured |
| `SITE_DISPATCH_TOKEN` | site dispatch job | for automatic dispatch |
| `SITE_REPO` | site dispatch job | for automatic dispatch |

Secrets are named in config, never stored in it. Tokens and credential-shaped
text are redacted from errors, trigger plans, JSON logs, and the store.

## Exit codes

| Code | Meaning | Action |
| --- | --- | --- |
| 0 | ok | continue |
| 1 | failure | read the message; retry only a transient failure |
| 2 | usage or config | fix the flags or `loom.config.json` |
| 3 | verification failed | do not deploy; restore or re-sync |
| 4 | non-public repository | remove it from `repos` |
| 5 | unauthorized webhook | check the secret and the raw body |
| 6 | partial snapshot | a repository has no data and no previous copy; fix access |
| 7 | unchanged | no redeploy needed |
| 8 | store busy | another writer owns the lock; retry |

## Partial failures

- `sync` (default): any repository failure aborts before commit. Nothing is
  deployed and the previous snapshot remains current.
- `sync --tolerate-errors`: a failed repository with a previous copy is
  retained; `errors[].retained` is set, the diff is empty, and nothing is
  committed.
- A failed repository with no previous copy fails closed: the sync does not
  commit, does not dispatch, keeps the previous head, and exits `6`. A remote
  export of that state has `complete: false`. Do not deploy it.

## Recovery

| Symptom | Recovery |
| --- | --- |
| Process killed mid-write | the atomic rename leaves the old or the new file, never a mix; `loom doctor --fix` removes leftover temporary files |
| Killed after commit, before dispatch | `outbox.json` remains; the next `sync --dispatch` retries the same snapshot and clears it |
| Trigger returned 5xx | the outbox keeps `attempts` and `nextAttemptAt`; the next poll retries with capped backoff |
| `cache/http.json` unreadable | quarantined as `*.corrupt-cache-*`; the sync continues with a cold cache |
| `webhook-state.json` unreadable | quarantined as `*.corrupt-webhook-state-*`; dedupe restarts empty, so a retry may run once more, which is safe because sync is idempotent |
| `outbox.json` unreadable | quarantined as `*.corrupt-outbox-*`; inspect it, then run `loom sync --dispatch` |
| manifest points at a missing object | `loom verify` fails `snapshot-present`; restore the object from a backup or re-sync |

`loom doctor` is offline and reports config, store verification, cache, webhook
secret, token, trigger environment variables, and outbox state. `loom doctor
--fix` also quarantines a corrupt cache, webhook log, or outbox and removes
temporary debris. It never deletes a content-addressed object.

## Observability

`GET /metrics` exposes Prometheus text:

| Metric | Meaning |
| --- | --- |
| `loom_http_requests_total{route,status}` | HTTP surface, including 401, 413, and 503 |
| `loom_webhook_total{kind,event}` | accepted, ignored, duplicate, invalid, unauthorized |
| `loom_sync_total{trigger,status,changed}` | sync outcomes by trigger and status |
| `loom_deploy_total{changed}` | deploy-relevant completions |
| `loom_queue_depth`, `loom_queue_active` | backpressure state |
| `loom_queue_rejected_total` | 503 backpressure events |
| `loom_sync_duration_milliseconds` | last sync duration |
| `loom_snapshot_repositories{snapshot}` | size of the current snapshot |

`--log-format json` writes one redacted object per line:
`{"ts","level","component","msg",...detail}`. `--log-format text` is the local
default. `--quiet` suppresses logs, not command output.

## Backups and migration

Back up the whole store directory. `manifest.json` is the only pointer; objects
are immutable and named by their SHA-256. `loom verify` re-hashes every object,
re-canonicalises the current payload, re-checks order and stats, and scans for
credential patterns. A failed verify is a deploy blocker.

`loom migrate` upgrades `loom/manifest@0` to `@1` by reading the snapshot it
points at. Cache and webhook state are validated and rewritten or quarantined.
An unknown future schema fails with `schema_unsupported`; the tool never guesses
at a newer layout.

## Limits

- Polling, not streaming: GitHub has no push channel for repository metadata.
- Bearer token, not a GitHub App; public reads only by design.
- One writer per store; the lock is local to one host.
- Trigger delivery is at-least-once with an idempotency key, not exactly-once
  across an arbitrary network partition.
- Secret scanning is pattern-based and is a guardrail, not a proof.
- `loom export --check` compares bytes; a pretty-printed file is reported as
  stale by design.
