/**
 * The one question asked of a member when a relayed request has no answer (B-054): what to do with
 * it. A channel rather than a component prop, because every gasless call site shares it; the host
 * (components/intents/RelayDecisionHost.jsx) is mounted once.
 *
 * With no host mounted the answer is 'stop': nothing is sent.
 */
let host = null

export function setRelayDecisionHost(ask) {
  host = ask
  return () => {
    if (host === ask) host = null
  }
}

/**
 * @param {{action: string, validBefore: number, canSend: boolean, canCancel: boolean, problem: string|null}} request
 * @returns {Promise<'check'|'send'|'cancel'|'stop'>}
 */
export function askRelayDecision(request) {
  return host ? host(request) : Promise.resolve('stop')
}
