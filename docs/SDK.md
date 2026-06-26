# Loom SDK (`@sifr-dev/loom`)

Loom is a TypeScript framework for turning public GitHub repositories into
deterministic snapshots, precise change diffs, and typed website data. The CLI
is a thin consumer of the same SDK; an application embeds `Loom` directly.

```
GitHub (public, PAT-authenticated reads)
        │  ETag / conditional requests, bounded retries
        ▼
   GitHubClient ──► collector ──► canonical snapshot (content addressed)
                                      │
                    ┌─────────────────┼──────────────────┐
                    ▼                 ▼                  ▼
              diff engine      site record        typed site module
             (entity events)   loom/site@1        PROJECTS + enrich()
                    │
                    ▼
        durable outbox ──► triggers (Vercel / GitHub dispatch / webhook)
```

## Install

```bash
bun add @sifr-dev/loom
```

Loom is built for Bun. The `Loom` class and the store also run in Node 20 or
newer; reading a config file with `Loom.open("loom.config.json")` and the
`serve` command use Bun APIs, so in Node pass a config object and run the HTTP
receiver on Bun. The public package ships `dist/index.js` (ESM),
`dist/browser.js` (the environment-free data entry), and `dist/types`
declarations. The package is not
on the npm registry yet, so until the release lands, install it from the
repository or a packed tarball:

```bash
bun add ../Loom
(cd ../Loom && bun pm pack) && bun add ../Loom/sifr-dev-loom-0.3.0.tgz
```

## Entry points

| Specifier | Runtime | Contents |
| --- | --- | --- |
| `@sifr-dev/loom` | Bun or Node | `Loom`, `runSync`, `SnapshotStore`, webhooks, triggers, metrics, CLI plumbing |
| `@sifr-dev/loom/browser` | any | config parsing, `GitHubClient`, caches, collection, diff, site record, module renderer |
| `@sifr-dev/loom/schema/site@1.json` | any | the JSON Schema for `loom/site@1` |

`@sifr-dev/loom/browser` is safe to import in a page, a worker, or an edge
function: its module graph has no `node:` builtin, no Bun global, and no
`Buffer` or `process` access. It reads with `fetch` and derives the record in
memory. Persistence, signed webhooks, and deploy triggers stay in the root entry
because they need a filesystem and an HMAC implementation.

## Quick start

```ts
import { Loom } from "@sifr-dev/loom";

const loom = await Loom.open("loom.config.json", {
  token: process.env.GITHUB_TOKEN, // PAT; never stored or logged
});

loom.subscribe((event) => {
  if (event.type === "sync" && event.outcome.diff.changed) {
    console.log("deployed", event.outcome.snapshot.id);
  }
});

const outcome = await loom.sync({ dispatch: true });
console.log(outcome.status, outcome.diff.summary);

const record = await loom.siteRecord();      // loom/site@1
await loom.close();                          // abort + drain
```

`Loom.open` accepts a path, a parsed `LoomConfig`, or a raw config object. Use
`Loom.attach(config, store)` to reuse an already-open store.

## In a website

```ts
import { collectSite, renderSiteModule } from "@sifr-dev/loom/browser";

const record = await collectSite({
  repos: ["Ada/portfolio", "Ada/notes"],
  releases: 3,
  collect: { readme: true },
});

for (const project of record.projects) {
  console.log(project.fullName, project.stars, project.release?.tag, project.head?.message);
}

const module = renderSiteModule(record, { packageName: "none" });
```

`collectSite` validates the config with the CLI rules, reads public GitHub
state, and returns the `loom/site@1` record. It accepts every `SourceOptions`
field except `config`: `token`, `fetch`, `cache` (`MemoryCache` by default),
`now`, `logger`, `tolerateErrors`, `previous`, `concurrency`, and `signal`. Pass
`fixture: { transport, baseUrl }` from `createFixtureTransport` to run against
recorded responses with no network.

The same entry exports the layers: `GitHubClient`, `computeSnapshot`,
`buildSiteRecord`, `diffSnapshots`, `renderSiteModule`, `siteDigest`,
`MemoryCache`, `parseConfig`, `sha256Hex`, and the snapshot types.

## API

