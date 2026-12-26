/**
 * The one question asked of a member when a relayed request has no answer (B-054): what to do with
 * it. A channel rather than a component prop, because every gasless call site shares it; the host
 * (components/intents/RelayDecisionHost.jsx) is mounted once.
 *
 * With no host mounted the answer is 'stop': nothing is sent.
 */
let host = null
let progressHost = null

export function setRelayDecisionHost(ask, progress = null) {
  host = ask
  progressHost = progress
  return () => {
    if (host === ask) {
      host = null
      progressHost = null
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
 *   Optional, for a question about a request from before this press: `earlier: true`, `sentAt` (ms)
 *   and `details: {amount, winner, opponent, recipient}` as strings ready to show.
 * @returns {Promise<'check'|'send'|'cancel'|'stop'>}
 */
export function askRelayDecision(request) {
  return host ? host(request) : Promise.resolve('stop')
}
