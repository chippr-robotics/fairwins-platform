import { describe, it, expect } from 'vitest'
import { render, screen, act, fireEvent } from '@testing-library/react'
import RelayDecisionHost from '../../components/intents/RelayDecisionHost'
import { askRelayDecision } from '../../lib/relay/relayDecision'
import appSource from '../../App.jsx?raw'

const request = { action: 'createWager', validBefore: 5000, canSend: true, canCancel: true, problem: null }

function ask(over) {
  let answer
  act(() => {
    answer = askRelayDecision({ ...request, ...over })
  })
  return answer
}

describe('RelayDecisionHost', () => {
  it('renders nothing until asked, then offers every way on without calling it a failure', async () => {
    const { container } = render(<RelayDecisionHost />)
    expect(container).toBeEmptyDOMElement()
    const answer = ask()
    const dialog = screen.getByRole('alertdialog', { name: 'We could not confirm your request' })
    expect(dialog.textContent).not.toMatch(/failed|nothing happened/i)
    expect(dialog.textContent).toMatch(/request to create a wager was sent/)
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

  it('is mounted by the app: without it an unanswered request has no way on', () => {
    expect(appSource).toMatch(/<RelayDecisionHost \/>/)
  })

  it('answers "stop" when nothing is mounted', async () => {
    await expect(askRelayDecision(request)).resolves.toBe('stop')
  })
})
