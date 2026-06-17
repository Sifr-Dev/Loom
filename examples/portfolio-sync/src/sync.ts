/**
 * Portfolio sync: read public GitHub state and print the card a site renders.
 *
 *   bun install
 *   bun run start
 *
 * The run is offline: `fixture.json` holds recorded GitHub responses, so no
 * token and no network are needed. Delete the `fixture` option and pass a
 * `token` to read the live API instead.
 */
import { VERSION } from "@sifr-dev/loom";
import {
  collectSite,
  createFixtureTransport,
  siteDigest,
  type SiteProject,
} from "@sifr-dev/loom/browser";
import recorded from "../fixture.json";

const config = {
  schema: "loom/config@1",
  repos: ["Ada/portfolio", "Ada/notes"],
  releases: 2,
  includeLatestCommit: true,
  collect: { readme: true, readmeExcerptChars: 160 },
};

const transport = createFixtureTransport(recorded);
const record = await collectSite(config, {
  fixture: { transport, baseUrl: recorded.baseUrl },
});

const projects: readonly SiteProject[] = record.projects;
const digest = siteDigest(record);

function row(project: SiteProject): string {
  const release = project.release?.tag ?? "no release";
  const head = project.head ? `${project.head.shortSha}  ${project.head.message}` : "no commit";
  return [
    project.id.padEnd(16),
    `${project.stars} stars`.padStart(9),
    release.padEnd(12),
    head,
  ].join(" ");
}

function excerpt(project: SiteProject): string | null {
  const text = project.readme?.excerpt?.replace(/\s+/gu, " ").trim();
  return text && text.length > 0 ? text.slice(0, 96) : null;
}

console.log(`portfolio-sync ${VERSION}`);
console.log(`${projects.length} projects, complete=${record.complete}, snapshot ${record.snapshot}`);
for (const project of projects) {
  console.log(row(project));
  const readme = excerpt(project);
  if (readme) console.log(`  README ${project.readme?.path}: ${readme}`);
}
console.log(`site record ${JSON.stringify(record).length} bytes, digest ${digest}`);

const archived = projects.filter((project) => project.archived);
console.log(
  `cards to render: ${projects.length - archived.length} active, ${archived.length} archived, ` +
    `${projects.filter((project) => project.head !== null).length} with a latest commit`,
);
