import { useState, useEffect, useCallback } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { useWallet, useWalletRoles, useWalletConnection } from '../../hooks'
import { useChainTokens } from '../../hooks/useChainTokens'
import { useUserPreferences } from '../../hooks/useUserPreferences'
import { useModal } from '../../hooks/useUI'
import { useRoleDetails } from '../../hooks/useRoleDetails'
import { useWagerActivityOptional } from '../../hooks/useWagerActivity'
import { SHOW_ALL_ORACLE_MODELS } from '../../constants/wagerDefaults'
import FriendMarketsModal from './FriendMarketsModal'
import OpenChallengeModal from './OpenChallengeModal'
import { OPEN_RESOLUTION_TYPES } from '../../hooks/useOpenChallengeCreate'
import GroupPoolModal from './GroupPoolModal'
import UnifiedLookupModal from './UnifiedLookupModal'
import { parseTakeChallengeParams, stripTakeChallengeParams } from '../../utils/claimCode/deepLink.js'
import MyMarketsModal from './MyMarketsModal'
import PolymarketTickerCrawler from './PolymarketTickerCrawler'
import QRScanner from '../ui/QRScanner'
import AddressQRModal from '../ui/AddressQRModal'
import { useEffectiveAccount } from '../../hooks/useEffectiveAccount'
import PremiumPurchaseModal from '../ui/PremiumPurchaseModal'
import Badge from '../ui/Badge'
import { useFriendMarkets } from '../../contexts/FriendMarketsContext.js'
import './Dashboard.css'

// ============================================================================
// QUICK ACTION CARDS
// ============================================================================

// Trailing affordance arrow, shared by every card. Sits in the right column
// and slides/brightens on hover so the whole tile reads as actionable.
const QA_ARROW = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="5" y1="12" x2="19" y2="12" />
    <polyline points="12 5 19 12 12 19" />
  </svg>
)

function QuickActionCard({ action, onAction }) {
  return (
    <button
      className="quick-action-card"
      onClick={() => onAction(action.id)}
      aria-label={action.ariaLabel || action.title}
    >
      <span className="quick-action-icon" aria-hidden="true">
        {action.icon}
      </span>
      <span className="quick-action-content">
        <h4>{action.title}</h4>
        <p>{action.description}</p>
      </span>
      <span className="qa-arrow" aria-hidden="true">{QA_ARROW}</span>
      {action.badge && (
        <Badge variant="warning" className="quick-action-badge">
          <span aria-hidden="true">{action.badge.count}</span>
          <span className="sr-only">{action.badge.label}</span>
        </Badge>
      )}
    </button>
  )
}

