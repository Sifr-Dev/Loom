/**
 * Process exit codes are part of the CLI contract: CI and the site deploy script
 * branch on them, so they must not drift.
 */
import { redactText } from "./secrets.ts";

export const EXIT = {
  ok: 0,
  failure: 1,
  usage: 2,
  verifyFailed: 3,
  guardViolation: 4,
  unauthorized: 5,
  /** Some configured repositories could not be read and no previous copy existed. */
  partial: 6,
  unchanged: 7,
  /** Another process holds the store lock. Safe to retry. */
  busy: 8,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export type LoomErrorCode =
  | "usage"
  | "config_invalid"
  | "github_error"
  | "rate_limit_exhausted"
  | "repo_not_public"
  | "repo_invalid"
  | "store_corrupt"
  | "snapshot_missing"
  | "verify_failed"
  | "signature_invalid"
  | "payload_invalid"
  | "trigger_failed"
  | "secret_missing"
  | "secret_detected"
  | "network_error"
  | "cancelled"
  | "partial_failure"
  | "queue_full"
  | "lock_busy"
  | "schema_unsupported";

const EXIT_FOR_CODE: Record<LoomErrorCode, ExitCode> = {
  usage: EXIT.usage,
  config_invalid: EXIT.usage,
  github_error: EXIT.failure,
  rate_limit_exhausted: EXIT.failure,
  repo_not_public: EXIT.guardViolation,
  repo_invalid: EXIT.guardViolation,
  store_corrupt: EXIT.verifyFailed,
  snapshot_missing: EXIT.failure,
  verify_failed: EXIT.verifyFailed,
  signature_invalid: EXIT.unauthorized,
  payload_invalid: EXIT.usage,
  trigger_failed: EXIT.failure,
  secret_missing: EXIT.failure,
  secret_detected: EXIT.failure,
  network_error: EXIT.failure,
  cancelled: EXIT.failure,
  partial_failure: EXIT.partial,
  queue_full: EXIT.busy,
  lock_busy: EXIT.busy,
  schema_unsupported: EXIT.usage,
};

export class LoomError extends Error {
  override name = "LoomError";
  readonly code: LoomErrorCode;
  readonly detail: Readonly<Record<string, unknown>>;

  constructor(code: LoomErrorCode, message: string, detail: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.detail = Object.freeze({ ...detail });
  }

  get exitCode(): ExitCode {
    return EXIT_FOR_CODE[this.code] ?? EXIT.failure;
  }

  /** One sentence an operator can act on, without repeating the error text. */
  get hint(): string | null {
    return hintFor(this.code);
  }

  toJSON(): Record<string, unknown> {
    return {
      ok: false,
      code: this.code,
      message: this.message,
      detail: this.detail,
      ...(this.hint ? { hint: this.hint } : {}),
    };
  }
}

const HINTS: Partial<Record<LoomErrorCode, string>> = {
  github_error: "Check the repository name and GitHub status; run `loom doctor` for configuration.",
  rate_limit_exhausted: "Set GITHUB_TOKEN (or --token-env) to raise the limit, or retry after the reset time.",
  repo_not_public: "Loom only reads public repositories; remove private/internal entries from `repos`.",
  repo_invalid: "Repository entries must be `owner/name` with no path tricks.",
  store_corrupt: "Run `loom verify`; restore the named object or run `loom doctor --fix` for cache-only corruption.",
  snapshot_missing: "Run `loom sync` before `loom diff`/`loom export`, or pass --from none.",
  verify_failed: "Do not deploy a failed store. Re-sync from the source or restore a known-good object.",
  signature_invalid: "Check the webhook secret and that the raw request body was forwarded unchanged.",
  payload_invalid: "Send the raw GitHub webhook body with its original headers.",
  trigger_failed: "The snapshot is committed; the durable outbox will retry on the next sync.",
  secret_missing: "Export the named environment variable; secrets are never read from config files.",
  secret_detected: "A credential-shaped value reached the public payload. Rotate it and fix the source field.",
  network_error: "Check connectivity and the GitHub status page; transient errors are retried.",
  cancelled: "The operation was cancelled by a signal; it is safe to retry.",
  partial_failure: "Some repositories could not be read and had no previous copy; fix access and re-run.",
  queue_full: "The sync queue is saturated; retry after the Retry-After interval.",
  lock_busy: "Another Loom process owns this store; retry after it exits.",
  schema_unsupported: "Run `loom migrate` or upgrade Loom; this build will not silently reinterpret old data.",
};

export function hintFor(code: LoomErrorCode): string | null {
  return HINTS[code] ?? null;
}

export function isLoomError(value: unknown): value is LoomError {
  return value instanceof LoomError;
}

export function usageError(message: string, detail: Record<string, unknown> = {}): LoomError {
  return new LoomError("usage", message, detail);
}

export function configError(message: string, detail: Record<string, unknown> = {}): LoomError {
  return new LoomError("config_invalid", message, detail);
}

export function guardError(message: string, detail: Record<string, unknown> = {}): LoomError {
  return new LoomError("repo_not_public", message, detail);
}

/** Convert anything thrown into a reportable object without leaking secrets. */
export function describeError(error: unknown): {
  code: string;
  message: string;
  detail: Record<string, unknown>;
  hint?: string;
} {
  if (isLoomError(error)) {
    return {
      code: error.code,
      message: redactText(error.message),
      detail: { ...error.detail },
      ...(error.hint ? { hint: error.hint } : {}),
    };
  }
  if (error instanceof Error) {
    return { code: "unexpected", message: redactText(error.message), detail: {} };
  }
  return { code: "unexpected", message: redactText(String(error)), detail: {} };
}
