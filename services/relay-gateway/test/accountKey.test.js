/**
 * Retired-key verdicts (spec 126, slice 1).
 *
 * Every verifier in the gateway runs the SAME shared cases
 * (`@fairwins/intent-types/account-code`), over HTTP where it has a route. Signatures are real;
 * only the chain is faked.
 */
import http from 'node:http'
import { describe, it, expect, afterAll, vi } from 'vitest'
import request from 'supertest'
import { ethers } from 'ethers'
import { ACCOUNT_KEY_CASES, NOT_ACCOUNT_CODE, classifyAccountCode } from '@fairwins/intent-types/account-code'
import { createApp } from '../src/server.js'
import { createKillSwitch } from '../src/policy/killswitch.js'
import { makeFailoverProvider } from '../src/config/providers.js'
import { createAccountKeyCache, readAccountKey, askAccount } from '../src/identity/accountKey.js'
import { createGrantVerifier } from '../src/identity/verifiers/grant.js'
import { verifyRevocation, verifyTypedSignature } from '../src/memberApi/auth.js'
import { verifyIntent, parseIntent } from '../src/intent/verify.js'
import { TRANSFER_WITH_AUTHORIZATION_TYPES } from '@fairwins/intent-types'
import {
  testConfig,
  mockProvider,
  mockEngine,
  signedIntent,
  signedPaymentIntent,
  signedPoolJoinIntent,
  wallet,
  ORIGIN_SECRET,
  TEST_NOW,
} from './helpers.js'
import { memberApiProvider, memberToken, revocationBody, MEMBER_API_ENV } from './memberApiHelpers.js'

const MAGIC = '0x1626ba7e' + '0'.repeat(56)
const DECLINE = '0xdeadbeef' + '0'.repeat(56)
const RETIRED = `0xef0101${'11'.repeat(20)}`
const CONTRACT_CODE = '0x6080604052'
const TREASURY = '0x' + '7'.repeat(40)
const CONTRACT_ACCOUNT = '0x00000000000000000000000000000000000c0de1'

const reverted = () =>
  Object.assign(new Error('execution reverted'), {
    code: 'CALL_EXCEPTION',
    info: { error: { code: 3, message: 'execution reverted' } },
  })

/**
 * Wrap a fake provider so the account's code and its ERC-1271 answer are set per test, and every
 * read of either is counted. `state` is mutable so one app can see an outage and then recover.
 */
function chain(base, state = {}) {
  const log = { getCode: [], isValidSignature: 0, calls: 0 }
  const s = { code: '0x', account: undefined, ...state }
  const provider = {
    ...base,
    async getCode(address) {
      log.getCode.push(address)
      if (s.code === null) throw new Error('rpc unreachable')
      return s.code
    },
    async call(tx) {
      log.calls += 1
      if (String(tx?.data).startsWith('0x1626ba7e') && s.account !== undefined) {
        log.isValidSignature += 1
        if (s.account === 'accepts') return MAGIC
        if (s.account === 'declines') return DECLINE
        if (s.account === 'reverts') throw reverted()
        throw new Error('rpc unreachable')
      }
      if (String(tx?.data).startsWith('0x70a08231')) return ethers.toBeHex(1_000_000n, 32)
      return base.call(tx)
    },
  }
  return { provider, log, state: s }
}

const sameEverywhere = (config, provider) => Object.fromEntries(config.enabledChainIds.map((id) => [id, provider]))

function intentApp({ state, providers, deps = {} } = {}) {
  const config = testConfig()
  const c = chain(mockProvider(), state)
  const engine = mockEngine()
  const auditLines = []
  const ctx = createApp(config, {
    providers: providers ?? sameEverywhere(config, c.provider),
    engineClient: engine,
    now: () => TEST_NOW,
    killSwitch: createKillSwitch(false),
    auditSink: (l) => auditLines.push(JSON.parse(l)),
    ...deps,
  })
  const post = (body) => request(ctx.app).post('/v1/intents').set('X-Origin-Auth', ORIGIN_SECRET).send(body)
  return { ...ctx, config, engine, post, auditLines, ...c }
}

