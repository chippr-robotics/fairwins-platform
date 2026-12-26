/** Add margin, remove margin, request close and withdraw — one small form each. */
import { useIncompleteLock } from '../../hooks/useIncompleteLock'
import { useId, useState } from 'react'
import PropTypes from 'prop-types'
import ActionSheet from '../account/ActionSheet'
import { HASH_PERP_BLOCK_TIME_MS } from '../../config/hashPerp'
import { addMarginCall, closeCall, removeMarginCall, withdrawCall } from '../../lib/hashperp/calls'
import { closeValue, formatBlocksDuration } from '../../lib/hashperp/math'
import { coin, inputValue } from './display'
import { parseAmount } from './parse'

const TITLES = { add: 'Add margin', remove: 'Remove margin', close: 'Request close', withdraw: 'Withdraw' }

export default function HashPerpActionSheet({
  action,
  onClose,
  account,
  balance,
  walletBalance,
  maxRequestPrice,
  noticeBlocks,
  symbol,
  busy,
  deferred,
  onSubmit,
}) {
  const [amount, setAmount] = useState('')
  const [error, setError] = useState(null)
  const inputId = useId()
  // Spec 126: a changed amount, or reopening the sheet, releases it.
  const incompleteLock = useIncompleteLock(`${action.type}:${amount}`)
  const { type, view } = action
  const needsAmount = type !== 'close'
  const value = parseAmount(amount)

  const closeSends = closeValue({ maxRequestPrice, balance, deferred })
  const sends = type === 'add' ? value : type === 'close' ? closeSends : null
  let blocker = null
  if (needsAmount && value == null) blocker = 'Enter an amount.'
  else if (type === 'withdraw' && balance != null && value > balance) blocker = 'That is more than the balance.'
  else if (sends != null && walletBalance != null && sends > walletBalance) {
    blocker = `The wallet does not hold ${coin(sends, symbol)}.`
  }

  const submit = async (e) => {
    e.preventDefault()
    if (blocker) return
    setError(null)
    const id = view?.id
    const call =
      type === 'add'
        ? addMarginCall({ account, id, amount: value })
        : type === 'remove'
          ? removeMarginCall({ account, id, amount: value })
          : type === 'close'
            ? closeCall({ account, id, value: closeSends })
            : withdrawCall({ account, amount: value })
    try {
      await onSubmit(type, call)
      onClose()
    } catch (err) {
      incompleteLock.note(err)
      setError(err.message)
    }
  }

  return (
    <ActionSheet open onClose={onClose} title={TITLES[type]} closeDisabled={busy}>
      <form className="hp-view hp-sheet" onSubmit={submit}>
        {view && (
          <p className="hp-hint">
            {view.position.isLong ? 'Long' : 'Short'} position #{view.id.toString()} · margin{' '}
            {coin(view.position.margin, symbol)}
          </p>
        )}
        {type === 'add' && <p>Coin is sent from your wallet and added to this position&apos;s margin.</p>}
        {type === 'remove' && (
          <p>
            Margin moves to your trading account balance. What is left must still meet the initial margin at the index of
            the block that mines this.
          </p>
        )}
        {type === 'close' && (
          <>
            <p>
              The position is closed after {noticeBlocks.toLocaleString('en-US')} blocks (
              {formatBlocksDuration(noticeBlocks, HASH_PERP_BLOCK_TIME_MS)}), at the index of the block that executes it,
              and keeps its exposure until then. This cannot be cancelled.
            </p>
            {closeSends === 0n ? (
              <p>
                A request costs at most {coin(maxRequestPrice, symbol)}, taken from your trading account balance.
                Nothing is sent from your wallet. No FairWins fee.
              </p>
            ) : (
              <p>
                This sends {coin(closeSends, symbol)} so your trading account holds {coin(maxRequestPrice, symbol)},
                the most a request can cost. What is not used stays in your trading account balance. No FairWins fee.
              </p>
            )}
          </>
        )}
        {type === 'withdraw' && (
          <>
            <p>Coin leaves your trading account and goes to your wallet. No FairWins fee.</p>
            <p className="hp-hint">Balance: {coin(balance, symbol)}</p>
          </>
        )}
        {needsAmount && (
          <div className="hp-field">
            <label htmlFor={inputId}>Amount ({symbol})</label>
            <input id={inputId} inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />
            {type === 'withdraw' && balance != null && balance > 0n && (
              <button type="button" className="hp-btn-quiet" onClick={() => setAmount(inputValue(balance))}>
                Use whole balance
              </button>
            )}
          </div>
        )}
        <p className="hp-hint">You also pay the network fee in {symbol}.</p>
        <button type="submit" className="hp-btn-primary" disabled={busy || incompleteLock.locked || Boolean(blocker)}>
          {busy ? 'Waiting for confirmation…' : TITLES[type]}
        </button>
        {blocker && <p className="hp-hint">{blocker}</p>}
        {error && (
          <p className="hp-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </ActionSheet>
  )
}
HashPerpActionSheet.propTypes = {
  action: PropTypes.shape({ type: PropTypes.string.isRequired, view: PropTypes.object }).isRequired,
  onClose: PropTypes.func.isRequired,
  account: PropTypes.string.isRequired,
  balance: PropTypes.any,
  walletBalance: PropTypes.any,
  maxRequestPrice: PropTypes.any.isRequired,
  noticeBlocks: PropTypes.any.isRequired,
  symbol: PropTypes.string.isRequired,
  busy: PropTypes.bool,
  /** The call is a proposal that executes later (a vault): never count on today's balance. */
  deferred: PropTypes.bool,
  onSubmit: PropTypes.func.isRequired,
}
