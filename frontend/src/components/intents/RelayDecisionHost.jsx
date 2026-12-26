/**
 * The question a member is asked when a relayed request got no answer (B-054). Mounted once in
 * App.jsx; `lib/relay/relayDecision.js` is how the gasless seam reaches it.
 *
 * It never says the request failed, and nothing is sent without a press here.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { setRelayDecisionHost } from '../../lib/relay/relayDecision'
import './RelayDecisionHost.css'

const REQUESTS = {
  createWager: 'request to create a wager',
  acceptWager: 'acceptance of a wager',
  acceptOpenWager: 'acceptance of a wager',
  claimPayout: 'claim of your winnings',
  claimRefund: 'refund request',
  declareDraw: 'draw request',
  cancelOpen: 'withdrawal of your offer',
  declineWager: 'decline of an offer',
  declareWinner: 'winner declaration',
  purchaseTier: 'membership purchase',
  upgradeTier: 'membership upgrade',
  extendMembership: 'membership extension',
  redeemVoucher: 'voucher redemption',
  poolCreate: 'request to create a pool',
  poolJoin: 'request to join a pool',
}

function RelayDecisionHost() {
  // A queue: two call sites can be waiting at once, and each gets its own answer.
  const [queue, setQueue] = useState([])
  const dialogRef = useRef(null)
  const current = queue[0] ?? null

  useEffect(
    () => setRelayDecisionHost((request) => new Promise((resolve) => setQueue((q) => [...q, { request, resolve }]))),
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
    const previous = document.activeElement
    dialogRef.current?.querySelector('button')?.focus()
    return () => previous?.focus?.()
  }, [current])

  if (!current) return null
  const { action, validBefore, canSend, canCancel, problem } = current.request
  const what = REQUESTS[action] ?? 'request'
  const until = new Date(validBefore * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

  // Escape and Tab stay here: the dialog underneath must not close or take focus meanwhile.
  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      answer('stop')
    }
    if (event.key !== 'Tab') return
    const buttons = [...dialogRef.current.querySelectorAll('button')]
    const edge = event.shiftKey ? buttons[0] : buttons[buttons.length - 1]
    if (document.activeElement === edge) {
      event.preventDefault()
      buttons[event.shiftKey ? buttons.length - 1 : 0].focus()
    }
  }

  const option = (choice, label, note) => (
    <li>
      <button type="button" className="relay-decision__button" onClick={() => answer(choice)} aria-describedby={`relay-decision-${choice}`}>
        {label}
      </button>
      <p id={`relay-decision-${choice}`} className="relay-decision__note">{note}</p>
    </li>
  )

  return (
    <div className="relay-decision">
      <div
        ref={dialogRef}
        className="relay-decision__panel"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="relay-decision-title"
        aria-describedby="relay-decision-body"
        onKeyDown={onKeyDown}
      >
        <h2 id="relay-decision-title">We could not confirm your request</h2>
        <p id="relay-decision-body">
          The relayer did not answer, so we do not know whether your {what} was sent. It can still go through until {until}.
        </p>
        {problem ? <p className="relay-decision__problem" role="status">{problem}</p> : null}
        <ul className="relay-decision__options">
          {option('check', 'Check again', 'Asks the relayer and the network. Nothing is sent.')}
          {canSend
            ? option('send', 'Send it from my wallet', 'You pay the network fee. It is the same signed request, so it cannot go through twice.')
            : null}
          {canCancel
            ? option('cancel', 'Cancel it', 'You pay the network fee. Once cancelled, the request cannot go through.')
            : null}
          {option('stop', 'Close', 'Nothing is sent now. The request may still go through.')}
        </ul>
      </div>
    </div>
  )
}

export default RelayDecisionHost
