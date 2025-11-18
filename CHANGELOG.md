# Changelog

All notable changes are recorded here. The version is the `package.json` and
`loom --version` value; a release tag must match it.

## [0.2.0] — 2025-01-06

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
  scheduled site-sync workflow.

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
