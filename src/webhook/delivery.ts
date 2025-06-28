import { quarantineFile, readTextIfExists, writeFileAtomic } from "../fs.ts";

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

export type DeliveryOpenResult = {
  log: DeliveryLog;
  recovered: boolean;
  quarantined: string | null;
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
    return (await DeliveryLog.openWithRecovery(path)).log;
  }

  /**
   * Open the durable delivery log. Corruption is treated as "we cannot prove
   * anything was processed": the file is quarantined and an empty log starts,
   * so GitHub retries are accepted rather than rejected as replays.
   */
  static async openWithRecovery(path: string): Promise<DeliveryOpenResult> {
    const text = await readTextIfExists(path);
    if (text === null) {
      return {
        log: new DeliveryLog(path, { schema: WEBHOOK_STATE_SCHEMA, deliveries: [], payloads: [] }),
        recovered: false,
        quarantined: null,
      };
    }
    let file: DeliveryLogFile | null = null;
    try {
      file = JSON.parse(text) as DeliveryLogFile;
    } catch {
      file = null;
    }
    const valid =
      file !== null &&
      file.schema === WEBHOOK_STATE_SCHEMA &&
      Array.isArray(file.deliveries) &&
      Array.isArray(file.payloads);
    if (file === null || !valid) {
      const quarantined = await quarantineFile(path, "corrupt-webhook-state");
      return {
        log: new DeliveryLog(path, { schema: WEBHOOK_STATE_SCHEMA, deliveries: [], payloads: [] }),
        recovered: true,
        quarantined,
      };
    }
    const byId = new Map<string, DeliveryRecord>();
    for (const record of file.deliveries) {
      if (record && typeof record.id === "string") byId.set(record.id, record);
    }
    const deliveries = [...byId.values()];
    const payloads = file.payloads.filter(
      (record) => record && typeof record.hash === "string" && typeof record.at === "string",
    );
    const recovered = deliveries.length !== file.deliveries.length;
    return {
      log: new DeliveryLog(path, { schema: WEBHOOK_STATE_SCHEMA, deliveries, payloads }),
      recovered,
      quarantined: null,
    };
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
