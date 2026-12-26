/**
 * Spec 041 T023 — PRF pipeline: wrap/unwrap round-trip, per-credential KEK
 * isolation, idempotent init, capability degradation, and the
 * no-silent-wrong-keys invariant. WebAuthn PRF is stubbed with deterministic
 * per-credential outputs (that IS the PRF contract); WebCrypto is real (jsdom
 * environment ships node's webcrypto).
 */
import { describe, it, expect, beforeEach } from 'vitest'
import {
  initMasterSeed,
  unwrapMasterSeed,
  unwrapSavedSeeds,
  wrapForController,
  revokeController,
  restoreMasterSeed,
  holdsOnlyCopy,
  capability,
  blobStore,
  EncryptionUnavailable,
} from '../prfKeys'

const ACCOUNT = '0xAaAa000000000000000000000000000000000001'

/** Deterministic fake PRF: output = sha-like function of credentialId (stable per credential). */
function fakeGetAssertion({ prf = true } = {}) {
  return async ({ credentialId }) => {
    if (!prf) return { credentialId, prfOutput: undefined }
    const out = new Uint8Array(32)
    for (let i = 0; i < credentialId.length; i++) out[i % 32] ^= credentialId.charCodeAt(i) + i
    return { credentialId, prfOutput: out }
  }
}

function deps(overrides = {}) {
  return { getAssertion: fakeGetAssertion(), store: blobStore(localStorage), ...overrides }
}

