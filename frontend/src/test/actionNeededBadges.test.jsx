import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import WagerActions from '../components/fairwins/WagerActions'
import MyMarketsModal from '../components/fairwins/MyMarketsModal'
import WagerTable from '../components/fairwins/WagerTable'
import {
  WalletContext,
  ThemeContext,
  UIContext,
  FriendMarketsContext,
  UserPreferencesContext,
  DexContext
} from '../contexts'

const ME = '0x1234567890123456789012345678901234567890'
const OTHER = '0xABCDEF1234567890ABCDEF1234567890ABCDEF12'

// Identity-stable wager-activity context handle. Tests assign
// activityRef.current per scenario; the mocked hooks read it lazily so the
// SAME object is returned on every render (no effect loops). null simulates
// rendering outside WagerActivityProvider (legacy trees).
const activityRef = vi.hoisted(() => ({ current: null }))

vi.mock('../hooks/useWagerActivity', () => ({
  useWagerActivity: () => {
    if (!activityRef.current) {
      throw new Error('useWagerActivity must be used within a WagerActivityProvider')
    }
    return activityRef.current
  },
  useWagerActivityOptional: () => activityRef.current
}))

// Canonical wallet/context hook mock set (see MyMarketsModal.test.jsx).
vi.mock('../hooks', () => ({
  useWallet: vi.fn(),
  useWeb3: vi.fn(),
  useWalletRoles: vi.fn(),
  useWalletConnection: vi.fn(),
  useLazyIpfsEnvelope: vi.fn((markets) => ({
    markets: markets || [],
    fetchEnvelope: vi.fn().mockResolvedValue(null),
    isMarketFetching: vi.fn().mockReturnValue(false),
    needsFetch: vi.fn().mockReturnValue(false),
    clearEnvelope: vi.fn()
  }))
}))

vi.mock('../hooks/useEncryption', () => ({
  useEncryption: vi.fn(() => ({})),
  useLazyMarketDecryption: vi.fn((markets) => ({
    markets: (markets || []).map(m => ({
      ...m,
      encryptionStatus: 'not_encrypted',
      isPrivate: false,
      canView: true
    })),
    decryptMarket: vi.fn().mockResolvedValue({}),
    isMarketDecrypting: vi.fn().mockReturnValue(false),
    isAnyDecrypting: false,
    clearCache: vi.fn()
  }))
}))

// Keep the heavy create-wager modal out of the tree.
vi.mock('../components/fairwins/FriendMarketsModal', () => ({
  default: () => null
}))

import { useWallet, useWeb3, useWalletRoles, useWalletConnection } from '../hooks'

const baseActivity = (overrides = {}) => ({
  entries: [],
  unreadCount: 0,
  isPolling: false,
  lastPolledAt: null,
  markEntryRead: vi.fn(),
  markWagerRead: vi.fn(),
  markAllRead: vi.fn(),
  actionNeededByWagerId: {},
  actionNeededCount: 0,
  refresh: vi.fn(),
  ...overrides
})

const futureEnd = () => BigInt(Math.floor(Date.now() / 1000) + 86400 * 7)

const wagerOne = () => ({
  id: '1',
  description: 'Wager One',
  creator: OTHER,
  participants: [ME],
  status: 'active',
  marketType: 'friend',
  tradingEndTime: futureEnd()
})

const wagerTwo = () => ({
  id: '2',
  description: 'Wager Two',
  creator: OTHER,
  participants: [ME],
  status: 'active',
  marketType: 'friend',
  tradingEndTime: futureEnd()
})

