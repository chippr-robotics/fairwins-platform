/**
 * The one question asked of a member when a relayed request has no answer (B-054): what to do with
 * it. A channel rather than a component prop, because every gasless call site shares it; the host
 * (components/intents/RelayDecisionHost.jsx) is mounted once.
 *
 * With no host mounted the answer is 'stop': nothing is sent.
 */
let host = null
let progressHost = null
/** Questions still open: answered 'stop' if their dialog goes away, so no send stays claimed. */
const open = new Set()

export function setRelayDecisionHost(ask, progress = null) {
  host = ask
  progressHost = progress
  return () => {
    if (host === ask) {
      host = null
      progressHost = null
      for (const stop of open) stop('stop')
      open.clear()
    }
  }
}

/**
 * Say what is being waited for while no question is open. Returns the function that takes it down.
 *
 * @param {{kind: 'check'|'send'|'cancel'|'fallback', chainId: number}} progress
 */
export function showRelayProgress(progress) {
  return progressHost ? progressHost(progress) : () => {}
}

/**
 * @param {{action: string, chainId: number, validBefore: number, canSend: boolean, canCancel: boolean, problem: string|null}} request
 *   Optional: `chainTime` (the chain's latest block time in seconds, or null when unread), `accepted` (the relayer has it, unconfirmed), `failed` (it gave up on it), `standalone` (asked from the standing notice).
 *   For a question about a request from before this press: `earlier: true`, `sentAt` (ms)
 *   and `details: {amount, winner, opponent, recipient}` as strings ready to show.
 * @param {{signal?: AbortSignal}} [options] - aborting takes the question down, answered 'stop'
 * @returns {Promise<'check'|'send'|'cancel'|'stop'>}
 */
export function askRelayDecision(request, { signal } = {}) {
  if (!host || signal?.aborted) return Promise.resolve('stop')
  return new Promise((resolve) => {
    open.add(resolve)
    host(request, signal).then((choice) => {
      open.delete(resolve)
      resolve(choice)
    })
  })
}
