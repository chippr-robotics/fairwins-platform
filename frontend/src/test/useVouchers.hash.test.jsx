/** B-054: a redeem reports its own transaction hash or none, never an earlier one's. */
import { describe, it, expect, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const h = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock('../hooks/useWalletManagement', () => ({
  useWallet: () => ({ account: '0x' + '11'.repeat(20), signer: {}, chainId: 137, loginMethod: 'injected' }),
}))
vi.mock('../config/contracts', () => ({
  getContractAddressForChain: () => '0x' + 'a1'.repeat(20),
  getDeploymentBlockForChain: () => 0,
}))
vi.mock('../lib/relay/useGaslessWrite', () => ({ useGaslessWrite: () => ({ run: h.run }) }))

import { useVouchers } from '../hooks/useVouchers'

describe('useVouchers redeem hash', () => {
  it('is null when this redemption was confirmed without one', async () => {
    h.run.mockResolvedValueOnce({ via: 'relay', txHash: '0xfirst' }).mockResolvedValueOnce({ via: 'relay' })
    const { result } = renderHook(() => useVouchers())
    let first
    let second
    await act(async () => {
      first = await result.current.redeemVoucher('1')
    })
    await act(async () => {
      second = await result.current.redeemVoucher('2')
    })
    expect(first.txHash).toBe('0xfirst')
    expect(second.txHash).toBeNull()
    expect(result.current.lastTxHash).toBeNull()
  })
})