function memberApp({ state, env = {}, providerOpts, deps = {} } = {}) {
  const config = testConfig({ ...MEMBER_API_ENV, ...env })
  config.feeRouter = { ...config.feeRouter, address: null }
  const c = chain(memberApiProvider(providerOpts), state)
  const clock = { now: TEST_NOW }
  const engine = mockEngine()
  const { app } = createApp(config, {
    providers: sameEverywhere(config, c.provider),
    engineClient: engine,
    now: () => clock.now,
    killSwitch: createKillSwitch(false),
    auditSink: () => {},
    memberApiFetch: async () => ({ ok: true, status: 200, json: async () => ({ data: { wagers: [] } }) }),
    ...deps,
  })
  const get = (path) => request(app).get(path).set('X-Origin-Auth', ORIGIN_SECRET)
  const post = (path) => request(app).post(path).set('X-Origin-Auth', ORIGIN_SECRET)
  const me = async (token) => get('/v1/member/me').set('Authorization', `Bearer ${token ?? (await memberToken())}`)
  return { app, config, engine, clock, get, post, me, ...c }
}

const X402_ENV = { X402_ENABLED: 'true', X402_CHAIN_ID: '137', X402_PAY_TO: TREASURY }
const paidApp = (opts = {}) => memberApp({ ...opts, env: { ...X402_ENV, ...opts.env } })

const b64 = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64')

async function payment(config, { nonce = ethers.hexlify(ethers.randomBytes(32)), signer = wallet, from } = {}) {
  const c = config.chains[137]
  const domain = { name: c.tokenDomain.name, version: c.tokenDomain.version, chainId: 137, verifyingContract: c.paymentToken }
  const a = { from: from ?? signer.address, to: TREASURY, value: 10_000n, validAfter: 0n, validBefore: BigInt(TEST_NOW + 3600), nonce }
  const signature = await signer.signTypedData(domain, TRANSFER_WITH_AUTHORIZATION_TYPES, a)
  return b64({
    x402Version: 2,
    accepted: { scheme: 'exact', network: 'eip155:137', asset: c.paymentToken, payTo: TREASURY },
    payload: {
      signature,
      authorization: { ...a, value: String(a.value), validAfter: '0', validBefore: String(a.validBefore) },
    },
  })
}

// ---- the rule ----------------------------------------------------------------------------------

describe('classifyAccountCode — the shared rule', () => {
  it.each(ACCOUNT_KEY_CASES.filter((c) => c.code !== null))('$id -> $codeClass', ({ code, codeClass }) => {
    expect(classifyAccountCode(code)).toBe(codeClass)
  })

  it('ignores letter case for a delegation', () => {
    expect(classifyAccountCode(`0xEF0100${'AB'.repeat(20)}`)).toBe('delegated')
  })

  it.each(NOT_ACCOUNT_CODE.map((v) => [String(v), v]))('throws on %s rather than calling it "no code"', (_n, value) => {
    expect(() => classifyAccountCode(value)).toThrow()
  })
})

// ---- the shared cases, through every verifier ---------------------------------------------------

const stateFor = (c) => ({ code: c.code, account: c.account })

