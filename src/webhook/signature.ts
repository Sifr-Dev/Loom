import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "x-hub-signature-256";
export const DELIVERY_HEADER = "x-github-delivery";
export const EVENT_HEADER = "x-github-event";
export const TIMESTAMP_HEADER = "x-loom-timestamp";
export const HOOK_ID_HEADER = "x-github-hook-id";

export type SignatureMode = "github" | "signed-timestamp";

export type VerifyOptions = {
  secret: string;
  body: Uint8Array;
  /** Value of `X-Hub-Signature-256`, e.g. `sha256=ab12…`. */
  signature: string | null;
  mode?: SignatureMode;
  /** Required in `signed-timestamp` mode. */
  timestamp?: string | null;
  toleranceSeconds?: number;
  nowMs?: number;
};

export type VerifyResult = { valid: true; timestamp: number | null } | { valid: false; reason: string };

/** HMAC-SHA256 in lowercase hex. */
export function hmacSha256Hex(secret: string, payload: Uint8Array | string): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

/** The header value GitHub sends: `sha256=<hex>`. */
export function signBody(secret: string, payload: Uint8Array | string): string {
  return `sha256=${hmacSha256Hex(secret, payload)}`;
}

/**
 * Constant-time comparison of two hex digests. Length differences are still
 * compared against a same-length buffer so the comparison does not short-circuit
 * on length alone before doing the work.
 */
export function timingSafeHexEqual(left: string, right: string): boolean {
  if (!/^[0-9a-fA-F]*$/.test(left) || !/^[0-9a-fA-F]*$/.test(right)) return false;
  const a = Buffer.from(left, "hex");
  const b = Buffer.from(right, "hex");
  if (a.length !== b.length) {
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

function parseSignatureHeader(header: string): { algorithm: string; hex: string } | null {
  const separator = header.indexOf("=");
  if (separator <= 0) return null;
  const algorithm = header.slice(0, separator).trim().toLowerCase();
  const hex = header.slice(separator + 1).trim();
  if (algorithm.length === 0 || hex.length === 0) return null;
  return { algorithm, hex };
}

/**
 * Verify a GitHub-style HMAC body signature, or the stricter signed-timestamp
 * variant used for Loom's own internal hook.
 *
 * In `signed-timestamp` mode the signed message is `<unix-seconds>.<body>` and
 * a request outside the tolerance window is rejected even with a valid MAC, so
 * a captured request cannot be replayed later.
 */
export function verifySignature(options: VerifyOptions): VerifyResult {
  const mode: SignatureMode = options.mode ?? "github";
  const header = options.signature;
  if (!header) return { valid: false, reason: "missing signature header" };

  const parsed = parseSignatureHeader(header);
  if (parsed === null) return { valid: false, reason: "malformed signature header" };
  if (parsed.algorithm !== "sha256") return { valid: false, reason: `unsupported algorithm: ${parsed.algorithm}` };
  if (!/^[0-9a-f]{64}$/.test(parsed.hex)) return { valid: false, reason: "malformed signature header" };

  let message: Uint8Array | string = options.body;
  let timestamp: number | null = null;
  if (mode === "signed-timestamp") {
    const raw = options.timestamp;
    if (!raw || !/^\d{1,12}$/.test(raw)) return { valid: false, reason: "missing or invalid timestamp header" };
    timestamp = Number.parseInt(raw, 10);
    const now = options.nowMs ?? Date.now();
    const tolerance = (options.toleranceSeconds ?? 300) * 1000;
    if (Math.abs(now - timestamp * 1000) > tolerance) {
      return { valid: false, reason: "timestamp outside tolerance" };
    }
    const prefix = new TextEncoder().encode(`${raw}.`);
    const combined = new Uint8Array(prefix.length + options.body.length);
    combined.set(prefix, 0);
    combined.set(options.body, prefix.length);
    message = combined;
  }

  const expected = hmacSha256Hex(options.secret, message);
  if (!timingSafeHexEqual(expected, parsed.hex)) return { valid: false, reason: "signature mismatch" };
  return { valid: true, timestamp };
}
