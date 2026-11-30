# Account rename runbook

This is the one-time checklist for a GitHub **account/owner rename** (for
example `OldLogin` -> `NewLogin`). It is written now, before the rename, so the
future operator has an exact, safe sequence.

Loom is responsible for **generated project data**: snapshots, entity ids,
diffs, the `loom/site@1` record, the typed `projects.ts` module, canonical
links, and the deploy dispatch. Loom is **not** able to rename the GitHub
account, change git remotes, rewrite repository source, update logos/PFPs, or
reconfigure third-party services. Those remain human/CLI steps below.

## 1. What Loom handles automatically

With `ownerAliases` set in Loom config:

```json
{ "ownerAliases": { "OldLogin": "NewLogin" } }
```

- every explicit repo and discovery owner is canonicalised before a request;
- repository/head/release/branch/comment/workflow/CI ids move to `newlogin/...`
  in one `updated` event with `previousId` (never remove+add, no duplicates);
- `owner`, `fullName`, `htmlUrl`, release/head links are rewritten to the new
  login; old owner strings do not appear in project data;
- the site record gains `ownerAliases` and the generated module exports
  `OWNER_ALIASES` so a consumer can migrate cached keys;
- a redirect from the old login is detected automatically; a hard `404` needs
  the explicit alias. `loom doctor` fails on alias cycles.

`discovery.owners: ["me"]` is also supported: Loom resolves the authenticated
login via `GET /user` (PAT required). Public-only guard remains.

## 2. Pre-flight

1. Confirm the new login is final and that `GET /users/{old}` either redirects
   or is known to 404.
2. Ensure `GITHUB_TOKEN` / `LOOM_GITHUB_TOKEN` has public-repo read (plus
   `/user` if using `me`). Never print or commit the token.
3. Back up Loom config and store (content-addressed; copy is safe).
4. Add `ownerAliases` to `loom.config.json`.
5. Run `loom doctor` and require `owner-aliases ok` (no cycles).

## 3. GitHub and git identity

Human steps (run interactively, review each):

```bash
# 1. Rename the account in GitHub settings, or transfer the org/repos. Wait for
#    GitHub to finish; old repository URLs may redirect for a while.

# 2. Re-authenticate the CLI to the new login.
gh auth status
gh auth login

# 3. Update the committed author identity in each checkout that must change.
git config user.name  "Mohamed Salahi"
git config user.email "264395179+mohamedsalahi@users.noreply.github.com"

# 4. Update remotes (list first, then set only the intended ones).
git remote -v
git remote set-url origin https://github.com/NewLogin/Repo.git

# 5. Update CODEOWNERS, package repository URLs, badges, and any service that
#    stores the old login (Vercel, npm, DNS, mail). These are not Loom's job.
```

Do **not** run any of the above from an automated agent; they are interactive
and account-scoped.

## 4. Loom regeneration

```bash
# Canonical snapshot; one committed change, one dispatch intent.
GITHUB_TOKEN=... loom sync --json

# Regenerate the site artifacts. The deployed module is self-contained.
loom export --out site.json
loom export --format ts --package none --out projects.ts
loom export --check --out site.json
loom export --format ts --package none --check --out projects.ts

loom doctor
loom verify
```

The site must need **zero source edits**: `projects` are keyed by the canonical
lowercase id. If the site keeps a curated map keyed by the old id, rename those
keys once (data only) or resolve them through `OWNER_ALIASES`.

## 5. Dry-run text scanner (template, not run)

A helper is provided for repository/source/README/site text mentions. It is
**dry-run by default** and must never be pointed at `.git`:

```bash
# Scan every checkout under a root without changing anything.
bun scripts/migrate-account-rename.ts --from OldLogin --to NewLogin --root ~/Workspaces

# Only after reviewing every hit, write the text replacement.
bun scripts/migrate-account-rename.ts --from OldLogin --to NewLogin --root ~/Workspaces --apply
```

The scanner skips `.git`, `node_modules`, `dist`, build/cache directories,
files over 1 MiB, and binary files. It is intentionally conservative; review
the printed list and commit per repository. Logos, PFPs, and brand assets are
binary and are out of scope — replace them manually.

## 6. Post-checks

- `loom doctor` and `loom verify` are clean.
- The site record has one project per canonical id, `ownerAliases` present, and
  no project data containing the old login.
- Exactly one deploy dispatch fired for the rename snapshot.
- Old links redirect or are gone; new links resolve.
- Update any stored secrets/URLs that embedded the old login (never print them).

## Rollback

If the rename is reverted, add the reverse alias (`NewLogin` -> `OldLogin`) and
re-run `loom sync`; entity ids move back with `previousId`. The store is
content-addressed, so no object is lost. Text edits are reverted per repository
with the normal git workflow.
