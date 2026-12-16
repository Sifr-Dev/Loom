/**
 * `@sifr-dev/loom/render` - zero-dependency SSR string renderers.
 *
 * Every function takes plain `loom/site@1` data (`SiteProject`) and returns an
 * HTML string. The same input always returns the same bytes: no clocks, no
 * locale formatting, no randomness. A site can render at build time on the
 * server, ship the strings to the page, or hand them to the custom elements
 * in `@sifr-dev/loom/widgets`, which reuse these exact functions.
 */
import { isSafeUrl, markdownToHtml, sanitizeHtml } from "../readme-render.ts";
import type { SiteProject } from "../site.ts";
import { LOOM_STYLES } from "./styles.ts";

export { LOOM_STYLES } from "./styles.ts";

export type RenderOptions = {
  /** Page `<title>` base, e.g. a site name. */
  title?: string;
  /** Document language. Defaults to `en`. */
  lang?: string;
  /** When set, pages link this stylesheet instead of inlining `LOOM_STYLES`. */
  stylesheetHref?: string;
  /** Link target for a project card; defaults to the GitHub URL. */
  linkForProject?: (project: SiteProject) => string | null;
  /** "Back" link shown at the top of a project page. */
  backHref?: string;
};

export const LOOM_TABS_SCRIPT = `<script>(function(){function activate(btn){var root=btn.closest(".loom-project-window");if(!root)return;var name=btn.getAttribute("data-loom-tab");root.querySelectorAll("[data-loom-tab]").forEach(function(b){var on=b===btn;b.setAttribute("aria-selected",on?"true":"false");b.tabIndex=on?0:-1;});root.querySelectorAll("[data-loom-panel]").forEach(function(p){p.hidden=p.getAttribute("data-loom-panel")!==name;});}document.addEventListener("click",function(e){var t=e.target&&e.target.closest?e.target.closest("[data-loom-tab]"):null;if(t)activate(t);});document.addEventListener("keydown",function(e){var t=e.target&&e.target.closest?e.target.closest("[data-loom-tab]"):null;if(!t||["ArrowRight","ArrowLeft","Home","End"].indexOf(e.key)<0)return;var tabs=Array.prototype.slice.call(t.closest(".loom-project-window").querySelectorAll("[data-loom-tab]"));var i=tabs.indexOf(t);var n=e.key==="Home"?0:e.key==="End"?tabs.length-1:e.key==="ArrowRight"?(i+1)%tabs.length:(i-1+tabs.length)%tabs.length;activate(tabs[n]);tabs[n].focus();e.preventDefault();});})();</script>`;

