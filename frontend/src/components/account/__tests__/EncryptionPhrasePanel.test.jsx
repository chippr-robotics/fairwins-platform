/** B-041: the Recovery card that shows and restores the encryption key phrase. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const h = vi.hoisted(() => ({ wallet: {}, read: vi.fn(), restore: vi.fn() }))
vi.mock('../../../hooks/useWalletManagement', () => ({ useWallet: () => h.wallet }))
vi.mock('../../../lib/passkey/encryption', () => ({ readSeedPhrase: h.read, restoreSeedPhrase: h.restore }))

import EncryptionPhrasePanel from '../EncryptionPhrasePanel'
import { rememberCredential } from '../../../lib/passkey/credentials'

const ACCOUNT = '0x00000000000000000000000000000000000000AA'
const WORDS = Array.from({ length: 28 }, (_, i) => `word${i}`)
const button = (name) => screen.getByRole('button', { name })

beforeEach(() => {
  localStorage.clear()
  h.read.mockReset()
  h.restore.mockReset()
  h.wallet = { address: ACCOUNT, loginMethod: 'passkey' }
})

const openRestore = (text) => {
  render(<EncryptionPhrasePanel />)
  fireEvent.click(button(/restore from a phrase/i))
  fireEvent.change(screen.getByLabelText(/your 28 words/i), { target: { value: text } })
  fireEvent.click(button(/restore with my passkey/i))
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

  it('shows the words only after the passkey, and forgets them on close', async () => {
    h.read.mockResolvedValue(WORDS)
    render(<EncryptionPhrasePanel />)
    fireEvent.click(button(/show my phrase/i))
    expect(h.read).not.toHaveBeenCalled()
    fireEvent.click(button(/show with my passkey/i))
    expect(await screen.findByText('word27')).toBeInTheDocument()
    expect(screen.getByText(/other wallets\s+cannot open them/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /copy/i })).toBeNull()

    fireEvent.click(button(/i wrote it down/i))
    fireEvent.click(button(/show my phrase/i))
    expect(screen.queryByText('word27')).toBeNull()
  })

  it('does not show words that arrive after the page is gone', async () => {
    let answer
    h.read.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const { unmount } = render(<EncryptionPhrasePanel />)
    fireEvent.click(button(/show my phrase/i))
    fireEvent.click(button(/show with my passkey/i))
    unmount()
    answer(WORDS)
    await Promise.resolve()
    expect(document.body.textContent).not.toContain('word27')
  })

  it('shows our own reasons, and never the text of an unexpected error', async () => {
    h.restore.mockRejectedValueOnce(Object.assign(new Error('Check word 4'), { name: 'RecoveryPhraseError' }))
    openRestore('my secret words')
    expect(await screen.findByRole('alert')).toHaveTextContent('Check word 4')
    h.restore.mockRejectedValueOnce(new Error('boom: my secret words'))
    fireEvent.click(button(/restore with my passkey/i))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/that did not work/i))
    expect(screen.getByRole('alert')).not.toHaveTextContent(/secret/)
  })

  it('says a different key stays in use, and clears what was typed', async () => {
    h.restore.mockResolvedValue('held')
    openRestore('some words')
    expect(await screen.findByRole('status')).toHaveTextContent(/already uses a different encryption key/i)
    fireEvent.click(button(/^done$/i))
    fireEvent.click(button(/restore from a phrase/i))
    expect(screen.getByLabelText(/your 28 words/i)).toHaveValue('')
  })

  it('reloads after a key becomes active, so nothing keeps an older one', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { ...window.location, reload })
    h.restore.mockResolvedValue('active')
    openRestore('some words')
    fireEvent.click(await screen.findByRole('button', { name: /finish and reload/i }))
    expect(reload).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })
})
