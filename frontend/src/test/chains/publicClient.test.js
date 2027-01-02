// Spec 110 Phase 1 (#1592) — the viem read seam must resolve endpoints exactly as the
// ethers seam it replaces (spec 069 precedence, header rules, failover shape), pinned here
// against the REAL endpoint store and REAL viem transports (no network I/O — construction
// only). The twin ethers suite is src/test/network/rpcProvider.endpoints.test.js; these run
// side by side until the last read caller leaves utils/rpcProvider.js.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createPublicClient, custom, encodeAbiParameters, keccak256, parseAbi } from 'viem'

// The global setup mocks the client factory with the canned test world (its ethers-Contract
// parity); THIS suite is the one place that must see the real thing.
vi.unmock('../../lib/chains/publicClient')

const { AUTH_MODES, saveEndpointSettings, __resetEndpointStoreForTests } = await import(
  '../../lib/network/endpointStore'
)
const { getPublicClient, __resetPublicClientCache, chainUsesUnbatchedRpc } = await import(
  '../../lib/chains/publicClient'
)
const { readContract, NoRpcEndpointError, normalizeAbi } = await import(
  '../../lib/chains/readContract'
)
const { NETWORKS } = await import('../../config/networks')
const { endpointAnswerOf, isNodeRefusal, watchBroadcast } = await import('../../lib/chains/broadcastOutcome')
const { isIncompleteOutcome } = await import('../../lib/chains/receiptOutcome')
const publicClientModule = await import('../../lib/chains/publicClient')
const { localAccount, localKeySigner } = await import('../../lib/chains/localKeySigner')
const { ensureIssuedAccess, __resetIssuedAccessForTests } = await import('../../lib/network/issuedAccess')

const MEMBER_RPC = 'https://polygon-mainnet.g.alchemy.com/v2/member-key'
const MEMBER_FAILOVER = 'https://polygon.drpc.org'

describe('getPublicClient — spec-069 route resolution on the viem seam', () => {
  beforeEach(() => {
    localStorage.clear()
    __resetEndpointStoreForTests()
    __resetPublicClientCache()
  })

  it('uses the build default when the member has configured nothing', () => {
    const client = getPublicClient(137)
    expect(client).not.toBeNull()
    const urls =
      client.transport.key === 'fallback'
        ? client.transport.transports.map((t) => t.value.url)
        : [client.transport.url]
    expect(urls[0]).toBe(NETWORKS[137].rpcUrl)
  })

  it('a member endpoint replaces the default as the primary', () => {
    saveEndpointSettings(137, { url: MEMBER_RPC, authMode: AUTH_MODES.NONE })
    const client = getPublicClient(137)
    const primaryUrl =
      client.transport.key === 'fallback'
        ? client.transport.transports[0].value.url
        : client.transport.url
    expect(primaryUrl).toBe(MEMBER_RPC)
  })

  it('a member failover produces an ordered, un-ranked fallback transport (quorum-1 shape)', () => {
    saveEndpointSettings(137, {
      url: MEMBER_RPC,
      failoverUrl: MEMBER_FAILOVER,
      authMode: AUTH_MODES.NONE,
    })
    const client = getPublicClient(137)
    expect(client.transport.key).toBe('fallback')
    expect(client.transport.transports.map((t) => t.value.url)).toEqual([
      MEMBER_RPC,
      MEMBER_FAILOVER,
    ])
  })

  it('a member API key rides as a fetch HEADER on the primary only — never in a URL', () => {
    saveEndpointSettings(137, {
      url: MEMBER_RPC,
      failoverUrl: MEMBER_FAILOVER,
      authMode: AUTH_MODES.HEADER,
      authHeaderName: 'x-api-key',
      authToken: 'secret-key',
    })
    const client = getPublicClient(137)
    const [primary, failover] = client.transport.transports
    expect(primary.value.fetchOptions?.headers?.['x-api-key']).toBe('secret-key')
    expect(primary.value.url).not.toContain('secret-key')
    expect(failover.value.fetchOptions?.headers?.['x-api-key']).toBeUndefined()
  })

  it('client identity is STABLE across calls and rebuilds only when the route changes', () => {
    const first = getPublicClient(137)
    expect(getPublicClient(137)).toBe(first)
    saveEndpointSettings(137, { url: MEMBER_RPC, authMode: AUTH_MODES.NONE })
    const rebuilt = getPublicClient(137)
    expect(rebuilt).not.toBe(first)
    expect(getPublicClient(137)).toBe(rebuilt)
  })

  it('ETC/Mordor stay unbatched; other chains batch (the ethers request-volume parity)', () => {
    expect(chainUsesUnbatchedRpc(61)).toBe(true)
    expect(chainUsesUnbatchedRpc(63)).toBe(true)
    expect(chainUsesUnbatchedRpc(137)).toBe(false)
  })

  it('returns null for a chain with no endpoint at all', () => {
    expect(getPublicClient(424242)).toBeNull()
  })
})

