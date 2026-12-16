# Changelog

All notable changes are recorded here. The version is the `package.json` and
`loom --version` value; a release tag must match it.

## [1.1.0] - 2026-12-16

Additive minor release: `loom/site@1` gains optional fields only, and every
existing export keeps its meaning.

### Added

- GitHub window collection (opt-in via `collect`): `readmeRendered` stores
  clean markdown, sanitized HTML, a heading outline, and a summary on the
  README; `commits` stores recent default-branch commits; `pullRequests`
  stores the open PR count, the latest merged PRs, and the default-branch CI
  conclusion. On `SiteProject` these appear as `recentCommits`,
  `latestMergedPullRequests`, `openPullRequestCount`, and
  `defaultBranchCiConclusion` (plus `markdown`/`html`/`headings`/`summary` on
  `SiteReadme`). Absent CI is a `null` conclusion, never an invented one.
- `@sifr-dev/loom/render`: zero-runtime-dependency SSR string renderers over
  `loom/site@1` — `renderProjectWindow` (Overview / README / Git History /
  Merge-CI tabs with an "Open on GitHub →" CTA), `renderProjectGrid`,
  `renderProjectPage`, `renderShowcaseSlide`, `renderGridPage`,
  `renderShowcaseDeck`, `formatCount`, `formatDate`, `LOOM_STYLES`, and the
  tab/slide inline scripts. Output is deterministic; text is escaped, unsafe
  URL schemes are dropped, and README HTML is sanitized.
- `@sifr-dev/loom/widgets`: `<loom-project-window>` and `<loom-project-grid>`
  Custom Elements that render the same strings as the render entry into light
  DOM. Importing the entry outside a browser is safe (elements register only
  when `customElements` exists).
- `@sifr-dev/loom/styles.css`: the render stylesheet as a standalone file,
  using `sifr-tokens.css`-compatible custom property names (`--sifr-*` read
  when present, `--loom-*` fallbacks), light values by default, and dark
  values under `prefers-color-scheme: dark` or `[data-theme="dark"]`.
- `loom render --input site.json --out ./out [--mode grid|pages|slides]
  [--title …]`: writes self-contained static HTML plus `styles.css`. `pages`
  writes an index linking one tabbed page per project and rejects slugs that
  are not safe file names. Measured on the recorded 2-project demo record:
  `pages` writes `index.html` (8,920 bytes), `loom.html` (13,125),
  `stele.html` (13,250), and `styles.css` (7,873); `grid` writes an 8,966-byte
  index; `slides` writes a 10,238-byte deck.

### Changed

- None breaking. `sideEffects` now names `./dist/widgets.js` (the only entry
  whose import registers Custom Elements); all other entries stay
  side-effect-free.

## [1.0.0] - 2025-07-03

The first release with a stability promise. The exported names and the
`loom/site@1` record shape are frozen; adding a field to the record or a new
export is a minor change, and removing or renaming either is a major one.

### Added

- `@sifr-dev/loom/browser`, an entry with no `node:` builtin, no Bun global and
  no `Buffer` or `process` access, so a website can read public GitHub state and
  derive the record in the page, a worker or an edge function.
- `collectSite(config, options)`, one call that validates a config, reads the
  source, and returns the record without a store.
- A dependency-free SHA-256 for every digest, checked against `node:crypto`.
- Schema tests that validate real `loom export` output against the shipped
  `schema/site@1.json`.

### Changed

- The SDK runs on Node 20 and newer as well as Bun. Only the CLI needs Bun.
- The config existence check resolves per runtime instead of assuming Bun.
- `compute.ts` holds the store-free read; `pipeline.ts` keeps its signature.

### Fixed

- Share and export paths print relative to the working directory.

## [0.3.0] - 2025-01-06

### Added

- `ownerAliases`: account-rename canonicalisation applied before every request.
  A renamed owner (explicit alias or a redirect) moves all entity ids in one
  `updated` event with `previousId`, rewrites project/owner/links, and records
  `ownerAliases` in `loom/site@1`. `discovery.owners: ["me"]` resolves the
  authenticated login via `GET /user`; doctor fails on alias cycles.