describe('master seed lifecycle', () => {
  beforeEach(() => localStorage.clear())

  it('init → unwrap round-trips the identical seed (same credential, later session)', async () => {
    const d = deps()
    const seed = await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
    const recovered = await unwrapMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
    expect(Array.from(recovered)).toEqual(Array.from(seed))
  })

  it('init refuses when this passkey already has key material', async () => {
    const d = deps()
    await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
    await expect(initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })).rejects.toThrow(
      /already has key material/
    )
  })

  it('two tabs starting together end with ONE seed', async () => {
    const d = deps()
    const [a, b] = await Promise.all([
      initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d }),
      initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d }),
    ])
    expect(Array.from(a)).toEqual(Array.from(b))
    expect(Array.from(await unwrapMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d }))).toEqual(Array.from(a))
  })

  it.each(['{"0xaaaa', '[]', 'null'])('an unreadable store (%s) is refused and left exactly as it was', async (raw) => {
    localStorage.setItem('fairwins.passkey.wrappedSeeds.v1', raw)
    const d = deps()
    await expect(initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })).rejects.toMatchObject({
      code: 'store-unreadable',
    })
    expect(localStorage.getItem('fairwins.passkey.wrappedSeeds.v1')).toBe(raw)
    expect(capability({ account: ACCOUNT, credentialId: 'cred-1', prfCapable: true, deps: d }).state).toBe('unavailable')
  })

  it('wrapForController never replaces a different seed', async () => {
    const d = deps()
    const seed = await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
    await wrapForController({ account: ACCOUNT, seed, credentialId: 'cred-1', deps: d }) // same seed: no-op
    await expect(
      wrapForController({ account: ACCOUNT, seed: new Uint8Array(32).fill(1), credentialId: 'cred-1', deps: d })
    ).rejects.toMatchObject({ code: 'different-seed' })
    expect(Array.from(await unwrapMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d }))).toEqual(Array.from(seed))
  })

  it('revokeController keeps the last wrapped copy', async () => {
    const d = deps()
    await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
    expect(revokeController({ account: ACCOUNT, credentialId: 'cred-1', deps: d })).toBe(false)
    expect(d.store.listCredentials(ACCOUNT)).toEqual(['cred-1'])
  })

  // B-041 review. Copies are compared by the seed they hold, not counted.
  describe('revokeController keeps a seed no remaining passkey holds', () => {
    const BLOBS = 'fairwins.passkey.wrappedSeeds.v1'
    const S2 = new Uint8Array(32).fill(2)
    const revoke = (d, remaining) => revokeController({ account: ACCOUNT, credentialId: 'cred-1', remaining, deps: d })
    const unlabel = () => {
      const all = JSON.parse(localStorage.getItem(BLOBS))
      for (const blob of Object.values(all)) delete blob.seedId
      localStorage.setItem(BLOBS, JSON.stringify(all))
    }

    it('another passkey holds a DIFFERENT seed', async () => {
      const d = deps()
      const seed = await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
      await wrapForController({ account: ACCOUNT, seed: S2, credentialId: 'cred-2', deps: d })
      expect(revoke(d, ['cred-2'])).toBe(false)
      expect(await unwrapMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })).toEqual(seed)
    })

    it('copies from before seeds were named count as different until each is opened', async () => {
      const d = deps()
      const seed = await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
      await wrapForController({ account: ACCOUNT, seed, credentialId: 'cred-2', deps: d })
      unlabel()
      expect(revoke(d, ['cred-2'])).toBe(false)
      await unwrapMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
      expect(revoke(d, ['cred-2'])).toBe(false)
      await unwrapMasterSeed({ account: ACCOUNT, credentialId: 'cred-2', deps: d })
      expect(revoke(d, ['cred-2'])).toBe(true)
    })

    it('naming a copy never touches one another tab wrote while it was being opened', async () => {
      const d = deps()
      await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
      unlabel()
      const newer = { v: 1, iv: 'x', ct: 'y', seedId: 'z' }
      const subtle = {
        importKey: (...a) => crypto.subtle.importKey(...a),
        deriveKey: (...a) => crypto.subtle.deriveKey(...a),
        decrypt: (...a) => {
          d.store.set(ACCOUNT, 'cred-1', newer)
          return crypto.subtle.decrypt(...a)
        },
      }
      await unwrapMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: { ...d, subtle } })
      expect(d.store.get(ACCOUNT, 'cred-1')).toEqual(newer)
    })

    it('a full store still opens the copy, which stays unnamed', async () => {
      const d = deps()
      const seed = await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
      unlabel()
      const store = { ...d.store, set: () => { throw new Error('QuotaExceededError') } }
      expect(await unwrapMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: { ...d, store } })).toEqual(seed)
    })

    it('the same seed under a passkey that is not a controller is no spare, nor is an unnamed one', async () => {
      const d = deps()
      const seed = await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
      await wrapForController({ account: ACCOUNT, seed, credentialId: 'cred-2', deps: d })
      await unwrapSavedSeeds({ account: ACCOUNT, credentialId: 'cred-2', deps: d }) // opened, so proven
      expect(revoke(d, ['cred-3'])).toBe(false)
      expect(revoke(d, undefined)).toBe(false)
    })

    it('a held copy is a spare once its passkey has it: keySwitch.test.js opens it after the removal', async () => {
      const d = deps()
      const seed = await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
      await wrapForController({ account: ACCOUNT, seed: S2, credentialId: 'cred-2', deps: d })
      expect(revoke(d, ['cred-2'])).toBe(false)
      expect((await restoreMasterSeed({ account: ACCOUNT, credentialId: 'cred-2', seed, deps: d })).outcome).toBe('held')
      await unwrapSavedSeeds({ account: ACCOUNT, credentialId: 'cred-2', deps: d }) // opened, so proven
      expect(revoke(d, ['cred-3'])).toBe(false)
      expect(revoke(d, ['cred-2'])).toBe(true)
    })

    it('a seed the removed passkey only HOLDS is warned about too', async () => {
      const d = deps()
      const seed = await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
      await wrapForController({ account: ACCOUNT, seed, credentialId: 'cred-2', deps: d })
      await unwrapSavedSeeds({ account: ACCOUNT, credentialId: 'cred-2', deps: d }) // opened, so proven
      const only = () => holdsOnlyCopy({ account: ACCOUNT, credentialId: 'cred-1', remaining: ['cred-2'], deps: d })
      expect(only()).toBe(false)
      await restoreMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', seed: S2, deps: d })
      expect(only()).toBe(true)
    })
  })

  it('wrapForController grants a SECOND credential the SAME seed (FR-012)', async () => {
    const d = deps()
    const seed = await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
    await wrapForController({ account: ACCOUNT, seed, credentialId: 'cred-2', deps: d })
    const viaSecond = await unwrapMasterSeed({ account: ACCOUNT, credentialId: 'cred-2', deps: d })
    expect(Array.from(viaSecond)).toEqual(Array.from(seed))
  })

  it('a credential without a blob gets EncryptionUnavailable — never different keys', async () => {
    const d = deps()
    await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
    await expect(unwrapMasterSeed({ account: ACCOUNT, credentialId: 'cred-9', deps: d })).rejects.toBeInstanceOf(
      EncryptionUnavailable
    )
  })

  it("another credential's blob cannot be opened with the wrong KEK (AEAD isolation)", async () => {
    const d = deps()
    await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
    // Simulate credential confusion: cred-2 tries to unwrap cred-1's blob.
    const blob = d.store.get(ACCOUNT, 'cred-1')
    d.store.set(ACCOUNT, 'cred-2', blob)
    await expect(unwrapMasterSeed({ account: ACCOUNT, credentialId: 'cred-2', deps: d })).rejects.toBeInstanceOf(
      EncryptionUnavailable
    )
  })

  it('revokeController removes exactly that credential’s access', async () => {
    const d = deps()
    const seed = await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
    await wrapForController({ account: ACCOUNT, seed, credentialId: 'cred-2', deps: d })
    await unwrapMasterSeed({ account: ACCOUNT, credentialId: 'cred-2', deps: d })
    expect(revokeController({ account: ACCOUNT, credentialId: 'cred-1', remaining: ['cred-2'], deps: d })).toBe(true)
    await expect(unwrapMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })).rejects.toBeInstanceOf(
      EncryptionUnavailable
    )
    const viaSecond = await unwrapMasterSeed({ account: ACCOUNT, credentialId: 'cred-2', deps: d })
    expect(Array.from(viaSecond)).toEqual(Array.from(seed))
  })

  it('non-PRF authenticator surfaces EncryptionUnavailable at ceremony time (clarification Q1)', async () => {
    const d = deps({ getAssertion: fakeGetAssertion({ prf: false }) })
    await expect(initMasterSeed({ account: ACCOUNT, credentialId: 'cred-x', deps: d })).rejects.toBeInstanceOf(
      EncryptionUnavailable
    )
  })
})

describe('capability (degradation UI input)', () => {
  beforeEach(() => localStorage.clear())

  it('unavailable for non-PRF devices, with a user-displayable reason', () => {
    const out = capability({ account: ACCOUNT, credentialId: 'c', prfCapable: false, deps: deps() })
    expect(out.state).toBe('unavailable')
    expect(out.reason).toMatch(/PRF/i)
  })

  it('uninitialized for a fresh account, available once this credential holds a blob', async () => {
    const d = deps()
    expect(capability({ account: ACCOUNT, credentialId: 'cred-1', prfCapable: true, deps: d }).state).toBe(
      'uninitialized'
    )
    await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-1', deps: d })
    expect(capability({ account: ACCOUNT, credentialId: 'cred-1', prfCapable: true, deps: d }).state).toBe('available')
    expect(capability({ account: ACCOUNT, credentialId: 'cred-2', prfCapable: true, deps: d }).state).toBe(
      'unavailable'
    )
  })
})
