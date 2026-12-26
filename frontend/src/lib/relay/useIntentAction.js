/**
 * useIntentAction — the enforcement point for the never-stranded rule (spec 035 FR-014, spec 036
 * FR-016/SC-004). Wraps one action's gasless path (probe → sign → relay → poll) and TRANSPARENTLY
 * falls back to the caller's self-submit path (identical on-chain result, user pays gas) whenever the
 * relayer is unset, unhealthy, unavailable (429/503/network/timeout), or the chain cannot carry a
 * payment-class intent (PaymentUnsupportedOnChain, FR-020). `selfSubmit` is therefore MANDATORY — the
 * hook throws at wiring time if it is missing, so no call site can ship a gasless-only dead end.
 *
 * NO ANSWER IS NOT A REFUSAL (B-054). The automatic fallback runs only when the intent was
 * certainly not taken. A post that ends without a settling answer (RelayOutcomeUnknown) goes to
 * `checking`: the gateway and the chain are asked, and if neither settles it the member chooses —
 * check again, send the SAME signed request from their wallet, cancel it, or stop. Until it is
 * settled it is remembered on the device (also once accepted, until confirmed), a standing notice
 * offers to settle it, and the next run of the same action settles it before anything new is signed.
 * An earlier request stands in for a new one only when every parameter, the payment and the contract
 * are equal (sameRequest). Otherwise it is settled on its own and the new one is not sent.
 *
 * Honest status (FR-018/SC-007): the machine is
 *   idle → signing → signed → submitting → (checking →) pending → confirmed | failed | expired | invalidated
 * plus the fallback leg `self-submitting → confirmed | self-submitted`. 'confirmed' is NEVER set
 * before a txHash-bearing confirmed relay status, a mined transaction, or the chain's own event saying
 * the intent was executed. A used nonce alone is not: cancelling uses it too.
 *
 * Activity (spec 031): the provider's feed is poll-sourced with no push API, so lifecycle entries are
 * emitted through the pluggable `onActivity(entry)` callback using the spec-031 ActivityEntry shape
 * (`type ∈ intent-submitted|intent-confirmed|intent-failed|intent-expired|intent-invalidated`,
 * `domain: 'intents'`) — wire it to an ActivitySource aux buffer or a toast, as the call site prefers.
 */
import { OUTCOME_UNRESOLVED, incompleteOutcomeMessage } from '../chains/receiptOutcome'
import { useCallback, useRef, useState } from 'react'
import { makeRelayer } from './intentClient'
import { PaymentUnsupportedOnChain, RelayRejected, RelayerUnavailable } from './errors'
import { showRelayProgress } from './relayDecision'
import { settleIntent } from './settleIntent'
import { NETWORKS } from '../../config/networks'
import {
  chainTime,
  claimSend,
  describeRequest,
  findOut,
  forgetUnsettled,
  listUnsettled,
  markInFlight,
  markUsed,
  readState,
  recordedAt,
  rememberUnsettled,
  sameRequest,
  signerOf,
  subjectOf,
} from './sentIntent'

/** Client lifecycle states (spec 035 data-model.md "Intent Status"). */
export const INTENT_STATUS = {
  IDLE: 'idle',
  SIGNING: 'signing',
  SIGNED: 'signed',
  SUBMITTING: 'submitting',
  CHECKING: 'checking',
  PENDING: 'pending',
  CONFIRMED: 'confirmed',
  FAILED: 'failed',
  EXPIRED: 'expired',
  INVALIDATED: 'invalidated',
  SELF_SUBMITTING: 'self-submitting',
  SELF_SUBMITTED: 'self-submitted',
}

const DEFAULT_POLL_INTERVAL_MS = 4000
const DEFAULT_MAX_POLL_MS = 180000
const DEFAULT_SETTLE_ROUNDS = 3
const DEFAULT_SETTLE_INTERVAL_MS = 3000

export const EARLIER_REQUEST_DONE_MESSAGE =
  'Your earlier request went through. Nothing new was sent. Check it before you do this again.'

/** For a nonce the chain shows as used: that alone does not say whether it was done or cancelled. */
/** A check found it definitely not taken. Nothing is sent for the member: they start it again. */
export const NOT_SENT_MESSAGE =
  'Your request did not go through, and it can no longer go through. You can start it again.'

export const DONE_OR_CANCELLED_MESSAGE =
  'Your earlier request was either done or cancelled, and we cannot tell which yet. Nothing new was sent. ' +
  'Check your history and your wallet activity on this network, then check it again from the notice or dismiss it there.'