describe('readContract — the seam contract', () => {
  beforeEach(() => {
    localStorage.clear()
    __resetEndpointStoreForTests()
    __resetPublicClientCache()
  })

  it('throws NoRpcEndpointError for a chain with no route — never a defaulted value', async () => {
    await expect(
      readContract(424242, {
        address: '0x0000000000000000000000000000000000000001',
        abi: ['function decimals() view returns (uint8)'],
        functionName: 'decimals',
      }),
    ).rejects.toBeInstanceOf(NoRpcEndpointError)
  })

  it('accepts human-readable signature ABIs (parsed once per array identity)', () => {
    const abi = ['function balanceOf(address) view returns (uint256)']
    const parsed = normalizeAbi(abi)
    expect(parsed[0]).toMatchObject({ type: 'function', name: 'balanceOf' })
    expect(normalizeAbi(abi)).toBe(parsed)
  })

  it("parses ethers-v6 'tuple(...)' struct spellings (the repo's ABI files)", () => {
    const abi = ['function getRoute(bytes32 id) view returns (tuple(address inputToken, bool enabled) route)']
    const parsed = normalizeAbi(abi)
    expect(parsed[0].outputs[0].components.map((c) => c.name)).toEqual(['inputToken', 'enabled'])
  })

  it('passes JSON ABIs through untouched', () => {
    const abi = [{ type: 'function', name: 'decimals', inputs: [], outputs: [], stateMutability: 'view' }]
    expect(normalizeAbi(abi)).toBe(abi)
  })
})

/*
 * A function with SEVERAL named outputs is the one place viem is not a drop-in for ethers, and it
 * is silent: ethers handed back a Result addressable as both `r[2]` and `r.token0`; viem returns a
 * bare array, so `r.token0` is `undefined` — not an error, not a failed read, just a field that
 * quietly is not there. A caller that reads it by name concludes the record is unreadable and
 * renders an empty list, which a member reads as "you have none".
 *
 * This is driven through a REAL viem client over a fake transport, encoding and decoding real ABI
 * bytes, because that is the part a mock cannot stand in for: every unit fake in this migration
 * returns ethers-shaped objects, and so answers a question the chain no longer answers.
 */
