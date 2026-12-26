/**
 * B-041: showing and restoring the seed. The property under test is that a restore never costs a
 * seed: whatever this browser already holds is still there, byte for byte, afterwards.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { checkSeedPhrase, readSeedPhrase, resolveMasterSeed, restoreSeedPhrase } from '../encryption'
import { capability, heldSeedStore, initMasterSeed, unwrapMasterSeed } from '../prfKeys'
import { seedToPhrase } from '../recoveryPhrase'
import { seedId } from '../seedId'
import { findSeedEvidence } from '../seedEvidence'
import { markNewAccount } from '../newAccount'
import { onSeedChange } from '../seedChange'

const ACCOUNT = '0x00000000000000000000000000000000000000aa'
const CRED = 'cred-A'
const BLOBS = 'fairwins.passkey.wrappedSeeds.v1'
const HELD = 'fairwins.passkey.heldSeeds.v1'
const RESTORED = new Uint8Array(32).fill(7)
const phrase = seedToPhrase({ account: ACCOUNT, seed: RESTORED }).join(' ')

const assertion = (byte = 5) =>
  vi.fn(async () => ({ prfOutput: byte == null ? undefined : new Uint8Array(32).fill(byte) }))
const deps = (over = {}) => ({
  getAssertion: assertion(),
  isNewAccount: () => false,
  findSeedEvidence: async () => 'exists-elsewhere',
  ...over,
})
const restore = (d = deps()) => restoreSeedPhrase({ account: ACCOUNT, credentialId: CRED, phrase, deps: d })
const resolve = (d = deps()) => resolveMasterSeed({ account: ACCOUNT, credentialId: CRED, deps: d })

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

describe('restoreSeedPhrase', () => {
  it('becomes the active key when this browser holds none, with one prompt', async () => {
    const d = deps()
    await expect(resolve(d)).rejects.toMatchObject({ code: 'exists-elsewhere' })
    expect(await restore(d)).toEqual({ outcome: 'active', otherKey: false })
    expect(d.getAssertion).toHaveBeenCalledTimes(1)
    expect(await resolve()).toEqual(RESTORED)
    expect(localStorage.getItem(HELD)).toBe(null)
  })

  it('is a no-op when it is the key already in use', async () => {
    await restore()
    await resolve() // the first opening is noted
    const before = localStorage.getItem(BLOBS)
    expect((await restore()).outcome).toBe('already-active')
    expect(localStorage.getItem(BLOBS)).toBe(before)
  })

  it('keeps a different key in use untouched, and adds this one beside it once', async () => {
    const mine = await initMasterSeed({ account: ACCOUNT, credentialId: CRED, deps: deps() })
    await resolve() // the first opening is noted
    const before = localStorage.getItem(BLOBS)
    expect((await restore()).outcome).toBe('held')
    expect((await restore()).outcome).toBe('already-held')
    expect(localStorage.getItem(BLOBS)).toBe(before)
    expect(await resolve()).toEqual(mine)

    const held = heldSeedStore().list(ACCOUNT, CRED)
    expect(held).toHaveLength(1)
    expect(held[0].seedId).toBe(seedId(RESTORED))
    // The held copy opens with this passkey and is the seed that was typed.
    const store = { get: () => held[0] }
    expect(await unwrapMasterSeed({ account: ACCOUNT, credentialId: CRED, deps: deps({ store }) })).toEqual(RESTORED)
  })

  it('does not replace a copy another tab saved while the prompt was open', async () => {
    const other = new Uint8Array(32).fill(9)
    const otherPhrase = seedToPhrase({ account: ACCOUNT, seed: other }).join(' ')
    const getAssertion = vi.fn(async () => {
      await restoreSeedPhrase({ account: ACCOUNT, credentialId: CRED, phrase: otherPhrase, deps: deps() })
      return { prfOutput: new Uint8Array(32).fill(5) }
    })
    expect((await restore(deps({ getAssertion }))).outcome).toBe('held')
    expect(await resolve()).toEqual(other)
  })

  it.each([BLOBS, HELD])('an unreadable %s refuses before any prompt and is left alone', async (key) => {
    localStorage.setItem(key, '{broken')
    const d = deps()
    await expect(restore(d)).rejects.toMatchObject({ code: 'store-unreadable' })
    expect(d.getAssertion).not.toHaveBeenCalled()
    expect(localStorage.getItem(key)).toBe('{broken')
  })

  it('says nothing was changed only when nothing was: another passkey’s damaged held list stops it first', async () => {
    localStorage.setItem(BLOBS, JSON.stringify({ [`${ACCOUNT}:cred-B`]: { v: 1, iv: 'x', ct: 'y' } }))
    localStorage.setItem(HELD, JSON.stringify({ [`${ACCOUNT}:cred-B`]: 'damaged' }))
    const before = localStorage.getItem(BLOBS)
    await expect(restore()).rejects.toMatchObject({ code: 'store-unreadable' })
    expect(localStorage.getItem(BLOBS)).toBe(before)
  })

  it('checking the words wipes the seed afterwards, even when the check fails', async () => {
    let seen
    const checkSeed = async ({ seed }) => {
      seen = seed
      expect(seed).toEqual(RESTORED)
      throw new Error('down')
    }
    await expect(checkSeedPhrase({ account: ACCOUNT, phrase, deps: { checkSeed } })).rejects.toThrow('down')
    expect(seen).toEqual(new Uint8Array(32))
  })

  it('a copy this passkey cannot open is kept, and the restored key is used', async () => {
    await initMasterSeed({ account: ACCOUNT, credentialId: CRED, deps: deps({ getAssertion: assertion(1) }) })
    const [old] = Object.values(JSON.parse(localStorage.getItem(BLOBS)))
    expect(await restore()).toEqual({ outcome: 'active', otherKey: false, keptUnopened: true })
    expect(await resolve()).toEqual(RESTORED)
    expect(heldSeedStore().list(ACCOUNT, CRED)).toEqual([expect.objectContaining({ ct: old.ct, iv: old.iv, seedId: null })])
  })

  it('a wrong phrase asks for no passkey; one without PRF writes nothing', async () => {
    const d = deps()
    await expect(
      restoreSeedPhrase({ account: ACCOUNT, credentialId: CRED, phrase: `${phrase} zoo`, deps: d })
    ).rejects.toMatchObject({ code: 'word-count' })
    expect(d.getAssertion).not.toHaveBeenCalled()
    await expect(restore(deps({ getAssertion: assertion(null) }))).rejects.toThrow(/PRF/)
    expect(localStorage.length).toBe(0)
  })

  it('writes neither the words nor the seed in the clear', async () => {
    await initMasterSeed({ account: ACCOUNT, credentialId: CRED, deps: deps() })
    await restore()
    const stored = Object.values({ ...localStorage }).join('\n')
    expect(stored).not.toContain(btoa(String.fromCharCode(...RESTORED)))
    expect(stored).not.toContain('07'.repeat(32))
    for (const word of ['breeze', 'thought', 'asthma']) expect(stored).not.toContain(word)
  })

  it('says when another passkey here holds a different key, or one that does not say which it is', async () => {
    const other = (seed) =>
      restoreSeedPhrase({ account: ACCOUNT, credentialId: 'cred-B', phrase: seedToPhrase({ account: ACCOUNT, seed }).join(' '), deps: deps() })
    await other(RESTORED)
    expect((await restore()).otherKey).toBe(false)

    localStorage.clear()
    await other(new Uint8Array(32).fill(9))
    expect(await restore()).toEqual({ outcome: 'active', otherKey: true })

    localStorage.clear()
    await other(RESTORED)
    const all = JSON.parse(localStorage.getItem(BLOBS))
    for (const blob of Object.values(all)) delete blob.seedId
    localStorage.setItem(BLOBS, JSON.stringify(all))
    expect((await restore()).otherKey).toBe(true)
  })

  it('ends the "just created here" claim, so losing the copy again cannot make a second key', async () => {
    markNewAccount(ACCOUNT, CRED)
    await restore()
    localStorage.clear()
    const d = { getAssertion: assertion(), findSeedEvidence: async () => 'not-found' }
    await expect(resolve(d)).rejects.toMatchObject({ code: 'not-found' })
    expect(localStorage.length).toBe(0)
  })

  it('tells holders of derived keys, but only when the key in use changed', async () => {
    const changed = vi.fn()
    const stop = onSeedChange(changed)
    await restore()
    expect(changed).toHaveBeenCalledTimes(1)
    await restore()
    stop()
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('a held key is evidence that the account has one', async () => {
    heldSeedStore().append(ACCOUNT, CRED, { seedId: 'x' })
    expect(await findSeedEvidence(ACCOUNT, { hasVault: () => false, sources: [] })).toBe('exists-elsewhere')
  })
})

describe('readSeedPhrase', () => {
  it('shows the key in use, prompting every time', async () => {
    await restore()
    const d = deps()
    const read = () => readSeedPhrase({ account: ACCOUNT, credentialId: CRED, deps: d })
    expect((await read()).join(' ')).toBe(phrase)
    await read()
    expect(d.getAssertion).toHaveBeenCalledTimes(2)
  })

  it('wipes the seed it opened and the one it restored', async () => {
    const seen = []
    const subtle = {
      importKey: (...a) => crypto.subtle.importKey(...a),
      deriveKey: (...a) => crypto.subtle.deriveKey(...a),
      encrypt: (alg, key, data) => {
        seen.push(data)
        return crypto.subtle.encrypt(alg, key, data)
      },
      decrypt: async (...a) => {
        const plain = await crypto.subtle.decrypt(...a)
        seen.push(new Uint8Array(plain))
        return plain
      },
    }
    await restore(deps({ subtle }))
    await readSeedPhrase({ account: ACCOUNT, credentialId: CRED, deps: deps({ subtle }) })
    expect(seen).toHaveLength(3) // wrapped, read back, shown
    for (const seed of seen) expect(Array.from(seed)).toEqual(Array(32).fill(0))
  })

  it('never makes a key, even for an account created in this tab', async () => {
    const d = deps({ isNewAccount: () => true, findSeedEvidence: async () => 'not-found' })
    await expect(readSeedPhrase({ account: ACCOUNT, credentialId: CRED, deps: d })).rejects.toMatchObject({ code: 'not-found' })
    expect(localStorage.length).toBe(0)
  })
})

describe('capability with an unasked passkey', () => {
  const state = (prfCapable) => capability({ account: ACCOUNT, credentialId: CRED, prfCapable }).state
  it('only an explicit false is unavailable', () => {
    expect(state(undefined)).toBe('uninitialized')
    expect(state(false)).toBe('unavailable')
  })
})
