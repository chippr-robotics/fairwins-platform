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
  canDismiss,
  markUsed,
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
  used: 'Your earlier request was either done or cancelled, and we cannot tell which yet. You can check again later, or dismiss it after checking your history and your wallet activity on this network.',
  'not-sent': 'Your earlier request did not go through. You can do it again.',
}

const sentence = (text) => text.replace(/^./, (c) => c.toUpperCase())

/**
 * One account's notice. Remounted when the account changes, so nothing said about one account's
 * request is ever on another's screen.
 */
function AccountNotice({ signers }) {
  const sendTransaction = useIntentSender()
  useSyncExternalStore(subscribeUnsettled, unsettledVersion)
  const [working, setWorking] = useState(null)
  const [outcome, setOutcome] = useState(null)

  const open = listOpen(signers)
  // While one is being asked about it stays listed, so its button keeps focus.
  const busy = working?.uniquenessMarker
  const rows = !working || open.some((i) => i.uniquenessMarker === busy) ? open : [working, ...open]
  if (!rows.length && !outcome) return null

  const review = async (intent) => {
    if (working) return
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
        // Used but unexplained is kept: it may be readable later.
        if (found.kind === 'used') markUsed(intent)
        else forgetUnsettled(intent)
        announceSettled(intent, found.kind)
        setOutcome(`${OUTCOMES[found.kind]} It was: ${describeRequest(intent)}.`)
      }
    } finally {
      release()
      setWorking(null)
    }
  }

  return (
    <section className="unsettled-notice" aria-label="Unconfirmed requests" data-testid="unsettled-notice">
      {outcome ? (
        <div className="unsettled-notice__row">
          <p className="unsettled-notice__text" role="status">{outcome}</p>
          <button type="button" className="unsettled-notice__button" onClick={() => setOutcome(null)}>
            Got it
          </button>
        </div>
      ) : null}
      {rows.length ? (
        <>
          <p className="unsettled-notice__text" role="status">
            <strong>{rows.length === 1 ? 'A request is not confirmed yet.' : `${rows.length} requests are not confirmed yet.`}</strong>
          </p>
          <ul className="unsettled-notice__list">
            {rows.map((intent) => {
              const id = `unsettled-${intent.uniquenessMarker}`
              const network = NETWORKS[Number(intent.chainId)]?.name || `chain ${intent.chainId}`
              const checking = busy === intent.uniquenessMarker
              return (
                <li key={intent.uniquenessMarker} className="unsettled-notice__row">
                  <p id={id} className="unsettled-notice__text">
                    {sentence(describeRequest(intent))} on {network}.
                    {Date.now() / 1000 > Number(intent.validBefore) ? ' Its time limit has passed.' : ''}
                  </p>
                  <div className="unsettled-notice__actions">
                    {canDismiss(intent) ? (
                      <button
                        type="button"
                        className="unsettled-notice__button"
                        data-testid="unsettled-dismiss"
                        aria-describedby={id}
                        aria-disabled={checking}
                        onClick={() => { if (!working) forgetUnsettled(intent) }}
                      >
                        Dismiss
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="unsettled-notice__button"
                      data-testid="unsettled-review"
                      aria-describedby={id}
                      aria-disabled={Boolean(working)}
                      onClick={() => review(intent)}
                    >
                      {checking ? 'Checking' : 'Review'}
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        </>
      ) : null}
    </section>
  )
}

function UnsettledRequestNotice() {
  const { account } = useWeb3()
  const { identity } = useActiveAccount()
  if (!account) return null
  const signers = [account, identity?.address]
  return <AccountNotice key={signers.join(':').toLowerCase()} signers={signers} />
}

export default UnsettledRequestNotice
