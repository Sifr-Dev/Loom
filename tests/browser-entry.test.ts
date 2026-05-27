import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import {
  buildSiteRecord,
  collectSite,
  computeSnapshot,
  createFixtureTransport,
  parseConfig,
  renderSiteModule,
  siteDigest,
  VERSION,
} from "../src/browser.ts";
import { readFixtureNamed, tempDir } from "./helpers.ts";

const srcRoot = join(import.meta.dir, "..", "src");
const browserEntry = join(srcRoot, "browser.ts");

function recordedFixture(name: string) {
  const routes = readFixtureNamed(name);
  const transport = createFixtureTransport(routes);
  return { transport, baseUrl: typeof routes.baseUrl === "string" ? routes.baseUrl : "https://api.github.com" };
}

/** Every relative module reachable from an entry point, following static imports. */
function moduleGraph(entry: string): string[] {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/(?:from|import)\s+"([^"]+)"/g)) {
      const specifier = match[1] as string;
      if (!specifier.startsWith(".")) continue;
      queue.push(resolve(dirname(file), specifier));
    }
  }
  return [...seen].sort();
}

describe("browser entry: a site can read public state without a runtime dependency", () => {
  test("exports the typed record, the client, and the collectors", () => {
    expect(VERSION).toBe("0.3.0");
    expect(typeof collectSite).toBe("function");
    expect(typeof computeSnapshot).toBe("function");
    expect(typeof siteDigest).toBe("function");
    expect(typeof renderSiteModule).toBe("function");
  });

  test("collectSite from a recorded source produces the same record as a stored sync", async () => {
    const config = parseConfig({ repos: ["Sifr-Dev/Stele", "Sifr-Dev/Loom"], releases: 3 });
    const record = await collectSite(config, { fixture: recordedFixture("github") });

    expect(record.schema).toBe("loom/site@1");
    expect(record.complete).toBe(true);
    expect(record.projects.map((project) => project.id)).toEqual(["sifr-dev/loom", "sifr-dev/stele"]);
    expect(record.snapshot).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(record.errors).toEqual([]);

    const stele = record.projects.find((project) => project.id === "sifr-dev/stele");
    expect(stele?.head?.sha).toBeTruthy();
    expect(stele?.release?.tag).toBe("v0.3.0-rc.1");
    expect(stele?.releases.map((release) => release.tag)).toEqual([
      "v0.3.0-rc.1",
      "v0.2.0",
      "v0.1.0",
    ]);
  });

  test("two independent reads of the same state share one content address", async () => {
    const config = parseConfig({ repos: ["Sifr-Dev/Stele", "Sifr-Dev/Loom"], releases: 3 });
    const first = await collectSite(config, { fixture: recordedFixture("github") });
    const second = await collectSite(config, { fixture: recordedFixture("github") });
    expect(siteDigest(first)).toBe(siteDigest(second));

    const computed = await computeSnapshot({ config, fixture: recordedFixture("github") });
    expect(siteDigest(buildSiteRecord(computed.snapshot))).toBe(siteDigest(first));
  });

  test("a plain config object is validated with the CLI rules", async () => {
    const record = await collectSite(
      { schema: "loom/config@1", repos: ["Sifr-Dev/Loom"], releases: 1 },
      { fixture: recordedFixture("github") },
    );
    expect(record.projects.map((project) => project.id)).toEqual(["sifr-dev/loom"]);

    await expect(
      collectSite({ schema: "loom/config@2", repos: ["Sifr-Dev/Loom"] }, { fixture: recordedFixture("github") }),
    ).rejects.toThrow(/config\.schema/);
  });

  test("README excerpts are decoded without a Buffer global", async () => {
    const config = parseConfig({
      repos: ["Sifr-Dev/Stele"],
      releases: 1,
      collect: { readme: true, readmeExcerptChars: 200 },
    });
    const record = await collectSite(config, { fixture: recordedFixture("github-rich") });
    const project = record.projects[0];
    expect(project?.readme?.path).toBe("README.md");
    expect(project?.readme?.excerpt?.length).toBeGreaterThan(0);
    expect(project?.readme?.excerpt).not.toContain("\u0000");
  });
});

describe("browser entry: no environment-specific API in its module graph", () => {
  test("the reachable graph imports no node: builtin and uses no Bun or Buffer global", () => {
    const files = moduleGraph(browserEntry);
    expect(files.length).toBeGreaterThan(10);
    const violations: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      const relative = file.slice(srcRoot.length + 1);
      if (/\bfrom\s+"node:/.test(source)) violations.push(`${relative}: imports a node: builtin`);
      if (/\bBun\./.test(source)) violations.push(`${relative}: reads a Bun global`);
      if (/\bBuffer\./.test(source)) violations.push(`${relative}: reads a Buffer global`);
      if (/\bprocess\./.test(source)) violations.push(`${relative}: reads a process global`);
    }
    expect(violations).toEqual([]);
  });

  test("the browser entry bundles for a browser target with no Node shim", async () => {
    const outdir = tempDir("loom-browser-build-");
    try {
      const result = await Bun.build({
        entrypoints: [browserEntry],
        target: "browser",
        format: "esm",
        outdir,
      });
      expect(result.success).toBe(true);
      const code = await readFile(join(outdir, "browser.js"), "utf8");
      expect(code).not.toContain('from "node:');
      expect(code).not.toContain('require("node:');
      expect(code.length).toBeGreaterThan(10_000);
    } finally {
      await rm(outdir, { recursive: true, force: true });
    }
  });
});
