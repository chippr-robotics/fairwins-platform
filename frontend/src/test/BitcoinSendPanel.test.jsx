import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../components/ui/AddressInput', () => ({
  default: ({ id, value, onChange, onResolvedChange, placeholder, disabled, bitcoinNetworkId }) => (
    <input
      id={id}
      aria-label="To"
      data-bitcoin-network={bitcoinNetworkId || ''}
      value={value}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(e) => { onChange(e); onResolvedChange(e.target.value) }}
    />
  ),
}))
vi.mock('../components/ui/BlockiesAvatar', () => ({ default: () => <span data-testid="blockie" /> }))

const showNotification = vi.fn()
const screenOne = vi.fn().mockResolvedValue('clear')
vi.mock('../hooks/useAddressScreening', () => ({
  useAddressScreening: () => ({ screenOne, getStatus: () => 'clear', screen: vi.fn(), search: vi.fn() }),
}))
vi.mock('../hooks/useUI', () => ({ useNotification: () => ({ showNotification }) }))
// The Bitcoin wallet the panel is given, controlled per test.
const getFeeQuote = vi.fn()
const prepare = vi.fn()
const confirmAndSend = vi.fn()
let btcState
import BitcoinSendPanel from '../components/wallet/BitcoinSendPanel'

const renderPanel = () => render(<BitcoinSendPanel btc={btcState} usdPerBtc={100000} />)

const PLAN = {
  destination: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx',
  destinationType: 'p2wpkh',
  amountSats: 50_000_000, // 0.5 BTC
  feeSats: 1_000,
  vsize: 110,
  feeRate: 5,
  inputs: [],
  changeSats: 0,
  changeAddress: null,
  networkId: 'bitcoin',
  isMax: false,
}

const freshQuote = () => ({ rates: { fast: 10, normal: 5, slow: 1 }, tipHeight: 1, fetchedAt: Date.now() })

beforeEach(() => {
  vi.clearAllMocks()
  getFeeQuote.mockResolvedValue({ ok: true, quote: freshQuote() })
  prepare.mockReturnValue({ ok: true, plan: PLAN })
  confirmAndSend.mockResolvedValue({ ok: true, txid: 'deadbeef', feeSats: 1_000 })
  btcState = {
    status: 'ready',
    reason: null,
    networkId: 'bitcoin',
    balances: { confirmedSats: 60_000_000, pendingSats: 0, protectedSats: 3_000_000, spendableSats: 57_000_000 },
    stampsDegraded: false,
    coins: [],
    activity: [],
    receive: { current: null, uri: null, preferredType: 'segwit', setPreferredType: vi.fn(), nextReceiveAddress: vi.fn(), select: vi.fn() },
    send: { feeQuote: null, getFeeQuote, prepare, confirmAndSend },
    unlock: vi.fn(),
    refresh: vi.fn(),
  }
})

