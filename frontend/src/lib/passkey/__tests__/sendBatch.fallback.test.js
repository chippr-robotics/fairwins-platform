import { describe, it, expect, vi, beforeEach } from 'vitest'
import { sendPasskeyBatch } from '../sendBatch'
import { isSponsorshipUnavailable } from '../sendError'
import { rpcAnswer } from '../../../test/fixtures/bundler'
import { LIFECYCLE } from '../submission'

// Spec 050 — never-stranded fallback: a sponsored passkey UserOp that fails because sponsorship
// couldn't be applied is retried self-funded; a reverting op is NOT retried.

let network = { passkey: { bundlerUrls: ['https://bundler.test'], sponsorPaymasterUrl: 'https://relay.test/v1/paymaster' } }

vi.mock('../../../config/networks', () => ({ getNetwork: () => network }))

const ADDRESS = '0x000000000000000000000000000000000000a11c'
const knownCredentials = () => [
  { address: ADDRESS, credentialId: 'cred-1', publicKey: { x: `0x${'1'.repeat(64)}`, y: `0x${'2'.repeat(64)}` } },
]

const receiptOk = (tx) => ({
  sendUserOperation: null,
  getUserOperationReceipt: vi.fn().mockResolvedValue({ success: true, receipt: { transactionHash: tx } }),
})

function run({ buildAccount, onState = vi.fn(), beforeSend }) {
  return sendPasskeyBatch({
    beforeSend,
    chainId: 137,
    address: ADDRESS,
    calls: [{ target: ADDRESS, data: '0x', value: 0n }],
    onState,
    deps: {
      knownCredentials,
      probeRelayer: async () => ({ healthy: false }),
      probeBundler: async () => ({ healthy: true }),
      resolveOwnerIndex: async () => 0,
      buildAccount,
    },
  })
}

describe('sendPasskeyBatch never-stranded fallback (spec 050)', () => {
  beforeEach(() => {
    network = { passkey: { bundlerUrls: ['https://bundler.test'], sponsorPaymasterUrl: 'https://relay.test/v1/paymaster' } }
  })

  it('retries self-funded when sponsorship is unavailable (endpoint error)', async () => {
    const sponsoredClient = { ...receiptOk('0xtx'), sendUserOperation: vi.fn().mockRejectedValue(new Error('HTTP request failed')) }
    const selfClient = { ...receiptOk('0xtx'), sendUserOperation: vi.fn().mockResolvedValue('0xself') }
    const buildAccount = vi
      .fn()
      .mockResolvedValueOnce({ bundlerClient: sponsoredClient, sponsored: true })
      .mockResolvedValueOnce({ bundlerClient: selfClient, sponsored: false })

    const onState = vi.fn()
    const out = await run({ buildAccount, onState })

    expect(out.userOpHash).toBe('0xself')
    expect(out.sponsored).toBe(false)
    expect(out.txHash).toBe('0xtx')
    // second build forced self-funding
    expect(buildAccount).toHaveBeenCalledTimes(2)
    expect(buildAccount.mock.calls[1][0].deps.noPaymaster).toBe(true)
    // both builds pin the sender to the SESSION address (the FairWins-factory address the user funded),
    // never viem's empty Coinbase-factory address (the factory-mismatch fix).
    expect(buildAccount.mock.calls[0][0].accountAddress).toBe(ADDRESS)
    expect(buildAccount.mock.calls[1][0].accountAddress).toBe(ADDRESS)
    expect(onState).toHaveBeenCalledWith(expect.objectContaining({ state: LIFECYCLE.DRAFT, sponsored: false }))
  })

  it('does NOT retry when the user operation reverts (surfaces the error)', async () => {
    const sponsoredClient = { ...receiptOk('0xtx'), sendUserOperation: vi.fn().mockRejectedValue(rpcAnswer(-32500, 'execution reverted: AA23')) }
    const buildAccount = vi.fn().mockResolvedValueOnce({ bundlerClient: sponsoredClient, sponsored: true })

    await expect(run({ buildAccount })).rejects.toThrow(/AA23/)
    expect(buildAccount).toHaveBeenCalledTimes(1) // no self-funded retry
  })

  it('stopped by the caller after the ceremony: its own error, and never sent again self-funded', async () => {
    const stop = new Error('switched to another key')
    const buildAccount = vi.fn(async ({ deps }) => ({
      sponsored: true,
      bundlerClient: {
        ...receiptOk('0xtx'),
        // As viem does with what a signer throws.
        sendUserOperation: async () => {
          try {
            deps.beforeSend()
          } catch (cause) {
            throw new Error('An unknown error occurred while signing', { cause })
          }
        },
      },
    }))
    await expect(run({ buildAccount, beforeSend: () => { throw stop } })).rejects.toBe(stop)
    expect(buildAccount).toHaveBeenCalledTimes(1)
  })

  it('stopped during the self-funded retry: still its own error', async () => {
    const stop = new Error('switched to another key')
    const client = (sendUserOperation) => ({ ...receiptOk('0xtx'), sendUserOperation })
    const buildAccount = vi.fn(async ({ deps }) =>
      deps.noPaymaster
        ? {
            sponsored: false,
            bundlerClient: client(async () => {
              try {
                deps.beforeSend()
              } catch (cause) {
                throw new Error('Failed to request credential', { cause })
              }
            }),
          }
        : { sponsored: true, bundlerClient: client(async () => { throw new Error('HTTP request failed') }) }
    )
    await expect(run({ buildAccount, beforeSend: () => { throw stop } })).rejects.toBe(stop)
    expect(buildAccount).toHaveBeenCalledTimes(2)
  })

  it('does not fall back when the op was never sponsored (self-funded already)', async () => {
    const selfClient = { ...receiptOk('0xtx'), sendUserOperation: vi.fn().mockRejectedValue(new Error('HTTP request failed')) }
    const buildAccount = vi.fn().mockResolvedValueOnce({ bundlerClient: selfClient, sponsored: false })
    await expect(run({ buildAccount })).rejects.toThrow(/HTTP request failed/)
    expect(buildAccount).toHaveBeenCalledTimes(1)
  })

  it('classifies sponsorship-unavailable vs op-revert', () => {
    expect(isSponsorshipUnavailable(new Error('HTTP request failed'))).toBe(true)
    expect(isSponsorshipUnavailable(rpcAnswer(-32000, 'quota_exceeded'))).toBe(true)
    expect(isSponsorshipUnavailable(rpcAnswer(-32500, 'AA33 paymaster reverted'))).toBe(true)
    expect(isSponsorshipUnavailable(rpcAnswer(-32500, 'AA23 reverted: account validation'))).toBe(false)
    expect(isSponsorshipUnavailable(rpcAnswer(-32500, 'execution reverted'))).toBe(false)
    expect(isSponsorshipUnavailable(rpcAnswer(-32500, 'AA21 didn\'t pay prefund'))).toBe(false)
    // The insufficient-balance revert (empty sender) is an OP problem — surface it, don't mask it as
    // a self-funded AA21 (the confusing symptom the factory-mismatch fix resolves).
    expect(
      isSponsorshipUnavailable(rpcAnswer(-32500, 'UserOperation reverted during simulation with reason: transfer amount exceeds balance'))
    ).toBe(false)
    expect(isSponsorshipUnavailable(rpcAnswer(-32500, 'ERC20: transfer amount exceeds balance'))).toBe(false)
  })
})