describe.each(ACCOUNT_KEY_CASES)('shared case: $id', (c) => {
  const askedTimes = c.codeClass === 'contract' ? 1 : 0

  it('relayed intent, signer-attributed', async () => {
    const ctx = intentApp({ state: stateFor(c) })
    const res = await ctx.post(await signedIntent(ctx.config))
    const want = {
      valid: [202],
      retired: [400, 'signer_key_retired'],
      invalid: [400, 'invalid_signature'],
      unverifiable: [503, 'chain_unavailable'],
    }[c.expected]
    expect(res.status).toBe(want[0])
    expect(res.body.error?.code).toBe(want[1])
    expect(ctx.engine.submissions).toHaveLength(c.expected === 'valid' ? 1 : 0)
    expect(ctx.log.isValidSignature).toBe(askedTimes)
    expect(ctx.log.getCode).toHaveLength(1)
  })

  it('relayed intent, payment class — both signatures match, one read, never ERC-1271', async () => {
    const ctx = intentApp({ state: stateFor(c) })
    const res = await ctx.post(await signedPaymentIntent(ctx.config))
    const want =
      c.codeClass === 'contract'
        ? [400, 'invalid_signature']
        : { valid: [202], retired: [400, 'signer_key_retired'], unverifiable: [503, 'chain_unavailable'] }[c.expected]
    expect(res.status).toBe(want[0])
    expect(res.body.error?.code).toBe(want[1])
    expect(ctx.log.isValidSignature).toBe(0)
    expect(ctx.log.getCode).toHaveLength(1)
  })

  it('member API', async () => {
    const ctx = memberApp({ state: stateFor(c) })
    const res = await ctx.me()
    const want = {
      valid: [200],
      retired: [401, 'key_retired'],
      invalid: [401, 'invalid_signature'],
      unverifiable: [503, 'auth_unverifiable'],
    }[c.expected]
    expect(res.status).toBe(want[0])
    expect(res.body.error?.code).toBe(want[1])
    if (c.codeClass !== 'contract') expect(ctx.log.isValidSignature).toBe(0)
  })

  it('API-key revocation — nothing is recorded unless the verdict is valid', async () => {
    const ctx = memberApp({ state: stateFor(c) })
    const res = await ctx.post('/v1/member/keys/revoke').send(await revocationBody())
    const want = {
      valid: [200],
      retired: [401, 'key_retired'],
      invalid: [401, 'invalid_signature'],
      unverifiable: [503, 'auth_unverifiable'],
    }[c.expected]
    expect(res.status).toBe(want[0])
    expect(res.body.error?.code).toBe(want[1])
    Object.assign(ctx.state, { code: '0x', account: undefined })
    ctx.clock.now += 61
    const after = await ctx.me()
    expect(after.status).toBe(c.expected === 'valid' ? 401 : 200)
  })

  it('API-key identity verifier', async () => {
    const { provider, log } = chain(memberApiProvider(), stateFor(c))
    const verifier = createGrantVerifier({
      referenceProvider: provider,
      revocations: { isRevoked: () => false },
      clockSkewSec: 300,
      maxTtlDays: 90,
      now: () => TEST_NOW,
    })
    const token = await memberToken()
    const out = await verifier.verify({ get: () => `Bearer ${token}` })
    const want = {
      valid: ['accepted', undefined],
      retired: ['rejected', 'key_retired'],
      invalid: ['rejected', 'invalid_signature'],
      unverifiable: ['unverifiable', 'auth_unverifiable'],
    }[c.expected]
    expect([out.outcome, out.detail]).toEqual(want)
    expect(log.isValidSignature).toBe(askedTimes)
  })

  it('x402 payment', async () => {
    const ctx = paidApp({ state: stateFor(c) })
    const res = await ctx.get('/v1/member/fees').set('X-PAYMENT', await payment(ctx.config))
    const want =
      c.codeClass === 'contract'
        ? [402, 'payment_signature_invalid']
        : { valid: [200, undefined], retired: [402, 'payment_key_retired'], unverifiable: [503, 'settlement_unavailable'] }[c.expected]
    expect(res.status).toBe(want[0])
    expect(res.status === 402 ? res.body.error : res.body.error?.code).toBe(want[1])
    expect(ctx.log.isValidSignature).toBe(0)
    expect(ctx.engine.submissions).toHaveLength(res.status === 200 ? 1 : 0)
    // Refused or unreadable: neither screened nor balance-read.
    if (res.status !== 200) expect(ctx.log.calls).toBe(0)
  })
})

// ---- a key that does not match is untouched ------------------------------------------------------

describe('a signature that does not recover to the account reads no code', () => {
  const stranger = ethers.Wallet.createRandom()

  it('relayed intent: not endorsed, and endorsed by the account', async () => {
    for (const [account, status] of [['declines', 400], ['accepts', 202]]) {
      const ctx = intentApp({ state: { code: null, account } })
      const res = await ctx.post(await signedIntent(ctx.config, { signer: stranger, actorAddress: CONTRACT_ACCOUNT }))
      expect(res.status).toBe(status)
      expect(ctx.log.getCode).toHaveLength(0)
    }
  })

  it('payment class', async () => {
    const ctx = intentApp({ state: { code: null } })
    const body = await signedPaymentIntent(ctx.config)
    body.authorization.from = stranger.address
    expect((await ctx.post(body)).status).toBe(400)
    expect(ctx.log.getCode).toHaveLength(0)
  })

  it('member API, revocation and x402', async () => {
    const ctx = paidApp({ state: { code: null, account: 'declines' } })
    const token = await memberToken({ signer: stranger, account: wallet.address })
    expect((await ctx.me(token)).status).toBe(401)
    const body = await revocationBody({ signer: stranger, account: wallet.address })
    expect((await ctx.post('/v1/member/keys/revoke').send(body)).status).toBe(401)
    const paid = await ctx.get('/v1/member/fees').set('X-PAYMENT', await payment(ctx.config, { signer: stranger, from: wallet.address }))
    expect(paid.body.error).toBe('payment_signature_invalid')
    expect(ctx.log.getCode).toHaveLength(0)
  })
})