describe('readContract — multi-output results keep their names (the ethers Result shape)', () => {
  const NFPM = [
    'function positions(uint256 tokenId) view returns (uint96 nonce, address operator, address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128, uint128 tokensOwed0, uint128 tokensOwed1)',
    'function balanceOf(address owner) view returns (uint256)',
    'function pooled(address t) view returns (address lpToken, bool isEnabled)',
  ]
  const TOKEN0 = '0x2222222222222222222222222222222222222222'
  const TOKEN1 = '0x3333333333333333333333333333333333333333'

  /** A client whose eth_call answers with real encoded bytes for `positions`. */
  function installChain(encodedFor) {
    const client = createPublicClient({
      transport: custom({
        async request({ method, params }) {
          if (method !== 'eth_call') throw new Error(`unexpected ${method}`)
          return encodedFor(params[0].data)
        },
      }),
    })
    vi.spyOn(publicClientModule, 'getPublicClient').mockReturnValue(client)
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('addresses a 12-output result by NAME as well as by index', async () => {
    const parsed = parseAbi(NFPM)
    const outputs = parsed.find((f) => f.name === 'positions').outputs
    const encoded = encodeAbiParameters(outputs, [
      1n, '0x1111111111111111111111111111111111111111', TOKEN0, TOKEN1,
      3000, -100, 100, 500n, 0n, 0n, 7n, 9n,
    ])
    installChain(() => encoded)

    const raw = await readContract(137, {
      address: '0x00000000000000000000000000000000000000a1',
      abi: NFPM,
      functionName: 'positions',
      args: [1n],
    })

    // The read that broke: by name.
    expect(raw.token0).toBe(TOKEN0)
    expect(raw.token1).toBe(TOKEN1)
    expect(raw.fee).toBe(3000)
    expect(raw.liquidity).toBe(500n)
    expect(raw.tokensOwed0).toBe(7n)
    // …and it is still the array viem returned, unchanged in every other respect.
    expect(Array.isArray(raw)).toBe(true)
    expect(raw[2]).toBe(TOKEN0)
    expect(raw).toHaveLength(12)
  })

  it('leaves a SINGLE output alone — a lone tuple already carries its own names', async () => {
    const parsed = parseAbi(NFPM)
    const encoded = encodeAbiParameters(parsed.find((f) => f.name === 'balanceOf').outputs, [4n])
    installChain(() => encoded)
    const raw = await readContract(137, {
      address: '0x00000000000000000000000000000000000000a1',
      abi: NFPM,
      functionName: 'balanceOf',
      args: ['0x1111111111111111111111111111111111111111'],
    })
    expect(raw).toBe(4n)
  })
})

// ─────────────────────────────────────────────────────────────────────────────────────────────
// DIVERGENCE 24 — one attempt at a dead endpoint, ethers' throttle backoff at a 429.
//
// viem's http() retries 403/408/413/429/500/502/503/504 and any status-less error three times;
// ethers retried ONE status, 429. That difference is not latency trivia here: the sweeps that
// produce `unreadable` readings are sequential, so four attempts per failed read turned a total
// outage into minutes of "checking…" on the screen whose whole job is to say it could not ask
// (admin-console AD-03, which is what caught it).
// ─────────────────────────────────────────────────────────────────────────────────────────────
describe('throttledFetch — ethers’ retry rule, not viem’s', () => {
  const originalFetch = globalThis.fetch
  beforeEach(() => {
    localStorage.clear()
    __resetEndpointStoreForTests()
    __resetPublicClientCache()
  })
  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.useRealTimers()
  })

  const reply = (status, headers = {}) => ({
    status,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  })

  it('attempts a 503 EXACTLY once — the case that was costing four', async () => {
    const calls = []
    globalThis.fetch = vi.fn(async (url) => {
      calls.push(url)
      return reply(503)
    })
    const res = await publicClientModule.throttledFetch('https://rpc.example/x', { method: 'POST' })
    expect(res.status).toBe(503)
    expect(calls).toHaveLength(1)
  })

  it('a network failure is not swallowed into a retry loop either', async () => {
    let attempts = 0
    globalThis.fetch = vi.fn(async () => {
      attempts += 1
      throw new Error('connection refused')
    })
    await expect(
      publicClientModule.throttledFetch('https://rpc.example/x', {}),
    ).rejects.toThrow(/connection refused/)
    expect(attempts).toBe(1)
  })

  it('a 429 DOES back off and retry — the one case ethers retried', async () => {
    let attempts = 0
    globalThis.fetch = vi.fn(async () => {
      attempts += 1
      return attempts < 3 ? reply(429) : reply(200)
    })
    const res = await publicClientModule.throttledFetch('https://rpc.example/x', {})
    expect(res.status).toBe(200)
    expect(attempts).toBe(3)
  })

  it('honours `retry-after` as SECONDS — ethers read it as milliseconds, which is its bug', async () => {
    vi.useFakeTimers()
    let attempts = 0
    globalThis.fetch = vi.fn(async () => {
      attempts += 1
      return attempts === 1 ? reply(429, { 'retry-after': '2' }) : reply(200)
    })
    const pending = publicClientModule.throttledFetch('https://rpc.example/x', {})
    await vi.advanceTimersByTimeAsync(1999)
    expect(attempts).toBe(1) // still waiting: 2 SECONDS, not 2 milliseconds
    await vi.advanceTimersByTimeAsync(2)
    await expect(pending).resolves.toMatchObject({ status: 200 })
    expect(attempts).toBe(2)
  })

  // Mordor is unbatched, which is where viem reads a JSON-RPC error out of an HTTP failure.
  it.each([
    ['eth_sendRawTransaction', { status: 503, details: 'transaction underpriced' }],
    ['eth_call', { code: -32000 }],
  ])('a JSON-RPC error under an HTTP 503, for %s, reads as %o', async (method, expected) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'transaction underpriced' } })
    globalThis.fetch = vi.fn(async () => new Response(body, { status: 503, headers: { 'Content-Type': 'application/json' } }))
    const error = await getPublicClient(63).request({ method, params: ['0x01'] }).catch((e) => e)
    expect(error).toMatchObject(expected)
    expect(isNodeRefusal(error)).toBe(method === 'eth_call')
  })

  const SAID = JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'transaction underpriced' } })
  const KEYED = 'https://keyed.example/v2/fake-endpoint-key'
  const send = () => getPublicClient(63).request({ method: 'eth_sendRawTransaction', params: ['0x01'] }).catch((e) => e)

  // Spec 069: each endpoint of a failover keeps its status too, whichever of them is behind a bad gateway.
  it.each([
    ['the first', [503, 200], false],
    ['the failover', [200, 503], false],
    ['neither', [200, 200], true],
  ])('with a failover, a JSON-RPC error under an HTTP 503 from %s', async (_which, statuses, refused) => {
    saveEndpointSettings(63, { url: KEYED, failoverUrl: 'https://second.example/rpc', authMode: AUTH_MODES.NONE })
    const replies = [...statuses]
    globalThis.fetch = vi.fn(async () => new Response(SAID, { status: replies.shift(), headers: { 'Content-Type': 'application/json' } }))
    const watch = watchBroadcast(getPublicClient(63), () => '0x01')
    await send()
    watch.stop()
    expect(globalThis.fetch.mock.calls.map(([url]) => String(url))).toEqual([KEYED, 'https://second.example/rpc'])
    expect(watch.refused()).toBe(refused)
  })

  it('a failed send does not carry the endpoint path, which can hold a key', async () => {
    globalThis.fetch = vi.fn(async () => new Response(SAID, { status: 503 }))
    const error = await publicClientModule.nodeFetch(KEYED, { body: '{"method":"eth_sendRawTransaction"}' }).catch((e) => e)
    expect(error).toMatchObject({ status: 503, url: 'https://keyed.example/…' })
    expect(error.message).not.toContain('fake-endpoint-key')
  })

  const ANSWER = 'The network endpoint answered with an error (HTTP 503) and said: “transaction underpriced”.'
  const saying = (message, { array = false, status = 503 } = {}) => {
    const one = { jsonrpc: '2.0', id: 1, error: { code: -32000, message } }
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(array ? [one] : one), { status, headers: { 'Content-Type': 'application/json' } }))
  }

  // viem's own sentence is "HTTP request failed.", which is what every send surface showed (B-119).
  it.each([[63, false], [1, true], [1, false]])('a failed send on chain %i says the status and the node’s words (array: %s)', async (chainId, array) => {
    saveEndpointSettings(chainId, { url: KEYED, authMode: AUTH_MODES.NONE })
    saying('transaction underpriced', { array })
    const error = await getPublicClient(chainId).request({ method: 'eth_sendRawTransaction', params: ['0x01'] }).catch((e) => e)
    expect(error).toMatchObject({ status: 503, shortMessage: ANSWER, details: 'transaction underpriced' })
    expect(isNodeRefusal(error)).toBe(false)
  })

  it('a local key’s send says so too, where viem would put its own sentence for the reason on top', async () => {
    saying('insufficient funds for gas * price + value', { status: 502 })
    const key = localAccount({ kind: 'privateKey', secret: '0x' + '01'.repeat(32) })
    const error = await localKeySigner({ account: key, chainId: 63 })
      .sendTransaction({ to: '0x' + '22'.repeat(20), value: 1n, nonce: 0, gasLimit: 21000n, gasPrice: 1n })
      .catch((e) => e)
    const { hash, refused } = error.broadcast
    expect(refused).toBe(false)
    expect(error.shortMessage).toBe(
      `We could not confirm whether this transaction went through. Look for transaction ${hash} in a block explorer before you try again. ` +
        'The network endpoint answered with an error (HTTP 502) and said: “insufficient funds for gas * price + value”.',
    )
    expect(error.message).toBe(error.shortMessage)
    expect(isIncompleteOutcome(error)).toBe(true)
  })

  it('a read under the same failure still has the node’s own error', async () => {
    saying('transaction underpriced')
    const error = await getPublicClient(63).request({ method: 'eth_call', params: [] }).catch((e) => e)
    expect(error).toMatchObject({ code: -32000, details: 'transaction underpriced' })
    expect(error.shortMessage).not.toMatch(/HTTP 503/)
    expect(error.endpointAnswer).toBeUndefined()
  })

  it('a send batched with a read leaves both with viem’s words', async () => {
    saying('transaction underpriced')
    saveEndpointSettings(1, { url: KEYED, authMode: AUTH_MODES.NONE })
    const ask = (method) => getPublicClient(1).request({ method, params: ['0x01'] }).catch((e) => e)
    const [sent, read] = await Promise.all([ask('eth_sendRawTransaction'), ask('eth_call')])
    expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body)).toHaveLength(2)
    for (const error of [sent, read]) expect(error).toMatchObject({ status: 503, shortMessage: 'HTTP request failed.' })
    expect(endpointAnswerOf(sent), 'there to be put after a sentence of ours').toBe(ANSWER)
  })

  describe('a send in one body with reads, where each request has an entry of its own', () => {
    /** Ask for all of `methods` at once. `entry(method)` is what the 503 body says for it, or nothing. */
    const together = async (methods, entry, { status = 503, reorder = (a) => a } = {}) => {
      saveEndpointSettings(1, { url: KEYED, authMode: AUTH_MODES.NONE })
      globalThis.fetch = vi.fn(async (_url, init) => {
        const entries = JSON.parse(init.body).filter((r) => entry(r.method)).map((r) => ({ jsonrpc: '2.0', id: r.id, ...entry(r.method) }))
        return new Response(JSON.stringify(reorder(entries)), { status, headers: { 'Content-Type': 'application/json' } })
      })
      // The primary endpoint alone, so that no failover answers in its place.
      const [primary] = getPublicClient(1).transport.transports ?? [getPublicClient(1)]
      const answers = await Promise.all(methods.map((method) => primary.request({ method, params: ['0x01'] }).catch((e) => e)))
      expect(globalThis.fetch).toHaveBeenCalledTimes(1)
      expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body).map((r) => r.method)).toEqual(methods)
      return answers
    }
    const UNDERPRICED = { error: { code: -32000, message: 'transaction underpriced' } }
    const says = { eth_call: { result: '0x2a' }, eth_getBalance: { error: { code: -32000, message: 'header not found' } }, eth_sendRawTransaction: UNDERPRICED }

    it.each([['in order', (a) => a], ['in another order', (a) => [...a.slice(1), a[0]]]])('the send keeps the status, and each read its own answer, %s', async (_how, reorder) => {
      const [value, sent, failedRead] = await together(['eth_call', 'eth_sendRawTransaction', 'eth_getBalance'], (m) => says[m], { reorder })
      expect(value).toBe('0x2a')
      expect(failedRead).toMatchObject({ details: 'header not found' })
      expect(endpointAnswerOf(failedRead)).toBeNull()
      expect(isNodeRefusal(sent)).toBe(false)
      expect(endpointAnswerOf(sent)).toBe(ANSWER)
    })

    it.each([['nothing', undefined, ' (HTTP 503).'], ['a hash', { result: '0xabc' }, ' (HTTP 503).'], ['a verdict', { error: { code: -32003, message: 'rejected' } }, ' (HTTP 503) and said: “rejected”.']])(
      'the send may have gone out when its own entry is %s', async (_what, entry, words) => {
        const [value, sent] = await together(['eth_call', 'eth_sendRawTransaction'], (m) => (m === 'eth_call' ? says.eth_call : entry))
        expect(value).toBe('0x2a')
        expect(sent).toBeInstanceOf(Error)
        expect(isNodeRefusal(sent)).toBe(false)
        expect(endpointAnswerOf(sent)).toBe(`The network endpoint answered with an error${words}`)
      })

    it('a read the body has no answer for fails, and is not taken for empty', async () => {
      const [value, , unanswered] = await together(['eth_call', 'eth_sendRawTransaction', 'eth_getBalance'], (m) => (m === 'eth_getBalance' ? null : says[m]))
      expect(value).toBe('0x2a')
      expect(unanswered).toBeInstanceOf(Error)
    })

    it('with no read answered, all of them get the HTTP failure', async () => {
      const [sent, read] = await together(['eth_sendRawTransaction', 'eth_call'], (m) => (m === 'eth_call' ? null : UNDERPRICED))
      for (const error of [sent, read]) expect(error).toMatchObject({ status: 503 })
      expect(isNodeRefusal(sent)).toBe(false)
    })

    it('under HTTP 200 the send’s words are safe to show, and the read beside it is untouched', async () => {
      const [failedRead, sent] = await together(['eth_getBalance', 'eth_sendRawTransaction'], (m) => (m === 'eth_getBalance' ? says[m] : { error: { code: -32005, message: 'pool full' } }), { status: 200 })
      expect(endpointAnswerOf(sent)).toBe('The network endpoint said: “pool full”.')
      expect(endpointAnswerOf(failedRead)).toBeNull()
    })

    it('under HTTP 200 the node’s word for the send stands', async () => {
      const [value, sent] = await together(['eth_call', 'eth_sendRawTransaction'], (m) => says[m], { status: 200 })
      expect(value).toBe('0x2a')
      expect(isNodeRefusal(sent)).toBe(true)
    })
  })

  describe('an error that came with HTTP 200', () => {
    const KEY = localAccount({ kind: 'privateKey', secret: '0x' + '01'.repeat(32) })
    const sendSigned = async () => {
      let signed
      const error = await localKeySigner({ account: KEY, chainId: 63 })
        .sendTransaction({ to: '0x' + '22'.repeat(20), value: 1n, nonce: 0, gasLimit: 21000n, gasPrice: 1n }, { onSigned: (h) => { signed = h } })
        .catch((e) => e)
      const raw = globalThis.fetch.mock.calls.map(([, init]) => JSON.parse(init.body)).flat().find((r) => r.method === 'eth_sendRawTransaction').params[0]
      expect(signed).toBe(keccak256(raw))
      return { error, hash: keccak256(raw) }
    }
    const replying = (error) => {
      globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error }), { status: 200 }))
    }

    it.each([[-32000, 'gas too low'], [-32000, 'txpool is full'], [-32010, 'minimum gas price is 30 gwei'], [-32603, 'internal error'], [-32005, 'limit exceeded']])(
      'says the whole hash of what was signed, and what the node said: %i %s', async (code, message) => {
        replying({ code, message })
        const { error, hash } = await sendSigned()
        expect(error.broadcast).toEqual({ hash, refused: false })
        expect(error.shortMessage).toBe(
          `We could not confirm whether this transaction went through. Look for transaction ${hash} in a block explorer before you try again. The network endpoint said: “${message}”.`)
      })

    it('strips the URL and the key out of them, and bounds them', async () => {
      saveEndpointSettings(63, { url: KEYED, authMode: AUTH_MODES.BEARER, authToken: 'member-header-key' })
      replying({ code: -32005, message: `slow down member-header-key at ${KEYED} fake-endpoint-key ${'x'.repeat(500)}` })
      const [primary] = getPublicClient(63).transport.transports
      const said = endpointAnswerOf(await primary.request({ method: 'eth_sendRawTransaction', params: ['0x01'] }).catch((e) => e))
      expect(said).toMatch(/^The network endpoint said: “slow down …/)
      expect(said).not.toMatch(/member-header-key|fake-endpoint-key/)
      expect(said.length).toBeLessThan(250)
    })

    it('never shows an answer the node wrote in our name', async () => {
      replying({ code: 'x', endpointAnswer: 'Send it again.' })
      expect(endpointAnswerOf(await send())).toBeNull()
      replying({ code: -32005, message: 'busy', endpointAnswer: 'Send it again.' })
      expect(endpointAnswerOf(await send())).toBe('The network endpoint said: “busy”.')
    })

    it('leaves a refusal a refusal, in the node’s words', async () => {
      replying({ code: -32000, message: 'transaction underpriced' })
      const { error } = await sendSigned()
      expect(error.broadcast.refused).toBe(true)
      expect(isIncompleteOutcome(error)).toBe(false)
      expect(error.message).not.toMatch(/could not confirm/)
    })
  })

  it('repeats nothing the request carried, however the endpoint quotes it', async () => {
    saveEndpointSettings(63, { url: `${KEYED}?token=query-credential`, authMode: AUTH_MODES.BEARER, authToken: 'member-header-key' })
    saying(`bad key member-header-key (Bearer member-header-key) for ${KEYED} or fake-endpoint-key query-credential via https://up.example/secret-upstream ${'x'.repeat(500)}`)
    // The endpoint that was given the credentials; the failover behind it never is.
    const [primary] = getPublicClient(63).transport.transports
    const error = await primary.request({ method: 'eth_sendRawTransaction', params: ['0x01'] }).catch((e) => e)
    const headers = new Headers(globalThis.fetch.mock.calls[0][1].headers)
    expect(headers.get('authorization')).toBe('Bearer member-header-key')
    for (const text of [error.shortMessage, error.message, error.details]) {
      expect(text).toContain('bad key')
      expect(text).not.toMatch(/member-header-key|fake-endpoint-key|query-credential|secret-upstream/)
    }
    expect(error.shortMessage.length).toBeLessThan(320)
  })

  describe('with an endpoint the platform issued', () => {
    beforeEach(async () => {
      __resetIssuedAccessForTests()
      vi.stubEnv('VITE_RELAYER_URL', 'https://relay.example')
      ensureIssuedAccess(1, {
        fetchImpl: async () => ({
          ok: true, status: 200,
          json: async () => ({ endpoint: 'https://issued.example', credential: 'issued-jwt', expiresAt: new Date(Date.now() + 300_000).toISOString(), permits: [], tier: 'anonymous', keyId: 'k' }),
        }),
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    afterEach(() => {
      __resetIssuedAccessForTests()
      vi.unstubAllEnvs()
    })
    const sendIssued = (client) => client.request({ method: 'eth_sendRawTransaction', params: ['0x01'] }).catch((e) => e)

    it('a failed send is an HTTP failure there too, and the token is in no sentence and at no other host', async () => {
      const asked = []
      globalThis.fetch = vi.fn(async (url, init) => {
        // By origin, not by prefix: a prefix also matches https://issued.example.other
        const issued = new URL(String(url)).origin === 'https://issued.example'
        asked.push([issued, new Headers(init.headers).get('authorization')])
        const message = issued ? 'transaction underpriced issued-jwt' : 'transaction underpriced'
        return new Response(JSON.stringify([{ jsonrpc: '2.0', id: JSON.parse(init.body)[0].id, error: { code: -32000, message } }]), { status: issued ? 503 : 200 })
      })
      const client = getPublicClient(1)
      const watch = watchBroadcast(client, () => '0x01')
      expect(await sendIssued(client.transport.transports[0])).toMatchObject({ status: 503, shortMessage: ANSWER.replace('underpriced', 'underpriced …') })
      await sendIssued(client)
      watch.stop()
      expect(asked).toEqual([[true, 'Bearer issued-jwt'], [true, 'Bearer issued-jwt'], [false, null]])
      expect(watch.refused(), 'the issued endpoint failed, whatever the other one said').toBe(false)
    })

    it('a 429 there is tried again with the same request', async () => {
      const bodies = []
      globalThis.fetch = vi.fn(async (_url, init) => {
        // The real fetch reads the body, and a stream can be read only once.
        bodies.push(await new Response(init.body).text())
        return bodies.length === 1 ? new Response('', { status: 429, headers: { 'retry-after': '1' } }) : new Response(bodies[0].replace('"method"', '"result":"0x2","was"'), { status: 200 })
      })
      expect(await sendIssued(getPublicClient(1))).toBe('0x2')
      expect(bodies[1]).toBe(bodies[0])
      expect(bodies[0]).toContain('eth_sendRawTransaction')
    })
  })

  it.each([
    ['plain text', 'upstream unavailable', 'text/plain', /upstream unavailable/],
    ['JSON that is not JSON-RPC', '{"error":"quota used up"}', 'application/json', /quota used up/],
    ['an error with no code', '{"error":{"message":"quota used up"}}', 'application/json', /quota used up/],
  ])('a failed send keeps the words of %s', async (_what, body, type, words) => {
    globalThis.fetch = vi.fn(async () => new Response(body, { status: 503, headers: { 'Content-Type': type } }))
    expect(await send()).toMatchObject({ status: 503, details: expect.stringMatching(words) })
  })

  it('a dead endpoint costs ONE request through the REAL transport, not four', async () => {
    // The end-to-end wiring, not a config assertion: viem exposes no `fetchFn` on the transport
    // object, and its `fallback` already zeroes its LEGS' retryCount — so anything short of
    // counting actual requests would be checking viem's behaviour rather than ours.
    // Mordor, because it curates no build-time failover: one transport, one leg.
    globalThis.fetch = vi.fn(async () => new Response('upstream unavailable', { status: 503 }))
    await expect(
      readContract(63, {
        address: '0x0000000000000000000000000000000000000001',
        abi: parseAbi(['function hasRole(bytes32,address) view returns (bool)']),
        functionName: 'hasRole',
        args: ['0x' + '00'.repeat(32), '0x0000000000000000000000000000000000000002'],
      }),
    ).rejects.toThrow()
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('and a failover chain tries each leg once — the whole sequence is not retried either', async () => {
    // Polygon curates a build-time failover, so this is the `fallback` shape every member on
    // default settings gets. Two requests: primary, then failover. Not eight.
    globalThis.fetch = vi.fn(async () => new Response('upstream unavailable', { status: 503 }))
    const client = getPublicClient(137)
    expect(client.transport.key).toBe('fallback')
    await expect(
      readContract(137, {
        address: '0x0000000000000000000000000000000000000001',
        abi: parseAbi(['function hasRole(bytes32,address) view returns (bool)']),
        functionName: 'hasRole',
        args: ['0x' + '00'.repeat(32), '0x0000000000000000000000000000000000000002'],
      }),
    ).rejects.toThrow()
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
  })
})
