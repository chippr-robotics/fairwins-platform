import { useState, useEffect, useCallback, useMemo } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { useWallet, useWalletConnection } from '../../hooks'
import { useModal } from '../../hooks/useUI'
import { useIsMobile } from '../../hooks/useMediaQuery'
import CreateChallengePanel from './CreateChallengePanel'
import PayPanel from './PayPanel'
import RequestPanel from './RequestPanel'
import WagerActions from './WagerActions'
import MembershipBanner from './MembershipBanner'
import UnifiedLookupModal from './UnifiedLookupModal'
import MyMarketsModal from './MyMarketsModal'
import PolymarketTickerCrawler from './PolymarketTickerCrawler'
import PremiumPurchaseModal from '../ui/PremiumPurchaseModal'
import DeviceLossWarning from '../wallet/DeviceLossWarning'
import SectionIconNav from '../nav/SectionIconNav'
import NavIcon from '../nav/NavIcon'
import PillSelect from '../ui/PillSelect'
import { parseTakeChallengeParams, stripTakeChallengeParams } from '../../utils/claimCode/deepLink.js'
import { OPEN_RESOLUTION_TYPES } from '../../hooks/useOpenChallengeCreate'
import { useFriendMarkets } from '../../contexts/FriendMarketsContext.js'
import { getDefaultHomeMode, subscribe as subscribeHomePreference } from '../../utils/homePreference'
import { HOME_MODE_PARAM, WAGERS_VIEW, isNavItemEnabledForTenant } from '../../config/appNav'
import './HomeScreen.css'

/**
 * HomeScreen (specs 053, 058 and 127) — Payments, the only place to send, request and wager:
 *
 *   pay     — send value (default)
 *   request — generate a payment-request QR
 *   wager   — create a challenge, then every other wager action
 *
 * The mode lives in the URL (`/app?mode=<id>`), so it can be linked and reloaded. Without one, the
 * device preference decides. All panels stay MOUNTED and the inactive ones get `hidden`, so each
 * mode's draft survives switching and never leaks into another (FR-015). The switcher is the bottom
 * bar on a phone and a PillSelect row on larger screens.
 */

const MODE_OPTIONS = [
  { id: 'pay', label: 'Pay', icon: 'arrowOut' },
  { id: 'request', label: 'Request', icon: 'arrowIn' },
  // Wagers is an optional tenant feature (spec 072). Without it the mode is absent, and a saved
  // link to it falls back to the default mode.
  ...(isNavItemEnabledForTenant(WAGERS_VIEW.id) ? [{ id: WAGERS_VIEW.mode, label: 'Wager', icon: 'headToHead' }] : []),
]
const MODE_IDS = MODE_OPTIONS.map((o) => o.id)
const WAGERS_ENABLED = MODE_IDS.includes(WAGERS_VIEW.mode)

/** `search` with the mode set and `drop` removed. */
function searchForMode(search, mode, drop = []) {
  const params = new URLSearchParams(search)
  drop.forEach((key) => params.delete(key))
  params.set(HOME_MODE_PARAM, mode)
  return `?${params}`
}

