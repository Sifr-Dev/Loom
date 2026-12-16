# Loom SDK (`@sifr-dev/loom`)

**English** | [العربية](ar/SDK.md)

Loom is a TypeScript SDK that turns public GitHub repositories into
deterministic snapshots, precise change diffs, and typed website data. The CLI
is a thin consumer of the same SDK; an application embeds `Loom` directly.

```
GitHub (public reads, token optional)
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
# or
npm install @sifr-dev/loom
```

| Part | Runtime |
| --- | --- |
| `@sifr-dev/loom` | Bun 1.1 or newer, Node 20 or newer |
| `@sifr-dev/loom/browser` | any runtime with `fetch`: page, worker, edge function, Bun, Node |
| `@sifr-dev/loom/render` | any runtime: pure SSR string functions, zero dependencies |
| `@sifr-dev/loom/widgets` | a browser (Custom Elements `loom-project-window` / `loom-project-grid`) |
| `@sifr-dev/loom/styles.css` | any CSS consumer (dark/light, `sifr-tokens.css`-compatible names) |
| `@sifr-dev/loom/schema/site@1.json` | any JSON consumer |
| `loom` command | Bun 1.1 or newer |

The package ships `dist/index.js` (ESM), `dist/browser.js`, `dist/render.js`,
`dist/widgets.js`, `dist/styles.css`, `dist/cli.js`, and
declarations in `dist/types`. Reading a config file with
`Loom.open("loom.config.json")` uses the Bun file API, and `loom serve` uses Bun
HTTP. In Node, pass a config object to `Loom.open` and run the webhook receiver
on Bun.

## Entry points

| Specifier | Contents |
| --- | --- |
| `@sifr-dev/loom` | `Loom`, `runSync`, `SnapshotStore`, config, webhooks, triggers, metrics |
| `@sifr-dev/loom/browser` | config parsing, `GitHubClient`, caches, collection, diff, site record, module renderer |
| `@sifr-dev/loom/render` | `renderProjectWindow`, `renderProjectGrid`, `renderProjectPage`, `renderShowcaseSlide` (+ grid page/deck), `LOOM_STYLES`, tab/slide scripts |
| `@sifr-dev/loom/widgets` | `LoomProjectWindowElement`, `LoomProjectGridElement` (registers `loom-project-window` / `loom-project-grid`) |
| `@sifr-dev/loom/styles.css` | standalone stylesheet for the render output and widgets |
| `@sifr-dev/loom/schema/site@1.json` | the JSON Schema for `loom/site@1` |

`@sifr-dev/loom/browser` is safe to import in a page, a worker, or an edge
function: its module graph contains no `node:` builtin, no Bun global, and no
`Buffer` or `process` access. It reads with `fetch` and derives the record in
memory. Persistence, signed webhooks, and deploy triggers stay in the root entry
because they need a filesystem and an HMAC implementation.

## Quick start

```ts
import { Loom } from "@sifr-dev/loom";

const loom = await Loom.open({ repos: ["Sifr-Dev/Loom"], store: ".loom" });
const outcome = await loom.sync();
console.log(outcome.status, outcome.snapshot.id);
await loom.close();
```

`Loom.open` accepts a config path, a parsed `LoomConfig`, or a raw config
object. A raw object is validated with the same schema and defaults as
`loom.config.json`. Use `Loom.attach(config, store)` to reuse an already-open
store.

The instance reads public state, compares it with the committed snapshot, and
commits only when the entity diff is not empty. A second run over unchanged
state prints `unchanged` and writes nothing.

```ts
const loom = await Loom.open("loom.config.json", {
  token: process.env.GITHUB_TOKEN, // read by name, never stored or logged
});

loom.subscribe((event) => {
  if (event.type === "sync" && event.outcome.diff.changed) {
    console.log("committed", event.outcome.snapshot.id);
  }
});

const outcome = await loom.sync({ dispatch: true });
console.log(outcome.status, outcome.diff.summary);

const record = await loom.siteRecord();      // loom/site@1
await loom.close();                          // abort in-flight work, release the lock
```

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

## Rendering a site (`@sifr-dev/loom/render` + `widgets`)

The render entry is pure string functions over `loom/site@1` data: no
runtime dependencies, no clocks, no locale formatting, so the same record
always renders the same bytes. Text is escaped, URLs outside
`http`/`https`/`mailto`/fragment/relative are dropped, and README HTML passes
through the same allowlist sanitizer used for collection.

```ts
import {
  renderProjectWindow,   // (project) -> tabbed window HTML fragment
  renderProjectGrid,     // (projects, options?) -> responsive card grid
  renderProjectPage,     // (project, options?) -> standalone HTML document
  renderShowcaseSlide,   // (project, options?) -> one showcase slide
  renderGridPage,        // (projects, options?) -> standalone grid document
  renderShowcaseDeck,    // (projects, options?) -> standalone slide deck
  formatCount,           // 12345 -> "12.3k"
  formatDate,            // ISO timestamp -> "YYYY-MM-DD" | null
  LOOM_STYLES,           // the stylesheet, also shipped as styles.css
} from "@sifr-dev/loom/render";
import type { RenderOptions } from "@sifr-dev/loom/render";

const page: RenderOptions = {
  title: "Portfolio",              // document <title> base
  stylesheetHref: "/styles.css",   // omit to inline LOOM_STYLES instead
  linkForProject: (p) => `${p.slug}.html`,
  backHref: "index.html",
};
const html = renderProjectPage(record.projects[0], page);
```