// B-054: the first send may have reached the bundler before it errored.
describe('sendPasskeyBatch self-funded retry cannot run twice', () => {
  const account = () => {
    let n = 100n
    return { getNonce: vi.fn(async () => n++) }
  }
  /** `signs`: the failing first send got as far as the member's signature. */
  const build = (first, second, { signs = true, nonce = account } = {}) => {
    const sends = [vi.fn(), vi.fn()]
    const buildAccount = vi.fn(async ({ deps }) => {
      const n = deps.noPaymaster ? 1 : 0
      sends[n].mockImplementation(async (op) => {
        if (signs) deps.beforeSend()
        return [first, second][n](op)
      })
      return { account: nonce(), sponsored: !deps.noPaymaster, bundlerClient: { ...receiptOk('0xtx'), sendUserOperation: sends[n] } }
    })
    return { buildAccount, sends }
  }
  const fails = (message) => async () => {
    throw new Error(message)
  }
  const refuses = (message) => async () => {
    throw rpcAnswer(-32500, message)
  }

  it('sends the retry with the same nonce as the first attempt', async () => {
    const { buildAccount, sends } = build(fails('HTTP request failed'), async () => '0xself')
    await run({ buildAccount })
    expect(sends[0].mock.calls[0][0].nonce).toBe(100n)
    expect(sends[1].mock.calls[0][0].nonce).toBe(100n)
  })

  it.each(['AA25 invalid account nonce', "AA21 didn't pay prefund", 'User rejected the request'])(
    'a retry that fails with "%s" after a send that may have landed is unresolved, not failed',
    async (message) => {
      const { buildAccount } = build(fails('The request took too long to respond.'), fails(message))
      const error = await run({ buildAccount }).catch((e) => e)
      expect(error.code).toBe('OUTCOME_UNRESOLVED')
      expect(error.message).toMatch(/may have gone through/)
    }
  )

  it.each([
    ['the paymaster refused it', refuses('AA31 paymaster deposit too low'), true],
    ['it was never signed', fails('HTTP request failed'), false],
  ])('a retry failure is an ordinary one when %s', async (_name, first, signs) => {
    const { buildAccount } = build(first, refuses("AA21 didn't pay prefund"), { signs })
    const error = await run({ buildAccount }).catch((e) => e)
    expect(error.message).toMatch(/AA21/)
    expect(error.code).not.toBe('OUTCOME_UNRESOLVED')
  })

  it('does not retry at all when no nonce could be pinned and the first may have landed', async () => {
    const { buildAccount, sends } = build(fails('HTTP request failed'), async () => '0xself', {
      nonce: () => ({ getNonce: async () => Promise.reject(new Error('rpc down')) }),
    })
    const error = await run({ buildAccount }).catch((e) => e)
    expect(error.code).toBe('OUTCOME_UNRESOLVED')
    expect(sends[1]).not.toHaveBeenCalled()
    expect(buildAccount).toHaveBeenCalledTimes(1)
  })
})
