import { resolve } from "node:path";

import { EXIT, LoomError } from "../errors.ts";
import { ensureDir, readTextIfExists, writeFileAtomic } from "../fs.ts";
import {
  renderGridPage,
  renderProjectPage,
  renderShowcaseDeck,
  LOOM_STYLES,
} from "../render/index.ts";
import type { FlagValue } from "../args.ts";
import type { SiteProject } from "../site.ts";
import { isSet, flag, out, reportFailure, type CliContext } from "./context.ts";

export const RENDER_FLAGS = {
  /** Path to a `loom/site@1` JSON record (default `site.json`). */
  input: "string",
  /** Output directory (default `./out`). */
  out: "string",
  /** `grid` (default), `pages`, or `slides`. */
  mode: "string",
  /** Page title for generated documents. */
  title: "string",
  json: "boolean",
  quiet: "boolean",
  "log-format": "string",
  help: "boolean",
} as const;

type RenderMode = "grid" | "pages" | "slides";

function parseProjects(text: string, inputPath: string): SiteProject[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new LoomError("usage", `input is not valid JSON: ${inputPath}`, { path: inputPath });
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new LoomError("usage", "input must be a loom/site@1 record object", { path: inputPath });
  }
  const record = parsed as Record<string, unknown>;
  if (record["schema"] !== undefined && record["schema"] !== "loom/site@1") {
    throw new LoomError("usage", `input schema is not loom/site@1: ${String(record["schema"])}`, {
      path: inputPath,
    });
  }
  if (!Array.isArray(record["projects"])) {
    throw new LoomError("usage", "input record has no projects array", { path: inputPath });
  }
  return record["projects"] as SiteProject[];
}

/**
 * Render a `loom/site@1` record into self-contained static HTML.
 *
 * `grid` writes one index page of project cards, `pages` writes the index
 * plus one tabbed page per project, and `slides` writes a showcase deck.
 * Every mode also writes `styles.css` (also inlined into each page), so the
 * output needs no network and no installed package to view.
 */
export async function runRenderCommand(ctx: CliContext, flags: Record<string, FlagValue>): Promise<number> {
  const json = isSet(flags, "json");
  try {
    const input = flag(flags, "input") ?? "site.json";
    const outDir = resolve(ctx.cwd, flag(flags, "out") ?? "./out");
    const modeRaw = (flag(flags, "mode") ?? "grid").toLowerCase();
    if (modeRaw !== "grid" && modeRaw !== "pages" && modeRaw !== "slides") {
      throw new LoomError("usage", `unknown render mode: ${modeRaw}`, { mode: modeRaw, allowed: ["grid", "pages", "slides"] });
    }
    const mode = modeRaw as RenderMode;
    if (outDir === ctx.cwd || outDir === "/") {
      throw new LoomError("usage", "--out must be a directory other than the working directory", { out: outDir });
    }

    const inputPath = resolve(ctx.cwd, input);
    const text = await readTextIfExists(inputPath);
    if (text === null) {
      throw new LoomError("usage", `input file not found: ${input}`, { path: inputPath, hint: "run `loom export --out site.json` first" });
    }
    const projects = parseProjects(text, inputPath);
    if (mode === "pages") {
      for (const project of projects) {
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(project.slug) || project.slug.includes("..")) {
          throw new LoomError("usage", `project slug is not a safe file name: ${project.slug}`, {
            path: inputPath,
            slug: project.slug,
          });
        }
      }
    }
    const title = flag(flags, "title") ?? undefined;

    await ensureDir(outDir);
    await writeFileAtomic(resolve(outDir, "styles.css"), LOOM_STYLES);

    if (mode === "slides") {
      const html = renderShowcaseDeck(projects, title ? { title } : {});
      await writeFileAtomic(resolve(outDir, "index.html"), html);
    } else if (mode === "pages") {
      const index = renderGridPage(projects, {
        ...(title ? { title } : {}),
        linkForProject: (project) => `${project.slug}.html`,
      });
      await writeFileAtomic(resolve(outDir, "index.html"), index);
      for (const project of projects) {
        const page = renderProjectPage(project, {
          ...(title ? { title } : {}),
          backHref: "index.html",
        });
        await writeFileAtomic(resolve(outDir, `${project.slug}.html`), page);
      }
    } else {
      const html = renderGridPage(projects, title ? { title } : {});
      await writeFileAtomic(resolve(outDir, "index.html"), html);
    }

    const written = mode === "pages" ? projects.length + 1 : 1;
    if (json) {
      out(ctx, JSON.stringify({ ok: true, mode, projects: projects.length, files: written, out: outDir }));
    } else if (!isSet(flags, "quiet")) {
      out(ctx, `loom render: wrote ${projects.length} project(s) (${mode}) to ${outDir}`);
    }
    return EXIT.ok;
  } catch (error) {
    return reportFailure(ctx, error, json);
  }
}
