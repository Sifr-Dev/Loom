import { open, mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

let tempCounter = 0;

/**
 * Durable write: write a sibling temp file, fsync it, rename over the target,
 * then fsync the directory. A reader never observes a partially written blob,
 * and a crash leaves either the old file or the new one.
 */
export async function writeFileAtomic(path: string, data: string | Uint8Array): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true });
  tempCounter += 1;
  const temp = `${path}.${process.pid}.${tempCounter}.tmp`;

  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const handle = await open(temp, "w", 0o644);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }

  await rename(temp, path);

  // Directory fsync makes the rename durable. Not every platform allows it.
  try {
    const dirHandle = await open(dir, "r");
    try {
      await dirHandle.sync();
    } finally {
      await dirHandle.close();
    }
  } catch {
    /* best effort; the rename is still atomic */
  }
}

export async function readTextIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function readJsonIfExists<T>(path: string): Promise<T | null> {
  const text = await readTextIfExists(path);
  if (text === null) return null;
  return JSON.parse(text) as T;
}

export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function ensureDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

/** Remove a directory tree. Used by tests and by `snapshot --clean`. */
export async function removeTree(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}

/** Write a JSON file with a trailing newline, atomically. */
export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Plain write used for temp fixtures inside tests. */
export async function writeText(path: string, value: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, value, "utf8");
}

/**
 * Move a damaged file aside instead of deleting it. Recovery must be
 * inspectable: a corrupt cache should cost an ETag, never an operator's data.
 */
export async function quarantineFile(path: string, reason = "corrupt"): Promise<string | null> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = `${path}.${reason}-${stamp}`;
  try {
    await rename(path, target);
    return target;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Remove leftover sibling temp files older than `maxAgeMs` (crash debris). */
export async function removeStaleTempFiles(dir: string, maxAgeMs = 60 * 60 * 1000): Promise<number> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  const now = Date.now();
  for (const name of names) {
    if (!name.endsWith(".tmp")) continue;
    const path = join(dir, name);
    try {
      const info = await stat(path);
      if (maxAgeMs <= 0 || now - info.mtimeMs > maxAgeMs) {
        await unlink(path);
        removed += 1;
      }
    } catch {
      /* another process may have cleaned it up */
    }
  }
  return removed;
}
