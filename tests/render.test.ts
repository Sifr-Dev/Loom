import { afterEach, describe, expect, test } from "bun:test";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { runCli } from "../src/cli.ts";
import { EXIT } from "../src/errors.ts";
import {
  formatCount,
  formatDate,
  LOOM_STYLES,
  LOOM_TABS_SCRIPT,
  renderGridPage,
  renderProjectGrid,
  renderProjectPage,
  renderProjectWindow,
  renderShowcaseDeck,
  renderShowcaseSlide,
} from "../src/render/index.ts";
import type { SiteProject } from "../src/site.ts";
import { LoomProjectGridElement, LoomProjectWindowElement } from "../src/widgets/index.ts";
import { captureContext, tempDir } from "./helpers.ts";

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop() as string, { recursive: true, force: true });
});

function project(overrides: Partial<SiteProject> = {}): SiteProject {
  return {
    id: "sifr-dev/stele",
    slug: "stele",
    owner: "Sifr-Dev",
    name: "Stele",
    fullName: "Sifr-Dev/Stele",
    description: "Documentation as code",
    homepage: "https://example.com/stele",
    topics: ["docs", "markdown"],
    language: "TypeScript",
    languages: [
      { name: "TypeScript", bytes: 7500 },
      { name: "CSS", bytes: 2500 },
    ],
    license: "MIT",
    stars: 12345,
    forks: 42,
    watchers: 7,
    openIssues: 3,
    archived: false,
    fork: false,
    defaultBranch: "main",
    htmlUrl: "https://github.com/Sifr-Dev/Stele",
    createdAt: "2025-01-02T03:04:05Z",
    updatedAt: "2026-01-01T00:00:00Z",
    pushedAt: "2026-01-01T00:00:00Z",
    release: {
      tag: "v1.2.0",
      name: "Release",
      publishedAt: "2026-01-03T00:00:00Z",
      prerelease: false,
      url: "https://github.com/Sifr-Dev/Stele/releases/tag/v1.2.0",
    },
    releases: [],
    head: null,
    readme: {
      path: "README.md",
      sha: "a".repeat(40),
      size: 120,
      htmlUrl: "https://github.com/Sifr-Dev/Stele/blob/main/README.md",
      downloadUrl: null,
      excerpt: "Build checked docs.",
      markdown: "# Stele\n\nBuild **checked** docs.\n",
      summary: "Build checked docs.",
    },
    recentCommits: [
      {
        sha: "b".repeat(40),
        shortSha: "b".repeat(12),
        message: "feat: window data\n\nbody ignored",
        author: "Mohamed Salahy",
        date: "2026-12-01T10:00:00Z",
        url: "https://github.com/Sifr-Dev/Stele/commit/" + "b".repeat(40),
      },
    ],
    latestMergedPullRequests: [
      { number: 42, title: "feat: window data", mergedAt: "2026-12-01T09:00:00Z", url: "https://github.com/Sifr-Dev/Stele/pull/42" },
    ],
    openPullRequestCount: 2,
    ci: {
      workflow: "CI",
      runId: 9,
      status: "completed",
      conclusion: "success",
      branch: "main",
      sha: "b".repeat(40),
      shortSha: "b".repeat(12),
      url: "https://github.com/Sifr-Dev/Stele/actions/runs/9",
      updatedAt: "2026-12-01T11:00:00Z",
    },
    defaultBranchCiConclusion: "success",
    ...overrides,
  };
}

describe("render: formatting helpers", () => {
  test("formatCount is locale-free and deterministic", () => {
    expect(formatCount(0)).toBe("0");
    expect(formatCount(999)).toBe("999");
    expect(formatCount(1000)).toBe("1k");
    expect(formatCount(12345)).toBe("12.3k");
    expect(formatCount(123456)).toBe("123k");
    expect(formatCount(-5)).toBe("0");
  });

  test("formatDate keeps the ISO date part and rejects junk", () => {
    expect(formatDate("2026-12-01T10:00:00Z")).toBe("2026-12-01");
    expect(formatDate(null)).toBeNull();
    expect(formatDate("not a date")).toBeNull();
  });
});

