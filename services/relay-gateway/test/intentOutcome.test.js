/**
 * B-054: what a client is told when the gateway cannot say an intent was not submitted, and what it
 * can ask after getting no answer at all.
 */
import { describe, it, expect, vi } from 'vitest'
import http from 'node:http'
import request from 'supertest'
import { ethers } from 'ethers'
import { createApp } from '../src/server.js'
import { createEngineClient } from '../src/engine/client.js'
import { EngineUnavailableError } from '../src/errors.js'
import { createOutcomeStore } from '../src/intent/store.js'
import { ACTIONS, REPEATABLE_ACTIONS } from '../src/intent/intentTypes.js'
import { ENTRYPOINT_ACTIONS } from '@fairwins/intent-types/entrypoints'
import { testConfig, mockProviders, mockEngine, signedIntent, signedPaymentIntent, ORIGIN_SECRET, TEST_NOW } from './helpers.js'

const connectRefused = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
const timedOut = () => Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })
const reply = (status, body) => ({ status, ok: status < 300, json: async () => body, text: async () => 'no' })
const accepted = () => reply(200, { data: { id: 'tx1', hash: '0x' + 'ab'.repeat(32) } })

/** An engine client whose attempts answer from `script`, one entry each. */
async function failureOf(script, options = {}) {
  const fetchImpl = vi.fn(async () => {
    const next = script[Math.min(fetchImpl.mock.calls.length - 1, script.length - 1)]
    const value = next()
    if (value instanceof Error) throw value
    return value
  })
  const client = createEngineClient({ url: 'http://engine.invalid', fetchImpl })
  const error = await client.submitTransaction({ relayerId: 'r', to: '0x1', data: '0x', ...options }).catch((e) => e)
  return { error, attempts: fetchImpl.mock.calls.length }
}

