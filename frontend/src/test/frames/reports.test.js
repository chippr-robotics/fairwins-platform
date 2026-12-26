import { describe, it, expect, vi } from 'vitest'
import { readNetworkFee, enrichTransfers } from '../../data/reports/receiptEnrichment'
import { computeTotals } from '../../data/reports/reportBuilder'
import { createReportDataSource } from '../../data/reports/reportDataSource'
import { getPublicClient } from '../../lib/chains/publicClient'
import { PARTIAL, SPONSORED, SENDER, SPONSOR } from '../fixtures/frameTransactions'

vi.mock('../../lib/chains/publicClient', () => ({ getPublicClient: vi.fn() }))

const viemReceipt = (c) => ({
  ...c.receipt,
  gasUsed: BigInt(c.receipt.gasUsed),
  effectiveGasPrice: 10n,
  blockNumber: 16n,
})

describe('network fees for frame transactions (R6)', () => {
  it('uses the payer: a sponsored member paid nothing', () => {
    expect(readNetworkFee(SPONSORED.receipt, SENDER)).toEqual({
      feeNative: null,
      feeUnavailableReason: 'Paid by another account — you paid no gas fee.',
    })
  })

  it('states no figure when the member did pay', () => {
    for (const fee of [readNetworkFee(PARTIAL.receipt, SENDER), readNetworkFee(SPONSORED.receipt, SPONSOR)]) {
      expect(fee.feeNative).toBeNull()
      expect(fee.feeNotKnown).toBe(true)
      expect(fee.feeUnavailableReason).toMatch(/only a minimum/)
    }
  })

  it('says when the payer could not be read', () => {
    const fee = readNetworkFee({ type: 6, from: SENDER, gasUsed: 1n, gasPrice: 1n }, SENDER)
    expect(fee).toMatchObject({ feeNative: null, feeNotKnown: true })
    expect(fee.feeUnavailableReason).toMatch(/who paid could not be read/)
  })

  it('keeps every other type as it was', () => {
    expect(readNetworkFee({ type: 'eip1559', from: SENDER, gasUsed: 10n ** 9n, effectiveGasPrice: 10n ** 9n }, SENDER)).toEqual({
      feeNative: 1,
      feeUnavailableReason: null,
    })
    expect(readNetworkFee({ from: SPONSOR }, SENDER).feeUnavailableReason).toBe('Not sent by you — no gas fee paid.')
  })

  it('carries the payer from the viem adapter to the line item', async () => {
    getPublicClient.mockReturnValue({
      getTransactionReceipt: async () => viemReceipt(SPONSORED),
      getBlock: async () => ({ timestamp: 1n }),
    })
    const reader = createReportDataSource({ chainId: 137, repository: {} })
    const [item] = await enrichTransfers([{ txHash: SPONSORED.hash, blockNumber: 16 }], {
      reader,
      userAddress: SENDER,
    })
    expect(item.feeNative).toBeNull()
    expect(item.feeUnavailableReason).toMatch(/Paid by another account/)
  })

  it('counts unknown fees in the totals, and adds nothing when there are none', () => {
    const line = { tokenTicker: 'X', direction: 'deposit', amountNumber: 1, usdValue: 1 }
    expect(computeTotals([{ ...line, feeNative: null, feeNotKnown: true }], 'ETC').overall.networkFeeUnknownCount).toBe(1)
    expect('networkFeeUnknownCount' in computeTotals([{ ...line, feeNative: 2 }], 'ETC').overall).toBe(false)
  })
})