function HomeScreen() {
  const navigate = useNavigate()
  const location = useLocation()
  const { isConnected } = useWallet()
  const { connectWallet } = useWalletConnection()
  const { showModal, hideModal } = useModal()
  const { friendMarkets } = useFriendMarkets()
  const isMobile = useIsMobile()

  // A mode in the URL is the member's own choice and wins. Otherwise the device preference
  // (spec 058 US4) decides, and follows a change made elsewhere.
  const [preferredMode, setPreferredMode] = useState(getDefaultHomeMode)
  useEffect(() => subscribeHomePreference(() => setPreferredMode(getDefaultHomeMode())), [])
  const query = useMemo(() => new URLSearchParams(location.search), [location.search])
  const requestedMode = query.get(HOME_MODE_PARAM)
  const mode = [requestedMode, preferredMode].find((m) => MODE_IDS.includes(m)) || 'pay'

  const goToMode = useCallback((next, { drop, state = {} } = {}) => {
    navigate(`${location.pathname}${searchForMode(location.search, next, drop)}`, { replace: true, state })
  }, [navigate, location.pathname, location.search])

  // The asset a link asks Pay to start on (`payAssetPath`). Choosing a mode by hand drops it.
  const payChain = query.get('chain')
  const payToken = query.get('token')
  const selectMode = useCallback((next) => goToMode(next, { drop: ['chain', 'token'] }), [goToMode])

  // Preselect the oracle path (from the ticker) and force-remount the panel so a fresh
  // create starts cleanly after a success or a ticker pick.
  const [oraclePreselect, setOraclePreselect] = useState(false)
  const [oracleMarket, setOracleMarket] = useState(null)
  const [createKey, setCreateKey] = useState(0)

  const [showUnifiedLookup, setShowUnifiedLookup] = useState(false)
  const [unifiedInitialPhrase, setUnifiedInitialPhrase] = useState('')
  const [unifiedAutoResolve, setUnifiedAutoResolve] = useState(false)
  const [showMyWagers, setShowMyWagers] = useState(false)
  const [initialWagerId, setInitialWagerId] = useState(null)
  // Request ▸ Pool deep link (spec 103): /app?kind=pool opens the Request mode on its Pool kind. The
  // nonce re-applies the kind when the link is followed while this screen is already mounted.
  const [requestKind, setRequestKind] = useState({ kind: 'once', nonce: 0 })
  // While the create panel is on its oracle path, hide the secondary actions so the
  // taller oracle form (market + side picker) fits without scrolling (design feedback).
  const [oracleMode, setOracleMode] = useState(false)

  // Feed → wager navigation (spec 012): open My Wagers on a specific wager, then clear the state.
  useEffect(() => {
    const openWagerId = location.state?.openWagerId
    if (openWagerId == null) return
    setInitialWagerId(String(openWagerId))
    setShowMyWagers(true)
    goToMode('wager')
  }, [location.state, goToMode])

  useEffect(() => {
    if (query.get('kind') === 'pool') {
      setRequestKind((k) => ({ kind: 'pool', nonce: k.nonce + 1 }))
      goToMode('request', { drop: ['kind'], state: location.state ?? {} })
    }
  }, [query, location.state, goToMode])

  // Shared-phrase deep link (spec 037): /app?oc=take&code=<four words> opens the unified lookup,
  // prefilled + auto-resolving. The code leaves the URL once it is consumed (FR-016).
  useEffect(() => {
    const code = parseTakeChallengeParams(location.search)
    if (code) {
      setUnifiedInitialPhrase(code)
      setUnifiedAutoResolve(true)
      setShowUnifiedLookup(true)
      const rest = stripTakeChallengeParams(location.search)
      navigate(`${location.pathname}${searchForMode(rest, 'wager')}`, { replace: true, state: {} })
    }
  }, [location.search, location.pathname, navigate])

  const openAccept = useCallback(() => {
    setUnifiedInitialPhrase('')
    setUnifiedAutoResolve(false)
    setShowUnifiedLookup(true)
  }, [])

  // Ticker pick → the wager mode's create view, straight on its oracle (Polymarket)
  // path with the clicked market pre-selected (main #877).
  const handleTicker = useCallback((market) => {
    setOraclePreselect(true)
    setOracleMarket(market || null)
    setCreateKey((k) => k + 1)
  }, [])

  // After a successful create, reset the inline panel for another challenge.
  const handleCreated = useCallback(() => {
    setOraclePreselect(false)
    setOracleMarket(null)
    setCreateKey((k) => k + 1)
  }, [])

  const wagerActive = mode === 'wager'

  return (
    <div className="home-screen">
      {/*
       * FR-021 moment 1 of 3 — ACCOUNT CREATION (spec 041 US5, issue #1405).
       *
       * This screen is where the passkey ceremony lands: ConnectModal closes itself the instant
       * the session connects, so the account it just created does not exist yet on any surface
       * inside that dialog — there is nothing there to warn. The first surface a brand-new
       * passkey account ever renders is this one, so this is "at account creation".
       *
       * It keeps showing on later visits until the member dismisses it or a second controller
       * exists, which is the honest reading of FR-021: the warning is about a risk that has not
       * gone away. It renders for nobody else — a wallet session, or an account with two
       * controllers, gets nothing (DeviceLossWarning self-gates).
       */}
      <DeviceLossWarning
        moment="creation"
        onAddController={() => navigate('/wallet?tab=security#controllers')}
      />

      {/* Desktop/tablet mode switcher; mobile uses the bottom SectionIconNav. */}
      {!isMobile && (
        <div className="home-mode-switcher">
          <PillSelect
            label="Home view"
            hideLabel
            options={MODE_OPTIONS.map((o) => ({
              value: o.id,
              label: o.label,
              icon: <NavIcon name={o.icon} size={16} />,
            }))}
            value={mode}
            onChange={selectMode}
          />
        </div>
      )}

      {/* Pay — the default mode (spec 058 US1). */}
      <section className="home-create home-mode-panel" aria-label="Pay" hidden={mode !== 'pay'}>
        <PayPanel initialChainId={payChain} initialToken={payToken} />
      </section>

      {/* Request — payment-request QR (spec 058 US2). */}
      <section className="home-create home-mode-panel" aria-label="Request" hidden={mode !== 'request'}>
        <RequestPanel initialKind={requestKind.kind} kindNonce={requestKind.nonce} />
      </section>

      {wagerActive && <MembershipBanner />}

      {/* Wager — the spec-053 inline open-challenge create view, unchanged. No disconnected
          banner — tapping the panel's primary button opens the connect panel as part of the
          create flow (spec 053 feedback), then continues once the wallet connects. */}
      {WAGERS_ENABLED && (
        <section className="home-create home-mode-panel" aria-label="Create a challenge" hidden={!wagerActive}>
          <CreateChallengePanel
            key={createKey}
            embedded
            isConnected={isConnected}
            onConnect={connectWallet}
            initialResolutionType={oraclePreselect ? OPEN_RESOLUTION_TYPES.Polymarket : undefined}
            initialMarket={oracleMarket}
            onOracleModeChange={setOracleMode}
            onDone={handleCreated}
          />
        </section>
      )}

      {/* Every other wager action. Hidden in the other modes, and on the oracle path, where the
          form needs the room (design feedback). */}
      {wagerActive && !oracleMode && (
        <WagerActions onOpenLookup={openAccept} onOpenMyWagers={() => setShowMyWagers(true)} />
      )}

      {wagerActive && (
        <section className="home-ticker">
          <PolymarketTickerCrawler onSelectMarket={handleTicker} />
        </section>
      )}

      {/* Mobile bottom bar — Pay / Request / Wager glyphs (spec 058 US3).
          SectionIconNav self-gates to mobile viewports. */}
      <SectionIconNav
        items={MODE_OPTIONS}
        activeId={mode}
        onSelect={selectMode}
        ariaLabel="Home mode"
      />

      {/* Accept a challenge — the unified phrase lookup (spec 037). */}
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

      {/* My rewards — My Wagers, which lists claimable payouts + "Claim Winnings". */}
      <MyMarketsModal
        isOpen={showMyWagers}
        onClose={() => { setShowMyWagers(false); setInitialWagerId(null) }}
        friendMarkets={friendMarkets}
        initialSelectedMarketId={initialWagerId}
      />
    </div>
  )
}

export default HomeScreen
