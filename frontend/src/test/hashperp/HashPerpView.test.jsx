import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { incompleteError, INCOMPLETE_SENTENCE } from '../fixtures/frameTransactions'
import { axe } from 'vitest-axe'
import { ACCOUNT, E18, FACTORY, MARKET, MAX_REQUEST_PRICE, MIN_SIZE, OWNER, PARAMS } from './fixtures'
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics } from 'viem'
import { HASH_PERP_ACCOUNT_ABI } from '../../abis/HashPerpAccount'
import { HASH_PERP_ACCOUNT_FACTORY_ABI } from '../../abis/HashPerpAccountFactory'
import { normalizeAbi } from '../../lib/chains/readContract'

const state = vi.hoisted(() => ({}))
const execute = vi.fn()
const notify = vi.fn()

vi.mock('../../hooks/useHashPerpChainId', () => ({ useHashPerpChainId: () => 63 }))
vi.mock('../../config/contracts', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    getContractAddressForChain: (name, id) => {
      if (name === 'hashPerp') return '0x78F8f9de398516f1381DDefBFC367297Cc6FC737'
      if (name === 'hashPerpAccountFactory') return state.factory
      return actual.getContractAddressForChain(name, id)
    },
  }
})
vi.mock('../../hooks/useHashPerpMarket', () => ({
  useHashPerpMarket: () => ({ reading: state.reading, feeQuote: state.feeQuote, refresh: state.refresh }),
}))
vi.mock('../../hooks/useHashPerpAccount', () => ({
  useHashPerpAccount: () => ({
    account: state.account,
    positions: state.positions,
    refresh: state.refreshAccount,
    findPosition: state.findPosition,
  }),
}))
vi.mock('../../hooks/useHashPerpTrade', () => ({
  useHashPerpTrade: () => ({ owner: OWNER, writeRail: state.writeRail, execute, busy: false, isVault: state.isVault }),
}))
vi.mock('../../hooks/useUI', () => ({ useNotification: () => ({ showNotification: notify }) }))

const { default: HashPerpView } = await import('../../components/hashperp/HashPerpView')

const read = (market = {}) => ({
  status: 'read',
  value: {
    market: { ...MARKET, ...market },
    params: PARAMS,
    maxRequestPrice: MAX_REQUEST_PRICE,
    minSize: MIN_SIZE,
  },
})
const account = (over = {}) => ({
  status: 'read',
  value: { factory: FACTORY, account: ACCOUNT, balance: E18, walletBalance: 100n * E18, openBlock: null, ...over },
})
const position = (over = {}, pos = {}) => ({
  id: 7n,
  position: { owner: ACCOUNT, isLong: false, active: true, size: E18, margin: E18, activeFromBlock: 1n, closeFromBlock: 0n, ...pos },
  equity: E18,
  closeValue: E18,
  notional: E18 / 2n,
  maintenanceMargin: (E18 * 425n) / 1000n,
  effectiveSize: E18,
  liquidatable: false,
  closeout: false,
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(state, {
    factory: FACTORY,
    reading: read(),
    feeQuote: { available: false, bps: 0 },
    refresh: vi.fn(),
    account: account(),
    positions: { status: 'read', value: { rows: [], partial: false, total: 0n } },
    writeRail: { kind: 'signer-same-chain' },
    refreshAccount: vi.fn(),
    isVault: false,
    findPosition: vi.fn(),
  })
  execute.mockResolvedValue({ status: 'mined', txHash: '0x1' })
})

const submitButton = () => screen.getByRole('button', { name: /^Request (long|short)$/ })
async function fill(size = '2', margin = '2') {
  await userEvent.type(screen.getByLabelText('Size (kH/s)'), size)
  await userEvent.type(screen.getByLabelText('Margin (ETC)'), margin)
}