// ---- the account's answer on a matched signature -------------------------------------------------

describe('class `contract`: the ERC-1271 call itself', () => {
  it.each([
    ['reverts', 400, 'invalid_signature', 401],
    ['unreachable', 503, 'chain_unavailable', 503],
  ])('%s', async (account, intentStatus, intentCode, memberStatus) => {
    const ctx = intentApp({ state: { code: CONTRACT_CODE, account } })
    const res = await ctx.post(await signedIntent(ctx.config))
    expect([res.status, res.body.error.code]).toEqual([intentStatus, intentCode])

    const m = memberApp({ state: { code: CONTRACT_CODE, account } })
    expect((await m.me()).status).toBe(memberStatus)
  })

  it('never says the signature did not recover — it did', async () => {
    const ctx = intentApp({ state: { code: CONTRACT_CODE, account: 'declines' } })
    const reasons = [
      (await ctx.post(await signedIntent(ctx.config))).body.error.reason,
      (await ctx.post(await signedPaymentIntent(ctx.config))).body.error.reason,
    ]
    const m = paidApp({ state: { code: CONTRACT_CODE, account: 'declines' }, env: { X402_PRICE_READ: '0' } })
    reasons.push((await m.me()).body.error.reason)
    const p = paidApp({ state: { code: CONTRACT_CODE, account: 'declines' } })
    reasons.push((await p.get('/v1/member/fees').set('X-PAYMENT', await payment(p.config))).body.errorReason)
    for (const reason of reasons) {
      expect(reason).toMatch(/matched the key/)
      expect(reason).toMatch(/contract account/)
      expect(reason).not.toMatch(/not recover/)
    }
  })

  it('the retired reason names the network and suggests no other use of the key', async () => {
    const ctx = intentApp({ state: { code: RETIRED } })
    const p = paidApp({ state: { code: RETIRED } })
    const reasons = [
      (await ctx.post(await signedIntent(ctx.config))).body.error.reason,
      (await p.me()).body.error?.reason ?? (await p.me()).body.errorReason,
      (await p.get('/v1/member/fees').set('X-PAYMENT', await payment(p.config))).body.errorReason,
    ]
    for (const reason of reasons) {
      expect(reason).toMatch(/turned its original key off on polygon/i)
      expect(reason).not.toMatch(/self-submit/i)
    }
  })
})

// ---- relayed intents: what a refusal leaves behind -----------------------------------------------

