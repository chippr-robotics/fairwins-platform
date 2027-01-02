/**
 * B-040 on screen: what a member is told about a key their passkey makes, with the real key store and
 * derivation. Only the passkey, the chain reads and the backup are stood in for.
 */
import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest'
import { act, render, screen, fireEvent, within, waitFor } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { bytesToHex } from 'viem'
import { readFileSync } from 'node:fs'

const h = vi.hoisted(() => ({ backup: false, wallet: {}, account: {}, getAssertion: vi.fn(), readContract: vi.fn(), showNotification: vi.fn(), notification: null }))
vi.mock('../../hooks/useWalletManagement', () => ({ useWallet: () => h.wallet }))
vi.mock('../../hooks/usePasskeyAccount', () => ({ usePasskeyAccount: () => h.account }))
vi.mock('../../hooks/useUI', async (original) => ({ ...(await original()), useNotification: () => ({ notification: h.notification, showNotification: h.showNotification }) }))
vi.mock('../../lib/passkey/credentials', async (original) => ({ ...(await original()), getAssertion: h.getAssertion }))
vi.mock('../../lib/chains/readContract', async (original) => ({ ...(await original()), readContract: h.readContract }))
vi.mock('../../lib/backup/backupRegistry', async (original) => ({ ...(await original()), isBackupAvailable: () => h.backup }))

import ControllersPanel from '../../components/account/ControllersPanel'
import EncryptionPhrasePanel from '../../components/account/EncryptionPhrasePanel'
import PasskeyKeyNotice from '../../components/account/PasskeyKeyNotice'
import PasskeyKeyQuestion from '../../components/account/PasskeyKeyQuestion'
import { writeSession } from '../../connectors/passkey'
import { rememberCredential, upsertCredential } from '../../lib/passkey/credentials'
import { resolveMasterSeed } from '../../lib/passkey/encryption'
import { markNewAccount } from '../../lib/passkey/newAccount'
import { restoreMasterSeed, seedFromPrfOutput, unwrapMasterSeed } from '../../lib/passkey/prfKeys'
import { seedId } from '../../lib/passkey/seedId'
import { PASSKEY_KINDS } from '../../lib/passkey/userHandle'
import { deriveKeyPairFromSeed } from '../../utils/crypto/envelopeEncryption'
import { fakePasskey } from '../fixtures/fakePasskey'

const OTHER = new Uint8Array(32).fill(9)
const button = (name) => screen.getByRole('button', { name })
let passkey
let at
let own
const name = (seed) => `Key ${seedId(seed).slice(0, 4)} ${seedId(seed).slice(4, 8)}`
const published = (seed) => h.readContract.mockResolvedValue(seed ? bytesToHex(deriveKeyPairFromSeed(seed).publicKey) : '0x')

async function signIn(kind, options) {
  passkey = fakePasskey({ kind, ...options })
  at = { account: passkey.account, credentialId: passkey.credentialId }
  own = await seedFromPrfOutput(Uint8Array.from(passkey.prf))
  h.getAssertion.mockImplementation(passkey.getAssertion)
  h.wallet = { address: passkey.account, account: passkey.account, loginMethod: 'passkey', provider: {}, sendCalls: vi.fn(async () => ({ state: 'included' })) }
  rememberCredential({ credentialId: passkey.credentialId, address: passkey.account, publicKey: passkey.publicKey, userId: passkey.userId, prfCapable: true })
  writeSession({ address: passkey.account, credentialId: passkey.credentialId, chainId: 137, loginMethod: 'passkey' })
}

beforeEach(async () => {
  localStorage.clear()
  sessionStorage.clear()
  vi.clearAllMocks()
  h.notification = null
  published(null)
  await signIn(PASSKEY_KINDS.FIRST)
})

