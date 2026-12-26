import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import MarketAcceptanceModal from '../components/fairwins/MarketAcceptanceModal'

// Passthrough unless a test answers the chain reads itself.
const chainReads = vi.hoisted(() => ({ answer: null }))
vi.mock('../lib/chains/readContract', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, readContract: (...args) => (chainReads.answer ?? actual.readContract)(...args) }
})

const relay = vi.hoisted(() => ({ write: null }))
vi.mock('../lib/relay/useGaslessWrite', () => ({
  useGaslessWrite: (action, cfg) =>
    relay.write ? relay.write(action) : { run: async (...args) => { await cfg.selfSubmit(...args); return { via: 'self-submit' } }, check: vi.fn() },
}))

// Mock hooks
vi.mock('../hooks', () => ({
  useWallet: vi.fn(() => ({
    isConnected: true,
    account: '0x1234567890123456789012345678901234567890'
  })),
  useWeb3: vi.fn(() => ({
    signer: { provider: { getBalance: vi.fn() } },
    isCorrectNetwork: true,
    switchNetwork: vi.fn()
  }))
}))
// Spec 043: the modal now reads the active identity; default it to personal mode for these tests.
vi.mock('../hooks/useActiveAccount', () => ({
  useActiveAccount: () => ({ isVault: false, canActAsVault: false, identity: { mode: 'personal' }, submit: vi.fn(), operateAsPersonal: vi.fn() }),
}))

vi.mock('../hooks/useEncryption', () => ({
  useEncryption: vi.fn(() => ({
    decryptMetadata: vi.fn(),
    canUserDecrypt: vi.fn(() => false),
    isInitialized: false,
    isInitializing: false,
    initializeKeys: vi.fn()
  }))
}))

// The gasless accept/decline wiring (useGaslessWrite) imports useWeb3 from the direct module, not
// the ../hooks barrel these tests mock — stub it so the component renders without a WalletProvider.
vi.mock('../hooks/useWeb3', () => ({
  useWeb3: () => ({
    signer: { provider: { getBalance: vi.fn() } },
    chainId: 137,
    isCorrectNetwork: true,
    switchNetwork: vi.fn()
  })
}))

import { useWallet, useWeb3 } from '../hooks'
import { useEncryption } from '../hooks/useEncryption'
import { inIosApp } from './native/support/iosApp'
import { incompleteError, INCOMPLETE_SENTENCE } from './fixtures/frameTransactions'

// Test data
const CREATOR_ADDRESS = '0xCreator0000000000000000000000000000000001'
const USER_ADDRESS = '0x1234567890123456789012345678901234567890'
const OTHER_ADDRESS = '0xOther00000000000000000000000000000000002'
const ARBITRATOR_ADDRESS = '0xArbitrator0000000000000000000000000000003'

const createMockMarketData = (overrides = {}) => ({
  description: 'Test market description for betting',
  creator: CREATOR_ADDRESS,
  participants: [CREATOR_ADDRESS, USER_ADDRESS],
  arbitrator: ARBITRATOR_ADDRESS,
  acceptanceDeadline: Date.now() + 86400000, // 24 hours from now
  stakePerParticipant: '10.00',
  stakeTokenSymbol: 'USDC',
  marketType: '1v1',
  acceptances: {
    [CREATOR_ADDRESS.toLowerCase()]: { hasAccepted: true }
  },
  acceptedCount: 1,
  minAcceptanceThreshold: 2,
  ...overrides
})