export const LOOM_SLIDES_SCRIPT = `<script>(function(){var slides=Array.prototype.slice.call(document.querySelectorAll("[data-loom-slide]"));var i=0;function go(n){i=Math.max(0,Math.min(slides.length-1,n));if(slides[i])slides[i].scrollIntoView({behavior:"smooth",block:"start"});}document.addEventListener("keydown",function(e){if(e.key==="ArrowRight"||e.key===" "||e.key==="PageDown")go(i+1);else if(e.key==="ArrowLeft"||e.key==="PageUp")go(i-1);else if(e.key==="Home")go(0);else if(e.key==="End")go(slides.length-1);});})();</script>`;

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(value: string): string {
  return escapeText(value).replace(/"/g, "&quot;");
}

function safeHref(url: string | null | undefined): string | null {
  if (url === null || url === undefined || url.length === 0) return null;
  return isSafeUrl(url) ? url : null;
}

/** `12345` -> `12.3k`; locale-free and deterministic. */
export function formatCount(value: number): string {
  if (!Number.isFinite(value) || value < 1000) return String(Math.max(0, Math.floor(value)));
  const thousands = value / 1000;
  return `${thousands >= 100 ? Math.round(thousands) : thousands.toFixed(1).replace(/\.0$/, "")}k`;
}

/** ISO timestamp -> `YYYY-MM-DD` (the date part GitHub sent), or `null`. */
export function formatDate(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const match = /^\d{4}-\d{2}-\d{2}/.exec(value);
  return match ? match[0] : null;
}

function firstLine(value: string): string {
  return value.split("\n")[0]?.trim() ?? "";
}

function projectPrefix(project: SiteProject): string {
  return `loom-${project.id.replace(/[^A-Za-z0-9]+/g, "-")}`;
}

function anchor(url: string | null, label: string, className?: string): string {
  const href = safeHref(url);
  const cls = className ? ` class="${className}"` : "";
  const text = escapeText(label);
  return href === null ? text : `<a${cls} href="${escapeAttr(href)}">${text}</a>`;
}

function chips(labels: string[]): string {
  if (labels.length === 0) return "";
  return `<div class="loom-chip-row">${labels.map((label) => `<span class="loom-chip">${escapeText(label)}</span>`).join("")}</div>`;
}

function stat(label: string, value: string): string {
  return `<div class="loom-stat"><dt>${escapeText(label)}</dt><dd>${escapeText(value)}</dd></div>`;
}

function languageBar(project: SiteProject): string {
  const total = project.languages.reduce((sum, language) => sum + language.bytes, 0);
  if (total <= 0 || project.languages.length === 0) return "";
  const palette = ["#2346F5", "#008484", "#F59E0B", "#DC3522", "#7C3AED", "#0E7490", "#65A30D", "#DB2777"];
  const segments = project.languages
    .map((language, index) => {
      const pct = ((language.bytes / total) * 100).toFixed(2);
      return `<span style="width:${pct}%;background:${palette[index % palette.length]}"></span>`;
    })
    .join("");
  const list = project.languages
    .map((language) => `<li>${escapeText(language.name)} (${escapeText(formatCount(language.bytes))})</li>`)
    .join("");
  return `<div class="loom-lang-bar" aria-hidden="true">${segments}</div><ul class="loom-lang-list">${list}</ul>`;
}

function readmePanel(project: SiteProject): string {
  const readme = project.readme;
  if (!readme) return `<p class="loom-empty">No README was collected for this project.</p>`;
  if (readme.html) return `<div class="loom-readme">${sanitizeHtml(readme.html)}</div>`;
  if (readme.markdown) return `<div class="loom-readme">${markdownToHtml(readme.markdown)}</div>`;
  if (readme.excerpt) return `<div class="loom-readme"><p>${escapeText(readme.excerpt)}</p></div>`;
  return `<p class="loom-empty">This README has no readable content.</p>`;
}

type HistoryItem = { message: string; author: string | null; date: string | null; shortSha: string; url: string };

function historyItems(project: SiteProject): HistoryItem[] {
  if (project.recentCommits && project.recentCommits.length > 0) {
    return project.recentCommits.map((commit) => ({
      message: commit.message,
      author: commit.author,
      date: commit.date,
      shortSha: commit.shortSha,
      url: commit.url,
    }));
  }
  if (project.head) {
    return [
      {
        message: project.head.message,
        author: project.head.author,
        date: project.head.committedAt,
        shortSha: project.head.shortSha,
        url: project.head.url,
      },
    ];
  }
  return [];
}

function historyPanel(project: SiteProject): string {
  const items = historyItems(project);
  if (items.length === 0) return `<p class="loom-empty">No commit history was collected for this project.</p>`;
  const rows = items
    .map((item) => {
      const meta = [
        item.author ? escapeText(item.author) : null,
        formatDate(item.date),
        `<code>${escapeText(item.shortSha)}</code>`,
      ]
        .filter((part) => part !== null)
        .join(" · ");
      return `<li><span class="loom-item-title">${anchor(item.url, firstLine(item.message))}</span><br><span class="loom-item-meta">${meta}</span></li>`;
    })
    .join("");
  return `<ul class="loom-commit-list">${rows}</ul>`;
}

function conclusionBadge(conclusion: string | null): string {
  if (conclusion === null) return `<span class="loom-badge">no runs</span>`;
  const token = /^[A-Za-z0-9_-]+$/.test(conclusion) ? conclusion : "unknown";
  return `<span class="loom-badge loom-badge-${token}">${escapeText(conclusion)}</span>`;
}

function mergePanel(project: SiteProject): string {
  const conclusion = project.defaultBranchCiConclusion ?? project.ci?.conclusion ?? null;
  const ci = project.ci ?? null;
  const ciParts: string[] = [`<h3>CI on ${escapeText(project.defaultBranch)}</h3>`];
  if (ci) {
    const meta = [
      ci.workflow ? `Workflow ${escapeText(ci.workflow)}` : null,
      ci.shortSha ? `<code>${escapeText(ci.shortSha)}</code>` : null,
      formatDate(ci.updatedAt),
    ]
      .filter((part) => part !== null)
      .join(" · ");
    ciParts.push(
      `<p>${conclusionBadge(conclusion)} ${meta}${ci.url ? ` · ${anchor(ci.url, "View run")}` : ""}</p>`,
    );
  } else {
    ciParts.push(`<p>${conclusionBadge(conclusion)} No CI runs on the default branch were recorded.</p>`);
  }
  if (project.openPullRequestCount !== undefined) {
    ciParts.push(`<p>${escapeText(formatCount(project.openPullRequestCount))} open pull request${project.openPullRequestCount === 1 ? "" : "s"}</p>`);
  }
  ciParts.push("<h3>Recently merged</h3>");
  const merged = project.latestMergedPullRequests ?? [];
  if (merged.length === 0) {
    ciParts.push(`<p class="loom-empty">No merged pull requests were collected.</p>`);
  } else {
    const rows = merged
      .map((pr) => {
        const meta = [formatDate(pr.mergedAt), `#${pr.number}`].filter((part) => part !== null).join(" · ");
        return `<li><span class="loom-item-title">${anchor(pr.url, pr.title)}</span><br><span class="loom-item-meta">${escapeText(meta)}</span></li>`;
      })
      .join("");
    ciParts.push(`<ul class="loom-pr-list">${rows}</ul>`);
  }
  return ciParts.join("\n");
}

function overviewPanel(project: SiteProject): string {
  const summary = project.readme?.summary ?? project.description ?? "";
  const parts: string[] = [];
  if (summary.length > 0) parts.push(`<p class="loom-window-desc">${escapeText(summary)}</p>`);
  const stats = [
    stat("Stars", formatCount(project.stars)),
    stat("Forks", formatCount(project.forks)),
    stat("Watchers", formatCount(project.watchers)),
    stat("Open issues", formatCount(project.openIssues)),
  ];
  if (project.openPullRequestCount !== undefined) {
    stats.push(stat("Open PRs", formatCount(project.openPullRequestCount)));
  }
  parts.push(`<dl class="loom-stats">${stats.join("")}</dl>`);
  const languages = languageBar(project);
  if (languages.length > 0) parts.push(languages);
  if (project.topics.length > 0) parts.push(chips(project.topics));
  if (project.release) {
    const when = formatDate(project.release.publishedAt);
    parts.push(
      `<p>Latest release ${anchor(project.release.url, project.release.tag)}${when ? ` · ${when}` : ""}</p>`,
    );
  }
  const facts = [
    `Default branch <code>${escapeText(project.defaultBranch)}</code>`,
    project.license ? `License ${escapeText(project.license)}` : null,
    formatDate(project.createdAt) ? `Created ${formatDate(project.createdAt)}` : null,
  ].filter((fact) => fact !== null);
  if (facts.length > 0) parts.push(`<p class="loom-item-meta">${facts.join(" · ")}</p>`);
  return parts.join("\n");
}

function ctaRow(project: SiteProject): string {
  const actions = [anchor(project.htmlUrl, "Open on GitHub →", "loom-button")];
  const homepage = safeHref(project.homepage);
  if (homepage !== null) actions.push(anchor(homepage, "Homepage", "loom-button loom-button-ghost"));
  if (project.release?.url) actions.push(anchor(project.release.url, "Latest release", "loom-button loom-button-ghost"));
  return `<div class="loom-cta">${actions.join("")}</div>`;
}

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "readme", label: "README" },
  { id: "history", label: "Git History" },
  { id: "merge-ci", label: "Merge / CI" },
] as const;

