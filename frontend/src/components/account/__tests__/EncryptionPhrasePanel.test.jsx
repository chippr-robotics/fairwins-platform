/** B-041: the Recovery card that shows and restores the encryption key phrase. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const h = vi.hoisted(() => ({ wallet: {}, read: vi.fn(), check: vi.fn(), restore: vi.fn() }))
vi.mock('../../../hooks/useWalletManagement', () => ({ useWallet: () => h.wallet }))
vi.mock('../../../lib/passkey/encryption', () => ({
  readSeedPhrase: h.read,
  checkSeedPhrase: h.check,
  restoreSeedPhrase: h.restore,
}))

import EncryptionPhrasePanel from '../EncryptionPhrasePanel'
import { rememberCredential } from '../../../lib/passkey/credentials'

const ACCOUNT = '0x00000000000000000000000000000000000000AA'
const WORDS = Array.from({ length: 28 }, (_, i) => `word${i}`)
const button = (name) => screen.getByRole('button', { name })
const key = (state, network = 'Polygon') => ({ kind: 'registered-key', network, state })
const backup = (state) => ({ kind: 'backup', state })

beforeEach(() => {
  localStorage.clear()
  h.read.mockReset()
  h.check.mockReset().mockResolvedValue([key('match'), backup('match')])
  h.restore.mockReset().mockResolvedValue({ outcome: 'active', otherKey: false })
  h.wallet = { address: ACCOUNT, loginMethod: 'passkey' }
})

const input = () => screen.getByLabelText(/your 28 words/i)
const openAndCheck = (text = 'some words') => {
  render(<EncryptionPhrasePanel />)
  fireEvent.click(button(/restore from a phrase/i))
  fireEvent.change(input(), { target: { value: text } })
  fireEvent.click(button(/check these words/i))
}

describe('EncryptionPhrasePanel', () => {
  it('is not offered to a wallet that has no passkey key', () => {
    h.wallet = { address: ACCOUNT, loginMethod: 'injected' }
    const { container } = render(<EncryptionPhrasePanel />)
    expect(container).toBeEmptyDOMElement()
  })

  it('says so up front when the passkey cannot hold a key', () => {
    rememberCredential({ credentialId: 'c', address: ACCOUNT, publicKey: { x: '0x1', y: '0x2' }, prfCapable: false })
    render(<EncryptionPhrasePanel />)
    expect(screen.getByRole('note')).toHaveTextContent(/cannot hold an encryption key/i)
    expect(screen.queryByRole('button', { name: /show my phrase/i })).toBeNull()
  })

  it('shows the words only after the passkey, focuses and announces them, and forgets them on close', async () => {
    h.read.mockResolvedValue(WORDS)
    render(<EncryptionPhrasePanel />)
    fireEvent.click(button(/show my phrase/i))
    expect(h.read).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    fireEvent.click(button(/show with my passkey/i))

    const list = await screen.findByRole('list', { name: /encryption key phrase/i })
    expect(list).toHaveFocus()
    expect(list).toHaveAttribute('role', 'list')
    expect(list.children).toHaveLength(28)
    // Announced as shown, without a screen reader speaking the words unasked.
    expect(screen.getByRole('status')).toHaveTextContent(/^your 28 words are shown\.$/i)
    expect(screen.queryByRole('button', { name: /copy/i })).toBeNull()

    fireEvent.click(button(/i wrote it down/i))
    fireEvent.click(button(/show my phrase/i))
    expect(screen.queryByText('word27')).toBeNull()
  })

  it('shows our own reasons, and never the text of an unexpected error', async () => {
    h.check.mockRejectedValueOnce(Object.assign(new Error('Check word 4'), { name: 'RecoveryPhraseError' }))
    openAndCheck('my secret words')
    expect(await screen.findByRole('alert')).toHaveTextContent('Check word 4')
    h.check.mockRejectedValueOnce(new Error('boom: my secret words'))
    fireEvent.click(button(/check these words/i))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/that did not work/i))
    expect(screen.getByRole('alert')).not.toHaveTextContent(/secret/)
  })

  it('keeps writing assistants and spell checkers away from the words', () => {
    render(<EncryptionPhrasePanel />)
    fireEvent.click(button(/restore from a phrase/i))
    expect(input()).toHaveAttribute('data-gramm', 'false')
    expect(input()).toHaveAttribute('spellcheck', 'false')
    expect(input()).toHaveAttribute('autocomplete', 'off')
  })

  it('says what matched before saving anything, and claims no more than that afterwards', async () => {
    openAndCheck()
    const review = await screen.findByText(/nothing has been saved yet/i)
    expect(review).toHaveFocus()
    expect(screen.getByText('It is the encryption key registered on Polygon.')).toBeInTheDocument()
    expect(screen.getByText('It opens your current backup.')).toBeInTheDocument()
    expect(h.restore).not.toHaveBeenCalled()

    fireEvent.click(button(/restore with my passkey/i))
    const done = await screen.findByText(/this browser now uses this key/i)
    expect(done).toHaveFocus()
    expect(screen.getByText(/we cannot check your bitcoin wallet/i)).toBeInTheDocument()
  })

  it('names what differs and lets the member stop', async () => {
    h.check.mockResolvedValue([key('match'), key('differs', 'Base'), backup('differs')])
    openAndCheck()
    expect(await screen.findByText('It is not the encryption key registered on Base.')).toBeInTheDocument()
    expect(screen.getByText('It does not open your current backup.')).toBeInTheDocument()
    expect(screen.getByText(/has also used another encryption key/i)).toBeInTheDocument()
    expect(button(/restore it anyway/i)).toBeEnabled()
    fireEvent.click(button(/^cancel$/i))
    expect(h.restore).not.toHaveBeenCalled()
  })

  it('a check that could not be made blocks nothing and is not called a match', async () => {
    h.check.mockResolvedValue([key('unreadable'), backup('unreadable')])
    openAndCheck()
    expect(await screen.findByText(/could not check the encryption key registered on polygon/i)).toBeInTheDocument()
    expect(screen.getByText(/could not check it against your backup/i)).toBeInTheDocument()
    fireEvent.click(button(/restore with my passkey/i))
    await screen.findByText(/this browser now uses this key/i)
    expect(screen.queryByText(/^it (is the|opens)/i)).toBeNull()
  })

  it('says a different key stays in use, names another passkey’s key, and forgets the phrase on close', async () => {
    h.restore.mockResolvedValue({ outcome: 'held', otherKey: true })
    openAndCheck()
    fireEvent.click(await screen.findByRole('button', { name: /restore with my passkey/i }))
    expect(await screen.findByText(/already uses a different encryption key/i)).toBeInTheDocument()
    expect(screen.getByText(/another passkey in this browser holds a different encryption key/i)).toBeInTheDocument()
    fireEvent.click(button(/^done$/i))
    fireEvent.click(button(/restore from a phrase/i))
    expect(input()).toHaveValue('')
  })
})
