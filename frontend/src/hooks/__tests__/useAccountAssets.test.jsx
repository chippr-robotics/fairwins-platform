import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'

const pending = new Map()
vi.mock('../useWalletManagement', () => ({ useWallet: () => ({ chainId: 137 }) }))
vi.mock('../useRpcEndpoints', () => ({ useEndpointsRevision: () => 0 }))
vi.mock('../../utils/rpcProvider', () => ({ makeReadProvider: () => ({}) }))
vi.mock('../../config/assetTaxonomy', () => {
  const registry = [{ kind: 'native', id: 'native', symbol: 'POL', decimals: 18, chainId: 137 }]
  return { getPortfolioRegistry: () => registry }
})
vi.mock('../../lib/portfolio/batchBalances', () => ({
  readBalancesSettled: (registry, providers, address) =>
    new Promise((resolve) => pending.set(address, (value) => resolve([{ status: 'fulfilled', value }]))),
}))

import { useAccountAssets } from '../useAccountAssets'

const settle = (address, value) => act(async () => { pending.get(address)(value) })

describe('useAccountAssets', () => {
  beforeEach(() => pending.clear())

  it('keeps the exact balance beside the number', async () => {
    const { result } = renderHook(() => useAccountAssets('0xA'))
    await settle('0xA', 1999999999999999999n)
    expect(result.current.holdings).toMatchObject([{ balance: 2, balanceRaw: 1999999999999999999n }])
  })

  it('shows nothing, not the last account, while a new account is read', async () => {
    const { result, rerender } = renderHook(({ a }) => useAccountAssets(a), { initialProps: { a: '0xA' } })
    await settle('0xA', 5n)
    expect(result.current.holdings).toHaveLength(1)
    rerender({ a: '0xB' })
    expect(result.current.holdings).toEqual([])
    await settle('0xB', 9n)
    await waitFor(() => expect(result.current.holdings[0].balanceRaw).toBe(9n))
  })
})