describe('BitcoinSendPanel (spec 061 US3 — FR-011/012/013/015)', () => {
  it('never claims a free send, and shows the spendable balance', async () => {
    renderPanel()
    // No AFFIRMATIVE gasless claim anywhere ("never gasless" disclosure is fine)
    expect(screen.queryByText(/⚡ Gasless/)).not.toBeInTheDocument()
    expect(screen.queryByText(/no network fee/i)).not.toBeInTheDocument()
    expect(screen.getByText(/never gasless/i)).toBeInTheDocument()
    expect(screen.getByText(/Spendable:/)).toBeInTheDocument()
    // protected value is explained (total ≠ spendable, FR-018)
    expect(screen.getByText(/0\.03 BTC is protected/)).toBeInTheDocument()
    // the destination input runs in bitcoin validation mode
    expect(screen.getByLabelText('To').dataset.bitcoinNetwork).toBe('bitcoin')
  })

  it('a send the network lost sight of is named, without calling it failed or offering a resend', async () => {
    const sent = { txid: 'aa', amountSats: 50_000_000, counterparty: PLAN.destination }
    btcState = { ...btcState, activity: [{ ...sent, status: 'unknown' }, { ...sent, txid: 'bb', status: 'pending' }] }
    renderPanel()
    const note = screen.getByText(/no longer knows your send of 0\.5 BTC/i)
    expect(note).toHaveTextContent(/can still go through, so do not send it again/i)
    expect(note).not.toHaveTextContent(/fail/i)
  })

  it('preview quotes fees fresh, shows fee + total debit lines, and sends on confirm', async () => {
    const user = userEvent.setup()
    renderPanel()

    await user.type(screen.getByLabelText('To'), PLAN.destination)
    await user.type(screen.getByLabelText('Amount'), '0.5')
    await user.click(screen.getByRole('button', { name: 'Preview' }))

    await waitFor(() => expect(getFeeQuote).toHaveBeenCalledTimes(1))
    expect(prepare).toHaveBeenCalledWith({
      destination: PLAN.destination,
      amountSats: 50_000_000,
      feeRate: 5, // normal tier from the quote
    })
    // Confirm screen: amount, recognized type, fee as its own line (BTC + USD), total debit
    expect(screen.getByText('0.5 BTC')).toBeInTheDocument()
    expect(screen.getByText('P2WPKH')).toBeInTheDocument()
    expect(screen.getByText(/0\.00001 BTC \(~\$1\.00\) — you pay this fee/)).toBeInTheDocument()
    expect(screen.getByText(/Total debit/)).toBeInTheDocument()
    expect(screen.getByText(/0\.50001 BTC/)).toBeInTheDocument()
    expect(screen.queryByText(/⚡ Gasless/)).not.toBeInTheDocument()
    expect(screen.queryByText(/no network fee/i)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Send Bitcoin' }))
    await waitFor(() => expect(confirmAndSend).toHaveBeenCalledWith(PLAN))
    await waitFor(() => expect(showNotification).toHaveBeenCalledWith(
      expect.stringMatching(/pending until the Bitcoin network confirms/),
      'info',
    ))
  })

  it('surfaces destination rejection reasons from prepare (FR-011)', async () => {
    prepare.mockReturnValue({
      ok: false,
      error: 'invalid_destination',
      reason: 'wrong_network',
      message: 'This is a Bitcoin Testnet4 address — you are sending on Bitcoin.',
    })
    const user = userEvent.setup()
    renderPanel()
    await user.type(screen.getByLabelText('To'), 'tb1qsomewhere')
    await user.type(screen.getByLabelText('Amount'), '0.1')
    await user.click(screen.getByRole('button', { name: 'Preview' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Testnet4 address/)
  })

  it('explains shortfalls with the missing amount (FR-013)', async () => {
    prepare.mockReturnValue({ ok: false, error: 'insufficient_funds', shortfallSats: 2_500_000, spendableSats: 57_000_000 })
    const user = userEvent.setup()
    renderPanel()
    await user.type(screen.getByLabelText('To'), PLAN.destination)
    await user.type(screen.getByLabelText('Amount'), '0.6')
    await user.click(screen.getByRole('button', { name: 'Preview' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/0\.025 BTC short, network fee included/)
  })

  it('MAX prepares an everything-minus-fee send (FR-013)', async () => {
    prepare.mockReturnValue({ ok: true, plan: { ...PLAN, isMax: true, amountSats: 56_999_000 } })
    const user = userEvent.setup()
    renderPanel()
    await user.type(screen.getByLabelText('To'), PLAN.destination)
    await user.click(screen.getByRole('button', { name: 'MAX' }))
    await user.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ amountSats: 'max' })))
  })

  it('a stale quote at confirm forces re-preview, never a silent send (FR-012)', async () => {
    getFeeQuote.mockResolvedValue({ ok: true, quote: { ...freshQuote(), fetchedAt: Date.now() - 120_000 } })
    const user = userEvent.setup()
    renderPanel()
    await user.type(screen.getByLabelText('To'), PLAN.destination)
    await user.type(screen.getByLabelText('Amount'), '0.5')
    await user.click(screen.getByRole('button', { name: 'Preview' }))
    await screen.findByRole('button', { name: 'Send Bitcoin' })
    await user.click(screen.getByRole('button', { name: 'Send Bitcoin' }))
    expect(confirmAndSend).not.toHaveBeenCalled()
    expect(await screen.findByRole('alert')).toHaveTextContent(/fee quote expired/)
    // back on the edit step
    expect(screen.getByRole('button', { name: 'Preview' })).toBeInTheDocument()
  })

  it('degraded stamps recognition is disclosed on the send surface (FR-019)', async () => {
    btcState = { ...btcState, stampsDegraded: true }
    renderPanel()
    expect(screen.getByText(/Stamps recognition is degraded/)).toBeInTheDocument()
  })
})
