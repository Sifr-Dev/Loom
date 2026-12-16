import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { parseConfig } from "../src/config.ts";
import { computeSnapshot as computeFromRecorded } from "../src/compute.ts";
import { createFixtureTransport } from "../src/github/fixture.ts";
import { computeSnapshot, runSync } from "../src/pipeline.ts";
import {
  extractHeadings,
  markdownToHtml,
  renderReadme,
  sanitizeHtml,
  summarizeMarkdown,
} from "../src/readme-render.ts";
import { buildSiteRecord } from "../src/site.ts";
import { SnapshotStore } from "../src/store.ts";
import { fixtureDir, readFixtureNamed, tempDir } from "./helpers.ts";
import { validate } from "./support/json-schema.ts";

const schema = JSON.parse(readFileSync(join(import.meta.dir, "..", "schema", "site@1.json"), "utf8")) as Record<
  string,
  unknown
>;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

function windowConfig(collect: Record<string, unknown> = {}) {
  return parseConfig({
    repos: ["Sifr-Dev/Stele"],
    releases: 2,
    collect: {
      readme: true,
      readmeRendered: true,
      commits: true,
      pullRequests: true,
      ...collect,
    },
  });
}

describe("readme rendering and sanitizing", () => {
  test("renders headings, lists, code, links, and images deterministically", () => {
    const html = markdownToHtml("# Title\n\nHello **world**, see [guide](docs/guide.md).\n\n- one\n- two\n\n```ts\nconst ok = 1 < 2;\n```\n", {
      linkBaseUrl: "https://github.com/A/B/blob/main/",
    });
    expect(html).toContain('<h1 id="title">Title</h1>');
    expect(html).toContain("<strong>world</strong>");
    expect(html).toContain('<a href="https://github.com/A/B/blob/main/docs/guide.md">guide</a>');
    expect(html).toContain("<li>one</li>");
    expect(html).toContain("1 &lt; 2");
  });

  test("sanitizer strips scripts, handlers, and unsafe schemes but keeps safe markup", () => {
    const dirty =
      '<p onclick="evil()">hi<script>alert(1)</script><a href="javascript:evil()">bad</a><a href="https://example.com">ok</a><img src=x onerror="evil()"><style>.x{}</style></p>';
    const clean = sanitizeHtml(dirty);
    expect(clean).toBe('<p>hi<a>bad</a><a href="https://example.com">ok</a><img src="x"></p>');
    expect(clean).not.toContain("script");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("onerror");
    expect(clean).not.toContain("javascript:");
  });

  test("raw HTML in markdown cannot smuggle a script into rendered output", () => {
    const rendered = renderReadme("# T\n\nText.\n\n<script>alert(1)</script>\n");
    expect(rendered.html).not.toContain("script");
    expect(rendered.headings).toEqual([{ level: 1, text: "T" }]);
    expect(rendered.summary).toBe("Text.");
  });

  test("headings and summary ignore fenced code", () => {
    const md = "# Real\n\n```\n# Not a heading\n```\n\nFirst **paragraph** here.\n";
    expect(extractHeadings(md)).toEqual([{ level: 1, text: "Real" }]);
    expect(summarizeMarkdown(md)).toBe("First paragraph here.");
  });
});