describe('HashPerpView', () => {
  it('states once that the contract is unaudited', () => {
    render(<HashPerpView />)
    expect(screen.getAllByText(/Unaudited research contract on a test network/)).toHaveLength(1)
  })

  it('renders a sentence and a retry, never zeros, when the market cannot be read', async () => {
    state.reading = { status: 'unreadable', reason: 'down' }
    render(<HashPerpView />)
    expect(screen.getByRole('alert')).toHaveTextContent(/could not be read/)
    expect(screen.queryByText(/0 ETC/)).toBeNull()
    expect(screen.queryByText('Open interest')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(state.refresh).toHaveBeenCalled()
  })

  it('refuses to open while the index is not ready, saying why', async () => {
    state.reading = read({ ready: false, readings: 1n })
    render(<HashPerpView />)
    await fill()
    expect(submitButton()).toBeDisabled()
    expect(screen.getByText(/There is no index right now \(1 of the 3 readings needed\)/)).toBeInTheDocument()
  })

  it('shows no fee line at a zero rate and requests rather than "opens"', async () => {
    render(<HashPerpView />)
    await fill()
    expect(screen.queryByText(/FairWins fee/)).toBeNull()
    expect(screen.getByText('2.002 ETC')).toBeInTheDocument() // margin + most a request costs
    await userEvent.click(submitButton())
    await waitFor(() => expect(execute).toHaveBeenCalled())
    const call = execute.mock.calls[0][0]
    expect(call.to).toBe(ACCOUNT)
    expect(call.value).toBe(2n * E18 + MAX_REQUEST_PRICE)
    expect(await screen.findByText(/Position requested/)).toBeInTheDocument()
    expect(screen.queryByText(/Position opened/i)).toBeNull()
  })

  it('discloses a live fee, adds it to the total and consents to that rate', async () => {
    state.feeQuote = { available: true, bps: 100, capBps: 250 }
    state.account = account({ account: null, balance: null })
    render(<HashPerpView />)
    await fill()
    expect(screen.getByText('FairWins fee (1.00% of notional, at the index now)')).toBeInTheDocument()
    expect(screen.getByText('0.01 ETC')).toBeInTheDocument()
    // The fee is sent with 10% headroom, named on its own line and counted in the total.
    expect(screen.getByText('Fee allowance (stays in your balance if not used)')).toBeInTheDocument()
    expect(screen.getByText('0.001 ETC')).toBeInTheDocument()
    expect(screen.getByText('2.013 ETC')).toBeInTheDocument()
    // The most the fee can come to is stated, and it is the ceiling the account is given: the
    // rate alone would not bound it, because the fee's base moves with the index.
    expect(screen.getByText(/It cannot come to more than 0\.011 ETC: above that the request\s+fails and no fee is taken\./)).toBeInTheDocument()
    await userEvent.click(submitButton())
    await waitFor(() => expect(execute).toHaveBeenCalled())
    expect(execute.mock.calls[0][0].to).toBe(FACTORY)
    expect(execute.mock.calls[0][0].value).toBe(2n * E18 + MAX_REQUEST_PRICE + E18 / 100n + E18 / 1000n)
    const sent = decodeFunctionData({ abi: normalizeAbi(HASH_PERP_ACCOUNT_FACTORY_ABI), data: execute.mock.calls[0][0].data })
    expect(sent.args.slice(3)).toEqual([100, E18 / 100n + E18 / 1000n])
  })

  it('says nothing about a fee ceiling when there is no fee', async () => {
    render(<HashPerpView />)
    await fill()
    expect(screen.queryByText(/It cannot come to more than/)).toBeNull()
  })

  it('blocks opening, not closing, when the fee cannot be confirmed', async () => {
    state.feeQuote = { failed: true, available: false, bps: 0 }
    state.positions = { status: 'read', value: { rows: [position()], partial: false, total: 1n } }
    render(<HashPerpView />)
    await fill()
    expect(screen.getByText('could not be confirmed')).toBeInTheDocument()
    expect(submitButton()).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Request close of short position 7' }))
    const dialog = screen.getByRole('dialog', { name: 'Request close' })
    const confirm = [...dialog.querySelectorAll('button[type="submit"]')][0]
    expect(confirm).toBeEnabled()
    // The account's balance covers the price of a request, so the wallet sends nothing.
    expect(dialog).toHaveTextContent('Nothing is sent from your wallet')
    await userEvent.click(confirm)
    await waitFor(() => expect(execute).toHaveBeenCalled())
    expect(execute.mock.calls[0][0].value).toBe(0n)
  })

  it('lets a member with an empty wallet close out of the account balance', async () => {
    state.account = account({ walletBalance: 0n })
    state.positions = { status: 'read', value: { rows: [position()], partial: false, total: 1n, searched: 1n } }
    render(<HashPerpView />)
    await userEvent.click(screen.getByRole('button', { name: 'Request close of short position 7' }))
    const dialog = screen.getByRole('dialog', { name: 'Request close' })
    expect(dialog.querySelector('button[type="submit"]')).toBeEnabled()
    expect(dialog).not.toHaveTextContent('The wallet does not hold')
  })

  it('sends for a close only what the account balance lacks, and says when the wallet lacks it', async () => {
    state.account = account({ balance: MAX_REQUEST_PRICE / 4n, walletBalance: 0n })
    state.positions = { status: 'read', value: { rows: [position()], partial: false, total: 1n, searched: 1n } }
    const { unmount } = render(<HashPerpView />)
    await userEvent.click(screen.getByRole('button', { name: 'Request close of short position 7' }))
    let dialog = screen.getByRole('dialog', { name: 'Request close' })
    expect(dialog.querySelector('button[type="submit"]')).toBeDisabled()
    expect(dialog).toHaveTextContent('The wallet does not hold')
    unmount()
    state.account = account({ balance: MAX_REQUEST_PRICE / 4n })
    render(<HashPerpView />)
    await userEvent.click(screen.getByRole('button', { name: 'Request close of short position 7' }))
    dialog = screen.getByRole('dialog', { name: 'Request close' })
    await userEvent.click(dialog.querySelector('button[type="submit"]'))
    await waitFor(() => expect(execute).toHaveBeenCalled())
    expect(execute.mock.calls[0][0].value).toBe(MAX_REQUEST_PRICE - MAX_REQUEST_PRICE / 4n)
  })

  it('names the position in the confirmation when the transaction’s logs carry it', async () => {
    const abi = normalizeAbi(HASH_PERP_ACCOUNT_ABI)
    execute.mockResolvedValueOnce({
      status: 'mined',
      txHash: '0xabc',
      logs: [
        {
          address: ACCOUNT,
          topics: encodeEventTopics({ abi, eventName: 'OpenRequested', args: { id: 812n, treasury: FACTORY } }),
          data: encodeAbiParameters(
            [{ type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint16' }, { type: 'uint256' }],
            [false, E18, E18, E18, 0, 0n],
          ),
        },
      ],
    })
    render(<HashPerpView />)
    await fill()
    await userEvent.click(submitButton())
    expect(await screen.findByText(/Position requested \(number 812\)\. It opens after/)).toBeInTheDocument()
  })

  it('sends the whole price for a vault’s close, whatever the balance is today', async () => {
    state.isVault = true
    state.positions = { status: 'read', value: { rows: [position()], partial: false, total: 1n, searched: 1n } }
    render(<HashPerpView />)
    await userEvent.click(screen.getByRole('button', { name: 'Request close of short position 7' }))
    const dialog = screen.getByRole('dialog', { name: 'Request close' })
    expect(dialog).not.toHaveTextContent('Nothing is sent from your wallet')
    await userEvent.click(dialog.querySelector('button[type="submit"]'))
    await waitFor(() => expect(execute).toHaveBeenCalled())
    expect(execute.mock.calls[0][0].value).toBe(MAX_REQUEST_PRICE)
  })

  it('offers no new position, and every exit, when the factory no longer names the account', async () => {
    state.account = account({ factoryDisagrees: true })
    state.positions = { status: 'read', value: { rows: [position()], partial: false, total: 1n, searched: 1n } }
    render(<HashPerpView />)
    await fill()
    expect(submitButton()).toBeDisabled()
    expect(screen.getByText(/The account factory no longer names this trading account/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Request close of short position 7' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeEnabled()
  })

  it('offers no new position, and every exit, when the factory cannot be read', async () => {
    state.account = account({ factoryUnread: true })
    state.positions = { status: 'read', value: { rows: [position()], partial: false, total: 1n, searched: 1n } }
    render(<HashPerpView />)
    await fill()
    expect(submitButton()).toBeDisabled()
    expect(screen.getByText(/The account factory could not be read, so a new position cannot be requested/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Request close of short position 7' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeEnabled()
  })

  it('is read-only with a notice where the factory is not deployed', () => {
    state.factory = ''
    state.reading = read({ dueRequests: 3n })
    render(<HashPerpView />)
    expect(screen.getByText(/Trading through FairWins is not available on .*Mordor yet/)).toBeInTheDocument()
    expect(screen.queryByRole('form')).toBeNull()
    expect(screen.queryByRole('region', { name: /Your/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Request|Withdraw|Execute|margin/ })).toBeNull()
  })

  it('replaces the buttons with the rail reason', () => {
    state.writeRail = { kind: 'unavailable', reason: 'Connect a wallet that can sign there.' }
    state.positions = { status: 'read', value: { rows: [position()], partial: false, total: 1n } }
    render(<HashPerpView />)
    expect(screen.getAllByText('Connect a wallet that can sign there.').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: /^Request|Withdraw|margin/ })).toBeNull()
  })

  it('offers execution only when requests are due', () => {
    const { unmount } = render(<HashPerpView />)
    expect(screen.queryByRole('button', { name: 'Execute due requests' })).toBeNull()
    unmount()
    state.reading = read({ dueRequests: 2n, queuedRequests: 2n })
    render(<HashPerpView />)
    expect(screen.getByRole('button', { name: 'Execute due requests' })).toBeInTheDocument()
  })

  it('labels positions by stage and names a partial or unread list', () => {
    state.positions = {
      status: 'read',
      value: {
        rows: [position({ id: 1n }, { active: false, activeFromBlock: 18_000_300n }), position({ id: 2n }, { closeFromBlock: 18_000_100n })],
        partial: true,
        total: 900n,
        searched: 500n,
      },
    }
    const { unmount } = render(<HashPerpView />)
    expect(screen.getByText('Waiting out notice · opens at block 18000300')).toBeInTheDocument()
    expect(screen.getByText('Closing · closes from block 18000100')).toBeInTheDocument()
    expect(screen.getByText(/This list may be missing positions\. The market has 900, the first\s+500 were searched/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Remove margin from short position 1/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Request close of short position 2/ })).toBeNull()
    unmount()
    state.positions = { status: 'unreadable' }
    render(<HashPerpView />)
    expect(screen.getByText(/Your positions could not be read/)).toBeInTheDocument()
    expect(screen.queryByText('No positions yet.')).toBeNull()
  })

  it('finds a position by its number when the list is partial, and never guesses', async () => {
    state.positions = { status: 'read', value: { rows: [], partial: true, total: 900n, searched: 500n } }
    state.findPosition = vi.fn(async (id) => (id === 812n ? 'found' : id === 5n ? 'not-yours' : 'unreadable'))
    render(<HashPerpView />)
    expect(screen.getByText('None of yours found so far.')).toBeInTheDocument()
    const input = screen.getByLabelText('Position number')
    const find = screen.getByRole('button', { name: 'Find position' })
    expect(find).toBeDisabled()
    await userEvent.type(input, 'abc')
    expect(find).toBeDisabled()
    await userEvent.clear(input)
    await userEvent.type(input, '5')
    await userEvent.click(find)
    expect(await screen.findByText('Your trading account holds no open position with that number.')).toBeInTheDocument()
    await userEvent.clear(input)
    await userEvent.type(input, '9')
    await userEvent.click(find)
    expect(await screen.findByText('That position could not be read. Try again.')).toBeInTheDocument()
    await userEvent.clear(input)
    await userEvent.type(input, '812')
    await userEvent.click(find)
    await waitFor(() => expect(state.findPosition).toHaveBeenLastCalledWith(812n))
    // The hook puts a found position on the list itself; the view does not wait for a poll.
    await waitFor(() => expect(input).toHaveValue(''))
    expect(screen.getByText(/The number is shown when a request is confirmed/)).toBeInTheDocument()
  })

  it('offers no lookup on a complete list', () => {
    state.positions = { status: 'read', value: { rows: [position()], partial: false, total: 1n, searched: 1n } }
    render(<HashPerpView />)
    expect(screen.queryByLabelText('Position number')).toBeNull()
  })

  it('has no axe violations', async () => {
    state.feeQuote = { available: true, bps: 100, capBps: 250 }
    state.positions = { status: 'read', value: { rows: [position()], partial: false, total: 1n } }
    const { container } = render(<HashPerpView />)
    await fill()
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('HashPerpView and an incomplete outcome (spec 126)', () => {
  it('requests a position once, and a changed size releases it', async () => {
    execute.mockRejectedValue(incompleteError())
    render(<HashPerpView />)
    await fill()
    await userEvent.click(submitButton())
    expect(await screen.findByText(INCOMPLETE_SENTENCE)).toBeInTheDocument()
    expect(submitButton()).toBeDisabled()
    await userEvent.click(submitButton())
    expect(execute).toHaveBeenCalledTimes(1)
    await userEvent.type(screen.getByLabelText('Margin (ETC)'), '5')
    expect(submitButton()).toBeEnabled()
  })

  it('keeps the request retry and text after an ordinary failure', async () => {
    execute.mockRejectedValue(new Error('the node refused it'))
    render(<HashPerpView />)
    await fill()
    await userEvent.click(submitButton())
    expect(await screen.findByText('the node refused it')).toBeInTheDocument()
    await userEvent.click(submitButton())
    await waitFor(() => expect(execute).toHaveBeenCalledTimes(2))
  })

  const openWithdraw = async () => {
    render(<HashPerpView />)
    await userEvent.click(screen.getByRole('button', { name: 'Withdraw' }))
    const sheet = screen.getByRole('dialog')
    await userEvent.click(within(sheet).getByRole('button', { name: 'Use whole balance' }))
    const send = within(sheet).getByRole('button', { name: 'Withdraw' })
    await userEvent.click(send)
    return { sheet, send }
  }

  it('withdraws once from the action sheet', async () => {
    execute.mockRejectedValue(incompleteError())
    const { sheet, send } = await openWithdraw()
    expect(await within(sheet).findByText(INCOMPLETE_SENTENCE)).toBeInTheDocument()
    expect(send).toBeDisabled()
    await userEvent.click(send)
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('keeps the sheet retry after an ordinary failure', async () => {
    execute.mockRejectedValue(new Error('the node refused it'))
    const { sheet, send } = await openWithdraw()
    expect(await within(sheet).findByText('the node refused it')).toBeInTheDocument()
    await userEvent.click(send)
    await waitFor(() => expect(execute).toHaveBeenCalledTimes(2))
  })

  it('executes due requests once', async () => {
    state.reading = read({ dueRequests: 2n })
    execute.mockRejectedValue(incompleteError())
    render(<HashPerpView />)
    const poke = screen.getByRole('button', { name: 'Execute due requests' })
    await userEvent.click(poke)
    expect(await screen.findByText(INCOMPLETE_SENTENCE)).toBeInTheDocument()
    expect(poke).toBeDisabled()
  })
})