const short = (address) => `${String(address).slice(0, 6)}…${String(address).slice(-4)}`
const networkName = (chainId) => NETWORKS[Number(chainId)]?.name || `chain ${chainId}`

/** A check that cannot be made from here. It says what is needed, and never that there is nothing to check. */
function cannotLookMessage(steps) {
  return `This request has not been checked. ${steps}, then check again. Nothing was sent by this, and the request may still go through.`
}

const earlierNotSentMessage = (intent) =>
  `Your earlier request (${describeRequest(intent)}) did not go through. Your new request was not sent. You can start it again.`

const CANCELLED_MESSAGE = 'The request is cancelled and can no longer go through. You can start again.'

/**
 * An error callers already treat as "some of this may have happened" (spec 126): no retry offered,
 * nothing sent again by itself, and `message` shown instead of "failed".
 */
function unsettledError(message) {
  const error = new Error(message)
  error.code = OUTCOME_UNRESOLVED
  error.shortMessage = message
  error.userMessage = message
  return error
}

const clock = (seconds) => new Date(Number(seconds) * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** The relayer gave up, but what was signed can still be carried out. */
function failedButLiveMessage(intent) {
  return (
    `The relayer says your request failed, but what you signed stays valid until ${clock(intent.validBefore)}, ` +
    'and it could still go through. Nothing new is signed until it is settled. Use the notice about it to send it yourself or cancel it.'
  )
}

/** `time` is the chain's block time, or null: the device clock never says that a limit has passed. */
function unansweredMessage(intent, time) {
  const at = clock(intent.validBefore)
  const network = networkName(intent.chainId)
  let state = `It may have been sent. Its time limit on ${network} is ${at}, and we could not read ${network} to tell whether that has passed.`
  if (Number.isFinite(time)) {
    state =
      time > Number(intent.validBefore)
        ? `Its time limit (${at}) has passed, but we could not confirm on ${network} that it did not go through.`
        : `It may have been sent, and it can still go through on ${network} until ${at}.`
  }
  return `We could not confirm your request. ${state} To check it again, use the notice about it, or do the same action here on this device. Nothing new is signed until it is settled.`
}

const ENTRY_SEVERITY = { confirmed: 'success', failed: 'error', expired: 'warning', invalidated: 'info', submitted: 'info' }

/**
 * Build a spec-031 ActivityEntry for an intent lifecycle transition (store-schema.md shape:
 * id/type/message/severity/actionable/createdAt/read + domain/refId).
 * @param {'submitted'|'confirmed'|'failed'|'expired'|'invalidated'} kind
 * @param {{action: string, chainId?: number, intentId?: string, txHash?: string,
 *   uniquenessMarker?: string, message?: string, nowMs?: number}} detail
 * @returns {object} ActivityEntry
 */
export function makeIntentActivityEntry(kind, { action, chainId, intentId, txHash, uniquenessMarker, message, nowMs } = {}) {
  const createdAt = nowMs != null ? nowMs : Date.now()
  const refId = uniquenessMarker || intentId || `${action}:${createdAt}`
  const defaultMessages = {
    submitted: `Gasless ${action} submitted — waiting for on-chain confirmation`,
    confirmed: `Gasless ${action} confirmed on-chain`,
    failed: `Gasless ${action} failed`,
    expired: `Gasless ${action} expired before execution`,
    invalidated: `Gasless ${action} invalidated — it can never execute`,
  }
  return {
    id: `intent:${refId}:${kind}`,
    type: `intent-${kind}`,
    domain: 'intents',
    refId,
    message: message || defaultMessages[kind] || `Gasless ${action}: ${kind}`,
    severity: ENTRY_SEVERITY[kind] || 'info',
    actionable: false,
    createdAt,
    read: false,
    action,
    ...(chainId != null ? { chainId } : {}),
    ...(intentId ? { intentId } : {}),
    ...(txHash ? { txHash } : {}),
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Extract a tx hash from whatever the caller's selfSubmit resolves to (receipt, tx, or raw hash). */
function txHashOf(receipt) {
  if (!receipt) return null
  if (typeof receipt === 'string') return receipt
  return receipt.hash || receipt.transactionHash || receipt.txHash || null
}

/**
 * @param {object} args
 * @param {string} args.action - gateway action name (documents the flow; stamped on activity entries)
 * @param {number} [args.chainId] - active chain (relayer + activity scoping)
 * @param {(...runArgs) => Promise<object>} args.buildIntent - signs and returns the gateway Intent
 *   body (typically a thin wrapper around intentClient.signIntent). May throw
 *   PaymentUnsupportedOnChain to route to self-submit (FR-020).
 * @param {(...runArgs) => Promise<object|string>} args.selfSubmit - MANDATORY fallback: submits the
 *   equivalent transaction from the user's own wallet and resolves with the MINED receipt (or its
 *   hash). Missing ⇒ the hook throws (never-stranded).
 * @param {(nonce: string, intent: object) => Promise<any>} [args.invalidateNonce] - default contract
 *   write for invalidate() (e.g. `(nonce) => registry.invalidateNonce(nonce)`)
 * @param {(entry: object) => void} [args.onActivity] - receives spec-031 ActivityEntry objects at
 *   submitted/confirmed/failed/expired/invalidated transitions
 * @param {number} [args.pollIntervalMs=4000]
 * @param {number} [args.maxPollMs=180000] - polling budget; past it the intent stays 'pending'
 *   (honest — the relayer may still land it) unless its validBefore has passed ('expired')
 * @param {(tx: {to: string, data: string}, intent: object) => Promise<object>} [args.sendTransaction] -
 *   send from the member's wallet on `intent.chainId` and resolve with the MINED receipt. Without
 *   it an unanswered intent can only be checked or left.
 * @param {(...runArgs) => object} [args.wantedFor] - `{ params, value, targetContract }` this run asks for;
 *   without it an unsettled request never stands in
 * @param {(...runArgs) => string} [args.subjectFor] - what this run acts on (`subjectOf(params)`)
 * @param {() => Promise<string|null>} [args.getAccount] - the signing address, without a prompt
 * @param {number} [args.relayTimeoutMs] - override the post's time budget
 * @param {number} [args.settleRounds=3] - times to ask before asking the member
 * @param {number} [args.settleIntervalMs=3000]
 * @returns {{status: string, intent: object|null, result: object|null, error: Error|null,
 *   run: (...args) => Promise<object>, invalidate: (write?: Function) => Promise<void>,
 *   selfSubmitNow: (...args) => Promise<object>, reset: () => void}}
 */
export function useIntentAction({
  action,
  chainId,
  buildIntent,
  selfSubmit,
  invalidateNonce,
  onActivity,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  maxPollMs = DEFAULT_MAX_POLL_MS,
  sendTransaction,
  subjectFor,
  wantedFor,
  getAccount,
  relayTimeoutMs,
  settleRounds = DEFAULT_SETTLE_ROUNDS,
  settleIntervalMs = DEFAULT_SETTLE_INTERVAL_MS,
}) {
  // Never-stranded rule: refuse to wire a gasless flow with no self-submit twin (FR-014).
  if (typeof selfSubmit !== 'function') {
    throw new Error(`useIntentAction(${action || 'unknown'}): selfSubmit is required — every gasless flow must have a self-submit fallback (never-stranded rule)`)
  }
  if (typeof buildIntent !== 'function') {
    throw new Error(`useIntentAction(${action || 'unknown'}): buildIntent is required`)
  }

  const [status, setStatus] = useState(INTENT_STATUS.IDLE)
  const [intent, setIntent] = useState(null)
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)
  // The signed-but-not-yet-relayed intent, kept transient-only (data-model.md: a signed intent lives
  // only in transient state with Invalidate + Self-submit actions). Cleared on confirm/invalidate.
  const unsubmittedRef = useRef(null)
  // The request the last press was about, for `check()`: `earlier` when it was not the one asked for.
  // Kept here because its record can be settled and removed elsewhere (the notice, another tab).
  const aboutRef = useRef(null)
  const about = useCallback((intent, earlier) => {
    aboutRef.current = { intent, earlier, at: recordedAt(intent) }
  }, [])

  const emit = useCallback(
    (kind, detail = {}) => {
      if (typeof onActivity !== 'function') return
      try {
        onActivity(makeIntentActivityEntry(kind, { action, chainId, ...detail }))
      } catch (e) {
        console.warn('[useIntentAction] onActivity callback failed:', e?.message || e)
      }
    },
    [onActivity, action, chainId]
  )

  /** Self-submit leg: only a mined, hash-bearing receipt may show 'confirmed'. */
  const runSelfSubmit = useCallback(
    async (reason, runArgs) => {
      setStatus(INTENT_STATUS.SELF_SUBMITTING)
      try {
        const receipt = await selfSubmit(...runArgs)
        const txHash = txHashOf(receipt)
        unsubmittedRef.current = null
        const res = { via: 'self-submit', reason, txHash }
        setResult(res)
        if (txHash) {
          // A resolved wallet call with a receipt hash = mined → honest 'confirmed'.
          setStatus(INTENT_STATUS.CONFIRMED)
          emit('confirmed', { txHash, message: `${action} confirmed on-chain (self-submitted)` })
        } else {
          // No receipt to verify inclusion with — never claim 'confirmed' (FR-018/SC-007).
          setStatus(INTENT_STATUS.SELF_SUBMITTED)
        }
        return res
      } catch (e) {
        setStatus(INTENT_STATUS.FAILED)
        setError(e)
        // Spec 126: "failed" would be untrue when part of it may have taken effect.
        emit('failed', { message: incompleteOutcomeMessage(e) ?? `${action} failed: ${e?.message || e}` })
        return { via: 'self-submit', reason, error: e }
      }
    },
    [selfSubmit, emit, action]
  )

  /** Ask the gateway and the chain, then the member (settleIntent.js). */
  const settle = useCallback(
    (signed, relayer, options) => {
      setStatus(INTENT_STATUS.CHECKING)
      return settleIntent(signed, {
        relayer,
        sendTransaction,
        rounds: settleRounds,
        intervalMs: settleIntervalMs,
        ...options,
      })
    },
    [sendTransaction, settleRounds, settleIntervalMs]
  )

  /** A mined or chain-recorded intent. */
  const finishDone = useCallback(
    (signed, { intentId, txHash } = {}) => {
      forgetUnsettled(signed)
      unsubmittedRef.current = null
      const res = { via: 'relay', ...(intentId ? { intentId } : {}), txHash: txHash ?? null }
      setResult(res)
      setStatus(INTENT_STATUS.CONFIRMED)
      emit('confirmed', { intentId, txHash, uniquenessMarker: signed.uniquenessMarker })
      return res
    },
    [emit]
  )

  /** Definitely not taken, found by a check the member asked for: cleared, and said. */
  const finishNotSent = useCallback(
    (signed, message = NOT_SENT_MESSAGE) => {
      forgetUnsettled(signed)
      unsubmittedRef.current = null
      const e = new Error(message)
      e.notSent = true
      setStatus(INTENT_STATUS.FAILED)
      setError(e)
      emit('failed', { uniquenessMarker: signed.uniquenessMarker, message })
      return { via: 'relay', error: e }
    },
    [emit]
  )

  const finishUnsettled = useCallback((signed, message) => {
    const e = unsettledError(message)
    // Kept on this device: doing the same action again asks about it before anything is signed, so a
    // surface may leave its button usable.
    e.resumable = true
    setStatus(INTENT_STATUS.PENDING)
    setError(e)
    return { via: 'relay', error: e }
  }, [])

  const finishCancelled = useCallback(
    (signed) => {
      forgetUnsettled(signed)
      unsubmittedRef.current = null
      setStatus(INTENT_STATUS.INVALIDATED)
      emit('invalidated', { uniquenessMarker: signed.uniquenessMarker })
      const error = new Error(CANCELLED_MESSAGE)
      error.cancelled = true
      return { via: 'relay', status: 'invalidated', error }
    },
    [emit]
  )

  /**
   * The chain shows the nonce used and will not say how (yet). Never reported as done, and not
   * forgotten: the events may be readable later, or the member dismisses it from the notice.
   */
  const finishUsed = useCallback((signed) => {
    markUsed(signed)
    unsubmittedRef.current = null
    const e = unsettledError(DONE_OR_CANCELLED_MESSAGE)
    e.resumable = true
    setStatus(INTENT_STATUS.PENDING)
    setError(e)
    return { via: 'relay', error: e }
  }, [])

  /** An outcome the chain states, or null when it states none. */
  const finishFromChain = useCallback(
    (signed, found, intentId) => {
      if (found.state === 'executed') return finishDone(signed, { intentId, txHash: found.txHash })
      if (found.state === 'cancelled') return finishCancelled(signed)
      if (found.state === 'used') return finishUsed(signed)
      return null
    },
    [finishDone, finishCancelled, finishUsed]
  )

  /**
   * Poll an accepted intent to a terminal state or the end of the budget. The record stays until the
   * chain or the relayer settles it: accepted is not done, and the next tap must not make a second.
   */
  const follow = useCallback(
    async (signed, relayer, intentId) => {
      setStatus(INTENT_STATUS.PENDING)
      const read = () => readState(signed, { recordedAt: recordedAt(signed) })
      // A monotonic clock for the budget: a corrected device clock must not end or stretch it.
      const started = performance.now()
      let last
      while (performance.now() - started <= maxPollMs) {
        try {
          last = await relayer.pollStatus(intentId)
        } catch {
          last = null // transient status-check failure — keep polling within the budget
        }
        if (last && last.status === 'confirmed' && last.txHash) return finishDone(signed, { intentId, txHash: last.txHash })
        if (last && (last.status === 'failed' || last.status === 'rejected')) {
          // The engine may have sent it twice; the copy it tracks can revert after the other landed.
          const chain = await read()
          const stated = finishFromChain(signed, chain, intentId)
          if (stated) return stated
          // Still unused and in time: the signature is good, so a next press must not sign another.
          if (chain.state === 'unused') return finishUnsettled(signed, failedButLiveMessage(signed))
          if (chain.state === 'dead') {
            forgetUnsettled(signed)
            const e = new Error(last.reason || `Relayed ${action} ${last.status}`)
            setStatus(INTENT_STATUS.FAILED)
            setError(e)
            emit('failed', { intentId, uniquenessMarker: signed.uniquenessMarker, message: e.message })
            return { via: 'relay', intentId, error: e }
          }
          break // the chain cannot be read: not a verdict
        }
        await sleep(pollIntervalMs)
      }
      // Poll budget exhausted without a terminal status: stay honestly 'pending', unless the chain
      // says it is over.
      const chain = await read()
      const stated = finishFromChain(signed, chain, intentId)
      if (stated) return stated
      if (chain.state === 'dead') {
        forgetUnsettled(signed)
        setStatus(INTENT_STATUS.EXPIRED)
        emit('expired', { intentId, uniquenessMarker: signed.uniquenessMarker })
        return { via: 'relay', intentId, status: 'expired' }
      }
      return { via: 'relay', intentId, status: 'pending' }
    },
    [maxPollMs, pollIntervalMs, finishDone, finishFromChain, finishUnsettled, emit, action]
  )

  /**
   * An earlier run left a signed intent asking for something else. It is settled on its own and NEVER
   * stands in for the request being made now: whatever it turns out to be, the member is told what it was and that
   * the new one was not sent. Resolves null only when it never took effect and nobody was asked, so
   * this run goes ahead.
   */
  const settleEarlier = useCallback(
    async (earlier, relayer) => {
      unsubmittedRef.current = earlier
      about(earlier, true)
      setIntent(earlier)
      const found = await settle(earlier, relayer, { earlier: true, sentAt: recordedAt(earlier) })
      const what = describeRequest(earlier)
      if (found.kind === 'not-sent') {
        if (!found.asked) {
          forgetUnsettled(earlier)
          return null
        }
        return finishNotSent(earlier, earlierNotSentMessage(earlier))
      }
      if (found.kind === 'used') markUsed(earlier)
      else if (found.kind !== 'left') forgetUnsettled(earlier)
      if (found.kind === 'cancelled') {
        const error = new Error(
          `Your earlier request (${what}) is cancelled and can no longer go through. Your new request was not sent. You can start it again.`
        )
        error.cancelled = true
        setStatus(INTENT_STATUS.INVALIDATED)
        setError(error)
        emit('invalidated', { uniquenessMarker: earlier.uniquenessMarker })
        return { via: 'relay', status: 'invalidated', error }
      }
      const message = {
        executed: `${EARLIER_REQUEST_DONE_MESSAGE} It was: ${what}.`,
        used: `${DONE_OR_CANCELLED_MESSAGE} It was: ${what}.`,
        left: `An earlier request is not confirmed yet (${what}). Nothing new was sent. The earlier one may still go through. Settle it before you start a new one.`,
      }[found.kind]
      const error = unsettledError(message)
      error.resumable = true // the button stays: pressing it again is how this is revisited
      setStatus(INTENT_STATUS.PENDING)
      setError(error)
      if (found.kind === 'executed') emit('confirmed', { txHash: found.txHash, uniquenessMarker: earlier.uniquenessMarker })
      return { via: 'relay', error }
    },
    [settle, emit, finishNotSent, about]
  )

  /**
   * An earlier run left unsettled exactly what is being asked for now (every parameter, the payment
   * and the contract), so it may stand in for this run. Resolves null to send it anew.
   */
  const resume = useCallback(
    async (earlier, relayer, subject) => {
      unsubmittedRef.current = earlier
      about(earlier, false)
      setIntent(earlier)
      const found = await settle(earlier, relayer, { followAccepted: true })
      if (found.kind === 'not-sent') {
        // Asked means the member chose to check: that never goes on to sign or send.
        if (found.asked) return finishNotSent(earlier)
        forgetUnsettled(earlier)
        return null
      }
      if (found.kind === 'cancelled') return finishCancelled(earlier)
      if (found.kind === 'used') return finishUsed(earlier)
      if (found.kind === 'accepted') return follow(earlier, relayer, found.intentId)
      if (found.kind === 'left') return finishUnsettled(earlier, unansweredMessage(earlier, await chainTime(earlier.chainId)))
      // Executed. Where nothing names what it was about (a second wager looks like the first), it is
      // not taken for this run's success.
      if (subject) return finishDone(earlier, found)
      forgetUnsettled(earlier)
      const error = unsettledError(EARLIER_REQUEST_DONE_MESSAGE)
      setStatus(INTENT_STATUS.PENDING)
      setError(error)
      return { via: 'relay', error }
    },
    [settle, follow, finishDone, finishCancelled, finishUsed, finishUnsettled, finishNotSent, about]
  )

  const cannotLook = useCallback((steps) => {
    const e = unsettledError(cannotLookMessage(steps))
    e.resumable = true
    setStatus(INTENT_STATUS.PENDING)
    setError(e)
    return { via: 'relay', status: 'cannot-look', error: e }
  }, [])

  /**
   * The record of the request being checked is gone: something else settled or dropped it. The chain
   * and the relayer say which, from any account and network. It is never read as "nothing happened".
   */
  const lookAfterRemoval = useCallback(
    async ({ intent: made, earlier, at }) => {
      setStatus(INTENT_STATUS.CHECKING)
      const found = await findOut(made, makeRelayer(Number(made.chainId)), { sentAt: at })
      if (found.kind === 'executed') {
        if (!earlier) return finishDone(made, found)
        const e = unsettledError(`${EARLIER_REQUEST_DONE_MESSAGE} It was: ${describeRequest(made)}.`)
        setStatus(INTENT_STATUS.PENDING)
        setError(e)
        return { via: 'relay', error: e }
      }
      if (found.kind === 'cancelled') {
        if (!earlier) return finishCancelled(made)
        const e = new Error(
          `Your earlier request (${describeRequest(made)}) is cancelled and can no longer go through. Your new request was not sent. You can start it again.`
        )
        e.cancelled = true
        setStatus(INTENT_STATUS.INVALIDATED)
        setError(e)
        return { via: 'relay', status: 'invalidated', error: e }
      }
      if (found.kind === 'used') return finishUsed(made)
      if (found.kind === 'not-sent') return finishNotSent(made, earlier ? earlierNotSentMessage(made) : undefined)
      // It can still go through, so it is kept again.
      rememberUnsettled(made, at)
      return finishUnsettled(made, unansweredMessage(made, await chainTime(made.chainId)))
    },
    [finishDone, finishCancelled, finishUsed, finishNotSent, finishUnsettled]
  )

  /** Which of these records, if any, asks for exactly what `runArgs` ask; else the oldest. */
  const sameOrOther = useCallback(
    (records, runArgs) => {
      let wanted = null
      try {
        wanted = records.length && wantedFor ? wantedFor(...runArgs) : null
      } catch {
        wanted = null // buildIntent meets the same error and reports it
      }
      const mine = wanted ? records.find((r) => sameRequest(r, wanted)) : undefined
      return { mine, theirs: mine ? undefined : records[0] }
    },
    [wantedFor]
  )

  /** `check()` for the request the last press was about. */
  const checkAbout = useCallback(
    async (made, signerAddress, subject) => {
      if (recordedAt(made.intent) === undefined) return lookAfterRemoval(made)
      const needs = []
      const signedBy = String(signerOf(made.intent))
      if (getAccount && signerAddress?.toLowerCase() !== signedBy.toLowerCase()) needs.push(`connect account ${short(signedBy)}`)
      if (Number(made.intent.chainId) !== Number(chainId)) needs.push(`switch your wallet to ${networkName(made.intent.chainId)}`)
      if (needs.length) return cannotLook(needs.join(' and ').replace(/^./, (c) => c.toUpperCase()))
      const relayer = makeRelayer(chainId)
      if (made.earlier) {
        return (await settleEarlier(made.intent, relayer)) ?? finishNotSent(made.intent, earlierNotSentMessage(made.intent))
      }
      return (await resume(made.intent, relayer, subject || true)) ?? finishNotSent(made.intent)
    },
    [chainId, getAccount, lookAfterRemoval, cannotLook, settleEarlier, resume, finishNotSent]
  )

  /**
   * Execute the action: probe → sign → relay → poll, self-submitting on any availability gap.
   * Arguments are forwarded verbatim to buildIntent and (on fallback) selfSubmit.
   * With `checkOnly`, it asks about an unsettled request for these arguments and does nothing else.
   */
  const execute = useCallback(
    async (runArgs, checkOnly) => {
      setError(null)
      setResult(null)
      setIntent(null)

      const subject = subjectFor ? subjectFor(...runArgs) : ''
      // One at a time, across tabs where the browser can say so.
      const release = await claimSend(`${chainId}:${action}:${subject}`)
      if (!release) {
        // What the other holder is sending need not be what is asked for here: only an equal request
        // may stand in for this one, now or at a later check.
        const signer = getAccount ? await getAccount().catch(() => null) : null
        const records = listUnsettled({ chainId, action, subject, signer })
        const { mine, theirs } = sameOrOther(records, runArgs)
        let message = 'Another request is being sent. Yours was not sent. Wait for it to finish.'
        if (mine) {
          about(mine, false)
          message = 'This request is already being sent. Wait for it to finish.'
        } else if (theirs) {
          about(theirs, true)
          message = `Another request is being sent (${describeRequest(theirs)}). Yours was not sent. Wait for it to finish.`
        } else {
          aboutRef.current = { refused: true, subject }
        }
        const e = unsettledError(message)
        e.resumable = true
        setError(e)
        return { via: 'relay', error: e }
      }
      let posted = null
      try {
        const relayer = makeRelayer(chainId)

        // Before anything else: self-submitting around an unsettled request would send it twice too.
        const signerAddress = getAccount ? await getAccount().catch(() => null) : null
        let made = aboutRef.current
        if (checkOnly) {
          if (made?.refused && made.subject === subject) {
            // Nothing was signed here. Settle what is recorded by now, without borrowing its outcome.
            const records = listUnsettled({ chainId, action, subject, signer: signerAddress })
            const { mine, theirs } = sameOrOther(records, runArgs)
            if (!mine && !theirs) {
              const e = new Error(
                'Your request was not sent, because another one was being sent. Check your history, then start it again if you still need to.'
              )
              e.notSent = true
              setStatus(INTENT_STATUS.FAILED)
              setError(e)
              return { via: 'relay', error: e }
            }
            about(mine ?? theirs, !mine)
            made = aboutRef.current
          }
          if (made?.intent && (!subjectFor || subjectOf(made.intent.params) === subject)) {
            return await checkAbout(made, signerAddress, subject)
          }
          // With no account to look under, "there is nothing" cannot be said.
          if (getAccount && !signerAddress) return cannotLook('Connect the account you made it with')
        } else {
          aboutRef.current = null
        }
        const unsettled = listUnsettled({ chainId, action, subject, signer: signerAddress })
        let wanted = null
        try {
          wanted = unsettled.length && wantedFor ? wantedFor(...runArgs) : null
        } catch {
          wanted = null // buildIntent meets the same error and reports it
        }
        for (const earlier of unsettled) {
          const same = Boolean(wanted && sameRequest(earlier, wanted))
          if (checkOnly && !same) continue
          // A check is about this very request, so done is done even where nothing names its subject.
          const answered = same
            ? await resume(earlier, relayer, subject || checkOnly)
            : await settleEarlier(earlier, relayer)
          if (answered) return answered
          if (checkOnly) return finishNotSent(earlier)
        }
        if (checkOnly) return { via: 'relay', status: 'no-record' }

        // Relayer unset → gasless disabled → self-submit (the dormant-safe default).
        if (!relayer) return await runSelfSubmit('relayer-unset', runArgs)

        // Failed health probe routes to self-submit BEFORE the user signs (FR-016).
        const healthy = await relayer.probeHealth()
        if (!healthy) return await runSelfSubmit('relayer-unhealthy', runArgs)

        setStatus(INTENT_STATUS.SIGNING)
        let signed
        try {
          signed = await buildIntent(...runArgs)
        } catch (e) {
          if (e instanceof PaymentUnsupportedOnChain || e?.code === 'payment_unsupported_on_chain') {
            return await runSelfSubmit('payment-unsupported', runArgs)
          }
          setStatus(INTENT_STATUS.FAILED)
          setError(e)
          return { via: 'relay', error: e }
        }
        unsubmittedRef.current = signed
        setIntent(signed)
        setStatus(INTENT_STATUS.SIGNED)

        setStatus(INTENT_STATUS.SUBMITTING)
        // Written before the post: a tab closed mid-request is a request with no answer.
        posted = signed
        markInFlight(signed)
        rememberUnsettled(signed)
        about(signed, false)
        let accepted
        try {
          accepted = await relayer.relayIntent(signed, ...(relayTimeoutMs ? [{ timeoutMs: relayTimeoutMs }] : []))
        } catch (e) {
          if (e instanceof RelayerUnavailable) {
            forgetUnsettled(signed)
            return await runSelfSubmit(e.code || 'relayer-unavailable', runArgs)
          }
          if (e instanceof PaymentUnsupportedOnChain || e?.code === 'payment_unsupported_on_chain') {
            forgetUnsettled(signed)
            return await runSelfSubmit('payment-unsupported', runArgs)
          }
          if (e instanceof RelayRejected) {
            // A validation verdict: the intent stays unsubmitted — Invalidate and self-submit
            // remain available to the caller.
            forgetUnsettled(signed)
            setStatus(INTENT_STATUS.FAILED)
            setError(e)
            emit('failed', { uniquenessMarker: signed.uniquenessMarker, message: `${action} rejected by relayer: ${e?.reason || e?.message}` })
            return { via: 'relay', error: e }
          }
          // Anything else says nothing about whether it was taken.
          const found = await settle(signed, relayer, { followAccepted: true })
          if (found.kind === 'not-sent') {
            // Only an answer from this press's own checks self-submits. After the member was asked,
            // nothing is sent for them.
            if (found.asked) return finishNotSent(signed)
            forgetUnsettled(signed)
            // The wallet is about to ask for a fee the member did not expect: say why.
            const done = showRelayProgress({ kind: 'fallback', chainId: Number(signed.chainId) })
            try {
              return await runSelfSubmit('relay-not-submitted', runArgs)
            } finally {
              done()
            }
          }
          if (found.kind === 'executed') return finishDone(signed, found)
          if (found.kind === 'cancelled') return finishCancelled(signed)
          if (found.kind === 'used') return finishUsed(signed)
          if (found.kind === 'left') return finishUnsettled(signed, unansweredMessage(signed, await chainTime(signed.chainId)))
          accepted = { intentId: found.intentId }
        }

        // Accepted: the member is told so, and the gateway can report on it. Not yet settled.
        emit('submitted', { intentId: accepted.intentId, uniquenessMarker: signed.uniquenessMarker })

        // Only a txHash-bearing 'confirmed' may render as confirmed (FR-018/SC-007).
        if (accepted.status === 'confirmed' && accepted.txHash) {
          return finishDone(signed, { intentId: accepted.intentId, txHash: accepted.txHash })
        }
        return await follow(signed, relayer, accepted.intentId)
      } finally {
        if (posted) markInFlight(posted, false)
        release()
      }
    },
    [chainId, buildIntent, runSelfSubmit, emit, action, subjectFor, getAccount, relayTimeoutMs, wantedFor, resume, settleEarlier, settle, follow, finishDone, finishCancelled, finishUsed, finishUnsettled, finishNotSent, about, checkAbout, cannotLook, sameOrOther]
  )

  const run = useCallback((...runArgs) => execute(runArgs, false), [execute])
  /** What a button that says it checks may do: never sign, never send by itself. */
  const check = useCallback((...runArgs) => execute(runArgs, true), [execute])

  /**
   * Invalidate the signed-but-unsubmitted intent (FR-006): sends `invalidateNonce(nonce)` (or the
   * token's `cancelAuthorization` — supply it as `write`) so the intent can never execute.
   * @param {(nonce: string, intent: object) => Promise<any>} [write] - overrides the hook-level
   *   invalidateNonce contract write for this call (self-invalidation, user pays gas)
   */
  const invalidate = useCallback(
    async (write) => {
      const pending = unsubmittedRef.current
      if (!pending) throw new Error('useIntentAction.invalidate: no unsubmitted intent to invalidate')
      const writeFn = typeof write === 'function' ? write : invalidateNonce
      if (typeof writeFn !== 'function') {
        throw new Error('useIntentAction.invalidate: a contract write function is required (pass one or configure invalidateNonce)')
      }
      await writeFn(pending.uniquenessMarker, pending)
      unsubmittedRef.current = null
      setStatus(INTENT_STATUS.INVALIDATED)
      emit('invalidated', { uniquenessMarker: pending.uniquenessMarker })
    },
    [invalidateNonce, emit]
  )

  /** Explicit user-chosen "Pay my own gas" escape hatch (e.g. from a signed/failed state). */
  const selfSubmitNow = useCallback((...runArgs) => runSelfSubmit('user-choice', runArgs), [runSelfSubmit])

  const reset = useCallback(() => {
    unsubmittedRef.current = null
    aboutRef.current = null
    setStatus(INTENT_STATUS.IDLE)
    setIntent(null)
    setResult(null)
    setError(null)
  }, [])

  return { status, intent, result, error, run, check, invalidate, selfSubmitNow, reset }
}

export default useIntentAction