describe('Action-needed badges (spec 012 T023, FR-007)', () => {
  const walletCtx = {
    account: ME,
    address: ME,
    isConnected: true,
    chainId: 63,
    provider: null,
    signer: null,
    roles: [],
    rolesLoading: false,
    blockchainSynced: true,
    hasRole: vi.fn(() => true),
    hasAnyRole: vi.fn(() => true),
    hasAllRoles: vi.fn(() => true),
    grantRole: vi.fn(),
    revokeRole: vi.fn(),
    refreshRoles: vi.fn()
  }

  const themeCtx = { theme: 'dark', toggleTheme: vi.fn(), setTheme: vi.fn() }

  const uiCtx = {
    modal: null,
    showModal: vi.fn(),
    hideModal: vi.fn(),
    notification: null,
    showNotification: vi.fn(),
    hideNotification: vi.fn(),
    announcement: null,
    announce: vi.fn(),
    error: null,
    showError: vi.fn(),
    clearError: vi.fn()
  }

  const prefsCtx = {
    preferences: { recentSearches: [], favoriteMarkets: [], defaultSlippage: 0.5 },
    isLoading: false,
    addRecentSearch: vi.fn(),
    clearRecentSearches: vi.fn(),
    toggleFavoriteMarket: vi.fn(),
    setDefaultSlippage: vi.fn(),
    savePreference: vi.fn(),
    clearAllPreferences: vi.fn()
  }

  const dexCtx = {
    balances: { native: '0', wnative: '0', stable: '0' },
    loading: false,
    isDexAvailable: false,
    chainId: 63,
    tokens: {},
    addresses: {}
  }

  const friendMarketsCtx = (friendMarkets = []) => ({
    friendMarkets,
    loading: false,
    refresh: vi.fn(),
    addMarket: vi.fn(),
    setFriendMarkets: vi.fn(),
    dismissedIds: new Set(),
    dismissMarket: vi.fn(),
    dismissMarkets: vi.fn(),
    restoreMarket: vi.fn(),
    isDismissed: vi.fn(() => false)
  })

  const withProviders = (children, friendMarkets = []) => (
    <MemoryRouter initialEntries={['/app']}>
      <ThemeContext.Provider value={themeCtx}>
        <UIContext.Provider value={uiCtx}>
          <WalletContext.Provider value={walletCtx}>
            <UserPreferencesContext.Provider value={prefsCtx}>
              <FriendMarketsContext.Provider value={friendMarketsCtx(friendMarkets)}>
                <DexContext.Provider value={dexCtx}>
                  {children}
                </DexContext.Provider>
              </FriendMarketsContext.Provider>
            </UserPreferencesContext.Provider>
          </WalletContext.Provider>
        </UIContext.Provider>
      </ThemeContext.Provider>
    </MemoryRouter>
  )

  const modalUi = (friendMarkets) =>
    withProviders(
      <MyMarketsModal isOpen onClose={vi.fn()} friendMarkets={friendMarkets} />,
      friendMarkets
    )

  beforeEach(() => {
    vi.clearAllMocks()
    global.window.ethereum = undefined
    activityRef.current = null
    useWallet.mockReturnValue({ isConnected: true, account: ME, chainId: 63 })
    useWeb3.mockReturnValue({ signer: {}, isCorrectNetwork: true, switchNetwork: vi.fn(), chainId: 63 })
    useWalletRoles.mockReturnValue({ hasRole: vi.fn(() => true) })
    useWalletConnection.mockReturnValue({ connectWallet: vi.fn() })
  })

  describe('Payments ▸ Wager: the My Wagers entry', () => {
    it('badges the My Wagers quick action with accessible text when actions are needed', () => {
      activityRef.current = baseActivity({ actionNeededCount: 2 })
      render(withProviders(<WagerActions onOpenLookup={vi.fn()} onOpenMyWagers={vi.fn()} />))

      const card = screen.getByRole('button', { name: /my wagers/i })
      expect(within(card).getByText('2')).toBeInTheDocument()
      expect(within(card).getByText('2 wagers need action')).toBeInTheDocument()
    })

    it('uses the singular form for a single action-needed wager', () => {
      activityRef.current = baseActivity({ actionNeededCount: 1 })
      render(withProviders(<WagerActions onOpenLookup={vi.fn()} onOpenMyWagers={vi.fn()} />))

      const card = screen.getByRole('button', { name: /my wagers/i })
      expect(within(card).getByText('1 wager needs action')).toBeInTheDocument()
    })

    it('shows no badge when nothing needs action', () => {
      activityRef.current = baseActivity({ actionNeededCount: 0 })
      render(withProviders(<WagerActions onOpenLookup={vi.fn()} onOpenMyWagers={vi.fn()} />))

      expect(screen.getByRole('button', { name: /my wagers/i })).toBeInTheDocument()
      expect(screen.queryByText(/needs? action/)).not.toBeInTheDocument()
    })

    it('renders without crashing (and without badges) outside the provider', () => {
      activityRef.current = null
      render(withProviders(<WagerActions onOpenLookup={vi.fn()} onOpenMyWagers={vi.fn()} />))

      expect(screen.getByRole('button', { name: /my wagers/i })).toBeInTheDocument()
      expect(screen.queryByText(/needs? action/)).not.toBeInTheDocument()
    })
  })

  describe('MyMarketsModal wager rows', () => {
    // My Wagers has one list view — the table — so a row's actions are always on
    // screen. The action-needed tag is therefore the fallback, not the headline:
    // it appears only where no control in the row already says what is pending.
    it('shows a Refund button on exactly the wager that needs a refund', async () => {
      activityRef.current = baseActivity({
        actionNeededByWagerId: { '1': 'refund', '2': null }
      })
      const markets = [wagerOne(), wagerTwo()]

      await act(async () => {
        render(modalUi(markets))
      })

      // No expansion, no rotation — the button is in the row.
      const row1 = screen.getByText('Wager One').closest('tr')
      expect(within(row1).getByRole('button', { name: /^refund$/i })).toBeInTheDocument()
      // The button replaces the tag — no redundant status pill.
      expect(document.querySelectorAll('.wc-action-needed')).toHaveLength(0)

      // Wager Two needs nothing — no Refund on its row.
      const row2 = screen.getByText('Wager Two').closest('tr')
      expect(within(row2).queryByRole('button', { name: /^refund$/i })).not.toBeInTheDocument()
    })

    it('shows a Respond to Draw button when a draw is proposed', async () => {
      activityRef.current = baseActivity({
        actionNeededByWagerId: { '1': 'respondDraw' }
      })

      await act(async () => {
        render(modalUi([wagerOne()]))
      })

      const row = screen.getByText('Wager One').closest('tr')
      expect(within(row).getByRole('button', { name: /respond to draw/i })).toBeInTheDocument()
      expect(document.querySelectorAll('.wc-action-needed')).toHaveLength(0)
    })

    it('tags a wager whose needed action has no control in the row', async () => {
      // An active wager the member neither won nor can resolve: the watcher says
      // "claim", but nothing in the row offers it. Without the tag the row would
      // look inert, which is exactly what FR-007 exists to prevent.
      activityRef.current = baseActivity({
        actionNeededByWagerId: { '1': 'claim' }
      })

      await act(async () => {
        render(modalUi([wagerOne()]))
      })

      expect(screen.queryByRole('button', { name: /^claim$/i })).not.toBeInTheDocument()
      const tags = document.querySelectorAll('.wc-action-needed')
      expect(tags).toHaveLength(1)
      expect(tags[0]).toHaveTextContent(/claim/i)
    })

    // `showResolveCountdown` only means the resolve control was *offered* — it
    // renders nothing for a wallet with no resolution authority, and a countdown
    // before the window opens. Neither is a Resolve button, so neither may
    // suppress the tag: that is precisely how a row ends up looking inert.
    it('keeps the "resolve" tag when the resolve control renders no button', async () => {
      // wagerOne: ME is a lone participant, not the creator and not
      // participants[1], so ResolveButtonWithCountdown renders nothing at all.
      activityRef.current = baseActivity({
        actionNeededByWagerId: { '1': 'resolve' }
      })

      await act(async () => {
        render(modalUi([wagerOne()]))
      })

      const row = screen.getByText('Wager One').closest('tr')
      expect(within(row).queryByRole('button', { name: /^resolve$/i })).not.toBeInTheDocument()
      const tags = document.querySelectorAll('.wc-action-needed')
      expect(tags).toHaveLength(1)
      expect(tags[0]).toHaveTextContent(/resolve/i)
    })

    it('drops the "resolve" tag once the row shows a real Resolve button', async () => {
      const resolvable = {
        id: '9',
        description: 'Resolvable Wager',
        creator: ME,
        participants: [ME, OTHER],
        resolutionType: 0,
        status: 'active',
        marketType: 'friend',
        // Past trading end (ms) → the resolve window is open right now.
        tradingEndTime: Date.now() - 60 * 60 * 1000,
      }
      activityRef.current = baseActivity({
        actionNeededByWagerId: { '9': 'resolve' }
      })

      await act(async () => {
        render(modalUi([resolvable]))
      })
      await act(async () => {
        screen.getByRole('tab', { name: /created/i }).click()
      })

      const row = screen.getByText('Resolvable Wager').closest('tr')
      expect(within(row).getByRole('button', { name: /^resolve$/i })).toBeInTheDocument()
      expect(document.querySelectorAll('.wc-action-needed')).toHaveLength(0)
    })

    it('drops the tag for a wager whose Accept control is in the row', async () => {
      // A pending offer addressed to the member renders "View Offer", so the
      // "accept" tag would just duplicate it.
      const pending = {
        id: '5',
        description: 'Pending Offer',
        creator: OTHER,
        participants: [OTHER, ME],
        status: 'pending_acceptance',
        acceptanceDeadline: Date.now() + 24 * 60 * 60 * 1000,
        marketType: 'friend',
        tradingEndTime: futureEnd()
      }
      activityRef.current = baseActivity({
        actionNeededByWagerId: { '5': 'accept' }
      })

      await act(async () => {
        render(modalUi([pending]))
      })

      const row = screen.getByText('Pending Offer').closest('tr')
      expect(within(row).getByRole('button', { name: /view offer/i })).toBeInTheDocument()
      expect(document.querySelectorAll('.wc-action-needed')).toHaveLength(0)
    })

    it('removes the Refund button when the action is no longer needed', async () => {
      activityRef.current = baseActivity({
        actionNeededByWagerId: { '1': 'refund', '2': null }
      })
      const markets = [wagerOne(), wagerTwo()]

      let view
      await act(async () => {
        view = render(modalUi(markets))
      })

      expect(screen.getByRole('button', { name: /^refund$/i })).toBeInTheDocument()

      activityRef.current = baseActivity({
        actionNeededByWagerId: { '1': null, '2': null }
      })
      await act(async () => {
        view.rerender(modalUi(markets))
      })

      expect(screen.queryByRole('button', { name: /^refund$/i })).not.toBeInTheDocument()
      expect(document.querySelectorAll('.wc-action-needed')).toHaveLength(0)
    })

    it('suppresses the "refund" tag when the row shows a Clear/Reclaim button', async () => {
      // An expired pending offer → computedStatus EXPIRED → the row renders a
      // Clear button, which makes the "refund" tag redundant. The My Wagers modal
      // no longer surfaces expired offers (spec 040 US6 removed the Expired
      // filter), so this suppression is exercised at the row level where the
      // logic lives.
      const expired = {
        id: '7',
        description: 'Expired Offer',
        creator: OTHER,
        participants: [ME],
        status: 'pending_acceptance',
        computedStatus: 'expired',
        acceptanceDeadline: Date.now() - 60 * 60 * 1000,
        endDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        marketType: 'friend'
      }
      activityRef.current = baseActivity({
        actionNeededByWagerId: { '7': 'refund' }
      })

      render(
        <WagerTable
          markets={[expired]}
          account={ME}
          getStatusClass={() => 'status-expired'}
          getStatusLabel={() => 'Expired'}
          getTimeRemaining={() => 'Expired'}
          formatDate={() => 'Jun 1, 2026'}
          onSelect={vi.fn()}
          onClearExpired={vi.fn()}
          onResolve={vi.fn()}
          onAccept={vi.fn()}
          onClaim={vi.fn()}
          onRefund={vi.fn()}
        />
      )

      expect(screen.getByText('Expired Offer')).toBeInTheDocument()
      // The Clear button is present, so the refund tag is suppressed.
      expect(screen.getByRole('button', { name: /^clear$/i })).toBeInTheDocument()
      expect(document.querySelectorAll('.wc-action-needed')).toHaveLength(0)
    })

    it('renders without crashing (and without tags) outside the provider', async () => {
      activityRef.current = null

      await act(async () => {
        render(modalUi([wagerOne()]))
      })

      expect(screen.getByText('Wager One')).toBeInTheDocument()
      expect(document.querySelectorAll('.wc-action-needed')).toHaveLength(0)
    })
  })
})
