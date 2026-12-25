/**
 * HashPerp arithmetic mirrored for previews (spec 124). The contract is the authority; these only
 * say what a transaction is expected to do. Every money value is a bigint — no floats.
 */
export const WAD = 10n ** 18n
const BPS = 10_000n

export const abs = (x) => (x < 0n ? -x : x)
export const min = (a, b) => (a < b ? a : b)

export function mulDivUp(a, b, denominator) {
  const product = a * b
  return product === 0n ? 0n : (product - 1n) / denominator + 1n
}

/** Notional in wei of `size` (18 decimals) at `index`, rounded up as the contract does on entry. */
export function notional(size, index) {
  return mulDivUp(size, index, WAD)
}

/** Margin the contract requires to request `size` at `index`. */
export function requiredMargin(size, index, initialMarginRatio) {
  return mulDivUp(notional(size, index), initialMarginRatio, WAD)
}

/** Percent added on top of the requirement by the suggested margin. */
export const MARGIN_BUFFER_PERCENT = 20n

export function suggestedMargin(size, index, initialMarginRatio) {
  return mulDivUp(requiredMargin(size, index, initialMarginRatio), 100n + MARGIN_BUFFER_PERCENT, 100n)
}

/** Round wei UP to `decimals` places, so a filled-in minimum is never below the minimum. */
export function roundUpTo(wei, decimals = 6) {
  const step = 10n ** BigInt(18 - decimals)
  return mulDivUp(wei, 1n, step) * step
}

/** Platform fee on a request to open: floor(notional × bps / 10000). */
export function platformFee(notionalWei, bps) {
  return (notionalWei * BigInt(bps)) / BPS
}

/**
 * Percent sent on top of the quoted fee. The fee is a share of notional at the index of the block
 * that MINES the request, and a reading can move the index after the quote. The member's
 * `maxFeeBps` bounds the rate, which does not bound the amount when the base moves; the fee plus
 * this headroom is both what is sent for the fee and the `maxFee` ceiling the account enforces.
 * What the fee does not use is credited to the trading account's balance, never kept.
 */
export const FEE_HEADROOM_PERCENT = 10n

/** The quoted fee plus its headroom. Zero stays zero: no fee, nothing extra is sent. */
export function feeAllowance(fee) {
  return fee === 0n ? 0n : mulDivUp(fee, 100n + FEE_HEADROOM_PERCENT, 100n)
}

/**
 * What a request to close sends. The market takes a request's price from the account's balance
 * after crediting what was sent, so a balance that already covers it needs nothing from the
 * wallet — and a member whose wallet is empty can still close. An unread balance is not a zero
 * balance and not a full one: the whole price is sent. So is it when the request is `deferred`
 * (a vault proposal): it executes later, against a balance nobody can read now, and two proposed
 * closes would otherwise both count on the same coin.
 */
export function closeValue({ maxRequestPrice, balance, deferred = false }) {
  if (deferred || typeof balance !== 'bigint') return maxRequestPrice
  return balance >= maxRequestPrice ? 0n : maxRequestPrice - balance
}

/** What a request to open sends: margin, the most a request can cost, and the fee allowance. */
export function openValue({ margin, maxRequestPrice, fee }) {
  return margin + maxRequestPrice + feeAllowance(fee)
}

/** Size that carries exposure for a position of `size` on a side holding `sideOi`. */
export function effectiveSize(size, sideOi, otherOi) {
  if (sideOi === 0n) return 0n
  return (size * min(sideOi, otherOi)) / sideOi
}

/** Fraction of a side that is matched, 18 decimals. */
export function sideScale(sideOi, otherOi) {
  if (sideOi === 0n) return 0n
  return (min(sideOi, otherOi) * WAD) / sideOi
}

/**
 * The share (18 decimals) of a new position of `size` that would carry exposure if it opened
 * against the open interest there is now, waiting positions on both sides included.
 */
export function exposedShare({ isLong, size, longOi, shortOi, longPending = 0n, shortPending = 0n }) {
  const side = (isLong ? longOi + longPending : shortOi + shortPending) + size
  const other = isLong ? shortOi + shortPending : longOi + longPending
  return sideScale(side, other)
}

/**
 * The index at which equity reaches `ratio` of notional, holding the matched size constant and
 * ignoring funding. `none`: no index above zero takes it there. `now`: already below the line.
 */
export function liquidationMove({ isLong, size, effectiveSize: eff, equity, ratio, index }) {
  const required = (((size * index) / WAD) * ratio) / WAD
  const buffer = equity - required
  if (buffer < 0n) return { kind: 'now' }
  if (index === 0n) return { kind: 'none' }
  const slope = (isLong ? eff : -eff) - (size * ratio) / WAD
  if (slope === 0n) return { kind: 'none' }
  const delta = (buffer * WAD) / abs(slope)
  if (slope > 0n) {
    if (delta >= index) return { kind: 'none' }
    return { kind: 'move', index: index - delta, changeWad: -((delta * WAD) / index) }
  }
  return { kind: 'move', index: index + delta, changeWad: (delta * WAD) / index }
}

/** Where a position is in its life, as of `blockNumber`. */
export function positionStatus(position, blockNumber) {
  if (position.active && position.closeFromBlock === 0n) return { state: 'active', blocksLeft: 0n, due: false }
  const fromBlock = position.active ? position.closeFromBlock : position.activeFromBlock
  const blocksLeft = fromBlock > blockNumber ? fromBlock - blockNumber : 0n
  return { state: position.active ? 'closing' : 'pending', fromBlock, blocksLeft, due: blocksLeft === 0n }
}

/** Approximate duration of a number of blocks. */
export function formatBlocksDuration(blocks, blockTimeMs) {
  const minutes = Number((blocks * blockTimeMs) / 1000n) / 60
  if (minutes < 1) return 'under a minute'
  if (minutes < 90) return `about ${Math.round(minutes)} min`
  const hours = minutes / 60
  if (hours < 48) return `about ${hours.toFixed(1)} h`
  return `about ${Math.round(hours / 24)} days`
}

const UNIT_LABELS = new Map([
  [1n, 'H/s'],
  [1_000n, 'kH/s'],
  [1_000_000n, 'MH/s'],
  [1_000_000_000n, 'GH/s'],
  [1_000_000_000_000n, 'TH/s'],
])

/** The hashrate one unit stands for, from the contract's `unitHashrate`. */
export function unitLabel(unitHashrate) {
  return UNIT_LABELS.get(BigInt(unitHashrate)) ?? `× ${BigInt(unitHashrate).toLocaleString('en-US')} H/s`
}
