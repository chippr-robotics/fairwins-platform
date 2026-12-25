/**
 * The transactions the Hashprice view sends (spec 124). Writes go to the member's own trading
 * account (or to the factory, which creates it) — never to HashPerp directly.
 *
 * Gas: a node's estimate is made against the latest block, and the transaction is mined in a
 * later one where it can have a reading to take, an accrual to run and two more due requests to
 * execute. Every limit carries that headroom (ported from hash_perp's lib/gas.ts), plus the
 * wrapper's own overhead. Unused gas is not charged.
 */
import { encodeFunctionData, parseEventLogs } from 'viem'
import { HASH_PERP_ACCOUNT_ABI } from '../../abis/HashPerpAccount'
import { HASH_PERP_ACCOUNT_FACTORY_ABI } from '../../abis/HashPerpAccountFactory'
import { normalizeAbi } from '../chains/readContract'

export const ACCRUAL_GAS_RESERVE = 150_000n
export const READING_GAS_RESERVE = 150_000n
export const REQUEST_GAS_RESERVE = 110_000n
export const REQUESTS_PER_CALL = 2n
export const GAS_MARGIN_PERCENT = 20n
/** The clone call, the factory's `openTerms` and the treasury transfer. */
export const WRAPPER_GAS_RESERVE = 120_000n
/** Creating the trading account, on the first open. */
export const ACCOUNT_CREATION_GAS_RESERVE = 250_000n
export const MAX_POKE_REQUESTS = 8n

/** Stand-ins for a node's estimate where one could not be made. */
export const FALLBACK_ESTIMATE = Object.freeze({
  open: 500_000n,
  close: 300_000n,
  addMargin: 200_000n,
  removeMargin: 250_000n,
  withdraw: 150_000n,
  poke: 300_000n,
})

export function gasLimit(estimate, { requests = REQUESTS_PER_CALL, createsAccount = false } = {}) {
  return (
    (estimate * (100n + GAS_MARGIN_PERCENT)) / 100n +
    ACCRUAL_GAS_RESERVE +
    READING_GAS_RESERVE +
    requests * REQUEST_GAS_RESERVE +
    WRAPPER_GAS_RESERVE +
    (createsAccount ? ACCOUNT_CREATION_GAS_RESERVE : 0n)
  )
}

/** The same call with its limit recomputed from a live estimate. */
export function withEstimate(call, estimate) {
  return { ...call, gas: gasLimit(estimate, call.gasOptions) }
}

function build(kind, to, abi, functionName, args, value = 0n, gasOptions = {}) {
  return {
    kind,
    to,
    value,
    data: encodeFunctionData({ abi: normalizeAbi(abi), functionName, args }),
    gasOptions,
    gas: gasLimit(FALLBACK_ESTIMATE[kind], gasOptions),
  }
}

/** The first open creates the account in the same transaction; later ones go to the account. */
export function openCall({ account, factory, isLong, size, margin, maxFeeBps, maxFee, value }) {
  // Two ceilings: the rate the member was shown, and the most the fee may come to in coin. The
  // rate alone does not bound the amount, because the fee's base moves with the index.
  const args = [isLong, size, margin, maxFeeBps, maxFee]
  return account
    ? build('open', account, HASH_PERP_ACCOUNT_ABI, 'requestOpen', args, value)
    : build('open', factory, HASH_PERP_ACCOUNT_FACTORY_ABI, 'createAccountAndOpen', args, value, {
        createsAccount: true,
      })
}

export const closeCall = ({ account, id, value }) =>
  build('close', account, HASH_PERP_ACCOUNT_ABI, 'requestClose', [id], value)

export const addMarginCall = ({ account, id, amount }) =>
  build('addMargin', account, HASH_PERP_ACCOUNT_ABI, 'addMargin', [id, amount], amount)

export const removeMarginCall = ({ account, id, amount }) =>
  build('removeMargin', account, HASH_PERP_ACCOUNT_ABI, 'removeMargin', [id, amount])

export const withdrawCall = ({ account, amount }) =>
  build('withdraw', account, HASH_PERP_ACCOUNT_ABI, 'withdraw', [amount], 0n, { requests: 0n })

export function pokeCall({ account, due }) {
  const n = due < MAX_POKE_REQUESTS ? due : MAX_POKE_REQUESTS
  return build('poke', account, HASH_PERP_ACCOUNT_ABI, 'poke', [n], 0n, { requests: n })
}

/**
 * The number of the position a mined request opened, from that transaction's logs: the trading
 * account's own `OpenRequested`. Null when there are no logs to read (a proposal, a submitted
 * transaction, a rail that returns none) or none of them is that event — never a guess.
 */
export function requestedPositionId(logs) {
  if (!Array.isArray(logs) || logs.length === 0) return null
  try {
    const usable = logs
      .filter((log) => log && Array.isArray(log.topics) && typeof log.data === 'string')
      .map((log) => ({ address: log.address, topics: [...log.topics], data: log.data }))
    const [event] = parseEventLogs({ abi: normalizeAbi(HASH_PERP_ACCOUNT_ABI), logs: usable, eventName: 'OpenRequested' })
    return typeof event?.args?.id === 'bigint' ? event.args.id : null
  } catch {
    return null
  }
}
