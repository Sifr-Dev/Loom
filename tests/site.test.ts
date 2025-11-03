import { describe, expect, test } from "bun:test";

import { computeSnapshot } from "../src/pipeline.ts";
import { buildSiteRecord, siteDigest, SITE_SCHEMA } from "../src/site.ts";
import { canonicalize } from "../src/canonical.ts";
import { findSecrets } from "../src/secrets.ts";
import { parseConfig } from "../src/config.ts";
import { fixtureDir } from "./helpers.ts";

async function recordFor(repos: string[], fixture: string) {
  const computed = await computeSnapshot({ config: parseConfig({ repos, releases: 3 }), fixtureDir: fixtureDir(fixture) });
  return { snapshot: computed.snapshot, site: buildSiteRecord(computed.snapshot) };
}

describe("site record contract", () => {
  test("is deterministic, canonical, and complete", async () => {
    const a = await recordFor(["Sifr-Dev/Stele", "Sifr-Dev/Loom"], "github");
    const b = await recordFor(["Sifr-Dev/Loom", "Sifr-Dev/Stele"], "github");
    expect(a.site).toEqual(b.site);
    expect(a.site.schema).toBe(SITE_SCHEMA);
    expect(a.site.snapshot).toBe(a.snapshot.id);
    expect(a.site.complete).toBe(true);
    expect(a.site.aliases).toEqual([]);
    expect(a.site.errors).toEqual([]);
    expect(canonicalize(a.site)).toBe(canonicalize(b.site));
    expect(siteDigest(a.site)).toBe(siteDigest(b.site));
    expect(findSecrets(canonicalize(a.site))).toEqual([]);
  });

  test("projects carry every field a site needs without a dossier", async () => {
    const { site } = await recordFor(["Sifr-Dev/Stele", "Sifr-Dev/Loom"], "github");
    const stele = site.projects.find((project) => project.id === "sifr-dev/stele");
    expect(stele?.owner).toBe("Sifr-Dev");
    expect(stele?.name).toBe("Stele");
    expect(stele?.slug).toBe("stele");
    expect(stele?.description).toContain("Docs-as-code");
    expect(stele?.topics).toEqual([...stele!.topics].sort());
    expect(stele?.language).toBe("TypeScript");
    expect(stele?.license).toBe("MIT");
    expect(stele?.stars).toBeGreaterThan(0);
    expect(stele?.defaultBranch).toBe("main");
    expect(stele?.release?.tag).toBe("v0.3.0-rc.1");
    expect(stele?.releases).toHaveLength(3);
    expect(stele?.head?.shortSha).toHaveLength(12);
    expect(stele?.languages[0]?.bytes).toBeGreaterThanOrEqual(stele?.languages[1]?.bytes ?? 0);
  });

  test("releases are newest first and drafts never leak", async () => {
    const { site } = await recordFor(["Sifr-Dev/Stele"], "github");
    const stele = site.projects[0];
    const dates = stele?.releases.map((release) => release.publishedAt ?? "");
    expect(dates).toEqual([...dates!].sort().reverse());
    expect(stele?.releases.some((release) => release.tag === "v0.3.0-rc.1")).toBe(true);
  });

  test("an incomplete collection is marked not complete", async () => {
    const computed = await computeSnapshot({
      config: parseConfig({ repos: ["Sifr-Dev/Stele", "Sifr-Dev/Missing"], releases: 3 }),
      fixtureDir: fixtureDir("github"),
      tolerateErrors: true,
    });
    const site = buildSiteRecord(computed.snapshot);
    expect(site.complete).toBe(false);
    expect(site.errors[0]?.repo).toBe("sifr-dev/missing");
    expect(site.errors[0]?.retained).toBeUndefined();
    expect(site.projects.map((project) => project.id)).toEqual(["sifr-dev/stele"]);
  });
});
