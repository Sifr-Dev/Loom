# Configuration

**English** | [العربية](ar/CONFIGURATION.md)

Loom reads `loom.config.json` from the working directory. Secrets never live in
this file: each secret is named by the environment variable that holds it. The
schema is `loom/config@1`. A missing file yields the defaults, which read no
repository until `repos` or `discovery.owners` is set.

A complete file:

```json
{
  "schema": "loom/config@1",
  "repos": ["Sifr-Dev/Stele", "Sifr-Dev/Loom"],
  "branches": ["main"],
  "releases": 3,
  "includeLatestCommit": true,
  "aliases": { "Sifr-Dev/OldName": "Sifr-Dev/NewName" },
  "ownerAliases": { "OldLogin": "NewLogin" },
  "discovery": {
    "owners": ["Sifr-Dev"],
    "include": [],
    "exclude": ["acme/legacy-site", "acme/archive"],
    "includeArchived": false,
    "includeForks": false
  },
  "collect": {
    "readme": true,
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
  "githubBaseUrl": "https://api.github.com",
  "triggers": [
    { "kind": "vercel", "urlEnv": "VERCEL_DEPLOY_HOOK_URL" },
    {
      "kind": "github-dispatch",
      "repo": "Sifr-Dev/site",
      "eventType": "loom-sync",
      "tokenEnv": "SITE_DISPATCH_TOKEN"
    },
    { "kind": "webhook", "urlEnv": "SINK_URL", "secretEnv": "SINK_SECRET" }
  ],
  "webhook": {
    "path": "/webhook",
    "secretEnv": "LOOM_WEBHOOK_SECRET",
    "toleranceSeconds": 300,
    "maxBodyBytes": 1048576
  },
  "watch": { "intervalSeconds": 60 },
  "serve": {
    "pollIntervalSeconds": 300,
    "queueDepth": 32,
    "shutdownTimeoutSeconds": 30,
    "syncTimeoutSeconds": 120
  }
}
```

## Top-level keys

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `schema` | string | `loom/config@1` | Rejected when it is another value. |
| `repos` | string[] | `[]` | Explicit public repositories as `owner/name`. |
| `branches` | string[] | `["main"]` | Branches whose pushes are deploy-relevant for webhooks. |
| `releases` | integer 0 to 100 | `5` | Maximum releases exported per repository, newest first. |
| `includeLatestCommit` | boolean | `true` | Read the head commit of the default branch. |
| `aliases` | object | `{}` | Old repository id to current id, for renames. |
| `ownerAliases` | object | `{}` | Old owner login to current login, for account renames. |
| `discovery` | object | see below | Public-owner discovery. |
| `collect` | object | see below | Opt-in, bounded enrichment. |
| `store` | string | `.loom` | Store directory, relative to the project. |
| `githubBaseUrl` | string | `https://api.github.com` | API base for tests, proxies, or GitHub Enterprise. |
| `triggers` | array | `[]` | Deploy targets notified after a committed change. |
| `webhook` | object | see below | Inbound GitHub webhook settings. |
| `watch` | object | `{ "intervalSeconds": 60 }` | Poll interval for `loom watch`. |
| `serve` | object | see below | Webhook server queue and lifecycle. |

## Repositories and validation

`repos` entries must be `owner/name`. Names longer than 140 characters, names
containing `..` or `//`, and names with a control character are rejected. A
duplicate entry is dropped case-insensitively, keeping the first spelling.

`store` must be a relative path inside the project. An absolute path or a path
containing `..` is rejected.

`branches` must be a non-empty array. Entries may not start with `refs/` and may
not contain `..`. The head of each repository is always read from the branch
GitHub reports as default, so a repository whose default branch is `master` is
not missed. `branches` is an additional allow-list for webhook pushes.

Aliases are case-insensitive and chains are followed with cycle protection.
`loom doctor` reports an alias cycle instead of following it forever.

## Discovery

`discovery.owners` makes new public repositories appear with no config or site
edit. The owner listing is paginated and filtered in this order:

1. reject `private: true` or any non-`public` visibility;
2. reject a full name whose owner is not the configured owner;
3. reject archived repositories unless `includeArchived` is true;
4. reject forks unless `includeForks` is true;
5. reject any `exclude` glob match;
6. when `include` is non-empty, require at least one match.

`include` and `exclude` accept `owner/name` globs with `*` and `?`, for example
`Sifr-Dev/*` or `Sifr-Dev/Ob?erse`. A match in `exclude` always wins. Explicit
`repos` entries are added after discovery and are not subject to this policy.

