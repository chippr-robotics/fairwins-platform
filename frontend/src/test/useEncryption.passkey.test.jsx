/**
 * Spec 041 — app-wide passkey encrypt/decrypt surface.
 *
 * A passkey session has no ethers signer: encryption keys come from the WebAuthn
 * PRF master seed, and the on-chain KeyRegistry write goes through sendCalls. These
 * tests verify useEncryption drives that path — derive from PRF (no signMessage),
 * auto-register via sendCalls, and a full createEncrypted → decryptMetadata
 * round-trip — so encrypted wagers work identically to the EOA path.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createElement } from 'react'
import { renderHook, act } from '@testing-library/react'

import { deriveKeyPairFromSeed, deriveXWingKeyPairFromSeed } from '../utils/crypto/envelopeEncryption.js'

const ACCOUNT = '0x00000000000000000000000000000000000000aa'
const OPPONENT = '0x00000000000000000000000000000000000000bb'
const SEED = new Uint8Array(32).fill(7)

// The passkey account's deterministic keys (as ensurePasskeyEncryptionKeys would return).
const x = deriveKeyPairFromSeed(SEED)
const xw = deriveXWingKeyPairFromSeed(SEED)
const PASSKEY_KEYS = {
  publicKey: x.publicKey,
  privateKey: x.privateKey,
  xwingPublicKey: xw.publicKey,
  xwingSecretKey: xw.secretKey,
}

const sendCalls = vi.fn(async () => ({ route: 'userop', txHash: '0xregister' }))
const readProvider = { getNetwork: async () => ({ chainId: 137n }) }

vi.mock('../hooks/useWalletManagement', () => ({
  useWallet: () => ({
    account: ACCOUNT,
    isConnected: true,
    loginMethod: 'passkey',
    signer: null, // the whole point: no EOA signer
    sendCalls,
    chainId: wallet.chainId,
    provider: readProvider,
  }),
}))

// PRF derivation is exercised in its own suite; here we assert the wiring, so we
// stub it to return the deterministic keys above.
const ensurePasskeyEncryptionKeys = vi.fn(async () => PASSKEY_KEYS)
vi.mock('../lib/passkey/encryption.js', () => ({
  ensurePasskeyEncryptionKeys: (...a) => ensurePasskeyEncryptionKeys(...a),
}))
vi.mock('../connectors/passkey.js', () => ({
  readSession: () => ({ credentialId: 'cred-1' }),
}))
vi.mock('../utils/legalDocs.js', () => ({
  getCurrentDocument: () => ({ hash: null }),
}))

const buildRegisterKeyCalls = vi.fn(() => [{ target: '0xkeyRegistry', data: '0xdead', value: 0n }])
const wallet = { chainId: 137 }
const hasRegisteredKey = vi.fn(async () => false)
const lookupPublicKeyState = vi.fn(async () => ({ state: 'not-registered' }))
const registerEncryptionKey = vi.fn(async () => ({ hash: '0x1', status: 'success' }))
vi.mock('../utils/keyRegistryService.js', () => ({
  lookupPublicKey: vi.fn(async () => null),
  // Three-state lookup (issue #1286): the hook must be able to tell "no key" from "no answer".
  KEY_LOOKUP: { READ: 'read', NOT_REGISTERED: 'not-registered', UNREADABLE: 'unreadable' },
  lookupPublicKeyState: (...a) => lookupPublicKeyState(...a),
  hasRegisteredKey: (...a) => hasRegisteredKey(...a),
  ensureKeyRegistered: vi.fn(async () => false),
  registerEncryptionKey: (...a) => registerEncryptionKey(...a),
  buildRegisterKeyCalls: (...a) => buildRegisterKeyCalls(...a),
  clearKeyCache: vi.fn(),
}))

const mayRegisterUnasked = vi.fn(async () => ({ ok: true }))
vi.mock('../lib/passkey/seedChecks.js', () => ({ mayRegisterUnasked: (...a) => mayRegisterUnasked(...a) }))
const newAccount = { fresh: false }
vi.mock('../lib/passkey/newAccount.js', () => ({ isNewAccount: () => newAccount.fresh }))

import { useEncryption } from '../hooks/useEncryption'
import { UIContext } from '../contexts/UIContext.js'
import { announceSavedKeysChange, announceSeedChange } from '../lib/passkey/seedChange'
import { getRecipients } from '../utils/crypto/envelopeEncryption.js'

const metadata = { name: 'Private passkey wager', description: 'Heads or tails for 10 USDC' }

describe('useEncryption — passkey encrypt/decrypt surface', () => {
  beforeEach(() => {
    sendCalls.mockClear()
    ensurePasskeyEncryptionKeys.mockClear()
    buildRegisterKeyCalls.mockClear()
    hasRegisteredKey.mockClear()
    hasRegisteredKey.mockResolvedValue(false)
    lookupPublicKeyState.mockReset().mockResolvedValue({ state: 'not-registered' })
    mayRegisterUnasked.mockReset().mockResolvedValue({ ok: true })
    newAccount.fresh = false
  })

  it('registerKeyNow awaits the on-chain register and surfaces failures', async () => {
    const { result } = renderHook(() => useEncryption())
    let out
    await act(async () => {
      out = await result.current.registerKeyNow()
    })
    // It never asks for a new seed by itself (B-038).
    expect(ensurePasskeyEncryptionKeys).toHaveBeenCalledWith({ account: ACCOUNT, credentialId: 'cred-1', create: false })
    expect(buildRegisterKeyCalls).toHaveBeenCalledWith(PASSKEY_KEYS.publicKey, 137, null)
    expect(out).toMatchObject({ alreadyRegistered: false })

    sendCalls.mockRejectedValueOnce(new Error('paymaster unavailable'))
    await act(async () => {
      await expect(result.current.registerKeyNow()).rejects.toThrow(/paymaster unavailable/i)
    })
    sendCalls.mockResolvedValueOnce({ state: 'failed', reason: 'execution reverted' })
    await act(async () => {
      await expect(result.current.registerKeyNow()).rejects.toThrow(/execution reverted/i)
    })
  })

  it('registerKeyNow asks for a first seed only when the member confirmed it', async () => {
    const { result } = renderHook(() => useEncryption())
    await act(async () => {
      await result.current.registerKeyNow({ createSeed: true })
    })
    expect(ensurePasskeyEncryptionKeys).toHaveBeenCalledWith(expect.objectContaining({ create: true }))
  })

  it('a registry that cannot be read is never overwritten', async () => {
    lookupPublicKeyState.mockResolvedValue({ state: 'unreadable', reason: 'rpc down' })
    const { result } = renderHook(() => useEncryption())
    await act(async () => {
      await expect(result.current.registerKeyNow({ createSeed: true })).rejects.toThrow(/could not check/i)
      expect(ensurePasskeyEncryptionKeys).not.toHaveBeenCalled() // and no key was made
      await result.current.initializeKeys() // the background auto-register, too
    })
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(sendCalls).not.toHaveBeenCalled()
  })

  it('on a network with no key registry it names one to switch to, and makes no key', async () => {
    wallet.chainId = 8453
    try {
      const { result } = renderHook(() => useEncryption())
      await act(async () => {
        await expect(result.current.registerKeyNow({ createSeed: true })).rejects.toThrow(/Switch to \w+/)
      })
      expect(ensurePasskeyEncryptionKeys).not.toHaveBeenCalled()
    } finally {
      wallet.chainId = 137
    }
  })

  it('a different published key is reported, not replaced; the same one is already registered', async () => {
    const { result } = renderHook(() => useEncryption())
    lookupPublicKeyState.mockResolvedValue({ state: 'read', publicKey: new Uint8Array(32).fill(1) })
    await act(async () => {
      await expect(result.current.registerKeyNow()).rejects.toThrow(/different encryption key/i)
    })
    lookupPublicKeyState.mockResolvedValue({ state: 'read', publicKey: PASSKEY_KEYS.publicKey })
    await act(async () => {
      expect(await result.current.registerKeyNow()).toMatchObject({ alreadyRegistered: true })
    })
    expect(sendCalls).not.toHaveBeenCalled()
  })

  it('derives encryption keys from the PRF seed — no signer, no signMessage', async () => {
    const { result } = renderHook(() => useEncryption())
    let init
    await act(async () => {
      init = await result.current.ensureInitialized()
    })
    expect(ensurePasskeyEncryptionKeys).toHaveBeenCalledTimes(1)
    expect(Array.from(init.publicKey)).toEqual(Array.from(PASSKEY_KEYS.publicKey))
    expect(result.current.isInitialized).toBe(true)
  })

  it('auto-registers the X25519 key on-chain through sendCalls (not a signer write)', async () => {
    const { result } = renderHook(() => useEncryption())
    await act(async () => {
      await result.current.initializeKeys()
    })
    await vi.waitFor(() => expect(sendCalls).toHaveBeenCalledTimes(1))
    expect(buildRegisterKeyCalls).toHaveBeenCalledWith(PASSKEY_KEYS.publicKey, 137, null)
    // The batch handed to sendCalls is the register call.
    expect(sendCalls.mock.calls[0][0]).toEqual([{ target: '0xkeyRegistry', data: '0xdead', value: 0n }])
  })

  // B-042: this network has no key, another one has. Which one others use is the member's decision.
  describe('a first registration when another network was not clear', () => {
    const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

    it.each(['unreadable', 'differs'])('%s: nothing is sent unasked; the button can go on', async (why) => {
      mayRegisterUnasked.mockResolvedValue({ ok: false, why, networks: 'Polygon' })
      const showNotification = vi.fn()
      const wrapper = ({ children }) => createElement(UIContext.Provider, { value: { showNotification } }, children)
      const { result } = renderHook(() => useEncryption(), { wrapper })
      for (let i = 0; i < 2; i += 1) {
        await act(async () => { await result.current.initializeKeys() })
        await settle()
      }
      expect(sendCalls).not.toHaveBeenCalled()
      expect(showNotification).toHaveBeenCalledTimes(why === 'differs' ? 1 : 0) // once a page, not per use
      if (why === 'differs') expect(showNotification.mock.calls[0][0]).toMatch(/Polygon.*Encryption key/)

      await act(async () => {
        await expect(result.current.registerKeyNow()).rejects.toMatchObject({ canAllowElsewhere: true })
      })
      expect(sendCalls).not.toHaveBeenCalled()
      await act(async () => { await result.current.registerKeyNow({ allowElsewhere: true }) })
      expect(sendCalls).toHaveBeenCalledTimes(1)
    })

    it('asks about this key, everywhere but here, and says whether the account is new', async () => {
      newAccount.fresh = true
      const { result } = renderHook(() => useEncryption())
      await act(async () => { await result.current.initializeKeys() })
      await vi.waitFor(() => expect(sendCalls).toHaveBeenCalledTimes(1))
      expect(mayRegisterUnasked).toHaveBeenCalledWith({ account: ACCOUNT, publicKey: PASSKEY_KEYS.publicKey, chainId: 137, fresh: true })
    })

    it('a switch while the other networks were being asked sends nothing', async () => {
      mayRegisterUnasked.mockImplementation(async () => {
        announceSeedChange()
        return { ok: true }
      })
      const { result } = renderHook(() => useEncryption())
      await act(async () => { await result.current.initializeKeys() })
      await settle()
      expect(sendCalls).not.toHaveBeenCalled()
    })
  })

  it('a key saved beside the one in use makes it ask for the keys again', async () => {
    const { result } = renderHook(() => useEncryption())
    await act(async () => { await result.current.initializeKeys() })
    act(() => announceSavedKeysChange())
    expect(result.current.isInitialized).toBe(false)
  })

  it('createEncrypted → decryptMetadata round-trips for a passkey account (X-Wing)', async () => {
    const { result } = renderHook(() => useEncryption())
    let created
    await act(async () => {
      created = await result.current.createEncrypted(metadata) // default xwing
    })
    expect(getRecipients(created.envelope)).toEqual([ACCOUNT.toLowerCase()])

    let decrypted
    await act(async () => {
      decrypted = await result.current.decryptMetadata(created.envelope)
    })
    expect(decrypted).toMatchObject(metadata)
  })

  it('createEncrypted (x25519) + addRecipientByPublicKey adds an opponent in the same tick', async () => {
    const { result } = renderHook(() => useEncryption())
    let finalEnvelope
    await act(async () => {
      const { envelope } = await result.current.createEncrypted(metadata, { algorithm: 'x25519' })
      // Same handler tick as createEncrypted — the ref (not React state) must supply
      // the private key, since a passkey session has no signature cache to fall back on.
      const opponentKey = deriveKeyPairFromSeed(new Uint8Array(32).fill(9)).publicKey
      finalEnvelope = result.current.addRecipientByPublicKey(envelope, OPPONENT, opponentKey)
    })
    expect(getRecipients(finalEnvelope)).toEqual(
      expect.arrayContaining([ACCOUNT.toLowerCase(), OPPONENT.toLowerCase()])
    )
  })

  it('drops its keys when this browser starts using another seed (B-041)', async () => {
    const { result } = renderHook(() => useEncryption())
    await act(async () => { await result.current.initializeKeys() })
    expect(result.current.isInitialized).toBe(true)
    act(() => announceSeedChange())
    expect(result.current.isInitialized).toBe(false)
  })

  describe('with another key saved beside the one in use (B-042)', () => {
    const keysOf = (seed) => {
      const a = deriveKeyPairFromSeed(seed)
      const b = deriveXWingKeyPairFromSeed(seed)
      return { publicKey: a.publicKey, privateKey: a.privateKey, xwingPublicKey: b.publicKey, xwingSecretKey: b.secretKey }
    }
    const NEW = keysOf(new Uint8Array(32).fill(8))
    const useNew = () => ensurePasskeyEncryptionKeys.mockResolvedValueOnce({ ...NEW, others: [keysOf(new Uint8Array(32).fill(6)), PASSKEY_KEYS] })
    const mount = () => renderHook(() => useEncryption()).result
    beforeEach(() => lookupPublicKeyState.mockResolvedValue({ state: 'read', publicKey: PASSKEY_KEYS.publicKey }))

    it.each(['xwing', 'x25519'])('terms locked with it still open (%s), with one prompt and no transaction', async (algorithm) => {
      const old = mount()
      const envelopes = []
      await act(async () => {
        for (let i = 0; i < 2; i += 1) envelopes.push((await old.current.createEncrypted(metadata, { algorithm })).envelope)
      })
      ensurePasskeyEncryptionKeys.mockClear()
      useNew()
      const now = mount()
      for (const envelope of envelopes) {
        await act(async () => { expect(await now.current.decryptMetadata(envelope)).toMatchObject(metadata) })
      }
      expect(ensurePasskeyEncryptionKeys).toHaveBeenCalledTimes(1)
      expect(sendCalls).not.toHaveBeenCalled()
    })

    it.each(['xwing', 'x25519'])('new terms are locked with the key in use only (%s)', async (algorithm) => {
      useNew()
      const now = mount()
      let envelope
      await act(async () => { ({ envelope } = await now.current.createEncrypted(metadata, { algorithm })) })
      const old = mount()
      await act(async () => { await expect(old.current.decryptMetadata(envelope)).rejects.toThrow() })
    })

    it('a key asked for before a switch locks nothing', async () => {
      ensurePasskeyEncryptionKeys.mockImplementationOnce(async () => {
        announceSeedChange()
        return PASSKEY_KEYS
      })
      const now = mount()
      await act(async () => { await expect(now.current.createEncrypted(metadata)).rejects.toThrow(/switched/i) })
      expect(now.current.isInitialized).toBe(false)
    })

    it('the registered key stays registered, and the member is told it is saved here', async () => {
      useNew()
      const now = mount()
      await act(async () => { await expect(now.current.registerKeyNow()).rejects.toThrow(/stays registered/i) })
      expect(sendCalls).not.toHaveBeenCalled()
    })
  })
})
