/**
 * A verdict no caller knows about must be refused (spec 126; review finding B1).
 *
 * Each verifier accepts only what it recognises. This replaces the account-key read with one that
 * answers a word none of them has heard of, so a caller written as "refuse these" rather than
 * "accept only this" fails here. In its own file because the module mock is file-wide.
 */
import { describe, it, expect, vi } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/server.js'
import { verifyGrantCredential, verifyRevocation } from '../src/memberApi/auth.js'
import { testConfig, mockProviders, mockEngine, signedIntent, signedPaymentIntent, ORIGIN_SECRET, TEST_NOW } from './helpers.js'
import { memberToken, revocationBody } from './memberApiHelpers.js'

vi.mock('../src/identity/accountKey.js', async (original) => ({
  ...(await original()),
  readAccountKey: vi.fn(async () => 'a-verdict-from-the-future'),
}))

describe('an unknown account-key verdict', () => {
  it.each([
    ['signer-attributed', signedIntent],
    ['payment', signedPaymentIntent],
  ])('refuses a %s intent', async (_n, sign) => {
    const config = testConfig()
    const engine = mockEngine()
    const { app } = createApp(config, { providers: mockProviders(config), engineClient: engine, now: () => TEST_NOW })
    const res = await request(app)
      .post('/v1/intents')
      .set('X-Origin-Auth', ORIGIN_SECRET)
      .send(await sign(config))
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(engine.submissions).toHaveLength(0)
  })

  it('refuses a revocation', async () => {
    await expect(
      verifyRevocation({
        provider: {},
        body: await revocationBody(),
        now: () => TEST_NOW,
        accountKeys: { read: async () => 'a-verdict-from-the-future' },
      })
    ).rejects.toMatchObject({ status: 503 })
  })
})

// The module mock above covers the account-key read. These two cover the next layer up: a
// SIGNATURE verdict that neither credential path has heard of.
describe('an unknown signature verdict', () => {
  const verifySignature = async () => 'a-verdict-from-the-future'

  it('refuses a key grant', async () => {
    await expect(
      verifyGrantCredential({
        authorization: `Bearer ${await memberToken()}`,
        referenceProvider: {},
        revocations: { isRevoked: () => false },
        clockSkewSec: 300,
        maxTtlDays: 90,
        nowSec: TEST_NOW,
        verifySignature,
      })
    ).rejects.toMatchObject({ status: 401, code: 'invalid_signature' })
  })

  it('refuses a revocation', async () => {
    await expect(
      verifyRevocation({ provider: {}, body: await revocationBody(), now: () => TEST_NOW, verifySignature })
    ).rejects.toMatchObject({ status: 401, code: 'invalid_signature' })
  })
})