| Member | Purpose |
| --- | --- |
| `Loom.open(input, options)` / `createLoom(...)` | Resolve config and open the store. |
| `loom.sync(options)` | Read, diff, commit on change, dispatch the outbox. |
| `loom.snapshot()` | Compute the current snapshot without committing. |
| `loom.diff({ from, to })` | Entity diff between two snapshots. |
| `loom.siteRecord(snapshot?)` | Build the `loom/site@1` record. |
| `loom.siteModule(options?)` | Render the typed TypeScript module. |
| `loom.siteDigest()` | Content address of the site record. |
| `loom.discover()` | Public-owner discovery without committing. |
| `loom.subscribe(listener)` | Sync lifecycle events; returns unsubscribe. |
| `loom.use(plugin)` | Add a plugin after construction. |
| `loom.verifyWebhook(input, { secret })` | Verify a raw webhook (HMAC). |
| `loom.receiver()` | Reusable signed-webhook receiver. |
| `loom.close()` / `loom.drain()` | Abort in-flight work, release the lock. |

Everything below the `Loom` class is also exported from the root entry:
`GitHubClient`, `discoverRepositories`, `diffSnapshots`, `buildSiteRecord`,
`renderSiteModule`, `SnapshotStore`, `WebhookReceiver`, `runSync`. The
environment-free subset of those exports is available from
`@sifr-dev/loom/browser`.

Lower-level exports (all typed) let you use one layer only:
`GitHubClient`, `discoverRepositories`, `diffSnapshots`, `buildSiteRecord`,
`renderSiteModule`, `SnapshotStore`, `WebhookReceiver`, `runSync`.

### Website module modes

```ts
await loom.siteModule();                    // imports SiteProject from the SDK
await loom.siteModule({ packageName: "none" }); // self-contained types
```

The CLI equivalent is `loom export --format ts --package none`. Self-contained
mode embeds `SiteProject`/`SiteRecord` in the generated file, so a deployed site
needs no `@sifr-dev/loom` install. The default package-import mode remains for
SDK consumers. Both modes are deterministic and work with `--check`.

### Plugins

```ts
const loom = await Loom.open("loom.config.json", {
  plugins: [
    {
      name: "analytics",
      async onDiff(diff) {
        if (diff.changed) await report(diff.summary);
      },
      onDeploy(results) {
        for (const r of results) if (!r.ok) alert(r.target);
      },
    },
  ],
});
```

Hooks run in order and are awaited before `sync()` resolves. A throwing
`onSnapshot`/`onDiff`/`onDeploy` aborts the sync; `onError` never throws.

### Lifecycle and shutdown

`close()` aborts the instance's `AbortSignal`, waits for in-flight syncs to
settle, clears subscribers, and is idempotent. In a server:

```ts
process.on("SIGTERM", () => void loom.close());
```

The CLI uses the same class: `commands/sync.ts` calls `Loom.attach(...).sync()`
and closes in a `finally`.

## Configuration

`loom.config.json` (schema `loom/config@1`):

```jsonc
{
  "schema": "loom/config@1",
  "repos": [],                        // optional explicit pins
  "discovery": {
    "owners": ["Sifr-Dev"],           // public owner listing, paginated
    "include": [],                    // owner/name globs; empty = all
    "exclude": ["Sifr-Dev/Negative"],
    "includeArchived": false,
    "includeForks": false
  },
  "branches": ["main"],               // deploy-relevant push branches
  "releases": 5,
  "includeLatestCommit": true,
  "aliases": {},                      // old id -> new id, for renames
  "ownerAliases": {},                 // old owner login -> current (account rename)
  "collect": {
    "readme": true, "readmeExcerptChars": 600,
    "branches": true, "branchLimit": 10, "extraBranches": [],
    "commitComments": true, "commitCommentLimit": 20,
    "issueComments": true, "issueCommentLimit": 20,
    "workflows": true, "workflowLimit": 10, "ciRuns": 5
  },
  "store": ".loom",
  "triggers": [{ "kind": "webhook", "urlEnv": "DEPLOY_URL", "secretEnv": "DEPLOY_SECRET" }],
  "webhook": { "path": "/webhook", "secretEnv": "LOOM_WEBHOOK_SECRET",
               "toleranceSeconds": 300, "maxBodyBytes": 1048576 },
  "serve": { "pollIntervalSeconds": 300, "queueDepth": 32,
             "shutdownTimeoutSeconds": 30, "syncTimeoutSeconds": 120 }
}
```

