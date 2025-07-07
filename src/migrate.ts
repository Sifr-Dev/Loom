import { writeFileAtomic } from "./fs.ts";
import { readTextIfExists } from "./fs.ts";
import { FileCache } from "./github/cache.ts";
import { LoomError } from "./errors.ts";
import { MANIFEST_SCHEMA, STORE_VERSION, SnapshotStore, type Manifest } from "./store.ts";
import { DeliveryLog } from "./webhook/delivery.ts";

export type MigrationStep = {
  component: "manifest" | "http-cache" | "webhook-state" | "store";
  from: string;
  to: string;
  action: "rewritten" | "quarantined" | "unchanged" | "created";
  detail?: string;
};

export type MigrationReport = {
  schema: "loom/migrate@1";
  ok: boolean;
  store: string;
  steps: MigrationStep[];
};

/**
 * Bring an on-disk store forward without reinterpreting data silently.
 *
 * Current layout is v1. The known legacy manifest (`loom/manifest@0`) is
 * upgraded by reading the snapshot it points at and rebuilding stats/source;
 * cache and webhook state are validated by their normal recovery readers,
 * which rewrite the current schema or quarantine unreadable bytes. An unknown
 * future schema is refused (`schema_unsupported`) rather than guessed.
 */
export async function migrateStore(store: SnapshotStore): Promise<MigrationReport> {
  const steps: MigrationStep[] = [];

  const manifestText = await readTextIfExists(store.manifestPath);
  if (manifestText === null) {
    steps.push({ component: "manifest", from: "absent", to: MANIFEST_SCHEMA, action: "unchanged" });
  } else {
    let raw: Record<string, unknown> | null = null;
    try {
      raw = JSON.parse(manifestText) as Record<string, unknown>;
    } catch {
      throw new LoomError("store_corrupt", "manifest.json is not valid JSON", { path: store.manifestPath });
    }
    const schema = typeof raw["schema"] === "string" ? raw["schema"] : "absent";
    if (schema === MANIFEST_SCHEMA) {
      steps.push({ component: "manifest", from: schema, to: MANIFEST_SCHEMA, action: "unchanged" });
    } else if (schema === "loom/manifest@0") {
      if (typeof raw["snapshot"] !== "string") {
        throw new LoomError("store_corrupt", "legacy manifest has no snapshot id", { path: store.manifestPath });
      }
      const snapshot = await store.getSnapshot(raw["snapshot"]);
      const migrated: Manifest = {
        schema: MANIFEST_SCHEMA,
        snapshot: snapshot.id,
        createdAt:
          typeof raw["createdAt"] === "string" ? raw["createdAt"] : new Date().toISOString(),
        stats: {
          repos: snapshot.payload.repos.length,
          releases: snapshot.payload.repos.reduce((sum, repo) => sum + repo.releases.length, 0),
          languages: new Set(snapshot.payload.repos.flatMap((repo) => Object.keys(repo.languages))).size,
          errors: snapshot.payload.errors.length,
        },
        source: snapshot.payload.source,
      };
      await writeFileAtomic(store.manifestPath, `${JSON.stringify(migrated, null, 2)}\n`);
      steps.push({ component: "manifest", from: schema, to: MANIFEST_SCHEMA, action: "rewritten" });
    } else {
      throw new LoomError("schema_unsupported", `unknown manifest schema: ${schema}`, {
        schema,
        supported: [MANIFEST_SCHEMA],
      });
    }
  }

  const cache = await FileCache.openWithRecovery(store.cachePath);
  steps.push({
    component: "http-cache",
    from: cache.recovered ? "legacy-or-damaged" : "loom/http-cache@1",
    to: "loom/http-cache@1",
    action: cache.quarantined ? "quarantined" : cache.recovered ? "rewritten" : "unchanged",
    ...(cache.quarantined ? { detail: cache.quarantined } : {}),
  });

  const delivery = await DeliveryLog.openWithRecovery(store.webhookStatePath);
  steps.push({
    component: "webhook-state",
    from: delivery.recovered ? "damaged" : "loom/webhook-state@1",
    to: "loom/webhook-state@1",
    action: delivery.quarantined ? "quarantined" : delivery.recovered ? "rewritten" : "unchanged",
    ...(delivery.quarantined ? { detail: delivery.quarantined } : {}),
  });

  steps.push({ component: "store", from: String(STORE_VERSION), to: String(STORE_VERSION), action: "unchanged" });

  return { schema: "loom/migrate@1", ok: true, store: store.root, steps };
}
