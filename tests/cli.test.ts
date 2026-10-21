import { afterEach, describe, expect, test } from "bun:test";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { runCli } from "../src/cli.ts";
import { EXIT } from "../src/errors.ts";
import { FIXTURE_DIR, captureContext, tempDir } from "./helpers.ts";
import { VERSION } from "../src/version.ts";

const dirs: string[] = [];

afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop() as string, { recursive: true, force: true });
});

async function workspace(): Promise<string> {
  const dir = tempDir("loom-cli-");
  dirs.push(dir);
  await writeFile(
    join(dir, "loom.config.json"),
    JSON.stringify({
      schema: "loom/config@1",
      repos: ["Sifr-Dev/Stele", "Sifr-Dev/Loom"],
      releases: 3,
      store: ".loom",
    }),
    "utf8",
  );
  return dir;
}

function cli(cwd: string) {
  const captured = captureContext(cwd);
  return { ...captured, run: (argv: string[]) => runCli(argv, captured.ctx) };
}

describe("cli surface", () => {
  test("prints usage with no arguments", async () => {
    const { run, text } = cli(await workspace());
    expect(await run([])).toBe(EXIT.ok);
    expect(text()).toContain("loom - public repository synchronization engine");
    expect(text()).toContain("loom <command> [options]");
  });

  test("prints the version", async () => {
    const { run, text } = cli(await workspace());
    expect(await run(["--version"])).toBe(EXIT.ok);
    expect(text()).toContain(`loom ${VERSION}`);
  });

  test("per-command help lists its options", async () => {
    const { run, text } = cli(await workspace());
    expect(await run(["sync", "--help"])).toBe(EXIT.ok);
    expect(text()).toContain("--fixture");
    expect(text()).toContain("--dry-run");
  });

  test("an unknown command is a usage error", async () => {
    const { run, stderr } = cli(await workspace());
    expect(await run(["deploy"])).toBe(EXIT.usage);
    expect(stderr.join("\n")).toContain("unknown command: deploy");
  });

  test("an unknown flag is a usage error", async () => {
    const { run, stderr } = cli(await workspace());
    expect(await run(["sync", "--nope"])).toBe(EXIT.usage);
    expect(stderr.join("\n")).toContain("unknown flag --nope");
  });

  test("an unexpected positional is a usage error", async () => {
    const { run, stderr } = cli(await workspace());
    expect(await run(["verify", "extra"])).toBe(EXIT.usage);
    expect(stderr.join("\n")).toContain("unexpected argument: extra");
  });

  test("an invalid repository name is a guard violation", async () => {
    const dir = await workspace();
    await writeFile(join(dir, "loom.config.json"), JSON.stringify({ repos: ["not-a-repo"] }), "utf8");
    const { run } = cli(dir);
    expect(await run(["sync", "--fixture", FIXTURE_DIR])).toBe(EXIT.guardViolation);
  });
});

describe("sync, diff, verify", () => {
  test("sync creates a snapshot, then reports it unchanged", async () => {
    const dir = await workspace();
    const { run, stdout } = cli(dir);

    expect(await run(["sync", "--fixture", FIXTURE_DIR, "--json"])).toBe(EXIT.ok);
    const first = JSON.parse(stdout[0] as string);
    expect(first.status).toBe("created");
    expect(first.summary.added).toBeGreaterThan(0);

    expect(await run(["sync", "--fixture", FIXTURE_DIR, "--json"])).toBe(EXIT.ok);
    const second = JSON.parse(stdout[1] as string);
    expect(second.status).toBe("unchanged");
    expect(second.snapshot).toBe(first.snapshot);
  });

  test("dry run writes nothing", async () => {
    const dir = await workspace();
    const { run } = cli(dir);
    expect(await run(["sync", "--fixture", FIXTURE_DIR, "--dry-run", "--store", "dry"])).toBe(EXIT.ok);
    await expect(readdir(join(dir, "dry"))).rejects.toThrow();
  });

  test("verify passes on a synced store", async () => {
    const dir = await workspace();
    const { run, text } = cli(dir);
    await run(["sync", "--fixture", FIXTURE_DIR]);
    expect(await run(["verify"])).toBe(EXIT.ok);
    expect(text()).toContain("loom verify: ok");
  });

  test("verify fails and reports the broken check after tampering", async () => {
    const dir = await workspace();
    const { run, text } = cli(dir);
    await run(["sync", "--fixture", FIXTURE_DIR, "--store", "store"]);

    const objects = join(dir, "store", "objects");
    const [prefix] = await readdir(objects);
    const [name] = await readdir(join(objects, prefix as string));
    const path = join(objects, prefix as string, name as string);
    const original = await readFile(path, "utf8");
    await writeFile(path, original.replace('"stars":41', '"stars":9999'), "utf8");

    expect(await run(["verify", "--store", "store"])).toBe(EXIT.verifyFailed);
    expect(text()).toContain("FAIL");
  });

  test("diff on an unchanged store exits 7", async () => {
    const dir = await workspace();
    const { run, text } = cli(dir);
    await run(["sync", "--fixture", FIXTURE_DIR]);
    expect(await run(["diff", "--fixture", FIXTURE_DIR])).toBe(EXIT.unchanged);
    expect(text()).toContain("0 events");
  });

  test("diff reports changes as JSON", async () => {
    const dir = await workspace();
    const { run, stdout } = cli(dir);
    await run(["sync", "--fixture", FIXTURE_DIR]);
    expect(await run(["diff", "--fixture", FIXTURE_DIR, "--from", "none", "--to", "remote", "--json"])).toBe(EXIT.ok);
    const diff = JSON.parse(stdout[stdout.length - 1] as string);
    expect(diff.summary.added).toBeGreaterThan(0);
    expect(diff.from).toBeNull();
  });

  test("snapshot prints the payload without committing", async () => {
    const dir = await workspace();
    const { run, stdout } = cli(dir);
    expect(await run(["snapshot", "--fixture", FIXTURE_DIR, "--json"])).toBe(EXIT.ok);
    const payload = JSON.parse(stdout[0] as string);
    expect(payload.schema).toBe("loom/snapshot@1");
    expect(payload.repos).toHaveLength(2);
  });

  test("snapshot --out writes pretty JSON", async () => {
    const dir = await workspace();
    const { run } = cli(dir);
    expect(await run(["snapshot", "--fixture", FIXTURE_DIR, "--out", "state.json"])).toBe(EXIT.ok);
    const written = JSON.parse(await readFile(join(dir, "state.json"), "utf8"));
    expect(written.schema).toBe("loom/snapshot@1");
  });
});
