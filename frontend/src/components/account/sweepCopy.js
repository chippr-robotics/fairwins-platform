import { NOT_SENT } from '../../lib/recovery/legacyKeys'

/** Why one asset stayed, as the end of "USDC: …". A code with no entry reads as a plain failure. */
const WHY = {
  [NOT_SENT.BELOW_FEE]: (coin) => `not enough ${coin} to pay the network fee`,
  [NOT_SENT.UNREAD]: () => 'the balance could not be read',
  [NOT_SENT.NO_FEE]: () => 'no network fee could be worked out',
  [NOT_SENT.FEE_ABOVE_LIMIT]: () => 'the network fee rose above the limit',
  [NOT_SENT.GAS_TOO_HIGH]: () => 'the network asked for too much gas',
  [NOT_SENT.GONE]: () => 'the balance was gone when we came to move it',
  [NOT_SENT.NOT_TRIED]: () => 'not tried, because an earlier transfer is not confirmed',
  [NOT_SENT.FAILED]: () => 'the transfer did not go through',
}

const symbols = (outcomes) => outcomes.map((o) => o.asset.symbol).join(', ')

/**
 * What to say after a sweep that did not move everything the account held, or `null` when it did.
 *
 * A coin that the other transfers' fees used up is not named: nothing of it stayed behind. An uncertain one is
 * said to be uncertain, never moved and never left.
 */
export function describeSweep(outcomes, { coin, network }) {
  const sent = outcomes.filter((o) => o.status === 'sent')
  const uncertain = outcomes.filter((o) => o.status === 'uncertain')
  const stayed = outcomes.filter((o) => (o.status === 'failed' || o.status === 'skipped') && o.reason !== NOT_SENT.EMPTY)

  if (sent.length + uncertain.length + stayed.length === 0) {
    return `Nothing was moved. We found no supported assets left in this account on ${network}.`
  }
  if (uncertain.length + stayed.length === 0) return null

  const parts = []
  if (uncertain.length === 0) parts.push(sent.length ? 'Not everything was moved.' : 'Nothing was moved.')
  else parts.push(`We could not confirm whether ${symbols(uncertain)} moved.`)
  if (sent.length) parts.push(`Moved: ${symbols(sent)}.`)
  if (stayed.length) {
    parts.push(`Not moved: ${stayed.map((o) => `${o.asset.symbol} (${(WHY[o.reason] ?? WHY[NOT_SENT.FAILED])(coin)})`).join(', ')}.`)
  }
  // The quote is withdrawn once something moved, so the next transfer starts with a new check.
  const canRetry = uncertain.length === 0 && stayed.some((o) => o.reason !== NOT_SENT.GONE)
  if (sent.length && canRetry) parts.push('Check balances again to try the rest.')
  return parts.join(' ')
}

export const shortAddr = (a) => (a ? `${a.substring(0, 6)}…${a.substring(a.length - 4)}` : '')

const EARLIER = {
  waiting: (symbol) =>
    `An earlier ${symbol} transfer is not confirmed yet, so nothing can be sent. Check balances again later. This page will not remember it after a reload; check the transaction before sending again.`,
  missing: (symbol) =>
    `The network has no record of an earlier ${symbol} transfer. If you transfer again, the new one takes its place, and at most one of the two can go through.`,
  sent: (symbol) => `Your earlier ${symbol} transfer went through.`,
  reverted: (symbol) => `Your earlier ${symbol} transfer failed on the network and moved nothing.`,
  mined: (symbol) =>
    `Your earlier ${symbol} transfer was processed, but we could not read whether it succeeded. Check it before sending again.`,
  closed: (symbol) =>
    `We could not find your earlier ${symbol} transfer, and another transaction may have taken its place. If it has not gone through already, it never will.`,
  unread: (symbol) => `We could not check an earlier ${symbol} transfer, so nothing can be sent yet. Check balances again.`,
}

/**
 * What a new balance check says about an earlier transfer that was never confirmed (`checkUnconfirmed`).
 * `destination` is the one entered now: the earlier transfer keeps its own, so a different one is named.
 */
export function describeEarlier({ asset, state, to }, destination) {
  const said = (EARLIER[state] ?? EARLIER.unread)(asset.symbol)
  if (state === 'reverted' || to.toLowerCase() === destination.toLowerCase()) return said
  return `${said} ${state === 'sent' ? 'It went' : 'If the earlier one goes through, it goes'} to ${shortAddr(to)}, not to the destination you entered now.`
}
