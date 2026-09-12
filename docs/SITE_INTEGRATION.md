# Integrate Loom into your site

**English** | [العربية](#العربية)

Loom answers one question: which public GitHub state should my site show, and
how do I know it changed? You point it at an owner or a list of repositories,
it reads metadata, languages, releases, README state, and the latest commit,
and it derives one deterministic `loom/site@1` record. The same GitHub state
always produces the same bytes, so the record is safe to cache, diff, and
deploy.

This guide is for the developer adding that record to a site. It covers
installation, runtime compatibility, the three consumption paths, every field in
the record, caching, rate limits, the limits of running Loom in a browser, and
the stability guarantees of 1.0. The runnable example is
[`examples/static-site`](../examples/static-site/).

## 1. Install

Loom runs on Bun 1.1 or newer, and the SDK also runs on Node 20 or newer. It is
not on the public npm registry yet, so depend on a checkout or a packed tarball.
Recorded from the checkout:

```console
$ bun add ../Loom
bun add v1.4.5 (a7733435c)
Saved lockfile

installed @sifr-dev/loom@../Loom with binaries:
 - loom

1 package installed [23.00ms]
$ ./node_modules/.bin/loom --version
loom 1.0.0
```

The package exports three entry points:

| Import | Runs on | Requires |
| --- | --- | --- |
| `@sifr-dev/loom` | Bun 1.1+, Node 20+ | `fetch`; `node:fs/promises` for the store. The CLI and `loom serve` need Bun. `fixtureDir` reads recorded files through Bun. |
| `@sifr-dev/loom/browser` | Modern browsers, workers, Bun, Node 20+ | `fetch`, `TextEncoder`, `atob`, and standard JavaScript. No `node:` imports. |
| `@sifr-dev/loom/schema/site@1.json` | Anything that reads JSON | Nothing. |

### Which entry to import

| What you are building | Import | Runs where |
| --- | --- | --- |
| A CI job that publishes `site.json` | The `loom` binary (CLI) | Bun |
| A long-lived server with triggers or webhooks | `Loom` from `@sifr-dev/loom` | Bun, or Node 20+ without `fixtureDir` and without `loom serve` |
| A page or worker that reads public GitHub live | `collectSite` from `@sifr-dev/loom/browser` | Browser, worker, Bun, Node 20+ |
| A page that only fetches a published `site.json` | Types only, `import type { SiteRecord } from "@sifr-dev/loom/browser"` | Browser |
| Validation against the wire schema | `@sifr-dev/loom/schema/site@1.json` | Any JSON validator |

The root entry ran under Node 26.13.1 as well, against the live API:

```js
import { Loom, siteDigest } from "@sifr-dev/loom";

const loom = await Loom.open({ schema: "loom/config@1", repos: ["Sifr-Dev/Loom"], store: ".loom-node" });
try {
  const outcome = await loom.sync();
  const record = await loom.siteRecord();
  console.log(outcome.status, outcome.snapshot.id);
  console.log(`${record.projects.length} project, complete=${record.complete}, digest ${siteDigest(record).slice(0, 15)}…`);
} finally {
  await loom.close();
}
```

```console
$ node node-sdk.mjs
created sha256:5cacd3b213905e21837e683f71545b9b03d28f43dcdc255affb4544d4ab2f46d
1 project, complete=true, digest sha256:9ea7e7c4…
```

If you work on the SDK itself, run `bun run build` once. It writes
`dist/index.js`, `dist/browser.js`, `dist/cli.js`, and the type declarations. A
published install already contains these files, so an application never runs a
Loom build.

## 2. The three ways to use Loom

Pick by where the record is produced:

| Path | Runs in | Use it when |
| --- | --- | --- |
| CLI | CI, a cron job, your laptop | The site is static and the record should be an artifact. |
| SDK | A Bun or Node server, or a script | You need custom logic, a long-lived process, or webhooks. |
| Browser entry | The page, a worker, Node | You want a live demo or a small live list without a server. |

All three produce the same record from the same snapshot. The difference is
where the work happens and what can keep a secret.

### 2.1 CLI: the artifact pipeline

The CLI is the path I recommend for a portfolio site. It commits a snapshot to
a local store, and `export` turns the committed snapshot into canonical JSON.
Nothing touches the site source when a repository is added or renamed.

A configuration file is a plain JSON object:

```json
{
  "schema": "loom/config@1",
  "discovery": { "owners": ["Sifr-Dev"], "exclude": [], "include": [] },
  "repos": [],
  "releases": 3,
  "includeLatestCommit": true,
  "store": ".loom"
}
```

Sync, export, and gate a deploy:

```console
$ bun src/cli.ts sync --config fixtures/demo.config.json --fixture fixtures/github --store /tmp/loom-store
loom sync: created sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases, 0 not-modified, 13ms)
  added   head:sifr-dev/loom
  added   head:sifr-dev/stele
  added   release:sifr-dev/loom@v0.1.0
  added   release:sifr-dev/stele@v0.1.0
  added   release:sifr-dev/stele@v0.2.0
  added   release:sifr-dev/stele@v0.3.0-rc.1
  added   repo:sifr-dev/loom
  added   repo:sifr-dev/stele
$ bun src/cli.ts export --store /tmp/loom-store --out /tmp/loom-site.json
loom export: wrote /tmp/loom-site.json from sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (sha256:f28846551d82d7357cae43572328b2d82c6681910a44c252b5ba5a033f36fee2)
$ bun src/cli.ts export --store /tmp/loom-store --out /tmp/loom-site.json --check
loom export: up-to-date /tmp/loom-site.json (sha256:f28846551d82d7357cae43572328b2d82c6681910a44c252b5ba5a033f36fee2)
```

The `--fixture` flag replays recorded responses, which is how the run above
works offline. Drop it and Loom reads `api.github.com`; set `GITHUB_TOKEN` to
raise the anonymous limit. `--check` exits `7` when the file on disk differs
from what the store would produce, so a deploy job can refuse to publish stale
data. A sync that cannot read a repository with no previous copy exits `6` and
does not commit.

`loom serve` adds webhook delivery and a bounded sync queue when you want push
instead of polling. That mode needs a Bun process and a secret; it is not part
of a static site.

### 2.2 SDK: server-side code on Bun or Node

Use the package root when the process should own the store:

```ts
import { Loom, siteDigest } from "@sifr-dev/loom";

const loom = await Loom.open(
  { schema: "loom/config@1", repos: ["Sifr-Dev/Loom", "Sifr-Dev/Stele"], store: ".loom-sdk" },
  { fixtureDir: "/path/to/Loom/fixtures/github" },
);

try {
  const outcome = await loom.sync();
  const record = await loom.siteRecord();
  console.log(outcome.status, outcome.snapshot.id);
  console.log(`${record.projects.length} projects, complete=${record.complete}`);
  console.log(record.projects.map((project) => project.fullName).join(", "));
  console.log(`site digest ${siteDigest(record)}`);
} finally {
  await loom.close();
}
```

A real run against the same recorded fixture, with the store kept relative:

```console
$ bun sync.ts
created sha256:e96f891e7cad8f38019ecdececf21fa190ccde9965c6e0549520c5141777f4f6
2 projects, complete=true
Sifr-Dev/Loom, Sifr-Dev/Stele
site digest sha256:273888cad92ac7af09ec2ed27a602418ed67cd35315092a08af78469d3be1c88
$ bun sync.ts
unchanged sha256:e96f891e7cad8f38019ecdececf21fa190ccde9965c6e0549520c5141777f4f6
2 projects, complete=true
Sifr-Dev/Loom, Sifr-Dev/Stele
site digest sha256:273888cad92ac7af09ec2ed27a602418ed67cd35315092a08af78469d3be1c88
```

The second run reports `unchanged` and the same snapshot id. That is the whole
caching story at the source: an unchanged poll commits nothing, so the exported
bytes do not move.

On Node 20 or newer the root entry works as well: the store uses
`node:fs/promises`, and the only Bun dependency left on this path is
`fixtureDir`, which reads recorded files through Bun. For an offline run under
Node, pass `createFixtureTransport` from the browser entry, or collect without a
store. The store-free path under Node:

```js
import { readFile } from "node:fs/promises";
import { collectSite, createFixtureTransport } from "@sifr-dev/loom/browser";

const fixture = JSON.parse(await readFile("fixture.json", "utf8"));
const record = await collectSite(
  { schema: "loom/config@1", repos: ["Sifr-Dev/Loom", "Sifr-Dev/Stele", "Sifr-Dev/Phantom"], releases: 3 },
  { fixture: { transport: createFixtureTransport(fixture), baseUrl: fixture.baseUrl } },
);

console.log(`${record.projects.length} projects, complete=${record.complete}`);
for (const project of record.projects) {
  console.log(`${project.fullName} ${project.stars} stars ${project.language} ${project.release?.tag ?? "no release"}`);
}
```

```console
$ node node-site.mjs
3 projects, complete=true
Sifr-Dev/Loom 0 stars TypeScript no release
Sifr-Dev/Phantom 1 stars Zig v0.3.0-rc.2
Sifr-Dev/Stele 0 stars TypeScript no release
```

### 2.3 Browser entry: the page owns the read

`collectSite` takes the config object the CLI accepts and returns the same
record. The only environment it needs is `fetch`, `TextEncoder`, `atob`, and
standard JavaScript.

```js
import { collectSite } from "@sifr-dev/loom/browser";

const record = await collectSite({
  schema: "loom/config@1",
  repos: ["Sifr-Dev/Loom"],
  releases: 3,
  includeLatestCommit: true,
});

for (const project of record.projects) {
  console.log(project.fullName, project.stars, project.release?.tag ?? "no release");
}
```

A browser cannot resolve a bare package name by itself. Map it once in the
document, or let your bundler do it:

```html
<script type="importmap">
  { "imports": { "@sifr-dev/loom/browser": "/dist/browser.js" } }
</script>
```

The map target is a URL you control. Publish `dist/browser.js` next to your
site or on a CDN, then point the map at it. The runnable example does exactly
this and renders the record into the DOM.

The entry also exports the pieces `collectSite` composes: `GitHubClient`,
`MemoryCache`, `createFixtureTransport`, `parseConfig`, `buildSiteRecord`,
`siteDigest`, and the record types. Use `siteDigest(record)` when you need a
cache key for the record itself; use `record.snapshot` when you need the
snapshot that produced it.

## 3. The site record, field by field

The wire format is `loom/site@1`, canonical JSON, sorted keys. The
machine-readable schema is [`schema/site@1.json`](../schema/site@1.json) and
the full contract is [`SITE_CONTRACT.md`](SITE_CONTRACT.md).

### Top level

| Field | Type | Meaning |
| --- | --- | --- |
| `schema` | `"loom/site@1"` | Wire version. An unknown `@2` means upgrade the site, never best-effort parse. |
| `snapshot` | `string` | Content address of the committed snapshot, `sha256:` plus 64 hex characters. |
| `complete` | `boolean` | `false` when a configured repository failed and had no previous copy. Never deploy an incomplete record. |
| `projects` | `SiteProject[]` | One entry per repository, sorted by `id`. The site must not sort again. |
| `aliases` | `{ from, to }[]` | Old repository id to current id, resolved through alias chains. |
| `ownerAliases` | `{ from, to }[]` | Old owner login to current login. |
| `errors` | `SnapshotError[]` | Failure metadata. Never rendered as a project. |

### Identity and links

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | `string` | Stable key, `owner/name` lowercased. Use it as the DOM key and the enrichment key. |
| `slug` | `string` | Lowercased repository name, safe as a URL leaf, for routes such as `/projects/<slug>`. |
| `owner` | `string` | Owner login with GitHub's display casing. |
| `name` | `string` | Repository name with GitHub's display casing. |
| `fullName` | `string` | `owner/name` as displayed. |
| `htmlUrl` | `string` | Canonical GitHub URL. |

### Presentation

| Field | Type | Meaning |
| --- | --- | --- |
| `description` | `string \| null` | Repository description, `null` when GitHub has none. |
| `homepage` | `string \| null` | The homepage field GitHub stores, not a verified URL. |
| `topics` | `string[]` | Sorted topics. |
| `language` | `string \| null` | GitHub's primary language. |
| `languages` | `{ name, bytes }[]` | Languages sorted by bytes descending, then name. |
| `license` | `string \| null` | SPDX identifier, for example `MIT`. |

### State

| Field | Type | Meaning |
| --- | --- | --- |
| `stars` | `number` | Stargazer count. |
| `forks` | `number` | Fork count. |
| `watchers` | `number` | Subscriber count (`subscribers_count`), the number of people watching the repository. |
| `openIssues` | `number` | Open issues and pull requests, as GitHub reports them. |
| `archived` | `boolean` | Archived repositories are still emitted; render them as read-only. |
| `fork` | `boolean` | Whether the repository is a fork. |
| `defaultBranch` | `string` | The branch `head` was read from. |
| `createdAt` | `string \| null` | ISO 8601 creation time. |
| `updatedAt` | `string \| null` | ISO 8601 metadata update time. |
| `pushedAt` | `string \| null` | ISO 8601 last push time. |

### Activity

| Field | Type | Meaning |
| --- | --- | --- |
| `release` | `SiteRelease \| null` | Newest non-draft release, `null` when there is none. |
| `releases` | `SiteRelease[]` | Exported releases, newest first, no drafts. |
| `head` | `SiteHead \| null` | Latest commit on the default branch, `null` when unreadable. |

`SiteRelease` has `tag`, `name`, `publishedAt`, `prerelease`, and `url`.
`SiteHead` has `sha`, `shortSha` (first 12 characters), `message`, `author`,
`committedAt`, and `url`.

### Optional fields

These keys are absent unless the snapshot collected them. Absent and `null` are
different: absent means the collector was off, `null` means the collector ran
and GitHub returned nothing usable.

| Field | Type | Collected when |
| --- | --- | --- |
| `readme` | `SiteReadme \| null` | `collect.readme` is true. |
| `branches` | `SiteBranch[]` | `collect.branches` is true. |
| `commitComments` | `SiteComment[]` | `collect.commitComments` is true. |
| `issueComments` | `SiteComment[]` | `collect.issueComments` is true. |
| `workflows` | `SiteWorkflow[]` | `collect.workflows` is true. |
| `ci` | `SiteCi \| null` | `collect.workflows` is true and a run exists. |

`SiteReadme` has `path`, `sha`, `size`, `htmlUrl`, `downloadUrl`, and a bounded
`excerpt`. `SiteBranch` has `name`, `sha`, `shortSha`, `protected`, and
`default`. `SiteComment` has `id`, `body`, `author`, `createdAt`, and `url`.
`SiteWorkflow` has `id`, `name`, `path`, and `state`. `SiteCi` has `workflow`,
`runId`, `status`, `conclusion`, `branch`, `sha`, `shortSha`, `url`, and
`updatedAt`.

### Errors

`SnapshotError` has `repo`, `code`, `message`, and an optional `retained`. A
`retained: true` error means the previous good copy of that project was kept.
It is not a deletion, and the record stays complete.

### What the record does not contain

Loom emits public GitHub state. It never emits a tagline, category, maturity,
narrative, benchmark, or related-project list. Those belong to the site. Join
enrichment on `project.id` and render a generic card when a newly discovered
repository has no entry yet.

## 4. Cache the record

The record is content addressed, so caching it is safe at every layer.

**At the source.** `record.snapshot` names the snapshot. `siteDigest(record)`
hashes the canonical JSON. Two exports of the same snapshot are byte-identical,
so compare bytes or the snapshot id, never file timestamps. `loom export
--check` exits `7` when the file on disk is stale, which is the CI gate I use
before a deploy.

**Over HTTP.** Publish two URLs if you can:

- `/data/site-<sha256>.json`, with `Cache-Control: public, max-age=31536000,
  immutable`, because the URL changes when the content changes.
- `/data/site.json`, with `ETag` and `Cache-Control: no-cache`, for clients that
  want one stable address.

GitHub Pages and most static hosts emit an ETag for a file. A conditional
request that returns `304` does not consume GitHub's primary rate limit, and it
does not transfer the record.

**In the page.** Keep the last good record and its snapshot id together:

```js
const KEY = "loom:site";

function cached() {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}

async function record() {
  const response = await fetch("/data/site.json", { headers: { Accept: "application/json" } });
  const fresh = await response.json();
  if (fresh.schema !== "loom/site@1") throw new Error("unknown record schema");
  if (fresh.complete !== true) throw new Error("refusing an incomplete record");
  try {
    localStorage.setItem(KEY, JSON.stringify(fresh));
  } catch {
    // Storage can be disabled; the record still renders for this visit.
  }
  return fresh;
}
```

Render `cached()` first, then replace it when the fetch succeeds. Never store a
record with `complete: false` as good data, and never redeploy or rerender for
a `snapshot` you already displayed. A revalidation that answers `304` carries no
body, and the browser hands `fetch` the stored response as a normal `200`.

**Inside `collectSite`.** The browser entry accepts a `cache` option. Reuse one
`MemoryCache` across calls in the same page session, and Loom will send
`If-None-Match` and replay the cached body when GitHub answers `304`. The cache
lives in memory, so a reload starts clean; persistence across reloads is the
server's job.

## 5. Handle a rate limit

GitHub allows 60 requests per hour per anonymous IP address and 5,000 per hour
for an authenticated token. Every public read Loom makes counts once:

| Request | Cost per repository |
| --- | --- |
| Repository metadata | 1 |
| Languages | 1 |
| Releases | 1 per page of `releases`, not per release |
| Latest commit | 1 |
| README, branches, comments, workflows, CI | 1 each, only when collected |

Discovery adds one page per 100 repositories for the owner listing. An owner
with 44 public repositories costs roughly 176 requests for a full sync with
releases and commits, which is why anonymous discovery in a browser is a bad
idea. A pinned list of three repositories costs about twelve.

Loom handles the ordinary cases itself:

- A `304` from a conditional request costs no primary quota.
- `429`, and `403` with `X-RateLimit-Remaining: 0`, carry a reset time. Loom
  waits when the reset is within 60 seconds and retries; a longer wait throws
  `LoomError` with code `rate_limit_exhausted`.
- `5xx` and `408` responses retry with capped exponential backoff.
- Tokens are read from an environment variable name, never from a config file.

In a page, catch the exhausted case and fall back:

```js
import { collectSite } from "@sifr-dev/loom/browser";

try {
  render(await collectSite({ repos: ["Sifr-Dev/Loom"] }));
} catch (error) {
  if (error?.code === "rate_limit_exhausted") {
    const reset = error.detail?.resetAt;
    renderLastGoodRecord(); // the record cached in section 4
    if (reset) console.warn(`GitHub quota resets at ${reset}`);
    return;
  }
  throw error;
}
```

Do not retry in a loop. Read `resetAt`, wait until it passes, and retry once.
If the site has a server, move the request there and pass a token: the browser
cannot raise the limit without publishing the token.

## 6. What the browser entry cannot do

The browser entry is a data reader, not the whole SDK. It cannot:

- **Keep a token secret.** Any token in the page is visible in the source, the
  network panel, and the bundle. A fine-grained token with public read access
  is still a token someone can copy. Do not ship one. If you need authenticated
  quota, use the CLI or a server and publish the record.
- **Persist a store.** There is no `SnapshotStore` in the browser entry. It
  reads and derives; it does not commit snapshots to disk or to a branch.
- **Run triggers or the webhook server.** No `loom serve`, no HMAC
  verification endpoint, no dispatch, no durable outbox, no retry after a
  crash. Those need a process.
- **Deduplicate deploys.** The record is deterministic, but only a server can
  compare and publish it. The page can dedupe rendering by `snapshot`.
- **Read private or internal repositories.** Loom rejects them by policy even
  when a token could see them.
- **Escape the browser's network rules.** GitHub allows CORS for public API
  reads, which is why the example works. A proxy, a custom base URL, or an
  enterprise host can still be blocked by CORS, and Loom cannot change that.
- **Avoid the per-visitor quota.** Each visitor's browser uses that visitor's
  IP, so a popular page distributes the cost and each visitor can still hit the
  60 request limit. The server-side pipeline has one budget for everyone.

The honest rule: use the browser entry for a demo, a live single-repository
card, or an internal tool. Use the CLI or the SDK for the site that must stay
up, stay fast, and keep a secret.

## 7. Run the example

The example is a static page with one ES module. It imports
`@sifr-dev/loom/browser` through an import map, reads a recorded fixture, and
renders three repositories with no framework and no build step of its own.

```console
$ cd /path/to/Loom
$ bun run build
$ python3 -m http.server 8099 --bind 127.0.0.1
```

Open <http://127.0.0.1:8099/examples/static-site/>. Server access log from the
run:

```text
127.0.0.1 - - [02/Dec/2026 03:16:01] "GET /examples/static-site/ HTTP/1.1" 200 -
127.0.0.1 - - [02/Dec/2026 03:16:01] "GET /examples/static-site/app.js HTTP/1.1" 200 -
127.0.0.1 - - [02/Dec/2026 03:16:01] "GET /dist/browser.js HTTP/1.1" 200 -
127.0.0.1 - - [02/Dec/2026 03:16:01] "GET /examples/static-site/data/sifr-dev.fixture.json HTTP/1.1" 200 -
```

The rendered status line and cards, read from Chromium 1255, with no console
errors:

```text
3 projects, 0 archived, complete=true, snapshot sha256:de7a3bde… from recorded GitHub fixture
Sifr-Dev/Loom
  stars 0, forks 0, open issues 1, TypeScript, MIT, main
  no published release
  latest commit b4302461c052 style(schema): restore the compact schema formatting (2025-01-06)
Sifr-Dev/Phantom
  stars 1, forks 0, open issues 0, Zig, MIT, main
  latest release v0.3.0-rc.2 (pre-release) on 2025-01-06
  latest commit 7ba7669608c5 Merge pull request #16 from Sifr-Dev/docs/rc2-bench (2025-01-06)
Sifr-Dev/Stele
  stars 0, forks 0, open issues 0, TypeScript, MIT, main
  no published release
  latest commit 3324cdc59c26 docs: drop the duplicate install step from the quick start (2025-01-06)
```

Live mode against one public repository, from the same page:

```text
?repo=Sifr-Dev/Loom
1 project, 0 archived, complete=true, snapshot sha256:55399088… from live GitHub API, 1 repository
```

The fixture is the part you replace in production. Build `site.json` with
`loom export` in CI, publish it, and fetch that file. The example README
explains each line of `index.html` and `app.js`, and the
[`README.md`](../README.md) covers the rest of the SDK.

## 8. Stability in 1.0

Version 1.0 freezes two contracts for the 1.x line:

- **Exported names.** Every named export of `@sifr-dev/loom` and
  `@sifr-dev/loom/browser` keeps its name and its meaning. A minor release may
  add exports. It does not rename, remove, or narrow an existing one.
- **The record shape.** `loom/site@1` keeps every field name, type, and meaning,
  including `schema: "loom/site@1"`, `snapshot`, `complete`, and the `id`
  format.

A minor release can add optional fields to `SiteRecord` or `SiteProject`, add
exports, and add CLI or collector flags. It can also fix behaviour so the output
matches the documented meaning. A consumer ignores unknown keys and keeps
working.

A major release is required to remove or redefine a record field, change a
field's type, rename or remove an export, change the meaning of `complete` or
`snapshot`, or move the wire format to `loom/site@2`.

Pin the shape in four places:

1. Depend on a 1.x range or a tarball, not on `latest`.
2. Check `record.schema === "loom/site@1"` before rendering.
3. Validate with `@sifr-dev/loom/schema/site@1.json` in CI.
4. Treat an unknown schema as an upgrade signal, never as a best-effort parse.

Caching keys stay on `record.snapshot`. The package version is not a data
version.

---

## العربية

[English](#integrate-loom-into-your-site) | **العربية**

يجيب Loom عن سؤال واحد: أي حالة عامة من GitHub يجب أن تعرضها صفحتي، وكيف
أعرف أنها تغيّرت؟ توجّهه إلى مالك أو قائمة مستودعات، فيقرأ البيانات الوصفية
واللغات والإصدارات وحالة README وأحدث التزام، ثم يشتق سجلاً واحداً حتمياً
بصيغة `loom/site@1`. الحالة نفسها في GitHub تنتج البايتات نفسها دائماً، لذلك
يكون السجل آمناً للتخزين المؤقت والمقارنة والنشر.

هذا الدليل موجّه إلى المطوّر الذي يضيف السجل إلى موقعه. يغطي التثبيت، وتوافق
بيئات التشغيل، وطرق الاستهلاك الثلاث، وكل حقل في السجل، والتخزين المؤقت،
وحدود الطلبات، وما لا يستطيعه مدخل المتصفح، وضمانات الاستقرار في الإصدار 1.0.
المثال القابل للتشغيل في [`examples/static-site`](../examples/static-site/).

### 1. التثبيت

يعمل Loom على Bun 1.1 أو أحدث، ويعمل SDK أيضاً على Node 20 أو أحدث. الحزمة
ليست على السجل العام لـnpm بعد، لذلك اعتمد على نسخة محلية أو على أرشيف مضغوط.
سُجّل هذا الخرج من النسخة المحلية:

```console
$ bun add ../Loom
bun add v1.4.5 (a7733435c)
Saved lockfile

installed @sifr-dev/loom@../Loom with binaries:
 - loom

1 package installed [23.00ms]
$ ./node_modules/.bin/loom --version
loom 1.0.0
```

تصدّر الحزمة ثلاثة مداخل:

| الاستيراد | يعمل على | المتطلبات |
| --- | --- | --- |
| `@sifr-dev/loom` | Bun 1.1+، Node 20+ | `fetch`، و`node:fs/promises` للمخزن. سطر الأوامر و`loom serve` يحتاجان Bun. و`fixtureDir` يقرأ الملفات المسجلة عبر Bun. |
| `@sifr-dev/loom/browser` | المتصفحات الحديثة، عامل الويب، Bun، Node 20+ | `fetch` و`TextEncoder` و`atob` وجافاسكربت القياسية. بلا استيراد من `node:`. |
| `@sifr-dev/loom/schema/site@1.json` | أي قارئ JSON | لا شيء. |

#### أي مدخل تستورد

| ما تبنيه | الاستيراد | يعمل في |
| --- | --- | --- |
| مهمة تكامل مستمر تنشر `site.json` | الأمر `loom` (سطر الأوامر) | Bun |
| خادم طويل العمر بمشغلات أو ويب هوك | `Loom` من `@sifr-dev/loom` | Bun، أو Node 20+ بلا `fixtureDir` وبلا `loom serve` |
| صفحة أو عامل يقرأ GitHub العام مباشرة | `collectSite` من `@sifr-dev/loom/browser` | المتصفح، عامل الويب، Bun، Node 20+ |
| صفحة تجلب `site.json` منشوراً فقط | الأنواع فقط، `import type { SiteRecord } from "@sifr-dev/loom/browser"` | المتصفح |
| التحقق من صيغة النقل | `@sifr-dev/loom/schema/site@1.json` | أي مدقق JSON |

شغّل جذر الحزمة على Node 26.13.1 أيضاً، على الواجهة الحية:

```js
import { Loom, siteDigest } from "@sifr-dev/loom";

const loom = await Loom.open({ schema: "loom/config@1", repos: ["Sifr-Dev/Loom"], store: ".loom-node" });
try {
  const outcome = await loom.sync();
  const record = await loom.siteRecord();
  console.log(outcome.status, outcome.snapshot.id);
  console.log(`${record.projects.length} project, complete=${record.complete}, digest ${siteDigest(record).slice(0, 15)}…`);
} finally {
  await loom.close();
}
```

```console
$ node node-sdk.mjs
created sha256:5cacd3b213905e21837e683f71545b9b03d28f43dcdc255affb4544d4ab2f46d
1 project, complete=true, digest sha256:9ea7e7c4…
```

إذا كنت تعمل على الحزمة نفسها، نفّذ `bun run build` مرة واحدة. يكتب
`dist/index.js` و`dist/browser.js` و`dist/cli.js` وملفات تعريف الأنواع.
التثبيت المنشور يحتوي هذه الملفات مسبقاً، لذلك لا يشغّل التطبيق بناء Loom.

### 2. الطرق الثلاث لاستخدام Loom

اختر الطريقة بحسب مكان إنتاج السجل:

| الطريقة | تعمل في | استخدمها عندما |
| --- | --- | --- |
| سطر الأوامر | التكامل المستمر، مهمة مجدولة، جهازك | يكون الموقع ثابتاً ويُفضَّل أن يكون السجل ملفاً منشوراً. |
| SDK | خادم Bun أو Node، أو برنامج نصي | تحتاج منطقاً مخصصاً أو عملية طويلة العمر أو ويب هوك. |
| مدخل المتصفح | الصفحة، عامل الويب، Node | تريد عرضاً حياً أو قائمة صغيرة بلا خادم. |

الطرق الثلاث تنتج السجل نفسه من اللقطة نفسها. الفرق في مكان تنفيذ العمل وفي
ما يستطيع حفظ سر.

#### 2.1 سطر الأوامر: خط إنتاج الملفات

هذه الطريقة الموصى بها لموقع المشاريع. يثبّت الأمر لقطة في مخزن محلي، ويحوّل
`export` اللقطة المثبتة إلى JSON قانوني. لا يتغير مصدر الموقع عند إضافة
مستودع أو إعادة تسميته.

ملف الإعداد كائن JSON عادي:

```json
{
  "schema": "loom/config@1",
  "discovery": { "owners": ["Sifr-Dev"], "exclude": [], "include": [] },
  "repos": [],
  "releases": 3,
  "includeLatestCommit": true,
  "store": ".loom"
}
```

ثم المزامنة والتصدير وبوابة النشر:

```console
$ bun src/cli.ts sync --config fixtures/demo.config.json --fixture fixtures/github --store /tmp/loom-store
loom sync: created sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases, 0 not-modified, 13ms)
$ bun src/cli.ts export --store /tmp/loom-store --out /tmp/loom-site.json
loom export: wrote /tmp/loom-site.json from sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (sha256:f28846551d82d7357cae43572328b2d82c6681910a44c252b5ba5a033f36fee2)
$ bun src/cli.ts export --store /tmp/loom-store --out /tmp/loom-site.json --check
loom export: up-to-date /tmp/loom-site.json (sha256:f28846551d82d7357cae43572328b2d82c6681910a44c252b5ba5a033f36fee2)
```

يعيد الخيار `--fixture` تشغيل استجابات مسجلة، وبذلك يعمل الأمر أعلاه بلا
شبكة. احذفه ليقرأ Loom من `api.github.com`، واضبط `GITHUB_TOKEN` لرفع حد
الطلبات المجهولة. يخرج `--check` بالرمز `7` عندما يختلف الملف على القرص عما
سينتجه المخزن، فيرفض مسار النشر إصدار بيانات قديمة. أما المزامنة التي تفشل في
قراءة مستودع بلا نسخة سابقة فتخرج بالرمز `6` ولا تثبّت شيئاً.

يضيف `loom serve` تسليم الويب هوك وطابور مزامنة محدوداً عندما تريد الدفع بدل
الاستقصاء الدوري. تحتاج هذه الطريقة عملية Bun وسراً، وليست جزءاً من موقع
ثابت.

#### 2.2 SDK: كود جهة الخادم على Bun أو Node

استخدم جذر الحزمة عندما يجب أن تملك العملية المخزن:

```ts
import { Loom, siteDigest } from "@sifr-dev/loom";

const loom = await Loom.open(
  { schema: "loom/config@1", repos: ["Sifr-Dev/Loom", "Sifr-Dev/Stele"], store: ".loom-sdk" },
  { fixtureDir: "/path/to/Loom/fixtures/github" },
);

try {
  const outcome = await loom.sync();
  const record = await loom.siteRecord();
  console.log(outcome.status, outcome.snapshot.id);
  console.log(`${record.projects.length} projects, complete=${record.complete}`);
  console.log(record.projects.map((project) => project.fullName).join(", "));
  console.log(`site digest ${siteDigest(record)}`);
} finally {
  await loom.close();
}
```

تشغيل حقيقي على ملف التسجيل نفسه، مع مخزن نسبي:

```console
$ bun sync.ts
created sha256:e96f891e7cad8f38019ecdececf21fa190ccde9965c6e0549520c5141777f4f6
2 projects, complete=true
Sifr-Dev/Loom, Sifr-Dev/Stele
site digest sha256:273888cad92ac7af09ec2ed27a602418ed67cd35315092a08af78469d3be1c88
$ bun sync.ts
unchanged sha256:e96f891e7cad8f38019ecdececf21fa190ccde9965c6e0549520c5141777f4f6
2 projects, complete=true
Sifr-Dev/Loom, Sifr-Dev/Stele
site digest sha256:273888cad92ac7af09ec2ed27a602418ed67cd35315092a08af78469d3be1c88
```

يعرض التشغيل الثاني `unchanged` ومعرّف اللقطة نفسه. هذه هي حكاية التخزين
المؤقت عند المصدر: استقصاء بلا تغيير لا يثبّت شيئاً، فلا تتحرك البايتات
المنشورة.

يعمل جذر الحزمة على Node 20 أو أحدث أيضاً: يستخدم المخزن
`node:fs/promises`، والاعتماد الوحيد المتبقي على Bun في هذا المسار هو
`fixtureDir` الذي يقرأ الملفات المسجلة عبر Bun. للتشغيل بلا شبكة تحت Node،
مرّر `createFixtureTransport` من مدخل المتصفح، أو اجمع بلا مخزن. المسار بلا
مخزن تحت Node:

```js
import { readFile } from "node:fs/promises";
import { collectSite, createFixtureTransport } from "@sifr-dev/loom/browser";

const fixture = JSON.parse(await readFile("fixture.json", "utf8"));
const record = await collectSite(
  { schema: "loom/config@1", repos: ["Sifr-Dev/Loom", "Sifr-Dev/Stele", "Sifr-Dev/Phantom"], releases: 3 },
  { fixture: { transport: createFixtureTransport(fixture), baseUrl: fixture.baseUrl } },
);

console.log(`${record.projects.length} projects, complete=${record.complete}`);
for (const project of record.projects) {
  console.log(`${project.fullName} ${project.stars} stars ${project.language} ${project.release?.tag ?? "no release"}`);
}
```

```console
$ node node-site.mjs
3 projects, complete=true
Sifr-Dev/Loom 0 stars TypeScript no release
Sifr-Dev/Phantom 1 stars Zig v0.3.0-rc.2
Sifr-Dev/Stele 0 stars TypeScript no release
```

#### 2.3 مدخل المتصفح: الصفحة تتولى القراءة

يأخذ `collectSite` كائن الإعداد الذي يقبله سطر الأوامر ويعيد السجل نفسه. لا
يحتاج من البيئة إلا `fetch` و`TextEncoder` و`atob` وجافاسكربت القياسية.

```js
import { collectSite } from "@sifr-dev/loom/browser";

const record = await collectSite({
  schema: "loom/config@1",
  repos: ["Sifr-Dev/Loom"],
  releases: 3,
  includeLatestCommit: true,
});

for (const project of record.projects) {
  console.log(project.fullName, project.stars, project.release?.tag ?? "no release");
}
```

لا يستطيع المتصفح حل اسم حزمة مجرد من تلقاء نفسه. اربطه مرة واحدة في المستند،
أو اترك أداة التجميع تفعل ذلك:

```html
<script type="importmap">
  { "imports": { "@sifr-dev/loom/browser": "/dist/browser.js" } }
</script>
```

هدف الخريطة عنوان URL تملكه. انشر `dist/browser.js` بجوار موقعك أو على شبكة
توصيل محتوى، ثم وجّه الخريطة إليه. المثال القابل للتشغيل يفعل ذلك بالضبط
ويرسم السجل في DOM.

يصدّر المدخل أيضاً الأجزاء التي يركّبها `collectSite`: `GitHubClient`
و`MemoryCache` و`createFixtureTransport` و`parseConfig` و`buildSiteRecord`
و`siteDigest` وأنواع السجل. استخدم `siteDigest(record)` عندما تحتاج مفتاح
تخزين مؤقت للسجل نفسه، و`record.snapshot` عندما تحتاج اللقطة التي أنتجته.

### 3. حقول السجل حقلاً حقلاً

صيغة النقل `loom/site@1`، JSON قانوني بمفاتيح مرتبة. المخطط الآلي في
[`schema/site@1.json`](../schema/site@1.json) والعقد الكامل في
[`SITE_CONTRACT.md`](SITE_CONTRACT.md).

#### المستوى الأعلى

| الحقل | النوع | المعنى |
| --- | --- | --- |
| `schema` | `"loom/site@1"` | إصدار الصيغة. ظهور `@2` يعني ترقية الموقع، لا تحليلاً تخمينياً. |
| `snapshot` | `string` | بصمة محتوى اللقطة المثبتة، `sha256:` و64 خانة سداسية عشرية. |
| `complete` | `boolean` | `false` عندما يفشل مستودع مُعدّ ولا توجد نسخة سابقة. لا تنشر سجلاً غير مكتمل. |
| `projects` | `SiteProject[]` | عنصر لكل مستودع، مرتب حسب `id`. لا يعيد الموقع الترتيب. |
| `aliases` | `{ from, to }[]` | معرّف المستودع القديم إلى الحالي، بعد حل سلاسل الأسماء البديلة. |
| `ownerAliases` | `{ from, to }[]` | اسم المالك القديم إلى الحالي. |
| `errors` | `SnapshotError[]` | بيانات فشل وصفية. لا تُعرض كمشروع أبداً. |

#### الهوية والروابط

| الحقل | النوع | المعنى |
| --- | --- | --- |
| `id` | `string` | مفتاح ثابت، `owner/name` بأحرف صغيرة. استخدمه مفتاحاً في DOM وفي إثراء البيانات. |
| `slug` | `string` | اسم المستودع بأحرف صغيرة، صالح كقطعة في المسار، لمسارات مثل `/projects/<slug>`. |
| `owner` | `string` | اسم المالك بحالة العرض التي يرسلها GitHub. |
| `name` | `string` | اسم المستودع بحالة العرض. |
| `fullName` | `string` | `owner/name` كما يُعرض. |
| `htmlUrl` | `string` | رابط GitHub القانوني. |

#### العرض

| الحقل | النوع | المعنى |
| --- | --- | --- |
| `description` | `string \| null` | وصف المستودع، و`null` عند غيابه. |
| `homepage` | `string \| null` | قيمة حقل الصفحة الرئيسية في GitHub، وليست رابطاً متحققاً. |
| `topics` | `string[]` | الموضوعات مرتبة. |
| `language` | `string \| null` | اللغة الأساسية بحسب GitHub. |
| `languages` | `{ name, bytes }[]` | اللغات مرتبة تنازلياً بعدد البايتات ثم بالاسم. |
| `license` | `string \| null` | معرّف SPDX، مثل `MIT`. |

#### الحالة

| الحقل | النوع | المعنى |
| --- | --- | --- |
| `stars` | `number` | عدد النجوم. |
| `forks` | `number` | عدد التفرعات. |
| `watchers` | `number` | عدد المشاهدين (`subscribers_count`)، أي عدد من يتابعون المستودع. |
| `openIssues` | `number` | المسائل وطلبات الدمج المفتوحة كما يبلغ عنها GitHub. |
| `archived` | `boolean` | المستودعات المؤرشفة تُصدَّر أيضاً، فاعرضها للقراءة فقط. |
| `fork` | `boolean` | هل المستودع تفرع. |
| `defaultBranch` | `string` | الفرع الذي قُرئ منه `head`. |
| `createdAt` | `string \| null` | وقت الإنشاء بصيغة ISO 8601. |
| `updatedAt` | `string \| null` | وقت تحديث البيانات الوصفية. |
| `pushedAt` | `string \| null` | وقت آخر دفع. |

#### النشاط

| الحقل | النوع | المعنى |
| --- | --- | --- |
| `release` | `SiteRelease \| null` | أحدث إصدار غير مسودة، و`null` عند غيابه. |
| `releases` | `SiteRelease[]` | الإصدارات المصدّرة، الأحدث أولاً، بلا مسودات. |
| `head` | `SiteHead \| null` | أحدث التزام على الفرع الافتراضي، و`null` عند تعذر قراءته. |

يحمل `SiteRelease` الحقول `tag` و`name` و`publishedAt` و`prerelease` و`url`.
ويحمل `SiteHead` الحقول `sha` و`shortSha` (أول 12 خانة) و`message` و`author`
و`committedAt` و`url`.

#### الحقول الاختيارية

تغيب هذه المفاتيح إن لم تجمعها اللقطة. الغياب يختلف عن `null`: الغياب يعني أن
الجمع كان معطلاً، و`null` يعني أن الجمع جرى ولم يرجع GitHub شيئاً صالحاً.

| الحقل | النوع | يُجمع عندما |
| --- | --- | --- |
| `readme` | `SiteReadme \| null` | تكون `collect.readme` مفعّلة. |
| `branches` | `SiteBranch[]` | تكون `collect.branches` مفعّلة. |
| `commitComments` | `SiteComment[]` | تكون `collect.commitComments` مفعّلة. |
| `issueComments` | `SiteComment[]` | تكون `collect.issueComments` مفعّلة. |
| `workflows` | `SiteWorkflow[]` | تكون `collect.workflows` مفعّلة. |
| `ci` | `SiteCi \| null` | تكون `collect.workflows` مفعّلة ويوجد تشغيل. |

يحمل `SiteReadme` الحقول `path` و`sha` و`size` و`htmlUrl` و`downloadUrl`
و`excerpt` محدود الطول. ويحمل `SiteBranch` الحقول `name` و`sha` و`shortSha`
و`protected` و`default`. ويحمل `SiteComment` الحقول `id` و`body` و`author`
و`createdAt` و`url`. ويحمل `SiteWorkflow` الحقول `id` و`name` و`path`
و`state`. ويحمل `SiteCi` الحقول `workflow` و`runId` و`status` و`conclusion`
و`branch` و`sha` و`shortSha` و`url` و`updatedAt`.

#### الأخطاء

يحمل `SnapshotError` الحقول `repo` و`code` و`message` و`retained` الاختياري.
وجود `retained: true` يعني الاحتفاظ بآخر نسخة صالحة من المشروع. هذا ليس حذفاً،
ويبقى السجل مكتملاً.

#### ما لا يحتويه السجل

يصدّر Loom حالة GitHub العامة. لا يصدّر شعاراً تسويقياً ولا تصنيفاً ولا نضجاً
ولا سرداً ولا قياسات أداء ولا قائمة مشاريع ذات صلة. هذه ملك الموقع. اربط
الإثراء على `project.id` واعرض بطاقة عامة عندما لا يملك مستودع مكتشف حديثاً
مدخلاً بعد.

### 4. التخزين المؤقت للسجل

السجل مبني على بصمة المحتوى، لذلك تخزينه آمن في كل طبقة.

**عند المصدر.** `record.snapshot` يسمّي اللقطة، و`siteDigest(record)` يبصم
JSON القانوني. تصديران للقطة نفسها متطابقان بايتاً ببايت، لذلك قارن البايتات
أو معرّف اللقطة، لا أوقات تعديل الملفات. يخرج `loom export --check` بالرمز
`7` عندما تكون النسخة على القرص قديمة، وهذه بوابة التكامل المستمر التي
أستخدمها قبل النشر.

**عبر HTTP.** انشر عنوانين إن أمكن:

- `/data/site-<sha256>.json` مع `Cache-Control: public, max-age=31536000,
  immutable`، لأن العنوان يتغير بتغير المحتوى.
- `/data/site.json` مع `ETag` و`Cache-Control: no-cache`، للعملاء الذين
  يريدون عنواناً ثابتاً واحداً.

تصدر GitHub Pages ومعظم الاستضافات الثابتة بصمة ETag لكل ملف. إعادة التحقق التي
تعيد `304` لا تحمل جسماً، ويعيد المتصفح إلى `fetch` الاستجابة المخزنة بحالة
`200` عادية، فلا تُنقل البيانات من جديد.

**في الصفحة.** احفظ آخر سجل صالح مع معرّف لقطته:

```js
const KEY = "loom:site";

function cached() {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}

async function record() {
  const response = await fetch("/data/site.json", { headers: { Accept: "application/json" } });
  const fresh = await response.json();
  if (fresh.schema !== "loom/site@1") throw new Error("unknown record schema");
  if (fresh.complete !== true) throw new Error("refusing an incomplete record");
  try {
    localStorage.setItem(KEY, JSON.stringify(fresh));
  } catch {
    // قد يكون التخزين معطلاً؛ يبقى السجل معروضاً في هذه الزيارة.
  }
  return fresh;
}
```

اعرض `cached()` أولاً، ثم استبدله عند نجاح الجلب. لا تخزّن سجلاً فيه
`complete: false` كبيانات صالحة، ولا تعد العرض أو النشر للقطة عرضتها سابقاً.
إعادة التحقق التي تعيد `304` لا تحمل جسماً، ويصل السجل المخزن إلى `fetch`
بحالة `200` عادية.

**داخل `collectSite`.** يقبل مدخل المتصفح خيار `cache`. أعد استخدام كائن
`MemoryCache` واحد بين الاستدعاءات في الجلسة نفسها، فيرسل Loom الترويسة
`If-None-Match` ويعيد الجسم المخزن عندما يجيب GitHub بـ`304`. يعيش المخزن في
الذاكرة، لذلك يبدأ تحديث الصفحة نظيفاً، ويبقى الحفظ بين التحديثات مهمة
الخادم.

### 5. التعامل مع حد الطلبات

يسمح GitHub بـ60 طلباً في الساعة لكل عنوان IP مجهول، و5000 طلب في الساعة
لرمز مصادق. كل قراءة عامة يجريها Loom تُحتسب مرة واحدة:

| الطلب | التكلفة لكل مستودع |
| --- | --- |
| بيانات المستودع | 1 |
| اللغات | 1 |
| الإصدارات | 1 لكل صفحة من `releases`، لا لكل إصدار |
| أحدث التزام | 1 |
| README والفروع والتعليقات وسير العمل والتكامل المستمر | 1 لكل منها، عند جمعها فقط |

يضيف الاستكشاف صفحة واحدة لكل 100 مستودع عند سرد مستودعات المالك. مالك لديه
44 مستودعاً عاماً يكلّف نحو 176 طلباً لمزامنة كاملة مع الإصدارات والتزامات
git، ولهذا يكون الاستكشاف المجهول في المتصفح فكرة سيئة. قائمة مثبتة من ثلاثة
مستودعات تكلّف نحو اثني عشر طلباً.

يتولى Loom الحالات العادية بنفسه:

- استجابة `304` للطلب الشرطي لا تكلّف حصة أساسية.
- تحمل `429` و`403` مع `X-RateLimit-Remaining: 0` وقت إعادة الضبط. ينتظر
  Loom إذا كان وقت الإعادة خلال 60 ثانية ثم يعيد المحاولة، أما الانتظار
  الأطول فيرمي `LoomError` بالرمز `rate_limit_exhausted`.
- تستأنف استجابات `5xx` و`408` بتراجع أسي محدود.
- تُقرأ الرموز من اسم متغير بيئة، لا من ملف إعداد.

في الصفحة، التقط حالة استنفاد الحصة وارجع إلى نسخة مخزنة:

```js
import { collectSite } from "@sifr-dev/loom/browser";

try {
  render(await collectSite({ repos: ["Sifr-Dev/Loom"] }));
} catch (error) {
  if (error?.code === "rate_limit_exhausted") {
    const reset = error.detail?.resetAt;
    renderLastGoodRecord(); // السجل المحفوظ من القسم 4
    if (reset) console.warn(`GitHub quota resets at ${reset}`);
    return;
  }
  throw error;
}
```

لا تعد المحاولة في حلقة. اقرأ `resetAt`، وانتظر حتى يمر الوقت، ثم أعد
المحاولة مرة واحدة. إن كان للموقع خادم، فانقل الطلب إليه ومرّر رمزاً: لا
يستطيع المتصفح رفع الحد دون نشر الرمز.

### 6. ما لا يستطيعه مدخل المتصفح

مدخل المتصفح قارئ بيانات، وليس الحزمة كلها. لا يستطيع:

- **إخفاء رمز.** أي رمز في الصفحة يظهر في المصدر ولوحة الشبكة والحزمة. حتى
  الرمز الدقيق بصلاحية قراءة عامة يبقى رمزاً يمكن نسخه. لا ترسله. إن احتجت
  حصة مصادقة، استخدم سطر الأوامر أو خادماً وانشر السجل.
- **حفظ مخزن.** لا يوجد `SnapshotStore` في مدخل المتصفح. يقرأ ويشتق، ولا
  يثبّت لقطات على القرص أو في فرع.
- **تشغيل المشغلات أو خادم الويب هوك.** لا `loom serve`، ولا نقطة تحقق من
  توقيع HMAC، ولا إرسال، ولا صندوق صادر دائم، ولا إعادة محاولة بعد انهيار.
  هذه تحتاج عملية قائمة.
- **منع النشر المكرر.** السجل حتمي، لكن مقارنته ونشره مهمة خادم. تستطيع
  الصفحة منع إعادة الرسم بمعرّف `snapshot` فقط.
- **قراءة المستودعات الخاصة أو الداخلية.** يرفضها Loom بحكم السياسة حتى لو
  استطاع رمز رؤيتها.
- **تجاوز قواعد شبكة المتصفح.** يسمح GitHub بمشاركة الموارد عبر الأصل
  (CORS) للقراءات العامة، ولهذا يعمل المثال. قد يحجب وسيط أو عنوان أساسي
  مخصص أو مضيف مؤسسي الطلب، ولا يستطيع Loom تغيير ذلك.
- **تجنب حصة الزائر.** متصفح كل زائر يستخدم عنوان IP الخاص به، فالصفحة
  الشائعة توزع التكلفة وقد يبلغ كل زائر حد 60 طلباً. خط الإنتاج على الخادم
  يملك ميزانية واحدة للجميع.

القاعدة الصريحة: استخدم مدخل المتصفح لعرض تجريبي أو بطاقة حية لمستودع واحد
أو أداة داخلية. واستخدم سطر الأوامر أو SDK للموقع الذي يجب أن يبقى متاحاً
وسريعاً ويحفظ سراً.

### 7. تشغيل المثال

المثال صفحة ثابتة بوحدة ES واحدة. يستورد `@sifr-dev/loom/browser` عبر خريطة
استيراد، ويقرأ ملف تسجيل، ويرسم ثلاثة مستودعات بلا إطار عمل وبلا خطوة بناء
خاصة به.

```console
$ cd /path/to/Loom
$ bun run build
$ python3 -m http.server 8099 --bind 127.0.0.1
```

افتح <http://127.0.0.1:8099/examples/static-site/>. سطر الحالة والبطاقات
المقروءة من Chromium 1255، بلا أخطاء في وحدة التحكم:

```text
3 projects, 0 archived, complete=true, snapshot sha256:de7a3bde… from recorded GitHub fixture
Sifr-Dev/Loom
  stars 0, forks 0, open issues 1, TypeScript, MIT, main
  no published release
  latest commit b4302461c052 style(schema): restore the compact schema formatting (2025-01-06)
Sifr-Dev/Phantom
  stars 1, forks 0, open issues 0, Zig, MIT, main
  latest release v0.3.0-rc.2 (pre-release) on 2025-01-06
  latest commit 7ba7669608c5 Merge pull request #16 from Sifr-Dev/docs/rc2-bench (2025-01-06)
Sifr-Dev/Stele
  stars 0, forks 0, open issues 0, TypeScript, MIT, main
  no published release
  latest commit 3324cdc59c26 docs: drop the duplicate install step from the quick start (2025-01-06)
```

الوضع الحي على مستودع عام واحد، من الصفحة نفسها:

```text
?repo=Sifr-Dev/Loom
1 project, 0 archived, complete=true, snapshot sha256:55399088… from live GitHub API, 1 repository
```

ملف التسجيل هو الجزء الذي تستبدله في الإنتاج. ابنِ `site.json` بالأمر
`loom export` في التكامل المستمر، وانشره، واجلب ذلك الملف. يشرح ملف README
للمثال كل سطر في `index.html` و`app.js`، ويغطي [`README.md`](../README.md)
بقية الحزمة.

### 8. الاستقرار في الإصدار 1.0

يثبّت الإصدار 1.0 عقدين طوال خط 1.x:

- **الأسماء المصدّرة.** كل تصدير مسمّى في `@sifr-dev/loom` و
  `@sifr-dev/loom/browser` يحتفظ باسمه ومعناه. يجوز للإصدار الثانوي إضافة
  تصديرات، ولا يجوز له إعادة تسمية تصدير قائم أو حذفه أو تضييق توقيعه.
- **شكل السجل.** تحتفظ صيغة `loom/site@1` بكل اسم حقل ونوعه ومعناه، بما في
  ذلك `schema: "loom/site@1"` و`snapshot` و`complete` وصيغة `id`.

يمكن للإصدار الثانوي إضافة حقول اختيارية إلى `SiteRecord` أو `SiteProject`،
وإضافة تصديرات وخيارات لسطر الأوامر وللجمع، وإصلاح السلوك ليطابق المعنى
الموثق. يتجاهل المستهلك المفاتيح غير المعروفة ويستمر في العمل.

يتطلب الإصدار الرئيسي حذف حقل من السجل أو إعادة تعريفه، أو تغيير نوع حقل، أو
إعادة تسمية تصدير أو حذفه، أو تغيير معنى `complete` أو `snapshot`، أو نقل
صيغة النقل إلى `loom/site@2`.

ثبّت الشكل في أربعة مواضع:

1. اعتمد على نطاق 1.x أو على أرشيف، لا على `latest`.
2. تحقق من `record.schema === "loom/site@1"` قبل العرض.
3. تحقق بالمخطط `@sifr-dev/loom/schema/site@1.json` في التكامل المستمر.
4. عامل أي مخطط غير معروف كإشارة ترقية، لا كتحليل تخميني.

تبقى مفاتيح التخزين المؤقت على `record.snapshot`. إصدار الحزمة ليس إصدار
البيانات.
