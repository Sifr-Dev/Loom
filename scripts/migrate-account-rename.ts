#!/usr/bin/env bun
/**
 * Dry-run-by-default account-rename text scanner.
 *
 *   bun scripts/migrate-account-rename.ts --from OldLogin --to NewLogin --root ~/Workspaces
 *   bun scripts/migrate-account-rename.ts --from OldLogin --to NewLogin --root ~/Workspaces --apply
 *
 * It only rewrites plain-text files under `--root`; it never touches `.git`,
 * dependency/build directories, lockfiles, binaries, or files over 1 MiB. It
 * does not rename a GitHub account, change git remotes, or replace images —
 * see docs/MIGRATION-ACCOUNT-RENAME.md for the human checklist.
 *
 * This file is a template. It is intentionally NOT executed by CI or by Loom.
 */
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

type Options = { from: string; to: string; root: string; apply: boolean; ignoreCase: boolean };

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".cache",
  ".loom",
  "coverage",
  "vendor",
  "target",
]);

const SKIP_FILES = new Set(["bun.lock", "bun.lockb", "package-lock.json", "yarn.lock", "pnpm-lock.yaml"]);
const MAX_BYTES = 1_048_576;

function parse(argv: string[]): Options {
  const values = new Map<string, string>();
  let apply = false;
  let ignoreCase = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;
    if (arg === "--apply") apply = true;
    else if (arg === "--ignore-case") ignoreCase = true;
    else if (arg.startsWith("--")) {
      const next = argv[i + 1];
      if (next === undefined) throw new Error(`${arg} requires a value`);
      values.set(arg.slice(2), next);
      i += 1;
    } else throw new Error(`unexpected argument: ${arg}`);
  }
  const from = values.get("from") ?? "";
  const to = values.get("to") ?? "";
  const root = resolve(values.get("root") ?? process.cwd());
  if (!from || !to) throw new Error("--from and --to are required");
  if (from.toLowerCase() === to.toLowerCase()) throw new Error("--from and --to must differ");
  if (root === "/") throw new Error("refusing --root /");
  return { from, to, root, apply, ignoreCase };
}

function isBinary(buffer: Uint8Array): boolean {
  const limit = Math.min(buffer.length, 8000);
  for (let i = 0; i < limit; i += 1) if (buffer[i] === 0) return true;
  return false;
}

function count(haystack: string, needle: string, ignoreCase: boolean): number {
  const source = ignoreCase ? haystack.toLowerCase() : haystack;
  const target = ignoreCase ? needle.toLowerCase() : needle;
  let total = 0;
  let at = source.indexOf(target);
  while (at !== -1) {
    total += 1;
    at = source.indexOf(target, at + target.length);
  }
  return total;
}

async function main(): Promise<void> {
  const options = parse(process.argv.slice(2));
  const pattern = options.ignoreCase ? new RegExp(options.from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi") : new RegExp(options.from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g");

  let files = 0;
  let hits = 0;
  const matches: { path: string; count: number }[] = [];

  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(path);
        continue;
      }
      if (!entry.isFile() || SKIP_FILES.has(entry.name)) continue;
      const info = await stat(path).catch(() => null);
      if (!info || info.size === 0 || info.size > MAX_BYTES) continue;
      const buffer = await readFile(path).catch(() => null);
      if (!buffer || isBinary(buffer)) continue;
      const text = buffer.toString("utf8");
      const found = count(text, options.from, options.ignoreCase);
      if (found === 0) continue;
      files += 1;
      hits += found;
      matches.push({ path, count: found });
      if (options.apply) await writeFile(path, text.replace(pattern, options.to), "utf8");
    }
  }

  const mode = options.apply ? "APPLY" : "DRY-RUN";
  console.log(`# ${mode}: ${options.from} -> ${options.to} under ${options.root}`);
  await walk(options.root);
  for (const match of matches) console.log(`${match.count}\t${match.path}`);
  console.log(`# ${matches.length} file(s), ${hits} occurrence(s)`);
  if (!options.apply && matches.length > 0) {
    console.log("# re-run with --apply after reviewing this list");
  }
  if (options.apply) console.log("# review the diff in each repository before committing");
}

main().catch((error: unknown) => {
  console.error(`migrate-account-rename: ${(error as Error).message}`);
  process.exit(2);
});
