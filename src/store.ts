import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { canonicalize } from "./canonical.ts";
import { digestHex, digestOf, sha256Hex } from "./digest.ts";
import { LoomError } from "./errors.ts";
import { ensureDir, exists, readJsonIfExists, readTextIfExists, writeFileAtomic } from "./fs.ts";
import { findSecrets } from "./secrets.ts";
import { snapshotId } from "./snapshot.ts";
import {
  SNAPSHOT_SCHEMA,
  snapshotStats,
  type Snapshot,
  type SnapshotPayload,
  type SnapshotSource,
  type SnapshotStats,
} from "./types.ts";

export const MANIFEST_SCHEMA = "loom/manifest@1";
export const STORE_VERSION = 1;

export type Manifest = {
  schema: typeof MANIFEST_SCHEMA;
  /** Content address of the current snapshot payload. */
  snapshot: string;
  /** ISO timestamp of the commit that made this snapshot current. */
  createdAt: string;
  stats: SnapshotStats;
  source: SnapshotSource;
};

export type VerifyCheck = {
  name: string;
  ok: boolean;
  detail: string;
};

export type VerifyReport = {
  schema: "loom/verify@1";
  ok: boolean;
  snapshot: string | null;
  objects: number;
  checks: VerifyCheck[];
  problems: string[];
};

export type CommitMeta = {
  createdAt?: string;
  source: SnapshotSource;
};

export type PutResult = {
  digest: string;
  path: string;
  created: boolean;
  bytes: number;
};

/**
 * Content-addressed store.
 *
 * `objects/<2 hex>/<62 hex>.json` holds canonical JSON bytes named by their
 * own SHA-256. `manifest.json` is the only pointer and is replaced atomically,
 * so a reader sees either the previous snapshot or the next one, never a mix.
 */
export class SnapshotStore {
  readonly root: string;

  private constructor(root: string) {
    this.root = root;
  }

  static async open(root: string, options: { create?: boolean } = {}): Promise<SnapshotStore> {
    const store = new SnapshotStore(root);
    if (options.create !== false) await ensureDir(store.objectsDir);
    return store;
  }

  get objectsDir(): string {
    return join(this.root, "objects");
  }

  get manifestPath(): string {
    return join(this.root, "manifest.json");
  }

  get cachePath(): string {
    return join(this.root, "cache", "http.json");
  }

  get webhookStatePath(): string {
    return join(this.root, "webhook-state.json");
  }

  objectPath(digest: string): string {
    const hex = digestHex(digest);
    return join(this.objectsDir, hex.slice(0, 2), `${hex.slice(2)}.json`);
  }

  async has(digest: string): Promise<boolean> {
    return exists(this.objectPath(digest));
  }

  /** Write a JSON value as a canonical blob. Identical values dedupe by address. */
  async put(value: unknown): Promise<PutResult> {
    const text = canonicalize(value);
    const secrets = findSecrets(text);
    if (secrets.length > 0) {
      throw new LoomError("secret_detected", "refusing to store a snapshot that matches a credential pattern", {
        patterns: secrets.map((match) => match.pattern),
        offsets: secrets.map((match) => match.offset),
      });
    }
    const digest = digestOf(value);
    const path = this.objectPath(digest);
    if (await exists(path)) {
      return { digest, path, created: false, bytes: Buffer.byteLength(text) };
    }
    await writeFileAtomic(path, text);
    return { digest, path, created: true, bytes: Buffer.byteLength(text) };
  }

  async get<T>(digest: string): Promise<T> {
    const path = this.objectPath(digest);
    const text = await readTextIfExists(path);
    if (text === null) {
      throw new LoomError("snapshot_missing", `snapshot object is missing: ${digest}`, { digest, path });
    }
    try {
      return JSON.parse(text) as T;
    } catch (error) {
      throw new LoomError("store_corrupt", `snapshot object is not JSON: ${digest}`, {
        digest,
        reason: (error as Error).message,
      });
    }
  }

  async getSnapshot(digest: string): Promise<Snapshot> {
    const payload = await this.get<SnapshotPayload>(digest);
    return { payload, id: digest };
  }

  async readManifest(): Promise<Manifest | null> {
    const manifest = await readJsonIfExists<Manifest>(this.manifestPath);
    if (manifest === null) return null;
    if (manifest.schema !== MANIFEST_SCHEMA || typeof manifest.snapshot !== "string") {
      throw new LoomError("store_corrupt", "manifest.json has an unknown schema", {
        schema: (manifest as { schema?: unknown }).schema,
      });
    }
    return manifest;
  }

  /** Read the current snapshot, or null when the store is empty. */
  async head(): Promise<Snapshot | null> {
    const manifest = await this.readManifest();
    if (manifest === null) return null;
    return this.getSnapshot(manifest.snapshot);
  }

