/**
 * Process exit codes are part of the CLI contract: CI and the site deploy script
 * branch on them, so they must not drift.
 */
export const EXIT = {
  ok: 0,
  failure: 1,
  usage: 2,
  verifyFailed: 3,
  guardViolation: 4,
  unauthorized: 5,
  unchanged: 7,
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
  | "network_error";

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

  toJSON(): Record<string, unknown> {
    return { ok: false, code: this.code, message: this.message, detail: this.detail };
  }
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
export function describeError(error: unknown): { code: string; message: string; detail: Record<string, unknown> } {
  if (isLoomError(error)) {
    return { code: error.code, message: error.message, detail: { ...error.detail } };
  }
  if (error instanceof Error) {
    return { code: "unexpected", message: error.message, detail: {} };
  }
  return { code: "unexpected", message: String(error), detail: {} };
}
