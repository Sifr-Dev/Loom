/**
 * Write `dist/styles.css` from the single source of truth in
 * `src/render/styles.ts`, so the inline `<style>` in rendered pages and the
 * standalone `@sifr-dev/loom/styles.css` file can never drift apart.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { LOOM_STYLES } from "../src/render/styles.ts";

const out = join(import.meta.dir, "..", "dist", "styles.css");
await mkdir(dirname(out), { recursive: true });
await writeFile(out, LOOM_STYLES, "utf8");
console.log(`wrote ${out} (${LOOM_STYLES.length} bytes)`);
