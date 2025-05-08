import { EXIT, LoomError } from "../errors.ts";
import { runSync } from "../pipeline.ts";
import { createHandler } from "../serve-handler.ts";
import { DeliveryLog } from "../webhook/delivery.ts";
import { WebhookReceiver } from "../webhook/receiver.ts";
import type { FlagValue } from "../args.ts";
import { isSet, flag, configFrom, fixtureFrom, loggerFor, number, out, reportFailure, storeFrom, tokenFrom, type CliContext } from "./context.ts";

export const SERVE_FLAGS = {
  config: "string",
  store: "string",
  fixture: "string",
  "token-env": "string",
  port: "number",
  host: "string",
  "secret-env": "string",
  quiet: "boolean",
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

    const deliveries = await DeliveryLog.open(store.webhookStatePath);
    const watched = new Set(config.repos.map((repo) => repo.toLowerCase()));
    const receiver = new WebhookReceiver({
      secrets: [secret],
      deliveries,
      branches: config.branches,
      toleranceSeconds: config.webhook.toleranceSeconds,
      maxBodyBytes: config.webhook.maxBodyBytes,
      repoAllowed: (repo) => watched.size === 0 || watched.has(repo.toLowerCase()),
      ...(logger ? { logger } : {}),
    });

    const fixture = fixtureFrom(ctx, flags);
    const token = tokenFrom(ctx, flags);
    const handler = createHandler({
      receiver,
      config,
      store,
      onSync: async () =>
        runSync({
          config,
          store,
          fixtureDir: fixture,
          token,
          dispatch: true,
          env: ctx.env,
          ...(logger ? { logger } : {}),
        }),
      ...(logger ? { logger } : {}),
    });

    const port = number(flags, "port") ?? 8787;
    const hostname = flag(flags, "host") ?? "127.0.0.1";
    const server = Bun.serve({ port, hostname, fetch: handler });

    out(ctx, `loom serve: listening on http://${server.hostname}:${server.port}`);
    out(ctx, `loom serve: webhook path ${config.webhook.path}, secret from ${secretEnv}`);
    out(ctx, `loom serve: ${config.repos.length} watched repositories, ${config.triggers.length} triggers`);

    // Bun keeps the process alive while the server is bound.
    if (isSet(flags, "quiet")) server.unref();
    return EXIT.ok;
  } catch (error) {
    return reportFailure(ctx, error, isSet(flags, "json"));
  }
}