describe('engine client: could the engine have taken it?', () => {
  it.each([
    ['refused connections', [connectRefused], 'none'],
    ['a 4xx', [() => reply(403)], 'none'],
    ['a timeout', [timedOut], 'unknown'],
    ['a 5xx', [() => reply(502)], 'unknown'],
    ['a dropped socket', [() => Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET' } })], 'unknown'],
    ['a timeout, then refused connections', [timedOut, connectRefused], 'unknown'],
    ['a timeout, then a 4xx', [timedOut, () => reply(409)], 'unknown'],
    ['an answer with no transaction id', [() => reply(200, { data: {} })], 'unknown'],
  ])('%s', async (_name, script, submission) => {
    const { error } = await failureOf(script)
    expect(error).toBeInstanceOf(EngineUnavailableError)
    expect(error.submission).toBe(submission)
  })

  it('starts no retry for a caller who has stopped waiting', async () => {
    const { error, attempts } = await failureOf([timedOut], { mayRetry: () => false })
    expect(attempts).toBe(1)
    expect(error.submission).toBe('unknown')
  })

  it('still succeeds on a retry', async () => {
    const fetchImpl = vi.fn().mockRejectedValueOnce(timedOut()).mockResolvedValue(accepted())
    const client = createEngineClient({ url: 'http://engine.invalid', fetchImpl })
    await expect(client.submitTransaction({ relayerId: 'r', to: '0x1', data: '0x' })).resolves.toMatchObject({ id: 'tx1' })
  })
})

function build({ engine = mockEngine(), providers, monotonicMs } = {}) {
  const config = testConfig()
  const { app } = createApp(config, {
    providers: providers ?? mockProviders(config),
    engineClient: engine,
    now: () => TEST_NOW,
    auditSink: () => {},
    ...(monotonicMs ? { monotonicMs } : {}),
  })
  return { app, config, engine }
}

const post = (app, body) => request(app).post('/v1/intents').set('X-Origin-Auth', ORIGIN_SECRET).send(body)
const lookup = (app, chainId, marker) => request(app).get(`/v1/intents/lookup/${chainId}/${marker}`).set('X-Origin-Auth', ORIGIN_SECRET)
const failingEngine = (submission) => ({
  submissions: [],
  submitTransaction: async () => {
    throw new EngineUnavailableError('down', undefined, { submission })
  },
})

describe('POST /v1/intents says whether anything may have been submitted', () => {
  it('engine never reached: 503, submission none, looked up as not submitted', async () => {
    const { app, config } = build({ engine: failingEngine('none') })
    const intent = await signedIntent(config)
    const res = await post(app, intent)
    expect(res.status).toBe(503)
    expect(res.body.error).toMatchObject({ code: 'chain_unavailable', submission: 'none' })
    expect((await lookup(app, 137, intent.uniquenessMarker)).body).toEqual({ state: 'not_submitted' })
  })

  it('engine may have it, action that a second copy of would revert: 503 (old apps unchanged), submission unknown', async () => {
    const { app, config } = build({ engine: failingEngine('unknown') })
    const intent = await signedIntent(config)
    const res = await post(app, intent)
    expect(res.status).toBe(503)
    expect(res.body.error.submission).toBe('unknown')
    expect(res.body.error.reason).toMatch(/not known whether/)
    expect((await lookup(app, 137, intent.uniquenessMarker)).body).toEqual({ state: 'unknown' })
  })

  it('engine may have it, action that could then happen twice: not a status an old app self-submits on', async () => {
    const { app, config } = build({ engine: failingEngine('unknown') })
    const res = await post(app, await signedPaymentIntent(config, { action: 'extendMembership', params: { role: ethers.id('POOL_PARTICIPANT_ROLE') } }))
    expect(res.status).toBe(500)
    expect(res.body.error).toMatchObject({ code: 'submission_unknown', submission: 'unknown' })
  })

  it('a fault after the engine call is unknown too', async () => {
    const { app, config } = build({ engine: { submitTransaction: async () => { throw new Error('boom') } } })
    const intent = await signedIntent(config)
    const res = await post(app, intent)
    expect(res.status).toBe(500)
    expect(res.body.error.submission).toBe('unknown')
    expect((await lookup(app, 137, intent.uniquenessMarker)).body.state).toBe('unknown')
  })

  it('a later refusal of the same marker does not turn unknown into not submitted', async () => {
    let calls = 0
    const { app, config } = build({
      engine: { submitTransaction: async () => { throw new EngineUnavailableError('x', undefined, { submission: calls++ ? 'none' : 'unknown' }) } },
    })
    const intent = await signedIntent(config)
    await post(app, intent)
    await post(app, intent)
    expect((await lookup(app, 137, intent.uniquenessMarker)).body.state).toBe('unknown')
  })
})

describe('GET /v1/intents/lookup/:chainId/:marker', () => {
  it('accepted: the intent id, status and hash, and nothing about who or what', async () => {
    const { app, config } = build()
    const intent = await signedIntent(config)
    const posted = await post(app, intent)
    const res = await lookup(app, 137, intent.uniquenessMarker)
    expect(res.body).toEqual({ state: 'accepted', intentId: posted.body.intentId, status: 'submitted', txHash: posted.body.txHash })
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('in progress while the engine call is open', async () => {
    let release
    const engine = { submitTransaction: () => new Promise((resolve) => { release = () => resolve({ id: 't', hash: null }) }) }
    const { app, config } = build({ engine })
    const intent = await signedIntent(config)
    const pending = post(app, intent).then((r) => r)
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    expect((await lookup(app, 137, intent.uniquenessMarker)).body).toEqual({ state: 'in_progress' })
    release()
    await pending
  })

  it('no record is 404, not "not submitted"; other chain, junk and no edge header too', async () => {
    const { app, config } = build()
    const intent = await signedIntent(config)
    await post(app, intent)
    expect((await lookup(app, 137, '0x' + '22'.repeat(32))).status).toBe(404)
    expect((await lookup(app, 63, intent.uniquenessMarker)).status).toBe(404)
    expect((await lookup(app, 137, 'nonsense')).status).toBe(404)
    expect((await request(app).get(`/v1/intents/lookup/137/${intent.uniquenessMarker}`)).status).toBe(403)
  })

  it('answers only a well-formed chain id and marker', async () => {
    const { app, config } = build()
    const intent = await signedIntent(config)
    await post(app, intent)
    const marker = intent.uniquenessMarker
    expect((await lookup(app, 137, marker)).status).toBe(200)
    // Each of these would reach the same record if the value were only converted, not checked.
    for (const [chain, asked] of [['0x89', marker], ['137.0', marker], ['1.37e2', marker], [137, `0X${marker.slice(2)}`]]) {
      expect((await lookup(app, chain, asked)).status).toBe(404)
    }
  })

  it('a refusal before the signature is proven writes nothing', async () => {
    const { app, config } = build()
    const intent = await signedIntent(config)
    await post(app, { ...intent, signature: '0x' + '00'.repeat(65) })
    expect((await lookup(app, 137, intent.uniquenessMarker)).status).toBe(404)
  })

  it('a slow check ends as not submitted', async () => {
    let t = 0
    const { app, config, engine } = build({ monotonicMs: () => (t += 13_000) })
    const intent = await signedIntent(config)
    await post(app, intent)
    expect(engine.submissions).toHaveLength(0)
    expect((await lookup(app, 137, intent.uniquenessMarker)).body.state).toBe('not_submitted')
  })
})

describe('a caller who hung up', () => {
  it('is not submitted for', async () => {
    const config = testConfig()
    const providers = mockProviders(config)
    let entered
    let release
    const screening = new Promise((resolve) => { entered = resolve })
    const gate = new Promise((resolve) => { release = resolve })
    const call = providers[137].call
    providers[137].call = async (tx) => {
      entered()
      await gate
      return call(tx)
    }
    const { app, engine } = build({ providers })
    const server = http.createServer(app)
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const intent = await signedIntent(config)
    const body = JSON.stringify(intent)
    const req = http.request({
      port: server.address().port, method: 'POST', path: '/v1/intents',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-origin-auth': ORIGIN_SECRET },
    })
    req.on('error', () => {})
    req.end(body)
    await screening
    req.destroy()
    await new Promise((r) => setTimeout(r, 50))
    release()
    await vi.waitFor(async () => expect((await lookup(app, 137, intent.uniquenessMarker)).body.state).toBe('not_submitted'))
    expect(engine.submissions).toHaveLength(0)
    server.close()
  })
})

describe('the engine retry and the caller', () => {
  it('the route tells the engine client not to retry for a caller who has stopped waiting', async () => {
    let asked
    const engine = { submitTransaction: async ({ mayRetry }) => ((asked = mayRetry), { id: 't', hash: null }) }
    let t = 0
    const { app, config } = build({ engine, monotonicMs: () => t })
    await post(app, await signedIntent(config))
    expect(asked()).toBe(true)
    t = 13_000
    expect(asked()).toBe(false)
  })
})

describe('lookup rate limit', () => {
  it('is per intent: one busy marker does not use up another’s answers', async () => {
    const { app } = build()
    const busy = '0x' + 'aa'.repeat(32)
    for (let i = 0; i < 30; i += 1) await lookup(app, 137, busy)
    expect((await lookup(app, 137, busy)).status).toBe(429)
    expect((await lookup(app, 137, '0x' + 'bb'.repeat(32))).status).toBe(404)
  })
})

describe('outcome store', () => {
  it('expires and evicts to "no record"', () => {
    let t = 0
    const store = createOutcomeStore({ now: () => t, ttlMs: 10, maxEntries: 2 })
    store.set(1, '0xAA', 'accepted', 'id')
    expect(store.get(1, '0xaa')).toEqual({ state: 'accepted', intentId: 'id' })
    store.set(1, '0xbb', 'unknown')
    store.set(1, '0xcc', 'unknown')
    expect(store.get(1, '0xaa')).toBeNull()
    t = 11
    expect(store.get(1, '0xcc')).toBeNull()
  })
})

describe('the action tables', () => {
  it('every relayed action has an entrypoint, and every repeatable one is a relayed action', () => {
    expect([...ENTRYPOINT_ACTIONS].sort()).toEqual(Object.keys(ACTIONS).sort())
    for (const a of REPEATABLE_ACTIONS) expect(ACTIONS[a], a).toBeDefined()
  })
})
