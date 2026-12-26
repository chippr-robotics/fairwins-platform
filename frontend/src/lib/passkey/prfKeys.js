/**
 * PRF key derivation & master-seed wrapping (spec 041, T022) — implements
 * contracts/key-derivation.md exactly:
 *
 *   PRF(SALT_FAIRWINS_V1) → HKDF-SHA256(info="fairwins-kek-v1") → KEK
 *   masterSeed (random 32B, per account, memory-only)
 *   wrappedSeed[credential] = AES-GCM(KEK, masterSeed)   → this browser's storage ONLY
 *   derived keys = existing derivation stack fed from masterSeed
 *
 * Invariants (tested in prfKeys.test.js):
 *  - the seed is never persisted/logged/transmitted — wrapped blobs only;
 *  - same account ⇒ same seed on every controller with a blob;
 *  - blobs do NOT travel between browsers yet, so a missing blob is never read as "no seed exists"
 *    (seedEvidence.js, B-038);
 *  - a credential without a blob gets 'unavailable', NEVER wrong keys;
 *  - device-dependent degradation (clarification Q1): non-PRF authenticators
 *    keep full transaction capability, encrypted features gate off honestly.
 */

import { getAssertion } from './credentials'
import { seedId } from './seedId'

// Fixed, versioned PRF evaluation point — same governance as the existing
// "FairWins Market Encryption Terms v2" constant (utils/crypto/constants.js).
export const SALT_FAIRWINS_V1 = new TextEncoder().encode('fairwins.prf.salt.v1')
const HKDF_INFO = new TextEncoder().encode('fairwins-kek-v1')
const BLOBS_KEY = 'fairwins.passkey.wrappedSeeds.v1'
const HELD_KEY = 'fairwins.passkey.heldSeeds.v1'

export class EncryptionUnavailable extends Error {
  /**
   * @param {string} reason sentence for the member
   * @param {string} [code] which state this is (see `resolveMasterSeed`); the NAME stays the same
   *   for all of them because the membership purchase completes on it.
   * @param {{canCreate?: boolean}} [opts] the member may be asked whether to make a first seed
   */
  constructor(reason, code = 'unavailable', { canCreate = false } = {}) {
    super(`Encrypted features are unavailable: ${reason}`)
    this.name = 'EncryptionUnavailable'
    this.reason = reason
    this.code = code
    this.canCreate = canCreate
  }
}

/** Normalized 32-byte PRF salt (WebAuthn wants a BufferSource of the eval point). */
export function prfSalt() {
  const salt = new Uint8Array(32)
  salt.set(SALT_FAIRWINS_V1.slice(0, 32))
  return salt
}

async function kekFromPrfOutput(prfOutput, subtle = globalThis.crypto?.subtle) {
  const ikm = await subtle.importKey('raw', prfOutput, 'HKDF', false, ['deriveKey'])
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: HKDF_INFO },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

// A map we cannot read is NOT an empty map. Treating it as `{}` let the next write replace every
// account's wrapped seeds in this browser with one entry (B-038). Refuse, and leave it in place.
function readMap(storage, key) {
  let map
  try {
    map = JSON.parse(storage.getItem(key) || '{}')
  } catch {
    map = null
  }
  if (!map || typeof map !== 'object' || Array.isArray(map)) {
    throw new EncryptionUnavailable(
      'the encryption keys saved in this browser could not be read. Nothing was changed. ' +
        'Do not clear this browser’s data',
      'store-unreadable'
    )
  }
  return map
}

/**
 * Blob store: this browser's localStorage. Nothing replicates it to another device today, and it
 * is absent from the spec-032 backup (which is itself encrypted under a key from this seed).
 */
export function blobStore(storage = globalThis.localStorage) {
  const read = () => readMap(storage, BLOBS_KEY)
  return {
    get(account, credentialId) {
      return read()[`${account.toLowerCase()}:${credentialId}`] ?? null
    },
    set(account, credentialId, blob) {
      const all = read()
      all[`${account.toLowerCase()}:${credentialId}`] = blob
      storage.setItem(BLOBS_KEY, JSON.stringify(all))
    },
    delete(account, credentialId) {
      const all = read()
      delete all[`${account.toLowerCase()}:${credentialId}`]
      storage.setItem(BLOBS_KEY, JSON.stringify(all))
    },
    listCredentials(account) {
      const prefix = `${account.toLowerCase()}:`
      return Object.keys(read())
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length))
    },
  }
}

/**
 * Seeds restored while a DIFFERENT one was already in use here. Append-only, and in its own key:
 * inside the blob map, `listCredentials` would count each entry as another passkey.
 */
