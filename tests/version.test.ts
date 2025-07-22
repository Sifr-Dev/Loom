import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { VERSION } from "../src/version.ts";
import { VERSION as CLI_VERSION, COMMANDS } from "../src/cli.ts";
import { parseConfig } from "../src/config.ts";

const ROOT = join(import.meta.dir, "..");

describe("packaging", () => {
  test("package.json, src/version.ts, and the CLI agree", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string; bin: Record<string, string> };
    expect(pkg.version).toBe(VERSION);
    expect(CLI_VERSION).toBe(VERSION);
    expect(pkg.bin["loom"]).toBe("./dist/cli.js");
  });

  test("every documented command exists", () => {
    for (const name of ["sync", "watch", "serve", "export", "diff", "verify", "snapshot", "doctor", "migrate"]) {
      expect(COMMANDS[name]).toBeDefined();
    }
  });

  test("serve defaults are safe and bounded", () => {
    const config = parseConfig({});
    expect(config.serve.queueDepth).toBeGreaterThan(0);
    expect(config.serve.pollIntervalSeconds).toBe(0);
    expect(config.serve.shutdownTimeoutSeconds).toBeGreaterThan(0);
  });
});
