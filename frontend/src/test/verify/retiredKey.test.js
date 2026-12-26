/**
 * Verify and retired keys (spec 126, US2).
 *
 * The shared case table (`@fairwins/intent-types/account-code`) runs through `verifyOnChain` over a
 * REAL viem client, so what is tested is what the app gets: `undefined` for "no code", and viem's own
 * error wrapping. Only the transport is faked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPublicClient, custom } from 'viem'
import { ACCOUNT_KEY_CASES, NOT_ACCOUNT_CODE } from '@fairwins/intent-types/account-code'
import { verifyMessage, verifyOnChain, VERDICT_CODE, VERIFY_STATUS } from '../../lib/verify/verifyMessage'
import { verdictSummary, verdictTitle } from '../../lib/verify/verdictText'
import { MESSAGE, SIGNATURE, SIGNER_ADDRESS, OTHER_ADDRESS, ERC1271_SIGNATURE } from '../fixtures/signedMessages'

vi.mock('../../lib/chains/publicClient', async (orig) => ({
  ...(await orig()),
  getPublicClient: () => {
    throw new Error('a test reached the real client factory')
  },
}))

const MAGIC = `0x1626ba7e${'0'.repeat(56)}`
const DECLINE = `0xffffffff${'0'.repeat(56)}`
const RETIRED = `0xef0101${'11'.repeat(20)}`
const CONTRACT = '0x6080604052'
const CLAIM = { message: MESSAGE, signature: SIGNATURE, address: SIGNER_ADDRESS, chainId: 137 }

const rpcError = (code, message, data) => Object.assign(new Error(message), { code, data })

/** A viem client over a faked transport. `code: null` fails the read; an Error answer is thrown. */
function node({ code = '0x', account = 'declines' } = {}) {
  const asked = []
  const client = createPublicClient({
    transport: custom(
      {
        async request({ method, params }) {
          asked.push({ method, params })
          if (method === 'eth_getCode') {
            if (code === null) throw new Error('rpc unreachable')
            return code
          }
          if (method !== 'eth_call') throw new Error(`unexpected ${method}`)
          if (account instanceof Error) throw account
          return { accepts: MAGIC, declines: DECLINE, empty: '0x' }[account]
        },
      },
      { retryCount: 0 },
    ),
  })
  return { client, asked, count: (m) => asked.filter((a) => a.method === m).length }
}

const check = (over, claim = {}) => {
  const n = node(over)
  return verifyOnChain({ ...CLAIM, ...claim, provider: n.client }).then((out) => ({ out, n }))
}

const EXPECTED = {
  valid: { status: VERIFY_STATUS.VALID, title: 'Signature is valid' },
  retired: { status: VERIFY_STATUS.INVALID, title: 'This key has been retired' },
  invalid: { status: VERIFY_STATUS.INVALID, title: 'Not accepted by the account' },
  unverifiable: { status: VERIFY_STATUS.UNVERIFIABLE, title: 'Could not be checked' },
}

describe.each(ACCOUNT_KEY_CASES)('shared case on-chain: $id', (c) => {
  it(`is ${c.expected}, and names the network`, async () => {
    const { out, n } = await check(c)
    const want = EXPECTED[c.expected]
    expect(out.status).toBe(want.status)
    expect(verdictTitle(out)).toBe(want.title)
    expect(out.network).toBe('Polygon')
    if (out.reason) expect(out.reason).toContain('Polygon')
    // The code decides whether the account is asked at all, and is read exactly once.
    expect(n.count('eth_getCode')).toBe(1)
    expect(n.count('eth_call')).toBe(c.codeClass === 'contract' ? 1 : 0)
  })
})

describe('verifyOnChain: a matching key', () => {
  it('reports a retired key without calling the signature wrong', async () => {
    const { out } = await check({ code: RETIRED })
    expect(out.code).toBe(VERDICT_CODE.KEY_RETIRED)
    expect(out.reason).toContain(`signed with the key of ${SIGNER_ADDRESS}`)
    expect(out.reason).toContain('On Polygon, that account has retired the key')
    expect(out.reason).toContain('cannot tell when the message was signed')
    expect(verdictSummary(out)).toBe('Last check: this key has been retired on Polygon')
    expect(`${verdictTitle(out)} ${out.reason} ${verdictSummary(out)}`).not.toMatch(/does not match|not by it/i)
  })

  it('answers for the network asked, and only that one', async () => {
    const [here, there] = await Promise.all([check({ code: RETIRED }), check({ code: '0x' }, { chainId: 1 })])
    expect(here.out).toMatchObject({ status: 'invalid', network: 'Polygon' })
    expect(there.out).toMatchObject({ status: 'valid', network: 'Ethereum' })
    expect((await check({}, { chainId: 999999 })).out.network).toBe('Chain 999999')
  })

  // viem's `undefined` means "no code" only after the read resolved. Everything else the shared rule
  // refuses is an answer we cannot use, never a plain account.
  it.each(NOT_ACCOUNT_CODE.filter((v) => v !== undefined).map((v) => [JSON.stringify(v), v]))(
    'is unverifiable when the code read answers %s',
    async (_label, code) => {
      const call = vi.fn()
      const out = await verifyOnChain({ ...CLAIM, provider: { getCode: async () => code, call } })
      expect(out).toMatchObject({ status: 'unverifiable', code: VERDICT_CODE.KEY_UNREAD, canCheckOnChain: true })
      expect(call).not.toHaveBeenCalled()
    },
  )

  it('keeps the established fact when the account cannot be read, and never says "a different address"', async () => {
    const { out } = await check({ code: null })
    expect(out.reason).toMatch(/Polygon could not be reached.*Try again/)
    expect(out.reason).toContain(`signed with the key of ${SIGNER_ADDRESS}`)
    expect(verdictTitle(out)).toBe('Could not be checked')
  })

  it('is unverifiable when there is no route to the chain', async () => {
    for (const chainId of [137, null]) {
      const out = await verifyOnChain({ ...CLAIM, chainId })
      expect(out).toMatchObject({ status: 'unverifiable', code: VERDICT_CODE.KEY_UNREAD })
      expect(out.reason).not.toMatch(/undefined|null/)
    }
  })
})

