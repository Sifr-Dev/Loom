#!/usr/bin/env bun
import { COMMON_FLAGS, parseArgs, type FlagSpec } from "./args.ts";
import { EXIT, LoomError, usageError } from "./errors.ts";
import { defaultContext, err, out, reportFailure, type CliContext } from "./commands/context.ts";
import { SYNC_FLAGS, runSyncCommand } from "./commands/sync.ts";
import { WATCH_FLAGS, runWatchCommand } from "./commands/watch.ts";
import { SERVE_FLAGS, runServeCommand } from "./commands/serve.ts";
import { DIFF_FLAGS, runDiffCommand } from "./commands/diff.ts";
import { VERIFY_FLAGS, runVerifyCommand } from "./commands/verify.ts";
import { SNAPSHOT_FLAGS, runSnapshotCommand } from "./commands/snapshot.ts";
import { EXPORT_FLAGS, runExportCommand } from "./commands/export.ts";
import { DOCTOR_FLAGS, runDoctorCommand } from "./commands/doctor.ts";
import { MIGRATE_FLAGS, runMigrateCommand } from "./commands/migrate.ts";
import { RENDER_FLAGS, runRenderCommand } from "./commands/render.ts";
import { VERSION } from "./version.ts";

export { VERSION };

type Command = {
  summary: string;
  spec: FlagSpec;
  run: (ctx: CliContext, flags: Record<string, string | number | boolean>) => Promise<number>;
};

export const COMMANDS: Record<string, Command> = {
  sync: {
    summary: "Fetch public GitHub state and commit only when it changed",
    spec: SYNC_FLAGS,
    run: runSyncCommand,
  },
  watch: {
    summary: "Poll the source and sync when state changes",
    spec: WATCH_FLAGS,
    run: runWatchCommand,
  },
  serve: {
    summary: "Receive signed GitHub webhooks and sync on deploy-relevant events",
    spec: SERVE_FLAGS,
    run: runServeCommand,
  },
  diff: {
    summary: "Compare two snapshots and print added, updated, removed, renamed",
    spec: DIFF_FLAGS,
    run: runDiffCommand,
  },
  export: {
    summary: "Emit the deterministic site-consumer record from a snapshot",
    spec: EXPORT_FLAGS,
    run: runExportCommand,
  },
  verify: {
    summary: "Re-hash every blob, re-check the manifest, scan for secrets",
    spec: VERIFY_FLAGS,
    run: runVerifyCommand,
  },
  snapshot: {
    summary: "Read the source and print or write a snapshot without committing",
    spec: SNAPSHOT_FLAGS,
    run: runSnapshotCommand,
  },
  doctor: {
    summary: "Check config, store, cache, secrets, and trigger readiness offline",
    spec: DOCTOR_FLAGS,
    run: runDoctorCommand,
  },
  migrate: {
    summary: "Upgrade an on-disk store to the current schema",
    spec: MIGRATE_FLAGS,
    run: runMigrateCommand,
  },
  render: {
    summary: "Render a site record to self-contained static HTML",
    spec: RENDER_FLAGS,
    run: runRenderCommand,
  },
};

function usage(): string {
  const lines = [
    "loom - public repository synchronization engine",
    "",
    "Usage:",
    "  loom <command> [options]",
    "",
    "Commands:",
  ];
  for (const [name, command] of Object.entries(COMMANDS)) {
    lines.push(`  ${name.padEnd(9)} ${command.summary}`);
  }
  lines.push(
    "",
    "Global:",
    "  --help, -h       Show help (per command when one is given)",
    "  --version, -v    Print the version",
    "",
    "Exit codes:",
    "  0 ok   1 failure   2 usage   3 verify failed   4 non-public repo   5 unauthorized   6 partial   7 unchanged   8 busy",
    "",
    "Examples:",
    "  loom sync                          # uses loom.config.json",
    "  loom sync --fixture fixtures/github --store .loom-demo",
    "  loom diff --from HEAD --to remote",
    "  loom export --out site.json        # deterministic site-consumer record",
    "  loom verify --store .loom",
    "  loom render --input site.json --out ./out --mode pages",
    "  loom doctor --fix                  # offline diagnosis, quarantines bad cache",
  );
  return lines.join("\n");
}

function commandUsage(name: string): string {
  const command = COMMANDS[name];
  if (!command) return usage();
  const lines = [`loom ${name} - ${command.summary}`, "", "Options:"];
  for (const [flag, kind] of Object.entries(command.spec)) {
    const value = kind === "boolean" ? "" : ` <${kind}>`;
    lines.push(`  --${flag}${value}`);
  }
  lines.push("  --help, -h");
  return lines.join("\n");
}

/** The command, when present, is always the first token. */
function findCommand(argv: readonly string[]): string | null {
  const first = argv[0];
  if (first === undefined || first.startsWith("-")) return null;
  return first;
}

export async function runCli(argv: readonly string[], overrides: Partial<CliContext> = {}): Promise<number> {
  const ctx: CliContext = { ...defaultContext(), ...overrides };

  if (argv.length === 0) {
    out(ctx, usage());
    return EXIT.ok;
  }

  const commandName = findCommand(argv);
  const command = commandName !== null ? COMMANDS[commandName] : undefined;

  let parsed;
  try {
    parsed = parseArgs(argv, { ...COMMON_FLAGS, ...(command?.spec ?? {}) });
  } catch (error) {
    return reportFailure(ctx, error, argv.includes("--json"));
  }

  if (parsed.flags["version"] === true) {
    out(ctx, `loom ${VERSION}`);
    return EXIT.ok;
  }

  if (parsed.flags["help"] === true) {
    out(ctx, commandName && command ? commandUsage(commandName) : usage());
    return EXIT.ok;
  }

  if (commandName === null) {
    out(ctx, usage());
    return EXIT.ok;
  }

  if (!command) {
    return reportFailure(ctx, usageError(`unknown command: ${commandName}`), argv.includes("--json"));
  }

  if (parsed.positionals.length > 0) {
    return reportFailure(
      ctx,
      usageError(`unexpected argument: ${parsed.positionals[0]}`, { command: commandName }),
      argv.includes("--json"),
    );
  }

  try {
    return await command.run(ctx, parsed.flags);
  } catch (error) {
    if (error instanceof LoomError) return reportFailure(ctx, error, argv.includes("--json"));
    err(ctx, `loom: ${(error as Error).message}`);
    return EXIT.failure;
  }
}

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2));
  process.exit(code);
}
