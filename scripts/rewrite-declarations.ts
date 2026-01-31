/**
 * Rewrite relative `.ts` import specifiers in emitted declarations to `.js`.
 *
 * TypeScript resolves `./sdk.js` to `./sdk.d.ts` for consumers, which is the
 * published convention. The runtime is bundled, so only the declaration graph
 * needs rewriting.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "dist", "types");

async function* walk(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.name.endsWith(".d.ts")) yield path;
  }
}

let files = 0;
for await (const path of walk(root)) {
  const source = await readFile(path, "utf8");
  // Relative specifiers only; package imports are left untouched.
  const rewritten = source.replace(/(from\s+"\.{1,2}\/[^"]+?)\.ts"/g, '$1.js"');
  if (rewritten !== source) {
    await writeFile(path, rewritten, "utf8");
    files += 1;
  }
}
console.log(`rewrote declarations: ${files} file(s)`);
