# Portfolio sync example

A minimal consumer of `@sifr-dev/loom`. It imports the package by name, reads a
recorded GitHub fixture, and prints what a portfolio page renders: stars, the
newest release, the latest commit, and a README excerpt.

## Run

Build the package first, because the dependency here is `file:../..`:

```sh
cd ../..
bun run build
cd examples/portfolio-sync
bun install
bun run start
bun run typecheck
```

Output on a clean checkout:

```console
$ bun run start
portfolio-sync 0.3.0
2 projects, complete=true, snapshot sha256:69e39562581d996570dde2ae8206e95164008ee30c8760f97698faf3950e9512
ada/notes          3 stars v0.2.0       1c4e7a9b2d5f  notes: add incremental search index
ada/portfolio     12 stars v1.1.0       9f2c1b7a5d3e  feat: publish the case study pages
  README README.md: # Ada's portfolio Case studies for the projects I build and maintain. Every card on the site is
site record 3121 bytes, digest sha256:eb409123b1c15cd8a9bae0fa4d4871a8905eaac784ea1b2bdff08051ba7a9d1f
cards to render: 2 active, 0 archived, 2 with a latest commit
```

## Switch to live GitHub

Remove the `fixture` option in `src/sync.ts` and pass a token:

```ts
const record = await collectSite(config, { token: process.env.GITHUB_TOKEN });
```

`fixture.json` is recorded GitHub API output, and the same code path runs
against `api.github.com`. On a public site the record usually comes from a CDN
or a branch instead, so the page fetches `site.json` and imports only the types:

```ts
import type { SiteRecord } from "@sifr-dev/loom/browser";

const record = (await (await fetch("/data/site.json")).json()) as SiteRecord;
```