describe('relayed intents', () => {
  it.each([
    ['retired', RETIRED],
    ['unreadable', null],
  ])('%s leaves no reservation, record, quota hit or engine call', async (_n, code) => {
    const config = testConfig()
    config.quotas = { ...config.quotas, signerPerWindow: 1 }
    const c = chain(mockProvider(), { code })
    const engine = mockEngine()
    const { app, store } = createApp(config, {
      providers: sameEverywhere(config, c.provider),
      engineClient: engine,
      now: () => TEST_NOW,
      killSwitch: createKillSwitch(false),
      auditSink: () => {},
    })
    const post = (body) => request(app).post('/v1/intents').set('X-Origin-Auth', ORIGIN_SECRET).send(body)
    const intent = await signedIntent(config)
    await post(intent)
    expect(engine.submissions).toHaveLength(0)
    expect(store.inFlightCount()).toBe(0)
    c.state.code = '0x'
    expect((await post(intent)).status).toBe(202)
  })

  it('reads the chain the intent is for; a key retired on another chain is still accepted', async () => {
    const config = testConfig()
    const polygon = chain(mockProvider(), { code: '0x' })
    const amoy = chain(mockProvider(), { code: RETIRED })
    const ctx = intentApp({ providers: { ...sameEverywhere(config, polygon.provider), 80002: amoy.provider } })
    expect((await ctx.post(await signedIntent(ctx.config, { chainId: 137 }))).status).toBe(202)
    expect(amoy.log.getCode).toHaveLength(0)
    const res = await ctx.post(await signedIntent(ctx.config, { chainId: 80002 }))
    expect(res.body.error.code).toBe('signer_key_retired')
    expect(polygon.log.getCode).toHaveLength(1)
  })

  it('reads fresh every time', async () => {
    const ctx = intentApp({})
    await ctx.post(await signedIntent(ctx.config))
    ctx.state.code = RETIRED
    const res = await ctx.post(await signedIntent(ctx.config))
    expect(res.body.error.code).toBe('signer_key_retired')
    expect(ctx.log.getCode).toHaveLength(2)
  })

  it('a money-only forwarder (pool join) is covered too', async () => {
    const ctx = intentApp({ state: { code: RETIRED } })
    const res = await ctx.post(await signedPoolJoinIntent(ctx.config))
    expect(res.body.error.code).toBe('signer_key_retired')
  })

  it('verifyIntent with no provider refuses a match as unreadable', async () => {
    const config = testConfig()
    const intent = parseIntent(await signedIntent(config))
    await expect(verifyIntent(intent, config.chains[137], config, TEST_NOW)).rejects.toMatchObject({
      status: 503,
      code: 'chain_unavailable',
    })
  })

  // Mismatch path (backlog B-055): a transport failure is not a forged signature.
  it('a mismatch whose ERC-1271 call cannot be made is 503, and a revert is still 400', async () => {
    const stranger = ethers.Wallet.createRandom()
    for (const [account, want] of [['unreachable', 503], ['reverts', 400]]) {
      const ctx = intentApp({ state: { account } })
      const res = await ctx.post(await signedIntent(ctx.config, { signer: stranger, actorAddress: CONTRACT_ACCOUNT }))
      expect(res.status).toBe(want)
    }
  })

  // The browser gives up at 15 s and self-submits; a submission after that would be a second send.
  it('does not submit once the request has used its time budget, and releases the marker', async () => {
    const clock = { ms: 0, slow: true }
    const config = testConfig()
    const base = mockProvider()
    const provider = {
      ...base,
      async estimateGas() {
        if (clock.slow) clock.ms += 12_001
        return base.estimateGas()
      },
    }
    const ctx = intentApp({ providers: sameEverywhere(config, provider), deps: { monotonicMs: () => clock.ms } })
    const intent = await signedIntent(ctx.config)
    const res = await ctx.post(intent)
    expect([res.status, res.body.error.code]).toEqual([503, 'chain_unavailable'])
    expect(ctx.engine.submissions).toHaveLength(0)
    clock.slow = false
    expect((await ctx.post(intent)).status).toBe(202)
  })

  it('submits when the request is inside the budget', async () => {
    const clock = { ms: 0 }
    const config = testConfig()
    const base = mockProvider()
    const provider = {
      ...base,
      async estimateGas() {
        clock.ms += 11_999
        return base.estimateGas()
      },
    }
    const ctx = intentApp({ providers: sameEverywhere(config, provider), deps: { monotonicMs: () => clock.ms } })
    expect((await ctx.post(await signedIntent(ctx.config))).status).toBe(202)
  })
})

// ---- x402 ----------------------------------------------------------------------------------------

describe('x402', () => {
  it('after an unreadable account, the SAME nonce succeeds on retry', async () => {
    const ctx = paidApp({ state: { code: null } })
    const header = await payment(ctx.config)
    expect((await ctx.get('/v1/member/fees').set('X-PAYMENT', header)).status).toBe(503)
    ctx.state.code = '0x'
    expect((await ctx.get('/v1/member/fees').set('X-PAYMENT', header)).status).toBe(200)
  })

  it('reads fresh, on the x402 chain', async () => {
    const ctx = paidApp({})
    expect((await ctx.get('/v1/member/fees').set('X-PAYMENT', await payment(ctx.config))).status).toBe(200)
    ctx.state.code = RETIRED
    const res = await ctx.get('/v1/member/fees').set('X-PAYMENT', await payment(ctx.config))
    expect(res.body.error).toBe('payment_key_retired')
    expect(ctx.log.getCode).toHaveLength(2)
  })

  it('the paid rail may stand in for key_retired, carrying that code', async () => {
    const ctx = paidApp({ state: { code: RETIRED } })
    const res = await ctx.get('/v1/member/fees').set('Authorization', `Bearer ${await memberToken()}`)
    expect([res.status, res.body.error]).toEqual([402, 'key_retired'])
  })

  it('never stands in for auth_unverifiable', async () => {
    const ctx = paidApp({ state: { code: null } })
    const res = await ctx.get('/v1/member/fees').set('Authorization', `Bearer ${await memberToken()}`)
    expect([res.status, res.body.error.code]).toEqual([503, 'auth_unverifiable'])
  })
})

