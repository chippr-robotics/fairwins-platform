/**
 * The question a member is asked when a relayed request got no answer (B-054). Mounted once in
 * App.jsx; `lib/relay/relayDecision.js` is how the gasless seam reaches it.
 *
 * It never says the request failed, and nothing is sent without a press here. Between questions it
 * shows one line, not a dialog, saying what is being waited for: a wallet or an unlock window must
 * stay reachable then.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { setRelayDecisionHost } from '../../lib/relay/relayDecision'
import { NETWORKS } from '../../config/networks'
import './RelayDecisionHost.css'

const REQUESTS = {
  createWager: 'request to create a wager',
  acceptWager: 'acceptance of a wager',
  acceptOpenWager: 'acceptance of a wager',
  claimPayout: 'claim of your winnings',
  claimRefund: 'refund request',
  declareDraw: 'draw request',
  revokeDraw: 'withdrawal of your draw request',
  cancelOpen: 'withdrawal of your offer',
  declineWager: 'decline of an offer',
  declareWinner: 'winner declaration',
  purchaseTier: 'membership purchase',
  upgradeTier: 'membership upgrade',
  extendMembership: 'membership extension',
  redeemVoucher: 'voucher redemption',
  poolCreate: 'request to create a pool',
  poolJoin: 'request to join a pool',
  poolCloseJoining: 'request to close joining',
  poolCancel: 'request to cancel the pool',
  poolRefund: 'pool refund request',
  poolApprove: 'approval of a pool payout',
  poolProposeOutcome: 'proposed pool payout',
  poolClaim: 'claim of your pool share',
}

const networkOf = (chainId) => NETWORKS[Number(chainId)]?.name || `chain ${chainId}`
const coinOf = (chainId) => NETWORKS[Number(chainId)]?.nativeCurrency?.symbol || null

/** What an earlier request was, in the order shown. A field nobody supplied is not listed. */
const DETAIL_LABELS = [
  ['amount', 'Amount'],
  ['winner', 'Winner'],
  ['opponent', 'Opponent'],
  ['recipient', 'Recipient'],
]

const progressText = ({ kind, chainId }) => {
  const network = networkOf(chainId)
  if (kind === 'fallback') {
    return `Your request was not sent by the relayer. Confirm in your wallet to send it on ${network}; you pay the network fee.`
  }
  if (kind === 'send') return `Waiting for your wallet and ${network} to send your request.`
  if (kind === 'cancel') return `Waiting for your wallet and ${network} to cancel your request.`
  return `Checking whether your request was sent on ${network}.`
}

function RelayDecisionHost() {
  // A queue: two call sites can be waiting at once, and each gets its own answer.
  const [queue, setQueue] = useState([])
  const [progress, setProgress] = useState([])
  const dialogRef = useRef(null)
  const openerRef = useRef(null)
  const current = queue[0] ?? null

  useEffect(
    () =>
      setRelayDecisionHost(
        (request, signal) =>
          new Promise((resolve) => {
            const item = { request, resolve }
            setQueue((q) => [...q, item])
            // Whoever asked no longer stands behind the question.
            signal?.addEventListener(
              'abort',
              () => {
                setQueue((q) => q.filter((other) => other !== item))
                resolve('stop')
              },
              { once: true }
            )
          }),
        (entry) => {
          setProgress((list) => [...list, entry])
          return () => setProgress((list) => list.filter((item) => item !== entry))
        }
      ),
    []
  )

  const answer = useCallback(
    (choice) => {
      if (!current) return
      setQueue((q) => q.filter((item) => item !== current))
      current.resolve(choice)
    },
    [current]
  )

  useEffect(() => {
    if (!current) return undefined
    // Kept across repeat questions: between them focus may have fallen to the page itself.
    const active = document.activeElement
    if (active && active !== document.body) openerRef.current = active
    dialogRef.current?.querySelector('button')?.focus()

    // On the window, in the capture phase: a dialog underneath must not close or take the key, and
    // it must still work after a click on the backdrop moved focus off the panel.
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        answer('stop')
        return
      }
      if (event.key !== 'Tab') return
      event.stopImmediatePropagation()
      const buttons = [...(dialogRef.current?.querySelectorAll('button') ?? [])]
      if (!buttons.length) return
      const at = buttons.indexOf(document.activeElement)
      const step = event.shiftKey ? -1 : 1
      const next = at === -1 ? 0 : (at + step + buttons.length) % buttons.length
      event.preventDefault()
      buttons[next].focus()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      if (openerRef.current?.isConnected) openerRef.current.focus()
    }
  }, [current, answer])

  const waiting = progress[progress.length - 1]

  return (
    <>
      {/* Always mounted, so a screen reader hears the line when it appears. */}
      <div className="relay-progress" role="status" data-testid="relay-progress">
        {!current && waiting ? <p className="relay-progress__line">{progressText(waiting)}</p> : null}
      </div>
      {current ? <Question dialogRef={dialogRef} item={current} answer={answer} /> : null}
    </>
  )
}

