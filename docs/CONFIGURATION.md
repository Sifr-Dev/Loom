# Configuration

Loom reads `loom.config.json` from the working directory. I keep secrets out of
it: every secret is named by the environment variable that holds it. The README
shows a complete example file; this page documents the behaviour behind each
key.

## Repositories and validation

`repos` entries must be `owner/name`; `..`, extra slashes, and control
characters are rejected. `store` must stay inside the project. Aliases are
case-insensitive and chains are followed with cycle protection. `branches` is an
allow-list for webhook pushes; the head is always read from the repository's
GitHub default branch, so a `master` repository is not missed.

## Discovery

`discovery.owners` makes new public repositories appear with no config or site
edit. The owner listing is paginated; private and internal entries, archived
repositories, and forks are excluded by default; `include` and `exclude` globs
(`Sifr-Dev/*`, `Sifr-Dev/Ob?erse`) narrow the set deterministically. Explicit
`repos` remain supported and bypass discovery policy. A discovery failure aborts
the sync, so a partial list can never look like deletions.

## Account renames

`ownerAliases` keeps an account rename canonical: the old login is rewritten to
the current login before every request, so repository ids, diffs, and site data
use the new login and an old owner never appears in project data. Use
`discovery.owners: ["me"]` to track the authenticated account through
`GET /user`; a redirect from the old login is detected automatically, while a
hard `404` needs an explicit alias (doctor reports alias cycles).

The one-time human and CLI checklist is in
[MIGRATION-ACCOUNT-RENAME.md](MIGRATION-ACCOUNT-RENAME.md). Loom cannot rename
the account or rewrite arbitrary source.

## Privacy boundary

Discovery reads the public owner and repository endpoints, filters any
`private: true` or non-`public` visibility entry before it is fetched, and the
public guard runs again on every repository response. A token only raises the
rate limit; it never widens what Loom will store. The site record is a
public-surface record, not an account dump.

## Required data versus curated enrichment

Loom emits every required generic project field: identity, description, topics,
languages, counts, branch, URLs, timestamps, newest release, and head. Site-only
enrichment (tagline, category, maturity, flagship, narrative, capabilities,
benchmarks) is never invented or required by Loom; the site overlays it by
`project.id` and renders a generic card when no enrichment exists. The contract
is [SITE_CONTRACT.md](SITE_CONTRACT.md#required-data-versus-curated-enrichment).

## Collection limits

`collect` is opt-in and bounded: README state with a truncated excerpt, branch
heads (the default branch plus `extraBranches`), commit comments, issue and PR
comments, workflow definitions, and the latest CI run. Each list has its own
limit, so a high-activity repository cannot make the snapshot or the website
module grow without bound. With every flag false the snapshot keeps the minimal
shape.

## Authentication

Public reads work anonymously at 60 requests per hour. Live sync should use a
PAT or a GitHub App token in `GITHUB_TOKEN`, overridden with `--token-env`. Loom
reads the token by name and never writes it to config, snapshots, or logs.
Fine-grained read access to public repositories is enough; private and internal
repositories are rejected by policy. The PAT scopes are in
[SDK.md](SDK.md#authentication-and-pat-scopes).
