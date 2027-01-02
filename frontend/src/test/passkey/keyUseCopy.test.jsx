/**
 * B-123: the four encryption-key screens name only what this build offers. Every state that says what a
 * key opens is drawn here, and its text read whole. The fixture was recorded from these screens before
 * the change, so "everything is offered" is compared with what members read until then, byte for byte.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, render, screen, fireEvent, within } from '@testing-library/react'
import recorded from '../fixtures/keyUseCopy.json'

const h = vi.hoisted(() => ({
  uses: { bitcoin: true, backup: true, wagers: true },
  wallet: {}, account: {}, kind: null, keys: null, makes: null, prf: 'available',
  read: vi.fn(), check: vi.fn(), restore: vi.fn(), prepare: vi.fn(), register: vi.fn(), apply: vi.fn(),
  status: vi.fn(), plan: vi.fn(), unwrap: vi.fn(), showNotification: vi.fn(), told: {},
}))
const { over } = vi.hoisted(() => ({ over: (names) => async (original) => ({ ...(await original()), ...names }) }))
vi.mock('../../hooks/useWalletManagement', () => ({ useWallet: () => h.wallet }))
vi.mock('../../hooks/usePasskeyAccount', () => ({ usePasskeyAccount: () => h.account }))
vi.mock('../../hooks/useUI', async (original) => ({ ...(await original()), useNotification: () => ({ notification: null, showNotification: h.showNotification }) }))
vi.mock('../../config/tenant', async (original) => {
  const actual = await original()
  return { ...actual, isFeatureEnabled: (id) => (id in h.uses ? h.uses[id] : actual.isFeatureEnabled(id)) }
})
vi.mock('../../lib/backup/backupRegistry', async (original) => ({ ...(await original()), isBackupAvailable: () => h.uses.backup }))
vi.mock('../../lib/passkey/encryption', (original) => over({ readSeedPhrase: h.read, checkSeedPhrase: h.check, restoreSeedPhrase: h.restore })(original))
vi.mock('../../lib/passkey/keySwitch', () => ({ prepareKeySwitch: h.prepare, registerThenSwitch: h.register, applyKeySwitch: h.apply }))
vi.mock('../../lib/passkey/keyRegistration', (original) => over({
  registeredKeyStatus: h.status, planRegistration: h.plan, onOtherKeyRegistered: (tell) => { h.told.other = tell; return () => {} },
})(original))
vi.mock('../../lib/passkey/passkeyKeyEvents', (original) => over({ onPasskeyKeyUsed: (tell) => { h.told.made = tell; return () => {} } })(original))
vi.mock('../../lib/passkey/prfKeys', (original) => over({ listSavedKeys: () => h.keys, unwrapMasterSeed: h.unwrap, holdsOnlyCopy: () => true })(original))
vi.mock('../../lib/passkey/passkeyKey', (original) => over({ passkeyKeyName: () => h.makes, accountKeyIsPasskeys: () => h.kind != null })(original))
vi.mock('../../lib/passkey/credentials', (original) => over({
  passkeyKind: () => h.kind, rememberCredential: () => {}, createCredential: async () => ({ credentialId: 'new', publicKey: { x: `0x${'1'.repeat(64)}`, y: `0x${'2'.repeat(64)}` } }),
})(original))
vi.mock('../../lib/passkey/sessionCredential', () => ({ sessionCredential: () => ({ credentialId: 'c', prfCapable: true }) }))
vi.mock('../../lib/chains/readContract', (original) => over({ readContract: async () => true })(original))
vi.mock('../../lib/native/runtime', async (original) => {
  const actual = await original()
  return { ...actual, nativeCapability: (name) => (h.prf === 'available' ? { state: 'available' } : actual.nativeCapability(name)) }
})

import ControllersPanel from '../../components/account/ControllersPanel'
import EncryptionPhrasePanel from '../../components/account/EncryptionPhrasePanel'
import PasskeyKeyNotice from '../../components/account/PasskeyKeyNotice'
import RecoverAccountPanel from '../../components/account/RecoverAccountPanel'
import { EncryptionUnavailable } from '../../lib/passkey/prfKeys'
import { __resetRuntimeForTests } from '../../lib/native/runtime'

const ACCOUNT = '0x' + 'a'.repeat(40)
const ONE = 'a1b2c3d4e5f6'
const TWO = '11223344aabb'
const press = async (name) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }
const shown = () => document.body.textContent
const phrase = async () => { await act(async () => { render(<EncryptionPhrasePanel />) }) }
const registered = (state, network = 'Polygon', chainId = 137) => ({ kind: 'registered-key', network, state, chainId })
const inUse = { inUse: { seedId: ONE, ref: 'one' }, saved: [] }
const both = { inUse: { seedId: ONE, ref: 'one' }, saved: [{ seedId: TWO, ref: 'two' }] }
const target = { chainId: 137, network: 'Polygon', published: '0x', sponsored: true, symbol: 'POL' }
const needed = { state: 'needed', targets: [target], reasons: [], left: ['Base'] }
const prepared = (registration) => ({
  plan: { keep: { seedId: ONE } }, registration, currentUnopened: false,
  chosen: { seedId: TWO, checks: [registered('differs', 'Base')] }, current: { seedId: ONE, checks: [registered('match')] },
})
const switching = async (registration) => {
  h.keys = both
  h.prepare.mockResolvedValue(prepared(registration))
  await phrase()
  await press(/^Switch to Key/)
  await press(/check both with my passkey/i)
}
const passkey = (i) => ({ index: BigInt(i), ownerBytes: '0x' + `${i}`.repeat(128), kind: 'passkey', label: `Key ${i}`, credentialId: `cred-${i}`, isThisDevice: false })
const addPasskey = async () => {
  render(<ControllersPanel deps={{}} />)
  await press('Add a passkey')
  await press('Create passkey')
}

const STATES = {
  'phrase: the passkey makes the key': async () => { h.kind = 1; h.makes = ONE; h.keys = inUse; await phrase() },
  'phrase: the key it makes was set aside': async () => { h.kind = 1; h.makes = TWO; h.keys = { inUse: null, saved: [{ seedId: TWO, ref: 'two' }] }; await phrase() },
  'phrase: another key is in use than the one it makes': async () => { h.kind = 1; h.makes = TWO; h.keys = both; await phrase() },
  'phrase: the key stays in this browser': async () => { h.keys = inUse; await phrase() },
  'phrase: showing it': async () => { await phrase(); await press('Show my phrase') },
  'phrase: no key here to show': async () => {
    const actual = await vi.importActual('../../lib/passkey/encryption')
    h.read.mockImplementation(() => actual.resolveMasterSeed({
      account: ACCOUNT, credentialId: 'c',
      deps: { store: { get: () => null, listCredentials: () => [] }, findSeedEvidence: async () => 'not-found', isNewAccount: () => false, storage: { getItem: () => JSON.stringify([{ credentialId: 'c', userId: 'AA' }]), setItem() {} } },
    }))
    await phrase(); await press('Show my phrase'); await press('Show with my passkey')
  },
  'phrase: restoring one of two': async () => {
    h.check.mockResolvedValue([registered('differs')])
    h.restore.mockResolvedValue({ outcome: 'active', otherKey: true, keptUnopened: true })
    await phrase(); await press('Restore from a phrase')
    fireEvent.change(screen.getByLabelText(/your 28 words/i), { target: { value: 'words' } })
    await press('Check these words')
    const review = shown()
    await press('Restore it anyway')
    return review + shown()
  },
  'phrase: a switch that is registered, and done': async () => {
    h.register.mockImplementation(async ({ onRegistered }) => { onRegistered(137); return { switched: true } })
    await switching(needed)
    const review = shown()
    await press(/^Register on Polygon and switch$/)
    return review + shown()
  },
  'phrase: a switch that cannot be registered': async () => {
    h.apply.mockResolvedValue()
    await switching({ state: 'unavailable', targets: [], reasons: ['No network.'], left: [] })
    const review = shown()
    await press('Switch this browser only')
    return review + shown()
  },
  'phrase: a registration with no known outcome': async () => {
    h.register.mockRejectedValue(Object.assign(new Error('We do not know.'), { name: 'KeyRegistrationError', code: 'unsettled' }))
    h.apply.mockResolvedValue()
    await switching(needed)
    await press(/^Register on Polygon and switch$/)
    const review = shown()
    await press('Switch this browser only')
    return review + shown()
  },
  'phrase: another key is registered': async () => {
    h.keys = both
    h.status.mockResolvedValue({ checks: [{ ...registered('differs'), seedId: TWO }], sent: [], publicKey: '0x01' })
    h.plan.mockResolvedValue(needed)
    await phrase(); await press(/^Register Key/)
  },
  'phrase: no key is registered': async () => {
    h.keys = both
    h.status.mockResolvedValue({ checks: [registered('none')], sent: [], publicKey: '0x01' })
    await phrase()
  },
  'phrase: in a build that cannot ask a passkey': async () => { h.prf = 'missing'; await phrase() },
  'phrase: in the iPhone app': async () => { h.prf = 'missing'; vi.stubGlobal('webkit', { messageHandlers: { bridge: {} } }); __resetRuntimeForTests(); await phrase() },
  'controllers: a passkey with no copy of the key': async () => { await addPasskey() },
  'controllers: the same, where the first passkey makes it': async () => { h.kind = 2; await addPasskey() },
  'controllers: removing one': async () => { h.kind = 1; render(<ControllersPanel deps={{}} />); await press('Remove Key 1') },
  'recover: done': async () => {
    h.wallet = { address: '0x' + 'e'.repeat(40), loginMethod: 'injected', isConnected: true, chainId: 137, provider: {}, signer: { sendTransaction: async () => ({ wait: async () => ({ status: 1 }) }) } }
    await act(async () => { render(<RecoverAccountPanel deps={{ detectCapability: async () => ({ available: true }) }} />) })
    await press('Recover an account'); await press('Get started')
    await act(async () => { fireEvent.change(screen.getByLabelText('Passkey account address'), { target: { value: ACCOUNT } }) })
    await press('Verify ownership'); await press(/Create & authorize/)
    return within(screen.getByRole('dialog')).getByText(/^The new passkey does not bring/).parentElement.textContent
  },
  'notice: this browser uses the key the passkey makes': async () => { render(<PasskeyKeyNotice />); act(() => h.told.made({ seedId: ONE })); return h.showNotification.mock.lastCall[0] },
  'notice: another key is registered': async () => { render(<PasskeyKeyNotice />); act(() => h.told.other({ seedId: ONE, networks: ['Polygon'] })); return h.showNotification.mock.lastCall[0] },
}

beforeEach(() => {
  // No gateway, whatever this shell sets: the feature alone then decides whether Bitcoin is named.
  vi.stubEnv('VITE_BITCOIN_GATEWAY_URL', '')
  vi.stubEnv('VITE_RELAYER_URL', '')
  localStorage.clear()
  for (const fn of Object.values(h)) if (vi.isMockFunction(fn)) fn.mockReset()
  Object.assign(h, {
    uses: { bitcoin: true, backup: true, wagers: true }, kind: null, makes: null, prf: 'available', keys: { inUse: null, saved: [] }, told: {},
    wallet: { address: ACCOUNT, loginMethod: 'passkey', provider: {}, isConnected: true, chainId: 137, sendCalls: async () => ({ state: 'included' }) },
    account: { isPasskeySession: true, deployed: true, controllers: [passkey(0), passkey(1)], controllerCount: 2, refresh: async () => {}, error: null },
  })
  h.status.mockResolvedValue(null)
  h.unwrap.mockRejectedValue(new EncryptionUnavailable('no copy'))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); __resetRuntimeForTests() })

const textOf = async (state) => (await STATES[state]()) ?? shown()

describe('where everything is offered', () => {
  it('is the whole list of recorded states', () => expect(Object.keys(recorded)).toEqual(Object.keys(STATES)))
  it.each(Object.keys(STATES))('reads as it always has: %s', async (state) => {
    expect(await textOf(state)).toBe(recorded[state])
  })
})

// The wallet works wherever a gateway is configured. Leaving it out there would hide who can open it.
describe.each(['VITE_BITCOIN_GATEWAY_URL', 'VITE_RELAYER_URL'])('without the Bitcoin feature, but with %s set', (variable) => {
  it.each(Object.keys(STATES))('reads as where everything is offered: %s', async (state) => {
    h.uses = { ...h.uses, bitcoin: false }
    vi.stubEnv(variable, 'https://gateway.example')
    expect(await textOf(state)).toBe(recorded[state])
  })
})

const NAMES = { bitcoin: /bitcoin/i, backup: /back(ed )?up/i, wagers: /wager|private terms/i }
const COMBINATIONS = [0, 1, 2, 3, 4, 5, 6].map((n) => ({ bitcoin: Boolean(n & 4), backup: Boolean(n & 2), wagers: Boolean(n & 1) }))

/** What each of these screens must go on saying, whatever the build offers. */
const KEEPS_SAYING = {
  'phrase: the passkey makes the key': [/Your encryption key opens your \S/, /Anyone who has the passkey can open (it|them) too, and removing the passkey from your account does not undo that/],
  'phrase: the key it makes was set aside': [/Anyone who has the passkey can open .*data locked with .*, and removing the passkey from your account does not undo that/],
  'phrase: the key stays in this browser': [/saved only in the browser or app where it was set up/],
  'phrase: showing it': [/Anyone with these words .*encrypted data/, /We never ask you for them/],
  'phrase: no key here to show': [/before, restore your key/],
  'phrase: restoring one of two': [/this browser uses it for \S.*, unless it already uses another\. What the other key locked stays locked/],
  'phrase: a switch that is registered, and done': [/What changes in this browser:\S/, /ask for your passkey again/, /Anyone can see the public part of this key/, /does not show your .*data/],
  'phrase: a switch that cannot be registered': [/They may still (open|use) the earlier key.*, without a warning/, /They may still (open|use) the earlier key[^,]*\. When it can be registered/],
  'phrase: a registration with no known outcome': [/may then still (open|use) the earlier key/, /Until it is, your other devices may still (open|use) the earlier key/],
  'phrase: no key is registered': [/They may (open|use) another key/],
  'controllers: a passkey with no copy of the key': [/does not hold your encryption key, so it cannot open your \S.*\. Keep the device that can/],
  'controllers: removing one': [/you may lose access to your \S.* for good\. First sign in with it and write the key down/, /removing it does not take that key back\. Anyone who has the passkey can still open .*data locked/],
  'recover: done': [/does not bring your encryption key\. To open your \S.*, restore that key from its phrase/],
  'notice: another key is registered': [/may not (be the one|open what you locked)/],
}

describe.each(COMBINATIONS)('with bitcoin $bitcoin, backup $backup, wagers $wagers', (uses) => {
  it.each(Object.keys(STATES))('%s', async (state) => {
    h.uses = uses
    const text = await textOf(state)
    for (const [use, name] of Object.entries(NAMES)) if (!uses[use]) expect(text).not.toMatch(name)
    for (const meaning of KEEPS_SAYING[state] ?? []) expect(text).toMatch(meaning)
    expect(text).not.toMatch(/undefined|\bfalse\b|\bnull\b| [,.]| {2}|\.\.|, (and|or)\b(?= \.)/)
    // A build that offers a use still names it wherever the full text does.
    if (state.startsWith('phrase:')) for (const [use, name] of Object.entries(NAMES)) if (uses[use]) expect(text).toMatch(name)
  })
})
