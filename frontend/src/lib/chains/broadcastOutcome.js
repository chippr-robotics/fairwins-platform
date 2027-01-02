import {
  FeeCapTooHighError,
  FeeCapTooLowError,
  InsufficientFundsError,
  IntrinsicGasTooHighError,
  IntrinsicGasTooLowError,
  NonceMaxValueError,
  NonceTooLowError,
  TipAboveFeeCapError,
  TransactionTypeNotSupportedError,
  keccak256,
} from 'viem'
import { OUTCOME_UNRESOLVED } from './receiptOutcome'

/**
 * Did a send that threw leave a transaction behind?
 *
 * Once a transaction is signed and handed over, silence is not a refusal: the node may have it and the
 * answer may have been lost. So a refusal is only what a node SAID about this transaction, as a
 * JSON-RPC error. This is one half of the answer. The caller must also be told that the node does not
 * know the transaction's hash before it may say that nothing was sent.
 *
 * These codes are a verdict by themselves. Not listed, and so not a refusal: -32603 (a proxy's own
 * failure, and what Hardhat answers for a transaction it has already mined as reverted), -32002 and
 * -32005 (busy, rate limited), and every code we do not know.
 */
const VERDICTS = new Set([
  -32003, // transaction rejected
  -32600, // invalid request
  -32601, // no such method
  -32602, // invalid parameters
  -32004, // method not supported
  3, // execution reverted
])

/*
 * -32000 is what most nodes answer for a refused transaction, and also for "request timed out" and
 * "header not found". So it counts only with words that name a reason to refuse: viem's own patterns
 * for what nodes say, and the ones viem has none for.
 */
const SERVER_ERROR = -32000
const REASONS = [
  ...[
    InsufficientFundsError, FeeCapTooLowError, FeeCapTooHighError, TipAboveFeeCapError, IntrinsicGasTooLowError,
    IntrinsicGasTooHighError, TransactionTypeNotSupportedError, NonceMaxValueError,
  ].map((error) => error.nodeMessage),
  /underpriced|fee too low|gas price too low|exceeds block gas limit/,
  /enough funds to send tx|is too low for the next block/, // Hardhat
]

/** What a node says about a transaction it has, or had: under any code, never a refusal. */
const HAS_IT = [NonceTooLowError.nodeMessage, /already|known transaction/]

/** How many errors deep the answer is looked for: viem wraps a node's answer about five times. */
const DEPTH = 8

function causesOf(error) {
  const chain = []
  for (let e = error; e && chain.length < DEPTH; e = e.cause) chain.push(e)
  return chain
}

const anySays = (chain, patterns) =>
  chain.some((e) => patterns.some((pattern) => pattern.test(String(e.details ?? e.message ?? '').toLowerCase())))

/** Whether the node refused because it already holds another transaction at the same nonce. */
export const isReplacementRefusal = (error) => anySays(causesOf(error), [/replac/])

export function isNodeRefusal(error) {
  const chain = causesOf(error)
  const says = (patterns) => anySays(chain, patterns)

  // A gateway can put a JSON-RPC body under any HTTP failure, and may have passed the request on first.
  if (chain.some((e) => e.status >= 400) || says(HAS_IT)) return false
  const code = chain.find((e) => typeof e.code === 'number')?.code
  return VERDICTS.has(code) || (code === SERVER_ERROR && says(REASONS))
}

/** The sentence `nodeFetch` wrote for what an endpoint said when it answered a send with an error, if it did. */
export const endpointAnswerOf = (error) => causesOf(error).find((e) => e.endpointAnswer)?.endpointAnswer ?? null

/** transport -> the functions told about each answer. viem keeps ONE listener per transport. */
const listeners = new WeakMap()

function subscribe(transport, onAnswer) {
  let all = listeners.get(transport)
  if (!all) {
    all = new Set()
    listeners.set(transport, all)
    transport.onResponse((answer) => all.forEach((tell) => tell(answer)))
  }
  all.add(onAnswer)
  return () => all.delete(onAnswer)
}

/**
 * Collect what each endpoint answered for one raw transaction. With a failover configured (spec 069)
 * the caller sees only the LAST endpoint's answer: the first may have taken the transaction and timed
 * out. `refused(error)` is true only when every endpoint that was asked refused.
 */
export function watchBroadcast(publicClient, rawTransaction) {
  const transport = publicClient.transport
  if (transport?.type !== 'fallback') return { refused: isNodeRefusal, stop() {} }
  const errors = []
  const stop = subscribe(transport, ({ method, params, status, error }) => {
    if (status === 'error' && method === 'eth_sendRawTransaction' && params?.[0] === rawTransaction()) errors.push(error)
  })
  return { refused: () => errors.length > 0 && errors.every(isNodeRefusal), stop }
}

/**
 * What to throw when handing over a signed transaction failed: the ONE place a send error gets its words,
 * for every signer that broadcasts bytes of ours (a recovered key, a hardware wallet, an ethers signer on
 * our provider).
 *
 * A refusal goes on as it is. Anything else may have left a transaction behind, so it must not read as a
 * failure. It carries `OUTCOME_UNRESOLVED`, which every send screen already treats as "do not call this
 * failed and do not send again" (`isIncompleteOutcome`), and one sentence under each name a screen reads.
 * The sentence holds the whole hash, because no screen shows `broadcast.hash` and it is all there is to look
 * the transaction up by.
 * Both carry `broadcast: { hash, refused }`.
 */
export function sendFailure(error, { rawTransaction, refused }) {
  const hash = keccak256(rawTransaction)
  if (refused) return Object.assign(error, { broadcast: { hash, refused } })
  const said = endpointAnswerOf(error)
  const message =
    'We could not confirm whether this transaction went through. ' +
    `Look for transaction ${hash} in a block explorer before you try again.${said ? ` ${said}` : ''}`
  return Object.assign(new Error(message, { cause: error }), {
    code: OUTCOME_UNRESOLVED, shortMessage: message, userMessage: message, reason: null, broadcast: { hash, refused },
  })
}

/** Send a signed transaction through a viem client. Returns its hash, or throws `sendFailure`. */
export async function broadcastSigned(publicClient, rawTransaction) {
  const watch = watchBroadcast(publicClient, () => rawTransaction)
  try {
    return await publicClient.sendRawTransaction({ serializedTransaction: rawTransaction })
  } catch (error) {
    throw sendFailure(error, { rawTransaction, refused: watch.refused(error) })
  } finally {
    watch.stop()
  }
}