`collect` is opt-in and every list is bounded, so a busy repository cannot grow
the snapshot forever. With every flag false, the snapshot is the pre-SDK shape
(metadata, languages, releases, latest commit).

`ownerAliases` handles a GitHub account rename: it is applied to every explicit
repo and discovery owner before any request, so ids, diffs, and the site record
become canonical and an old owner never leaks into project data. A redirect from
the old login is recorded automatically; a hard `404` requires an explicit
alias. `discovery.owners: ["me"]` resolves the authenticated login through
`GET /user` (PAT required). `loom doctor` fails on alias cycles. See
[`MIGRATION-ACCOUNT-RENAME.md`](MIGRATION-ACCOUNT-RENAME.md) for the one-time
checklist — Loom cannot rename the account or rewrite arbitrary source.

## Authentication and PAT scopes

Public reads work anonymously at 60 requests/hour. **Live sync should use a
personal access token** (or a GitHub App installation token) in an environment
variable or CI secret. Loom reads it by name (`tokenEnv`, default
`GITHUB_TOKEN`); it never writes it to the config, snapshot, store, or logs, and
error messages are redacted.

| Data | Endpoint | Token scope for public data |
| --- | --- | --- |
| repository metadata, languages | `/repos/{o}/{r}` | none (rate limit only) |
| latest commit, branches | `/commits`, `/branches` | none |
| releases | `/releases` | none |
| README, commit/issue comments | `/readme`, `/comments`, `/issues/comments` | none |
| workflows, CI runs | `/actions/workflows`, `/actions/runs` | none for public Actions |
| authenticated identity (`owners: ["me"]`) | `/user` | any valid token |

A **fine-grained PAT** with `public_repo` read (or a classic PAT with `repo`
for private repositories, which Loom rejects by policy) is enough. Loom only
accepts repositories whose visibility is `public`; a private/internal response
is a guard violation. For higher limits use one token per host; Loom waits for
the advertised reset and reports a reset beyond its budget instead of sleeping
for an hour.

## What is polled vs webhook-driven

| Trigger | Path | Notes |
| --- | --- | --- |
| `loom sync` / `loom watch` | polling with ETags | cheap unchanged polls (304) |
| `loom serve` reconciliation | `serve.pollIntervalSeconds` | covers missed webhooks |
| GitHub webhook | `POST /webhook` | signed HMAC, deduped by delivery id |
| release / push / repository_dispatch | webhook receiver | `release.published`, watched branch push, `repository_dispatch` |

The webhook is an accelerator, not a requirement: a missed delivery is repaired
by the next poll. Deploys are still exactly one per committed snapshot because
the outbox is keyed by the snapshot id.

## Security and redaction

- Secrets are read from the environment **by name**; plans expose redacted URLs.
- Snapshot payloads are scanned for credential-shaped values at pack/verify time.
- JSON logs redact `token`, `authorization`, `secret`, and URL userinfo.
- `loom doctor` reports whether each required env var is set, never its value.
- The store is content-addressed; `loom verify` re-hashes every blob.

## Limits

- Public repositories only (by design).
- Comment/branch/workflow history is bounded by `collect.*Limit`.
- Trigger delivery is at-least-once with an idempotency key, not exactly-once.
- A multi-host distributed lock is out of scope; the store lock is single-host.

## Example: a separate developer repository

```ts
// app/sync.ts — any Bun service, not just the Sifr site
import { Loom } from "@sifr-dev/loom";

const loom = await Loom.open(
  {
    schema: "loom/config@1",
    repos: [],
    discovery: { owners: ["octocat"], include: [], exclude: [], includeArchived: false, includeForks: false },
    store: ".loom",
    triggers: [{ kind: "github-dispatch", repo: "octocat/site", eventType: "loom-sync", tokenEnv: "DISPATCH_TOKEN" }],
  },
  { token: process.env.GITHUB_TOKEN },
);
const outcome = await loom.sync({ dispatch: true });
console.log(outcome.status, outcome.diff.summary);
await loom.close();
```

See `examples/consumer.ts` for a runnable minimal consumer.
