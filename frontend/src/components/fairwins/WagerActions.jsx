import { useCallback, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useNotification } from '../../hooks/useUI'
import { useWagerActivityOptional } from '../../hooks/useWagerActivity'
import { SHOW_ALL_ORACLE_MODELS } from '../../constants/wagerDefaults'
import FriendMarketsModal from './FriendMarketsModal'
import GroupPoolModal from './GroupPoolModal'
import QRScanner from '../ui/QRScanner'
import Badge from '../ui/Badge'
import './WagerActions.css'

/*
 * What Payments ▸ Wager offers besides the open-challenge form above it (spec 127): the member's own
 * wagers, the ways into someone else's, and the wager types that name an opponent or a group.
 */

const icon = (children) => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    {children}
  </svg>
)

const PEOPLE = (
  <>
    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </>
)

const YOUR_WAGERS = [
  {
    id: 'my-wagers',
    title: 'My Wagers',
    description: 'View active and past wagers',
    icon: icon(
      <>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <line x1="16" y1="13" x2="8" y2="13" />
        <line x1="16" y1="17" x2="8" y2="17" />
      </>,
    ),
  },
  {
    id: 'accept',
    title: 'Accept a challenge',
    description: 'Enter four words to take a challenge or join a pool',
    icon: icon(
      <>
        <circle cx="11" cy="11" r="7" />
        <line x1="21" y1="21" x2="16.5" y2="16.5" />
      </>,
    ),
  },
  {
    id: 'scan-qr',
    title: 'Scan QR Code',
    description: 'Open a wager a friend shared',
    icon: icon(
      <>
        <rect x="3" y="3" width="7" height="7" />
        <rect x="14" y="3" width="7" height="7" />
        <rect x="3" y="14" width="7" height="7" />
        <rect x="14" y="14" width="7" height="7" />
      </>,
    ),
  },
]

const OTHER_TYPES = [
  {
    id: 'create-1v1-friends',
    title: 'Friends Decide (1v1)',
    description: 'You and a friend settle the outcome',
    icon: icon(PEOPLE),
  },
  {
    id: 'create-1v1-oracle',
    title: 'Oracle Settles (1v1)',
    description: SHOW_ALL_ORACLE_MODELS
      ? 'Auto-settles from Polymarket, Chainlink or UMA'
      : 'Auto-settles from a linked Polymarket market',
    icon: icon(
      <>
        <circle cx="12" cy="12" r="10" />
        <line x1="2" y1="12" x2="22" y2="12" />
        <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
      </>,
    ),
  },
  {
    id: 'create-offer',
    title: 'Make an Offer',
    description: 'Set the odds and choose who settles',
    icon: icon(
      <>
        <line x1="12" y1="1" x2="12" y2="23" />
        <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
      </>,
    ),
  },
  {
    id: 'create-pool',
    title: 'Group Pool',
    description: 'Share four words so friends can join',
    icon: icon(PEOPLE),
  },
]

/** The 1v1 modal's type and settlement choices for each entry that opens it. */
const CREATE_ACTIONS = {
  'create-1v1-friends': { type: 'oneVsOne', resolutionCategory: 'participant' },
  'create-1v1-oracle': { type: 'oneVsOne', resolutionCategory: 'oracle' },
  'create-offer': { type: 'offer', resolutionCategory: 'all' },
}

function ActionRow({ action, onSelect, badge = null }) {
  return (
    <button
      type="button"
      className="quick-action-card"
      onClick={() => onSelect(action.id)}
      aria-label={badge ? `${action.title} — ${badge.label}` : action.title}
    >
      <span className="quick-action-icon" aria-hidden="true">{action.icon}</span>
      <span className="quick-action-content">
        <span className="quick-action-title">{action.title}</span>
        <span className="quick-action-text">{action.description}</span>
      </span>
      {badge && (
        <Badge variant="warning">
          <span aria-hidden="true">{badge.count}</span>
          <span className="sr-only">{badge.label}</span>
        </Badge>
      )}
    </button>
  )
}

/**
 * @param {() => void} onOpenLookup    open the four-word lookup (HomeScreen owns it, for deep links)
 * @param {() => void} onOpenMyWagers  open My Wagers (HomeScreen owns it, for activity notices)
 */
export default function WagerActions({ onOpenLookup, onOpenMyWagers }) {
  const navigate = useNavigate()
  const { showNotification } = useNotification()
  const count = useWagerActivityOptional()?.actionNeededCount ?? 0
  const [create, setCreate] = useState(null)
  const [poolOpen, setPoolOpen] = useState(false)
  const [scanOpen, setScanOpen] = useState(false)

  const handleSelect = useCallback((id) => {
    if (CREATE_ACTIONS[id]) setCreate(CREATE_ACTIONS[id])
    else if (id === 'create-pool') setPoolOpen(true)
    else if (id === 'my-wagers') onOpenMyWagers()
    else if (id === 'accept') onOpenLookup()
    else if (id === 'scan-qr') setScanOpen(true)
  }, [onOpenLookup, onOpenMyWagers])

  // A shared wager, challenge or pool is always a link to this app, so that is what a code may open.
  const handleScan = useCallback((decodedText) => {
    setScanOpen(false)
    let url
    try {
      url = new URL(decodedText)
    } catch {
      showNotification("That code isn't a wager link, so nothing was opened.", 'info')
      return
    }
    if (url.origin === window.location.origin) {
      navigate(url.pathname + url.search)
    } else if (window.confirm('This QR code contains a URL from an external source. Open it?')) {
      window.open(decodedText, '_blank', 'noopener,noreferrer')
    }
  }, [navigate, showNotification])

  const myWagersBadge = count > 0
    ? { count, label: `${count} wager${count === 1 ? '' : 's'} need${count === 1 ? 's' : ''} action` }
    : null

  return (
    <>
      <p className="home-wager-note">
        Anyone you give the four words to can take the other side, for an equal stake. The contract holds
        both stakes, and you can reclaim yours if the wager is never accepted or resolved. Creating an open
        challenge needs a Silver membership or above.
      </p>

      <section className="home-wager-list" aria-labelledby="home-your-wagers">
        <h2 id="home-your-wagers" className="qa-group-title">Your wagers</h2>
        <div className="home-wager-rows">
          {YOUR_WAGERS.map((action) => (
            <ActionRow
              key={action.id}
              action={action}
              onSelect={handleSelect}
              badge={action.id === 'my-wagers' ? myWagersBadge : null}
            />
          ))}
        </div>
      </section>

      <section className="home-wager-list" aria-labelledby="home-other-wagers">
        <h2 id="home-other-wagers" className="qa-group-title">Other ways to wager</h2>
        <div className="home-wager-rows">
          {OTHER_TYPES.map((action) => (
            <ActionRow key={action.id} action={action} onSelect={handleSelect} />
          ))}
        </div>
      </section>

      <FriendMarketsModal
        isOpen={create !== null}
        onClose={() => setCreate(null)}
        initialType={create?.type ?? null}
        resolutionCategory={create?.resolutionCategory ?? 'all'}
      />
      <GroupPoolModal
        key={poolOpen ? 'gp-open' : 'gp-closed'}
        isOpen={poolOpen}
        onClose={() => setPoolOpen(false)}
      />

      <QRScanner isOpen={scanOpen} onClose={() => setScanOpen(false)} onScanSuccess={handleScan} />
    </>
  )
}
