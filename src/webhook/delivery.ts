import { LoomError } from "../errors.ts";
import { readJsonIfExists, writeFileAtomic } from "../fs.ts";

export const WEBHOOK_STATE_SCHEMA = "loom/webhook-state@1";
const MAX_DELIVERIES = 1_000;
const MAX_PAYLOADS = 1_000;
const DELIVERY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type DeliveryRecord = {
  id: string;
  at: string;
  event: string;
  repo: string | null;
};

export type PayloadRecord = {
  hash: string;
  at: string;
};

export type DeliveryLogFile = {
  schema: typeof WEBHOOK_STATE_SCHEMA;
  deliveries: DeliveryRecord[];
  payloads: PayloadRecord[];
};

/**
 * Durable record of verified webhook deliveries.
 *
 * GitHub retries a delivery with the same `X-GitHub-Delivery` id; remembering
 * which ids were processed is what makes a retry idempotent and a replay inert.
 */
export class DeliveryLog {
  readonly #path: string;
  #deliveries: DeliveryRecord[];
  #payloads: PayloadRecord[];
  #ids: Set<string>;

  private constructor(path: string, file: DeliveryLogFile) {
    this.#path = path;
    this.#deliveries = file.deliveries;
    this.#payloads = file.payloads;
    this.#ids = new Set(file.deliveries.map((record) => record.id));
  }

  static async open(path: string): Promise<DeliveryLog> {
    const file = await readJsonIfExists<DeliveryLogFile>(path);
    if (file === null) {
      return new DeliveryLog(path, { schema: WEBHOOK_STATE_SCHEMA, deliveries: [], payloads: [] });
    }
    if (file.schema !== WEBHOOK_STATE_SCHEMA) {
      throw new LoomError("store_corrupt", `webhook state has unknown schema: ${String(file.schema)}`, { path });
    }
    if (!Array.isArray(file.deliveries) || !Array.isArray(file.payloads)) {
      throw new LoomError("store_corrupt", "webhook state is malformed", { path });
    }
    return new DeliveryLog(path, file);
  }

  get size(): number {
    return this.#deliveries.length;
  }

  has(id: string): boolean {
    return this.#ids.has(id);
  }

  hasPayload(hash: string, windowMs: number, nowMs = Date.now()): boolean {
    return this.#payloads.some(
      (record) => record.hash === hash && nowMs - Date.parse(record.at) <= windowMs,
    );
  }

  /** Record a verified delivery and persist immediately. Returns false if it was already seen. */
  async record(record: DeliveryRecord, payloadHash: string | null = null): Promise<boolean> {
    if (this.#ids.has(record.id)) return false;
    this.#deliveries.push(record);
    this.#ids.add(record.id);
    if (payloadHash) this.#payloads.push({ hash: payloadHash, at: record.at });
    this.#trim(Date.parse(record.at));
    await this.save();
    return true;
  }

  #trim(nowMs: number): void {
    if (this.#deliveries.length > MAX_DELIVERIES) {
      this.#deliveries = this.#deliveries.slice(-MAX_DELIVERIES);
      this.#ids = new Set(this.#deliveries.map((record) => record.id));
    }
    this.#payloads = this.#payloads
      .filter((record) => nowMs - Date.parse(record.at) <= DELIVERY_TTL_MS)
      .slice(-MAX_PAYLOADS);
    this.#deliveries = this.#deliveries.filter(
      (record) => nowMs - Date.parse(record.at) <= DELIVERY_TTL_MS,
    );
    if (this.#deliveries.length !== this.#ids.size) {
      this.#ids = new Set(this.#deliveries.map((record) => record.id));
    }
  }

  async save(): Promise<void> {
    const file: DeliveryLogFile = {
      schema: WEBHOOK_STATE_SCHEMA,
      deliveries: this.#deliveries,
      payloads: this.#payloads,
    };
    await writeFileAtomic(this.#path, `${JSON.stringify(file, null, 2)}\n`);
  }

  toJSON(): DeliveryLogFile {
    return {
      schema: WEBHOOK_STATE_SCHEMA,
      deliveries: [...this.#deliveries],
      payloads: [...this.#payloads],
    };
  }
}
