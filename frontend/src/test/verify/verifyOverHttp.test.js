/**
 * Verify against real JSON-RPC servers on loopback, through the app's own client factory
 * (`getPublicClient`: member endpoint, then member failover). Nothing between the bytes on the wire
 * and the verdict is faked, because what broke was viem's reading of a reply with no `result`.
 */
import http from 'node:http'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { encodeAbiParameters } from 'viem'
import { clearAllEndpointSettings, saveEndpointSettings } from '../../lib/network/endpointStore'
import { __resetPublicClientCache } from '../../lib/chains/publicClient'
import { verifyOnChain } from '../../lib/verify/verifyMessage'
import { MESSAGE, SIGNATURE, SIGNER_ADDRESS, OTHER_ADDRESS } from '../fixtures/signedMessages'

// The suite's setup mocks this seam for everyone else. Here it is the thing under test.
vi.unmock('../../lib/chains/publicClient')

const RETIRED = `0xef0101${'11'.repeat(20)}`
const CONTRACT = '0x6080604052'
const MAGIC = `0x1626ba7e${'0'.repeat(56)}`
/** Polygon batches its requests and Ethereum Classic does not: two paths through viem's transport. */
const CHAINS = [137, 61]

/** A JSON-RPC server. `reply(method, params)` is the part of the answer after `jsonrpc` and `id`. */
function rpcServer() {
  const s = { reply: () => ({}), status: 200, seen: [] }
  s.server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      if (req.method === 'GET') s.seen.push(`GET ${req.url}`)
      const one = ({ id, method, params }) => {
        s.seen.push(method)
        return { jsonrpc: '2.0', id, ...s.reply(method, params) }
      }
      const call = body ? JSON.parse(body) : {}
      res.writeHead(s.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(Array.isArray(call) ? call.map(one) : one(call)))
    })
  })
  return s
}

/** The suite's setup replaces `fetch` with a stub, so this one speaks HTTP itself. Loopback only. */
const loopbackFetch = (input, init = {}) =>
  new Promise((resolve, reject) => {
    const url = new URL(typeof input === 'string' ? input : input.url)
    if (url.hostname !== '127.0.0.1') return reject(new Error(`not loopback: ${url.hostname}`))
    const req = http.request(url, { method: init.method, headers: Object.fromEntries(new Headers(init.headers)) }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers: { 'content-type': 'application/json' } })))
    })
    req.on('error', reject)
    req.end(init.body)
  })

const primary = rpcServer()
const failover = rpcServer()
const urlOf = (s) => `http://127.0.0.1:${s.server.address().port}`

beforeAll(async () => {
  for (const s of [primary, failover]) await new Promise((ok) => s.server.listen(0, '127.0.0.1', ok))
})
afterAll(async () => {
  for (const s of [primary, failover]) await new Promise((ok) => s.server.close(ok))
})
beforeEach(() => {
  vi.stubGlobal('fetch', loopbackFetch)
  __resetPublicClientCache()
  for (const id of CHAINS) saveEndpointSettings(id, { url: urlOf(primary), failoverUrl: urlOf(failover) })
  for (const s of [primary, failover]) Object.assign(s, { seen: [], status: 200, reply: () => ({}) })
})
afterEach(() => {
  clearAllEndpointSettings()
  vi.unstubAllGlobals()
})

const check = (chainId, address = SIGNER_ADDRESS) =>
  verifyOnChain({ message: MESSAGE, signature: SIGNATURE, address, chainId })
const codeIs = (code, call = {}) => (method) => (method === 'eth_getCode' ? { result: code } : call)

const UNUSABLE = [
  ['no result', {}],
  ['null', { result: null }],
  ['an empty string', { result: '' }],
  ['odd-length hex', { result: '0x0' }],
  ['not hex', { result: 'ef0101' }],
  ['an object', { result: {} }],
]

