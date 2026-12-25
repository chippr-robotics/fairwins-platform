import { describe, it, expect } from 'vitest'
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics } from 'viem'
import { HASH_PERP_ACCOUNT_ABI } from '../../abis/HashPerpAccount'
import { HASH_PERP_ACCOUNT_FACTORY_ABI } from '../../abis/HashPerpAccountFactory'
import { normalizeAbi } from '../../lib/chains/readContract'
import { maxFeeBpsFor } from '../../lib/fees/feeQuote'
import { feeAllowance, openValue, platformFee } from '../../lib/hashperp/math'
import {
  ACCOUNT_CREATION_GAS_RESERVE,
  ACCRUAL_GAS_RESERVE,
  FALLBACK_ESTIMATE,
  READING_GAS_RESERVE,
  REQUEST_GAS_RESERVE,
  WRAPPER_GAS_RESERVE,
  addMarginCall,
  closeCall,
  gasLimit,
  openCall,
  pokeCall,
  requestedPositionId,
  removeMarginCall,
  withEstimate,
  withdrawCall,
} from '../../lib/hashperp/calls'
import { ACCOUNT, FACTORY, E18 } from './fixtures'

const decode = (abi, call) => decodeFunctionData({ abi: normalizeAbi(abi), data: call.data })
const RESERVES = ACCRUAL_GAS_RESERVE + READING_GAS_RESERVE + WRAPPER_GAS_RESERVE

describe('HashPerp calls', () => {
  const quote = { available: true, bps: 50, capBps: 250 }
  const fee = platformFee(E18, quote.bps)
  const value = openValue({ margin: 2n * E18, maxRequestPrice: 7n, fee })
  const maxFee = feeAllowance(fee)
  const args = { factory: FACTORY, isLong: false, size: 3n, margin: 2n * E18, maxFeeBps: maxFeeBpsFor(quote), maxFee, value }

  it('creates the account with the first open, at the factory', () => {
    const call = openCall({ ...args, account: null })
    expect(call.to).toBe(FACTORY)
    // margin + request price + the fee with its 10% headroom
    expect(call.value).toBe(2n * E18 + 7n + (E18 / 200n) * 11n / 10n)
    expect(decode(HASH_PERP_ACCOUNT_FACTORY_ABI, call)).toMatchObject({
      functionName: 'createAccountAndOpen',
      args: [false, 3n, 2n * E18, 50, maxFee],
    })
    expect(call.gas).toBe(gasLimit(FALLBACK_ESTIMATE.open, { createsAccount: true }))
  })

  it('opens on the existing account afterwards', () => {
    const call = openCall({ ...args, account: ACCOUNT })
    expect(call.to).toBe(ACCOUNT)
    expect(decode(HASH_PERP_ACCOUNT_ABI, call)).toMatchObject({
      functionName: 'requestOpen',
      args: [false, 3n, 2n * E18, 50, maxFee],
    })
    expect(openCall({ ...args, account: null }).gas - call.gas).toBe(ACCOUNT_CREATION_GAS_RESERVE)
  })

  it('caps the fee in coin at exactly the allowance the value carries', () => {
    // What is sent for the fee and the most that may be taken are the same number, so a fee
    // above the ticket's ceiling can never be made up from the margin or the account's balance.
    const call = openCall({ ...args, account: ACCOUNT })
    const [, , margin, , ceiling] = decode(HASH_PERP_ACCOUNT_ABI, call).args
    expect(call.value - margin - 7n).toBe(ceiling)
    expect(ceiling).toBe((E18 / 200n) * 11n / 10n)
  })

  it('reads the position number from a mined request’s logs, and never guesses one', () => {
    const abi = normalizeAbi(HASH_PERP_ACCOUNT_ABI)
    const topics = encodeEventTopics({ abi, eventName: 'OpenRequested', args: { id: 812n, treasury: FACTORY } })
    const data = encodeAbiParameters(
      [{ type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint16' }, { type: 'uint256' }],
      [false, 3n, 2n * E18, E18, 50, 5n],
    )
    const requested = { address: ACCOUNT, topics, data }
    const unrelated = { address: FACTORY, topics: ['0x' + '11'.repeat(32)], data: '0x' }
    // An ethers receipt hands back read-only arrays and extra fields; neither gets in the way.
    expect(requestedPositionId([unrelated, { ...requested, topics: Object.freeze([...topics]), index: 4 }])).toBe(812n)
    expect(requestedPositionId([unrelated])).toBeNull()
    expect(requestedPositionId([])).toBeNull()
    expect(requestedPositionId(undefined)).toBeNull()
    expect(requestedPositionId([{ address: ACCOUNT, topics, data: '0x' }])).toBeNull()
  })

  it('composes value per action', () => {
    expect(closeCall({ account: ACCOUNT, id: 1n, value: 7n }).value).toBe(7n)
    expect(closeCall({ account: ACCOUNT, id: 1n, value: 0n }).value).toBe(0n)
    expect(addMarginCall({ account: ACCOUNT, id: 1n, amount: 5n }).value).toBe(5n)
    expect(removeMarginCall({ account: ACCOUNT, id: 1n, amount: 5n }).value).toBe(0n)
    expect(withdrawCall({ account: ACCOUNT, amount: 5n }).value).toBe(0n)
    expect(decode(HASH_PERP_ACCOUNT_ABI, withdrawCall({ account: ACCOUNT, amount: 5n })).args).toEqual([5n])
  })

  it('leaves gas headroom for a reading, an accrual, due requests and the wrapper', () => {
    expect(gasLimit(100_000n)).toBe(120_000n + RESERVES + 2n * REQUEST_GAS_RESERVE)
    expect(withEstimate(withdrawCall({ account: ACCOUNT, amount: 1n }), 100_000n).gas).toBe(120_000n + RESERVES)
    const poke = pokeCall({ account: ACCOUNT, due: 20n })
    expect(decode(HASH_PERP_ACCOUNT_ABI, poke).args).toEqual([8n])
    expect(withEstimate(poke, 100_000n).gas).toBe(120_000n + RESERVES + 8n * REQUEST_GAS_RESERVE)
  })
})