// ---- the 60 s cache (member API and API keys only) -----------------------------------------------

describe('member-API code cache', () => {
  const counting = (answer = () => '0x') => {
    const provider = { getCode: vi.fn(async (a) => answer(a)) }
    return provider
  }
  const addr = (n) => ethers.zeroPadValue(ethers.toBeHex(n), 20)

  it('reads once inside 60 s and again after it, though it was hit in between', async () => {
    let ms = 0
    const cache = createAccountKeyCache({ now: () => ms })
    const provider = counting()
    const read = () => cache.read({ chainId: 137, provider, account: addr(1) })
    await read()
    ms = 59_999
    await read()
    expect(provider.getCode).toHaveBeenCalledTimes(1)
    ms = 60_000
    await read()
    expect(provider.getCode).toHaveBeenCalledTimes(2)
  })

  it('never caches a failure', async () => {
    const cache = createAccountKeyCache({ now: () => 0 })
    let fail = true
    const provider = counting(() => {
      if (fail) throw new Error('rpc unreachable')
      return '0x'
    })
    const read = () => cache.read({ chainId: 137, provider, account: addr(1) })
    expect(await read()).toBe('unverifiable')
    fail = false
    expect(await read()).toBe('live')
  })

  it('keys on chain and address, ignoring letter case', async () => {
    const cache = createAccountKeyCache({ now: () => 0 })
    const provider = counting()
    const account = wallet.address
    await cache.read({ chainId: 137, provider, account })
    await cache.read({ chainId: 137, provider, account: account.toLowerCase() })
    await cache.read({ chainId: 63, provider, account })
    expect(provider.getCode).toHaveBeenCalledTimes(2)
  })

  it('holds its cap, evicting oldest first', async () => {
    const cache = createAccountKeyCache({ now: () => 0, maxEntries: 2 })
    const provider = counting()
    const read = (n) => cache.read({ chainId: 137, provider, account: addr(n) })
    await read(1)
    await read(2)
    await read(3)
    expect(cache.size).toBe(2)
    await read(3)
    expect(provider.getCode).toHaveBeenCalledTimes(3)
    await read(1)
    expect(provider.getCode).toHaveBeenCalledTimes(4)
  })

  it('concurrent callers share one read', async () => {
    const cache = createAccountKeyCache({ now: () => 0 })
    let release
    const gate = new Promise((r) => (release = r))
    const provider = counting(() => gate)
    const reads = [1, 2, 3].map(() => cache.read({ chainId: 137, provider, account: addr(1) }))
    release('0x')
    expect(await Promise.all(reads)).toEqual(['live', 'live', 'live'])
    expect(provider.getCode).toHaveBeenCalledTimes(1)
  })

  it('one read serves the identity layer, the member API and the revoke route', async () => {
    const ctx = memberApp({ env: { IDENTITY_ENABLED: 'true' } })
    // A route outside the member API: only the identity layer's grant verifier runs here.
    await ctx.get('/v1/perps/pairs').set('Authorization', `Bearer ${await memberToken()}`)
    expect(ctx.log.getCode).toHaveLength(1)
    await ctx.me()
    await ctx.me()
    await ctx.post('/v1/member/keys/revoke').send(await revocationBody({ keyId: '0x' + '22'.repeat(32) }))
    expect(ctx.log.getCode).toHaveLength(1)
    ctx.clock.now += 60
    await ctx.me()
    expect(ctx.log.getCode).toHaveLength(2)
  })

  it('a cached class does not revive a revoked key', async () => {
    const ctx = memberApp({})
    const token = await memberToken()
    expect((await ctx.me(token)).status).toBe(200)
    await ctx.post('/v1/member/keys/revoke').send(await revocationBody())
    expect((await ctx.me(token)).body.error.code).toBe('token_revoked')
  })

  it('reads the membership reference chain', async () => {
    const config = testConfig(MEMBER_API_ENV)
    const reference = config.memberApi.referenceChainId
    const ref = chain(memberApiProvider(), { code: '0x' })
    const other = chain(memberApiProvider(), { code: RETIRED })
    const providers = { ...sameEverywhere(config, other.provider), [reference]: ref.provider }
    const ctx = memberApp({ deps: { providers } })
    expect((await ctx.me()).status).toBe(200)
    expect(other.log.getCode).toHaveLength(0)
  })
})