function Question({ dialogRef, item, answer }) {
  const { action, chainId, validBefore, chainTime, canSend, canCancel, problem, accepted, failed, standalone, earlier, sentAt, details } = item.request
  const what = REQUESTS[action] ?? 'request'
  const network = networkOf(chainId)
  const coin = coinOf(chainId)
  const fee = `You pay the network fee${coin ? ` in ${coin}` : ''}; your wallet shows the amount.`
  const until = new Date(validBefore * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  // `earlier`: the member just pressed a button, and this asks about a request from before it.
  const rows = DETAIL_LABELS.filter(([key]) => details?.[key]).map(([key, label]) => [label, details[key]])
  if (earlier) rows.push(['Network', network])
  if (earlier && sentAt) {
    rows.push(['Asked', new Date(sentAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })])
  }
  // Past its time limit neither sending nor cancelling can do anything but cost a fee.
  // Only the chain's time counts: this device's clock can be wrong. Unread, the choices stay, and
  // the contract refuses a late one.
  const timeRead = Number.isFinite(chainTime)
  const over = timeRead && chainTime > validBefore

  const option = (choice, label, note) => (
    <li>
      <button
        type="button"
        className="relay-decision__button"
        data-testid={`relay-decision-${choice}-button`}
        onClick={() => answer(choice)}
        aria-describedby={`relay-decision-${choice}`}
      >
        {label}
      </button>
      <p id={`relay-decision-${choice}`} className="relay-decision__note">{note}</p>
    </li>
  )

  return (
    <div className="relay-decision" onMouseDown={(e) => e.target === e.currentTarget && e.preventDefault()}>
      <div
        ref={dialogRef}
        className="relay-decision__panel"
        data-testid="relay-decision"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="relay-decision-title"
        aria-describedby={[
          'relay-decision-body',
          rows.length ? 'relay-decision-details' : null,
          problem ? 'relay-decision-problem' : null,
        ].filter(Boolean).join(' ')}
      >
        <h2 id="relay-decision-title">
          {earlier ? 'We could not confirm an earlier request' : 'We could not confirm your request'}
        </h2>
        <p id="relay-decision-body">
          {earlier && !standalone ? 'This is about a request you made before, not the one you just started. ' : ''}
          {failed
            ? `The relayer says your ${what} failed on ${network}, but what you signed is still valid.`
            : accepted
            ? `The relayer accepted your ${what} on ${network}, and it is not confirmed yet.`
            : `The relayer did not answer, so we do not know whether your ${what} was sent on ${network}.`}{' '}
          {over
            ? `Its time limit, ${until}, has passed on ${network}, but we could not confirm that it did not go through.`
            : timeRead
            ? `It can still go through until ${until}.`
            : `Its time limit is ${until}. We could not read ${network} to tell whether that has passed, so it may still go through.`}
        </p>
        {rows.length ? (
          <dl id="relay-decision-details" className="relay-decision__details" data-testid="relay-decision-details">
            {rows.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {problem ? (
          <p id="relay-decision-problem" className="relay-decision__problem" data-testid="relay-decision-problem">
            {problem}
          </p>
        ) : null}
        <ul className="relay-decision__options">
          {option('check', 'Check again', `Asks the relayer and ${network}, at no cost. Nothing is sent.`)}
          {canSend && !over
            ? option('send', 'Send it from my wallet', `Sends the same signed request, so it takes effect only once, with any payment you signed for. ${fee}`)
            : null}
          {canCancel && !over
            ? option('cancel', 'Cancel it', `Once the cancellation is confirmed, the request cannot go through. If the request gets there first, it still takes effect. ${fee}`)
            : null}
          {option(
            'stop',
            'Close',
            standalone
              ? 'Sends nothing. The request may still go through. The notice stays, so you can return to it.'
              : 'Sends nothing. The request may still go through. To return to it, do the same action again on this device.'
          )}
        </ul>
      </div>
    </div>
  )
}

export default RelayDecisionHost
