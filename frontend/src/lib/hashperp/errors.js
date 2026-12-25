/**
 * Turn a failed HashPerp simulation or transaction into one plain sentence (spec 124). Decodes
 * the custom errors of the market, the member's trading account and the account factory, from
 * either a viem error or an ethers one (which carries the revert bytes as `data`).
 */
import { decodeErrorResult } from 'viem'
import { HASH_PERP_ABI } from '../../abis/HashPerp'
import { HASH_PERP_ACCOUNT_ABI } from '../../abis/HashPerpAccount'
import { HASH_PERP_ACCOUNT_FACTORY_ABI } from '../../abis/HashPerpAccountFactory'
import { normalizeAbi } from '../chains/readContract'
import { formatUnitsForDisplay } from '../format/amount'

export const CANCELLED_MESSAGE = 'The confirmation was cancelled. Nothing was moved.'

const ERROR_ABI = [
  ...HASH_PERP_ABI,
  ...normalizeAbi(HASH_PERP_ACCOUNT_ABI),
  ...normalizeAbi(HASH_PERP_ACCOUNT_FACTORY_ABI),
].filter((f) => f.type === 'error')

const coin = (v, s) => (typeof v === 'bigint' ? `${formatUnitsForDisplay(v, 18, { maxFractionDigits: 6 })} ${s}` : '—')
const count = (v) => (typeof v === 'bigint' ? v.toLocaleString('en-US') : '—')

const MESSAGES = {
  ZeroAmount: () => 'The amount must be greater than zero.',
  InsufficientBalance: (a, s) => `Not enough balance: ${coin(a?.[0], s)} available, ${coin(a?.[1], s)} needed.`,
  TransferFailed: () => 'The withdrawal could not be delivered.',
  IndexUnavailable: () => 'The index is zero, so positions cannot be requested.',
  IndexNotReady: (a) => `There is no index right now: it needs ${count(a?.[1])} readings and has ${count(a?.[0])}.`,
  SizeTooSmall: () => 'The size is below the contract minimum.',
  NotionalTooSmall: (a, s) => `The position is too small: notional ${coin(a?.[0], s)}, minimum ${coin(a?.[1], s)}.`,
  OpenInterestCap: () => 'That would take this side over its open interest limit, counting positions that are waiting to open.',
  InsufficientMargin: (a, s) => `Margin too low: ${coin(a?.[0], s)} against ${coin(a?.[1], s)} required at the index now.`,
  UnknownPosition: () => 'That position is not open. It was closed or removed, or its close is due and this call would execute it first.',
  NotActive: () => 'That position has not opened yet. It is still waiting out its notice.',
  CloseAlreadyRequested: () => 'That position is already closing. It closes when its notice runs out.',
  NotPositionOwner: () => "Only the position's owner can do that.",
  NotLiquidatable: (a, s) => `The position is not below its maintenance margin: equity ${coin(a?.[0], s)} against ${coin(a?.[1], s)}.`,
  SidePotTooSmall: (a, s) => `This side's pot holds ${coin(a?.[0], s)}, less than the ${coin(a?.[1], s)} requested.`,
  ReentrancyGuardReentrantCall: () => 'The contract rejected a re-entrant call.',
  // The member's trading account
  NotOwner: () => 'Only the account that owns this trading account can do that.',
  ZeroAddress: () => 'The contract rejected an empty address.',
  FeeAboveQuoted: () => 'The platform fee rose above the rate you were shown. Nothing was moved. Check the new rate and try again.',
  FeeAboveMaximum: (a, s) =>
    `The index rose after you were quoted, and the platform fee would have been ${coin(a?.[0], s)}, above the ${coin(a?.[1], s)} you agreed to. Nothing was moved. Check the new figures and request again.`,
  FeeAboveCap: () => "The platform fee reported is above the account's fixed cap, so the position was refused.",
  InsufficientValue: (a, s) => `The amount sent, ${coin(a?.[0], s)}, does not cover the platform fee of ${coin(a?.[1], s)}.`,
  TreasuryTransferFailed: () => 'The platform fee could not be delivered, so the position was refused.',
  OwnerTransferFailed: () => 'The coin could not be delivered to your address.',
  UnexpectedNativeValue: () => 'The trading account does not accept coin sent this way.',
  ResidualFunds: () => 'The call would have left coin in the trading account, so it was refused.',
  // The factory
  AccountExists: () => 'A trading account already exists for this address. Reload and try again.',
  EnforcedPause: () => 'New positions are paused right now. Closing, margin and withdrawal still work.',
  SanctionedAddress: () => 'This address is restricted by sanctions screening, so new positions cannot be opened.',
  TemplateMarketMismatch: () => 'The trading account factory is configured for a different market.',
}

const REVERT_HEX = /^0x[0-9a-fA-F]{8,}$/

/** The revert bytes of an error, looked for where viem, ethers and wallets put them. */
function revertData(error) {
  const seen = new Set()
  const queue = [error]
  while (queue.length) {
    const e = queue.shift()
    if (!e || typeof e !== 'object' || seen.has(e)) continue
    seen.add(e)
    for (const value of [e.data, e.raw]) {
      if (typeof value === 'string' && REVERT_HEX.test(value)) return value
    }
    queue.push(e.cause, e.data, e.info, e.error, e.originalError)
  }
  return null
}

/** `{ name, args }` of a known custom error, or null. */
export function decodeHashPerpError(error) {
  for (let e = error, i = 0; e && i < 8; e = e.cause, i += 1) {
    const d = e.data
    if (d && typeof d === 'object' && typeof d.errorName === 'string') return { name: d.errorName, args: d.args }
  }
  const data = revertData(error)
  if (!data) return null
  try {
    const decoded = decodeErrorResult({ abi: ERROR_ABI, data })
    return { name: decoded.errorName, args: decoded.args }
  } catch {
    return null
  }
}

export function isUserRejection(error) {
  for (let e = error, i = 0; e && i < 8; e = e.cause, i += 1) {
    if (e.name === 'UserRejectedRequestError' || e.code === 4001 || e.code === 'ACTION_REJECTED') return true
  }
  return false
}

/** A simulation that says the call would revert, as opposed to one that could not be run. */
export function isRevert(error) {
  if (decodeHashPerpError(error)) return true
  for (let e = error, i = 0; e && i < 8; e = e.cause, i += 1) {
    if (e.name === 'ExecutionRevertedError' || e.name === 'ContractFunctionRevertedError') return true
    if (e.code === 'CALL_EXCEPTION' || e.code === 3) return true
  }
  return false
}

export function describeHashPerpError(error, symbol = 'ETC') {
  if (isUserRejection(error)) return CANCELLED_MESSAGE
  const decoded = decodeHashPerpError(error)
  if (decoded) {
    return MESSAGES[decoded.name]?.(decoded.args, symbol) ?? `The contract rejected the call (${decoded.name}).`
  }
  return error?.shortMessage || error?.message || 'The transaction failed.'
}