describe('MarketAcceptanceModal', () => {
  const defaultProps = {
    isOpen: true,
    onClose: vi.fn(),
    marketId: 'market-123',
    marketData: createMockMarketData(),
    onAccepted: vi.fn(),
    contractAddress: '0xContract000000000000000000000000000000001',
    contractABI: []
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ shouldAdvanceTime: true })

    useWallet.mockReturnValue({
      isConnected: true,
      account: USER_ADDRESS
    })

    useWeb3.mockReturnValue({
      signer: { provider: { getBalance: vi.fn() } },
      isCorrectNetwork: true,
      switchNetwork: vi.fn()
    })

    useEncryption.mockReturnValue({
      decryptMetadata: vi.fn(),
      canUserDecrypt: vi.fn(() => false),
      isInitialized: false,
      isInitializing: false,
      initializeKeys: vi.fn()
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('Modal Visibility', () => {
    it('should not render when isOpen is false', () => {
      const { container } = render(
        <MarketAcceptanceModal {...defaultProps} isOpen={false} />
      )

      expect(container).toBeEmptyDOMElement()
    })

    it('should render when isOpen is true', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      expect(screen.getByRole('dialog')).toBeInTheDocument()
    })

    it('should have correct ARIA attributes', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      const dialog = screen.getByRole('dialog')
      expect(dialog).toHaveAttribute('aria-modal', 'true')
      expect(dialog).toHaveAttribute('aria-labelledby', 'ma-title')
    })

    it('should call onClose when close button is clicked', async () => {
      const onClose = vi.fn()
      render(<MarketAcceptanceModal {...defaultProps} onClose={onClose} />)

      const closeButton = screen.getByRole('button', { name: /close modal/i })
      await userEvent.click(closeButton)

      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('should call onClose when backdrop is clicked', async () => {
      const onClose = vi.fn()
      render(<MarketAcceptanceModal {...defaultProps} onClose={onClose} />)

      const backdrop = document.querySelector('.ma-modal-backdrop')
      fireEvent.click(backdrop)

      expect(onClose).toHaveBeenCalledTimes(1)
    })
  })

  describe('Market Terms Display', () => {
    it('should display market description', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      expect(screen.getByText('Test market description for betting')).toBeInTheDocument()
    })

    it('should display stake amount formatted as USD', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      expect(screen.getByText('$10.00')).toBeInTheDocument()
    })

    it('should display creator address (truncated)', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      // Creator address truncated - may appear multiple times (in terms grid and participants list)
      const creatorAddresses = screen.getAllByText('0xCrea...0001')
      expect(creatorAddresses.length).toBeGreaterThan(0)
    })

    it('should display participant count', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      // Participant count shown as "X / Y accepted"
      expect(screen.getByText(/2 accepted/)).toBeInTheDocument()
    })

    it('should display acceptance progress', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      expect(screen.getByText('1 / 2 accepted')).toBeInTheDocument()
    })

    it('should display market type', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      expect(screen.getByText('1v1')).toBeInTheDocument()
    })

    it('should display encrypted badge for encrypted markets', () => {
      const marketData = createMockMarketData({ isEncrypted: true })
      render(<MarketAcceptanceModal {...defaultProps} marketData={marketData} />)

      expect(screen.getByText('Private Wager')).toBeInTheDocument()
    })

    it('should show pre-decrypted terms without re-prompting when opener supplies them', () => {
      const marketData = createMockMarketData({
        isEncrypted: true,
        decryptedDescription: "I'm betting Yes: Will England win Group L?",
      })
      render(<MarketAcceptanceModal {...defaultProps} marketData={marketData} />)

      // The real terms are shown (not the "Encrypted Wager" placeholder) and
      // no signature/decrypt prompt is needed.
      expect(screen.getByText("I'm betting Yes: Will England win Group L?")).toBeInTheDocument()
      expect(screen.queryByText('Decrypt Wager Details')).not.toBeInTheDocument()
    })

    it('should show decrypt prompt for encrypted markets when user can decrypt', () => {
      useEncryption.mockReturnValue({
        decryptMetadata: vi.fn(),
        canUserDecrypt: vi.fn(() => true),
        isInitialized: false,
        isInitializing: false,
        initializeKeys: vi.fn()
      })
      const marketData = createMockMarketData({
        isEncrypted: true,
        rawDescription: '{"version":1,"algorithm":"test","content":"encrypted"}'
      })
      render(<MarketAcceptanceModal {...defaultProps} marketData={marketData} />)

      expect(screen.getByText('Decrypt Wager Details')).toBeInTheDocument()
    })

    it.each([['passkey', false], ['injected', true]])('in the iOS app, a %s session is offered to decrypt: %s', (loginMethod, offered) =>
      inIosApp(() => {
        useWeb3.mockReturnValue({ signer: {}, isCorrectNetwork: true, switchNetwork: vi.fn(), loginMethod })
        render(<MarketAcceptanceModal {...defaultProps} marketData={createMockMarketData({ isEncrypted: true })} />)
        expect(screen.queryByRole('button', { name: 'Decrypt Wager Details' }) !== null).toBe(offered)
        expect(screen.queryByText(/a passkey cannot unlock Bitcoin, private wagers/) === null).toBe(offered)
      }))

    it('should display stake with non-stablecoin symbol', () => {
      const marketData = createMockMarketData({
        stakePerParticipant: '1.5',
        stakeTokenSymbol: 'MATIC'
      })
      render(<MarketAcceptanceModal {...defaultProps} marketData={marketData} />)

      expect(screen.getByText('1.5 MATIC')).toBeInTheDocument()
    })
  })

  describe('Countdown Timer', () => {
    it('should display time remaining', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      // 24 hours remaining shows as "24h 0m remaining" or similar
      expect(screen.getByText(/remaining/i)).toBeInTheDocument()
    })

    it('should show "Expired" when deadline passed', () => {
      const marketData = createMockMarketData({
        acceptanceDeadline: Date.now() - 1000 // 1 second ago
      })
      render(<MarketAcceptanceModal {...defaultProps} marketData={marketData} />)

      expect(screen.getByText('Accept by: Expired')).toBeInTheDocument()
    })

    it('should format days when > 24 hours', () => {
      const marketData = createMockMarketData({
        acceptanceDeadline: Date.now() + 3 * 24 * 60 * 60 * 1000 // 3 days
      })
      render(<MarketAcceptanceModal {...defaultProps} marketData={marketData} />)

      expect(screen.getByText(/\d+d.*remaining/)).toBeInTheDocument()
    })
  })

  describe('User Role Detection', () => {
    it('should identify user as participant', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      // User should see accept/decline buttons as they are a participant
      expect(screen.getByText('Accept Offer')).toBeInTheDocument()
      expect(screen.getByText('Decline Offer')).toBeInTheDocument()
    })

    it('should identify user as arbitrator', () => {
      useWallet.mockReturnValue({
        isConnected: true,
        account: ARBITRATOR_ADDRESS
      })
      const marketData = createMockMarketData({
        participants: [CREATOR_ADDRESS, OTHER_ADDRESS],
        arbitrator: ARBITRATOR_ADDRESS
      })

      render(<MarketAcceptanceModal {...defaultProps} marketData={marketData} />)

      expect(screen.getByText('Accept Arbitrator Role')).toBeInTheDocument()
      expect(screen.getByText('Arbitrator (No Stake Required)')).toBeInTheDocument()
    })

    it('should identify user as creator', () => {
      useWallet.mockReturnValue({
        isConnected: true,
        account: CREATOR_ADDRESS
      })

      render(<MarketAcceptanceModal {...defaultProps} />)

      // Creator has already accepted (via market creation)
      expect(screen.getByText(/You created this offer/)).toBeInTheDocument()
    })

    it('should detect if already accepted', () => {
      const marketData = createMockMarketData({
        acceptances: {
          [CREATOR_ADDRESS.toLowerCase()]: { hasAccepted: true },
          [USER_ADDRESS.toLowerCase()]: { hasAccepted: true }
        }
      })

      render(<MarketAcceptanceModal {...defaultProps} marketData={marketData} />)

      expect(screen.getByText(/You have already accepted/)).toBeInTheDocument()
    })

    it('should show not invited message for non-participants', () => {
      useWallet.mockReturnValue({
        isConnected: true,
        account: '0xNotInvited0000000000000000000000000000001'
      })

      render(<MarketAcceptanceModal {...defaultProps} />)

      expect(screen.getByText(/You are not invited to this wager/)).toBeInTheDocument()
    })
  })

  describe('Accept Flow', () => {
    it('should show review step initially', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      expect(screen.getByText('Review Offer')).toBeInTheDocument()
      expect(screen.getByText('Accept Offer')).toBeInTheDocument()
    })

    it('should transition to confirm step on accept click', async () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      await userEvent.click(screen.getByText('Accept Offer'))

      expect(screen.getByText('Confirm Offer Acceptance')).toBeInTheDocument()
      expect(screen.getByText('I Understand, Accept Offer')).toBeInTheDocument()
    })

    it('should show stake notice in confirm step', async () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      await userEvent.click(screen.getByText('Accept Offer'))

      expect(screen.getByText(/You are about to stake/)).toBeInTheDocument()
      // $10.00 appears multiple times in confirm step
      const stakeAmounts = screen.getAllByText('$10.00')
      expect(stakeAmounts.length).toBeGreaterThan(0)
    })

    it('should allow going back from confirm to review', async () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      await userEvent.click(screen.getByText('Accept Offer'))
      expect(screen.getByText('Confirm Offer Acceptance')).toBeInTheDocument()

      await userEvent.click(screen.getByText('Back'))
      expect(screen.getByText('Review Offer')).toBeInTheDocument()
    })

    it('should display safety warning in confirm step', async () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      await userEvent.click(screen.getByText('Accept Offer'))

      expect(screen.getByText('Important Safety Information')).toBeInTheDocument()
      expect(screen.getByText(/Only accept offers from people you know/)).toBeInTheDocument()
    })

    it('should show confirmation step when Decline Offer is clicked', async () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      await userEvent.click(screen.getByText('Decline Offer'))

      expect(screen.getByText('Decline This Offer?')).toBeInTheDocument()
      expect(screen.getByText('Back')).toBeInTheDocument()
      expect(screen.getByText('Confirm Decline')).toBeInTheDocument()
    })

    it('should return to review step when Back is clicked from decline confirmation', async () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      await userEvent.click(screen.getByText('Decline Offer'))
      expect(screen.getByText('Decline This Offer?')).toBeInTheDocument()

      await userEvent.click(screen.getByText('Back'))
      expect(screen.getByText('Review Offer')).toBeInTheDocument()
    })
  })

  describe('Wallet Connection', () => {
    it('should show connect wallet message when not connected', () => {
      useWallet.mockReturnValue({
        isConnected: false,
        account: null
      })

      render(<MarketAcceptanceModal {...defaultProps} />)

      expect(screen.getByText(/Please connect your wallet/)).toBeInTheDocument()
    })

    it('should not show accept buttons when not connected', () => {
      useWallet.mockReturnValue({
        isConnected: false,
        account: null
      })

      render(<MarketAcceptanceModal {...defaultProps} />)

      expect(screen.queryByText('Accept Offer')).not.toBeInTheDocument()
    })
  })

  describe('Expired Market Handling', () => {
    it('should show expired message', () => {
      const marketData = createMockMarketData({
        acceptanceDeadline: Date.now() - 1000
      })

      render(<MarketAcceptanceModal {...defaultProps} marketData={marketData} />)

      expect(screen.getByText('This offer has expired')).toBeInTheDocument()
    })

    it('should not show accept buttons when expired', () => {
      const marketData = createMockMarketData({
        acceptanceDeadline: Date.now() - 1000
      })

      render(<MarketAcceptanceModal {...defaultProps} marketData={marketData} />)

      expect(screen.queryByText('Accept Offer')).not.toBeInTheDocument()
    })
  })

  describe('Participants List', () => {
    it('should display all participants', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      // Both participants should be shown - "Participants" appears multiple times (label and heading)
      const participantsElements = screen.getAllByText('Participants')
      expect(participantsElements.length).toBeGreaterThan(0)
    })

    it('should mark creator with badge', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      expect(screen.getByText('Creator')).toBeInTheDocument()
    })

    it('should mark current user with "You" badge', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      expect(screen.getByText('You')).toBeInTheDocument()
    })

    it('should show accepted status for participants who accepted', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      expect(screen.getByText('Accepted')).toBeInTheDocument()
    })

    it('should show pending status for participants who have not accepted', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      expect(screen.getByText('Pending')).toBeInTheDocument()
    })
  })

  describe('Accessibility', () => {
    it('should have role="dialog"', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      expect(screen.getByRole('dialog')).toBeInTheDocument()
    })

    it('should have aria-modal="true"', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true')
    })

    it('should have close button with aria-label', () => {
      render(<MarketAcceptanceModal {...defaultProps} />)

      const closeButton = screen.getByRole('button', { name: /close modal/i })
      expect(closeButton).toHaveAttribute('aria-label', 'Close modal')
    })
  })
})