- `loom export --format ts --package none` emits a self-contained module with
  local `SiteProject`/`SiteRecord` types, so the deployed site needs no SDK
  install. Package-import mode remains the default.
- Public TypeScript SDK: `Loom` class (`open`, `attach`, `sync`, `snapshot`,
  `diff`, `siteRecord`, `siteModule`, `discover`, `subscribe`, `use`,
  `verifyWebhook`, `receiver`, `close`/`drain`), plus `createLoom` and
  `createGitHubClient`. Exported from `src/index.ts` with generated `.d.ts`.
- Plugin hooks (`onSnapshot`, `onDiff`, `onDeploy`, `onError`), lifecycle
  events, and an abort/drain shutdown contract. The CLI `sync` command is now a
  thin `Loom.attach(...).sync()` consumer.
- Opt-in, bounded `collect` sources: README state with excerpt, branch heads
  (default plus `extraBranches`), commit comments, issue/PR comments, workflow
  definitions, and latest CI run. Each has its own limit.
- Precise per-entity diffs for `readme`, `branch`, `commit-comment`,
  `issue-comment`, `workflow`, and `ci`; alias rewrite covers every id kind.
- `loom export --format ts` renders a deterministic typed projects module with
  `PROJECTS`, `CURATED`, `ProjectId`, and `enrich()`; `--curated` merges a
  site-owned enrichment file; `--check` gates the module too.
- `docs/SDK.md`, `examples/consumer.ts`, PAT-scope and polled-vs-webhook
  guidance, and SQL-free publish metadata (`exports`, `types`, provenance).
- TypeScript declaration build (`tsconfig.build.json` → `dist/types`).

### Changed

- Package version and description now reflect the framework/SDK role.
- `SnapshotStats` counts readmes, branches, comments, and workflows.
- Publishing runs `npm publish --provenance` with `access: public`.

## [0.2.0] - 2025-01-06

### Added

- `loom export`: deterministic `loom/site@1` site-consumer record, with
  `--check` for deploy gating. Documented in `docs/SITE_CONTRACT.md`.
- `discovery.owners`: paginated public-owner discovery with deterministic
  archived/fork/include/exclude policy and fail-closed listing errors. A newly
  public repository requires no Loom config or site source edit.
- `loom doctor` (offline diagnosis, `--fix` for cache/outbox/temp recovery) and
  `loom migrate` (manifest `@0` → `@1`).
- Durable dispatch outbox with capped exponential retry and a per-snapshot
  idempotency key, so a commit cannot lose its deploy.
- Bounded, deduping, ordered webhook sync queue with explicit 503 backpressure.
- `GET /readyz` and `GET /metrics`; reconciliation polling for missed webhooks.
- Graceful SIGTERM/SIGINT drain for `serve`; signal-aware `watch`.
- Structured JSON logs and credential redaction for diagnostics.
- Store lock, crash-debris cleanup, corrupt cache/webhook/outbox quarantine.
- Branch discovery from GitHub metadata, so `master`-based repositories are
  watched without a config change.
- Recorded fixtures for a new repository, metadata/release/head changes,
  renames, a `master` repository, and a failure that must not become a deletion.
- Contract, fuzz, soak, integrity, queue, site, operator, and migration tests.
- Measured benchmark script (`bun run bench`), release workflow, and the
  scheduled site deployment guidance.

### Changed

- Repository collection is concurrent (bounded), releases paginate, and retries
  use full jitter and `Retry-After` dates.
- Per-repository fetch failures retain the previous good copy instead of
  producing false removals.
- Exit codes now include `6` (partial) and `8` (busy).
- Package is scoped as `@sifr-dev/loom`; the published binary is built to
  `dist/cli.js`.

### Fixed

- `serve` no longer returns from its command and exits before serving.
- A 304 without a cached body, a pagination loop, or a rate-limit reset beyond
  the wait budget is a precise error rather than a hang or a guess.
- Trigger plans redact URLs and tokens; error messages redact credential
  patterns.
