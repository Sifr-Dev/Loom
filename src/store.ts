import { open, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";

import { canonicalize } from "./canonical.ts";
import { digestHex, digestOf, sha256Hex } from "./digest.ts";
import type { DiffResult } from "./diff.ts";
import { LoomError } from "./errors.ts";
import {
  ensureDir,
  exists,
  quarantineFile,
  readJsonIfExists,
  readTextIfExists,
  removeStaleTempFiles,
  writeFileAtomic,
} from "./fs.ts";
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
export const OUTBOX_SCHEMA = "loom/outbox@1";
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

/**
 * Durable dispatch outbox. A snapshot is committed before any trigger runs, so
 * a crash between the two must not lose the deploy. The outbox holds the diff
 * that still needs dispatching; it is cleared only after every trigger
 * acknowledges, and a replay carries the snapshot id as an idempotency key.
 */
export type Outbox = {
  schema: typeof OUTBOX_SCHEMA;
  snapshot: string;
  previous: string | null;
  createdAt: string;
  attempts: number;
  nextAttemptAt: string;
  diff: DiffResult;
};

export type RecoveryReport = {
  tempFilesRemoved: number;
  quarantined: string[];
  warnings: string[];
};

export type StoreLock = {
  path: string;
  release: () => Promise<void>;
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
  /** Non-fatal recovery notes produced while reading this store. */
  readonly warnings: string[] = [];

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

  get outboxPath(): string {
    return join(this.root, "outbox.json");
  }

  get lockPath(): string {
    return join(this.root, "loom.lock");
  }

  get sitePath(): string {
    return join(this.root, "site.json");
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

  async readOutbox(): Promise<Outbox | null> {
    const raw = await readJsonIfExists<unknown>(this.outboxPath);
    if (raw === null) return null;
    const outbox = raw as Outbox;
    const valid =
      outbox !== null &&
      typeof outbox === "object" &&
      outbox.schema === OUTBOX_SCHEMA &&
      typeof outbox.snapshot === "string" &&
      typeof outbox.nextAttemptAt === "string" &&
      typeof outbox.attempts === "number" &&
      outbox.diff !== null &&
      typeof outbox.diff === "object" &&
      Array.isArray(outbox.diff.events);
    if (!valid) {
      const quarantined = await quarantineFile(this.outboxPath, "corrupt-outbox");
      this.warnings.push(`outbox was invalid; quarantined at ${quarantined ?? this.outboxPath}`);
      return null;
    }
    return outbox;
  }

  async writeOutbox(outbox: Outbox): Promise<void> {
    await writeFileAtomic(this.outboxPath, `${JSON.stringify(outbox, null, 2)}\n`);
  }

  async clearOutbox(): Promise<void> {
    await unlink(this.outboxPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }

  /**
   * Single-writer lock. Multiple Loom processes against one store would race
   * the manifest and the outbox; a stale lock from a killed process is taken
   * over after `staleMs` so a crash does not require manual cleanup.
   */
  async acquireLock(options: { staleMs?: number; now?: () => number } = {}): Promise<StoreLock> {
    const staleMs = options.staleMs ?? 10 * 60 * 1000;
    const now = options.now ?? Date.now;
    await ensureDir(this.root);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const handle = await open(this.lockPath, "wx", 0o644);
        try {
          await handle.writeFile(
            JSON.stringify({ pid: process.pid, acquiredAt: new Date(now()).toISOString() }),
          );
        } finally {
          await handle.close();
        }
        let released = false;
        return {
          path: this.lockPath,
          release: async () => {
            if (released) return;
            released = true;
            await unlink(this.lockPath).catch((error: NodeJS.ErrnoException) => {
              if (error.code !== "ENOENT") throw error;
            });
          },
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const existing = await readJsonIfExists<{ pid?: number; acquiredAt?: string }>(this.lockPath);
        const acquiredAt = existing?.acquiredAt ? Date.parse(existing.acquiredAt) : Number.NaN;
        const stale = !Number.isFinite(acquiredAt) || now() - acquiredAt > staleMs;
        if (!stale || attempt > 0) {
          throw new LoomError("lock_busy", "store is locked by another Loom process", {
            lock: this.lockPath,
            pid: existing?.pid ?? null,
            acquiredAt: existing?.acquiredAt ?? null,
          });
        }
        this.warnings.push(`removed stale lock ${this.lockPath}`);
        await unlink(this.lockPath).catch(() => undefined);
      }
    }
    throw new LoomError("lock_busy", "store is locked by another Loom process", { lock: this.lockPath });
  }

  /**
   * Crash debris cleanup: temp files from interrupted atomic writes and
   * unreadable cache/outbox files. Never deletes a content-addressed object.
   */
  async recover(): Promise<RecoveryReport> {
    const report: RecoveryReport = { tempFilesRemoved: 0, quarantined: [], warnings: [] };
    report.tempFilesRemoved += await removeStaleTempFiles(this.root, 0);
    report.tempFilesRemoved += await removeStaleTempFiles(join(this.root, "cache"), 0);
    let prefixes: string[] = [];
    try {
      prefixes = await readdir(this.objectsDir);
    } catch {
      prefixes = [];
    }
    for (const prefix of prefixes) {
      if (/^[0-9a-f]{2}$/.test(prefix)) {
        report.tempFilesRemoved += await removeStaleTempFiles(join(this.objectsDir, prefix), 0);
      }
    }

    const { FileCache } = await import("./github/cache.ts");
    const cache = await FileCache.openWithRecovery(this.cachePath);
    if (cache.quarantined) {
      report.quarantined.push(cache.quarantined);
      report.warnings.push("http cache was corrupt and has been quarantined");
    }

    const { DeliveryLog } = await import("./webhook/delivery.ts");
    const delivery = await DeliveryLog.openWithRecovery(this.webhookStatePath);
    if (delivery.quarantined) {
      report.quarantined.push(delivery.quarantined);
      report.warnings.push("webhook state was corrupt and has been quarantined");
    }

    const outbox = await readJsonIfExists<unknown>(this.outboxPath);
    if (outbox !== null) {
      const parsed = outbox as Outbox;
      if (parsed.schema !== OUTBOX_SCHEMA) {
        const quarantined = await quarantineFile(this.outboxPath, "corrupt-outbox");
        if (quarantined) report.quarantined.push(quarantined);
        report.warnings.push("dispatch outbox was invalid and has been quarantined");
      }
    }
    this.warnings.push(...report.warnings);
    return report;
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

              const releaseOk = parsed.repos.every((repo) => {
                if (!Array.isArray(repo.releases)) return false;
                if (repo.releases.some((release) => release.draft)) return false;
                for (let index = 1; index < repo.releases.length; index += 1) {
                  const previous = repo.releases[index - 1] as { publishedAt: string | null; tag: string };
                  const current = repo.releases[index] as { publishedAt: string | null; tag: string };
                  const left = previous.publishedAt ?? "";
                  const right = current.publishedAt ?? "";
                  if (left < right || (left === right && previous.tag > current.tag)) return false;
                }
                return true;
              });
              check(
                "snapshot-releases",
                releaseOk,
                releaseOk ? "releases are non-draft and newest first" : "release order or draft flag is invalid",
              );
            } else {
              check("manifest-stats", false, "payload has no repos array");
              check("snapshot-order", false, "payload has no repos array");
              check("snapshot-releases", false, "payload has no repos array");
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
    check(
      "store-version",
      manifest === null || manifest.schema === MANIFEST_SCHEMA,
      manifest === null ? `store v${STORE_VERSION} (empty)` : `store v${STORE_VERSION}`,
    );

    let outboxRaw: Outbox | null = null;
    let outboxParseError: string | null = null;
    try {
      outboxRaw = await readJsonIfExists<Outbox>(this.outboxPath);
    } catch (error) {
      outboxParseError = (error as Error).message;
    }
    if (outboxParseError !== null) {
      check("outbox-valid", false, `outbox is not JSON: ${outboxParseError}`);
      check("outbox-target", false, "skipped");
    } else if (outboxRaw === null) {
      check("outbox-valid", true, "absent");
      check("outbox-target", true, "absent");
    } else {
      const outboxOk =
        outboxRaw.schema === OUTBOX_SCHEMA &&
        typeof outboxRaw.snapshot === "string" &&
        /^sha256:[0-9a-f]{64}$/.test(outboxRaw.snapshot) &&
        typeof outboxRaw.attempts === "number" &&
        Array.isArray(outboxRaw.diff?.events);
      check("outbox-valid", outboxOk, outboxOk ? `pending ${outboxRaw.snapshot}` : "malformed outbox");
      if (outboxOk && current !== null && outboxRaw.snapshot !== current) {
        check(
          "outbox-target",
          false,
          `outbox targets ${outboxRaw.snapshot} but manifest is ${current}; run loom sync --dispatch`,
        );
      } else {
        check("outbox-target", true, outboxOk ? "targets the current snapshot" : "skipped");
      }
    }

    let siteRaw: { schema?: unknown; snapshot?: unknown } | null = null;
    let siteParseError: string | null = null;
    try {
      siteRaw = await readJsonIfExists<{ schema?: unknown; snapshot?: unknown }>(this.sitePath);
    } catch (error) {
      siteParseError = (error as Error).message;
    }
    if (siteParseError !== null) {
      check("site-record", false, `site.json is not JSON: ${siteParseError}`);
      check("site-record-snapshot", false, "skipped");
    } else if (siteRaw === null) {
      check("site-record", true, "absent");
      check("site-record-snapshot", true, "absent");
    } else {
      const siteOk = siteRaw.schema === "loom/site@1" && typeof siteRaw.snapshot === "string";
      check("site-record", siteOk, siteOk ? `schema=${String(siteRaw.schema)}` : "malformed site.json");
      check(
        "site-record-snapshot",
        siteOk && (current === null || siteRaw.snapshot === current),
        siteOk ? `snapshot=${String(siteRaw.snapshot)}` : "skipped",
      );
    }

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
