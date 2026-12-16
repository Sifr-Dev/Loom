import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Record<string, any>;

const PACKAGED_DIRS = ["dist", "schema"];
const EXCLUDED = [/^src\//, /^tests\//, /^fixtures\//, /^examples\//, /^scripts\//, /^\.loom/];

describe("published package metadata", () => {
  test("is the documented public package", () => {
    expect(pkg.name).toBe("@sifr-dev/loom");
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    expect(pkg.type).toBe("module");
    expect(pkg.license).toBe("MIT");
    expect(pkg.sideEffects).toEqual(["./dist/widgets.js"]);
    expect(pkg.engines.bun).toBeTruthy();
    expect(pkg.repository.url).toContain("Sifr-Dev/Loom");
    expect(pkg.homepage).toContain("Sifr-Dev/Loom");
    expect(pkg.bugs.url).toContain("Sifr-Dev/Loom/issues");
    expect(pkg.keywords.length).toBeGreaterThan(4);
  });

  test("exposes a Node entry, a browser-safe entry, and the schema", () => {
    expect(pkg.main).toBe("./dist/index.js");
    expect(pkg.module).toBe("./dist/index.js");
    expect(pkg.types).toBe("./dist/types/index.d.ts");
    expect(pkg.bin.loom).toBe("./dist/cli.js");

    expect(pkg.exports["."]).toEqual({
      types: "./dist/types/index.d.ts",
      import: "./dist/index.js",
      default: "./dist/index.js",
    });
    expect(pkg.exports["./browser"]).toEqual({
      types: "./dist/types/browser.d.ts",
      import: "./dist/browser.js",
      default: "./dist/browser.js",
    });
    expect(pkg.exports["./render"]).toEqual({
      types: "./dist/types/render/index.d.ts",
      import: "./dist/render.js",
      default: "./dist/render.js",
    });
    expect(pkg.exports["./widgets"]).toEqual({
      types: "./dist/types/widgets/index.d.ts",
      import: "./dist/widgets.js",
      default: "./dist/widgets.js",
    });
    expect(pkg.exports["./styles.css"]).toBe("./dist/styles.css");
    expect(pkg.exports["./schema/site@1.json"]).toBe("./schema/site@1.json");
    expect(pkg.exports["./package.json"]).toBe("./package.json");
    expect(pkg.publishConfig.access).toBe("public");
  });

  test("ships only runtime artifacts and consumer documentation", () => {
    const files: string[] = pkg.files;
    expect(files).toContain("dist");
    expect(files).toContain("schema");
    expect(files).toContain("README.md");
    expect(files).toContain("README.ar.md");
    expect(files).toContain("LICENSE");
    expect(files).toContain("CHANGELOG.md");

    const leaked = files.filter((entry) => EXCLUDED.some((pattern) => pattern.test(entry)));
    expect(leaked).toEqual([]);
    expect(files.some((entry) => entry.endsWith(".test.ts"))).toBe(false);
    expect(files.some((entry) => entry.includes("loom-"))).toBe(false);

    for (const directory of PACKAGED_DIRS) {
      expect(files.some((entry) => entry === directory || entry.startsWith(`${directory}/`))).toBe(true);
    }
  });

  test("every declaration referenced by the exports map is inside the shipped dist", () => {
    const declared = new Set<string>();
    for (const entry of Object.values(pkg.exports) as (Record<string, string> | string)[]) {
      if (typeof entry === "string") declared.add(entry);
      else for (const value of Object.values(entry)) declared.add(value);
    }
    for (const path of declared) {
      const inside = path.startsWith("./dist/") || path.startsWith("./schema/") || path === "./package.json";
      expect({ path, inside }).toEqual({ path, inside: true });
    }
    if (existsSync(join(root, "dist"))) {
      expect(existsSync(join(root, "dist", "index.js"))).toBe(true);
      expect(existsSync(join(root, "dist", "browser.js"))).toBe(true);
      expect(existsSync(join(root, "dist", "cli.js"))).toBe(true);
      expect(existsSync(join(root, "dist", "render.js"))).toBe(true);
      expect(existsSync(join(root, "dist", "widgets.js"))).toBe(true);
      expect(existsSync(join(root, "dist", "styles.css"))).toBe(true);
      expect(existsSync(join(root, "dist", "types", "browser.d.ts"))).toBe(true);
      expect(existsSync(join(root, "dist", "types", "render", "index.d.ts"))).toBe(true);
      expect(existsSync(join(root, "dist", "types", "widgets", "index.d.ts"))).toBe(true);
    }
  });
});