function tabPanels(project: SiteProject): string {
  const prefix = projectPrefix(project);
  const bodies: Record<string, string> = {
    overview: overviewPanel(project),
    readme: readmePanel(project),
    history: historyPanel(project),
    "merge-ci": mergePanel(project),
  };
  return TABS.map((tab, index) => {
    const hidden = index === 0 ? "" : " hidden";
    return `<section class="loom-panel" role="tabpanel" id="${prefix}-${tab.id}" aria-labelledby="${prefix}-tab-${tab.id}" data-loom-panel="${tab.id}"${hidden}>${bodies[tab.id]}</section>`;
  }).join("\n");
}

function tabBar(project: SiteProject): string {
  const prefix = projectPrefix(project);
  const buttons = TABS.map((tab, index) => {
    const selected = index === 0 ? "true" : "false";
    const tabindex = index === 0 ? "0" : "-1";
    return `<button type="button" class="loom-tab" role="tab" id="${prefix}-tab-${tab.id}" aria-selected="${selected}" aria-controls="${prefix}-${tab.id}" tabindex="${tabindex}" data-loom-tab="${tab.id}">${tab.label}</button>`;
  }).join("");
  return `<div class="loom-tabs" role="tablist" aria-label="${escapeAttr(project.fullName)} sections">${buttons}</div>`;
}

