# Loom

<p align="center"><img src="https://raw.githubusercontent.com/Sifr-Dev/loom/main/.github/banner.svg" alt="Loom" width="72" height="72"></p>

**English** | [العربية](README.ar.md)

Loom is a TypeScript SDK that turns public GitHub repositories into
deterministic snapshots and one typed site record. Point it at a GitHub owner
or a list of repositories; it reads metadata, languages, releases, README state,
branches, and the head commit, then derives a canonical `loom/site@1` document
that a website renders without a GitHub client. The same GitHub state always
produces the same bytes, so a site can cache the record, compare it with the
deployed copy, and deploy only when it changed.

The name is the loom: many public threads are drawn in, and one cloth comes out.

## Who it is for

- Developers who publish several public repositories and want a portfolio or
  project index that updates itself when a repository is added, renamed,
  archived, or released.
- Maintainers who want deploy hooks to fire on a real content change, not on
  every poll or every push to an unrelated branch.
- Teams that need public repository data in a static site, a worker, or an edge
  function without shipping a GitHub token to the browser.
- Anyone who wants a reproducible artifact instead of a hand-maintained project
  list.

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
| `@sifr-dev/loom/render` | any runtime: pure string functions, zero dependencies |
| `@sifr-dev/loom/widgets` | a browser (Custom Elements; safe to import elsewhere) |
| `@sifr-dev/loom/styles.css` | any CSS consumer |
| the `loom` command | Bun 1.1 or newer |

`npm install` installs the library. The command is a Bun program: run it with
`bunx loom`, or install it globally with `bun add -g @sifr-dev/loom`.
| `loom` command | Bun 1.1 or newer |

A checkout also builds the same artifact as a tarball:

```bash
bun install
bun run build
bun pm pack
bun add ./sifr-dev-loom-1.1.0.tgz
```

## Quick start

Create `sync.ts`:

```ts
import { Loom } from "@sifr-dev/loom";

const loom = await Loom.open({ repos: ["Sifr-Dev/Loom"], store: ".loom" });
const outcome = await loom.sync();
console.log(outcome.status, outcome.snapshot.id);
await loom.close();
```

Run it twice against public GitHub:

```console
$ bun sync.ts
created sha256:2eb282178c14a02b8499e33f38bcc7c4e13d324aaafe78338a6fc7931383d33e
$ bun sync.ts
unchanged sha256:2eb282178c14a02b8499e33f38bcc7c4e13d324aaafe78338a6fc7931383d33e
```

The first run commits a snapshot. The second sends conditional requests, sees
the same state, and commits nothing. The id is the content address of the
observed state, so it changes when GitHub changes, not when the clock does.
`GITHUB_TOKEN=... bun sync.ts` raises the anonymous limit of 60 requests per
hour; it never widens what Loom will store.

The same pipeline runs from a checkout against a recorded fixture, with no
network and no token:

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