export function heldSeedStore(storage = globalThis.localStorage) {
  const read = () => readMap(storage, HELD_KEY)
  const keyOf = (account, credentialId) => `${account.toLowerCase()}:${credentialId}`
  return {
    list(account, credentialId) {
      const entries = read()[keyOf(account, credentialId)] ?? []
      if (!Array.isArray(entries)) throw new EncryptionUnavailable('the saved encryption keys could not be read. Nothing was changed', 'store-unreadable')
      return entries
    },
    /** Does any passkey here hold one for this account? Proof that a seed exists. */
    any(account) {
      return Object.keys(read()).some((k) => k.startsWith(`${account.toLowerCase()}:`))
    },
    append(account, credentialId, entry) {
      const entries = this.list(account, credentialId)
      if (entries.some((e) => e.seedId === entry.seedId)) return false
      storage.setItem(HELD_KEY, JSON.stringify({ ...read(), [keyOf(account, credentialId)]: [...entries, entry] }))
      return true
    },
  }
}

const toB64 = (u8) => btoa(String.fromCharCode(...u8))
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

/** `seedId` names the seed, so copies can be compared without opening them. */
async function wrapSeed(kek, seed, subtle = globalThis.crypto?.subtle) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, kek, seed))
  return { v: 1, iv: toB64(iv), ct: toB64(ct), seedId: seedId(seed) }
}

async function unwrapSeed(kek, blob, subtle = globalThis.crypto?.subtle) {
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(blob.iv) }, kek, fromB64(blob.ct))
  return new Uint8Array(pt)
}

/** Run a PRF-evaluating assertion ceremony and derive the credential's KEK. */
async function kekForCredential({ credentialId, deps = {} }) {
  const assertion = await (deps.getAssertion ?? getAssertion)({
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    credentialId,
    prfSalt: prfSalt(),
    deps,
  })
  if (!assertion.prfOutput) {
    throw new EncryptionUnavailable('this passkey/authenticator does not support deterministic key material (PRF)')
  }
  return kekFromPrfOutput(assertion.prfOutput, deps.subtle)
}

/**
 * Make a NEW random master seed and wrap it for this credential. Returns the seed (memory-only).
 *
 * Only `encryption.js` calls this, after deciding that a new seed is right. It never replaces an
 * existing one: the store is read again AFTER the ceremony, because another tab may have finished
 * first while the member was looking at the prompt. In that case that seed is the account's, and
 * it is what this returns.
 */
export async function initMasterSeed({ account, credentialId, deps = {} }) {
  const store = deps.store ?? blobStore()
  if (store.get(account, credentialId)) {
    throw new Error('initMasterSeed: this passkey already has key material — use unwrapMasterSeed')
  }
  const seed = crypto.getRandomValues(new Uint8Array(32))
  const kek = await kekForCredential({ credentialId, deps })
  const blob = await wrapSeed(kek, seed, deps.subtle)
  const raced = store.get(account, credentialId)
  if (raced) return openActive({ kek, blob: raced, store, account, credentialId, deps })
  store.set(account, credentialId, blob)
  return seed
}

/** Unwrap or say so. NEVER falls through to different keys (no-silent-wrong-keys invariant). */
async function openBlob(kek, blob, deps) {
  try {
    return await unwrapSeed(kek, blob, deps.subtle)
  } catch {
    throw new EncryptionUnavailable('stored key material could not be unlocked with this passkey', 'unlock-failed')
  }
}

/** Open the copy in use, and record which seed it is: copies written before B-041 do not say. */
async function openActive({ kek, blob, store, account, credentialId, deps }) {
  const seed = await openBlob(kek, blob, deps)
  const id = seedId(seed)
  // Only the copy just opened may be labelled: another tab may have written since.
  if (blob.seedId !== id && store.get(account, credentialId)?.ct === blob.ct) {
    try {
      store.set(account, credentialId, { ...blob, seedId: id })
    } catch {
      /* Storage is full. The copy stays unlabelled, which only makes a removal more careful. */
    }
  }
  return seed
}

/** Recover the master seed with one PRF ceremony (returning device or synced credential). */
export async function unwrapMasterSeed({ account, credentialId, deps = {} }) {
  const store = deps.store ?? blobStore()
  const blob = store.get(account, credentialId)
  if (!blob) {
    throw new EncryptionUnavailable('no key material is registered for this passkey on this account')
  }
  const kek = await kekForCredential({ credentialId, deps })
  return openActive({ kek, blob, store, account, credentialId, deps })
}

/**
 * Grant an additional controller access to the SAME master seed (FR-012):
 * an existing session (already holding the seed) wraps it under the new
 * credential's PRF-derived KEK. Refuses to replace a DIFFERENT seed: it may be the only copy.
 */
export async function wrapForController({ account, seed, credentialId, deps = {} }) {
  const store = deps.store ?? blobStore()
  const kek = await kekForCredential({ credentialId, deps })
  const blob = await wrapSeed(kek, seed, deps.subtle)
  const existing = store.get(account, credentialId)
  if (existing) {
    const held = await openActive({ kek, blob: existing, store, account, credentialId, deps })
    if (held.every((byte, i) => byte === seed[i])) return
    throw new EncryptionUnavailable('this passkey already holds a different encryption key', 'different-seed')
  }
  store.set(account, credentialId, blob)
}

