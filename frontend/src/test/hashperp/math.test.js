import { describe, it, expect } from 'vitest'
import {
  WAD,
  effectiveSize,
  exposedShare,
  formatBlocksDuration,
  liquidationMove,
  mulDivUp,
  notional,
  closeValue,
  feeAllowance,
  openValue,
  platformFee,
  positionStatus,
  requiredMargin,
  roundUpTo,
  sideScale,
  suggestedMargin,
  unitLabel,
} from '../../lib/hashperp/math'

const E = WAD

describe('HashPerp preview arithmetic', () => {
  it('rounds notional and required margin up, as the contract does', () => {
    expect(mulDivUp(0n, 5n, 7n)).toBe(0n)
    expect(mulDivUp(10n, 1n, 3n)).toBe(4n)
    expect(notional(1n, 1n)).toBe(1n)
    expect(notional(2n * E, E / 2n)).toBe(E)
    expect(requiredMargin(2n * E, E / 2n, (15n * E) / 10n)).toBe((15n * E) / 10n)
    expect(suggestedMargin(2n * E, E / 2n, (15n * E) / 10n)).toBe((18n * E) / 10n)
  })

  it('floors the platform fee and sums what a request sends', () => {
    expect(platformFee(E, 50)).toBe(E / 200n)
    expect(platformFee(199n, 50)).toBe(0n)
    expect(platformFee(E, 0)).toBe(0n)
    // The fee is sent with headroom, rounded up; no fee means nothing extra.
    expect(feeAllowance(3n)).toBe(4n)
    expect(feeAllowance(1000n)).toBe(1100n)
    expect(feeAllowance(0n)).toBe(0n)
    expect(openValue({ margin: 100n, maxRequestPrice: 7n, fee: 3n })).toBe(111n)
    expect(openValue({ margin: 100n, maxRequestPrice: 7n, fee: 0n })).toBe(107n)
  })

  it('sends for a close only what the account balance does not already cover', () => {
    expect(closeValue({ maxRequestPrice: 7n, balance: 0n })).toBe(7n)
    expect(closeValue({ maxRequestPrice: 7n, balance: 3n })).toBe(4n)
    // A wallet with nothing in it can still close: the market takes the price from the balance.
    expect(closeValue({ maxRequestPrice: 7n, balance: 7n })).toBe(0n)
    expect(closeValue({ maxRequestPrice: 7n, balance: 90n })).toBe(0n)
    // An unread balance is not a full one.
    expect(closeValue({ maxRequestPrice: 7n, balance: null })).toBe(7n)
    expect(closeValue({ maxRequestPrice: 7n, balance: undefined })).toBe(7n)
    // A proposal executes later, against a balance nobody can read now.
    expect(closeValue({ maxRequestPrice: 7n, balance: 90n, deferred: true })).toBe(7n)
  })

  it('rounds a filled-in minimum up, never below the requirement', () => {
    expect(roundUpTo(1n)).toBe(10n ** 12n)
    expect(roundUpTo(10n ** 12n)).toBe(10n ** 12n)
  })

  it('scales the heavier side to the matched size', () => {
    expect(sideScale(0n, 5n)).toBe(0n)
    expect(sideScale(10n * E, 4n * E)).toBe((4n * E) / 10n)
    expect(sideScale(4n * E, 10n * E)).toBe(E)
    expect(effectiveSize(5n * E, 10n * E, 4n * E)).toBe(2n * E)
    expect(effectiveSize(5n * E, 0n, 4n * E)).toBe(0n)
    // Nobody on the other side: no exposure.
    expect(exposedShare({ isLong: false, size: E, longOi: 0n, shortOi: 0n })).toBe(0n)
    expect(exposedShare({ isLong: true, size: E, longOi: E, shortOi: E })).toBe(E / 2n)
  })

  it('finds the index at which a position reaches maintenance', () => {
    const base = { size: E, effectiveSize: E, equity: (15n * E) / 10n, ratio: (85n * E) / 100n, index: E }
    // At 150% margin a fully matched long survives any fall; with less equity a fall reaches it.
    expect(liquidationMove({ ...base, isLong: true }).kind).toBe('none')
    const long = liquidationMove({ ...base, isLong: true, equity: (9n * E) / 10n })
    expect(long.kind).toBe('move')
    expect(long.changeWad < 0n).toBe(true)
    const short = liquidationMove({ ...base, isLong: false })
    expect(short.changeWad > 0n).toBe(true)
    expect(liquidationMove({ ...base, isLong: true, equity: 0n }).kind).toBe('now')
    expect(liquidationMove({ ...base, isLong: true, index: 0n }).kind).toBe('none')
    // A long with no matched size is only reached by a rising requirement.
    expect(liquidationMove({ ...base, isLong: true, effectiveSize: 0n }).changeWad > 0n).toBe(true)
  })

  it('names where a position is in its life', () => {
    const p = { active: false, activeFromBlock: 110n, closeFromBlock: 0n }
    expect(positionStatus(p, 100n)).toMatchObject({ state: 'pending', blocksLeft: 10n, due: false })
    expect(positionStatus(p, 120n)).toMatchObject({ state: 'pending', due: true })
    expect(positionStatus({ ...p, active: true }, 120n).state).toBe('active')
    expect(positionStatus({ active: true, activeFromBlock: 1n, closeFromBlock: 130n }, 120n)).toMatchObject({
      state: 'closing',
      fromBlock: 130n,
    })
  })

  it('turns blocks into time and unitHashrate into a unit', () => {
    expect(formatBlocksDuration(1n, 13_000n)).toBe('under a minute')
    expect(formatBlocksDuration(300n, 13_000n)).toBe('about 65 min')
    expect(formatBlocksDuration(13_200n, 13_000n)).toBe('about 47.7 h')
    expect(formatBlocksDuration(100_000n, 13_000n)).toBe('about 15 days')
    expect([1000n, 1000000n, 1000000000n, 1000000000000n].map(unitLabel)).toEqual(['kH/s', 'MH/s', 'GH/s', 'TH/s'])
    expect(unitLabel(7n)).toBe('× 7 H/s')
  })
})