function QuickActions({ onAction, actionNeededCount = 0 }) {
  // Oracle features (Open Oracle Challenge + the Polymarket ticker) only make
  // sense on chains with an on-chain oracle. On chains without one, hide the
  // Open Oracle Challenge card entirely (the plain Open Challenge stays) — the
  // ticker self-hides on the same capability.
  const { capabilities } = useChainTokens()
  const oracleAvailable = Boolean(capabilities?.polymarketSidebets)

  // Spec 012 FR-007: the My Wagers entry point surfaces the watcher's
  // action-needed count. The full sentence goes into the button's aria-label
  // (an aria-label suppresses descendant text for the accessible name) and is
  // duplicated as an sr-only span inside the visible badge.
  const actionNeededText =
    `${actionNeededCount} wager${actionNeededCount === 1 ? '' : 's'} ` +
    `need${actionNeededCount === 1 ? 's' : ''} action`

  // The actions split into two intents the user actually has: starting a wager
  // (several settlement styles) vs. tracking/handing one off. Grouping +
  // icons make that split legible. Deliberately not stating a count here:
  // this said "six" while ten were declared, and one of those is filtered by
  // chain capability, so the number on screen is a function of the network.
  const createActions = [
    {
      id: 'create-1v1-friends',
      icon: (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      ),
      title: 'Friends Decide (1v1)',
      description: 'You and a friend settle the outcome'
    },
    {
      id: 'create-1v1-oracle',
      icon: (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="12" cy="12" r="10" />
          <line x1="2" y1="12" x2="22" y2="12" />
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
        </svg>
      ),
      title: 'Oracle Settles (1v1)',
      description: SHOW_ALL_ORACLE_MODELS
        ? 'Auto-settles from Polymarket, Chainlink or UMA'
        : 'Auto-settles from a linked Polymarket market'
    },
    {
      id: 'create-offer',
      icon: (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <line x1="12" y1="1" x2="12" y2="23" />
          <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
        </svg>
      ),
      title: 'Make an Offer',
      description: 'Set the odds and choose who settles'
    },
    {
      id: 'open-challenge',
      icon: (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
          <path d="M7 11V7a5 5 0 0 1 9.9-1" />
          <circle cx="12" cy="16" r="1" />
        </svg>
      ),
      title: 'Open Challenge',
      description: 'Share a four-word code; anyone with it can take the other side'
    },
    {
      id: 'oracle-open-challenge',
      icon: (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
          <path d="M7 11V7a5 5 0 0 1 9.9-1" />
          <circle cx="12" cy="16" r="1" />
          <path d="M19 2l1 2 2 1-2 1-1 2-1-2-2-1 2-1z" />
        </svg>
      ),
      title: 'Open Oracle Challenge',
      description: 'Pick a market and share a code. Polymarket settles it.'
    },
    {
      id: 'create-pool',
      icon: (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      ),
      title: 'Group Pool',
      description: 'Share four words so friends can join'
    }
  ]

  const utilityActions = [
    {
      id: 'enter-phrase',
      icon: (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="11" cy="11" r="7" />
          <line x1="21" y1="21" x2="16.5" y2="16.5" />
        </svg>
      ),
      title: 'Enter Words',
      description: 'Join a pool or take a challenge'
    },
    {
      id: 'my-wagers',
      icon: (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="16" y1="13" x2="8" y2="13" />
          <line x1="16" y1="17" x2="8" y2="17" />
        </svg>
      ),
      title: 'My Wagers',
      description: 'View active and past wagers',
      ariaLabel: actionNeededCount > 0
        ? `My Wagers — ${actionNeededText}`
        : undefined,
      badge: actionNeededCount > 0
        ? { count: actionNeededCount, label: actionNeededText }
        : null
    },
    {
      id: 'scan-qr',
      icon: (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="3" y="3" width="7" height="7" />
          <rect x="14" y="3" width="7" height="7" />
          <rect x="3" y="14" width="7" height="7" />
          <rect x="14" y="14" width="7" height="7" />
        </svg>
      ),
      title: 'Scan QR Code',
      description: 'Accept a wager from a friend'
    },
    {
      id: 'share-account',
      icon: (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="3" y="3" width="7" height="7" />
          <rect x="14" y="3" width="7" height="7" />
          <rect x="3" y="14" width="7" height="7" />
          <line x1="17.5" y1="21" x2="17.5" y2="15" />
          <polyline points="14.5 17.5 17.5 14.5 20.5 17.5" />
        </svg>
      ),
      title: 'Share Account',
      // The visible title alone is ambiguous for screen readers ("Account"
      // could mean the My Account page), so the accessible name spells out
      // the QR outcome (spec 011 W1 naming convention).
      ariaLabel: 'Share Account — show your address as a QR code',
      description: 'Show your address as a QR code'
    }
  ]

  // Every quick access card renders. The only exception is capability-based,
  // not a user preference: networks without an on-chain oracle can't settle
  // from Polymarket, so the oracle-open-challenge card is hidden there (the
  // plain Open Challenge remains). A group header only renders when it still
  // has a card under it.
  const visibleCreateActions = createActions.filter(
    (a) => a.id !== 'oracle-open-challenge' || oracleAvailable
  )
  const visibleUtilityActions = utilityActions

  return (
    <div className="quick-actions-grid">
      {visibleCreateActions.length > 0 && (
        <>
          <h3 className="qa-group-title">Start a wager</h3>
          {visibleCreateActions.map(action => (
            <QuickActionCard key={action.id} action={action} onAction={onAction} />
          ))}
        </>
      )}

      {visibleUtilityActions.length > 0 && (
        <>
          <h3 className="qa-group-title">Track &amp; share</h3>
          {visibleUtilityActions.map(action => (
            <QuickActionCard key={action.id} action={action} onAction={onAction} />
          ))}
        </>
      )}
    </div>
  )
}

