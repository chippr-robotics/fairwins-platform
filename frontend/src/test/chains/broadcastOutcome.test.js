/** When may the app say that a signed transaction was NOT sent? (B-115) */
import { describe, it, expect } from 'vitest'
import { createPublicClient, custom, fallback, http, HttpRequestError, keccak256, TimeoutError } from 'viem'
import { Wallet } from 'ethers'
import { broadcastSigned, endpointAnswerOf, isNodeRefusal, watchBroadcast } from '../../lib/chains/broadcastOutcome'
import { providerLike } from '../../lib/chains/ethersCompat'
import { incompleteOutcomeMessage } from '../../lib/chains/receiptOutcome'

const answer = (code, message = 'something') => Object.assign(new Error(message), { code })
/** `error`, `deep` causes down. */
const nested = (error, deep) => {
  let e = error
  for (let i = 0; i < deep; i += 1) e = new Error('wrapper', { cause: e })
  return e
}

describe('isNodeRefusal', () => {
  it.each([-32003, -32600, -32601, -32602, -32004, 3])('code %i is a refusal by itself', (code) => {
    expect(isNodeRefusal(answer(code))).toBe(true)
  })

  it.each([-32603, -32002, -32005, -32010, -32700, 429, 23, -1])('code %i is not, even with words that name a reason', (code) => {
    expect(isNodeRefusal(answer(code))).toBe(false)
    expect(isNodeRefusal(answer(code, 'insufficient funds'))).toBe(false)
  })

  it.each([
    'insufficient funds for gas * price + value',
    'max fee per gas less than block base fee: address 0x…',
    'fee cap higher than 2^256-1',
    'tip higher than fee cap',
    'intrinsic gas too low',
    'intrinsic gas too high',
    'transaction type not valid',
    'nonce has max value',
    'transaction underpriced',
    'Replacement transaction underpriced',
    'fee too low',
    'gas price too low',
    'exceeds block gas limit',
    "Sender doesn't have enough funds to send tx. The max upfront cost is: 2",
    'Transaction maxFeePerGas (1) is too low for the next block, which has a baseFeePerGas of 2',
  ])('-32000 is a refusal when it says "%s"', (words) => {
    expect(isNodeRefusal(answer(-32000, words))).toBe(true)
  })

  it.each(['request timed out', 'header not found', 'nonce too high', 'internal error', ''])('-32000 is not when it says "%s"', (words) => {
    expect(isNodeRefusal(answer(-32000, words))).toBe(false)
  })

  it.each(['Known transaction', 'already known', 'transaction already imported', 'nonce too low', 'AlreadyKnown'])(
    '"%s" is about a transaction the node has, under any code',
    (words) => {
      expect(isNodeRefusal(answer(-32000, words))).toBe(false)
      expect(isNodeRefusal(answer(-32003, words))).toBe(false)
      expect(isNodeRefusal(answer(-32000, `${words}: transaction underpriced`))).toBe(false)
    },
  )

  it.each([
    ['a dropped connection', new Error('socket hang up')],
    ['a dropped connection that names a reason', new Error('insufficient funds')],
    ['a string code', answer('ECONNRESET', 'insufficient funds')],
    ['a timeout', new TimeoutError({ body: {}, url: 'http://node' })],
    ['nothing', undefined],
  ])('%s is not a refusal', (_what, error) => {
    expect(isNodeRefusal(error)).toBe(false)
  })

  it.each([[0, true], [1, true], [7, true], [8, false], [9, false]])('finds the answer %i causes down: %s', (deep, found) => {
    expect(isNodeRefusal(nested(answer(-32003), deep))).toBe(found)
  })

  it.each([400, 429, 503])('an HTTP %i is not a refusal, whatever it carries', (status) => {
    const carried = new HttpRequestError({ url: 'http://node', status, details: 'insufficient funds', cause: answer(-32003) })
    expect(isNodeRefusal(carried)).toBe(false)
  })
})

describe('endpointAnswerOf', () => {
  const said = Object.assign(new HttpRequestError({ url: 'http://node', status: 503 }), { endpointAnswer: 'It said no.' })

  it('finds the sentence under what viem wrapped round it', () => {
    expect(endpointAnswerOf(nested(said, 3))).toBe('It said no.')
  })

  it.each([['an HTTP failure with no such sentence', new HttpRequestError({ url: 'http://node', status: 503 })], ['a refusal', answer(-32003)], ['nothing', undefined]])(
    'is null for %s', (_what, error) => {
      expect(endpointAnswerOf(error)).toBeNull()
    })
})