/**
 * One project as a tabbed window: Overview / README / Git History / Merge-CI,
 * plus a call-to-action row. All four panels are in the string; the first is
 * visible and the rest carry `hidden` until tab scripting (inline page
 * script or the `loom-project-window` element) activates them.
 */
export function renderProjectWindow(project: SiteProject): string {
  const headerChips = chips(
    [
      project.language ?? "",
      project.license ? `License ${project.license}` : "",
      `${formatCount(project.stars)} stars`,
      `${formatCount(project.forks)} forks`,
    ].filter((label) => label.length > 0),
  );
  return [
    `<section class="loom-project-window" data-project-id="${escapeAttr(project.id)}">`,
    `<header class="loom-window-header"><h2>${anchor(project.htmlUrl, project.fullName)}</h2>${
      project.description ? `<p class="loom-window-desc">${escapeText(project.description)}</p>` : ""
    }${headerChips}</header>`,
    tabBar(project),
    tabPanels(project),
    ctaRow(project),
    "</section>",
  ].join("\n");
}

function projectCard(project: SiteProject, options: RenderOptions): string {
  const href = safeHref(options.linkForProject?.(project) ?? null) ?? safeHref(project.htmlUrl);
  const title = href === null ? escapeText(project.fullName) : `<a href="${escapeAttr(href)}">${escapeText(project.fullName)}</a>`;
  const summary = project.description ?? project.readme?.summary ?? "";
  const chipsRow = chips(
    [project.language ?? "", project.release ? project.release.tag : ""].filter((label) => label.length > 0),
  );
  const conclusion = project.defaultBranchCiConclusion ?? project.ci?.conclusion ?? null;
  const meta = [
    `${formatCount(project.stars)} stars`,
    `${formatCount(project.forks)} forks`,
    conclusion ? `CI ${conclusion}` : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
  return [
    `<article class="loom-project-card" data-project-id="${escapeAttr(project.id)}">`,
    `<h3>${title}</h3>`,
    summary.length > 0 ? `<p>${escapeText(summary)}</p>` : "",
    chipsRow,
    `<p class="loom-item-meta">${escapeText(meta)}</p>`,
    "</article>",
  ]
    .filter((part) => part.length > 0)
    .join("\n");
}

/** A responsive grid of project cards, in the order projects were given. */
export function renderProjectGrid(projects: readonly SiteProject[], options: RenderOptions = {}): string {
  if (projects.length === 0) return `<p class="loom-empty">No projects to display.</p>`;
  return `<div class="loom-project-grid">${projects.map((project) => projectCard(project, options)).join("\n")}</div>`;
}

function documentPage(title: string, body: string, options: RenderOptions, script: string): string {
  const lang = escapeAttr(options.lang ?? "en");
  const headStyle = options.stylesheetHref
    ? `<link rel="stylesheet" href="${escapeAttr(options.stylesheetHref)}">`
    : `<style>${LOOM_STYLES}</style>`;
  return [
    "<!doctype html>",
    `<html lang="${lang}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeText(title)}</title>`,
    headStyle,
    "</head>",
    '<body class="loom-page">',
    `<main class="loom-wrap">${body}</main>`,
    script,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

function backLink(options: RenderOptions): string {
  const href = safeHref(options.backHref ?? null);
  return href === null ? "" : `<p><a href="${escapeAttr(href)}">&larr; All projects</a></p>\n`;
}

/** A full standalone HTML page for one project (tabbed window + styles + tab script). */
export function renderProjectPage(project: SiteProject, options: RenderOptions = {}): string {
  const title = `${project.fullName} · ${options.title ?? "Loom"}`;
  const body = `${backLink(options)}${renderProjectWindow(project)}`;
  return documentPage(title, body, options, LOOM_TABS_SCRIPT);
}

/** A full standalone HTML page showing the project grid (the site index). */
export function renderGridPage(projects: readonly SiteProject[], options: RenderOptions = {}): string {
  const title = options.title ?? "Projects";
  const heading = `<h1>${escapeText(title)}</h1>\n`;
  return documentPage(title, `${heading}${renderProjectGrid(projects, options)}`, options, "");
}

/**
 * One showcase slide: a full-height presentation section for a project with
 * its headline numbers, latest release/commit/PR, CI badge, and CTA row.
 */
export function renderShowcaseSlide(project: SiteProject, options: RenderOptions = {}): string {
  void options;
  const summary = project.readme?.summary ?? project.description ?? "";
  const highlights: string[] = [];
  if (project.release) highlights.push(`Latest release ${project.release.tag}`);
  const latestCommit = project.recentCommits?.[0] ?? null;
  if (latestCommit) highlights.push(`Latest commit ${firstLine(latestCommit.message)}`);
  const latestPr = project.latestMergedPullRequests?.[0] ?? null;
  if (latestPr) highlights.push(`Recently merged #${latestPr.number}: ${latestPr.title}`);
  const conclusion = project.defaultBranchCiConclusion ?? project.ci?.conclusion ?? null;
  const chipsRow = chips(
    [
      project.language ?? "",
      `${formatCount(project.stars)} stars`,
      `${formatCount(project.forks)} forks`,
      project.openPullRequestCount !== undefined ? `${formatCount(project.openPullRequestCount)} open PRs` : "",
    ].filter((label) => label.length > 0),
  );
  return [
    `<section class="loom-slide" data-loom-slide data-project-id="${escapeAttr(project.id)}">`,
    `<p class="loom-item-meta">${escapeText(project.owner)} · ${escapeText(project.defaultBranch)} ${conclusion ? `· CI ${escapeText(conclusion)}` : ""}</p>`,
    `<h2>${anchor(project.htmlUrl, project.fullName)}</h2>`,
    summary.length > 0 ? `<p class="loom-window-desc">${escapeText(summary)}</p>` : "",
    chipsRow,
    highlights.length > 0
      ? `<ul class="loom-pr-list">${highlights.map((line) => `<li>${escapeText(line)}</li>`).join("")}</ul>`
      : "",
    ctaRow(project),
    "</section>",
  ]
    .filter((part) => part.length > 0)
    .join("\n");
}

/** A full standalone deck: one slide per project, arrow-key navigation. */
export function renderShowcaseDeck(projects: readonly SiteProject[], options: RenderOptions = {}): string {
  const title = options.title ?? "Showcase";
  const body =
    projects.length === 0
      ? `<p class="loom-empty">No projects to display.</p>`
      : projects.map((project) => renderShowcaseSlide(project, options)).join("\n");
  return documentPage(title, body, options, LOOM_SLIDES_SCRIPT);
}