/*
 * viem rejects on EVERY `eth_call` error, whatever the node meant by it, so a rate limit and a revert
 * look alike here. Verify does not try to tell them apart: neither is a refusal.
 */
describe('verifyOnChain: an ERC-1271 call that fails is not a refusal', () => {
  const failures = {
    'rate limit': rpcError(-32005, 'limit exceeded'),
    'header not found': rpcError(-32000, 'header not found'),
    'internal error': rpcError(-32603, 'internal error'),
    transport: new Error('socket hang up'),
    revert: rpcError(3, 'execution reverted', '0x08c379a0'),
  }
  const claims = {
    'matching key': [{}, VERDICT_CODE.KEY_UNREAD],
    'somebody else’s key': [{ address: OTHER_ADDRESS }, undefined],
    'contract-account bytes': [{ signature: ERC1271_SIGNATURE, address: OTHER_ADDRESS }, undefined],
  }
  const table = Object.entries(claims).flatMap(([who, [claim, code]]) =>
    Object.entries(failures).map(([what, err]) => [who, what, claim, code, err]),
  )
  it.each(table)('%s, %s', async (_who, _what, claim, code, err) => {
    const { out, n } = await check({ code: CONTRACT, account: err }, claim)
    expect(n.count('eth_call')).toBe(1)
    expect(out.status).toBe('unverifiable')
    expect(out.code).toBe(code)
    expect(out.canCheckOnChain).toBe(true)
  })

  it('an empty answer from the account is an answer', async () => {
    const { out } = await check({ code: CONTRACT, account: 'empty' })
    expect(out).toMatchObject({ status: 'invalid', code: VERDICT_CODE.ACCOUNT_DECLINED })
  })
})

describe('verifyOnChain: a key that does not match is unchanged', () => {
  it('is a mismatch on a plain account, with the title it always had', async () => {
    const { out } = await check({}, { address: OTHER_ADDRESS })
    expect(out.status).toBe('invalid')
    expect(out.code).toBeUndefined()
    expect(verdictTitle(out)).toBe('Signature does not match')
    expect(verdictSummary(out)).toBe('Last check: signature does not match')
    expect(out.reason).toContain('holds no contract on Polygon')
  })

  it('does not look for a retired key', async () => {
    const { out } = await check({ code: RETIRED, account: 'declines' }, { address: OTHER_ADDRESS })
    expect(out.status).toBe('invalid')
    expect(out.code).toBeUndefined()
  })
})

describe('verifyMessage: offline', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('returns a plain value and makes no request', () => {
    const fetch = vi.fn()
    const xhr = vi.fn()
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('XMLHttpRequest', xhr)
    vi.stubGlobal('WebSocket', xhr)
    const provider = { getCode: vi.fn(), call: vi.fn(), request: vi.fn() }
    const out = verifyMessage({ ...CLAIM, provider })
    expect(typeof out.then).toBe('undefined')
    expect(JSON.parse(JSON.stringify(out))).toEqual(out)
    expect(out).toMatchObject({ status: 'valid', code: VERDICT_CODE.KEY_MATCH, canCheckOnChain: true })
    for (const spy of [fetch, xhr, provider.getCode, provider.call, provider.request]) {
      expect(spy).not.toHaveBeenCalled()
    }
  })

  it('claims control of the key and no more, without casting doubt on the proof', () => {
    const out = verifyMessage(CLAIM)
    expect(verdictTitle(out)).toBe("Signed with this address's key")
    expect(out.reason).toMatch(/only a network can answer/)
    expect(out.reason).toMatch(/optional/)
    expect(out.reason).not.toMatch(/retired|warning|stopped|may no longer|signed by/i)
  })

  it('makes no larger claim when it is only asked who signed', () => {
    const out = verifyMessage({ message: MESSAGE, signature: SIGNATURE })
    expect(verdictTitle(out)).toBe('Signer found')
    expect(out.reason).toContain(`the key of ${SIGNER_ADDRESS}`)
    expect(out.canCheckOnChain).toBeUndefined()
  })
})