describe.each(CHAINS)('over HTTP, chain %s', (chainId) => {
  it.each(UNUSABLE)('a code reply with %s is not "no code"', async (_what, answer) => {
    primary.reply = () => answer
    for (const address of [SIGNER_ADDRESS, OTHER_ADDRESS]) {
      const out = await check(chainId, address)
      expect(out).toMatchObject({ status: 'unverifiable', canCheckOnChain: true })
      expect(out.reason).toMatch(/did not give a usable answer/)
      expect(out.reason).toContain(SIGNER_ADDRESS)
    }
    expect(primary.seen).toEqual(['eth_getCode', 'eth_getCode'])
    // viem fails over on an error only. If this changes, the text in message-signing.md does too.
    expect(failover.seen).toEqual([])
  })

  it.each(UNUSABLE)('an ERC-1271 reply with %s is not a refusal', async (_what, answer) => {
    primary.reply = codeIs(CONTRACT, answer)
    for (const address of [SIGNER_ADDRESS, OTHER_ADDRESS]) {
      expect(await check(chainId, address)).toMatchObject({ status: 'unverifiable' })
    }
  })

  it('asks about the latest block, and reads the magic value in either case', async () => {
    const blocks = []
    primary.reply = (method, params) => {
      blocks.push([method, params.at(-1)])
      return { result: method === 'eth_getCode' ? CONTRACT : `0x1626BA7E${'0'.repeat(56)}` }
    }
    expect(await check(chainId, OTHER_ADDRESS)).toMatchObject({ status: 'valid', method: 'erc1271' })
    expect(blocks).toEqual([['eth_getCode', 'latest'], ['eth_call', 'latest']])
  })

  it('a real 0x is "no code"', async () => {
    primary.reply = codeIs('0x')
    expect(await check(chainId)).toMatchObject({ status: 'valid' })
    expect(await check(chainId, OTHER_ADDRESS)).toMatchObject({ status: 'invalid' })
  })

  it('reads a retired key, and a contract account that accepts or answers nothing', async () => {
    primary.reply = codeIs(RETIRED)
    expect(await check(chainId)).toMatchObject({ status: 'invalid', code: 'key-retired' })
    primary.reply = codeIs(CONTRACT, { result: MAGIC })
    expect(await check(chainId, OTHER_ADDRESS)).toMatchObject({ status: 'valid', method: 'erc1271' })
    primary.reply = codeIs(CONTRACT, { result: '0x' })
    expect(await check(chainId, OTHER_ADDRESS)).toMatchObject({ status: 'invalid' })
  })

  it.each([
    ['an HTTP error', () => (primary.status = 503)],
    ['a JSON-RPC error', () => (primary.reply = () => ({ error: { code: -32000, message: 'header not found' } }))],
  ])('fails over on %s', async (_what, breakPrimary) => {
    breakPrimary()
    failover.reply = codeIs(RETIRED)
    expect(await check(chainId)).toMatchObject({ status: 'invalid', code: 'key-retired' })
    expect(primary.seen).toEqual(['eth_getCode'])
    expect(failover.seen).toEqual(['eth_getCode'])
  })

  it('does not follow a contract to a URL of its choosing (CCIP-Read)', async () => {
    const lookup = encodeAbiParameters(
      [{ type: 'address' }, { type: 'string[]' }, { type: 'bytes' }, { type: 'bytes4' }, { type: 'bytes' }],
      [OTHER_ADDRESS, [`${urlOf(failover)}/{sender}/{data}`], '0x', '0x12345678', '0x'],
    )
    primary.reply = codeIs(CONTRACT, {
      error: { code: 3, message: 'execution reverted', data: `0x556f1830${lookup.slice(2)}` },
    })
    expect(await check(chainId, OTHER_ADDRESS)).toMatchObject({ status: 'unverifiable' })
    expect(failover.seen.filter((m) => m !== 'eth_call')).toEqual([])
  })
})