`renderProjectWindow` emits all four panels — Overview, README, Git History,
Merge / CI — with only the first visible until the inline tab script
(`LOOM_TABS_SCRIPT`, included by `renderProjectPage`) or the widget activates
another; tabs support click plus Arrow/Home/End keys with roving tabindex.
The window ends with an **Open on GitHub →** CTA (plus homepage/release links
when present). Missing window data renders an explicit empty state; an absent
CI conclusion reads `no runs`, never a guessed status.

Enable the data the window shows with `collect` (all opt-in and bounded):
`readmeRendered: true` (markdown, sanitized HTML, headings, summary),
`commits: true` (recent commits into `recentCommits`), and
`pullRequests: true` (`openPullRequestCount`, `latestMergedPullRequests`,
`defaultBranchCiConclusion`). Against the recorded `github-window` fixture
the suite measures: 3 recent commits, merged PRs #42/#40/#39, 2 open PRs, and
CI conclusion `success`.

```ts
const record = await collectSite({
  repos: ["Sifr-Dev/Stele"],
  collect: { readme: true, readmeRendered: true, commits: true, pullRequests: true },
});
```

Widgets render the identical strings into light DOM, so `styles.css` styles
both. Importing the entry outside a browser is a no-op (elements register
only when `customElements` exists); `sideEffects` in `package.json` names
only `dist/widgets.js` so bundlers keep the registration.

```ts
import "@sifr-dev/loom/styles.css"; // bundlers; or copy dist/styles.css beside the page and <link> it
import { LoomProjectGridElement, LoomProjectWindowElement } from "@sifr-dev/loom/widgets";

const win = document.createElement("loom-project-window");
win.project = record.projects[0]; // set before append, or call win.render()
document.body.append(win);

const grid = document.createElement("loom-project-grid");
grid.projects = record.projects;
document.body.append(grid);
```

The stylesheet reads `sifr-tokens.css` names (`--sifr-bg`, `--sifr-ink`,
`--sifr-ultramarine-text`, …) when a site defines them and falls back to its
own values otherwise; dark values apply under `prefers-color-scheme: dark` or
a `[data-theme="dark"]` ancestor.

The CLI renders a record without code:

```console
$ loom render --input site.json --out ./out --mode pages
loom render: wrote 2 project(s) (pages) to <absolute-out>
$ loom render --input site.json --out ./out --mode pages --json
{"ok":true,"mode":"pages","projects":2,"files":3,"out":"<absolute-out>"}
```

`--mode grid` (default) writes one card index, `pages` writes the index plus
one `<slug>.html` per project (slugs that are not safe file names are a usage
error), and `slides` writes a showcase deck; every mode also writes
`styles.css`. Measured on the recorded 2-project demo record: `pages` —
`index.html` 8,920 bytes, `loom.html` 13,125, `stele.html` 13,250,
`styles.css` 7,873; `grid` — `index.html` 8,966 bytes; `slides` —
`index.html` 10,238 bytes. A tarball consumer importing
`@sifr-dev/loom/render` and `@sifr-dev/loom/widgets` by specifier gets the
same functions (`renderProjectWindow` output for the demo record's first
project is 3,862 bytes with 4 tabs).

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
| `loom.subscribe(listener)` | Sync lifecycle events; returns an unsubscribe function. |
| `loom.use(plugin)` | Add a plugin after construction. |
| `loom.verifyWebhook(input, { secret })` | Verify a raw webhook (HMAC). |
| `loom.receiver()` | Reusable signed-webhook receiver. |
| `loom.close()` / `loom.drain()` | Abort in-flight work and release the lock. |

The root entry also exports the layers below the class: `GitHubClient`,
`discoverRepositories`, `diffSnapshots`, `buildSiteRecord`, `renderSiteModule`,
`SnapshotStore`, `WebhookReceiver`, and `runSync`. The environment-free subset
is available from `@sifr-dev/loom/browser`.

### Website module modes

```ts
await loom.siteModule();                         // imports SiteProject from the SDK
await loom.siteModule({ packageName: "none" });  // self-contained types
```

