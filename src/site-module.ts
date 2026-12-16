/**
 * Typed website module generation.
 *
 * The JSON record (`loom/site@1`) is the stable wire format. This module turns
 * the same record into a self-describing TypeScript file so a site can import
 * `PROJECTS` directly and add optional curated enrichment keyed by project id.
 *
 * The output is deterministic: the same record always renders the same bytes,
 * so `loom export --check` can gate a redeploy on the generated module too.
 */
import { canonicalize } from "./canonical.ts";
import { byCodeUnit } from "./snapshot.ts";
import type { SiteProject, SiteRecord } from "./site.ts";

export type CuratedValue = string | number | boolean | null | string[];
export type CuratedEntry = Record<string, CuratedValue>;

export type SiteModuleOptions = {
  /**
   * Import specifier for the SDK types. Defaults to the published package.
   * Pass `"none"` (or `null`) to emit the types locally so the module needs no
   * `@sifr-dev/loom` install - the supported mode for a deployed site.
   */
  packageName?: string | null;
  /** Curated enrichment keyed by project id (case-insensitive). */
  curated?: Record<string, CuratedEntry>;
  /** Name of the generated module's banner source line. */
  generatedBy?: string;
};

const CURATED_FIELDS = [
  "tagline",
  "category",
  "maturity",
  "flagship",
  "morphology",
  "narrative",
  "capabilities",
  "benchmarks",
  "links",
] as const;

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort(byCodeUnit)) {
      out[key] = sorted((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function pretty(value: unknown): string {
  return JSON.stringify(sorted(value), null, 2);
}

function projectUnion(projects: readonly SiteProject[]): string {
  if (projects.length === 0) return "never";
  return projects.map((project) => JSON.stringify(project.id)).join(" | ");
}

/**
 * Local copies of the `loom/site@1` types, emitted when the module must not
 * depend on an installed SDK. Kept in lockstep with `src/site.ts` and guarded
 * by `tests/schema.test.ts` and the standalone typecheck test.
 */
function selfContainedTypes(): string[] {
  return [
    "export type SiteRelease = {",
    "  tag: string;",
    "  name: string | null;",
    "  publishedAt: string | null;",
    "  prerelease: boolean;",
    "  url: string | null;",
    "};",
    "",
    "export type SiteHead = {",
    "  sha: string;",
    "  shortSha: string;",
    "  message: string;",
    "  author: string | null;",
    "  committedAt: string | null;",
    "  url: string;",
    "};",
    "",
    "export type SiteReadme = {",
    "  path: string;",
    "  sha: string;",
    "  size: number;",
    "  htmlUrl: string | null;",
    "  downloadUrl: string | null;",
    "  excerpt: string | null;",
    "  markdown?: string;",
    "  html?: string;",
    "  headings?: { level: number; text: string }[];",
    "  summary?: string | null;",
    "};",
    "",
    "export type SiteCommit = {",
    "  sha: string;",
    "  shortSha: string;",
    "  message: string;",
    "  author: string | null;",
    "  date: string | null;",
    "  url: string;",
    "};",
    "",
    "export type SitePullRequest = {",
    "  number: number;",
    "  title: string;",
    "  mergedAt: string | null;",
    "  url: string | null;",
    "};",
    "",
    "export type SiteBranch = {",
    "  name: string;",
    "  sha: string;",
    "  shortSha: string;",
    "  protected: boolean;",
    "  default: boolean;",
    "};",
    "",
    "export type SiteComment = {",
    "  id: number | string;",
    "  body: string;",
    "  author: string | null;",
    "  createdAt: string | null;",
    "  url: string | null;",
    "};",
    "",
    "export type SiteWorkflow = {",
    "  id: number | string;",
    "  name: string;",
    "  path: string;",
    "  state: string;",
    "};",
    "",
    "export type SiteCi = {",
    "  workflow: string | null;",
    "  runId: number | string;",
    "  status: string | null;",
    "  conclusion: string | null;",
    "  branch: string | null;",
    "  sha: string | null;",
    "  shortSha: string | null;",
    "  url: string | null;",
    "  updatedAt: string | null;",
    "};",
    "",
    "export type SiteProject = {",
    "  id: string;",
    "  slug: string;",
    "  owner: string;",
    "  name: string;",
    "  fullName: string;",
    "  description: string | null;",
    "  homepage: string | null;",
    "  topics: string[];",
    "  language: string | null;",
    "  languages: { name: string; bytes: number }[];",
    "  license: string | null;",
    "  stars: number;",
    "  forks: number;",
    "  watchers: number;",
    "  openIssues: number;",
    "  archived: boolean;",
    "  fork: boolean;",
    "  defaultBranch: string;",
    "  htmlUrl: string;",
    "  createdAt: string | null;",
    "  updatedAt: string | null;",
    "  pushedAt: string | null;",
    "  release: SiteRelease | null;",
    "  releases: SiteRelease[];",
    "  head: SiteHead | null;",
    "  readme?: SiteReadme | null;",
    "  branches?: SiteBranch[];",
    "  commitComments?: SiteComment[];",
    "  issueComments?: SiteComment[];",
    "  workflows?: SiteWorkflow[];",
    "  ci?: SiteCi | null;",
    "  recentCommits?: SiteCommit[];",
    "  latestMergedPullRequests?: SitePullRequest[];",
    "  openPullRequestCount?: number;",
    "  defaultBranchCiConclusion?: string | null;",
    "};",
    "",
    "export type SiteRecord = {",
    '  schema: "loom/site@1";',
    "  snapshot: string;",
    "  complete: boolean;",
    "  projects: SiteProject[];",
    "  aliases: { from: string; to: string }[];",
    "  ownerAliases: { from: string; to: string }[];",
    "  errors: { repo: string; code: string; message: string; retained?: true }[];",
    "};",
  ];
}

/**
 * Render the typed module. `PROJECTS` carries generic discovered data only;
 * `CURATED` is optional, keyed by id, and never required for a project to
 * render. `enrich()` is the only merge the site needs.
 */
export function renderSiteModule(record: SiteRecord, options: SiteModuleOptions = {}): string {
  const requested = options.packageName;
  const selfContained =
    requested === null || requested === "" || requested === "none" || requested === "self-contained";
  const packageName = selfContained ? null : (requested ?? "@sifr-dev/loom");
  const curated = options.curated ?? {};
  const normalizedCurated: Record<string, CuratedEntry> = {};
  for (const [id, entry] of Object.entries(curated)) normalizedCurated[id.toLowerCase()] = entry;
  const curatedIds = Object.keys(normalizedCurated).sort(byCodeUnit);

  const curatedBlock = curatedIds.length === 0 ? "{}" : pretty(normalizedCurated);
  const union = projectUnion(record.projects);

  const lines: string[] = [];
  lines.push("/**");
  lines.push(" * AUTO-GENERATED by Loom - do not edit by hand.");
  lines.push(` * Source snapshot: ${record.schema} ${record.snapshot}`);
  lines.push(
    selfContained
      ? " * Regenerate: loom export --format ts --package none --out <this file>"
      : " * Regenerate: loom export --format ts --out <this file>",
  );
  lines.push(` * Generated by: ${options.generatedBy ?? "loom export"}`);
  lines.push(" */");
  if (packageName !== null) {
    lines.push(`import type { SiteProject } from ${JSON.stringify(packageName)};`);
  } else {
    lines.push(...selfContainedTypes());
  }
  lines.push("");
  lines.push(`export const SNAPSHOT = ${JSON.stringify(record.snapshot)};`);
  lines.push(`export const COMPLETE = ${record.complete ? "true" : "false"};`);
  lines.push("");
  lines.push("export type ProjectId = " + union + ";");
  lines.push("");
  lines.push("/** Curated fields a site may overlay; every one is optional. */");
  lines.push("export type CuratedProject = {");
  for (const field of CURATED_FIELDS) {
    const type = field === "flagship" ? "boolean" : field === "capabilities" || field === "benchmarks" || field === "links" ? "string[]" : "string";
    lines.push(`  ${field}?: ${type};`);
  }
  lines.push("  [key: string]: unknown;");
  lines.push("};");
  lines.push("");
  lines.push("/** Generic discovered records, sorted by stable project id. */");
  lines.push(`export const PROJECTS: readonly SiteProject[] = ${pretty(record.projects)};`);
  lines.push("");
  lines.push("/** Optional enrichment owned by the site, keyed by project id. */");
  lines.push(`export const CURATED: Partial<Record<ProjectId, CuratedProject>> = ${curatedBlock};`);
  lines.push("");
  lines.push("export type EnrichedProject = SiteProject & { curated?: CuratedProject };");
  lines.push("");
  lines.push("export function enrich(curated: Partial<Record<ProjectId, CuratedProject>> = CURATED): EnrichedProject[] {");
  lines.push("  return PROJECTS.map((project) => {");
  lines.push("    const extra = curated[project.id as ProjectId];");
  lines.push("    return extra ? { ...project, curated: extra } : { ...project };");
  lines.push("  });");
  lines.push("}");
  lines.push("");
  lines.push("export const ALIASES = " + pretty(record.aliases) + ";");
  lines.push("export const OWNER_ALIASES = " + pretty(record.ownerAliases) + ";");
  lines.push("export const ERRORS = " + pretty(record.errors) + ";");
  lines.push("");
  lines.push("export default PROJECTS;");
  lines.push("");
  return lines.join("\n");
}

/** Stable content address helper for tests and cache keys. */
export function siteModuleDigest(record: SiteRecord, options: SiteModuleOptions = {}): string {
  return canonicalize(renderSiteModule(record, options));
}
