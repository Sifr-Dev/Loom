import { resolve } from "node:path";

import { booleanFlag, numberFlag, stringFlag, type FlagValue } from "../args.ts";
import { loadConfig, type LoomConfig } from "../config.ts";
import { configError, describeError, isLoomError, LoomError } from "../errors.ts";
import { SnapshotStore } from "../store.ts";
import type { Logger } from "../pipeline.ts";
import { createLogger, parseLogFormat } from "../log.ts";

export type CliContext = {
  cwd: string;
  env: Record<string, string | undefined>;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
};

export const defaultContext = (): CliContext => ({
  cwd: process.cwd(),
  env: process.env,
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
});

export function out(ctx: CliContext, line = ""): void {
  ctx.stdout(line);
}

export function err(ctx: CliContext, line: string): void {
  ctx.stderr(line);
}

export function flag(flags: Record<string, FlagValue>, name: string): string | null {
  return stringFlag(flags, name);
}

export function isSet(flags: Record<string, FlagValue>, name: string): boolean {
  return booleanFlag(flags, name);
}

export function number(flags: Record<string, FlagValue>, name: string): number | null {
  return numberFlag(flags, name);
}

export function loggerFor(ctx: CliContext, flags: Record<string, FlagValue>): Logger | undefined {
  if (isSet(flags, "quiet")) return undefined;
  const format = parseLogFormat(flag(flags, "log-format"));
  return createLogger({ format, write: (line) => ctx.stderr(line) });
}

export async function configFrom(
  ctx: CliContext,
  flags: Record<string, FlagValue>,
): Promise<{ config: LoomConfig; path: string | null }> {
  const explicit = flag(flags, "config");
  const candidate = explicit ?? "loom.config.json";
  const path = resolve(ctx.cwd, candidate);
  if (await Bun.file(path).exists()) {
    return { config: await loadConfig(path), path };
  }
  if (explicit === null) {
    return { config: await loadConfig(null), path: null };
  }
  throw configError(`config file not found: ${path}`, { path });
}

export async function storeFrom(
  ctx: CliContext,
  flags: Record<string, FlagValue>,
  config: LoomConfig,
  options: { create?: boolean } = {},
): Promise<SnapshotStore> {
  const root = resolve(ctx.cwd, flag(flags, "store") ?? config.store);
  return SnapshotStore.open(root, options);
}

export function fixtureFrom(ctx: CliContext, flags: Record<string, FlagValue>): string | null {
  const value = flag(flags, "fixture");
  return value === null ? null : resolve(ctx.cwd, value);
}

export function tokenFrom(ctx: CliContext, flags: Record<string, FlagValue>): string | null {
  const name = flag(flags, "token-env") ?? "GITHUB_TOKEN";
  const token = ctx.env[name];
  return token && token.length > 0 ? token : null;
}

/** Print a failure once, in text or JSON, and return the process exit code. */
export function reportFailure(ctx: CliContext, error: unknown, json: boolean): number {
  const failure = describeError(error);
  if (json) {
    out(ctx, JSON.stringify({ ok: false, ...failure }));
  } else {
    err(ctx, `loom: ${failure.code}: ${failure.message}`);
    if (failure.hint) err(ctx, `  hint: ${failure.hint}`);
  }
  return isLoomError(error) ? error.exitCode : 1;
}

export function asLoomError(error: unknown): LoomError {
  if (isLoomError(error)) return error;
  return new LoomError("github_error", error instanceof Error ? error.message : String(error));
}
