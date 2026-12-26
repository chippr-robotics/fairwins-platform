import { describe, it, expect, vi } from 'vitest'
import { render, screen, act, fireEvent } from '@testing-library/react'
import RelayDecisionHost from '../../components/intents/RelayDecisionHost'
import { askRelayDecision, showRelayProgress } from '../../lib/relay/relayDecision'
import appSource from '../../App.jsx?raw'

const request = {
  action: 'createWager',
  chainId: 137,
  validBefore: Math.floor(Date.now() / 1000) + 3600,
  canSend: true,
  canCancel: true,
  problem: null,
}

function ask(over) {
  let answer
  act(() => {
    answer = askRelayDecision({ ...request, ...over })
  })
  return answer
}

describe('RelayDecisionHost', () => {
  it('renders nothing until asked, then offers every way on without calling it a failure', async () => {
    render(<RelayDecisionHost />)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    const answer = ask()
    const dialog = screen.getByRole('alertdialog', { name: 'We could not confirm your request' })
    expect(dialog.textContent).not.toMatch(/failed|nothing happened/i)
    expect(dialog.textContent).toMatch(/request to create a wager was sent on Polygon/)
    expect(dialog.textContent).toMatch(/network fee in POL/)
    expect(screen.queryByTestId('relay-decision-details')).toBeNull()
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Check again', 'Send it from my wallet', 'Cancel it', 'Close'])
    expect(document.activeElement.textContent).toBe('Check again')
    fireEvent.click(screen.getByRole('button', { name: 'Send it from my wallet' }))
    await expect(answer).resolves.toBe('send')
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('Escape closes it as "stop"; what cannot be done is not offered', async () => {
    render(<RelayDecisionHost />)
    const answer = ask({ canSend: false, canCancel: false })
    expect(screen.getAllByRole('button')).toHaveLength(2)
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    await expect(answer).resolves.toBe('stop')
  })

  it.each([
    ['the chain says it is not past', { chainTime: request.validBefore - 60 }, /It can still go through until/],
    ['the chain cannot be read', { chainTime: null }, /could not read Polygon to tell whether that has passed/],
  ])('a fast device clock hides nothing when %s', (_name, over, said) => {
    vi.spyOn(Date, 'now').mockReturnValue((request.validBefore + 86_400) * 1000)
    render(<RelayDecisionHost />)
    ask(over)
    expect(screen.getAllByRole('button')).toHaveLength(4)
    expect(screen.getByRole('alertdialog').textContent).toMatch(said)
    expect(screen.getByRole('alertdialog').textContent).not.toMatch(/Its time limit, [^.]*has passed/)
    vi.restoreAllMocks()
  })

  it('says a question is about an earlier request and shows what it was', async () => {
    render(<RelayDecisionHost />)
    ask({ earlier: true, sentAt: Date.now() - 60_000, details: { amount: '5 USDC', opponent: '0xabc', winner: null } })
    const dialog = screen.getByRole('alertdialog', { name: 'We could not confirm an earlier request' })
    expect(dialog.textContent).toMatch(/not the one you just started/)
    const details = screen.getByTestId('relay-decision-details').textContent
    expect(details).toMatch(/Amount5 USDC/)
    expect(details).toMatch(/Opponent0xabc/)
    expect(details).toMatch(/NetworkPolygon/)
    expect(details).toMatch(/Asked/)
    expect(details).not.toMatch(/Winner|Recipient/)
    expect(dialog.getAttribute('aria-describedby')).toContain('relay-decision-details')
  })

  it('past the time limit by the chain’s time offers neither sending nor cancelling', () => {
    render(<RelayDecisionHost />)
    ask({ chainTime: request.validBefore + 60 })
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Check again', 'Close'])
    expect(screen.getByRole('alertdialog').textContent).toMatch(/time limit.*has passed/)
  })

  it('keeps Tab and Escape to itself and hands focus back', async () => {
    const opener = document.body.appendChild(document.createElement('button'))
    opener.focus()
    let underneath = 0
    const listen = () => { underneath += 1 }
    document.addEventListener('keydown', listen, true)
    render(<RelayDecisionHost />)
    const answer = ask()
    document.activeElement.blur() // as after a click on the backdrop
    fireEvent.keyDown(document.body, { key: 'Tab' })
    expect(document.activeElement.textContent).toBe('Check again')
    fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true })
    expect(document.activeElement.textContent).toBe('Close')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await expect(answer).resolves.toBe('stop')
    expect(underneath).toBe(0)
    expect(document.activeElement).toBe(opener)
    document.removeEventListener('keydown', listen, true)
    opener.remove()
  })

  it('says what is being waited for while nothing is asked, and takes it down', () => {
    render(<RelayDecisionHost />)
    let done
    act(() => { done = showRelayProgress({ kind: 'cancel', chainId: 137 }) })
    expect(screen.getByRole('status').textContent).toMatch(/Polygon to cancel your request/)
    act(() => done())
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it.each([{}, { earlier: true }, { standalone: true }])('says checking sends nothing, always (%o)', (over) => {
    render(<RelayDecisionHost />)
    ask(over)
    const text = screen.getByRole('alertdialog').textContent
    expect(text).toMatch(/at no cost\. Nothing is sent\./)
    expect(text).not.toMatch(/carries on/)
  })

  it('does not say "no answer" about a request the relayer accepted', () => {
    render(<RelayDecisionHost />)
    ask({ accepted: true })
    const text = screen.getByRole('alertdialog').textContent
    expect(text).toMatch(/accepted your request to create a wager on Polygon, and it is not confirmed yet/)
    expect(text).not.toMatch(/did not answer/)
  })

  it('is mounted by the app: without it an unanswered request has no way on', () => {
    expect(appSource).toMatch(/<RelayDecisionHost \/>/)
  })

  it('answers "stop" when nothing is mounted', async () => {
    await expect(askRelayDecision(request)).resolves.toBe('stop')
  })
})
