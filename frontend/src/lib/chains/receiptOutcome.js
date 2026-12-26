/**
 * What did a mined transaction actually do? (spec 126 US3, `contracts/receipt-outcome.md`)
 *
 * An EIP-8141 (type 6) transaction runs several frames, so `status: 0` no longer means "nothing
 * happened": an earlier frame may have moved value before a later one failed. Every other type
 * keeps exactly the meaning its status has always had.
 *
 * The reading is pure. The one network read — the transaction, which alone carries the frame
 * modes — is made by `assertCompleteOutcome`, and only for a type-6 receipt that did not succeed.
 */

export const FRAME_TX_TYPE = 6

export const OUTCOME_KIND = Object.freeze({
  SUCCESS: 'success',
  REVERTED: 'reverted',
  PARTIAL: 'partial',
  UNRESOLVED: 'unresolved',
})

/** Deliberately NOT `CALL_EXCEPTION`: existing code reads that one as "nothing happened". */
export const PARTIAL_EXECUTION = 'PARTIAL_EXECUTION'
export const OUTCOME_UNRESOLVED = 'OUTCOME_UNRESOLVED'

/** How long each of the two extra reads may take before the answer is `unresolved`. */
export const OUTCOME_READ_DEADLINE_MS = 10_000

export const UNRESOLVED_MESSAGE =
  'This transaction did not fully succeed. We could not tell which parts took effect. ' +
  'Check it in a block explorer before you try again.'

const MODES = ['default', 'verify', 'sender', 'proof']
const OUTCOMES = ['succeeded', 'rolledBack', 'failed', 'skipped']
/** The frame modes that can change state. A VERIFY or PROOF success is not an effect. */
const EFFECT_MODES = new Set(['default', 'sender'])

/**
 * `'0x6'` (viem, raw RPC), `6` (ethers), or viem's transaction object, which leaves `type` off a
 * type it does not know and keeps the wire value in `typeHex`.
 */
export function isFrameType(value) {
  const type = value?.typeHex ?? value?.type
  if (typeof type === 'number') return type === FRAME_TX_TYPE
  if (typeof type === 'bigint') return type === BigInt(FRAME_TX_TYPE)
  return typeof type === 'string' && /^0x0*6$/i.test(type)
}

/** `true` succeeded, `false` failed, `null` not stated. Reads viem's and ethers' spellings. */
function statusOf(receipt) {
  const status = receipt?.status
  if (status === 'success' || status === 1 || status === 1n || status === '0x1') return true
  if (status === 'reverted' || status === 0 || status === 0n || status === '0x0') return false
  return null
}

function modeOf(value) {
  if (value == null) return null
  const n = typeof value === 'string' && /^0x[0-9a-f]+$/i.test(value) ? parseInt(value, 16) : value
  return Number.isInteger(n) ? (MODES[n] ?? null) : null
}

/** The per-frame view, or `null` when the two lists are absent or do not line up. */
function readFrames(receipt, transaction) {
  const results = receipt?.frameReceipts
  if (!Array.isArray(results) || results.length === 0) return null
  const declared = transaction?.frames
  if (Array.isArray(declared) && declared.length !== results.length) return null
  if (results.some((r) => !OUTCOMES.includes(r?.outcome))) return null
  return results.map((r, index) => ({
    index,
    mode: Array.isArray(declared) ? modeOf(declared[index]?.mode) : null,
    outcome: r.outcome,
  }))
}

/**
 * @param {object} receipt - viem's, ethers', or the raw RPC object
 * @param {object|null} [transaction] - needed only for a failed type-6 receipt
 * @returns {{kind: 'success'|'reverted'|'partial'|'unresolved', frames: object[]|null, payer: string|null}}
 */
export function readReceiptOutcome(receipt, transaction = null) {
  const status = statusOf(receipt)
  const frameTx = isFrameType(receipt)
  const frames = frameTx ? readFrames(receipt, transaction) : null
  const payer = frameTx ? (receipt?.payer ?? null) : null
  const answer = (kind) => ({ kind, frames, payer })

  if (status === true) return answer(OUTCOME_KIND.SUCCESS)
  if (status === null) return answer(OUTCOME_KIND.UNRESOLVED)
  if (!frameTx) return answer(OUTCOME_KIND.REVERTED)
  if (!frames || frames.some((f) => f.mode === null)) return answer(OUTCOME_KIND.UNRESOLVED)
  const tookEffect = frames.some((f) => EFFECT_MODES.has(f.mode) && f.outcome === 'succeeded')
  return answer(tookEffect ? OUTCOME_KIND.PARTIAL : OUTCOME_KIND.REVERTED)
}

