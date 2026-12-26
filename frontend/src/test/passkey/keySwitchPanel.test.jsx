/**
 * B-042: the switch as a member makes it, with the real key store, crypto and checks. Only the
 * passkey prompt, the chain reads and the backup are stood in for.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react'
import { bytesToHex } from 'viem'

const h = vi.hoisted(() => ({
  wallet: {},
  getAssertion: vi.fn(),
  readContract: vi.fn(),
  sendCalls: vi.fn(),
  buildRegisterKeyCalls: vi.fn(),
  registerEncryptionKey: vi.fn(),
  getTxStatus: vi.fn(),
}))
vi.mock('../../hooks/useWalletManagement', () => ({ useWallet: () => h.wallet }))
vi.mock('../../lib/passkey/credentials', async (original) => ({ ...(await original()), getAssertion: h.getAssertion }))
vi.mock('../../lib/chains/readContract', async (original) => ({ ...(await original()), readContract: h.readContract }))
vi.mock('../../lib/backup/backupRegistry', async (original) => ({ ...(await original()), isBackupAvailable: () => true, readPointer: async () => null }))
vi.mock('../../lib/bitcoin/gatewayClient', () => ({ createBitcoinGatewayClient: () => ({ getTxStatus: h.getTxStatus }) }))
vi.mock('../../utils/keyRegistryService', async (original) => ({
  ...(await original()),
  buildRegisterKeyCalls: h.buildRegisterKeyCalls,
  registerEncryptionKey: h.registerEncryptionKey,
}))

import EncryptionPhrasePanel from '../../components/account/EncryptionPhrasePanel'
import { rememberCredential } from '../../lib/passkey/credentials'
import { heldSeedStore, restoreMasterSeed, unwrapMasterSeed } from '../../lib/passkey/prfKeys'
import { seedId } from '../../lib/passkey/seedId'
import { pendingSendStore } from '../../lib/bitcoin/pendingSends'
import { deriveKeyPairFromSeed } from '../../utils/crypto/envelopeEncryption'

const ACCOUNT = '0x00000000000000000000000000000000000000AA'
const at = { account: ACCOUNT, credentialId: 'c' }
const OLD = new Uint8Array(32).fill(1)
const NEW = new Uint8Array(32).fill(2)
const name = (seed) => `Key ${seedId(seed).slice(0, 4)} ${seedId(seed).slice(4, 8)}`
const button = (label) => screen.getByRole('button', { name: label })
const inUse = async () => Array.from(await unwrapMasterSeed(at))

beforeEach(async () => {
  localStorage.clear()
  sessionStorage.clear()
  for (const fn of Object.values(h)) fn.mockReset?.()
  h.getAssertion.mockImplementation(async () => ({ prfOutput: new Uint8Array(32).fill(5) }))
  h.readContract.mockResolvedValue(bytesToHex(deriveKeyPairFromSeed(OLD).publicKey)) // OLD is registered
  h.wallet = { address: ACCOUNT, account: ACCOUNT, loginMethod: 'passkey', sendCalls: h.sendCalls }
  rememberCredential({ credentialId: 'c', address: ACCOUNT, publicKey: { x: '0x1', y: '0x2' }, prfCapable: true })
  await restoreMasterSeed({ ...at, seed: OLD })
})

const openReview = async () => {
  fireEvent.click(button(`Switch to ${name(NEW)}`))
  fireEvent.click(button(/check both with my passkey/i))
  return screen.findByText(/nothing has changed yet/i)
}

describe('switching keys from Recovery', () => {
  it('offers nothing to a member with one key', () => {
    render(<EncryptionPhrasePanel />)
    expect(screen.queryByText(/keys saved in this browser/i)).toBeNull()
  })

  it('shows both checks and what changes, switches with one prompt, and never touches the registered key', async () => {
    await restoreMasterSeed({ ...at, seed: NEW })
    h.getAssertion.mockClear()
    render(<EncryptionPhrasePanel />)
    const list = screen.getByRole('list', { name: /keys saved in this browser/i })
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent(`${name(OLD)}In use`)

    expect(await openReview()).toHaveFocus()
    const now = within(screen.getByRole('region', { name: 'In use now' }))
    const then = within(screen.getByRole('region', { name: 'Switch to' }))
    expect(now.getAllByText(/^it is the encryption key registered on/i).length).toBeGreaterThan(0)
    expect(then.getAllByText(/^it is not the encryption key registered on/i).length).toBeGreaterThan(0)
    expect(now.getByText(/could not check it against your backup/i)).toBeInTheDocument()
    for (const topic of [/^bitcoin: /i, /^backup: /i, /^private terms and saved codes: /i]) {
      expect(screen.getByText(topic)).toBeInTheDocument()
    }
    expect(await inUse()).toEqual(Array.from(OLD))
    h.getAssertion.mockClear()

    fireEvent.click(button('Switch to this key'))
    const done = await screen.findByText(/this browser now uses/i)
    expect(done).toHaveFocus()
    expect(done).toHaveTextContent(name(NEW))
    expect(done).toHaveTextContent(/still saved here/i)
    expect(h.getAssertion).not.toHaveBeenCalled() // the one prompt was for the check
    fireEvent.click(button('Done'))
    expect(button(`Switch to ${name(OLD)}`)).toBeInTheDocument()
    expect(await inUse()).toEqual(Array.from(NEW))

    expect(h.sendCalls).not.toHaveBeenCalled()
    expect(h.buildRegisterKeyCalls).not.toHaveBeenCalled()
    expect(h.registerEncryptionKey).not.toHaveBeenCalled()
  })

  it('cancelling after the checks changes nothing', async () => {
    await restoreMasterSeed({ ...at, seed: NEW })
    render(<EncryptionPhrasePanel />)
    await openReview()
    const before = { ...localStorage }
    fireEvent.click(button('Cancel'))
    expect({ ...localStorage }).toEqual(before)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each([
    [{ ok: true, found: true, confirmed: false }, /^A Bitcoin send has not confirmed\. It can still go through\. You will not see it while the other key is in use; do not send it again\.$/],
    [{ ok: false, error: 'timeout' }, /^We could not check whether an earlier Bitcoin send has confirmed\. You will not see it.*do not send it again\.$/],
  ])('an unsettled Bitcoin send (%o) stops both steps until the member goes on', async (answer, text) => {
    await restoreMasterSeed({ ...at, seed: NEW })
    render(<EncryptionPhrasePanel />)
    await openReview()
    // First seen between the two steps.
    const txid = 'ab'.repeat(32)
    pendingSendStore().add(ACCOUNT, { networkId: 'bitcoin', txid })
    h.getTxStatus.mockResolvedValue(answer)
    fireEvent.click(button('Switch to this key'))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(text)
    expect(alert).toHaveFocus()
    expect(await inUse()).toEqual(Array.from(OLD))
    // Another one turns up while they read: consent to the first does not cover it.
    pendingSendStore().add(ACCOUNT, { networkId: 'bitcoin', txid: 'cd'.repeat(32) })
    fireEvent.click(button('Switch anyway'))
    await waitFor(() => expect(button('Switch anyway')).toBeEnabled())
    expect(await inUse()).toEqual(Array.from(OLD))
    fireEvent.click(button('Switch anyway'))
    expect(await screen.findByText(/this browser now uses/i)).toHaveTextContent(/do not send it again/i)
    expect(await inUse()).toEqual(Array.from(NEW))
    expect(pendingSendStore().list(ACCOUNT)).toHaveLength(2)
  })

  it.each([
    ['one is registered', () => bytesToHex(deriveKeyPairFromSeed(OLD).publicKey), /the key registered on .+ stays registered/i, /no key is registered/i],
    ['none is registered', () => '0x', /no key is registered for your account yet/i, /stays registered/i],
    ['nobody could tell', () => { throw new Error('rpc down') }, /we could not check .+ if a key is registered there, it stays/i, /no key is registered/i],
  ])('the review says what the checks found: %s', async (_, answer, says, not) => {
    await restoreMasterSeed({ ...at, seed: NEW })
    h.readContract.mockImplementation(async () => answer())
    render(<EncryptionPhrasePanel />)
    await openReview()
    const line = screen.getByText(/^what does not change/i)
    expect(line).toHaveTextContent(says)
    expect(line).not.toHaveTextContent(not)
  })

  it('saved keys without a name can be told apart, in the list and in the sheet', () => {
    for (const ct of ['a', 'b']) heldSeedStore().append(ACCOUNT, 'c', { v: 1, iv: 'x', ct, seedId: null })
    render(<EncryptionPhrasePanel />)
    expect(screen.getAllByRole('button', { name: /^switch to/i }).map((b) => b.getAttribute('aria-label'))).toEqual([
      'Switch to Unnamed key 1',
      'Switch to Unnamed key 2',
    ])
    fireEvent.click(button('Switch to Unnamed key 2'))
    expect(screen.getByRole('dialog')).toHaveTextContent('Unnamed key 2')
  })

  it('a pending Bitcoin send is the reason given, and there is no prompt', async () => {
    await restoreMasterSeed({ ...at, seed: NEW })
    pendingSendStore().add(ACCOUNT, { networkId: 'bitcoin', txid: 'ab'.repeat(32) })
    h.getTxStatus.mockResolvedValue({ ok: true, found: true, confirmed: false })
    h.getAssertion.mockClear()
    render(<EncryptionPhrasePanel />)
    fireEvent.click(button(`Switch to ${name(NEW)}`))
    fireEvent.click(button(/check both with my passkey/i))
    expect(await screen.findByRole('alert')).toHaveTextContent(/a bitcoin send has not confirmed/i)
    expect(h.getAssertion).not.toHaveBeenCalled()
  })

  it('says when the key in use cannot be opened, and that it is kept', async () => {
    await restoreMasterSeed({ ...at, seed: NEW })
    const BLOBS = 'fairwins.passkey.wrappedSeeds.v1'
    const all = JSON.parse(localStorage.getItem(BLOBS))
    for (const blob of Object.values(all)) blob.ct = btoa('damaged')
    localStorage.setItem(BLOBS, JSON.stringify(all))
    render(<EncryptionPhrasePanel />)
    await openReview()
    expect(screen.getByRole('region', { name: 'In use now' })).toHaveTextContent(/cannot open this key any more\. it is kept/i)
  })

  it('a list that cannot be read is not "one key"', () => {
    localStorage.setItem('fairwins.passkey.heldSeeds.v1', '{broken')
    render(<EncryptionPhrasePanel />)
    expect(screen.getByRole('note')).toHaveTextContent(/could not be read/i)
  })

  it('a switch in another tab updates the list', async () => {
    await restoreMasterSeed({ ...at, seed: NEW })
    render(<EncryptionPhrasePanel />)
    const [{ v, iv, ct }] = heldSeedStore().list(ACCOUNT, 'c')
    const BLOBS = 'fairwins.passkey.wrappedSeeds.v1'
    window.dispatchEvent(new StorageEvent('storage', { key: BLOBS })) // this tab has seen the first copy
    const [old] = Object.values(JSON.parse(localStorage.getItem(BLOBS)))
    heldSeedStore().append(ACCOUNT, 'c', old)
    localStorage.setItem(BLOBS, JSON.stringify({ [`${ACCOUNT.toLowerCase()}:c`]: { v, iv, ct, seedId: seedId(NEW) } }))
    window.dispatchEvent(new StorageEvent('storage', { key: BLOBS }))
    await waitFor(() => expect(screen.getAllByRole('listitem')[0]).toHaveTextContent(`${name(NEW)}In use`))
  })
})