$ bun src/cli.ts export --store .loom-doc --out site.json
loom export: wrote site.json from sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (sha256:f28846551d82d7357cae43572328b2d82c6681910a44c252b5ba5a033f36fee2)
```

## The site record

`loom export` writes canonical JSON with seven top-level keys:

```ts
type SiteRecord = {
  schema: "loom/site@1";
  snapshot: string;              // "sha256:<64 hex>", the committed snapshot
  complete: boolean;             // false when a repository has no data and no previous copy
  projects: SiteProject[];       // sorted by id
  aliases: { from: string; to: string }[];
  ownerAliases: { from: string; to: string }[];
  errors: { repo: string; code: string; message: string; retained?: true }[];
};
```

Every project carries public metadata plus the activity a card needs. Missing
values are `null` or an empty array, never an invented default:

```ts
type SiteProject = {
  id: string;                    // "owner/name" lowercased, the stable key
  slug: string;
  owner: string;
  name: string;
  fullName: string;              // display casing from GitHub
  description: string | null;
  homepage: string | null;
  topics: string[];              // sorted
  language: string | null;
  languages: { name: string; bytes: number }[];
  license: string | null;        // SPDX id
  stars: number;
  forks: number;
  watchers: number;
  openIssues: number;
  archived: boolean;
  fork: boolean;
  defaultBranch: string;
  htmlUrl: string;
  createdAt: string | null;
  updatedAt: string | null;
  pushedAt: string | null;
  release: SiteRelease | null;   // newest non-draft release
  releases: SiteRelease[];       // newest first, non-draft only
  head: SiteHead | null;         // latest commit on the default branch

  readme?: SiteReadme | null;    // only when collect.readme is on; with
                                 // collect.readmeRendered it also carries
                                 // markdown, sanitized html, headings, summary
  branches?: SiteBranch[];       // only when collect.branches is on
  commitComments?: SiteComment[];
  issueComments?: SiteComment[];
  workflows?: SiteWorkflow[];
  ci?: SiteCi | null;
  recentCommits?: SiteCommit[];  // only when collect.commits is on
  latestMergedPullRequests?: SitePullRequest[]; // only when collect.pullRequests is on
  openPullRequestCount?: number; // only when collect.pullRequests is on
  defaultBranchCiConclusion?: string | null;   // null = no CI run recorded
};
```

One exported project, selected fields:

```json
{
  "id": "sifr-dev/loom",
  "slug": "loom",
  "fullName": "Sifr-Dev/Loom",
  "description": "Public-repository synchronization engine: deterministic GitHub snapshots, change-only rebuilds, signed webhooks",
  "topics": ["github", "portfolio", "sdk", "sync", "typescript", "webhooks", "zero-dependencies"],
  "language": "TypeScript",
  "license": "MIT",
  "stars": 0,
  "forks": 0,
  "openIssues": 0,
  "defaultBranch": "main",
  "htmlUrl": "https://github.com/Sifr-Dev/Loom",
  "release": null,
  "head": {
    "shortSha": "2486d5bad9e4",
    "committedAt": "2025-07-03T03:53:21Z"
  }
}
```

Lists are already ordered: projects by id, releases newest first, topics
alphabetically. The page never sorts. `readme`, `branches`, `commitComments`,
`issueComments`, `workflows`, and `ci` appear only when `collect` enables them,
as do the window fields `recentCommits` (`collect.commits`) and
`latestMergedPullRequests`, `openPullRequestCount`, and
`defaultBranchCiConclusion` (`collect.pullRequests`).
The shipped JSON Schema is [`schema/site@1.json`](schema/site@1.json), and the
suite validates real exports against it.

Enrichment stays on the site: tagline, category, narrative, and other
hand-written fields are merged by `project.id`. A newly discovered repository
renders a generic card on the next export with no site source edit.

## Render it

`@sifr-dev/loom/render` turns the record into HTML strings with no runtime
dependencies. The same input always returns the same bytes; text is escaped,
unsafe URL schemes are dropped, and README HTML is sanitized:

```ts
import {
  renderProjectWindow,
  renderProjectGrid,
  renderProjectPage,
  renderShowcaseSlide,
  LOOM_STYLES,
} from "@sifr-dev/loom/render";

const windowHtml = renderProjectWindow(record.projects[0]); // tabbed window
const gridHtml = renderProjectGrid(record.projects);        // responsive cards
const pageHtml = renderProjectPage(record.projects[0]);     // standalone page
const slideHtml = renderShowcaseSlide(record.projects[0]);  // showcase slide
```

Or use the Custom Elements, which render the same strings into light DOM, and
link the shipped stylesheet (it reads `--sifr-*` token names when a site
already defines them, and supports light, `prefers-color-scheme: dark`, and
`[data-theme="dark"]`):

```html
<loom-project-window></loom-project-window>
<loom-project-grid></loom-project-grid>

<script type="module">
  import "@sifr-dev/loom/styles.css"; // bundlers; otherwise copy dist/styles.css beside the page and <link> it
  import "@sifr-dev/loom/widgets";

  const windowEl = document.createElement("loom-project-window");
  windowEl.project = record.projects[0];
  document.body.append(windowEl);

  const gridEl = document.createElement("loom-project-grid");
  gridEl.projects = record.projects;
  document.body.append(gridEl);
