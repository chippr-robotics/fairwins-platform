import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

// Spec 032 US1 — backup(): build→encrypt→pin→writePointer; success ONLY after both pin and pointer-tx;
// honest failure leaves local data unchanged; blocked off the canonical network.

const h = vi.hoisted(() => ({ wallet: {}, showNotification: vi.fn(), uploadJson: vi.fn(), fetchByCid: vi.fn(), readPointer: vi.fn(), writePointer: vi.fn(), buildSetPointerCall: vi.fn(), resolveSavedSeeds: vi.fn(), available: true }))
vi.mock('../../hooks/useWalletManagement', () => ({ useWallet: () => h.wallet }))
vi.mock('../../hooks/useUI', () => ({ useNotification: () => ({ showNotification: h.showNotification }) }))
vi.mock('../../utils/ipfsService', () => ({ uploadJson: (...a) => h.uploadJson(...a), fetchByCid: (...a) => h.fetchByCid(...a) }))
vi.mock('../../lib/backup/backupRegistry', () => ({
  isBackupAvailable: () => h.available,
  readPointer: (...a) => h.readPointer(...a),
  writePointer: (...a) => h.writePointer(...a),
  buildSetPointerCall: (...a) => h.buildSetPointerCall(...a),
  CANONICAL_CHAIN_ID: 137,
}))
vi.mock('../../lib/passkey/encryption', () => ({ resolveSavedSeeds: (...a) => h.resolveSavedSeeds(...a) }))
vi.mock('../../connectors/passkey', () => ({ readSession: () => ({ credentialId: 'cred-passkey-1' }) }))

import { useDataBackup } from '../../hooks/useDataBackup'
import { announceSavedKeysChange, announceSeedChange } from '../../lib/passkey/seedChange'
import { loadAddressBook, saveAddressBook } from '../../lib/addressBook/addressBookStore'
import { decryptBundle, deriveKeyFromSeed, encryptBundle } from '../../lib/backup/backupCrypto'

const ACCT = '0xAbC0000000000000000000000000000000000001'
const signer = { signMessage: vi.fn() }

beforeEach(() => {
  localStorage.clear()
  signer.signMessage.mockReset().mockResolvedValue('0xsig-fixed')
  h.wallet = { account: ACCT, signer, chainId: 137, isConnected: true, switchNetwork: vi.fn() }
  h.showNotification.mockReset()
  h.uploadJson.mockReset().mockResolvedValue({ cid: 'bafytest' })
  h.writePointer.mockReset().mockResolvedValue({})
  h.buildSetPointerCall.mockReset().mockImplementation((cid) => ({ target: '0xREGISTRY', data: `0xset:${cid}` }))
  h.resolveSavedSeeds.mockReset().mockResolvedValue({ seed: new Uint8Array(32).fill(9), others: [] })
  h.readPointer.mockReset().mockResolvedValue('')
  h.available = true
  saveAddressBook(ACCT, { schemaVersion: 1, contacts: [{ id: 'c1', nickname: 'A', addresses: [{ address: '0x1111111111111111111111111111111111111111', chainId: 137, notes: '', addedAt: 1 }], createdAt: 1, updatedAt: 1 }], updatedAt: 1 })
})

