import { describe, it, expect } from 'vitest'
import { encodeErrorResult } from 'viem'
import { HASH_PERP_ABI } from '../../abis/HashPerp'
import { HASH_PERP_ACCOUNT_ABI } from '../../abis/HashPerpAccount'
import { HASH_PERP_ACCOUNT_FACTORY_ABI } from '../../abis/HashPerpAccountFactory'
import { normalizeAbi } from '../../lib/chains/readContract'
import { CANCELLED_MESSAGE, decodeHashPerpError, describeHashPerpError, isRevert } from '../../lib/hashperp/errors'

const revert = (abi, errorName, args = []) => ({ data: encodeErrorResult({ abi: normalizeAbi(abi), errorName, args }) })

describe('HashPerp errors', () => {
  it('decodes the market, account and factory errors from revert bytes, however nested', () => {
    expect(describeHashPerpError(revert(HASH_PERP_ABI, 'IndexNotReady', [1n, 3n]))).toBe(
      'There is no index right now: it needs 3 readings and has 1.',
    )
    expect(
      describeHashPerpError(revert(HASH_PERP_ABI, 'InsufficientMargin', [10n ** 18n, 2n * 10n ** 18n]), 'ETC'),
    ).toBe('Margin too low: 1 ETC against 2 ETC required at the index now.')
    expect(describeHashPerpError({ info: { error: revert(HASH_PERP_ACCOUNT_ABI, 'FeeAboveQuoted') } })).toMatch(
      /rose above the rate you were shown/,
    )
    expect(describeHashPerpError({ cause: revert(HASH_PERP_ACCOUNT_FACTORY_ABI, 'EnforcedPause') })).toMatch(/paused/)
    // The amount ceiling: both figures, and that nothing moved.
    expect(
      describeHashPerpError(revert(HASH_PERP_ACCOUNT_ABI, 'FeeAboveMaximum', [12n * 10n ** 15n, 11n * 10n ** 15n]), 'ETC'),
    ).toBe(
      'The index rose after you were quoted, and the platform fee would have been 0.012 ETC, above the 0.011 ETC you agreed to. Nothing was moved. Check the new figures and request again.',
    )
  })

  it('reads a viem-decoded error object', () => {
    const err = { cause: { name: 'ContractFunctionRevertedError', data: { errorName: 'NotActive', args: [1n] } } }
    expect(decodeHashPerpError(err).name).toBe('NotActive')
    expect(isRevert(err)).toBe(true)
  })

  it('says a cancelled confirmation moved nothing', () => {
    expect(describeHashPerpError({ code: 'ACTION_REJECTED' })).toBe(CANCELLED_MESSAGE)
    expect(describeHashPerpError({ cause: { name: 'UserRejectedRequestError' } })).toBe(CANCELLED_MESSAGE)
    expect(describeHashPerpError({ code: 4001 })).toBe('The confirmation was cancelled. Nothing was moved.')
  })

  it('falls back to the short message for anything else', () => {
    expect(describeHashPerpError({ shortMessage: 'RPC is down', message: 'long' })).toBe('RPC is down')
    expect(describeHashPerpError({ data: '0xdeadbeef', message: 'odd' })).toBe('odd')
    expect(isRevert(new Error('timeout'))).toBe(false)
  })
})
