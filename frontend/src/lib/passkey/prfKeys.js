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

import { nativeCapability, NATIVE_CAPABILITIES } from '../native/runtime'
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

/** A key switch that was not made. `message` is the whole sentence for the member. */
export class KeySwitchRefused extends Error {
  constructor(message, code) {
    super(message)
    this.name = 'KeySwitchRefused'
    this.code = code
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
    /** `account:credential` → ciphertext of the copy in use, to notice another tab changing it. */
    fingerprints() {
      return Object.fromEntries(Object.entries(read()).map(([key, blob]) => [key, blob?.ct]))
    },
  }
}

/**
 * Seeds this passkey holds here beside the one in use: restored from a phrase, or in use before a
 * switch. No entry is ever removed. It has its own storage key: inside the blob map, `listCredentials`
 * would count each entry as another passkey. An entry with `seedId: null` has not been identified.
 */
export function heldSeedStore(storage = globalThis.localStorage) {
  const read = () => readMap(storage, HELD_KEY)
  const keyOf = (account, credentialId) => `${account.toLowerCase()}:${credentialId}`
  return {
    /** Everything that is there, damaged entries too. What is written back must start from this. */
    all(account, credentialId) {
      const entries = read()[keyOf(account, credentialId)] ?? []
      if (!Array.isArray(entries)) throw new EncryptionUnavailable('the saved encryption keys could not be read. Nothing was changed', 'store-unreadable')
      return entries
    },
    /** The entries that can be tried. One without a ciphertext is skipped, and never deleted. */
    list(account, credentialId) {
      return this.all(account, credentialId).filter((e) => typeof e?.ct === 'string')
    },
    /** Does any passkey here hold one for this account? Proof that a seed exists. */
    any(account) {
      return Object.keys(read()).some((k) => k.startsWith(`${account.toLowerCase()}:`))
    },
    /**
     * Compares ciphertexts, not seed names: a damaged entry must not keep a good copy out. A copy
     * that is already here takes the newer name and proof, also when the newer answer is "unknown".
     */
    append(account, credentialId, entry) {
      if (this.list(account, credentialId).some((e) => e.ct === entry.ct)) {
        this.note(account, credentialId, { [entry.ct]: { seedId: entry.seedId, openedAt: entry.openedAt } })
        return false
      }
      const entries = [...this.all(account, credentialId), entry]
      storage.setItem(HELD_KEY, JSON.stringify({ ...read(), [keyOf(account, credentialId)]: entries }))
      return true
    },
    /** Record what opening entries showed: ciphertext → `{seedId?, openedAt}`. Drops and reorders nothing. */
    note(account, credentialId, facts) {
      const entries = this.all(account, credentialId).map((e) => (facts[e?.ct] ? { ...e, ...facts[e.ct] } : e))
      storage.setItem(HELD_KEY, JSON.stringify({ ...read(), [keyOf(account, credentialId)]: entries }))
    },
    /** Every account's saved ciphertexts, to notice another tab adding one. */
    fingerprint() {
      return JSON.stringify(Object.entries(read()).map(([key, list]) => [key, Array.isArray(list) && list.map((e) => e?.ct)]))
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

/** Refuse before any prompt where the app itself cannot ask a passkey for a key (spec 102). */
export function requirePrfHere() {
  const app = nativeCapability(NATIVE_CAPABILITIES.PASSKEY_PRF)
  if (app.state !== 'available') throw new EncryptionUnavailable(app.reason, 'app-cannot')
}

/** Run a PRF-evaluating assertion ceremony. */
async function prfAssertion({ credentialId, deps = {} }) {
  requirePrfHere()
  const assertion = await (deps.getAssertion ?? getAssertion)({
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    credentialId,
    prfSalt: prfSalt(),
    deps,
  })
  if (!assertion.prfOutput) {
    throw new EncryptionUnavailable('this passkey/authenticator does not support deterministic key material (PRF)')
  }
  return assertion
}

async function kekForCredential({ credentialId, deps = {} }) {
  const { prfOutput } = await prfAssertion({ credentialId, deps })
  return kekFromPrfOutput(prfOutput, deps.subtle)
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
  await proveSaved({ kek, store, account, credentialId, deps })
  return seed
}

/**
 * Open the copy just written, from storage, with the key that wrapped it, so that it counts as a spare
 * from the start. That is as good as a later opening: PRF output is a function of the credential and the
 * salt alone (every ceremony requires user verification, on which it also depends), and this key came
 * out of a ceremony with this passkey a moment ago. Failing is no error here: it only stays unproven.
 */
async function proveSaved({ kek, store, account, credentialId, deps }) {
  const blob = store.get(account, credentialId)
  if (!blob) return
  const again = await openActive({ kek, blob, store, account, credentialId, deps }).catch(() => null)
  again?.fill(0)
}

/** Unwrap or say so. NEVER falls through to different keys (no-silent-wrong-keys invariant). */
async function openBlob(kek, blob, deps) {
  try {
    return await unwrapSeed(kek, blob, deps.subtle)
  } catch {
    throw new EncryptionUnavailable('stored key material could not be unlocked with this passkey', 'unlock-failed')
  }
}

/**
 * Open the copy in use, and record which seed it is (copies written before B-041 do not say) and
 * that this passkey opened it. `openedAt` is the only proof that a copy is a usable spare, so a copy
 * that fails to open loses it.
 */
async function openActive({ kek, blob, store, account, credentialId, deps }) {
  const note = (facts) => {
    // Only the copy just tried may be marked: another tab may have written since.
    if (store.get(account, credentialId)?.ct !== blob.ct) return
    try {
      store.set(account, credentialId, { ...blob, ...facts })
    } catch {
      /* Storage is full. The copy stays unproven, or its removal is decided on an older proof. */
    }
  }
  let seed
  try {
    seed = await openBlob(kek, blob, deps)
  } catch (err) {
    if (blob.openedAt) note({ openedAt: undefined })
    withdrawHeldProofs({ account, credentialId, deps })
    throw err
  }
  const id = seedId(seed)
  if (blob.seedId !== id || !blob.openedAt) note({ seedId: id, openedAt: nowIso() })
  return seed
}

/** A passkey that cannot open one copy may not open the rest: none counts until it is opened again. */
function withdrawHeldProofs({ account, credentialId, deps }) {
  const held = deps.held ?? heldSeedStore()
  try {
    const proven = held.list(account, credentialId).filter((e) => e.openedAt)
    if (proven.length > 0) held.note(account, credentialId, Object.fromEntries(proven.map((e) => [e.ct, { openedAt: undefined }])))
  } catch {
    /* Unreadable or full. An unreadable list refuses every removal by itself. */
  }
}

const nowIso = () => new Date().toISOString()

const sameSeed = (a, b) => a.every((byte, i) => byte === b[i])

/**
 * The held entries this key opens, with their seeds. One that does not open is left out, not an error.
 * What was learned about each is recorded, as `openActive` does.
 */
async function openHeld({ kek, entries, held, account, credentialId, deps }) {
  const tried = await Promise.all(
    entries.map(async (entry) => ({ entry, seed: await unwrapSeed(kek, entry, deps.subtle).catch(() => null) }))
  )
  const facts = {}
  for (const { entry, seed } of tried) {
    if (!seed && entry.openedAt) facts[entry.ct] = { openedAt: undefined }
    const id = seed && seedId(seed)
    if (seed && (entry.seedId !== id || !entry.openedAt)) facts[entry.ct] = { seedId: id, openedAt: nowIso() }
  }
  if (Object.keys(facts).length > 0) {
    try {
      held.note(account, credentialId, facts)
    } catch {
      /* Storage is full. */
    }
  }
  return tried.filter((t) => t.seed)
}

async function openCurrent({ account, credentialId, deps }) {
  const store = deps.store ?? blobStore()
  const current = () => {
    const blob = store.get(account, credentialId)
    if (blob) return blob
    throw new EncryptionUnavailable('no key material is registered for this passkey on this account')
  }
  current() // before the prompt: there may be nothing to open
  const kek = await kekForCredential({ credentialId, deps })
  // Read again after it: another tab may have switched keys while the member was looking at it.
  return { kek, seed: await openActive({ kek, blob: current(), store, account, credentialId, deps }) }
}

/** Recover the master seed with one PRF ceremony (returning device or synced credential). */
export async function unwrapMasterSeed({ account, credentialId, deps = {} }) {
  return (await openCurrent({ account, credentialId, deps })).seed
}

/**
 * The seed in use, and every other one this passkey has saved here, with ONE ceremony. The others
 * are for READING what they locked: anything new is locked with `seed` only.
 * @returns {Promise<{seed: Uint8Array, others: Uint8Array[]}>}
 */
export async function unwrapSavedSeeds({ account, credentialId, deps = {} }) {
  const { kek, seed } = await openCurrent({ account, credentialId, deps })
  const held = deps.held ?? heldSeedStore()
  let entries = []
  try {
    entries = held.list(account, credentialId)
  } catch {
    /* A damaged list of other keys is no reason to refuse the one in use. */
  }
  const others = []
  for (const { seed: other } of await openHeld({ kek, entries, held, account, credentialId, deps })) {
    if (![seed, ...others].some((known) => sameSeed(known, other))) others.push(other)
  }
  return { seed, others }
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
    if (sameSeed(held, seed)) return
    throw new EncryptionUnavailable('this passkey already holds a different encryption key', 'different-seed')
  }
  store.set(account, credentialId, blob)
  await proveSaved({ kek, store, account, credentialId, deps })
}

/**
 * Put a seed the member brought back (B-041) under this passkey. It DELETES NOTHING: another seed
 * already here may be the only copy of a funded wallet, so one in use stays in use, and one that no
 * longer opens is kept beside the restored one.
 *
 * @returns {Promise<{outcome: 'active'|'already-active'|'held'|'already-held', otherKey: boolean}>}
 *   `active`: this browser had no copy for this passkey, and this is now the one in use. `held`: a
 *   different one is in use and stays in use; this one was added beside it. `otherKey`: another
 *   passkey here holds a different seed, or one that cannot be identified without that passkey.
 *   `keptUnopened` is set when the copy that was in use did not open and was kept.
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
    await proveSaved({ kek, store, account, credentialId, deps })
    return done('active')
  }
  const active = await openOrNull(openActive({ kek, blob: existing, store, account, credentialId, deps }))
  if (!active) {
    replaceActive({ account, credentialId, expected: existing, keep: keptCopy(existing, null), next: blob, store, held })
    await proveSaved({ kek, store, account, credentialId, deps })
    return { ...done('active'), keptUnopened: true }
  }
  if (sameSeed(active, seed)) return done('already-active')
  const saved = await openHeld({ kek, entries: held.list(account, credentialId), held, account, credentialId, deps })
  if (saved.some((s) => sameSeed(s.seed, seed))) return done('already-held')
  held.append(account, credentialId, { ...blob, addedAt: nowIso(), source: 'phrase' })
  const written = held.list(account, credentialId).filter((e) => e.ct === blob.ct)
  // As `proveSaved` does.
  for (const again of await openHeld({ kek, entries: written, held, account, credentialId, deps })) again.seed.fill(0)
  return done('held')
}

/** `null` for a copy this passkey cannot open. Any other failure is still a failure. */
async function openOrNull(opening) {
  try {
    return await opening
  } catch (err) {
    if (err?.code === 'unlock-failed') return null
    throw err
  }
}

/** The held entry for a copy that is about to stop being the one in use. Its ciphertext is unchanged. */
function keptCopy(blob, seed) {
  return {
    ...blob,
    // A copy nobody could open is not known to be any seed, whatever it says about itself.
    seedId: seed ? seedId(seed) : null,
    openedAt: seed ? nowIso() : undefined,
    addedAt: nowIso(),
    source: seed ? 'switch' : 'unopened',
  }
}

/**
 * Make `next` the copy in use. No `await` in here: nothing else in this tab runs between the check
 * and the writes. The old copy is saved AND read back before the new one is written, so stopping at
 * any step leaves an extra copy, never one fewer.
 */
function replaceActive({ account, credentialId, expected, keep, next, store, held }) {
  const inUse = () => store.get(account, credentialId)
  if (inUse()?.ct !== expected?.ct) {
    throw new KeySwitchRefused(
      'The encryption key in use here changed in the meantime, maybe in another tab. Nothing was switched. Start again.',
      'changed'
    )
  }
  const same = (a, b) => a?.ct === b.ct && a.iv === b.iv
  try {
    if (keep) {
      held.append(account, credentialId, keep)
      if (!held.list(account, credentialId).some((e) => same(e, keep))) throw new Error('not kept')
    }
    store.set(account, credentialId, next)
    if (!same(inUse(), next)) throw new Error('not saved')
  } catch {
    throw new KeySwitchRefused(
      'This browser could not save the change. No saved key was deleted. Check which key is in use before you go on.',
      'not-saved'
    )
  }
}

const refOf = (entry) => entry.seedId ?? entry.ct

/**
 * The keys this passkey has here, without opening any. `ref` names a saved one for `planSwitch`.
 * Throws when the store cannot be read.
 * @returns {{inUse: {seedId: string|null}|null, saved: Array<{ref: string, seedId: string|null, addedAt?: string}>}}
 */
export function listSavedKeys({ account, credentialId, deps = {} }) {
  const inUse = (deps.store ?? blobStore()).get(account, credentialId)
  const saved = new Map()
  for (const entry of (deps.held ?? heldSeedStore()).list(account, credentialId)) {
    if (entry.ct === inUse?.ct || saved.has(refOf(entry))) continue
    saved.set(refOf(entry), { ref: refOf(entry), seedId: entry.seedId ?? null, addedAt: entry.addedAt })
  }
  return { inUse: inUse ? { seedId: inUse.seedId ?? null } : null, saved: [...saved.values()] }
}

/**
 * Open the key in use and a saved one with one ceremony, and work out the switch. Switches nothing.
 * The caller must wipe both seeds. `plan` holds ciphertext only, so it can wait for the member.
 * @returns {Promise<{chosen: Uint8Array, current: Uint8Array|null, plan: object}>} `current` is null
 *   when there is no key in use, or this passkey cannot open it
 */
export async function planSwitch({ account, credentialId, ref, deps = {} }) {
  const store = deps.store ?? blobStore()
  const held = deps.held ?? heldSeedStore()
  // By ciphertext too: opening an unnamed entry names it, and the caller still has the old `ref`.
  const wanted = () => held.list(account, credentialId).filter((e) => refOf(e) === ref || e.ct === ref)
  store.get(account, credentialId)
  if (wanted().length === 0) throw new KeySwitchRefused('That key is no longer in the list. Nothing was changed.', 'gone')
  const kek = await kekForCredential({ credentialId, deps })
  const inUse = store.get(account, credentialId)
  const [found] = await openHeld({ kek, entries: wanted(), held, account, credentialId, deps })
  if (!found) {
    throw new KeySwitchRefused(
      'This passkey cannot open that key, so nothing was changed. If you wrote its phrase down, restore it from the phrase.',
      'cannot-open'
    )
  }
  const { entry, seed: chosen } = found
  const current = inUse && (await openOrNull(openActive({ kek, blob: inUse, store, account, credentialId, deps })))
  if (current && sameSeed(current, chosen)) {
    current.fill(0)
    chosen.fill(0)
    throw new KeySwitchRefused('This browser already uses that key. Nothing was changed.', 'already-in-use')
  }
  const plan = {
    account,
    credentialId,
    expected: inUse,
    keep: inUse && keptCopy(inUse, current),
    next: { v: entry.v, iv: entry.iv, ct: entry.ct, seedId: seedId(chosen), openedAt: nowIso() },
  }
  return { chosen, current, plan }
}

/** Carry out a plan. The chosen copy STAYS in the saved list too. */
export function applySwitch(plan, deps = {}) {
  const store = deps.store ?? blobStore()
  const held = deps.held ?? heldSeedStore()
  replaceActive({ ...plan, store, held })
}

function copiesOf(account, credentialId, store, held) {
  const active = store.get(account, credentialId)
  return [...(active ? [active] : []), ...held.all(account, credentialId)]
}

/** Which seeds are wrapped for this passkey here. `null` for a copy that does not say which it is. */
const seedIdsHeldBy = (...of) => copiesOf(...of).map((copy) => copy?.seedId ?? null)

/** Only those this passkey has opened in this browser, and has not failed to open since. */
const provenSeedIds = (...of) => copiesOf(...of).filter((copy) => copy?.seedId && copy.openedAt).map((copy) => copy.seedId)

/**
 * Would losing this passkey lose a seed? Counts SEEDS, not copies: two passkeys in one browser can
 * hold different ones (B-038), and then neither is a spare of the other. Only passkeys that will
 * still control the account count, and only copies they have OPENED here: a name says what was put in,
 * not that this passkey can still get it out. A held copy counts too: its passkey can switch to it.
 * Throws when the store cannot be read.
 *
 * @param {string[]} remaining credential ids of the passkeys that stay controllers
 */
export function holdsOnlyCopy({ account, credentialId, remaining = [], deps = {} }) {
  const store = deps.store ?? blobStore()
  const held = deps.held ?? heldSeedStore()
  const mine = seedIdsHeldBy(account, credentialId, store, held)
  const spares = new Set(
    remaining.filter((id) => id && id !== credentialId).flatMap((id) => provenSeedIds(account, id, store, held))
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
  const app = nativeCapability(NATIVE_CAPABILITIES.PASSKEY_PRF)
  if (app.state !== 'available') return app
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
