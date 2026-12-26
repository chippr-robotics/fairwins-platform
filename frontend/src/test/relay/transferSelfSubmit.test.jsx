/**
 * B-054, the third-party transfer relayer (VITE_TRANSFER_RELAYER_URL): when it does not answer, the
 * member sends the SAME EIP-3009 authorization, so the token pays out at most once.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { decodeFunctionData, parseAbi } from 'viem'

const h = vi.hoisted(() => ({ sendTransaction: vi.fn(), updates: [] }))
const FROM = '0x' + 'a1'.repeat(20)
const TO = '0x' + 'b2'.repeat(20)
const TOKEN = '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359'
const NONCE = '0x' + 'aa'.repeat(32)

vi.mock('../../hooks/useWalletManagement', () => ({
  useWallet: () => ({
    address: FROM,
    chainId: 137,
    signer: { sendTransaction: h.sendTransaction },
    provider: {},
    loginMethod: 'eoa',
    sendCalls: vi.fn(),
  }),
}))
vi.mock('../../hooks/useActiveAccount', () => ({ useActiveAccount: () => ({ submit: vi.fn() }) }))
vi.mock('../../hooks/useChainTokens', () => ({
  useChainTokens: () => ({ native: 'POL', nativeDecimals: 18, stable: 'USDC', stableName: 'USD Coin', stableDecimals: 6, stableAddress: TOKEN }),
}))
vi.mock('../../lib/chains/readContract', async (original) => ({ ...(await original()), readContract: vi.fn(async () => 0n) }))
vi.mock('../../utils/rpcProvider', () => ({ makeReadProvider: () => ({ getBalance: async () => 0n }) }))
vi.mock('../../lib/transfer/eip3009Transfer', async (original) => ({
  ...(await original()),
  getTransferRelayer: () => async () => {},
  signTransferAuthorization: async () => ({
    from: FROM, to: TO, value: 1000000n, validAfter: 0, validBefore: 5000, nonce: NONCE, v: 27, r: NONCE, s: NONCE,
  }),
  relayGaslessTransfer: async () => {
    throw Object.assign(new Error('Failed to fetch'), { refused: Boolean(h.refused) })
  },
}))
vi.mock('../../lib/transfer/transferStore', () => ({
  recordTransfer: (_a, entry) => ({ id: 't1', ...entry }),
  updateTransfer: (_a, _id, update) => h.updates.push(update),
  TRANSFER_STATUS: { COMPLETE: 'complete', FAILED: 'failed', IN_PROCESS: 'in-process' },
}))
vi.mock('../../data/ledger', () => ({ appendClientRecord: vi.fn() }))

import { useTransfer, TRANSFER_KIND } from '../../hooks/useTransfer'

const send = async () => {
  const { result } = renderHook(() => useTransfer())
  let out
  await act(async () => {
    out = await result.current.send({ kind: TRANSFER_KIND.STABLE, to: TO, amount: '1' }).catch((e) => e)
  })
  return out
}

beforeEach(() => {
  h.sendTransaction.mockReset()
  h.updates.length = 0
})

describe('useTransfer when the transfer relayer does not answer', () => {
  it('sends the same authorization, never a second plain transfer', async () => {
    h.sendTransaction.mockResolvedValue({ hash: '0xmine', wait: async () => ({ hash: '0xmine', status: 1 }) })
    const out = await send()
    expect(out).toMatchObject({ txHash: '0xmine', route: 'self' })
    const { functionName, args } = decodeFunctionData({
      abi: parseAbi(['function transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)']),
      data: h.sendTransaction.mock.calls[0][0].data,
    })
    expect(functionName).toBe('transferWithAuthorization')
    expect(args[5]).toBe(NONCE)
  })

  it('if that does not go through either, it is unresolved and not "failed"', async () => {
    h.sendTransaction.mockRejectedValue(new Error('execution reverted'))
    const out = await send()
    expect(out.code).toBe('OUTCOME_UNRESOLVED')
    expect(out.message).toMatch(/may have gone through/)
    expect(h.updates.at(-1).status).toBe('in-process')
  })
})

describe('a transfer relayer that refused outright', () => {
  it('leaves a declined self-submit as an ordinary error, not "may have gone through"', async () => {
    h.refused = true
    h.sendTransaction.mockRejectedValue(new Error('User rejected the request'))
    const out = await send()
    h.refused = false
    expect(out.message).toMatch(/rejected/)
    expect(out.code).toBeUndefined()
    expect(h.updates.at(-1).status).toBe('failed')
  })
})