// ============================================================================
// WELCOME VIEW (shown when wallet is not connected)
// ============================================================================

const HOW_IT_WORKS = [
  { title: 'Create', text: 'Set the topic, the stake and who decides the result.' },
  { title: 'Share', text: 'Send a link or QR code. Your friend reviews the terms and stakes their side.' },
  { title: 'Settle', text: 'The result is reported and the winner claims the pot.' },
]

// The registry resolves a wager on the first authorised report: there is no challenge window, so
// never write copy that implies one (WagerRegistryCore._declareWinner).
const WHO_DECIDES = [
  { title: 'Either party', text: 'Either side can report the result. The first report is final.' },
  { title: 'Creator', text: 'The creator reports the result, and it is final.' },
  { title: 'Opponent', text: 'The opponent reports the result, and it is final.' },
  { title: 'Third party', text: 'An address you both trust reports the result, and it is final.' },
]

function WelcomeView({ onConnect }) {
  return (
    <div className="welcome-view">
      <section className="welcome-hero">
        <h1 className="welcome-hero-title">Create a wager with a friend</h1>
        <p className="welcome-hero-subtitle">
          Agree the terms, stake the same token, and the contract pays the winner.
        </p>
        <button type="button" className="welcome-connect-btn" onClick={onConnect}>
          Connect Wallet
        </button>
      </section>

      <section className="welcome-steps">
        <h2 className="welcome-section-label">How it works</h2>
        <ol className="welcome-list welcome-list--steps">
          {HOW_IT_WORKS.map((step) => (
            <li key={step.title}>
              <h3>{step.title}</h3>
              <p>{step.text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="welcome-resolution">
        <h2 className="welcome-section-label">Who decides the result</h2>
        <ul className="welcome-list">
          {WHO_DECIDES.map((method) => (
            <li key={method.title}>
              <h3>{method.title}</h3>
              <p>{method.text}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

// ============================================================================
// MAIN DASHBOARD COMPONENT
// ============================================================================

function Dashboard() {
  const { isConnected, account } = useWallet()
  // Spec 063 (US1): Share/Receive shows the acting account's address (vault/recovered), not always
  // the connected wallet, so shared receive addresses match the selected account.
  const { address: receiveAddress } = useEffectiveAccount()
  const { connectWallet } = useWalletConnection()
  const { preferences: _preferences } = useUserPreferences()
  const { blockchainSynced } = useWalletRoles()
  // The banner offers a membership, so it must judge the ACTING account's — `hasRole` reads the
  // connected wallet and cannot see one (CustodyProvider nests inside WalletProvider). Only a
  // DEFINITE absence pitches: an unread membership is unknown, and pushing "buy" at a paid-up
  // member sends them to a purchase that reverts AlreadyActive after their approval lands.
  const { getRoleDetails: getMembershipDetails } = useRoleDetails()
  const membershipDetails = getMembershipDetails('WAGER_PARTICIPANT')
  const needsMembership =
    Boolean(membershipDetails) &&
    membershipDetails.readable !== false &&
    !membershipDetails.isActive
  const { showModal, hideModal } = useModal()
  const navigate = useNavigate()
  const location = useLocation()
  // Wager activity watcher (spec 012). Optional: the dashboard must keep
  // working when rendered outside WagerActivityProvider (legacy tests).
  const activity = useWagerActivityOptional()
  const actionNeededCount = activity?.actionNeededCount ?? 0
  // Modal state
  const [showCreateWager, setShowCreateWager] = useState(false)
  const [showOpenChallenge, setShowOpenChallenge] = useState(false)
  // Oracle settlement is now a resolution path inside Open Challenge (spec 052/053);
  // this preselects it when the sheet is opened from a Polymarket entry point.
  const [openChallengeOracle, setOpenChallengeOracle] = useState(false)
  // A Polymarket market pre-selected via the ticker crawler (main #877) — null when the
  // flow is opened from the quick-action card and the picker starts empty.
  const [oracleInitialMarket, setOracleInitialMarket] = useState(null)
  const [showGroupPool, setShowGroupPool] = useState(false)
  // Unified phrase lookup (spec 037): one entry point for taking a challenge or joining a pool.
  const [showUnifiedLookup, setShowUnifiedLookup] = useState(false)
  const [unifiedInitialPhrase, setUnifiedInitialPhrase] = useState('')
  const [unifiedAutoResolve, setUnifiedAutoResolve] = useState(false)
  const [createWagerType, setCreateWagerType] = useState(null) // 'oneVsOne' or 'offer'
  // Narrows the modal's resolution choices: 'participant' (people settle),
  // 'oracle' (oracle settles), or 'all' (both — used by the Make an Offer card).
  const [createResolutionCategory, setCreateResolutionCategory] = useState('all')
  const [showMyWagers, setShowMyWagers] = useState(false)
  const [showQrScanner, setShowQrScanner] = useState(false)
  const [showAddressQR, setShowAddressQR] = useState(false)
  const [bannerDismissed, setBannerDismissed] = useState(false)
  // Wager id the My Wagers modal should open directly on (feed navigation).
  const [initialWagerId, setInitialWagerId] = useState(null)

  // Friend markets from shared context (single fetch, no duplication)
  const { friendMarkets } = useFriendMarkets()

  // Feed → wager navigation (spec 012 T018/FR-004). The activity feed navigates
  // to /app with { openWagerId } in router state. Consume it in a SINGLE effect:
  // open My Wagers on that wager, then immediately clear the history state so the
  // modal's visibility is driven purely by component state, never the live
  // history entry. Doing the open + clear render-safely in one effect (rather
  // than a render-phase setState plus a deferred clearing navigate) keeps Back
  // and click-away deterministic: pressing Back pops history without re-firing
  // the modal, and closing never races a not-yet-cleared state (the bug where
  // testers saw an error on back/away after accepting from a notification).
  useEffect(() => {
    const openWagerId = location.state?.openWagerId
    if (openWagerId == null) return
    setInitialWagerId(String(openWagerId))
    setShowMyWagers(true)
    // Clears the history STATE only — `location.search` is carried through unchanged. This surface
    // renders inside `/wallet?tab=paytransfer&view=wagers` now, where the query is what selects the
    // section; navigating to the bare pathname would drop it and bounce the member to Account.
    navigate(`${location.pathname}${location.search}`, { replace: true, state: {} })
  }, [location.state, location.pathname, location.search, navigate])

  // Shared-phrase deep link (feature 024 / spec 037): a shared QR / link of the form
  // /app?oc=take&code=<four words> now opens the unified phrase lookup, pre-filled and auto-resolved,
  // which finds whichever thing the words point to (challenge or pool). After consuming it we strip
  // the CODE from the query so it doesn't re-trigger on re-render or get bookmarked with the secret
  // in it — but only the code: everything else in the query stays, because this surface now lives
  // inside `/wallet?tab=paytransfer&view=wagers` and those params are what keep the member here.
  useEffect(() => {
    const code = parseTakeChallengeParams(location.search)
    if (code) {
      setUnifiedInitialPhrase(code)
      setUnifiedAutoResolve(true)
      setShowUnifiedLookup(true)
      navigate(`${location.pathname}${stripTakeChallengeParams(location.search)}`, { replace: true, state: {} })
    }
  }, [location.search, location.pathname, navigate])

  const handleQuickAction = useCallback((actionId) => {
    switch (actionId) {
      case 'create-1v1-friends':
        setCreateWagerType('oneVsOne')
        setCreateResolutionCategory('participant')
        setShowCreateWager(true)
        break
      case 'create-1v1-oracle':
        setCreateWagerType('oneVsOne')
        setCreateResolutionCategory('oracle')
        setShowCreateWager(true)
        break
      case 'create-offer':
        setCreateWagerType('offer')
        setCreateResolutionCategory('all')
        setShowCreateWager(true)
        break
      case 'open-challenge':
        setOpenChallengeOracle(false)
        setShowOpenChallenge(true)
        break
      case 'oracle-open-challenge':
        // Consolidated (spec 052/053): opens the Open Challenge sheet on its oracle path.
        setOracleInitialMarket(null)
        setOpenChallengeOracle(true)
        setShowOpenChallenge(true)
        break
      case 'create-pool':
        setShowGroupPool(true)
        break
      case 'enter-phrase':
        setUnifiedInitialPhrase('')
        setUnifiedAutoResolve(false)
        setShowUnifiedLookup(true)
        break
      case 'my-wagers':
        setShowMyWagers(true)
        break
      case 'scan-qr':
        setShowQrScanner(true)
        break
      case 'share-account':
        setShowAddressQR(true)
        break
      default:
        break
    }
  }, [navigate])

  const handlePolymarketTickerClick = useCallback((market) => {
    // Open the consolidated sheet on its oracle (Polymarket) path, with the clicked
    // market pre-selected (main #877).
    setOracleInitialMarket(market || null)
    setOpenChallengeOracle(true)
    setShowOpenChallenge(true)
  }, [])

  const handleQrScanSuccess = useCallback((decodedText) => {
    setShowQrScanner(false)

    // Try to extract a market ID or navigate to the scanned URL
    try {
      const url = new URL(decodedText)
      const trustedOrigins = [window.location.origin]
      const isFromTrustedSource = trustedOrigins.some(origin => url.origin === origin)

      if (isFromTrustedSource) {
        // Navigate to the path from the trusted URL
        navigate(url.pathname + url.search)
      } else {
        // Extract market ID from path (e.g., /market/123 or /friend-market/preview?id=123)
        const marketIdMatch = url.pathname.match(/\/market\/(\d+)/)
        const idParam = url.searchParams.get('id')

        if (marketIdMatch) {
          navigate(`/market/${marketIdMatch[1]}`)
        } else if (idParam) {
          navigate(`/market/${idParam}`)
        } else {
          // For external URLs, confirm before navigating
          const proceed = window.confirm(
            'This QR code contains a URL from an external source. Open it?'
          )
          if (proceed) {
            window.open(decodedText, '_blank', 'noopener,noreferrer')
          }
        }
      }
    } catch {
      // Not a URL — check if it's a raw market ID (numeric)
      if (/^\d+$/.test(decodedText.trim())) {
        navigate(`/market/${decodedText.trim()}`)
      }
    }
  }, [navigate])

  // Not connected state — show welcome/onboarding view
  if (!isConnected) {
    return (
      <div className="dashboard-container">
        <WelcomeView onConnect={() => connectWallet()} />
      </div>
    )
  }

  return (
    <div className="dashboard-container">
      {/* Header */}
      <header className="dashboard-header">
        <div className="header-content">
          <div className="header-title-row">
            <h1>Quick Actions</h1>
          </div>
        </div>
      </header>

      {/* Membership CTA Banner — only shown once the wallet's roles have been
          confirmed on-chain (blockchainSynced) so it doesn't linger for members
          on networks where the role read is still resolving (e.g. the RPC-only
          Mordor network, which has no subgraph). */}
      {isConnected && blockchainSynced && !bannerDismissed && needsMembership && (
        <div className="dashboard-cta-banner">
          <div className="cta-banner-content">
            <strong>Get access to create and accept peer-to-peer wagers</strong>
            <p>Purchase the Wager Participant role to start creating P2P wagers.</p>
          </div>
          <div className="cta-banner-actions">
            <button
              className="cta-banner-btn primary"
              onClick={() => showModal(<PremiumPurchaseModal onClose={hideModal} />, { title: '', size: 'large', closable: false })}
            >
              Get Membership
            </button>
            <button className="cta-banner-dismiss" onClick={() => setBannerDismissed(true)} aria-label="Dismiss">&times;</button>
          </div>
        </div>
      )}

      {/* Quick Actions */}
      <section className="dashboard-section">
        <QuickActions onAction={handleQuickAction} actionNeededCount={actionNeededCount} />
      </section>

      {/* Polymarket ticker crawler — clicking a title opens the Open Challenge sheet's oracle path. */}
      <section className="dashboard-section">
        <PolymarketTickerCrawler onSelectMarket={handlePolymarketTickerClick} />
      </section>

      {/* Create Wager Modal */}
      <FriendMarketsModal
        isOpen={showCreateWager}
        onClose={() => {
          setShowCreateWager(false)
          setCreateWagerType(null)
          setCreateResolutionCategory('all')
        }}
        initialType={createWagerType}
        resolutionCategory={createResolutionCategory}
      />

      {/* Open Challenge (feature 024) — create-only (taking moved to the unified phrase lookup, spec 037).
          Oracle (Polymarket) settlement is a resolution path within it (spec 052/053); a ticker pick
          pre-selects that market (main #877). */}
      <OpenChallengeModal
        key={showOpenChallenge ? 'oc-open' : 'oc-closed'}
        isOpen={showOpenChallenge}
        initialResolutionType={openChallengeOracle ? OPEN_RESOLUTION_TYPES.Polymarket : undefined}
        initialMarket={oracleInitialMarket}
        onClose={() => { setShowOpenChallenge(false); setOpenChallengeOracle(false); setOracleInitialMarket(null) }}
        onBuyMembership={() => {
          setShowOpenChallenge(false)
          showModal(<PremiumPurchaseModal onClose={hideModal} />, { title: '', size: 'large', closable: false })
        }}
      />

      {/* Unified phrase lookup (spec 037) — one entry point: enter four words to take a challenge or join a pool. */}
      <UnifiedLookupModal
        key={showUnifiedLookup ? 'ul-open' : 'ul-closed'}
        isOpen={showUnifiedLookup}
        initialPhrase={unifiedInitialPhrase}
        autoResolve={unifiedAutoResolve}
        onClose={() => setShowUnifiedLookup(false)}
        onBuyMembership={() => {
          setShowUnifiedLookup(false)
          showModal(<PremiumPurchaseModal onClose={hideModal} />, { title: '', size: 'large', closable: false })
        }}
      />

      {/* Group Pool (spec 034) — create-only modal matching the wager bottom-sheet UX;
          joining lives in the unified phrase lookup (spec 037). */}
      <GroupPoolModal
        key={showGroupPool ? 'gp-open' : 'gp-closed'}
        isOpen={showGroupPool}
        onClose={() => setShowGroupPool(false)}
      />

      {/* My Wagers Modal */}
      <MyMarketsModal
        isOpen={showMyWagers}
        onClose={() => {
          setShowMyWagers(false)
          setInitialWagerId(null)
        }}
        friendMarkets={friendMarkets}
        initialSelectedMarketId={initialWagerId}
      />

      {/* QR Scanner Modal */}
      <QRScanner
        isOpen={showQrScanner}
        onClose={() => setShowQrScanner(false)}
        onScanSuccess={handleQrScanSuccess}
      />

      {/* Address QR Modal (spec 011) — quick variant: clean QR using the
          persisted Account-page color, no color options, no visible address.
          Mounted per open so the preference is re-read each time. */}
      {showAddressQR && (
        <AddressQRModal
          isOpen
          onClose={() => setShowAddressQR(false)}
          address={receiveAddress || account}
          variant="quick"
        />
      )}
    </div>
  )
}

export default Dashboard