  /**
   * Make a snapshot current. Re-committing the snapshot that is already current
   * is a no-op: the manifest and its `createdAt` stay untouched.
   */
  async commit(snapshot: Snapshot, meta: CommitMeta): Promise<Manifest> {
    const put = await this.put(snapshot.payload);
    if (put.digest !== snapshot.id) {
      throw new LoomError("store_corrupt", "snapshot id does not match its canonical content", {
        expected: snapshot.id,
        actual: put.digest,
      });
    }

    const existing = await this.readManifest();
    if (existing && existing.snapshot === snapshot.id) return existing;

    const manifest: Manifest = {
      schema: MANIFEST_SCHEMA,
      snapshot: snapshot.id,
      createdAt: meta.createdAt ?? new Date().toISOString(),
      stats: snapshotStats(snapshot.payload),
      source: snapshot.payload.source,
    };
    await writeFileAtomic(this.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    return manifest;
  }

  /** All digests present in the store, sorted. */
  async listDigests(): Promise<string[]> {
    const digests: string[] = [];
    let prefixes: string[];
    try {
      prefixes = (await readdir(this.objectsDir)).sort();
    } catch {
      return digests;
    }
    for (const prefix of prefixes) {
      if (!/^[0-9a-f]{2}$/.test(prefix)) continue;
      let names: string[];
      try {
        names = (await readdir(join(this.objectsDir, prefix))).sort();
      } catch {
        continue;
      }
      for (const name of names) {
        if (!/^[0-9a-f]{62}\.json$/.test(name)) continue;
        digests.push(`sha256:${prefix}${name.slice(0, 62)}`);
      }
    }
    return digests;
  }

  /** Recompute every address, re-serialise every blob, and re-check the manifest. */
  async verify(): Promise<VerifyReport> {
    const checks: VerifyCheck[] = [];
    const problems: string[] = [];
    const check = (name: string, ok: boolean, detail: string): void => {
      checks.push({ name, ok, detail });
      if (!ok) problems.push(`${name}: ${detail}`);
    };

    const manifest = await readJsonIfExists<Manifest>(this.manifestPath);
    check("manifest-present", manifest !== null, manifest === null ? "manifest.json not found" : "found");

    let current: string | null = null;
    let objects = 0;

    if (manifest) {
      check("manifest-schema", manifest.schema === MANIFEST_SCHEMA, `schema=${String(manifest.schema)}`);
      const digestOk = typeof manifest.snapshot === "string" && /^sha256:[0-9a-f]{64}$/.test(manifest.snapshot);
      check("manifest-snapshot-id", digestOk, digestOk ? manifest.snapshot : "invalid digest");
      current = digestOk ? manifest.snapshot : null;

      if (current) {
        const path = this.objectPath(current);
        const text = await readTextIfExists(path);
        check("snapshot-present", text !== null, text === null ? `missing ${path}` : "found");

        if (text !== null) {
          const hex = digestHex(current);
          const byteHash = sha256Hex(new TextEncoder().encode(text));
          check("snapshot-bytes", byteHash === hex, byteHash === hex ? "bytes hash to their name" : `bytes hash ${byteHash}`);

          let parsed: SnapshotPayload | null = null;
          try {
            parsed = JSON.parse(text) as SnapshotPayload;
            check("snapshot-json", true, "parses");
          } catch (error) {
            check("snapshot-json", false, (error as Error).message);
          }

          if (parsed) {
            const canonical = canonicalize(parsed);
            check(
              "snapshot-canonical",
              canonical === text,
              canonical === text ? "byte-identical to canonical form" : "blob is not canonical JSON",
            );

            const shapeOk =
              parsed.schema === SNAPSHOT_SCHEMA &&
              Array.isArray(parsed.repos) &&
              Array.isArray(parsed.errors) &&
              parsed.source !== null &&
              typeof parsed.source === "object";
            check(
              "snapshot-schema",
              shapeOk,
              shapeOk ? `schema=${String(parsed.schema)}` : `malformed payload; schema=${String(parsed.schema)}`,
            );

            const recomputed = snapshotId(parsed);
            check("snapshot-id", recomputed === current, recomputed === current ? current : recomputed);

            if (shapeOk) {
              const expected = snapshotStats(parsed);
              check(
                "manifest-stats",
                JSON.stringify(expected) === JSON.stringify(manifest.stats),
                `expected ${JSON.stringify(expected)}`,
              );

              const repoIds = parsed.repos.map((repo) => repo.id);
              const sorted = [...repoIds].sort();
              const ordered = repoIds.every((id, index) => id === sorted[index]);
              check("snapshot-order", ordered, ordered ? "repositories sorted by id" : "repositories out of order");
            } else {
              check("manifest-stats", false, "payload has no repos array");
              check("snapshot-order", false, "payload has no repos array");
            }

            check(
              "no-secrets",
              findSecrets(text).length === 0,
              findSecrets(text).map((match) => match.pattern).join(", ") || "no credential patterns",
            );
          }
        }
      }
    }

    const digests = await this.listDigests();
    objects = digests.length;
    const bad: string[] = [];
    const secretHits: string[] = [];
    for (const digest of digests) {
      const text = await readTextIfExists(this.objectPath(digest));
      if (text === null) {
        bad.push(`${digest} (missing)`);
        continue;
      }
      const hash = sha256Hex(new TextEncoder().encode(text));
      if (hash !== digestHex(digest)) {
        bad.push(`${digest} (hash ${hash.slice(0, 12)}…)`);
        continue;
      }
      const secrets = findSecrets(text);
      if (secrets.length > 0) secretHits.push(`${digest} (${secrets.map((match) => match.pattern).join(",")})`);
    }
    check("objects-addressed", bad.length === 0, bad.length === 0 ? `${digests.length} objects verified` : bad.join("; "));
    check("objects-secret-free", secretHits.length === 0, secretHits.length === 0 ? "clean" : secretHits.join("; "));
    check("store-version", STORE_VERSION === 1, `store v${STORE_VERSION}`);

    return {
      schema: "loom/verify@1",
      ok: problems.length === 0,
      snapshot: current,
      objects,
      checks,
      problems,
    };
  }
}
