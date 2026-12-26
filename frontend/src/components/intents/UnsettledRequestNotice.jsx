/**
 * The way back to an unsettled request (B-054). The action that posted it may be unreachable: its
 * button can be gone once chain state moved, a form check can refuse before anything looks, and after
 * a reload nothing else says one exists. So while this account has an unsettled request that nothing
 * is working on, one line says so and opens the same question.
 *
 * Settling here never starts a new action.
 */
import { useState, useSyncExternalStore } from 'react'
import { useWeb3 } from '../../hooks/useWeb3'
import { useActiveAccount } from '../../hooks/useActiveAccount'
import { NETWORKS } from '../../config/networks'
import { makeRelayer } from '../../lib/relay/intentClient'
import { settleIntent } from '../../lib/relay/settleIntent'
import { useIntentSender } from '../../lib/relay/useIntentSender'
import {
  announceSettled,
  describeRequest,
  forgetUnsettled,
  listOpen,
  claimSend,
  recordedAt,
  subjectOf,
  subscribeUnsettled,
  unsettledVersion,
} from '../../lib/relay/sentIntent'
import './UnsettledRequestNotice.css'

const OUTCOMES = {
  executed: 'Your earlier request went through.',
  cancelled: 'Your earlier request is cancelled and can no longer go through.',
  used: 'Your earlier request was either done or cancelled, and we cannot tell which. Check your history and your wallet activity on this network.',
  'not-sent': 'Your earlier request did not go through. You can do it again.',
}

function UnsettledRequestNotice() {
  const { account } = useWeb3()
  const { identity } = useActiveAccount()
  const sendTransaction = useIntentSender()
  useSyncExternalStore(subscribeUnsettled, unsettledVersion)
  const [working, setWorking] = useState(null)
  const [outcome, setOutcome] = useState(null)

  const open = account ? listOpen([account, identity?.address]) : []
  // While it is being asked about, the same one stays on screen, so the button keeps focus.
  const first = working ?? open[0]
  if (!first && !outcome) return null

  const review = async () => {
    if (working) return
    const intent = first
    setOutcome(null)
    setWorking(intent)
    // The same claim the action takes, so the two cannot ask about or send it at once.
    const release = await claimSend(`${Number(intent.chainId)}:${intent.action}:${subjectOf(intent.params)}`)
    if (!release) {
      setOutcome('This request is already being sent. Wait for it to finish.')
      setWorking(null)
      return
    }
    try {
      const found = await settleIntent(intent, {
        relayer: makeRelayer(intent.chainId),
        sendTransaction,
        earlier: true,
        standalone: true,
        sentAt: recordedAt(intent),
        rounds: 1,
      })
      if (found.kind !== 'left') {
        forgetUnsettled(intent)
        announceSettled(intent, found.kind)
        setOutcome(`${OUTCOMES[found.kind]} It was: ${describeRequest(intent)}.`)
      }
    } finally {
      release()
      setWorking(null)
    }
  }

  const network = first ? NETWORKS[Number(first.chainId)]?.name || `chain ${first.chainId}` : null

  return (
    <section className="unsettled-notice" aria-label="Unconfirmed requests" data-testid="unsettled-notice">
      <div className="unsettled-notice__text" role="status">
        {outcome ? <p>{outcome}</p> : null}
        {first ? (
          <p>
            <strong>{open.length <= 1 ? 'A request is not confirmed yet.' : `${open.length} requests are not confirmed yet.`}</strong>{' '}
            {describeRequest(first).replace(/^./, (c) => c.toUpperCase())} on {network}.
          </p>
        ) : null}
      </div>
      <div className="unsettled-notice__actions">
        {outcome ? (
          <button type="button" className="unsettled-notice__button" onClick={() => setOutcome(null)}>
            Dismiss
          </button>
        ) : null}
        {first ? (
          <button type="button" className="unsettled-notice__button" data-testid="unsettled-review" onClick={review} aria-disabled={Boolean(working)}>
            {working ? 'Checking' : 'Review'}
          </button>
        ) : null}
      </div>
    </section>
  )
}

export default UnsettledRequestNotice
