/**
 * Loom static site example, no framework and no build step.
 *
 * The import specifier is the package's browser entry. `index.html` maps it to
 * the built file with an import map, so the browser resolves it without a
 * bundler:
 *
 *   import { collectSite } from "@sifr-dev/loom/browser";
 *
 * The default run reads a recorded GitHub fixture from the same origin. Add
 * `?repo=owner/name` (repeatable) to read the live public API instead.
 */
import { collectSite, createFixtureTransport } from "@sifr-dev/loom/browser";

const CONFIG = {
  schema: "loom/config@1",
  repos: ["Sifr-Dev/Loom", "Sifr-Dev/Stele", "Sifr-Dev/Phantom"],
  releases: 3,
  includeLatestCommit: true,
};

const statusLine = document.querySelector("#status");
const projectList = document.querySelector("#projects");

/** Live mode replaces the fixture with the `?repo=` parameters. */
async function source() {
  const requested = new URLSearchParams(location.search).getAll("repo");
  if (requested.length > 0) {
    return {
      config: { ...CONFIG, repos: requested },
      options: {},
      label: `live GitHub API, ${requested.length} ${requested.length === 1 ? "repository" : "repositories"}`,
    };
  }

  const response = await fetch("./data/sifr-dev.fixture.json");
  if (!response.ok) throw new Error(`fixture request failed with HTTP ${response.status}`);
  const recorded = await response.json();
  return {
    config: CONFIG,
    options: { fixture: { transport: createFixtureTransport(recorded), baseUrl: recorded.baseUrl } },
    label: "recorded GitHub fixture",
  };
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function date(value) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

/** One card per `SiteProject`; every field below is a defined part of loom/site@1. */
function card(project) {
  const item = element("li", "project");
  if (project.archived) item.classList.add("archived");

  const title = element("h2");
  const link = element("a", null, project.fullName);
  link.href = project.htmlUrl;
  link.rel = "noreferrer";
  title.append(link);
  if (project.archived) title.append(element("span", "badge", "archived"));
  item.append(title);

  item.append(element("p", "description", project.description ?? "No description on GitHub."));

  const facts = element("dl", "facts");
  const fact = (term, value) => {
    facts.append(element("dt", null, term));
    facts.append(element("dd", null, value));
  };
  fact("stars", String(project.stars));
  fact("forks", String(project.forks));
  fact("open issues", String(project.openIssues));
  fact("language", project.language ?? "none detected");
  fact("license", project.license ?? "no licence file");
  fact("default branch", project.defaultBranch);
  item.append(facts);

  if (project.topics.length > 0) {
    const topics = element("ul", "topics");
    for (const topic of project.topics) topics.append(element("li", null, topic));
    item.append(topics);
  }

  if (project.release) {
    const published = date(project.release.publishedAt);
    const label = project.release.tag + (project.release.prerelease ? " (pre-release)" : "");
    item.append(element("p", "release", `latest release ${label}${published ? ` on ${published}` : ""}`));
  } else {
    item.append(element("p", "release muted", "no published release"));
  }

  if (project.head) {
    const committed = date(project.head.committedAt);
    const message = project.head.message.split("\n")[0];
    item.append(
      element(
        "p",
        "commit",
        `latest commit ${project.head.shortSha} ${message}${committed ? ` (${committed})` : ""}`,
      ),
    );
  } else {
    item.append(element("p", "commit muted", "no commit on the default branch"));
  }

  return item;
}

async function main() {
  const { config, options, label } = await source();
  const record = await collectSite(config, options);

  projectList.replaceChildren(...record.projects.map(card));

  const total = record.projects.length;
  const archived = record.projects.filter((project) => project.archived).length;
  statusLine.textContent =
    `${total} ${total === 1 ? "project" : "projects"}, ${archived} archived, complete=${record.complete}, ` +
    `snapshot ${record.snapshot.slice(0, 15)}… from ${label}`;
  statusLine.dataset.state = record.complete ? "ok" : "incomplete";

  if (!record.complete) {
    statusLine.textContent +=
      ". This record is incomplete: a configured repository failed and had no previous copy. Do not deploy it.";
  }
  if (record.errors.length > 0) {
    const errors = element("ul", "errors");
    for (const problem of record.errors) {
      errors.append(element("li", null, `${problem.repo}: ${problem.code} ${problem.message}`));
    }
    statusLine.after(errors);
  }
}

main().catch((error) => {
  statusLine.dataset.state = "error";
  statusLine.textContent = `Loom failed: ${error instanceof Error ? error.message : String(error)}`;
  console.error(error);
});
