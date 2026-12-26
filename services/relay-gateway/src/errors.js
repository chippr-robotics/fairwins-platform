/**
 * GatewayError — the single error type surfaced to clients.
 *
 * Error body shape is ALWAYS `{ error: { code, reason } }` (contracts/relay-gateway-api.md).
 * `code` values are the exact enum from the API contract; `reason` is a specific,
 * user-actionable sentence (spec 035 FR-019). Never leak internals or key material.
 */
export class GatewayError extends Error {
  /**
   * @param {number} status HTTP status
   * @param {string} code   machine-readable error code from the API contract
   * @param {string} reason user-actionable reason
   * @param {{retryAfterSec?: number, submission?: 'none'|'unknown'}} [opts] - `submission` says
   *   whether anything may have reached the chain (B-054). Absent on refusals made before the
   *   engine was involved, which are all 'none'.
   */
  constructor(status, code, reason, opts = {}) {
    super(reason)
    this.status = status
    this.code = code
    this.reason = reason
    this.retryAfterSec = opts.retryAfterSec
    this.submission = opts.submission
  }

  toBody() {
    return { error: { code: this.code, reason: this.reason, ...(this.submission ? { submission: this.submission } : {}) } }
  }
}

/**
 * Engine unreachable / persistent non-2xx.
 *
 * `submission` is the part that matters to a member (B-054): 'none' means the engine provably never
 * took the transaction (every attempt failed to connect, or it answered 4xx first time); 'unknown'
 * means it may have. 'unknown' is the default, because claiming 'none' wrongly sends an action twice.
 */
export class EngineUnavailableError extends Error {
  constructor(message, cause, { submission = 'unknown' } = {}) {
    super(message)
    this.name = 'EngineUnavailableError'
    this.cause = cause
    this.submission = submission
  }
}
