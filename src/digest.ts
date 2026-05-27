import { canonicalize } from "./canonical.ts";
import { sha256Hex } from "./sha256.ts";

export { sha256Hex };

export const DIGEST_PREFIX = "sha256:";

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