describe('MarketAcceptanceModal and an incomplete outcome (spec 126)', () => {
  const account = '0x1234567890123456789012345678901234567890'
  afterEach(() => {
    chainReads.answer = null
  })

  const accept = async (sendCalls) => {
    useWallet.mockReturnValue({ isConnected: true, account })
    useEncryption.mockReturnValue({ canUserDecrypt: vi.fn(() => false), isInitialized: false })
    useWeb3.mockReturnValue({ signer: null, loginMethod: 'passkey', sendCalls, chainId: 137, isCorrectNetwork: true, switchNetwork: vi.fn() })
    chainReads.answer = async (chainId, { functionName }) => {
      if (functionName === 'getWager') return { opponentStake: 10n, token: '0x1111111111111111111111111111111111111111' }
      return functionName === 'decimals' ? 6 : functionName === 'symbol' ? 'USDC' : 1000n
    }
    const user = userEvent.setup()
    render(
      <MarketAcceptanceModal
        isOpen
        onClose={vi.fn()}
        marketId="1"
        marketData={createMockMarketData()}
        onAccepted={vi.fn()}
        contractAddress="0x2222222222222222222222222222222222222222"
        contractABI={['function acceptWager(uint256 wagerId)']}
      />,
    )
    await user.click(screen.getByText('Accept Offer'))
    await user.click(screen.getByRole('button', { name: 'I Understand, Accept Offer' }))
    return user
  }

  it('accepts once', async () => {
    const sendCalls = vi.fn().mockRejectedValue(incompleteError())
    await accept(sendCalls)
    expect(await screen.findByText(INCOMPLETE_SENTENCE)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /try again|accept/i })).toBeNull()
    expect(sendCalls).toHaveBeenCalledTimes(1)
  })

  it('keeps Try Again after an ordinary failure', async () => {
    const sendCalls = vi.fn().mockRejectedValue(new Error('the node refused it'))
    const user = await accept(sendCalls)
    expect(await screen.findByText('the node refused it')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /try again/i }))
    expect(screen.getByText('Accept Offer')).toBeInTheDocument()
  })
})