A discovery failure aborts the sync before any commit, so a partial page can
never look like a set of deletions.

## Account renames

`ownerAliases` keeps an account rename canonical: the old login is rewritten to
the current login before every request, so repository ids, diffs, and site data
use the new login and an old owner does not appear in project data.

Use `discovery.owners: ["me"]` to track the authenticated account through
`GET /user`. A redirect from the old login is detected automatically. A hard
`404` needs an explicit alias. Loom cannot rename the GitHub account or rewrite
arbitrary source files.

## Privacy boundary

Discovery reads the public owner and repository endpoints, filters any
`private: true` or non-`public` visibility entry before it is fetched, and the
public guard runs again on every repository response. A token only raises the
rate limit; it never widens what Loom stores. The site record is a public
surface record, not an account dump.

## Required data versus curated enrichment

Loom emits every required generic project field: identity, description, topics,
languages, counts, branch, URLs, timestamps, newest release, and head. Site-only
enrichment (tagline, category, maturity, flagship, narrative, capabilities,
benchmarks) is never invented or required by Loom. The site overlays it by
`project.id` and renders a generic card when no enrichment exists. The contract
is in [SITE_CONTRACT.md](SITE_CONTRACT.md#required-data-versus-curated-enrichment).

## Collection limits

`collect` is opt-in and bounded. Each source has an explicit limit, so a
high-activity repository cannot make the snapshot or the website module grow
without bound. With every flag false, the snapshot keeps metadata, languages,
releases, and the latest commit only.

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `readme` | boolean | `false` | Read README state and a plain-text excerpt. |
| `readmeExcerptChars` | integer 0 to 20000 | `600` | Maximum excerpt length. |
| `branches` | boolean | `false` | Read branch heads. |
| `branchLimit` | integer 1 to 100 | `10` | Maximum branches kept. |
| `extraBranches` | string[] | `[]` | Branches to track in addition to the default branch. |
| `commitComments` | boolean | `false` | Read commit comments. |
| `commitCommentLimit` | integer 1 to 100 | `20` | Maximum commit comments kept. |
| `issueComments` | boolean | `false` | Read issue and pull request comments. |
| `issueCommentLimit` | integer 1 to 100 | `20` | Maximum issue comments kept. |
| `workflows` | boolean | `false` | Read workflow definitions and the latest CI run. |
| `workflowLimit` | integer 1 to 100 | `10` | Maximum workflows kept. |
| `ciRuns` | integer 1 to 100 | `5` | CI runs considered when selecting the latest. |

## Triggers

| Kind | Required keys | Behaviour |
| --- | --- | --- |
| `vercel` | `urlEnv` | `POST` the deploy hook URL with the snapshot id as `X-Loom-Delivery`. |
| `github-dispatch` | `repo`, `eventType`, `tokenEnv` | `POST /repos/{repo}/dispatches` with a `client_payload.delivery`. |
| `webhook` | `urlEnv`, optional `secretEnv` | Signed JSON body; the HMAC goes in `X-Loom-Signature`. |

A trigger whose environment variable is missing is recorded as `skipped` and
keeps the outbox pending. It is never reported as a successful deploy.

## Webhook settings

| Key | Default | Meaning |
| --- | --- | --- |
| `path` | `/webhook` | HTTP path served by `loom serve`. |
| `secretEnv` | `LOOM_WEBHOOK_SECRET` | Environment variable holding the HMAC secret. The secret must be at least 16 characters. |
| `toleranceSeconds` | `300` | Accepted clock skew in signed-timestamp mode. |
| `maxBodyBytes` | `1048576` | Requests above this size are rejected before verification. |

## Server settings

| Key | Default | Meaning |
| --- | --- | --- |
| `watch.intervalSeconds` | `60` | Seconds between polls in `loom watch`. |
| `serve.pollIntervalSeconds` | `0` | Reconciliation poll interval; `0` disables polling. |
| `serve.queueDepth` | `32` | Webhook syncs allowed to wait behind the active one. |
| `serve.shutdownTimeoutSeconds` | `30` | Graceful drain deadline on `SIGTERM` and `SIGINT`. |
| `serve.syncTimeoutSeconds` | `120` | Hard deadline for one queued sync. |

## Authentication

Public reads work anonymously at 60 requests per hour. Live sync should use a
PAT or a GitHub App token in `GITHUB_TOKEN`, overridden with `--token-env`.
Loom reads the token by name and never writes it to config, snapshots, or logs.
Fine-grained read access to public repositories is enough; private and internal
repositories are rejected by policy. The PAT scopes are listed in
[SDK.md](SDK.md#authentication-and-pat-scopes).