describe('Encryption key phrase', () => {
  const MAKES = /your passkey makes it, on any device where the passkey syncs/i
  const STAYS = /saved only in the browser or app where it was set up/i

  it('says the passkey makes the key, and names the one in use', async () => {
    markNewAccount(at.account, at.credentialId)
    await resolveMasterSeed(at)
    render(<EncryptionPhrasePanel />)
    expect(screen.getByText(MAKES)).toHaveTextContent(/removing the passkey from your account does not undo that/i)
    expect(screen.queryByText(STAYS)).toBeNull()
    expect(screen.getByText(new RegExp(`in use here: ${name(own)}`, 'i'))).toBeInTheDocument()
  })

  it('does not say so of a key it did not make', async () => {
    await restoreMasterSeed({ ...at, seed: OTHER })
    render(<EncryptionPhrasePanel />)
    expect(screen.getByText(STAYS)).toBeInTheDocument()
    expect(screen.queryByText(MAKES)).toBeNull()
    // Whoever has the passkey still has the key it makes.
    expect(screen.getByText(/your passkey also makes a key by itself/i)).toHaveTextContent(/removing the passkey from your account does not undo that/i)
  })

  it('does not say so of a key it cannot name, when it does not know its own yet either', async () => {
    await restoreMasterSeed({ ...at, seed: OTHER })
    const BLOBS = 'fairwins.passkey.wrappedSeeds.v1'
    const all = JSON.parse(localStorage.getItem(BLOBS))
    for (const copy of Object.values(all)) delete copy.seedId // as an earlier version saved it
    localStorage.setItem(BLOBS, JSON.stringify(all))
    upsertCredential({ credentialId: at.credentialId, keyId: null })
    render(<EncryptionPhrasePanel />)
    expect(screen.getByText(STAYS)).toBeInTheDocument()
    expect(screen.queryByText(MAKES)).toBeNull()
  })

  it('says it also before the first use, when there is no key here to name', () => {
    render(<EncryptionPhrasePanel />)
    expect(screen.getByText(MAKES)).toBeInTheDocument()
    expect(screen.queryByText(STAYS)).toBeNull()
    expect(screen.queryByText(/in use here:/i)).toBeNull()
  })

  it('knows its own key also when the phrase brought it here', async () => {
    await restoreMasterSeed({ ...at, seed: own })
    render(<EncryptionPhrasePanel />)
    expect(screen.getByText(MAKES)).toBeInTheDocument()
  })

  it.each([[undefined], [PASSKEY_KINDS.ADDED]])('keeps the old text for a passkey of kind %s', async (kind) => {
    await signIn(kind)
    render(<EncryptionPhrasePanel />)
    expect(screen.getByText(STAYS)).toBeInTheDocument()
  })

  it.each([[undefined], [PASSKEY_KINDS.FIRST]])('a saved key nobody named is not called the one a passkey (kind %s) makes', async (kind) => {
    await signIn(kind)
    localStorage.setItem(
      'fairwins.passkey.heldSeeds.v1',
      JSON.stringify({ [`${at.account.toLowerCase()}:${at.credentialId}`]: [{ v: 1, iv: 'AAAA', ct: 'AAAA', seedId: null }] })
    )
    render(<EncryptionPhrasePanel />)
    expect(screen.queryByText(/from the one your passkey makes/i)).toBeNull()
  })

  it('a refused key can be compared and used, and the text does not speak of one in use', async () => {
    published(OTHER)
    await expect(resolveMasterSeed(at)).rejects.toMatchObject({ code: 'passkey-key-differs' })
    render(<EncryptionPhrasePanel />)
    expect(screen.getByText(/no key is in use here yet/i)).toBeInTheDocument()
    expect(screen.queryByText(MAKES)).toBeNull()
    expect(screen.getByText(/this browser has none in use\. your account may use a different key/i)).toBeInTheDocument()
    expect(screen.getByText(/your passkey also makes a key by itself/i)).toHaveTextContent(name(own))
    fireEvent.click(button(`Switch to ${name(own)}`))
    expect(screen.queryByText(/instead of the key in use/i)).toBeNull()
    expect(screen.queryByText(/have not written down the key in use/i)).toBeNull()
    fireEvent.click(button('Check it with my passkey'))
    await screen.findByText(/nothing has changed yet/i)
    expect(screen.getAllByText(/^it is not the encryption key registered on/i).length).toBeGreaterThan(0)
    expect(screen.getByText(/^your other devices do not learn of it/i)).toBeInTheDocument()
    fireEvent.click(button('Switch this browser only'))
    await screen.findByText(/this browser now uses/i)
    expect(await unwrapMasterSeed(at)).toEqual(own)
  })
})

