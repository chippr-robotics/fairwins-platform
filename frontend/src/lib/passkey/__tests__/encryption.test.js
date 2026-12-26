/**
 * Spec 041 — passkey PRF → X25519/X-Wing derivation and the resolve/init seam.
 *
 * ensurePasskeyEncryptionKeys turns the per-account master seed (recovered from
 * the WebAuthn PRF extension) into the SAME kind of keypairs the EOA signature
 * path produces, so the published X25519 key and envelope interop are identical.
 * Verified here without a real authenticator by injecting getAssertion/store.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { isNewAccount, markNewAccount } from '../newAccount'
import { createMasterSeed, ensurePasskeyEncryptionKeys, resolveMasterSeed } from '../encryption'
import { blobStore } from '../prfKeys'
import { x25519 } from '@noble/curves/ed25519.js'

const ACCOUNT = '0x00000000000000000000000000000000000000aa'
const CRED_A = 'cred-A'
const CRED_B = 'cred-B'

// Deterministic PRF output per credential so wrap/unwrap round-trips like a real
// PRF-capable authenticator; a null prfOutput models a non-PRF device.
function makeAssertion(prfByte) {
  return async ({ credentialId }) => ({
    prfOutput: prfByte == null ? undefined : new Uint8Array(32).fill(prfByte + credentialId.length),
    signature: new Uint8Array(64),
    authenticatorData: new Uint8Array(37),
    clientDataJSON: new TextEncoder().encode('{}'),
  })
}

// Fresh in-memory localStorage-ish store per test.
function memStorage() {
  const m = new Map()
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  }
}

// These suites start from an account created in this tab, the one case that makes a seed unasked.
const newHere = { isNewAccount: () => true, findSeedEvidence: async () => 'not-found' }
// Every test below that finds no seed states what the evidence said; none may reach a network.
const evidence = (state) => ({ isNewAccount: () => false, findSeedEvidence: async () => state })

let storage
beforeEach(() => {
  storage = memStorage()
})

describe('ensurePasskeyEncryptionKeys', () => {
  it('initializes a fresh account and derives a valid X25519 + X-Wing keypair', async () => {
    const store = blobStore(storage)
    const keys = await ensurePasskeyEncryptionKeys({
      account: ACCOUNT,
      credentialId: CRED_A,
      deps: { ...newHere, store, getAssertion: makeAssertion(7) },
    })
    expect(keys.publicKey).toHaveLength(32)
    expect(keys.privateKey).toHaveLength(32)
    // Public key must be the curve point of the private key (registrable + usable).
    expect(Array.from(x25519.getPublicKey(keys.privateKey))).toEqual(Array.from(keys.publicKey))
    expect(keys.xwingPublicKey).toHaveLength(1216)
    // The init wrote a wrapped seed for this credential.
    expect(store.get(ACCOUNT, CRED_A)).toBeTruthy()
  })

  it('is deterministic: unwrap on a later ceremony yields the same keys as init', async () => {
    const store = blobStore(storage)
    const first = await ensurePasskeyEncryptionKeys({
      account: ACCOUNT, credentialId: CRED_A, deps: { ...newHere, store, getAssertion: makeAssertion(3) },
    })
    const second = await ensurePasskeyEncryptionKeys({
      account: ACCOUNT, credentialId: CRED_A, deps: { ...newHere, store, getAssertion: makeAssertion(3) },
    })
    expect(Array.from(second.publicKey)).toEqual(Array.from(first.publicKey))
    expect(Array.from(second.xwingPublicKey)).toEqual(Array.from(first.xwingPublicKey))
  })

  it('degrades honestly (EncryptionUnavailable) on a non-PRF authenticator', async () => {
    const store = blobStore(storage)
    await expect(
      ensurePasskeyEncryptionKeys({
        account: ACCOUNT, credentialId: CRED_A, deps: { ...newHere, store, getAssertion: makeAssertion(null) },
      })
    ).rejects.toMatchObject({ name: 'EncryptionUnavailable' })
  })

  it('requires a bound credential id', async () => {
    const store = blobStore(storage)
    await expect(
      resolveMasterSeed({ account: ACCOUNT, credentialId: null, deps: { store } })
    ).rejects.toMatchObject({ name: 'EncryptionUnavailable' })
  })
})

// B-038: a wrapped seed lives in one browser, so "no copy here" is not "no seed exists".
describe('a missing seed is never replaced silently', () => {
  const setup = (state, prf = 7) => {
    const store = blobStore(storage)
    return { store, args: { account: ACCOUNT, credentialId: CRED_A, deps: { ...evidence(state), store, getAssertion: makeAssertion(prf) } } }
  }

  it.each(['exists-elsewhere', 'unverified', 'records-unreadable', 'not-found'])('%s: throws, names the state and writes nothing', async (state) => {
    const { store, args } = setup(state)
    await expect(resolveMasterSeed(args)).rejects.toMatchObject({
      name: 'EncryptionUnavailable', // the membership purchase completes on this name
      code: state,
      canCreate: state === 'not-found',
    })
    expect(store.listCredentials(ACCOUNT)).toEqual([])
  })

  it('the same synced passkey on a second browser does not get a second seed', async () => {
    const first = blobStore(storage)
    await resolveMasterSeed({ account: ACCOUNT, credentialId: CRED_A, deps: { ...newHere, store: first, getAssertion: makeAssertion(7) } })
    const second = blobStore(memStorage())
    await expect(
      resolveMasterSeed({ account: ACCOUNT, credentialId: CRED_A, deps: { ...evidence('not-found'), store: second, getAssertion: makeAssertion(7) } })
    ).rejects.toMatchObject({ code: 'not-found' })
    expect(second.listCredentials(ACCOUNT)).toEqual([])
  })

  it("names the other passkey when this browser holds only that one's copy", async () => {
    // 'not-found' on purpose: the copy here outranks chains that know nothing about it.
    const { store, args } = setup('not-found')
    await resolveMasterSeed({ ...args, credentialId: CRED_B, deps: { ...args.deps, ...newHere } })
    await expect(resolveMasterSeed(args)).rejects.toMatchObject({ code: 'other-passkey', canCreate: false })
    await expect(createMasterSeed(args)).rejects.toMatchObject({ code: 'other-passkey' })
    await expect(
      resolveMasterSeed({ ...args, deps: { ...args.deps, ...newHere } })
    ).rejects.toMatchObject({ code: 'other-passkey' })
    expect(store.listCredentials(ACCOUNT)).toEqual([CRED_B])
  })

  it('a new account: a failed read does not stop its first seed, a seed seen elsewhere does', async () => {
    const fresh = { isNewAccount: () => true }
    const down = setup('unverified').args
    await expect(resolveMasterSeed({ ...down, deps: { ...down.deps, ...fresh } })).resolves.toHaveLength(32)
    storage = memStorage()
    const { store, args } = setup('exists-elsewhere')
    await expect(resolveMasterSeed({ ...args, deps: { ...args.deps, ...fresh } })).rejects.toMatchObject({
      code: 'exists-elsewhere',
    })
    expect(store.listCredentials(ACCOUNT)).toEqual([])
  })

  it.each(['not-found', 'unverified', 'records-unreadable'])('an account made in this tab gets its first seed when the evidence is %s', async (state) => {
    const { store, args } = setup(state)
    await resolveMasterSeed({ ...args, deps: { ...args.deps, isNewAccount: () => true } })
    expect(store.listCredentials(ACCOUNT)).toEqual([CRED_A])
  })

  it('a second call that was still checking uses the copy the first one wrote', async () => {
    const { store, args } = setup('not-found')
    const slow = { ...args.deps, isNewAccount: () => true, findSeedEvidence: () => new Promise((r) => setTimeout(() => r('not-found'), 60)) }
    const [first, second] = await Promise.all([
      resolveMasterSeed({ ...args, deps: { ...args.deps, isNewAccount: () => true } }),
      resolveMasterSeed({ ...args, deps: slow }),
    ])
    expect(Array.from(second)).toEqual(Array.from(first))
    expect(store.listCredentials(ACCOUNT)).toEqual([CRED_A])
  })

  it('the new-account mark is spent by the first seed', async () => {
    markNewAccount(ACCOUNT, CRED_A)
    const { args } = setup('not-found')
    delete args.deps.isNewAccount
    await resolveMasterSeed(args)
    expect(isNewAccount(ACCOUNT, CRED_A)).toBe(false)
  })

  it('createMasterSeed makes the first seed once the member has said so, and later sessions reuse it', async () => {
    const { args } = setup('not-found')
    const seed = await createMasterSeed(args)
    expect(Array.from(await resolveMasterSeed(args))).toEqual(Array.from(seed))
    expect(Array.from(await createMasterSeed(args))).toEqual(Array.from(seed))
  })

  it.each(['exists-elsewhere', 'unverified', 'records-unreadable'])('createMasterSeed still refuses when the evidence is %s', async (state) => {
    const { store, args } = setup(state)
    await expect(createMasterSeed(args)).rejects.toMatchObject({ code: state })
    expect(store.listCredentials(ACCOUNT)).toEqual([])
  })
})