// ---- fail closed ---------------------------------------------------------------------------------

describe('a code read that gives no answer is never "no code"', () => {
  const providers = {
    'no provider': null,
    'no getCode': { call: async () => '0x' },
    'returns undefined': { getCode: async () => undefined },
    'returns null': { getCode: async () => null },
    'throws synchronously': {
      getCode: () => {
        throw new Error('boom')
      },
    },
  }

  it.each(Object.entries(providers))('%s', async (_n, provider) => {
    expect(await readAccountKey(provider, wallet.address)).toBe('unverifiable')
    const body = await revocationBody()
    await expect(verifyRevocation({ provider, body, now: () => TEST_NOW })).rejects.toMatchObject({
      status: 503,
      code: 'auth_unverifiable',
    })
    const message = body.revocation
    const { MEMBER_API_REVOCATION_TYPES } = await import('@fairwins/intent-types/offchain')
    expect(
      await verifyTypedSignature({
        provider,
        account: wallet.address,
        types: MEMBER_API_REVOCATION_TYPES,
        message,
        signature: body.signature,
      })
    ).toBe('unverifiable')
  })

  it('a hanging endpoint expires at the deadline', async () => {
    const hang = { getCode: () => new Promise(() => {}), call: () => new Promise(() => {}) }
    expect(await readAccountKey(hang, wallet.address, { deadlineMs: 20 })).toBe('unverifiable')
    const asked = await askAccount(hang, wallet.address, ethers.ZeroHash, '0x00', { deadlineMs: 20 })
    expect(asked).toBe('unverifiable')
  })
})

// ---- getCode failover ----------------------------------------------------------------------------

describe('failover getCode', () => {
  const servers = []
  afterAll(() => servers.forEach((s) => (s.closeAllConnections(), s.close())))

  /** A JSON-RPC endpoint: 'down' (500), 'hang', 'null', or a code string. */
  async function endpoint(behaviour) {
    const server = http.createServer((req, res) => {
      let raw = ''
      req.on('data', (d) => (raw += d))
      req.on('end', () => {
        if (behaviour === 'hang') return
        if (behaviour === 'down') return res.writeHead(500).end()
        const body = JSON.parse(raw)
        const result = behaviour === 'null' ? null : behaviour
        const one = (r) => ({ jsonrpc: '2.0', id: r.id, result })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)))
      })
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    servers.push(server)
    return `http://127.0.0.1:${server.address().port}`
  }

  const failover = async (behaviours, timeoutMs = 200) =>
    makeFailoverProvider(
      { chainId: 137, rpcUrls: await Promise.all(behaviours.map(endpoint)), noBatch: true },
      { timeoutMs }
    )

  it.each(['down', 'hang', 'null'])('moves on from an endpoint that is %s', async (first) => {
    const provider = await failover([first, RETIRED])
    expect(await provider.getCode(wallet.address)).toBe(RETIRED)
  })

  it('is unreadable when every endpoint hangs', async () => {
    const provider = await failover(['hang', 'hang'], 100)
    expect(await readAccountKey(provider, wallet.address, { deadlineMs: 150 })).toBe('unverifiable')
  })
})

// ---- documentation -------------------------------------------------------------------------------

describe('OpenAPI', () => {
  const document = async (env) => {
    const ctx = memberApp({ env })
    const res = await ctx.get('/v1/member/openapi.json')
    return JSON.stringify(res.body)
  }

  it('lists key_retired, and the x402 code only when x402 is on', async () => {
    const off = await document({})
    expect(off).toContain('key_retired')
    expect(off).not.toContain('payment_key_retired')
    const on = await document(X402_ENV)
    expect(on).toContain('payment_key_retired')
    expect(on).toContain('key_retired')
  })
})