describe('useDataBackup.backup', () => {
  it('encrypts, pins, then records the pointer — success only after both', async () => {
    const { result } = renderHook(() => useDataBackup())
    let ok
    await act(async () => { ok = await result.current.backup() })
    expect(ok).toBe(true)
    expect(h.uploadJson).toHaveBeenCalled()
    expect(h.writePointer).toHaveBeenCalledWith(signer, 'bafytest')
    expect(h.showNotification).toHaveBeenCalledWith('Your data is backed up.', 'success')
  })

  it('honest failure: a pin error → no pointer write, no success, returns false (local unchanged)', async () => {
    h.uploadJson.mockRejectedValue(new Error('pin down'))
    const { result } = renderHook(() => useDataBackup())
    let ok
    await act(async () => { ok = await result.current.backup() })
    expect(ok).toBe(false)
    expect(h.writePointer).not.toHaveBeenCalled()
    expect(h.showNotification).not.toHaveBeenCalledWith('Your data is backed up.', 'success')
  })

  it('honest failure: a pointer-tx reject → not shown backed up', async () => {
    h.writePointer.mockRejectedValue(new Error('user rejected'))
    const { result } = renderHook(() => useDataBackup())
    let ok
    await act(async () => { ok = await result.current.backup() })
    expect(ok).toBe(false)
    expect(h.showNotification).not.toHaveBeenCalledWith('Your data is backed up.', 'success')
  })

  it('blocks + warns off the canonical network (no upload, no tx)', async () => {
    h.wallet = { ...h.wallet, chainId: 80002 }
    const { result } = renderHook(() => useDataBackup())
    let ok
    await act(async () => { ok = await result.current.backup() })
    expect(ok).toBe(false)
    expect(h.uploadJson).not.toHaveBeenCalled()
    expect(h.writePointer).not.toHaveBeenCalled()
    expect(h.showNotification).toHaveBeenCalledWith(expect.stringContaining('switch to that network'), 'warning')
  })

  it('warns when offline / registry unavailable', async () => {
    h.available = false
    const { result } = renderHook(() => useDataBackup())
    let ok
    await act(async () => { ok = await result.current.backup() })
    expect(ok).toBe(false)
    expect(h.uploadJson).not.toHaveBeenCalled()
  })

  it('passkey session backs up via sendCalls (no ethers signer) — PRF seed key + pointer call', async () => {
    // Passkey: no signer, loginMethod 'passkey', writes go through sendCalls (spec 041).
    const sendCalls = vi.fn(async () => ({ txHash: '0xpk' }))
    h.wallet = { account: ACCT, signer: null, chainId: 137, isConnected: true, switchNetwork: vi.fn(), loginMethod: 'passkey', sendCalls }
    const { result } = renderHook(() => useDataBackup())
    let ok
    await act(async () => { ok = await result.current.backup() })
    expect(ok).toBe(true)
    expect(h.resolveSavedSeeds).toHaveBeenCalledWith({ account: ACCT, credentialId: 'cred-passkey-1' })
    expect(h.uploadJson).toHaveBeenCalled()
    expect(h.writePointer).not.toHaveBeenCalled() // never the signer path for a passkey
    expect(h.buildSetPointerCall).toHaveBeenCalledWith('bafytest')
    expect(sendCalls).toHaveBeenCalledWith([{ target: '0xREGISTRY', data: '0xset:bafytest' }], { beforeSend: expect.any(Function) })
    expect(h.showNotification).toHaveBeenCalledWith('Your data is backed up.', 'success')
  })

  // B-038: a second browser can hold a different seed; it must not replace the pointer to the real backup.
  describe('passkey: the current backup must open with this key before it is replaced', () => {
    const attempt = async () => {
      const sendCalls = vi.fn(async () => ({ state: 'included', txHash: '0xpk' }))
      h.wallet = { account: ACCT, signer: null, chainId: 137, isConnected: true, switchNetwork: vi.fn(), loginMethod: 'passkey', sendCalls }
      const { result } = renderHook(() => useDataBackup())
      let ok
      await act(async () => { ok = await result.current.backup() })
      return { ok, sendCalls }
    }
    const sealedWith = (byte) => encryptBundle(deriveKeyFromSeed(new Uint8Array(32).fill(byte)), { any: 'bundle' })

    it('made with a different key → refused, nothing uploaded or recorded', async () => {
      h.readPointer.mockResolvedValue('bafyold')
      h.fetchByCid.mockResolvedValue(sealedWith(1))
      const { ok, sendCalls } = await attempt()
      expect(ok).toBe(false)
      expect(h.uploadJson).not.toHaveBeenCalled()
      expect(sendCalls).not.toHaveBeenCalled()
      expect(h.showNotification).toHaveBeenCalledWith(expect.stringMatching(/different encryption key/i), 'error')
    })

    it('unreadable pointer or unfetchable backup → refused, not assumed absent', async () => {
      h.readPointer.mockResolvedValue(null)
      expect((await attempt()).ok).toBe(false)
      h.readPointer.mockResolvedValue('bafyold')
      h.fetchByCid.mockRejectedValue(new Error('gateway down'))
      expect((await attempt()).ok).toBe(false)
      expect(h.uploadJson).not.toHaveBeenCalled()
    })

    it('made with this key → replaced as before', async () => {
      h.readPointer.mockResolvedValue('bafyold')
      h.fetchByCid.mockResolvedValue(sealedWith(9))
      expect((await attempt()).ok).toBe(true)
    })
  })

  it('drops the cached key when this browser starts using another seed (B-041)', async () => {
    h.wallet = { account: ACCT, signer: null, chainId: 137, isConnected: true, switchNetwork: vi.fn(), loginMethod: 'passkey', sendCalls: vi.fn(async () => ({ state: 'included' })) }
    const { result } = renderHook(() => useDataBackup())
    await act(async () => { await result.current.backup() })
    await act(async () => { await result.current.backup() })
    expect(h.resolveSavedSeeds).toHaveBeenCalledTimes(1)
    announceSeedChange()
    await act(async () => { await result.current.backup() })
    expect(h.resolveSavedSeeds).toHaveBeenCalledTimes(2)
    announceSavedKeysChange() // one saved beside it may open an old backup
    await act(async () => { await result.current.backup() })
    expect(h.resolveSavedSeeds).toHaveBeenCalledTimes(3)
  })

  it.each([[true, false], [false, true]])('passkey: switched while the passkey prompt was open (%s) → backed up: %s', async (switched, done) => {
    const sent = vi.fn()
    const sendCalls = vi.fn(async (calls, { beforeSend }) => {
      if (switched) announceSeedChange()
      beforeSend()
      sent()
      return { state: 'included', txHash: '0xpk' }
    })
    h.wallet = { account: ACCT, signer: null, chainId: 137, isConnected: true, switchNetwork: vi.fn(), loginMethod: 'passkey', sendCalls }
    const { result } = renderHook(() => useDataBackup())
    let ok
    await act(async () => { ok = await result.current.backup() })
    expect(ok).toBe(done)
    expect(sent).toHaveBeenCalledTimes(done ? 1 : 0)
    if (switched) expect(h.showNotification).toHaveBeenCalledWith(expect.stringMatching(/was not replaced/), 'error')
  })

  it('passkey restore with no key here says that, and does not call the backup unreadable', async () => {
    h.resolveSavedSeeds.mockRejectedValue(Object.assign(new Error('no key in this browser'), { name: 'EncryptionUnavailable' }))
    h.readPointer.mockResolvedValue('bafyold')
    h.fetchByCid.mockResolvedValue({})
    h.wallet = { account: ACCT, signer: null, chainId: 137, isConnected: true, switchNetwork: vi.fn(), loginMethod: 'passkey', sendCalls: vi.fn() }
    const { result } = renderHook(() => useDataBackup())
    let out
    await act(async () => { out = await result.current.restore() })
    expect(out).toEqual({ restored: false, reason: 'no-key' })
    expect(h.showNotification).toHaveBeenCalledWith(expect.stringContaining('no key in this browser'), 'error')
  })

  /*
   * The write-settles race (#1327). `sendCalls` RESOLVES on a stalled or reverted UserOp rather than
   * throwing (submission.js#trackToInclusion), so the pointer can be un-recorded at the moment the
   * hook decides what to tell the member. "Backed up" here would be a claim about chain state that
   * nothing established, and remoteState 'yes' would keep claiming it on every later render.
   */
  it('passkey: a pointer UserOp that stalls is never reported as backed up', async () => {
    const sendCalls = vi.fn(async () => ({ state: 'stalled', userOpHash: '0xpk', lastKnown: { state: 'pending' } }))
    h.wallet = { account: ACCT, signer: null, chainId: 137, isConnected: true, switchNetwork: vi.fn(), loginMethod: 'passkey', sendCalls }
    const { result } = renderHook(() => useDataBackup())
    let ok
    await act(async () => { ok = await result.current.backup() })
    expect(ok).toBe(false)
    expect(h.showNotification).not.toHaveBeenCalledWith('Your data is backed up.', 'success')
    expect(result.current.hasRemote).toBe(false)
  })

  it('passkey: a pointer UserOp that reverted is never reported as backed up', async () => {
    const sendCalls = vi.fn(async () => ({ state: 'failed', reason: 'execution reverted' }))
    h.wallet = { account: ACCT, signer: null, chainId: 137, isConnected: true, switchNetwork: vi.fn(), loginMethod: 'passkey', sendCalls }
    const { result } = renderHook(() => useDataBackup())
    let ok
    await act(async () => { ok = await result.current.backup() })
    expect(ok).toBe(false)
    expect(h.showNotification).toHaveBeenCalledWith('execution reverted', 'error')
    expect(result.current.hasRemote).toBe(false)
  })

  it('passkey: an included pointer UserOp is reported as backed up', async () => {
    const sendCalls = vi.fn(async () => ({ state: 'included', txHash: '0xpk' }))
    h.wallet = { account: ACCT, signer: null, chainId: 137, isConnected: true, switchNetwork: vi.fn(), loginMethod: 'passkey', sendCalls }
    const { result } = renderHook(() => useDataBackup())
    let ok
    await act(async () => { ok = await result.current.backup() })
    expect(ok).toBe(true)
    expect(h.showNotification).toHaveBeenCalledWith('Your data is backed up.', 'success')
  })

  // B-042: another key saved in this browser may read the backup. It never writes one.
  describe('passkey: a backup locked with another saved key', () => {
    const seed = (byte) => new Uint8Array(32).fill(byte)
    const THEIRS = '0x2222222222222222222222222222222222222222'
    const bundle = {
      schema: 'fairwins-data-backup', version: 1, createdAt: 1, wallet: ACCT.toLowerCase(),
      objects: { addressBook: { schemaVersion: 1, contacts: [{ id: 'c2', nickname: 'B', addresses: [{ address: THEIRS, chainId: 137, notes: '', addedAt: 1 }], createdAt: 1, updatedAt: 1 }], updatedAt: 1 } },
    }
    let sendCalls
    beforeEach(() => {
      sendCalls = vi.fn(async () => ({ state: 'included', txHash: '0xpk' }))
      h.wallet = { account: ACCT, signer: null, chainId: 137, isConnected: true, switchNetwork: vi.fn(), loginMethod: 'passkey', sendCalls }
      h.resolveSavedSeeds.mockResolvedValue({ seed: seed(9), others: [seed(8), seed(1)] })
      h.readPointer.mockResolvedValue('bafyold')
      h.fetchByCid.mockResolvedValue(encryptBundle(deriveKeyFromSeed(seed(1)), bundle))
      announceSeedChange() // no key left over from another test
    })

    it('restores only after the member was told, with one prompt', async () => {
      const { result } = renderHook(() => useDataBackup())
      const before = { ...localStorage }
      let out
      await act(async () => { out = await result.current.restore('merge') })
      expect(out).toEqual({ restored: false, reason: 'other-key' })
      expect({ ...localStorage }).toEqual(before)
      await act(async () => { out = await result.current.restore('merge', { allowOtherKey: true }) })
      expect(out.restored).toBe(true)
      expect(loadAddressBook(ACCT).contacts).toHaveLength(2)
      expect(h.resolveSavedSeeds).toHaveBeenCalledTimes(1)
    })

    it('is still not replaced, and the member is told which key could', async () => {
      const { result } = renderHook(() => useDataBackup())
      let ok
      await act(async () => { ok = await result.current.backup() })
      expect(ok).toBe(false)
      expect(h.uploadJson).not.toHaveBeenCalled()
      expect(sendCalls).not.toHaveBeenCalled()
      expect(h.showNotification).toHaveBeenCalledWith(expect.stringMatching(/first switch to that key/i), 'error')
    })

    it('a new backup is locked with the key in use', async () => {
      h.readPointer.mockResolvedValue('')
      const { result } = renderHook(() => useDataBackup())
      await act(async () => { await result.current.backup() })
      const envelope = h.uploadJson.mock.calls[0][0]
      expect(decryptBundle(deriveKeyFromSeed(seed(9)), envelope).schema).toBe('fairwins-data-backup')
    })

    it('a key asked for before a switch is not used', async () => {
      h.readPointer.mockResolvedValue('')
      h.resolveSavedSeeds.mockImplementationOnce(async () => {
        announceSeedChange()
        return { seed: seed(1), others: [] }
      })
      const { result } = renderHook(() => useDataBackup())
      let ok
      await act(async () => { ok = await result.current.backup() })
      expect(ok).toBe(false)
      expect(h.uploadJson).not.toHaveBeenCalled()
    })

    it('a switch in the middle of a backup stops it before the stored one is replaced', async () => {
      h.readPointer.mockResolvedValue('')
      h.uploadJson.mockImplementation(async () => {
        announceSeedChange()
        return { cid: 'bafynew' }
      })
      const { result } = renderHook(() => useDataBackup())
      let ok
      await act(async () => { ok = await result.current.backup() })
      expect(ok).toBe(false)
      expect(sendCalls).not.toHaveBeenCalled()
    })
  })
})
