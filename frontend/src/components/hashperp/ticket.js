/** The ticket's figures and the reason it cannot be sent yet — pure, from the form and the chain. */
import {
  feeAllowance,
  notional as notionalOf,
  openValue,
  platformFee,
  requiredMargin,
  suggestedMargin,
} from '../../lib/hashperp/math'
import { coin, inputValue } from './display'
import { parseAmount } from './parse'

/** Everything the ticket shows and sends, from the form and the chain. */
export function quoteTicket({ form, market, params, maxRequestPrice, feeQuote }) {
  const size = parseAmount(form.size)
  const margin = parseAmount(form.margin)
  const hasIndex = market.ready && market.index > 0n
  const notional = size != null && hasIndex ? notionalOf(size, market.index) : null
  const required = notional != null ? requiredMargin(size, market.index, params.initialMarginRatio) : null
  const suggested = notional != null ? suggestedMargin(size, market.index, params.initialMarginRatio) : null
  const feeKnown = Boolean(feeQuote && !feeQuote.failed)
  const bps = feeKnown && feeQuote.available ? feeQuote.bps : 0
  const fee = feeKnown && notional != null ? platformFee(notional, bps) : null
  const total = fee != null && margin != null ? openValue({ margin, maxRequestPrice, fee }) : null
  // Sent on top of the fee in case the index rises before the request is mined; what is not
  // used is credited to the trading account's balance.
  const feeHeadroom = fee != null ? feeAllowance(fee) - fee : null
  // The most the fee may come to. The account refuses the request above it, so the allowance
  // sent is also the ceiling on what can be taken.
  const maxFee = fee != null ? feeAllowance(fee) : null
  return { size, margin, notional, required, suggested, bps, fee, feeHeadroom, maxFee, total }
}

/** Why the request cannot be made yet, or null when it can. */
export function openBlocker({ form, quote, market, params, feeQuote, account, symbol }) {
  if (!account) return 'Reading your trading account…'
  if (account.status === 'unreadable') return 'Your trading account could not be read, so nothing can be opened yet.'
  const { openBlock, walletBalance, factoryUnread, factoryDisagrees } = account.value
  if (factoryUnread) {
    return 'The account factory could not be read, so a new position cannot be requested. Closing, margin and withdrawal still work.'
  }
  if (factoryDisagrees) {
    return 'The account factory no longer names this trading account, so a new position cannot be requested from here. Closing, margin and withdrawal still work.'
  }
  if (openBlock === 'EnforcedPause') return 'New positions are paused. Closing, margin and withdrawal still work.'
  if (openBlock === 'SanctionedAddress') return 'This address is restricted by sanctions screening, so it cannot open positions.'
  if (!market.ready) {
    return `There is no index right now (${market.readings} of the ${params.minReadings} readings needed), so nothing can be opened.`
  }
  if (market.index === 0n) return 'The index is zero, so positions cannot be requested.'
  if (!feeQuote) return 'Reading the platform fee…'
  if (feeQuote.failed) return 'The platform fee could not be confirmed, so a position cannot be opened.'
  if (quote.size == null) return 'Enter a size.'
  if (quote.size < quote.minSize) return `The smallest size is ${inputValue(quote.minSize)}.`
  if (quote.notional < params.minNotional) {
    return `Too small: the notional must be at least ${coin(params.minNotional, symbol)}.`
  }
  const side = form.isLong
    ? market.longOpenInterest + market.longPending
    : market.shortOpenInterest + market.shortPending
  if (side + quote.size > params.maxOpenInterest) return 'That would take this side over its open interest limit.'
  if (quote.margin == null) return 'Enter the margin.'
  if (quote.margin < quote.required) return `The margin must be at least ${coin(quote.required, symbol)}.`
  if (walletBalance != null && quote.total > walletBalance) {
    return `The wallet does not hold the ${coin(quote.total, symbol)} this sends.`
  }
  return null
}