describe("github window collection (offline fixtures)", () => {
  test("collects rendered README, recent commits, and PR/CI signals", async () => {
    const computed = await computeSnapshot({ config: windowConfig(), fixtureDir: fixtureDir("github-window") });
    const repo = computed.snapshot.payload.repos[0];
    expect(repo?.readme?.markdown).toContain("# Stele");
    expect(repo?.readme?.html).toContain('<h1 id="stele">Stele</h1>');
    expect(repo?.readme?.html).toContain("https://github.com/Sifr-Dev/Stele/blob/main/docs/guide.md");
    expect(repo?.readme?.html).toContain("https://raw.githubusercontent.com/Sifr-Dev/Stele/main/assets/diagram.png");
    expect(repo?.readme?.html).not.toContain("<script");
    expect(repo?.readme?.headings).toEqual([
      { level: 1, text: "Stele" },
      { level: 2, text: "Install" },
    ]);
    expect(repo?.readme?.summary).toContain("checked static site");

    expect(repo?.recentCommits?.map((commit) => commit.sha)).toEqual(["a".repeat(40), "b".repeat(40), "c".repeat(40)]);
    expect(repo?.pullRequests?.openCount).toBe(2);
    expect(repo?.pullRequests?.latestMerged.map((pr) => pr.number)).toEqual([42, 40, 39]);
    expect(repo?.ci?.conclusion).toBe("success");

    const record = buildSiteRecord(computed.snapshot);
    const project = record.projects[0];
    expect(project?.recentCommits?.[0]).toEqual({
      sha: "a".repeat(40),
      shortSha: "a".repeat(12),
      message: "feat: window data",
      author: "Mohamed Salahy",
      date: "2026-12-01T10:00:00Z",
      url: `https://github.com/Sifr-Dev/Stele/commit/${"a".repeat(40)}`,
    });
    expect(project?.latestMergedPullRequests).toEqual([
      { number: 42, title: "feat: window data", mergedAt: "2026-12-01T09:00:00Z", url: "https://github.com/Sifr-Dev/Stele/pull/42" },
      { number: 40, title: "fix: ordering", mergedAt: "2026-11-30T09:00:00Z", url: "https://github.com/Sifr-Dev/Stele/pull/40" },
      { number: 39, title: "docs: windows", mergedAt: "2026-11-29T09:00:00Z", url: "https://github.com/Sifr-Dev/Stele/pull/39" },
    ]);
    expect(project?.openPullRequestCount).toBe(2);
    expect(project?.defaultBranchCiConclusion).toBe("success");
    expect(project?.readme?.summary).toBeTruthy();
    expect(validate(record, schema)).toEqual([]);
    expect(computed.stats.commits).toBe(3);
    expect(computed.stats.mergedPullRequests).toBe(3);
  });

  test("absent CI runs produce a null conclusion, never an invented one", async () => {
    const routes = structuredClone(readFixtureNamed("github-window"));
    delete routes.routes["GET /repos/Sifr-Dev/Stele/actions/runs?branch=main&per_page=1"];
    const transport = createFixtureTransport(routes);
    const computed = await computeFromRecorded({
      config: windowConfig(),
      fixture: { transport, baseUrl: "https://api.github.com" },
    });
    const project = buildSiteRecord(computed.snapshot).projects[0];
    expect(project?.ci).toBeNull();
    expect(project).toHaveProperty("defaultBranchCiConclusion", null);
  });

  test("defaults stay absent: no window fields without opt-in collection", async () => {
    const computed = await computeSnapshot({
      config: parseConfig({ repos: ["Sifr-Dev/Stele"], releases: 1 }),
      fixtureDir: fixtureDir("github"),
    });
    const project = buildSiteRecord(computed.snapshot).projects[0];
    expect(project).not.toHaveProperty("recentCommits");
    expect(project).not.toHaveProperty("latestMergedPullRequests");
    expect(project).not.toHaveProperty("openPullRequestCount");
    expect(project).not.toHaveProperty("defaultBranchCiConclusion");
    expect(parseConfig({}).collect.commitLimit).toBe(10);
    expect(parseConfig({}).collect.pullRequestLimit).toBe(5);
  });

  test("a second identical window poll is conditional and unchanged", async () => {
    const dir = tempDir("loom-window-");
    cleanups.push(async () => {
      await rm(dir, { recursive: true, force: true });
    });
    const store = await SnapshotStore.open(dir);
    const cfg = windowConfig();
    const first = await runSync({ config: cfg, store, fixtureDir: fixtureDir("github-window") });
    const second = await runSync({ config: cfg, store, fixtureDir: fixtureDir("github-window") });
    expect(first.status).toBe("created");
    expect(second.status).toBe("unchanged");
    expect(second.snapshot.id).toBe(first.snapshot.id);
    expect(second.notModified).toBe(second.requests);
    expect(second.notModified).toBeGreaterThan(0);
  });
});
