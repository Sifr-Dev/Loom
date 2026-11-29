import { createHash } from "node:crypto";

import { canonicalize } from "./canonical.ts";

export const DIGEST_PREFIX = "sha256:";

/** Lowercase hex SHA-256 of a string or byte sequence. */
export function sha256Hex(input: string | Uint8Array): string {
  const hash = createHash("sha256");
  hash.update(input);
  return hash.digest("hex");
}

/** Content address of a JSON value: `sha256:<hex>` over canonical JSON. */
export function digestOf(value: unknown): string {
  return `${DIGEST_PREFIX}${sha256Hex(canonicalize(value))}`;
}

export function isDigest(value: string): boolean {
  return /^sha256:[0-9a-f]{64}$/.test(value);
}

export function assertDigest(value: string): string {
  if (!isDigest(value)) {
    throw new TypeError(`not a Loom digest: ${value}`);
  }
  return value;
}

/** The hex part of a digest, used as a file name. */
export function digestHex(digest: string): string {
  return assertDigest(digest).slice(DIGEST_PREFIX.length);
}

/** Short, human-facing form: `sha256:ab12cd34`. */
export function shortDigest(digest: string, length = 8): string {
  return `${DIGEST_PREFIX}${digestHex(digest).slice(0, length)}`;
}
