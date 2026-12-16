/**
 * `@sifr-dev/loom/browser` - the environment-free half of the SDK.
 *
 * Everything reachable from this module works with nothing but `fetch`,
 * `TextEncoder`, `atob`, and standard JavaScript: no `node:` builtins, no
 * filesystem, no Bun global. A website can read public GitHub state and derive
 * the `loom/site@1` record in the page, a worker, or a serverless function.
 *
 *   import { collectSite } from "@sifr-dev/loom/browser";
 *   const record = await collectSite({ repos: ["Sifr-Dev/Loom"] });
 *   render(record.projects);
 *
 * Persistence (`SnapshotStore`), triggers, webhooks, and the CLI live in the
 * package root and need a Bun or Node runtime.
 */
import type { LoomConfig } from "./config.ts";
import { parseConfig } from "./config.ts";
import { computeSnapshot, ownerAliasesOf, type SourceOptions } from "./compute.ts";
import { buildSiteRecord, type SiteRecord } from "./site.ts";

export {
  CONFIG_SCHEMA,
  DEFAULT_CONFIG,
  isRepoGlob,
  isRepoName,
  parseConfig,
  repoGlobMatches,
  repoKey,
} from "./config.ts";
export type {
  CollectConfig,
  DiscoveryConfig,
  LoomConfig,
  ServeConfig,
  TriggerConfig,
  WatchConfig,
  WebhookConfig,
} from "./config.ts";

export { canonicalBytes, canonicalize, sortKeysDeep } from "./canonical.ts";
export type { JsonPrimitive, JsonValue } from "./canonical.ts";
export { DIGEST_PREFIX, digestHex, digestOf, isDigest, shortDigest } from "./digest.ts";
export { sha256Hex } from "./sha256.ts";
export { decodeBase64 } from "./base64.ts";

export { GitHubClient, nextLink, parseRateLimit } from "./github/client.ts";
export type {
  ClientStats,
  FetchLike,
  GetAllResult,
  GetOptions,
  GetResult,
  GitHubClientOptions,
  RateLimit,
} from "./github/client.ts";
export { MemoryCache } from "./github/memory-cache.ts";
export type { CacheEntry, ResponseCache } from "./github/memory-cache.ts";
export { createFixtureTransport } from "./github/fixture.ts";
export type { FixtureFile, FixtureTransport } from "./github/fixture.ts";
export { discoverRepositories } from "./github/discovery.ts";
export type { DiscoveryOptions, DiscoveryResult, DiscoverySkipReason } from "./github/discovery.ts";

export { buildSnapshot, normalizeSnapshot } from "./snapshot.ts";
export { describeEvent, diffSnapshots, resolveRepoAlias } from "./diff.ts";
export type { DiffEvent, DiffEventKind, DiffOptions, DiffResult, DiffSummary } from "./diff.ts";
export { computeSnapshot, ownerAliasesOf } from "./compute.ts";
export type { ComputedSnapshot, Logger, RecordedSource, SourceOptions } from "./compute.ts";

export {
  cleanMarkdown,
  extractHeadings,
  isSafeUrl,
  markdownToHtml,
  renderReadme,
  sanitizeHtml,
  summarizeMarkdown,
} from "./readme-render.ts";
export type { ReadmeHeading, ReadmeRenderOptions } from "./readme-render.ts";
export { buildSiteRecord, SITE_SCHEMA, siteDigest, siteProject } from "./site.ts";
export type {
  SiteBranch,
  SiteCi,
  SiteComment,
  SiteCommit,
  SiteHead,
  SiteProject,
  SitePullRequest,
  SiteReadme,
  SiteRecord,
  SiteRelease,
  SiteWorkflow,
} from "./site.ts";
export { renderSiteModule, siteModuleDigest } from "./site-module.ts";
export type { CuratedEntry, CuratedValue, SiteModuleOptions } from "./site-module.ts";

export { EXIT, LoomError } from "./errors.ts";
export type { ExitCode, LoomErrorCode } from "./errors.ts";
export { SNAPSHOT_SCHEMA, snapshotStats } from "./types.ts";
export type {
  BranchSnapshot,
  CiSnapshot,
  CommitCommentSnapshot,
  CommitSnapshot,
  HeadSnapshot,
  IssueCommentSnapshot,
  MergedPullRequestSnapshot,
  PullRequestSnapshot,
  ReadmeHeadingSnapshot,
  ReadmeSnapshot,
  ReleaseSnapshot,
  RepoSnapshot,
  Snapshot,
  SnapshotError,
  SnapshotPayload,
  SnapshotSource,
  SnapshotStats,
  WorkflowSnapshot,
} from "./types.ts";
export { VERSION } from "./version.ts";

export type CollectSiteOptions = Omit<SourceOptions, "config">;

/**
 * Read public GitHub state and return the `loom/site@1` record in one call.
 *
 * `config` may be a validated `LoomConfig` or a plain object such as the
 * contents of `loom.config.json`; a plain object is validated with the same
 * rules the CLI uses. Pass `fetch` to route through a proxy or a recorded
 * transport, and `token` to raise the anonymous rate limit.
 */
export async function collectSite(
  config: LoomConfig | Record<string, unknown>,
  options: CollectSiteOptions = {},
): Promise<SiteRecord> {
  const resolved = parseConfig(config);
  const computed = await computeSnapshot({ ...options, config: resolved });
  return buildSiteRecord(computed.snapshot, {
    aliases: resolved.aliases,
    ownerAliases: { ...resolved.ownerAliases, ...ownerAliasesOf(computed.snapshot) },
  });
}
