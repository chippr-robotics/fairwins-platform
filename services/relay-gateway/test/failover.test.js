/**
 * The failover provider against REAL local JSON-RPC servers and real timers (spec 126).
 *
 * Fakes hand the gateway whatever error shape a test imagines; here ethers builds the errors, so
 * what counts as "the account declined" and "the endpoint is dead" is what production would see.
 */
import http from 'node:http'
import { describe, it, expect, afterAll, vi } from 'vitest'
import request from 'supertest'
import { ethers } from 'ethers'
import { createApp } from '../src/server.js'
import { makeFailoverProvider } from '../src/config/providers.js'
import { askAccount, readAccountKey } from '../src/identity/accountKey.js'
import {
  testConfig,
  mockEngine,
  signedIntent,
  signedPaymentIntent,
  signedPoolJoinIntent,
  ORIGIN_SECRET,
  TEST_NOW,
} from './helpers.js'

const MAGIC = '0x1626ba7e' + '0'.repeat(56)
const ONE = '0x' + '0'.repeat(63) + '1'
const ACCOUNT = '0x00000000000000000000000000000000000c0de1'
const RETIRED = `0xef0101${'11'.repeat(20)}`

vi.spyOn(console, 'warn').mockImplementation(() => {})

const servers = []
afterAll(() => servers.forEach((s) => (s.closeAllConnections(), s.close())))

/**
 * One endpoint. `mode` is mutable and read per request:
 *   'ok' | 'hang' | 'http500' | 'reset' | 'garbage' | { error } (a JSON-RPC error object)
 */
async function endpoint(mode = 'ok', { delayMs = 0, code = '0x' } = {}) {
  const ep = { mode, code, hits: 0 }
  const answer = (r) => {
    const data = r.params?.[0]?.data ?? ''
    if (r.method === 'eth_getCode') return ep.code
    if (r.method === 'eth_call') return data.startsWith('0x1626ba7e') ? MAGIC : ONE
    if (r.method === 'eth_getBlockByNumber') return null
    if (r.method === 'eth_estimateGas') return '0x186a0'
    return '0x6fc23ac00'
  }
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => (raw += d))
    req.on('end', () => {
      ep.hits += 1
      if (ep.mode === 'hang') return
      if (ep.mode === 'reset') return res.socket.destroy()
      if (ep.mode === 'http500') return res.writeHead(500).end()
      if (ep.mode === 'garbage') return res.writeHead(200).end('<html>')
      const body = JSON.parse(raw)
      const one = (r) => ({
        jsonrpc: '2.0',
        id: r.id,
        ...(ep.mode.error ? { error: ep.mode.error } : { result: answer(r) }),
      })
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)))
      }, delayMs)
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  servers.push(server)
  ep.url = `http://127.0.0.1:${server.address().port}`
  return ep
}

const failover = (eps, opts = {}) =>
  makeFailoverProvider({ chainId: 137, rpcUrls: eps.map((e) => e.url), noBatch: true }, { timeoutMs: 500, ...opts })

// Each read gets a distinct address: ethers coalesces identical requests for a quarter of a second.
let n = 0
const addr = () => ethers.getAddress(ethers.zeroPadValue(ethers.toBeHex(++n), 20))

// ---- what counts as the account declining ------------------------------------------------------

describe('askAccount against a real JSON-RPC error', () => {
  const ask = async (mode) => {
    const provider = failover([await endpoint(mode)])
    return askAccount(provider, ACCOUNT, ethers.ZeroHash, '0x00')
  }
  const selector = '0x08c379a0' + '0'.repeat(62) + '20'

  it.each([
    ['revert with data, code 3', { code: 3, message: 'execution reverted', data: selector }],
    ['code 3 alone', { code: 3, message: 'VM Exception' }],
    ['revert message, no data', { code: -32000, message: 'execution reverted' }],
    ['invalid opcode', { code: -32000, message: 'invalid opcode: INVALID' }],
    ['out of gas', { code: -32000, message: 'out of gas' }],
    ['hex revert data, silent message', { code: -32000, message: 'VM Exception', data: selector }],
    ['Nethermind', { code: -32015, message: 'VM execution error.', data: 'Reverted 0x08c379a0' }],
  ])('declines on %s', async (_n, error) => {
    expect(await ask({ error })).toBe('invalid')
  })

  it.each([
    ['rate limit', { code: -32005, message: 'rate limit exceeded' }],
    ['header not found', { code: -32000, message: 'header not found' }],
    ['internal error', { code: -32603, message: 'internal error' }],
    ['unknown code and text', { code: -32099, message: 'something else' }],
  ])('is unverifiable on %s', async (_n, error) => {
    expect(await ask({ error })).toBe('unverifiable')
  })

  it.each(['hang', 'http500', 'reset', 'garbage'])('is unverifiable when the endpoint is %s', async (mode) => {
    expect(await ask(mode)).toBe('unverifiable')
  })

  it('a relayed intent answers 503, not 400, to a rate limit on the account call', async () => {
    const node = await endpoint('ok', { code: '0x6001' })
    const inner = failover([node], { timeoutMs: 1000 })
    const provider = {
      ...inner,
      call: (tx) => {
        node.mode = tx.data.startsWith('0x1626ba7e') ? { error: { code: -32005, message: 'rate limit' } } : 'ok'
        return inner.call(tx)
      },
    }
    const config = testConfig()
    const { app } = createApp(config, {
      providers: Object.fromEntries(config.enabledChainIds.map((id) => [id, provider])),
      engineClient: mockEngine(),
      now: () => TEST_NOW,
      auditSink: () => {},
    })
    const res = await request(app)
      .post('/v1/intents')
      .set('X-Origin-Auth', ORIGIN_SECRET)
      .send(await signedIntent(config))
    expect([res.status, res.body.error.code]).toEqual([503, 'chain_unavailable'])
  })
})