describe('Devices & controllers', () => {
  const show = (controllers, deps = {}) => {
    h.account = { isPasskeySession: true, deployed: true, controllers, controllerCount: controllers.length, refresh: vi.fn() }
    render(<ControllersPanel deps={deps} />)
    fireEvent.click(button(/devices & controllers/i))
  }
  const firstRow = () => ({ index: 0n, kind: 'passkey', label: 'First', ownerBytes: passkey.ownerBytes, credentialId: passkey.credentialId })
  const otherRow = { index: 1n, kind: 'passkey', label: 'Other', ownerBytes: `0x${'2'.repeat(128)}`, credentialId: null }
  const removal = (label) => {
    fireEvent.click(button(`Remove ${label}`))
    return screen.queryByTestId('removal-keeps-key')
  }

  it('says that removing the first passkey does not take the key back, and only for that one', () => {
    show([firstRow(), otherRow])
    expect(removal('First')).toHaveTextContent(/removing it does not take that key back.*unless you switched to another key, that is the wallet you use now/i)
    fireEvent.click(button('Keep it'))
    expect(removal('Other')).toBeNull()
  })

  it('knows the first passkey by its key when this browser has only the added one', async () => {
    const unknown = { ...firstRow(), credentialId: null }
    rememberCredential({ credentialId: 'cred-2', address: at.account, userId: fakePasskey({ kind: PASSKEY_KINDS.ADDED }).userId })
    writeSession({ address: at.account, credentialId: 'cred-2', chainId: 137, loginMethod: 'passkey' })
    show([unknown, otherRow])
    expect(removal('First')).toBeInTheDocument()
  })

  it.each([[PASSKEY_KINDS.FIRST, PASSKEY_KINDS.ADDED], [PASSKEY_KINDS.ADDED, PASSKEY_KINDS.ADDED], [undefined, undefined]])(
    'a passkey added in a session of kind %s gets kind %s',
    async (session, added) => {
      await signIn(session)
      const createCredential = vi.fn(async () => ({ credentialId: 'cred-new', publicKey: passkey.publicKey }))
      show([firstRow()], { createCredential })
      fireEvent.click(button('Add a passkey'))
      fireEvent.click(button('Create passkey'))
      await waitFor(() => expect(createCredential).toHaveBeenCalled())
      expect(createCredential.mock.calls[0][0].kind).toBe(added)
      await screen.findByText(added ? /keep your first passkey, which can/i : /keep the device that can/i)
    }
  )

  it('a passkey marked as the first is known by its own mark, whoever is signed in', async () => {
    rememberCredential({ credentialId: 'cred-2', address: at.account, userId: fakePasskey().userId })
    writeSession({ address: at.account, credentialId: 'cred-2', chainId: 137, loginMethod: 'passkey' })
    show([firstRow(), otherRow])
    expect(removal('First')).toBeInTheDocument()
  })

  it('says nothing new for any other account', async () => {
    await signIn(undefined)
    show([firstRow(), otherRow])
    expect(removal('First')).toBeNull()
  })
})

it('the question says what we do not know, what to do, and what a passkey gives away', async () => {
  h.backup = true
  onTestFinished(() => { h.backup = false })
  const onUse = vi.fn()
  const onClose = vi.fn()
  const { baseElement } = render(<PasskeyKeyQuestion open onClose={onClose} onUse={onUse} />)
  const sheet = within(screen.getByRole('dialog', { name: 'Use the key your passkey makes?' }))
  for (const said of [/no registered key and no backup/i, /switched to another key/i, /anyone who has this passkey/i, /does not undo that/i]) {
    expect(sheet.getByText(said)).toBeInTheDocument()
  }
  fireEvent.click(sheet.getByRole('button', { name: /i use another key/i }))
  expect([onClose.mock.calls.length, onUse.mock.calls.length]).toEqual([1, 0])
  fireEvent.click(sheet.getByRole('button', { name: /use my passkey’s key/i }))
  expect(onUse).toHaveBeenCalledTimes(1)
  expect((await axe(baseElement)).violations).toEqual([])
})

it('a browser that starts using the key because a published one fits tells the member', async () => {
  render(<PasskeyKeyNotice />)
  published(own)
  await act(() => resolveMasterSeed(at))
  expect(h.showNotification).toHaveBeenCalledWith(expect.stringContaining(name(own)), 'info', 0)
  expect(h.showNotification.mock.calls[0][0]).toMatch(/if you switched to another key on a different device and did not register it, restore that one/i)
})

it('the notice comes back after another message, and goes for good when the member closes it', async () => {
  published(own)
  const { rerender } = render(<PasskeyKeyNotice />)
  const screenShows = (message) => {
    h.notification = message && { message }
    rerender(<PasskeyKeyNotice />)
  }
  screenShows('Copied')
  await act(() => resolveMasterSeed(at))
  expect(h.showNotification).not.toHaveBeenCalled() // it waits, and replaces nothing
  screenShows(null)
  expect(h.showNotification).toHaveBeenCalledTimes(1)
  const [text] = h.showNotification.mock.calls[0]
  screenShows(text)
  screenShows('Copied') // replaced, not closed
  screenShows(null)
  expect(h.showNotification).toHaveBeenCalledTimes(2)
  screenShows(text)
  screenShows(null) // closed
  screenShows('Copied')
  screenShows(null)
  expect(h.showNotification).toHaveBeenCalledTimes(2)
})

it('the app mounts the notice', () => {
  expect(readFileSync('src/App.jsx', 'utf8')).toMatch(/^\s*<PasskeyKeyNotice \/>$/m)
})

// Two accounts: one that was told about is not told again on the same page.
it.each([[PASSKEY_KINDS.FIRST, 7], [undefined, 8]])('opening a key here when another one is registered tells the member (kind %s)', async (kind, secret) => {
  await signIn(kind, { secret })
  await restoreMasterSeed({ ...at, seed: own })
  published(OTHER)
  render(<PasskeyKeyNotice />)
  expect(await resolveMasterSeed(at)).toEqual(own)
  await waitFor(() => expect(h.showNotification).toHaveBeenCalled())
  const [text, type, duration] = h.showNotification.mock.calls[0]
  expect(text).toMatch(/another encryption key is registered for your account on/i)
  expect(text).toContain(`still uses ${name(own)}`)
  expect([type, duration]).toEqual(['warning', 0])
})
