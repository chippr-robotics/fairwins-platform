import { describe, it, expect, vi, beforeEach } from 'vitest'
import { sendPasskeyBatch, isSponsorshipUnavailable } from '../sendBatch'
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
    const sponsoredClient = { ...receiptOk('0xtx'), sendUserOperation: vi.fn().mockRejectedValue(new Error('execution reverted: AA23')) }
    const buildAccount = vi.fn().mockResolvedValueOnce({ bundlerClient: sponsoredClient, sponsored: true })

    await expect(run({ buildAccount })).rejects.toThrow(/reverted/)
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
    expect(isSponsorshipUnavailable(new Error('quota_exceeded'))).toBe(true)
    expect(isSponsorshipUnavailable(new Error('AA33 paymaster reverted'))).toBe(true)
    expect(isSponsorshipUnavailable(new Error('AA23 reverted: account validation'))).toBe(false)
    expect(isSponsorshipUnavailable(new Error('execution reverted'))).toBe(false)
    expect(isSponsorshipUnavailable(new Error('AA21 didn\'t pay prefund'))).toBe(false)
    // The insufficient-balance revert (empty sender) is an OP problem — surface it, don't mask it as
    // a self-funded AA21 (the confusing symptom the factory-mismatch fix resolves).
    expect(
      isSponsorshipUnavailable(new Error('UserOperation reverted during simulation with reason: transfer amount exceeds balance'))
    ).toBe(false)
    expect(isSponsorshipUnavailable(new Error('ERC20: transfer amount exceeds balance'))).toBe(false)
  })
})

// B-054: the first send may have reached the bundler before it errored.
describe('sendPasskeyBatch self-funded retry cannot run twice', () => {
  const account = () => {
    let n = 100n
    return { getNonce: vi.fn(async () => n++) }
  }
  const build = (first, second) => {
    const clients = [first, second].map((sendUserOperation) => ({ ...receiptOk('0xtx'), sendUserOperation }))
    // Each build would pick its own nonce, as viem does.
    const buildAccount = vi.fn(async ({ deps }) => ({
      account: account(),
      sponsored: !deps.noPaymaster,
      bundlerClient: clients[deps.noPaymaster ? 1 : 0],
    }))
    return { buildAccount, clients }
  }

  it('sends the retry with the same nonce as the first attempt', async () => {
    const { buildAccount, clients } = build(
      vi.fn().mockRejectedValue(new Error('HTTP request failed')),
      vi.fn().mockResolvedValue('0xself')
    )
    await run({ buildAccount })
    expect(clients[0].sendUserOperation.mock.calls[0][0].nonce).toBe(100n)
    expect(clients[1].sendUserOperation.mock.calls[0][0].nonce).toBe(100n)
  })

  it('a taken nonce on the retry means the first arrived: unresolved, not failed', async () => {
    const { buildAccount } = build(
      vi.fn().mockRejectedValue(new Error('The request took too long to respond.')),
      vi.fn().mockRejectedValue(new Error('AA25 invalid account nonce'))
    )
    const error = await run({ buildAccount }).catch((e) => e)
    expect(error.code).toBe('OUTCOME_UNRESOLVED')
    expect(error.message).toMatch(/may have gone through/)
  })
})