</script>
```

The window has Overview, README, Git History, and Merge / CI tabs plus an
**Open on GitHub →** call to action. Set `.project` (window) or `.projects`
(grid) before appending, or call `.render()` after changing them. From the
CLI, `loom render` writes a whole static site:

```console
$ bun src/cli.ts render --input site.json --out ./out --mode pages
loom render: wrote 2 project(s) (pages) to <absolute-out>
```

`--mode grid` (the default) writes one index of cards, `pages` writes the
index plus one tabbed page per project (`<slug>.html`, linked from the
index), and `slides` writes a showcase deck. Every mode also writes
`styles.css`. Measured on the recorded demo record above (2 projects,
`loom/site@1`): `pages` wrote `index.html` (8,920 bytes), `loom.html`
(13,125), `stele.html` (13,250), and `styles.css` (7,873); `grid` wrote an
8,966-byte `index.html`; `slides` wrote 10,238 bytes. The JSON form reports
the same counts: `{"ok":true,"mode":"pages","projects":2,"files":3,"out":"<absolute-out>"}`.

## How it works

- **Public state only.** A token raises the rate limit; it is not permission to
  read private or internal repositories. That response is rejected before it is
  stored.
- **Conditional requests.** Every GitHub GET stores its ETag and body. The next
  run sends `If-None-Match` and replays the cached body on `304`, so an
  unchanged poll is cheap and costs no primary rate-limit budget.
- **Content-addressed snapshots.** The payload is canonicalised and named by its
  SHA-256. Two runs over the same state produce the same id and the same bytes.
- **Entity diffs with stable ids.** Entities are `repo:owner/name`,
  `release:owner/name@tag`, and `head:owner/name`. A diff is a sorted list of
  added, updated, and removed events with changed field names. A rename is one
  update with `previousId`, not a remove plus an add.
- **A durable outbox.** A changed snapshot writes the outbox, then commits, then
  runs triggers. The outbox clears only after acknowledgement, so a crash or a
  failed trigger retries on the next run.
- **One record for the site.** `loom export` derives `loom/site@1` from the
  committed snapshot. The browser entry can derive the same record in memory
  with `fetch`, and `--format ts --package none` writes a typed module that
  needs no SDK at build time.

## Commands

| Command | What it does | Exit |
| --- | --- | --- |
| `loom sync` | Fetch, diff against HEAD, commit only on change, optionally dispatch triggers | 0, 1, 6 partial, 8 busy |
| `loom watch` | Repeat `sync` on an interval using conditional requests | 0, 1, 6 |
| `loom serve` | HTTP webhook receiver; verify, queue, sync, dispatch, drain on signal | 0 on clean shutdown |
| `loom export` | Emit `loom/site@1` JSON or a typed module; `--check` gates a redeploy | 0, 7 stale |
| `loom render` | Render `site.json` to self-contained HTML (`--mode grid\|pages\|slides`) plus `styles.css` | 0, 2 usage |
| `loom diff` | Compare `--from` (default `HEAD`) with `--to` (default `remote`) | 0 changed, 7 unchanged |
| `loom verify` | Re-hash every blob, re-check the manifest, scan for secrets | 0, 3 failed |
| `loom snapshot` | Read the source and print or write a snapshot without committing | 0 |
| `loom doctor` | Offline config, store, cache, secret, and trigger diagnosis | 0, 3 failed |
| `loom migrate` | Upgrade an on-disk store schema | 0, 2 unsupported |

Exit codes: `0` ok, `1` failure, `2` usage, `3` verification failed, `4`
non-public repository, `5` unauthorized webhook, `6` partial snapshot, `7`
unchanged, `8` store busy.

## Documentation

| Document | Contents |
| --- | --- |
| [docs/SDK.md](docs/SDK.md) | Installation, entry points, the `Loom` API, plugins, authentication, limits. |
| [docs/SITE_CONTRACT.md](docs/SITE_CONTRACT.md) | The `loom/site@1` schema, guarantees, discovery policy, typed module, versioning. |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | Every config key, defaults, validation, triggers, webhook and server settings. |
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | How to run the checks, the measured outputs, and what they do not prove. |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Artifacts, CI, the webhook service, environment, recovery, and observability. |
| [docs/ar/](docs/ar/) | Arabic editions of the five deep documents, one page per English page. |

## License

MIT, Copyright 2026 Mohamed Abdullah Salahi. See [LICENSE](LICENSE).