describe('watchBroadcast', () => {
  const chain = { id: 1, name: 'Test', nativeCurrency: { name: 'E', symbol: 'E', decimals: 18 }, rpcUrls: { default: { http: ['http://node'] } } }
  const leg = (reply) => custom({ request: async ({ params }) => reply(params?.[0]) }, { retryCount: 0 })
  const clientOf = (...replies) => createPublicClient({ chain, transport: fallback(replies.map(leg), { retryCount: 0 }) })
  const refuses = () => { throw answer(-32000, 'transaction underpriced') }
  const hangs = () => { throw new Error('socket hang up') }
  const send = (client, raw) => client.request({ method: 'eth_sendRawTransaction', params: [raw] }).catch((e) => e)

  it.each([
    ['every endpoint refused', [refuses, refuses], true],
    ['the first dropped the connection', [hangs, refuses], false],
    ['the last dropped the connection', [refuses, hangs], false],
  ])('when %s: refused = %s', async (_what, replies, refused) => {
    const client = clientOf(...replies)
    const watch = watchBroadcast(client, () => '0x01')
    const error = await send(client, '0x01')
    expect(watch.refused(error)).toBe(refused)
  })

  it('is not refused when no endpoint was asked', () => {
    expect(watchBroadcast(clientOf(refuses, refuses), () => '0x01').refused(answer(-32003))).toBe(false)
  })

  it('goes by the error itself when there is one endpoint', () => {
    const client = createPublicClient({ chain, transport: http('http://node') })
    const watch = watchBroadcast(client, () => '0x01')
    expect(watch.refused(answer(-32003))).toBe(true)
    watch.stop()
  })

  it('keeps two sends in flight apart, whichever stops first', async () => {
    const client = clientOf((raw) => (raw === '0x02' ? hangs() : refuses()), refuses)
    const one = watchBroadcast(client, () => '0x01')
    const two = watchBroadcast(client, () => '0x02')
    await send(client, '0x02')
    two.stop()
    await send(client, '0x01')
    expect(two.refused()).toBe(false)
    expect(one.refused(), 'told of its own send only, and still told after the other stopped').toBe(true)
  })

  it('is told nothing after it stops', async () => {
    const client = clientOf(refuses, refuses)
    const watch = watchBroadcast(client, () => '0x01')
    watch.stop()
    await send(client, '0x01')
    expect(watch.refused(), 'nothing was collected').toBe(false)
  })
})

describe('what a send screen is given when a signed transaction was handed over and the answer was not a yes', () => {
  const RAW = '0x1234'
  const hash = keccak256(RAW)
  const chain = { id: 1, name: 'Test', nativeCurrency: { name: 'E', symbol: 'E', decimals: 18 }, rpcUrls: { default: { http: ['http://node'] } } }
  const leg = (reply) => custom({
    request: async ({ method, params }) => {
      if (method === 'eth_sendRawTransaction') return reply(params[0])
      throw answer(-32601, 'no such method')
    },
  }, { retryCount: 0 })
  const clientOf = (...replies) =>
    createPublicClient({ chain, transport: replies.length > 1 ? fallback(replies.map(leg), { retryCount: 0 }) : leg(replies[0]) })
  const throws = (e) => () => { throw e }
  const SAID = 'The network endpoint answered with an error (HTTP 503) and said: “busy”.'
  const http503 = () => Object.assign(new HttpRequestError({ url: 'http://node', status: 503 }), { endpointAnswer: SAID })
  const MAY_BE_OUT = `We could not confirm whether this transaction went through. Look for transaction ${hash} in a block explorer before you try again.`

  it('is the hash when the node took it', async () => {
    await expect(broadcastSigned(clientOf(() => hash), RAW)).resolves.toBe(hash)
  })

  it.each([
    ['an HTTP failure, with what the endpoint said', [throws(http503())], `${MAY_BE_OUT} ${SAID}`],
    ['a dropped connection', [throws(new Error('socket hang up'))], MAY_BE_OUT],
    ['a node that says it has it', [throws(answer(-32000, 'already known'))], MAY_BE_OUT],
    ['a failover whose first endpoint went silent', [throws(new Error('socket hang up')), throws(answer(-32000, 'transaction underpriced'))], MAY_BE_OUT],
  ])('says it may have gone out after %s', async (_what, replies, sentence) => {
    const error = await broadcastSigned(clientOf(...replies), RAW).catch((e) => e)
    for (const words of [error.message, error.shortMessage, error.userMessage]) expect(words).toBe(sentence)
    expect(incompleteOutcomeMessage(error), 'so a screen keeps it from being sent twice').toBe(sentence)
    expect(error.broadcast).toEqual({ hash, refused: false })
  })

  it('leaves a refusal as the node gave it', async () => {
    const error = await broadcastSigned(clientOf(throws(answer(-32000, 'transaction underpriced'))), RAW).catch((e) => e)
    expect(error.details).toBe('transaction underpriced')
    expect(incompleteOutcomeMessage(error)).toBeNull()
    expect(error.broadcast).toEqual({ hash, refused: true })
  })

  it('says it also to an ethers signer that broadcasts through our provider', async () => {
    const signer = new Wallet('0x' + '01'.repeat(32), undefined)
    const signed = await signer.signTransaction({ to: '0x' + '22'.repeat(20), value: 1n, nonce: 0, gasLimit: 21000n, gasPrice: 1n, chainId: 1 })
    const error = await providerLike(clientOf(throws(http503()))).broadcastTransaction(signed).catch((e) => e)
    expect(error.shortMessage).toContain(SAID)
    expect(error.broadcast).toEqual({ hash: keccak256(signed), refused: false })
  })
})
