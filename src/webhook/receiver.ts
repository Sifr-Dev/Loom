import { isRepoName } from "../config.ts";
import { sha256Hex } from "../digest.ts";
import { DELIVERY_HEADER, EVENT_HEADER, TIMESTAMP_HEADER, verifySignature, type SignatureMode } from "./signature.ts";
import type { DeliveryLog } from "./delivery.ts";

export type WebhookInput = {
  headers: Headers;
  body: Uint8Array;
};

export type WebhookKind = "accepted" | "ignored" | "duplicate" | "unauthorized" | "invalid";

export type WebhookDecision = {
  kind: WebhookKind;
  /** GitHub event name, or the empty string when it could not be read. */
  event: string;
  delivery: string;
  action: "sync" | "none";
  repo: string | null;
  ref: string | null;
  payloadHash: string;
  reason: string;
};

export type WebhookReceiverOptions = {
  /** Current secret first; extra entries allow rotation without downtime. */
  secrets: string | readonly string[];
  deliveries: DeliveryLog;
  branches?: readonly string[];
  /** Treat a push to the repository's own default branch as watched. */
  branchDiscovery?: boolean;
  mode?: SignatureMode;
  toleranceSeconds?: number;
  maxBodyBytes?: number;
  now?: () => number;
  /** Only these repositories may trigger a rebuild. Defaults to every public repo. */
  repoAllowed?: (repo: string) => boolean;
  logger?: (message: string, detail?: Record<string, unknown>) => void;
};

