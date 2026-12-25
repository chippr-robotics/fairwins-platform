import { useId, useState } from 'react'
import PropTypes from 'prop-types'
import SensitiveValue from '../common/SensitiveValue'
import { liquidationMove, positionStatus } from '../../lib/hashperp/math'
import { coin, percent, statusText, units } from './display'

function Row({ view, market, params, unit, symbol, canWrite, onAction }) {
  const { position } = view
  const state = positionStatus(position, market.blockNumber).state
  const direction = position.isLong ? 'Long' : 'Short'
  const below = position.active && market.ready && view.equity < view.maintenanceMargin
  const move =
    position.active && market.ready && !below
      ? liquidationMove({
          isLong: position.isLong,
          size: position.size,
          effectiveSize: view.effectiveSize,
          equity: view.equity,
          ratio: params.maintenanceMarginRatio,
          index: market.index,
        })
      : null
  const name = `${direction.toLowerCase()} position ${view.id}`
  return (
    <li className="hp-position">
      <div className="hp-position-head">
        <span className={`hp-pill hp-pill-${direction.toLowerCase()}`}>{direction}</span>
        <span>
          {units(position.size)} {unit}
        </span>
        <span className="hp-hint">#{view.id.toString()}</span>
        <span className="hp-hint">{statusText(position, market.blockNumber)}</span>
        {below && <span className="hp-pill hp-pill-warn">{view.closeout ? 'Below close-out' : 'Below maintenance'}</span>}
      </div>
      <dl className="hp-stats">
        <div>
          <dt>Margin</dt>
          <dd>
            <SensitiveValue>{coin(position.margin, symbol)}</SensitiveValue>
          </dd>
        </div>
        <div>
          <dt>Equity</dt>
          <dd>
            <SensitiveValue>{coin(view.equity, symbol)}</SensitiveValue>
          </dd>
        </div>
        <div>
          <dt>Notional</dt>
          <dd>
            <SensitiveValue>{coin(view.notional, symbol)}</SensitiveValue>
          </dd>
        </div>
      </dl>
      {move?.kind === 'move' && (
        <p className="hp-hint">
          Below maintenance if the index {move.changeWad < 0n ? 'falls' : 'rises'} about {percent(move.changeWad)}, at
          today&apos;s matched size and before funding.
        </p>
      )}
      {canWrite && (
        <div className="hp-actions">
          <button type="button" className="hp-btn-quiet" aria-label={`Add margin to ${name}`} onClick={() => onAction('add', view)}>
            Add margin
          </button>
          {position.active && (
            <button
              type="button"
              className="hp-btn-quiet"
              aria-label={`Remove margin from ${name}`}
              disabled={!market.ready}
              onClick={() => onAction('remove', view)}
            >
              Remove margin
            </button>
          )}
          {state === 'active' && (
            <button type="button" className="hp-btn-quiet" aria-label={`Request close of ${name}`} onClick={() => onAction('close', view)}>
              Request close
            </button>
          )}
        </div>
      )}
    </li>
  )
}
Row.propTypes = {
  view: PropTypes.object.isRequired,
  market: PropTypes.object.isRequired,
  params: PropTypes.object.isRequired,
  unit: PropTypes.string.isRequired,
  symbol: PropTypes.string.isRequired,
  canWrite: PropTypes.bool,
  onAction: PropTypes.func.isRequired,
}

const FIND_OUTCOME = {
  found: null,
  'not-yours': 'Your trading account holds no open position with that number.',
  unreadable: 'That position could not be read. Try again.',
}

/** A partial list cannot be trusted to show every position, so one can be asked for by number. */
function FindPosition({ onFind }) {
  const inputId = useId()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)
  const valid = /^[1-9][0-9]{0,17}$/.test(text.trim())
  const submit = async (e) => {
    e.preventDefault()
    if (!valid || busy) return
    setBusy(true)
    setMessage(null)
    try {
      const outcome = await onFind(BigInt(text.trim()))
      setMessage(FIND_OUTCOME[outcome] ?? FIND_OUTCOME.unreadable)
      if (outcome === 'found') setText('')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="hp-find" onSubmit={submit}>
      <div className="hp-field">
        <label htmlFor={inputId}>Position number</label>
        <input id={inputId} inputMode="numeric" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <button type="submit" className="hp-btn-quiet" disabled={!valid || busy}>
        {busy ? 'Looking…' : 'Find position'}
      </button>
      {message && (
        <p className="hp-hint" role="status">
          {message}
        </p>
      )}
    </form>
  )
}
FindPosition.propTypes = { onFind: PropTypes.func.isRequired }

export default function HashPerpPositions({ positions, hasAccount, onRetry, onFind, ...rowProps }) {
  let body
  if (!hasAccount) body = <p className="hp-hint">No positions yet.</p>
  else if (!positions) body = <p className="hp-hint">Reading your positions…</p>
  else if (positions.status !== 'read') {
    body = (
      <p className="hp-notice" role="alert">
        Your positions could not be read.{' '}
        <button type="button" className="hp-btn-quiet" onClick={onRetry}>
          Try again
        </button>
      </p>
    )
  } else {
    const { rows, partial, total, searched } = positions.value
    body = (
      <>
        {partial && (
          <div className="hp-notice" role="status">
            <p>
              This list may be missing positions. The market has {total.toLocaleString('en-US')}, the first{' '}
              {searched.toLocaleString('en-US')} were searched, and your trading account&apos;s own record of its
              requests could not be read in full. A position that is not listed is still yours: find it by its number.
              The number is shown when a request is confirmed, and is in the request&apos;s transaction on the
              explorer.
            </p>
            {onFind && <FindPosition onFind={onFind} />}
          </div>
        )}
        {rows.length === 0 ? (
          <p className="hp-hint">{partial ? 'None of yours found so far.' : 'No positions yet.'}</p>
        ) : (
          <ul className="hp-positions">
            {rows.map((view) => (
              <Row key={String(view.id)} view={view} {...rowProps} />
            ))}
          </ul>
        )}
      </>
    )
  }
  return (
    <section className="hp-card" aria-label="Your positions">
      <h4>Your positions</h4>
      {body}
    </section>
  )
}
HashPerpPositions.propTypes = {
  positions: PropTypes.object,
  hasAccount: PropTypes.bool,
  onRetry: PropTypes.func.isRequired,
  onFind: PropTypes.func,
}
