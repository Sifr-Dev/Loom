/**
 * `@sifr-dev/loom` - public entry point.
 *
 * Import the framework class for embedded use, or the individual pieces when
 * you only need one layer (a GitHub client, the diff engine, the site module).
 * Nothing here reads the environment at import time.
 */
export {
  Loom,
  createLoom,
  createGitHubClient,
  SUPPORTED_CONFIG_SCHEMAS,
} from "./sdk.ts";
export type {
  LoomEvent,
  LoomListener,
  LoomOptions,
  LoomPlugin,
  LoomPluginContext,
  LoomSyncOptions,
  SiteExportOptions,
} from "./sdk.ts";

export {
  CONFIG_SCHEMA,
  DEFAULT_CONFIG,
  isRepoGlob,
  isRepoName,
  loadConfig,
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
export { FileCache, MemoryCache } from "./github/cache.ts";
export type { CacheEntry, ResponseCache } from "./github/cache.ts";
export { createFixtureTransport } from "./github/fixture.ts";
export type { FixtureFile, FixtureTransport } from "./github/fixture.ts";
export { discoverRepositories } from "./github/discovery.ts";
export type {
  DiscoveryOptions,
  DiscoveryResult,
  DiscoverySkipReason,
} from "./github/discovery.ts";

export { describeEvent, diffSnapshots, resolveRepoAlias } from "./diff.ts";
export type { DiffEvent, DiffEventKind, DiffOptions, DiffResult, DiffSummary } from "./diff.ts";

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

export { computeSnapshot, loadFixture, runSync } from "./pipeline.ts";
export type {
  ComputedSnapshot,
  Logger,
  RunSyncOptions,
  SourceOptions,
  SyncOutcome,
} from "./pipeline.ts";

export { SnapshotStore } from "./store.ts";
export type { Manifest, Outbox, PutResult, StoreLock, VerifyReport } from "./store.ts";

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
  ReleaseSnapshot,
  ReadmeSnapshot,
  RepoSnapshot,
  Snapshot,
  SnapshotError,
  SnapshotPayload,
  SnapshotSource,
  SnapshotStats,
  WorkflowSnapshot,
} from "./types.ts";

export { WebhookReceiver } from "./webhook/receiver.ts";
export type {
  WebhookDecision,
  WebhookInput,
  WebhookKind,
  WebhookReceiverOptions,
} from "./webhook/receiver.ts";
export { DeliveryLog } from "./webhook/delivery.ts";
export { signBody, verifySignature } from "./webhook/signature.ts";
export type { SignatureMode } from "./webhook/signature.ts";

export { createHandler } from "./serve-handler.ts";
export type { ServeHandler, ServeHandlerDeps } from "./serve-handler.ts";
export { SyncQueue } from "./queue.ts";
export type { QueueStats } from "./queue.ts";
export { Metrics } from "./metrics.ts";

export { VERSION } from "./version.ts";
