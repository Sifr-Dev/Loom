import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { parseConfig } from "../src/config.ts";
import { runSync } from "../src/pipeline.ts";
import { buildSiteRecord, SITE_SCHEMA } from "../src/site.ts";
import { SnapshotStore } from "../src/store.ts";
import { fixtureDir, tempDir } from "./helpers.ts";

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop() as string, { recursive: true });
});

const schemaPath = join(import.meta.dir, "..", "schema", "site@1.json");

function schema(): Record<string, any> {
  return JSON.parse(readFileSync(schemaPath, "utf8"));
}

describe("site schema artifact", () => {
  test("declares the same version the code emits", () => {
    expect(schema().properties.schema.const).toBe(SITE_SCHEMA);
    expect(schema().properties).toHaveProperty("ownerAliases");
    expect(schema().required).toEqual(
      expect.arrayContaining(["schema", "snapshot", "complete", "projects", "aliases", "errors"]),
    );
  });

  test("covers every field the generator emits, and required fields are present", async () => {
    const dir = tempDir("loom-schema-");
    dirs.push(dir);
    const store = await SnapshotStore.open(dir);
    const config = parseConfig({
      repos: ["Sifr-Dev/Stele"],
      releases: 2,
      collect: {
        readme: true,
        branches: true,
        commitComments: true,
        issueComments: true,
        workflows: true,
      },
    });
    const outcome = await runSync({ config, store, fixtureDir: fixtureDir("github-rich") });
    const record = buildSiteRecord(outcome.snapshot);
    const project = record.projects[0];
    expect(project).toBeDefined();

    const definition = schema()["$defs"].project as { properties: Record<string, unknown>; required: string[] };
    for (const key of definition.required) expect(project).toHaveProperty(key);
    for (const key of Object.keys(project as object)) {
      expect(definition.properties).toHaveProperty(key);
    }

    for (const key of ["schema", "snapshot", "complete", "projects", "aliases", "ownerAliases", "errors"]) {
      expect(record).toHaveProperty(key);
    }
  });
});