/** B-054: the button named "Check this request" may only check. */
describe('MarketAcceptanceModal — an unconfirmed decline', () => {
  const unconfirmed = () => Object.assign(new Error('We could not confirm your request.'), { code: 'OUTCOME_UNRESOLVED', resumable: true })

  async function declined(check) {
    const run = vi.fn(async () => ({ via: 'relay', error: unconfirmed() }))
    relay.write = () => ({ run, check })
    render(
      <MarketAcceptanceModal
        isOpen
        onClose={vi.fn()}
        onAccepted={vi.fn()}
        marketId="1"
        marketData={createMockMarketData()}
        contractAddress="0xContract000000000000000000000000000000001"
        contractABI={[{ type: 'function', name: 'declineWager', inputs: [{ name: 'id', type: 'uint256' }], outputs: [], stateMutability: 'nonpayable' }]}
      />
    )
    await userEvent.click(screen.getByRole('button', { name: /decline/i }))
    await userEvent.click(screen.getByRole('button', { name: /decline offer|yes|confirm/i }))
    await userEvent.click(await screen.findByRole('button', { name: 'Check this request' }))
    return run
  }
  beforeEach(() => {
    useWallet.mockReturnValue({ isConnected: true, account: USER_ADDRESS })
    useWeb3.mockReturnValue({ signer: {}, isCorrectNetwork: true, switchNetwork: vi.fn() })
    useEncryption.mockReturnValue({ canUserDecrypt: vi.fn(() => false), isInitialized: false })
  })
  afterEach(() => { relay.write = null })

  it('checks, and never runs the write again', async () => {
    const check = vi.fn(async () => ({ via: 'relay', txHash: '0xdone' }))
    const run = await declined(check)
    expect(check).toHaveBeenCalledWith('1')
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('with the record gone, says so and offers an ordinary button', async () => {
    const run = await declined(vi.fn(async () => ({ via: 'relay', status: 'no-record' })))
    expect(await screen.findByText(/nothing left to check/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeTruthy()
    expect(run).toHaveBeenCalledTimes(1)
  })
})
