/**
 * Settling a posted intent that has no answer (B-054): ask the gateway and the chain, then the member.
 * Outside React, because two places do it: the action that posted it (useIntentAction) and the
 * standing notice (components/intents/UnsettledRequestNotice.jsx).
 */
import { askRelayDecision, showRelayProgress } from './relayDecision'
import { canSendSigned, cancelTransaction, chainTime, detailsOf, findOut, intentTransaction } from './sentIntent'

/** Nothing more will happen to an intent that reads as one of these. */
// `used` ends the questions too: sending or cancelling a used nonce can do nothing.
const FINAL = new Set(['executed', 'cancelled', 'used', 'not-sent'])

/** What the wallet said, short enough to read on a phone. */
function walletProblem(e) {
  if (e?.code === 4001 || e?.code === 'ACTION_REJECTED' || /user (rejected|denied)/i.test(e?.message || '')) {
    return 'You declined it in your wallet, so nothing was sent from your wallet.'
  }
  const said = String(e?.shortMessage || e?.message || '').split('\n')[0]
  const short = said.length > 160 ? `${said.slice(0, 160)}...` : said
  return `Your wallet did not complete it.${short ? ` It said: ${short}` : ''}`
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * @param {object} signed - the intent as posted
 * @param {object} options
 * @param {object} [options.relayer] - a `makeRelayer` handle; without it only the chain is asked
 * @param {Function} [options.sendTransaction] - send from the member's wallet, resolving when mined
 * @param {boolean} [options.followAccepted] - hand an accepted intent back to be polled, unasked
 * @param {boolean} [options.earlier] - the request is from before this press: the dialog says what it was
 * @param {boolean} [options.standalone] - nothing is waiting to carry on afterwards
 * @param {number} [options.sentAt] - when it was posted (ms)
 * @param {AbortSignal} [options.signal] - aborted when whoever asked is gone: no further question
 * @returns {Promise<{kind: 'executed'|'cancelled'|'used'|'not-sent'|'accepted'|'left',
 *   txHash?: string, intentId?: string, asked: boolean}>} `left` is still unsettled
 */
export async function settleIntent(
  signed,
  { relayer, sendTransaction, followAccepted = false, earlier = false, standalone = false, sentAt, signal, rounds = 3, intervalMs = 3000 } = {}
) {
  const chainId = Number(signed.chainId)
  // The one notice on screen while nothing is being asked; replaced at each step, removed at the end.
  let done = () => {}
  const progress = (kind) => {
    done()
    done = kind ? showRelayProgress({ kind, chainId }) : () => {}
  }
  const takeDown = () => progress(null)
  signal?.addEventListener('abort', takeDown, { once: true })
  const settled = (found) => FINAL.has(found.kind) || (followAccepted && found.kind === 'accepted')

  try {
    progress('check')
    let found
    for (let round = 0; round < rounds; round += 1) {
      if (round > 0) await sleep(intervalMs)
      found = await findOut(signed, relayer)
      if (settled(found)) return { ...found, asked: false }
    }
    let problem = null
    for (;;) {
      if (signal?.aborted) return { kind: 'left', asked: false }
      const usable = typeof sendTransaction === 'function'
      const cancel = cancelTransaction(signed)
      // Whether the time limit has passed is the chain's to say; null when it cannot be read.
      const time = await chainTime(chainId)
      if (signal?.aborted) return { kind: 'left', asked: false }
      progress(null)
      const choice = await askRelayDecision({
        action: signed.action,
        chainId,
        validBefore: Number(signed.validBefore),
        chainTime: time,
        canSend: usable && canSendSigned(signed),
        canCancel: usable && !!cancel,
        problem,
        accepted: found.kind === 'accepted',
        ...(found.failed ? { failed: true } : {}),
        ...(standalone ? { standalone } : {}),
        ...(earlier ? { earlier, sentAt, details: detailsOf(signed) } : {}),
      }, { signal })
      if (choice !== 'check' && choice !== 'send' && choice !== 'cancel') return { kind: 'left', asked: true }
      problem = null
      progress(choice)
      if (choice !== 'check') {
        try {
          const receipt = await sendTransaction(choice === 'send' ? intentTransaction(signed) : cancel, signed)
          return choice === 'send'
            ? { kind: 'executed', txHash: receipt?.hash ?? receipt?.transactionHash, asked: true }
            : { kind: 'cancelled', asked: true }
        } catch (e) {
          // Whoever asked has gone while the wallet was open: nothing more to tell them.
          if (signal?.aborted) return { kind: 'left', asked: true }
          // A revert here is often the relayed copy having landed first; the chain says.
          problem = walletProblem(e)
          progress('check')
        }
      }
      found = await findOut(signed, relayer)
      if (settled(found)) return { ...found, asked: true }
      problem ??= 'We checked again and still cannot tell.'
    }
  } finally {
    signal?.removeEventListener('abort', takeDown)
    progress(null)
  }
}