// ---- which endpoint is tried first ---------------------------------------------------------------

describe('an endpoint that does not answer is tried last', () => {
  it.each(['hang', 'http500', 'reset', 'garbage'])('after it is %s, and again once the period ends', async (mode) => {
    const [a, b] = [await endpoint(mode), await endpoint()]
    let ms = 0
    const provider = failover([a, b], { demoteMs: 30_000, now: () => ms })
    await provider.getCode(addr())
    expect([a.hits, b.hits]).toEqual([1, 1])
    ms = 29_999
    await provider.getCode(addr())
    expect([a.hits, b.hits]).toEqual([1, 2])
    a.mode = 'ok'
    ms = 30_000
    await provider.getCode(addr())
    expect([a.hits, b.hits]).toEqual([2, 2])
  })

  it.each([
    ['a revert', { code: 3, message: 'execution reverted' }],
    ['a rate-limit error object', { code: -32005, message: 'rate limit' }],
  ])('but not after %s, which is an answer', async (_n, error) => {
    const [a, b] = [await endpoint({ error }), await endpoint()]
    const provider = failover([a, b])
    await provider.call({ to: addr(), data: '0x' })
    await provider.call({ to: addr(), data: '0x' })
    expect([a.hits, b.hits]).toEqual([2, 2])
  })

  it('is still tried when the others fail, and a success restores it', async () => {
    const [a, b] = [await endpoint('http500'), await endpoint()]
    const provider = failover([a, b])
    await provider.getCode(addr())
    a.mode = 'ok'
    // b answers with an error, so it is not demoted and stays ahead of the demoted a.
    b.mode = { error: { code: -32005, message: 'rate limit' } }
    expect(await provider.getCode(addr())).toBe('0x')
    expect([a.hits, b.hits]).toEqual([2, 2])
    b.mode = 'ok'
    await provider.getCode(addr()) // a is back in its configured place
    expect([a.hits, b.hits]).toEqual([3, 2])
  })

  it('a revert is not replaced by the timeout of a demoted endpoint tried after it', async () => {
    const [a, b] = [await endpoint('hang'), await endpoint()]
    const provider = failover([a, b])
    await provider.getCode(addr())
    b.mode = { error: { code: 3, message: 'execution reverted' } }
    expect(await askAccount(provider, addr(), ethers.ZeroHash, '0x00')).toBe('invalid')
    expect(a.hits).toBe(2)
  })

  it('a request already in flight completes while the order changes', async () => {
    const [a, b] = [await endpoint('hang'), await endpoint()]
    const provider = failover([a, b])
    const results = await Promise.all([provider.getCode(addr()), provider.getCode(addr()), provider.getCode(addr())])
    expect(results).toEqual(['0x', '0x', '0x'])
  })

  it('one endpoint behaves as before: tried every time', async () => {
    const a = await endpoint('http500')
    const provider = failover([a])
    await expect(provider.getCode(addr())).rejects.toMatchObject({ code: 'SERVER_ERROR' })
    await expect(provider.getCode(addr())).rejects.toMatchObject({ code: 'SERVER_ERROR' })
    expect(a.hits).toBe(2)
  })

  it('never prints a credential when it demotes', async () => {
    console.warn.mockClear()
    const [a, b] = [await endpoint('http500'), await endpoint()]
    a.url += '/secret-token'
    await failover([a, b]).getCode(addr())
    expect(console.warn).toHaveBeenCalledTimes(1)
    expect(console.warn.mock.calls[0][0]).not.toContain('secret-token')
  })

  // The documented remainder (backlog): two dead out of three cost more than one key-read deadline.
  it('two dead of three: the first key read can expire, later ones are fast', async () => {
    const eps = [await endpoint('hang'), await endpoint('hang'), await endpoint('ok', { code: RETIRED })]
    const provider = failover(eps)
    expect(await readAccountKey(provider, addr(), { deadlineMs: 750 })).toBe('unverifiable')
    await new Promise((r) => setTimeout(r, 500)) // the abandoned read finishes and demotes the second
    expect(await readAccountKey(provider, addr(), { deadlineMs: 750 })).toBe('retired')
  })
})

// ---- the four relayed-intent kinds under a hanging primary, clocks scaled 1:10 ---------------------

describe('a hanging primary does not use up the 12 s submit budget', () => {
  const kinds = {
    'signer-attributed': (config) => signedIntent(config),
    payment: (config) => signedPaymentIntent(config),
    'contract account': (config) =>
      signedIntent(config, { signer: ethers.Wallet.createRandom(), actorAddress: ACCOUNT }),
    'pool join': (config) => signedPoolJoinIntent(config),
  }

  it.each(Object.keys(kinds))('%s relays on the first request and the next', async (kind) => {
    // 400 ms here stands for the 4 s endpoint timeout, so the request clock runs ten times fast.
    const eps = [await endpoint('hang'), await endpoint('ok', { delayMs: 5 })]
    const provider = failover(eps, { timeoutMs: 400 })
    const config = testConfig()
    const engine = mockEngine()
    const { app } = createApp(config, {
      providers: Object.fromEntries(config.enabledChainIds.map((id) => [id, provider])),
      engineClient: engine,
      now: () => TEST_NOW,
      monotonicMs: () => performance.now() * 10,
      auditSink: () => {},
    })
    for (let i = 0; i < 2; i++) {
      const res = await request(app)
        .post('/v1/intents')
        .set('X-Origin-Auth', ORIGIN_SECRET)
        .send(await kinds[kind](config))
      expect(res.status).toBe(202)
    }
    expect(engine.submissions).toHaveLength(2)
  })
})