/**
 * Put a seed the member brought back (B-041) under this passkey. It REPLACES NOTHING: another seed
 * already here may be the only copy of a funded wallet.
 *
 * @returns {Promise<{outcome: 'active'|'already-active'|'held'|'already-held', otherKey: boolean}>}
 *   `active`: this browser had no copy for this passkey, and this is now the one in use. `held`: a
 *   different one is in use and stays in use; this one was added beside it. `otherKey`: another
 *   passkey here holds a different seed, or one that cannot be identified without that passkey.
 */
export async function restoreMasterSeed({ account, credentialId, seed, deps = {} }) {
  const store = deps.store ?? blobStore()
  const held = deps.held ?? heldSeedStore()
  // An unreadable store refuses here, before the member is asked for their passkey.
  store.get(account, credentialId)
  held.list(account, credentialId)
  const kek = await kekForCredential({ credentialId, deps })
  const blob = await wrapSeed(kek, seed, deps.subtle)
  // Read before anything is written: this can throw, and by then "nothing was changed" must be true.
  const otherKey = store
    .listCredentials(account)
    .some((id) => id !== credentialId && seedIdsHeldBy(account, id, store, held).some((s) => s !== blob.seedId))
  const done = (outcome) => ({ outcome, otherKey })
  // Read AFTER the last await before the write: another tab may have saved a copy meanwhile.
  const existing = store.get(account, credentialId)
  if (!existing) {
    store.set(account, credentialId, blob)
    return done('active')
  }
  const active = await openActive({ kek, blob: existing, store, account, credentialId, deps })
  if (active.every((byte, i) => byte === seed[i])) return done('already-active')
  const entry = { ...blob, addedAt: new Date().toISOString(), source: 'phrase' }
  return done(held.append(account, credentialId, entry) ? 'held' : 'already-held')
}

/** Which seeds are wrapped for this passkey here. `null` for a copy that does not say which it is. */
function seedIdsHeldBy(account, credentialId, store, held) {
  const active = store.get(account, credentialId)
  return [...(active ? [active] : []), ...held.list(account, credentialId)].map((copy) => copy?.seedId ?? null)
}

/**
 * Would losing this passkey lose a seed? Counts SEEDS, not copies: two passkeys in one browser can
 * hold different ones (B-038), and then neither is a spare of the other. Only passkeys that will
 * still control the account count as spares, and a copy that does not say which seed it is counts
 * as a different one. So does a HELD copy: nothing can switch to one yet (B-042), so the member
 * would be left unable to open that seed. Throws when the store cannot be read.
 *
 * @param {string[]} remaining credential ids of the passkeys that stay controllers
 */
export function holdsOnlyCopy({ account, credentialId, remaining = [], deps = {} }) {
  const store = deps.store ?? blobStore()
  const held = deps.held ?? heldSeedStore()
  const mine = seedIdsHeldBy(account, credentialId, store, held)
  const spares = new Set(
    remaining.filter((id) => id && id !== credentialId).map((id) => store.get(account, id)?.seedId)
  )
  return mine.some((id) => id === null || !spares.has(id))
}

/**
 * Revoke a controller's key access (paired with the on-chain owner removal — FR-020). Call it only
 * once that removal is on chain. A copy `holdsOnlyCopy` cannot find a spare of is KEPT: it is
 * unreadable without the removed passkey, and deleting it could destroy the only copy of a seed.
 * @param {string[]} remaining credential ids of the passkeys that stay controllers; none named, none counted
 * @returns {boolean} whether a copy was deleted
 */
export function revokeController({ account, credentialId, remaining = [], deps = {} }) {
  const store = deps.store ?? blobStore()
  if (!store.get(account, credentialId) || holdsOnlyCopy({ account, credentialId, remaining, deps })) return false
  store.delete(account, credentialId)
  return true
}

/**
 * Encryption capability for the FR-012 degradation UI:
 *   { state: 'available' } — this credential holds a wrapped seed
 *   { state: 'uninitialized' } — account has no key material yet (fresh account)
 *   { state: 'unavailable', reason } — non-PRF authenticator or no blob for
 *     this credential; transactions unaffected, encrypted features gated off.
 */
export function capability({ account, credentialId, prfCapable, deps = {} }) {
  if (!credentialId) {
    return { state: 'unavailable', reason: 'No passkey is bound to this session. Sign in again.' }
  }
  // `undefined` is a passkey created on another device: nobody has asked it, so let the ceremony say.
  if (prfCapable === false) {
    return {
      state: 'unavailable',
      reason: 'This device cannot derive deterministic key material (WebAuthn PRF unsupported).',
    }
  }
  // Called while rendering, so an unreadable store is an answer here rather than a throw.
  try {
    const store = deps.store ?? blobStore()
    if (store.listCredentials(account).length === 0) return { state: 'uninitialized' }
    if (store.get(account, credentialId)) return { state: 'available' }
  } catch (err) {
    return { state: 'unavailable', reason: err.message }
  }
  return {
    state: 'unavailable',
    reason: 'This passkey does not hold this account’s encryption key in this browser. Sign in with the passkey you first set it up with, or restore the key under Recovery ▸ Encryption key phrase.',
  }
}
