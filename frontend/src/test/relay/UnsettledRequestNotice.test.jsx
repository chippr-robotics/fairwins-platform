/** B-054: the way back that does not depend on repeating the action. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, act, fireEvent } from '@testing-library/react'
import { axe } from 'vitest-axe'

const h = vi.hoisted(() => ({ chain: { used: false, down: false, ahead: 0, reads: 0 }, how: 'IntentNonceUsed', account: null, send: vi.fn() }))
vi.mock('../../hooks/useWeb3', () => ({ useWeb3: () => ({ account: h.account, signer: {}, chainId: 137 }) }))
vi.mock('../../hooks/useActiveAccount', () => ({ useActiveAccount: () => ({ identity: null }) }))
vi.mock('../../lib/relay/intentClient', () => ({ makeRelayer: () => null }))
vi.mock('../../lib/relay/useIntentSender', () => ({ useIntentSender: () => h.send }))
vi.mock('../../lib/chains/publicClient', () => ({
  getLogScanClient: () => ({ client: null, maxRange: 5000 }),
  getPublicClient: () => ({
    getBlock: async () => {
      if (h.chain.down) throw new Error('rpc down')
      return { number: 5n, timestamp: BigInt(Math.floor(Date.now() / 1000) + h.chain.ahead) }
    },
    getLogs: async ({ event }) => (event.name === h.how ? [{ transactionHash: '0xc' }] : []),
  }),
}))
vi.mock('../../lib/chains/readContract', () => ({ readContract: async () => ((h.chain.reads += 1), h.chain.used) }))

import UnsettledRequestNotice from '../../components/intents/UnsettledRequestNotice'
import RelayDecisionHost from '../../components/intents/RelayDecisionHost'
import { claimSend, forgetUnsettled, listOpen, onRequestSettled, rememberUnsettled } from '../../lib/relay/sentIntent'
import appSource from '../../App.jsx?raw'

const ME = '0x' + 'a1'.repeat(20)
const WINNER = '0x' + 'c3'.repeat(20)
const intent = {
  chainId: 137,
  action: 'declareWinner',
  targetContract: '0x' + 'aa'.repeat(20),
  params: { wagerId: '5', winner: WINNER, actor: ME },
  signature: '0x1234',
  validBefore: Math.floor(Date.now() / 1000) + 3600,
  uniquenessMarker: '0x' + 'aa'.repeat(32),
}
const view = () =>
  render(
    <>
      <UnsettledRequestNotice />
      <RelayDecisionHost />
    </>
  )
const review = () => act(async () => fireEvent.click(screen.getByTestId('unsettled-review')))

beforeEach(() => {
  forgetUnsettled(intent)
  window.localStorage.clear()
  h.chain.used = false
  h.chain.down = false
  h.chain.ahead = 0
  h.how = 'IntentNonceUsed'
  h.account = ME
  h.send.mockReset()
})

describe('UnsettledRequestNotice', () => {
  it('is mounted by the app', () => {
    expect(appSource).toMatch(/<UnsettledRequestNotice \/>/)
  })

  it('renders nothing without an unsettled request of this account', () => {
    const { container } = render(<UnsettledRequestNotice />)
    expect(container).toBeEmptyDOMElement()
    act(() => rememberUnsettled(intent))
    expect(screen.getByTestId('unsettled-notice').textContent).toMatch(
      /A request is not confirmed yet\.\s*Declare 0xc3c3…c3c3 the winner of wager 5 on Polygon\./
    )
    h.account = '0x' + 'b2'.repeat(20)
    expect(view().container.querySelectorAll('[data-testid="unsettled-notice"]')).toHaveLength(0)
  })

  it('opens the same question, saying what the earlier request was; Close keeps it', async () => {
    rememberUnsettled(intent)
    view()
    await review()
    const dialog = await screen.findByRole('alertdialog', { name: 'We could not confirm an earlier request' })
    expect(dialog.textContent).toContain(WINNER)
    expect(dialog.textContent).toMatch(/Nothing is sent/)
    expect(dialog.textContent).not.toMatch(/your action then carries on/)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Close' })))
    expect(listOpen([ME])).toHaveLength(1)
    expect(screen.getByTestId('unsettled-review')).toHaveAttribute('aria-disabled', 'false')
    expect(h.send).not.toHaveBeenCalled()
  })

  it.each([
    ['IntentNonceUsed', /went through/],
    ['NonceInvalidated', /is cancelled/],
  ])('settles from the chain (%s), says how, and is acknowledged', async (how, said) => {
    rememberUnsettled(intent)
    h.chain.used = true
    h.how = how
    view()
    await review()
    expect((await screen.findByText(said)).textContent).toMatch(/It was: declare 0xc3c3/)
    expect(listOpen([ME])).toHaveLength(0)
    expect(screen.queryByTestId('unsettled-review')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(screen.queryByTestId('unsettled-notice')).toBeNull()
  })

  it('keeps one it cannot explain yet, to check again or dismiss', async () => {
    rememberUnsettled(intent)
    h.chain.used = true
    h.how = null
    view()
    expect(screen.queryByTestId('unsettled-dismiss')).toBeNull()
    await review()
    expect(await screen.findByText(/cannot tell which yet/)).toBeTruthy()
    expect(listOpen([ME])).toHaveLength(1)
    h.how = 'IntentNonceUsed'
    await review()
    expect(await screen.findByText(/went through/)).toBeTruthy()
    expect(listOpen([ME])).toHaveLength(0)
  })

  const settle = () => act(async () => {})
  const past = () => ({ ...intent, validBefore: Math.floor(Date.now() / 1000) - 121 })

  it('lets the member dismiss what is past its time limit and unconfirmed, and nothing earlier', async () => {
    rememberUnsettled(intent)
    view()
    await settle()
    expect(screen.queryByTestId('unsettled-dismiss')).toBeNull()
    act(() => rememberUnsettled(past()))
    await settle()
    expect(screen.getByTestId('unsettled-notice').textContent).toMatch(/time limit has passed/)
    fireEvent.click(screen.getByTestId('unsettled-dismiss'))
    expect(listOpen([ME])).toHaveLength(0)
    expect(screen.queryByTestId('unsettled-notice')).toBeNull()
  })

  it('a device clock that runs ahead offers no Dismiss', async () => {
    rememberUnsettled(intent)
    h.chain.ahead = -7200 // the chain says it is two hours earlier than this device does
    act(() => rememberUnsettled(past()))
    view()
    await settle()
    expect(screen.queryByTestId('unsettled-dismiss')).toBeNull()
    expect(screen.getByTestId('unsettled-notice').textContent).not.toMatch(/time limit has passed/)
  })

  it('offers no Dismiss for age while the block time cannot be read', async () => {
    h.chain.down = true
    rememberUnsettled(past())
    view()
    await settle()
    expect(screen.queryByTestId('unsettled-dismiss')).toBeNull()
  })

  it('while one is being asked about, no other row can be dismissed or reviewed', async () => {
    const second = { ...past(), params: { ...intent.params, wagerId: '6' }, uniquenessMarker: '0x' + 'bb'.repeat(32) }
    rememberUnsettled(intent)
    rememberUnsettled(second)
    view()
    await settle()
    const dismiss = () => screen.getByTestId('unsettled-dismiss')
    expect(dismiss()).toHaveAttribute('aria-disabled', 'false')
    await act(async () => fireEvent.click(screen.getAllByTestId('unsettled-review')[0]))
    expect(dismiss()).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(dismiss())
    expect(listOpen([ME])).toHaveLength(2)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Close' })))
    forgetUnsettled(second)
  })

  it.each([
    ['switches account', '0x' + 'b2'.repeat(20)],
    ['disconnects', null],
  ])('closes its question when the member %s, sending nothing', async (_name, next) => {
    rememberUnsettled(intent)
    const ui = () => (
      <>
        <UnsettledRequestNotice />
        <RelayDecisionHost />
      </>
    )
    const { rerender } = render(ui())
    await review()
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    h.account = next
    await act(async () => rerender(ui()))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByTestId('relay-progress').textContent).toBe('')
    expect(h.send).not.toHaveBeenCalled()
    expect(listOpen([ME])).toHaveLength(1)
    // And the claim is let go.
    const release = await claimSend('137:declareWinner:5')
    expect(release).toBeTruthy()
    release()
  })

  it('a wallet prompt answered after the switch: nothing further is read or asked', async () => {
    let refuse
    h.send.mockImplementation(() => new Promise((_, reject) => (refuse = reject)))
    rememberUnsettled(intent)
    const ui = () => (
      <>
        <UnsettledRequestNotice />
        <RelayDecisionHost />
      </>
    )
    const { rerender } = render(ui())
    await review()
    await act(async () => fireEvent.click(screen.getByTestId('relay-decision-cancel-button')))
    h.account = '0x' + 'b2'.repeat(20)
    await act(async () => rerender(ui()))
    expect(screen.getByTestId('relay-progress').textContent).toBe('')
    const reads = h.chain.reads
    await act(async () => refuse(Object.assign(new Error('User rejected'), { code: 4001 })))
    expect(h.chain.reads).toBe(reads)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('an account switch while it is still checking asks nothing afterwards', async () => {
    rememberUnsettled(intent)
    const ui = () => (
      <>
        <UnsettledRequestNotice />
        <RelayDecisionHost />
      </>
    )
    const { rerender } = render(ui())
    act(() => {
      fireEvent.click(screen.getByTestId('unsettled-review'))
    })
    h.account = '0x' + 'b2'.repeat(20)
    await act(async () => rerender(ui()))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByTestId('relay-progress').textContent).toBe('')
  })

  it('makes every unsettled request reachable', async () => {
    const second = { ...intent, params: { ...intent.params, wagerId: '6' }, uniquenessMarker: '0x' + 'bb'.repeat(32) }
    rememberUnsettled(intent)
    rememberUnsettled(second)
    view()
    expect(screen.getByTestId('unsettled-notice').textContent).toMatch(/2 requests are not confirmed yet/)
    const buttons = screen.getAllByTestId('unsettled-review')
    expect(buttons).toHaveLength(2)
    await act(async () => fireEvent.click(buttons[1]))
    expect(screen.getByRole('alertdialog').textContent).toContain(WINNER)
    expect(await claimSend('137:declareWinner:6')).toBeNull() // the row that was pressed
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Close' })))
    forgetUnsettled(second)
  })

  it('says nothing about one account’s request to another', async () => {
    rememberUnsettled(intent)
    h.chain.used = true
    const ui = () => (
      <>
        <UnsettledRequestNotice />
        <RelayDecisionHost />
      </>
    )
    const { rerender } = render(ui())
    await review()
    expect(await screen.findByText(/went through/)).toBeTruthy()
    h.account = '0x' + 'b2'.repeat(20)
    rerender(ui())
    expect(screen.queryByText(/went through/)).toBeNull()
    expect(screen.queryByTestId('unsettled-notice')).toBeNull()
  })

  it('tells the page to re-read once something is settled, and not when it is closed', async () => {
    const heard = vi.fn()
    const stop = onRequestSettled(heard)
    rememberUnsettled(intent)
    view()
    await review()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Close' })))
    expect(heard).not.toHaveBeenCalled()
    h.chain.used = true
    await review()
    await screen.findByText(/went through/)
    expect(heard).toHaveBeenCalledWith({ action: 'declareWinner', chainId: 137, kind: 'executed' })
    stop()
  })

  it('has no accessibility violations', async () => {
    rememberUnsettled(intent)
    const { container } = view()
    expect((await axe(container)).violations).toEqual([])
  })
})

describe('while it is being asked about', () => {
  it('keeps the button on screen, holds the action’s claim, and says so if the action holds it', async () => {
    rememberUnsettled(intent)
    view()
    screen.getByTestId('unsettled-review').focus()
    await review()
    expect(screen.getByTestId('unsettled-review')).toHaveAttribute('aria-disabled', 'true')
    expect(await claimSend('137:declareWinner:5')).toBeNull()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Close' })))
    expect(document.activeElement).toBe(screen.getByTestId('unsettled-review'))
    const release = await claimSend('137:declareWinner:5')
    await review()
    expect(screen.getByText(/already being sent/)).toBeTruthy()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    release()
  })

  it('the question is asked with the chain’s time, not this device’s', async () => {
    h.chain.ahead = 3660 // past the limit on chain, inside the reorg margin; this device is behind
    rememberUnsettled(intent)
    view()
    await review()
    expect(screen.getByRole('alertdialog').textContent).toMatch(/has passed on Polygon/)
    expect(screen.queryByTestId('relay-decision-send-button')).toBeNull()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Close' })))
  })

  it('tells a standalone question apart from one about a new press', async () => {
    rememberUnsettled(intent)
    view()
    await review()
    const text = screen.getByRole('alertdialog').textContent
    expect(text).not.toMatch(/not the one you just started/)
    expect(text).toMatch(/The notice stays/)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Close' })))
  })
})