const FAILURE_WORDS = { failed: 'failed', rolledBack: 'was undone', skipped: 'was skipped' }

/** "Steps 1 and 3 of 4" */
function stepList(frames, total) {
  const numbers = frames.map((f) => f.index + 1)
  const last = numbers.pop()
  const list = numbers.length ? `${numbers.join(', ')} and ${last}` : `${last}`
  return `${numbers.length ? 'steps' : 'step'} ${list} of ${total}`
}

const capitalise = (text) => text.charAt(0).toUpperCase() + text.slice(1)

/** The member sentence for a `partial` or `unresolved` reading; `null` for the other two. */
export function describeReceiptOutcome(outcome) {
  if (outcome?.kind === OUTCOME_KIND.UNRESOLVED) return UNRESOLVED_MESSAGE
  if (outcome?.kind !== OUTCOME_KIND.PARTIAL) return null
  const total = outcome.frames.length
  const effects = outcome.frames.filter((f) => EFFECT_MODES.has(f.mode))
  const clauses = [`${capitalise(stepList(effects.filter((f) => f.outcome === 'succeeded'), total))} succeeded`]
  for (const [state, words] of Object.entries(FAILURE_WORDS)) {
    const matching = effects.filter((f) => f.outcome === state)
    if (matching.length === 0) continue
    const verb = matching.length > 1 ? words.replace(/^was /, 'were ') : words
    clauses.push(`${stepList(matching, total)} ${verb}`)
  }
  return `Part of this transaction went through. ${clauses.join('; ')}.`
}

/**
 * The error `waitForReceipt` and its peers throw. `message`, `shortMessage` and `userMessage`
 * all carry the sentence, so whichever a formatter reads it gets the same one.
 */
export function incompleteOutcomeError(outcome, receipt) {
  const message = describeReceiptOutcome(outcome)
  const error = new Error(message)
  error.code = outcome.kind === OUTCOME_KIND.PARTIAL ? PARTIAL_EXECUTION : OUTCOME_UNRESOLVED
  error.shortMessage = message
  error.userMessage = message
  error.reason = null
  error.receipt = receipt
  error.outcome = outcome
  return error
}

/** The incomplete-outcome error in an error or its `cause` chain, or `null`. */
function findIncomplete(error) {
  for (let e = error, i = 0; e && i < 8; e = e.cause, i += 1) {
    if (e.code === PARTIAL_EXECUTION || e.code === OUTCOME_UNRESOLVED) return e
  }
  return null
}

/**
 * Some of this may have taken effect. A catch that asks this and gets `true` must not say that
 * nothing happened, must not offer a retry, and must not send again by itself.
 */
export function isIncompleteOutcome(error) {
  return findIncomplete(error) !== null
}

/** The sentence to show for such an error, or `null` for every other error. */
export function incompleteOutcomeMessage(error) {
  return findIncomplete(error)?.message ?? null
}

/** `read()`, or a rejection once the deadline passes: a hung endpoint must not hang the screen. */
function withinDeadline(read) {
  let timer
  const expired = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('read deadline passed')), OUTCOME_READ_DEADLINE_MS)
  })
  return Promise.race([read(), expired]).finally(() => clearTimeout(timer))
}

/**
 * Throw when a receipt is a type-6 failure that is not provably "nothing happened".
 *
 * A no-op, with no network read, for every other receipt — including a type-6 failure in which
 * nothing took effect, which the caller then handles as the plain revert it is.
 *
 * ethers drops `frameReceipts`, so a receipt without them is re-read through `client`: a viem
 * public client, or a (possibly async) function returning one, so that nothing is resolved for any
 * other receipt. Anything that cannot be read in time leaves the answer `unresolved`.
 */
export async function assertCompleteOutcome(receipt, client) {
  if (!receipt || !isFrameType(receipt) || statusOf(receipt) === true) return
  const hash = receipt.transactionHash ?? receipt.hash
  const reader = async () => (typeof client === 'function' ? client() : client)
  let full = receipt
  if (!Array.isArray(receipt.frameReceipts)) {
    try {
      full = (await withinDeadline(async () => (await reader()).getTransactionReceipt({ hash }))) ?? receipt
    } catch {
      full = receipt
    }
  }
  let transaction
  try {
    transaction = await withinDeadline(async () => (await reader()).getTransaction({ hash }))
  } catch {
    transaction = null
  }
  const outcome = readReceiptOutcome(full, transaction)
  if (outcome.kind === OUTCOME_KIND.PARTIAL || outcome.kind === OUTCOME_KIND.UNRESOLVED) {
    throw incompleteOutcomeError(outcome, receipt)
  }
}
