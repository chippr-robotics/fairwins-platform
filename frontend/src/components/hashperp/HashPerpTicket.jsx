import { useId } from 'react'
import PropTypes from 'prop-types'
import { HASH_PERP_BLOCK_TIME_MS } from '../../config/hashPerp'
import { bpsToPercent } from '../../lib/fees/feeQuote'
import {
  exposedShare,
  formatBlocksDuration,
  roundUpTo,
  unitLabel,
  MARGIN_BUFFER_PERCENT,
  WAD,
} from '../../lib/hashperp/math'
import { coin, inputValue, percent, units } from './display'
import { openBlocker, quoteTicket } from './ticket'

export default function HashPerpTicket({
  form,
  onChange,
  market,
  params,
  maxRequestPrice,
  minSize,
  feeQuote,
  account,
  writeRail,
  symbol,
  busy,
  onSubmit,
  locked = false,
  error,
  notice,
  isVault,
}) {
  const ids = { size: useId(), margin: useId(), side: useId(), help: useId() }
  const unit = unitLabel(params.unitHashrate)
  const quote = { ...quoteTicket({ form, market, params, maxRequestPrice, feeQuote }), minSize }
  const blocker = openBlocker({ form, quote, market, params, feeQuote, account, symbol })
  const noticeText = `${params.noticeBlocks.toLocaleString('en-US')} blocks (${formatBlocksDuration(params.noticeBlocks, HASH_PERP_BLOCK_TIME_MS)})`
  const share =
    quote.size != null
      ? exposedShare({
          isLong: form.isLong,
          size: quote.size,
          longOi: market.longOpenInterest,
          shortOi: market.shortOpenInterest,
          longPending: market.longPending,
          shortPending: market.shortPending,
        })
      : null
  const sides = [
    { isLong: true, label: 'Long', help: 'You receive the index. Gains when hashprice rises.' },
    { isLong: false, label: 'Short', help: 'You pay the index. A miner shorts to fix revenue.' },
  ]
  const blocked = writeRail.kind === 'unavailable'
  return (
    <form
      className="hp-card"
      aria-label="Request a position"
      onSubmit={(e) => {
        e.preventDefault()
        if (!blocker && !blocked && !locked) onSubmit(quote)
      }}
    >
      <h4>Request a position</h4>
      <fieldset className="hp-sides">
        <legend>Direction</legend>
        {sides.map((s) => (
          <label key={s.label} className={`hp-side hp-side-${s.label.toLowerCase()}${form.isLong === s.isLong ? ' is-on' : ''}`}>
            <input
              type="radio"
              name={ids.side}
              checked={form.isLong === s.isLong}
              onChange={() => onChange({ isLong: s.isLong })}
            />
            <span className="hp-side-name">{s.label}</span>
            <span className="hp-side-help">{s.help}</span>
          </label>
        ))}
      </fieldset>

      <div className="hp-field">
        <label htmlFor={ids.size}>Size ({unit})</label>
        <input
          id={ids.size}
          inputMode="decimal"
          autoComplete="off"
          value={form.size}
          onChange={(e) => onChange({ size: e.target.value })}
        />
      </div>

      <div className="hp-field">
        <label htmlFor={ids.margin}>Margin ({symbol})</label>
        <input
          id={ids.margin}
          inputMode="decimal"
          autoComplete="off"
          aria-describedby={ids.help}
          value={form.margin}
          onChange={(e) => onChange({ margin: e.target.value })}
        />
        <p id={ids.help} className="hp-hint">
          {quote.required != null
            ? `Minimum ${coin(quote.required, symbol)}. Suggested ${coin(quote.suggested, symbol)}: ${MARGIN_BUFFER_PERCENT}% more, `
            : `The minimum is ${percent(params.initialMarginRatio)} of notional; add more than that, `}
          because the index can rise before the block that mines the request.
        </p>
        {quote.suggested != null && (
          <div className="hp-actions">
            <button type="button" className="hp-btn-quiet" onClick={() => onChange({ margin: inputValue(roundUpTo(quote.required)) })}>
              Use minimum
            </button>
            <button type="button" className="hp-btn-quiet" onClick={() => onChange({ margin: inputValue(roundUpTo(quote.suggested)) })}>
              Use suggested
            </button>
          </div>
        )}
      </div>

      <div aria-live="polite">
        <dl className="hp-breakdown">
          <div>
            <dt>Notional (size × index, one day)</dt>
            <dd>{coin(quote.notional, symbol)}</dd>
          </div>
          <div>
            <dt>Margin</dt>
            <dd>{coin(quote.margin, symbol)}</dd>
          </div>
          <div>
            <dt>Price of a request (at most)</dt>
            <dd>{coin(maxRequestPrice, symbol)}</dd>
          </div>
          {feeQuote?.failed && (
            <div>
              <dt>FairWins fee</dt>
              <dd>could not be confirmed</dd>
            </div>
          )}
          {quote.bps > 0 && (
            <div>
              <dt>FairWins fee ({bpsToPercent(quote.bps)} of notional, at the index now)</dt>
              <dd>{coin(quote.fee, symbol)}</dd>
            </div>
          )}
          {quote.bps > 0 && quote.feeHeadroom > 0n && (
            <div>
              <dt>Fee allowance (stays in your balance if not used)</dt>
              <dd>{coin(quote.feeHeadroom, symbol)}</dd>
            </div>
          )}
          <div className="hp-breakdown-total">
            <dt>Total sent</dt>
            <dd>{coin(quote.total, symbol)}</dd>
          </div>
          {share != null && share < WAD && (
            <div>
              <dt>Exposed if it opened now</dt>
              <dd>
                {percent(share)} of {units(quote.size)} {unit}
              </dd>
            </div>
          )}
        </dl>
        <p className="hp-hint">Opens after {noticeText}, at the index of the block that executes it.</p>
        {quote.bps > 0 && quote.maxFee != null && (
          <p className="hp-hint">
            The fee is charged on the notional at the index of the block that includes your request, so it can differ
            from the figure above. It cannot come to more than {coin(quote.maxFee, symbol)}: above that the request
            fails and no fee is taken.
          </p>
        )}
      </div>

      <p className="hp-warning">
        A request is binding: it cannot be cancelled and has no price limit. Only matched size carries exposure. Any part
        of the price of a request{quote.bps > 0 ? ' or the fee allowance' : ''} that is not used stays in your trading
        account balance. You also pay the network fee in{' '}
        {symbol}.
      </p>
      {isVault && <p className="hp-hint">You are acting as a vault: this creates a proposal for its signers.</p>}

      {blocked ? (
        <p className="hp-notice" role="status">
          {writeRail.reason}
        </p>
      ) : (
        <>
          {writeRail.kind === 'signer-switch' && <p className="hp-hint">Your wallet will be asked to switch network first.</p>}
          <button type="submit" className="hp-btn-primary" disabled={busy || locked || Boolean(blocker)}>
            {busy ? 'Waiting for confirmation…' : `Request ${form.isLong ? 'long' : 'short'}`}
          </button>
          {blocker && (
            <p className="hp-hint" role="status">
              {blocker}
            </p>
          )}
        </>
      )}
      {error && (
        <p className="hp-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="hp-notice" role="status">
          {notice}
        </p>
      )}
    </form>
  )
}
HashPerpTicket.propTypes = {
  form: PropTypes.object.isRequired,
  onChange: PropTypes.func.isRequired,
  market: PropTypes.object.isRequired,
  params: PropTypes.object.isRequired,
  maxRequestPrice: PropTypes.any.isRequired,
  minSize: PropTypes.any.isRequired,
  feeQuote: PropTypes.object,
  account: PropTypes.object,
  writeRail: PropTypes.object.isRequired,
  symbol: PropTypes.string.isRequired,
  busy: PropTypes.bool,
  onSubmit: PropTypes.func.isRequired,
  locked: PropTypes.bool,
  error: PropTypes.string,
  notice: PropTypes.string,
  isVault: PropTypes.bool,
}