describe("render: project window", () => {
  test("renders all four tabs, panels, stats, history, merge/CI, and the GitHub CTA", () => {
    const html = renderProjectWindow(project());
    for (const label of ["Overview", "README", "Git History", "Merge / CI"]) {
      expect(html).toContain(`>${label}</button>`);
    }
    expect(html).toContain('id="loom-sifr-dev-stele-overview"');
    expect(html).toContain('id="loom-sifr-dev-stele-readme"');
    expect(html).toContain('id="loom-sifr-dev-stele-history"');
    expect(html).toContain('id="loom-sifr-dev-stele-merge-ci"');
    expect(html).toContain("Build checked docs");
    expect(html).toContain("<strong>checked</strong>");
    expect(html).toContain("feat: window data");
    expect(html).toContain("Mohamed Salahy");
    expect(html).toContain("2026-12-01");
    expect(html).toContain("loom-badge-success");
    expect(html).toContain(">success<");
    expect(html).toContain("#42");
    expect(html).toContain("2 open pull requests");
    expect(html).toContain("12.3k");
    expect(html).toContain("TypeScript (7.5k)");
    expect(html).toContain('href="https://github.com/Sifr-Dev/Stele"');
    expect(html).toContain("Open on GitHub →");
    // Only the first panel is visible without scripting.
    expect(html).toContain('data-loom-panel="overview">');
    expect(html).toContain('data-loom-panel="readme" hidden>');
  });

  test("empty window data renders explicit empty states, never invented data", () => {
    const html = renderProjectWindow(
      project({
        readme: null,
        recentCommits: undefined,
        head: null,
        latestMergedPullRequests: undefined,
        openPullRequestCount: undefined,
        ci: null,
        defaultBranchCiConclusion: undefined,
        languages: [],
        topics: [],
        release: null,
      }),
    );
    expect(html).toContain("No README was collected");
    expect(html).toContain("No commit history was collected");
    expect(html).toContain("No merged pull requests were collected");
    expect(html).toContain("no runs");
  });

  test("escapes text and drops unsafe URL schemes", () => {
    const html = renderProjectWindow(
      project({
        description: '<script>alert(1)</script> & "quotes"',
        htmlUrl: "javascript:alert(1)",
        homepage: "javascript:alert(2)",
        readme: {
          path: "README.md",
          sha: "x",
          size: 1,
          htmlUrl: null,
          downloadUrl: null,
          excerpt: null,
          html: '<p onclick="evil()">ok<script>alert(3)</script><a href="javascript:x">link</a></p>',
        },
      }),
    );
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("onclick");
    expect(html).toContain("&lt;script&gt;");
  });

  test("is deterministic: same input, same bytes", () => {
    expect(renderProjectWindow(project())).toBe(renderProjectWindow(project()));
    expect(renderProjectGrid([project()])).toBe(renderProjectGrid([project()]));
  });
});

describe("render: grid, pages, slides", () => {
  test("grid renders cards in input order and honors linkForProject", () => {
    const a = project();
    const b = project({ id: "sifr-dev/loom", slug: "loom", name: "Loom", fullName: "Sifr-Dev/Loom" });
    const grid = renderProjectGrid([a, b], { linkForProject: (p) => `${p.slug}.html` });
    expect(grid).toContain('href="stele.html"');
    expect(grid).toContain('href="loom.html"');
    expect(grid.indexOf("Sifr-Dev/Stele")).toBeLessThan(grid.indexOf("Sifr-Dev/Loom"));
    expect(renderProjectGrid([])).toContain("No projects to display.");
  });

  test("unsafe linkForProject falls back to the GitHub URL", () => {
    const grid = renderProjectGrid([project()], { linkForProject: () => "//evil.example/x" });
    expect(grid).toContain('href="https://github.com/Sifr-Dev/Stele"');
    expect(grid).not.toContain("evil.example");
  });

  test("project page is a standalone document with inlined styles and tab script", () => {
    const page = renderProjectPage(project(), { title: "Portfolio", backHref: "index.html" });
    expect(page.startsWith("<!doctype html>")).toBe(true);
    expect(page).toContain("<title>Sifr-Dev/Stele · Portfolio</title>");
    expect(page).toContain(`<style>${LOOM_STYLES}</style>`);
    expect(page).toContain("loom-project-window");
    expect(page).toContain(LOOM_TABS_SCRIPT);
    expect(page).toContain("All projects");
    // The inline tab script must actually allow arrow-key navigation.
    expect(LOOM_TABS_SCRIPT).toContain('.indexOf(e.key)<0');
  });

  test("stylesheetHref replaces the inline style block", () => {
    const page = renderProjectPage(project(), { stylesheetHref: "/styles.css" });
    expect(page).toContain('<link rel="stylesheet" href="/styles.css">');
    expect(page).not.toContain(`<style>${LOOM_STYLES}</style>`);
  });

  test("grid page and showcase slide/deck carry the project highlights", () => {
    expect(renderGridPage([project()], { title: "Work" })).toContain("<title>Work</title>");
    const slide = renderShowcaseSlide(project());
    expect(slide).toContain("data-loom-slide");
    expect(slide).toContain("Latest release v1.2.0");
    expect(slide).toContain("Latest commit feat: window data");
    expect(slide).toContain("Recently merged #42");
    expect(slide).toContain("Open on GitHub →");
    const deck = renderShowcaseDeck([project(), project({ slug: "loom", fullName: "Sifr-Dev/Loom", id: "sifr-dev/loom" })]);
    expect(deck).toContain("<title>Showcase</title>");
    expect((deck.match(/<section class="loom-slide"/g) ?? []).length).toBe(2);
  });
});

