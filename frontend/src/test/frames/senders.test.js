/** Spec 126 US3 — the paths under the screens: nothing wraps, hides or follows an incomplete outcome. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { PARTIAL, incompleteError, INCOMPLETE_SENTENCE } from '../fixtures/frameTransactions'

const h = vi.hoisted(() => ({ wait: null, send: null, reads: null, client: null }))

vi.mock('ethers', async (importOriginal) => {
  const actual = await importOriginal()
  const Contract = vi.fn(function FakeContract() {
    return { registerKey: async () => ({ wait: h.wait }) }
  })
  return { ...actual, Contract, ethers: { ...actual.ethers, Contract } }
})
vi.mock('../../lib/chains/publicClient', () => ({ getPublicClient: () => h.client }))
vi.mock('../../config/contracts', async (importOriginal) => ({
  ...(await importOriginal()),
  getContractAddressForChain: (name) => (name === 'membershipManager' && h.reads === 'purchase' ? undefined : '0x00000000000000000000000000000000000000Ec'),
  getContractAddress: () => '0x00000000000000000000000000000000000000Ec',
}))
vi.mock('../../utils/legalDocs', () => ({ getCurrentDocument: () => null }))
vi.mock('../../lib/chains/readContract', async (importOriginal) => ({
  ...(await importOriginal()),
  readContract: async (chainId, { functionName }) => {
    if (h.reads === 'purchase') {
      return { balanceOf: 10n ** 12n, allowance: 0n, paymentManager: '0x00000000000000000000000000000000000000Ab' }[functionName]
    }
    if (functionName === 'getMembership') return { tier: 1n, activeCount: 1n }
    if (functionName === 'getTierConfig') return { limits: { maxConcurrentMarkets: 1n } }
    if (functionName === 'getUserWagerCount') return 1n
    if (functionName === 'getUserWagers') return [{ status: 1, acceptDeadline: 1n }]
    return [1n]
  },
}))

import { registerEncryptionKey } from '../../utils/keyRegistryService'
import { purchaseRoleWithStablecoin } from '../../utils/blockchainService'
import { expireStaleWagers } from '../../hooks/useFriendMarketCreation'
import { useIntentAction } from '../../lib/relay/useIntentAction'
import { useIncompleteLock } from '../../hooks/useIncompleteLock'
import { assertCompleteOutcome, OUTCOME_READ_DEADLINE_MS, UNRESOLVED_MESSAGE } from '../../lib/chains/receiptOutcome'

const reverted = (receipt) => Object.assign(new Error('transaction execution reverted'), { code: 'CALL_EXCEPTION', receipt })

beforeEach(() => {
  h.reads = null
  h.client = {
    getTransactionReceipt: async () => PARTIAL.receipt,
    getTransaction: async () => PARTIAL.transaction,
  }
})

describe('registerEncryptionKey', () => {
  const signer = (getNetwork) => ({ provider: { getNetwork }, getAddress: async () => '0x1' })
  const key = new Uint8Array(32).fill(1)

  it('reports a partial frame transaction as partial, not as a revert', async () => {
    const error = reverted({ type: 6, status: 0, hash: PARTIAL.hash })
    h.wait = async () => { throw error }
    await expect(registerEncryptionKey(signer(async () => ({ chainId: 137n })), key)).rejects.toMatchObject({
      code: 'PARTIAL_EXECUTION',
    })
  })

  it('keeps the original error of an ordinary failure even when getNetwork throws', async () => {
    const error = reverted({ type: 2, status: 0 })
    h.wait = async () => { throw error }
    const getNetwork = async () => { throw new Error('no network') }
    await expect(registerEncryptionKey(signer(getNetwork), key)).rejects.toBe(error)
  })
})

describe('membership approval', () => {
  const signer = (failure) => ({
    getAddress: async () => '0x0000000000000000000000000000000000000001',
    provider: { getNetwork: async () => ({ chainId: 137n }), getCode: async () => '0x1' },
    estimateGas: async () => 1n,
    sendTransaction: async () => ({ hash: '0x1', wait: async () => { throw failure } }),
  })
  const buy = (failure) => {
    h.reads = 'purchase'
    return purchaseRoleWithStablecoin(signer(failure), 'WAGER_PARTICIPANT', 2, 1, 'purchase', null)
  }

  it('hands on an incomplete outcome without "try again"', async () => {
    const error = await buy(incompleteError()).catch((e) => e)
    expect(error.message).toBe(INCOMPLETE_SENTENCE)
  })

  it('keeps the advice for an ordinary failure', async () => {
    const error = await buy(new Error('the node refused it')).catch((e) => e)
    expect(error.message).toMatch(/Failed to approve the stablecoin.*try again.*the node refused it/)
  })
})

describe('expired-wager cleanup before a create', () => {
  const signer = (failure) => ({ sendTransaction: async () => ({ wait: async () => { throw failure } }) })
  const run = (failure) =>
    expireStaleWagers(137, signer(failure), '0x00000000000000000000000000000000000000Ec', '0x0000000000000000000000000000000000000001', () => {})

  it('stops the create on an incomplete outcome', async () => {
    await expect(run(incompleteError())).rejects.toMatchObject({ code: 'PARTIAL_EXECUTION' })
  })

  it('still skips a cleanup that failed for any other reason', async () => {
    await expect(run(new Error('the node refused it'))).resolves.toBeUndefined()
  })
})

describe('useIntentAction self-submit activity', () => {
  const failWith = async (failure) => {
    const onActivity = vi.fn()
    vi.stubEnv('VITE_RELAYER_URL', '')
    const { result } = renderHook(() =>
      useIntentAction({ action: 'claimPayout', buildIntent: vi.fn(), selfSubmit: async () => { throw failure }, onActivity }),
    )
    await act(() => result.current.selfSubmitNow())
    vi.unstubAllEnvs()
    return onActivity.mock.calls.at(-1)[0].message
  }

  it('does not call an incomplete outcome "failed"', async () => {
    expect(await failWith(incompleteError())).toBe(INCOMPLETE_SENTENCE)
  })

  it('keeps the text of an ordinary failure', async () => {
    expect(await failWith(new Error('refused'))).toBe('claimPayout failed: refused')
  })
})

describe('the extra reads have a deadline', () => {
  afterEach(() => vi.useRealTimers())
  const hung = () => new Promise(() => {})
  const receipt = { type: 6, status: 0, hash: PARTIAL.hash }

  for (const [name, client] of [
    ['both reads', { getTransactionReceipt: hung, getTransaction: hung }],
    ['the transaction read', { getTransactionReceipt: async () => PARTIAL.receipt, getTransaction: hung }],
    ['the client itself', hung],
  ]) {
    it(`ends in unresolved when ${name} never answers`, async () => {
      vi.useFakeTimers()
      let settled = null
      assertCompleteOutcome(receipt, client).then(
        () => { settled = 'resolved' },
        (e) => { settled = e.message },
      )
      await vi.advanceTimersByTimeAsync(2 * OUTCOME_READ_DEADLINE_MS)
      expect(settled).toBe(UNRESOLVED_MESSAGE)
    })
  }
})

describe('useIncompleteLock', () => {
  const mount = () => renderHook(({ input }) => useIncompleteLock(input), { initialProps: { input: 'a' } })

  it('locks on an incomplete outcome until the input changes', () => {
    const { result, rerender } = mount()
    act(() => { expect(result.current.note(incompleteError())).toBe(INCOMPLETE_SENTENCE) })
    rerender({ input: 'a' })
    expect(result.current.locked).toBe(true)
    rerender({ input: 'b' })
    expect(result.current.locked).toBe(false)
    rerender({ input: 'a' })
    expect(result.current.locked).toBe(false)
  })

  it('takes the input as it is after the catch cleared it', () => {
    const { result, rerender } = mount()
    act(() => {
      result.current.note(incompleteError())
      rerender({ input: '' })
    })
    expect(result.current.locked).toBe(true)
  })

  it('ignores every other error', () => {
    const { result } = mount()
    act(() => { expect(result.current.note(new Error('refused'))).toBeNull() })
    expect(result.current.locked).toBe(false)
  })
})
