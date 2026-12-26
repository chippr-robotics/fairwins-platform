/**
 * Spec 102: the iOS plugin has no PRF, so no passkey can open an encryption key in that app. Every
 * place that offers to must say so before the member acts, and nothing may start a passkey prompt.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

const h = vi.hoisted(() => ({ wallet: {} }))
vi.mock('../../hooks/useWalletManagement', () => ({ useWallet: () => h.wallet }))
vi.mock('../../hooks/useConnectorAvailability', () => ({
  useConnectorAvailability: () => ({ isChecking: false, isAvailable: () => true, unavailableReason: () => undefined }),
}))
vi.mock('../../lib/backup/backupRegistry', async (original) => ({
  ...(await original()), isBackupAvailable: () => true, readPointer: async () => 'cid',
}))
vi.mock('../../hooks/useUI', async (original) => ({ ...(await original()), useNotification: () => ({ showNotification: () => {} }) }))

import BackupPanel from '../../components/account/BackupPanel'
import EncryptionPhrasePanel from '../../components/account/EncryptionPhrasePanel'
import ConnectModal from '../../components/wallet/ConnectModal'
import { __resetRuntimeForTests } from '../../lib/native/runtime'
import { rememberCredential } from '../../lib/passkey/credentials'
import { readSeedPhrase, resolveMasterSeed, restoreSeedPhrase } from '../../lib/passkey/encryption'
import { capability, initMasterSeed } from '../../lib/passkey/prfKeys'
import { encryptLegacySecretWithPasskey } from '../../lib/recovery/legacyKeys'

const ACCOUNT = '0x00000000000000000000000000000000000000AA'
const GAP = /iPhone and iPad app, a passkey cannot open Bitcoin or encrypted data yet/

function runOn(platform) {
  vi.unstubAllGlobals()
  if (platform === 'ios') vi.stubGlobal('webkit', { messageHandlers: { bridge: { postMessage() {} } } })
  __resetRuntimeForTests()
}

beforeEach(() => {
  localStorage.clear()
  h.wallet = {
    address: ACCOUNT, account: ACCOUNT, loginMethod: 'passkey', isConnected: true, chainId: 137,
    isConnectModalOpen: true, closeConnectModal() {}, connectWallet: vi.fn(), connectors: [],
  }
  rememberCredential({ credentialId: 'c', address: ACCOUNT, publicKey: { x: '0x1', y: '0x2' } })
})
afterEach(() => {
  runOn('web')
})

describe.each([['ios', true], ['web', false]])('on %s', (platform, gap) => {
  const offered = (name) => expect(screen.queryByRole('button', { name }) === null).toBe(gap)
  const said = () => expect(screen.queryAllByText(GAP)).toHaveLength(gap ? 1 : 0)

  it('Encryption key phrase', () => {
    runOn(platform)
    render(<EncryptionPhrasePanel />)
    said()
    offered('Show my phrase')
    offered('Restore from a phrase')
    expect(screen.queryByText(/this passkey cannot hold an encryption key/i)).toBeNull()
  })

  it('Data backup', async () => {
    runOn(platform)
    render(<BackupPanel defaultOpen />)
    // Removing a stored backup needs no key, so it stays.
    expect(await screen.findByRole('button', { name: 'Remove stored backup' })).toBeInTheDocument()
    said()
    offered('Back up my data')
    offered('Restore my data')
  })

  it('sign-up says it, and still offers the account', () => {
    runOn(platform)
    render(<ConnectModal />)
    said()
    fireEvent.click(screen.getByRole('button', { name: 'Create a new account' }))
    expect(h.wallet.connectWallet).toHaveBeenCalledTimes(1)
  })
})

it('says nothing to a wallet that is not a passkey: its key does not come from one', async () => {
  runOn('ios')
  h.wallet.loginMethod = 'injected'
  render(<BackupPanel defaultOpen />)
  expect(await screen.findByRole('button', { name: 'Back up my data' })).toBeInTheDocument()
  expect(screen.queryByText(GAP)).toBeNull()
})

it('refuses with the app’s reason before any prompt or question, whatever calls it', async () => {
  runOn('ios')
  const getAssertion = vi.fn()
  const findSeedEvidence = vi.fn()
  const at = { account: ACCOUNT, credentialId: 'c', deps: { getAssertion, findSeedEvidence } }
  const refusal = { name: 'EncryptionUnavailable', message: expect.stringMatching(GAP) }
  await expect(resolveMasterSeed(at)).rejects.toMatchObject(refusal)
  await expect(readSeedPhrase(at)).rejects.toMatchObject(refusal)
  await expect(restoreSeedPhrase({ ...at, phrase: 'x' })).rejects.toMatchObject(refusal)
  await expect(initMasterSeed(at)).rejects.toMatchObject(refusal)
  await expect(
    encryptLegacySecretWithPasskey({ secret: 's', kind: 'privateKey', address: ACCOUNT, credentialId: 'c', deps: { getAssertion } })
  ).rejects.toMatchObject(refusal)
  expect(getAssertion).not.toHaveBeenCalled()
  expect(findSeedEvidence).not.toHaveBeenCalled()
  expect(capability({ account: ACCOUNT, credentialId: 'c' })).toEqual({ state: 'unavailable', reason: expect.stringMatching(GAP) })
})