describe("render: styles", () => {
  test("pins sifr-token-compatible custom properties for light and dark", () => {
    for (const token of [
      "--sifr-bg",
      "--sifr-surface",
      "--sifr-ink",
      "--sifr-ultramarine-text",
      "--sifr-verdigris-text",
      "--sifr-cinnabar-text",
      "--loom-bg",
      "--loom-ink",
    ]) {
      expect(LOOM_STYLES).toContain(token);
    }
    expect(LOOM_STYLES).toContain("@media (prefers-color-scheme:dark)");
    expect(LOOM_STYLES).toContain('[data-theme="dark"]');
    expect(LOOM_STYLES).toContain(".loom-project-grid");
    expect(LOOM_STYLES).toContain(".loom-project-window");
    expect(LOOM_STYLES).toContain(".loom-tab");
  });
});

describe("widgets: Custom Element classes over the render strings", () => {
  test("window element renders the project window string into innerHTML", () => {
    const el = new LoomProjectWindowElement() as unknown as {
      project: SiteProject | null;
      innerHTML: string;
      render(): void;
    };
    el.project = project();
    el.render();
    expect(el.innerHTML).toBe(renderProjectWindow(project()));
    expect(el.innerHTML).toContain("Open on GitHub →");
  });

  test("window element renders empty when no project is set", () => {
    const el = new LoomProjectWindowElement() as unknown as { innerHTML: string; render(): void };
    el.render();
    expect(el.innerHTML).toBe("");
  });

  test("grid element renders the project grid string into innerHTML", () => {
    const el = new LoomProjectGridElement() as unknown as {
      projects: SiteProject[];
      innerHTML: string;
      render(): void;
    };
    el.projects = [project()];
    el.render();
    expect(el.innerHTML).toBe(renderProjectGrid([project()]));
  });
});

describe("loom render CLI", () => {
  async function workspaceWithRecord(projects: unknown[]) {
    const dir = tempDir("loom-render-");
    dirs.push(dir);
    await writeFile(
      join(dir, "site.json"),
      JSON.stringify({ schema: "loom/site@1", snapshot: "sha256:abc", complete: true, projects, aliases: [], ownerAliases: [], errors: [] }),
      "utf8",
    );
    return dir;
  }

  function cli(cwd: string) {
    const captured = captureContext(cwd);
    return { ...captured, run: (argv: string[]) => runCli(argv, captured.ctx) };
  }

  test("grid mode writes index.html + styles.css", async () => {
    const dir = await workspaceWithRecord([project()]);
    const { run, stdout } = cli(dir);
    expect(await run(["render", "--input", "site.json", "--out", "./out", "--mode", "grid", "--json"])).toBe(EXIT.ok);
    const summary = JSON.parse(stdout[0] as string);
    expect(summary).toMatchObject({ ok: true, mode: "grid", projects: 1, files: 1 });
    const files = (await readdir(join(dir, "out"))).sort();
    expect(files).toEqual(["index.html", "styles.css"]);
    expect(await readFile(join(dir, "out", "styles.css"), "utf8")).toBe(LOOM_STYLES);
    expect(await readFile(join(dir, "out", "index.html"), "utf8")).toContain("loom-project-grid");
  });

  test("pages mode writes an index plus one page per project, linked by slug", async () => {
    const dir = await workspaceWithRecord([project()]);
    const { run } = cli(dir);
    expect(await run(["render", "--input", "site.json", "--out", "./site", "--mode", "pages"])).toBe(EXIT.ok);
    const files = (await readdir(join(dir, "site"))).sort();
    expect(files).toEqual(["index.html", "stele.html", "styles.css"]);
    expect(await readFile(join(dir, "site", "index.html"), "utf8")).toContain('href="stele.html"');
    expect(await readFile(join(dir, "site", "stele.html"), "utf8")).toContain("loom-project-window");
  });

  test("slides mode writes a showcase deck", async () => {
    const dir = await workspaceWithRecord([project()]);
    const { run } = cli(dir);
    expect(await run(["render", "--input", "site.json", "--out", "./deck", "--mode", "slides"])).toBe(EXIT.ok);
    const html = await readFile(join(dir, "deck", "index.html"), "utf8");
    expect(html).toContain("data-loom-slide");
    expect(html).toContain("Sifr-Dev/Stele");
  });

  test("rejects an unknown mode, a missing input, and a traversal slug", async () => {
    const dir = await workspaceWithRecord([project()]);
    const { run } = cli(dir);
    expect(await run(["render", "--input", "site.json", "--out", "./out", "--mode", "nope"])).toBe(EXIT.usage);

    const empty = tempDir("loom-render-empty-");
    dirs.push(empty);
    const emptyCli = cli(empty);
    expect(await emptyCli.run(["render", "--input", "site.json", "--out", "./out"])).toBe(EXIT.usage);

    const evil = await workspaceWithRecord([project({ slug: "../evil" })]);
    const evilCli = cli(evil);
    expect(await evilCli.run(["render", "--input", "site.json", "--out", "./out", "--mode", "pages"])).toBe(EXIT.usage);
    await expect(readdir(join(evil, "out"))).rejects.toThrow();
  });

  test("per-command help mentions the render options", async () => {
    const dir = tempDir("loom-render-help-");
    dirs.push(dir);
    const { run, text } = cli(dir);
    expect(await run(["render", "--help"])).toBe(EXIT.ok);
    expect(text()).toContain("--input");
    expect(text()).toContain("--mode");
  });
});