The CLI equivalent is `loom export --format ts --package none`. Self-contained
mode embeds `SiteProject` and `SiteRecord` in the generated file, so a deployed
site needs no `@sifr-dev/loom` install. The default package-import mode remains
for SDK consumers. Both modes are deterministic and work with `--check`.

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
        for (const result of results) if (!result.ok) alert(result.target);
      },
    },
  ],
});
```

Hooks run in order and are awaited before `sync()` resolves. A throwing
`onSnapshot`, `onDiff`, or `onDeploy` aborts the sync; `onError` never throws.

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

```json
{
  "schema": "loom/config@1",
  "repos": [],
  "discovery": {
    "owners": ["Sifr-Dev"],
    "include": [],
    "exclude": ["acme/legacy-site"],
    "includeArchived": false,
    "includeForks": false
  },
  "branches": ["main"],
  "releases": 5,
  "includeLatestCommit": true,
  "aliases": {},
  "ownerAliases": {},
  "collect": {
    "readme": true,
    "readmeRendered": true,
    "commits": true,
    "commitLimit": 10,
    "pullRequests": true,
    "pullRequestLimit": 5,
    "readmeExcerptChars": 600,
    "branches": true,
    "branchLimit": 10,
    "extraBranches": [],
    "commitComments": true,
    "commitCommentLimit": 20,
    "issueComments": true,
    "issueCommentLimit": 20,
    "workflows": true,
    "workflowLimit": 10,
    "ciRuns": 5
  },
  "store": ".loom",
  "triggers": [
    { "kind": "webhook", "urlEnv": "DEPLOY_URL", "secretEnv": "DEPLOY_SECRET" }
  ],
  "webhook": {
    "path": "/webhook",
    "secretEnv": "LOOM_WEBHOOK_SECRET",
    "toleranceSeconds": 300,
    "maxBodyBytes": 1048576
  },
  "serve": {
    "pollIntervalSeconds": 300,
    "queueDepth": 32,
    "shutdownTimeoutSeconds": 30,
    "syncTimeoutSeconds": 120
  }
}
```

`collect` is opt-in and every list is bounded, so a busy repository cannot grow
the snapshot without limit. With every flag false, the snapshot keeps metadata,
languages, releases, and the latest commit only.

`ownerAliases` handles a GitHub account rename: it is applied to every explicit
repo and discovery owner before any request, so ids, diffs, and the site record
are canonical and an old owner does not leak into project data. A redirect from
the old login is recorded automatically; a hard `404` requires an explicit
alias. `discovery.owners: ["me"]` resolves the authenticated login through
`GET /user` (PAT required). `loom doctor` fails on alias cycles.

Every key and its validation rule is documented in
[CONFIGURATION.md](CONFIGURATION.md).

## Authentication and PAT scopes

Public reads work anonymously at 60 requests per hour. Live sync should use a
personal access token or a GitHub App installation token in an environment
variable or CI secret. Loom reads the token by name (`tokenEnv`, default
`GITHUB_TOKEN`); it never writes it to the config, snapshot, store, or logs, and
error messages are redacted.

| Data | Endpoint | Token scope for public data |
| --- | --- | --- |
| repository metadata, languages | `/repos/{o}/{r}` | none (rate limit only) |
| latest commit, branches | `/commits`, `/branches` | none |
| releases | `/releases` | none |
| README, commit and issue comments | `/readme`, `/comments`, `/issues/comments` | none |
| workflows, CI runs | `/actions/workflows`, `/actions/runs` | none for public Actions |
| authenticated identity (`owners: ["me"]`) | `/user` | any valid token |

A fine-grained PAT with public repository read is enough. Loom accepts only
repositories whose visibility is `public`; a private or internal response is a
guard violation. Loom waits for the advertised rate-limit reset when it fits
inside `maxRateLimitWaitMs`, and reports `rate_limit_exhausted` instead of
sleeping for an hour.

## Polling and webhooks

| Trigger | Path | Notes |
| --- | --- | --- |
| `loom sync` / `loom watch` | polling with ETags | unchanged polls are cheap `304`s |
| `loom serve` reconciliation | `serve.pollIntervalSeconds` | covers missed webhooks |
| GitHub webhook | `POST /webhook` | signed HMAC, deduped by delivery id |
| release, push, repository_dispatch | webhook receiver | `release.published`, watched branch push, `repository_dispatch` |

The webhook is an accelerator, not a requirement: a missed delivery is repaired
by the next poll. A deploy happens once per committed snapshot because the
outbox is keyed by the snapshot id.

## Security and redaction

- Secrets are read from the environment by name; plans expose redacted URLs.
- Snapshot payloads are scanned for credential-shaped values at pack and verify
  time.
- JSON logs redact `token`, `authorization`, `secret`, and URL userinfo.
- `loom doctor` reports whether each required environment variable is set, never
  its value.
- The store is content-addressed; `loom verify` re-hashes every blob.

## Example: a separate developer repository

```ts
// app/sync.ts: any Bun service
import { Loom } from "@sifr-dev/loom";

const loom = await Loom.open(
  {
    schema: "loom/config@1",
    repos: [],
    discovery: {
      owners: ["octocat"],
      include: [],
      exclude: [],
      includeArchived: false,
      includeForks: false,
    },
    store: ".loom",
    triggers: [
      {
        kind: "github-dispatch",
        repo: "octocat/site",
        eventType: "loom-sync",
        tokenEnv: "DISPATCH_TOKEN",
      },
    ],
  },
  { token: process.env.GITHUB_TOKEN },
);

const outcome = await loom.sync({ dispatch: true });
console.log(outcome.status, outcome.diff.summary);
await loom.close();
```

See `examples/consumer.ts` for a runnable minimal consumer.