function header(headers: Headers, name: string): string | null {
  const value = headers.get(name);
  return value === null || value.length === 0 ? null : value;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export class WebhookReceiver {
  readonly #secrets: string[];
  readonly #deliveries: DeliveryLog;
  readonly #branches: string[];
  readonly #branchDiscovery: boolean;
  readonly #mode: SignatureMode;
  readonly #toleranceSeconds: number;
  readonly #maxBodyBytes: number;
  readonly #now: () => number;
  readonly #repoAllowed: (repo: string) => boolean;
  readonly #logger: (message: string, detail?: Record<string, unknown>) => void;

  constructor(options: WebhookReceiverOptions) {
    const secrets = Array.isArray(options.secrets) ? options.secrets : [options.secrets];
    this.#secrets = secrets.filter((secret) => secret.length > 0);
    if (this.#secrets.length === 0) throw new Error("WebhookReceiver requires at least one secret");
    this.#deliveries = options.deliveries;
    this.#branches = [...(options.branches ?? [])];
    this.#branchDiscovery = options.branchDiscovery ?? true;
    this.#mode = options.mode ?? "github";
    this.#toleranceSeconds = options.toleranceSeconds ?? 300;
    this.#maxBodyBytes = options.maxBodyBytes ?? 1_048_576;
    this.#now = options.now ?? (() => Date.now());
    this.#repoAllowed = options.repoAllowed ?? (() => true);
    this.#logger = options.logger ?? (() => {});
  }

  #decision(kind: WebhookKind, reason: string, partial: Partial<WebhookDecision> = {}): WebhookDecision {
    return {
      kind,
      event: partial.event ?? "",
      delivery: partial.delivery ?? "",
      action: partial.action ?? "none",
      repo: partial.repo ?? null,
      ref: partial.ref ?? null,
      payloadHash: partial.payloadHash ?? "",
      reason,
    };
  }

  async handle(input: WebhookInput): Promise<WebhookDecision> {
    const body = input.body;
    const payloadHash = sha256Hex(body);

    if (body.length > this.#maxBodyBytes) {
      return this.#decision("invalid", `body exceeds ${this.#maxBodyBytes} bytes`, { payloadHash });
    }

    const event = header(input.headers, EVENT_HEADER);
    if (event === null) return this.#decision("invalid", "missing X-GitHub-Event", { payloadHash });
    const delivery = header(input.headers, DELIVERY_HEADER);
    if (delivery === null) return this.#decision("invalid", "missing X-GitHub-Delivery", { event, payloadHash });

    const signature = header(input.headers, "x-hub-signature-256");
    const timestamp = header(input.headers, TIMESTAMP_HEADER);

    let verified = false;
    let lastReason = "signature mismatch";
    for (const secret of this.#secrets) {
      const result = verifySignature({
        secret,
        body,
        signature,
        mode: this.#mode,
        timestamp,
        toleranceSeconds: this.#toleranceSeconds,
        nowMs: this.#now(),
      });
      if (result.valid) {
        verified = true;
        break;
      }
      lastReason = result.reason;
    }
    if (!verified) {
      this.#logger("webhook rejected: signature", { event, delivery, reason: lastReason });
      return this.#decision("unauthorized", lastReason, { event, delivery, payloadHash });
    }

    const payloadText = new TextDecoder().decode(body);
    let payload: Record<string, unknown> | null = null;
    try {
      payload = record(JSON.parse(payloadText));
    } catch {
      payload = null;
    }
    if (payload === null) {
      return this.#decision("invalid", "body is not a JSON object", { event, delivery, payloadHash });
    }

    if (this.#mode === "signed-timestamp" && this.#deliveries.hasPayload(payloadHash, this.#toleranceSeconds * 1000, this.#now())) {
      return this.#decision("duplicate", "identical signed payload inside the replay window", {
        event,
        delivery,
        payloadHash,
      });
    }

    if (this.#deliveries.has(delivery)) {
      return this.#decision("duplicate", "delivery id already processed", { event, delivery, payloadHash });
    }

    const repoRecord = record(payload["repository"]);
    const repo = repoRecord ? str(repoRecord["full_name"]) : null;

    if (repo !== null && !isRepoName(repo)) {
      return this.#decision("invalid", `repository is not owner/name: ${repo}`, { event, delivery, repo, payloadHash });
    }
    if (repo !== null && !this.#repoAllowed(repo)) {
      return this.#decision("ignored", "repository is not watched by this Loom", { event, delivery, repo, payloadHash });
    }

    return this.#classify(event, delivery, repo, payload, payloadHash);
  }

  /**
   * Persist a delivery after its work succeeded. Callers record only after the
   * rebuild finishes so a failed sync can still be retried by GitHub; once it
   * succeeds, a replay with the same delivery id is inert.
   */
  async markDelivered(decision: WebhookDecision): Promise<void> {
    if (decision.delivery.length === 0) return;
    await this.#deliveries.record(
      {
        id: decision.delivery,
        at: new Date(this.#now()).toISOString(),
        event: decision.event,
        repo: decision.repo,
      },
      this.#mode === "signed-timestamp" ? decision.payloadHash : null,
    );
  }

  /** True when this delivery id was already processed. */
  seen(delivery: string): boolean {
    return this.#deliveries.has(delivery);
  }

  #classify(
    event: string,
    delivery: string,
    repo: string | null,
    payload: Record<string, unknown>,
    payloadHash: string,
  ): WebhookDecision {
    const base = { event, delivery, repo, payloadHash };
    switch (event) {
      case "ping":
        return this.#decision("accepted", "ping", { ...base, action: "none", ref: null });

      case "push": {
        const ref = str(payload["ref"]) ?? "";
        if (ref.startsWith("refs/tags/")) {
          return this.#decision("ignored", "tag push; releases are handled by the release event", {
            ...base,
            ref,
          });
        }
        if (!ref.startsWith("refs/heads/")) {
          return this.#decision("ignored", `unsupported ref: ${ref}`, { ...base, ref });
        }
        const branch = ref.slice("refs/heads/".length);
        const forced = payload["forced"] === true;
        const deleted = payload["deleted"] === true;
        const repoRecord = record(payload["repository"]);
        const defaultBranch = repoRecord ? str(repoRecord["default_branch"]) : null;
        const watched =
          this.#branches.length === 0 ||
          this.#branches.includes(branch) ||
          (this.#branchDiscovery && defaultBranch !== null && defaultBranch === branch);
        if (!watched) {
          return this.#decision("ignored", `branch ${branch} is not watched`, { ...base, ref });
        }
        const reason = `${deleted ? "branch deleted" : "push"}${forced ? " (forced)" : ""} on ${branch}`;
        return this.#decision("accepted", reason, { ...base, action: "sync", ref });
      }

      case "repository_dispatch": {
        const eventType = str(payload["action"]) ?? str(payload["event_type"]) ?? "unknown";
        return this.#decision("accepted", `repository_dispatch: ${eventType}`, {
          ...base,
          action: "sync",
          ref: null,
        });
      }

      case "release": {
        const action = str(payload["action"]) ?? "unknown";
        if (action === "published" || action === "released" || action === "prereleased") {
          return this.#decision("accepted", `release ${action}`, { ...base, action: "sync" });
        }
        return this.#decision("ignored", `release ${action} does not change the public surface`, base);
      }

      case "repository": {
        const action = str(payload["action"]) ?? "unknown";
        if (action === "renamed" || action === "deleted" || action === "archived" || action === "unarchived") {
          return this.#decision("accepted", `repository ${action}`, { ...base, action: "sync" });
        }
        return this.#decision("ignored", `repository ${action} does not change the public surface`, base);
      }

      default:
        return this.#decision("ignored", `event ${event} is not deploy-relevant`, base);
    }
  }
}
