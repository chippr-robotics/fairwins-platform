/**
 * What does an error from sending a passkey operation say about that operation? (B-054)
 *
 * The one place that reads such errors. The type decides first: only a JSON-RPC answer is the
 * bundler's word. A timeout or an HTTP error is nobody's word, and viem puts the page that came with
 * it in `details`, where a proxy's request id ("8c1faa31b0") can spell an EntryPoint code. viem turns
 * that same text into its own "insufficient funds" and "paymaster" classes, so class names of
 * refusals are not read either.
 */
import { OUTCOME_UNRESOLVED } from '../chains/receiptOutcome'

export const SEND_ERROR = Object.freeze({
  UNKNOWN: 'unknown', // no answer, or one we cannot read: a signed operation may have landed
  TAKEN: 'taken', // the nonce or the operation is known already, which is also what a repeat is told
  SPONSOR: 'sponsor', // refused because of the paymaster
  OPERATION: 'operation', // refused because of the operation itself: paying for it changes nothing
  REFUSED: 'refused', // refused, for another reason
  CEREMONY: 'ceremony', // the passkey prompt was closed, stopped or failed
})

const NO_ANSWER = /^(HttpRequest|Timeout|WebSocketRequest|SocketClosed|ResponseBodyTooLarge)Error$/
// The prompt itself, stopped by the member or the system. viem wraps everything a prompt throws in
// `Authentication.SignFailedError`.
const CEREMONY = /^(CeremonyCancelled|CeremonyUnanswered|NotAllowedError|(Authentication\.)?SignFailedError|(WebAuthnP256\.)?CredentialRequestFailedError)$/
// The same, unwrapped. Read after NO_ANSWER: an aborted request is an endpoint that did not answer.
const BARE_CEREMONY = /^(AbortError|SecurityError|NotSupportedError|AuthenticatorUnavailable|CredentialMismatch)$/
// ERC-4337 rejections (see bundlerTransport.js). Not -32602: it is also used for things we cannot name.
const REFUSAL_CODES = new Set([-32500, -32501, -32502, -32503, -32504, -32505, -32506, -32507, -32521])
const SPONSOR_CODES = new Set([-32501, -32504, -32505])

function chainOf(err) {
  const chain = []
  for (let e = err; e && typeof e === 'object' && chain.length < 12; e = e.cause) chain.push(e)
  return chain
}

/** @returns {string} one of `SEND_ERROR` */
export function readSendError(err) {
  const chain = chainOf(err)
  const named = (pattern) => chain.some((e) => pattern.test(e.name))
  if (named(CEREMONY)) return SEND_ERROR.CEREMONY
  if (named(NO_ANSWER) || chain.some((e) => e.code === OUTCOME_UNRESOLVED || e.earlierUnanswered)) return SEND_ERROR.UNKNOWN
  if (named(BARE_CEREMONY)) return SEND_ERROR.CEREMONY
  const answer = chain.find((e) => e.name === 'RpcRequestError')
  if (!answer) return SEND_ERROR.UNKNOWN

  // The bundler's own words. Never `message`: viem writes the whole request into it.
  const text = String(answer.details ?? '')
  if (/\bAA(25|10)\b|invalid account nonce|already known|underpriced/i.test(text)) return SEND_ERROR.TAKEN
  // Before the revert phrases: AA31 arrives as "reverted during simulation with reason: AA31 …".
  if (/\bAA3\d\b|paymaster deposit too low/i.test(text) || SPONSOR_CODES.has(answer.code)) return SEND_ERROR.SPONSOR
  if (
    /\bAA[12]\d\b|execution reverted|reverted with|reverted during simulation|exceeds balance|transfer amount|account validation|out of gas|invalid userop/i.test(
      text
    )
  ) {
    return SEND_ERROR.OPERATION
  }
  return REFUSAL_CODES.has(answer.code) ? SEND_ERROR.REFUSED : SEND_ERROR.UNKNOWN
}

/** The bundler said that it did not take the operation. After anything else, a signed one may land. */
export const refusedOutright = (err) =>
  [SEND_ERROR.SPONSOR, SEND_ERROR.OPERATION, SEND_ERROR.REFUSED].includes(readSendError(err))

/**
 * Is a self-funded attempt worth it (spec 050 FR-007)? Yes for the paymaster, and for an endpoint that
 * did not answer. No when paying cannot help: the operation itself fails, its nonce is used, or the
 * prompt was closed or stopped: a second one is never put up on its own.
 */
export const isSponsorshipUnavailable = (err) =>
  [SEND_ERROR.SPONSOR, SEND_ERROR.REFUSED, SEND_ERROR.UNKNOWN].includes(readSendError(err))
