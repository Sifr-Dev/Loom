# Site consumer contract (`loom/site@1`)

Loom is the **sole source of project data** for the Negative site. The site does
not call GitHub, does not own a project list, and does not need a hand-authored
dossier when a repository is added, renamed, archived, or released.

The stable artifact is a canonical JSON document produced by:

```bash
loom export --out site.json            # from the committed snapshot
loom export --source remote --out site.json   # recompute without committing
loom export --check --out site.json    # exit 7 when a redeploy is due
```

`loom export` is deterministic: the same snapshot produces the same bytes on
every machine. It contains no build timestamp, no run id, and no random id.
`siteDigest(record)` is `sha256:<hex>` over the canonical JSON and is a safe
cache key or deploy de-duplication token.

## Schema

```ts
type SiteRecord = {
  schema: "loom/site@1";
  /** Content address of the snapshot this record was derived from. */
  snapshot: string;              // "sha256:<64 hex>"
  /** False when a configured repository had no data and no previous copy. */
  complete: boolean;
  projects: SiteProject[];       // sorted by `id`
  /** Old repository id -> current id, resolved through alias chains. */
  aliases: { from: string; to: string }[];
  errors: SnapshotError[];       // metadata only; never rendered as projects
};

type SiteProject = {
  id: string;                    // "owner/name" lowercased, stable key
  slug: string;                  // URL-safe leaf name from GitHub
  owner: string;
  name: string;
  fullName: string;              // display casing from GitHub
  description: string | null;
  homepage: string | null;
  topics: string[];              // sorted
  language: string | null;       // GitHub's primary language
  languages: { name: string; bytes: number }[]; // bytes desc, then name
  license: string | null;        // SPDX id
  stars: number;
  forks: number;
  watchers: number;
  openIssues: number;
  archived: boolean;
  fork: boolean;
  defaultBranch: string;         // "main", "master", or whatever GitHub says
  htmlUrl: string;
  createdAt: string | null;
  updatedAt: string | null;
  pushedAt: string | null;
  release: SiteRelease | null;   // newest non-draft release
  releases: SiteRelease[];       // newest first, non-draft only
  head: SiteHead | null;         // latest commit on defaultBranch
};

type SiteRelease = {
  tag: string;
  name: string | null;
  publishedAt: string | null;
  prerelease: boolean;
  url: string | null;
};

type SiteHead = {
  sha: string;
  shortSha: string;              // first 12 characters
  message: string;
  author: string | null;
  committedAt: string | null;
  url: string;
};

type SnapshotError = {
  repo: string;                  // lowercased owner/name
  code: string;
  message: string;
  retained?: true;               // previous good copy kept; not a deletion
};
```

## Guarantees

1. **Public state only.** A private/internal response is rejected before any
   record is produced. Visibility is always `"public"`.
2. **Adding a repository is data, not a code change.** Add `owner/name` to
   `repos`; the next sync emits a new snapshot, a `repo:` addition event, and a
   project entry. No site file is edited by hand.
3. **Rename is an update, not a new project.** Once the repository is in the
   alias table, the project keeps its releases and head under the new `id`; the
   diff carries `previousId`, and `aliases` maps the old id to the new one so a
   consumer can keep its identity.
4. **A fetch failure is not a deletion.** With error tolerance and a previous
   snapshot, Loom retains the last good project and sets `retained: true` on the
   error. The site record stays complete; no deploy is triggered by the error.
   Without a previous copy the sync is fail-closed: it does not commit or
   dispatch, keeps the previous head, and exits `6` (`partial`). A remote
   candidate record for that state has `complete: false`; do not deploy it.
5. **Deploy only on change.** `loom sync` commits only when the diff is
   non-empty. `site.json` is unchanged for an unchanged poll, and the site-sync
   workflow dispatches the site only when `status == "created"`.
6. **Exactly one trigger per committed change.** Each trigger adapter runs once
   per change. Trigger requests carry `X-Loom-Delivery: <snapshot>` (or
   `client_payload.delivery`), so the receiver can make a retry idempotent. A
   crash after commit is repaired by the durable outbox on the next run, not by
   a second deploy for the same snapshot.
7. **Fail closed.** A trigger failure leaves the snapshot committed but the
   outbox pending. The next run retries with exponential backoff; a failed
   deploy is never reported as success.

## Site consumption

The reference workflow publishes the record on the `loom-data` branch:

```
https://raw.githubusercontent.com/Sifr-Dev/Loom/loom-data/site.json
```

The site repository listens for `repository_dispatch` with
`event_type: loom-snapshot` and reads `client_payload.snapshot`,
`client_payload.site_record`. It must:

1. validate `schema === "loom/site@1"` and `complete === true`;
2. use `snapshot` or the record digest as its cache/deploy key;
3. sort nothing itself — `projects` and `releases` are already ordered;
4. treat an unknown `@2` schema as "upgrade the site", never as a best-effort
   parse of `@1`.

A minimal consumer:

```ts
const response = await fetch(process.env.LOOM_SITE_RECORD_URL!);
const record = await response.json();
if (record.schema !== "loom/site@1") throw new Error(`unsupported ${record.schema}`);
if (!record.complete) throw new Error("refusing to deploy an incomplete record");
const projects = record.projects.filter((project) => !project.archived);
```

## Versioning policy

- Additive optional fields are allowed within `@1`.
- Renaming, removing, or changing the meaning of a field requires `@2`.
- `loom migrate` upgrades the on-disk store; it never guesses a future schema.
- The record is content-addressed, so a consumer can compare byte-for-byte
  before deploying.

## CI path

`.github/workflows/site-sync.yml` polls every 30 minutes:

1. `loom sync --json` (conditional GitHub requests; unchanged polls are 304s)
2. fail the job on any non-zero exit; never deploy a partial snapshot
3. `loom export --out site.json`
4. commit the record to `loom-data` only if its bytes changed
5. dispatch the site repository **once** when `status == "created"`

The workflow restores `.loom` through the Actions cache, so scheduled runs keep
their ETags and an unchanged poll remains conditional instead of cold.

Set `vars.SITE_REPO` and `secrets.SITE_DISPATCH_TOKEN` to activate step 5.
Set `secrets.LOOM_GITHUB_TOKEN` to raise the read rate limit. Without those, the
record still publishes and the job warns instead of pretending it deployed.
