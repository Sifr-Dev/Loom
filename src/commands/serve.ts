import { EXIT, LoomError } from "../errors.ts";
import { runSync } from "../pipeline.ts";
import { createHandler } from "../serve-handler.ts";
import { DeliveryLog } from "../webhook/delivery.ts";
import { WebhookReceiver } from "../webhook/receiver.ts";
import type { FlagValue } from "../args.ts";
import {
  isSet,
  flag,
  configFrom,
  fixtureFrom,
  loggerFor,
  number,
  out,
  err,
  reportFailure,
  storeFrom,
  tokenFrom,
  type CliContext,
} from "./context.ts";

export const SERVE_FLAGS = {
  config: "string",
  store: "string",
  fixture: "string",
  "token-env": "string",
  port: "number",
  host: "string",
  "secret-env": "string",
  "poll-interval": "number",
  "queue-depth": "number",
  "shutdown-timeout": "number",
  quiet: "boolean",
  "log-format": "string",
  help: "boolean",
} as const;

export async function runServeCommand(ctx: CliContext, flags: Record<string, FlagValue>): Promise<number> {
  try {
    const { config } = await configFrom(ctx, flags);
    const store = await storeFrom(ctx, flags, config);
    const logger = loggerFor(ctx, flags);
    const secretEnv = flag(flags, "secret-env") ?? config.webhook.secretEnv;
    const secret = ctx.env[secretEnv];
    if (!secret || secret.length < 16) {
      throw new LoomError("secret_missing", `set ${secretEnv} to a webhook secret of at least 16 characters`, {
        variable: secretEnv,
      });
    }

    const pollInterval = number(flags, "poll-interval") ?? config.serve.pollIntervalSeconds;
    const queueDepth = number(flags, "queue-depth") ?? config.serve.queueDepth;
    const shutdownTimeout = number(flags, "shutdown-timeout") ?? config.serve.shutdownTimeoutSeconds;
    config.serve.pollIntervalSeconds = Math.max(0, pollInterval);
    config.serve.queueDepth = Math.max(1, queueDepth);
    config.serve.shutdownTimeoutSeconds = Math.max(1, shutdownTimeout);
    const opened = await DeliveryLog.openWithRecovery(store.webhookStatePath);
    if (opened.quarantined) {
      err(ctx, `loom serve: webhook state was corrupt; quarantined at ${opened.quarantined}`);
    }
    const deliveries = opened.log;
    const watched = new Set(config.repos.map((repo) => repo.toLowerCase()));
    const receiver = new WebhookReceiver({
      secrets: [secret],
      deliveries,
      branches: config.branches,
      branchDiscovery: true,
      toleranceSeconds: config.webhook.toleranceSeconds,
      maxBodyBytes: config.webhook.maxBodyBytes,
      repoAllowed: (repo) => watched.size === 0 || watched.has(repo.toLowerCase()),
      ...(logger ? { logger } : {}),
    });

    const fixture = fixtureFrom(ctx, flags);
    const token = tokenFrom(ctx, flags);
    const baseSyncOptions = {
      config,
      store,
      fixtureDir: fixture,
      token,
      dispatch: true,
      allowMissingTriggers: true,
      lock: true,
      env: ctx.env,
      ...(logger ? { logger } : {}),
    };

    const runQueuedSync = async () => {
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(new Error("sync deadline exceeded")),
        config.serve.syncTimeoutSeconds * 1000,
      );
      try {
        return await runSync({ ...baseSyncOptions, signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
    };

    const handler = createHandler({
      receiver,
      config,
      store,
      onSync: runQueuedSync,
      onPoll: runQueuedSync,
      ...(logger ? { logger } : {}),
    });

    const port = number(flags, "port") ?? 8787;
    const hostname = flag(flags, "host") ?? "127.0.0.1";
    const server = Bun.serve({ port, hostname, fetch: handler });

    out(ctx, `loom serve: listening on http://${server.hostname}:${server.port}`);
    out(ctx, `loom serve: webhook path ${config.webhook.path}, secret from ${secretEnv}`);
    out(
      ctx,
      `loom serve: ${config.repos.length} watched repositories, ${config.triggers.length} triggers, queue depth ${config.serve.queueDepth}`,
    );
    if (config.serve.pollIntervalSeconds > 0) {
      out(ctx, `loom serve: reconciling by poll every ${config.serve.pollIntervalSeconds}s`);
    }

    await new Promise<void>((resolve) => {
      let shuttingDown = false;
      const shutdown = (signal: string): void => {
        if (shuttingDown) return;
        shuttingDown = true;
        out(ctx, `loom serve: ${signal} received, draining ${handler.queue.stats.depth} queued job(s)`);
        handler.close();
        void handler
          .drain(config.serve.shutdownTimeoutSeconds * 1000)
          .then(({ drained, stats }) => {
            if (!drained) {
              err(ctx, `loom serve: drain deadline reached with ${stats.depth} job(s) queued`);
            }
            // Stop accepting connections only after accepted work settles.
            server.stop(drained);
            out(ctx, `loom serve: stopped (${stats.completed} completed, ${stats.failed} failed)`);
            resolve();
          })
          .catch((error: unknown) => {
            err(ctx, `loom serve: shutdown failed: ${(error as Error).message}`);
            server.stop(false);
            resolve();
          });
      };
      process.once("SIGTERM", () => shutdown("SIGTERM"));
      process.once("SIGINT", () => shutdown("SIGINT"));
    });

    return EXIT.ok;
  } catch (error) {
    return reportFailure(ctx, error, isSet(flags, "json"));
  }
}
