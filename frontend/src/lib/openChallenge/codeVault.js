/**
 * Open-challenge claim-code recovery vault (feature 024 follow-up).
 *
 * Open challenges derive everything — discovery, terms key, acceptance signature — from a random four-word
 * code shown to the creator exactly once. If the creator loses it they can't re-read, re-share, or recover
 * the challenge. This vault keeps an at-rest-encrypted copy of the code so the creator can recover it later.
 *
 * The vault is stored in localStorage, scoped per wallet address, and encrypted with a key derived from a
 * wallet signature over a domain-separated message — so it's readable only with the SAME wallet (no
 * passphrase to remember), and never leaves the device. Reuses the audited ChaCha20-Poly1305 primitives
 * (the same approach the address-book backup used before issue #1550 moved that one to plain text;
 * this vault holds claim secrets and stays encrypted).
 */

import { concat, keccak256, stringToBytes, toBytes } from 'viem'
import { encryptJson, decryptJson, utf8ToBytes } from '../../utils/crypto/primitives'

const STORAGE_PREFIX = 'fairwins.ocCodeVault.'
const VAULT_FORMAT = 'fairwins-oc-code-vault'
const VAULT_VERSION = 1
const VAULT_ALG = 'chacha20poly1305'

// Domain tag keeps the vault key independent from any other wallet-derived key.
const VAULT_KEY_DOMAIN = 'FairWins/open-challenge/code-vault/v1'

/** Message the wallet signs to unlock the vault. Stable, so the same wallet always derives the same key. */
export const CODE_VAULT_SIGN_MESSAGE =
  'FairWins — unlock the encrypted backup of your open-challenge codes on this device.'

/** Derive the 32-byte vault key from a raw signature (no wallet popup). */
export function deriveVaultKey(signature) {
  if (!signature) throw new Error('deriveVaultKey: signature required')
  return toBytes(keccak256(stringToBytes(VAULT_KEY_DOMAIN + signature)))
}

/**
 * Derive the 32-byte vault key from a passkey account's PRF master seed (spec 041) — the login-method-agnostic
 * twin of {@link deriveVaultKey}. Same domain tag keeps it independent from other seed-derived keys, and the
 * seed is deterministic per account so the same passkey account always unlocks the same on-device vault.
 * @param {Uint8Array} seed - 32-byte master seed
 */
export function deriveVaultKeyFromSeed(seed) {
  if (!seed) throw new Error('deriveVaultKeyFromSeed: seed required')
  return toBytes(keccak256(concat([stringToBytes(VAULT_KEY_DOMAIN), seed])))
}

function storageKey(address) {
  return `${STORAGE_PREFIX}${String(address).toLowerCase()}`
}

// AAD binds the envelope header so a tampered format/version fails authentication.
function aad() {
  return utf8ToBytes(`${VAULT_FORMAT}:${VAULT_VERSION}`)
}

function readEnvelope(address) {
  try {
    const raw = localStorage.getItem(storageKey(address))
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function writeEnvelope(address, envelope) {
  localStorage.setItem(storageKey(address), JSON.stringify(envelope))
}

/** True if this device holds any saved codes for the wallet (no key needed — doesn't decrypt). */
export function hasVault(address) {
  if (!address) return false
  return Boolean(readEnvelope(address))
}

/**
 * Read the wallet's raw at-rest vault envelope (opaque ciphertext) without decrypting it.
 * Used by the spec-032 cross-device backup layer (syncedObjects): the envelope is already
 * encrypted under this account's key material, and the SAME account (passkey master seed or
 * wallet signature) re-derives that key on any device — so restoring the blob elsewhere makes
 * the codes recoverable without ever exposing them to the backup channel in cleartext. Returns
 * null when nothing is saved on this device.
 */
export function readVaultEnvelope(address) {
  if (!address) return null
  return readEnvelope(address)
}

/**
 * Write a raw vault envelope for the wallet (the inverse of {@link readVaultEnvelope}), used by
 * the spec-032 restore path. The envelope must be one produced by this module for this account —
 * it stays encrypted at rest and is only openable with the account's key material.
 */
export function writeVaultEnvelope(address, envelope) {
  if (!address || !envelope) return
  writeEnvelope(address, envelope)
}

/*
 * One account can have codes locked with different keys: a passkey account can switch encryption keys
 * (B-042). An envelope locked with another key is kept, unchanged, in `older` inside the newest one,
 * so it is never re-locked and the spec-032 backup carries all of them.
 */
function sealedParts(address) {
  const env = readEnvelope(address)
  if (!env) return []
  const { older, ...top } = env
  return [top, ...(Array.isArray(older) ? older : [])].filter((part) => part?.nonce && part?.ciphertext)
}

/** Each part with the entries and the key that opens it, or neither. */
function openParts(address, keys) {
  return sealedParts(address).map((part) => {
    for (const key of keys) {
      try {
        const payload = decryptJson(key, part.nonce, part.ciphertext, aad())
        return { part, key, entries: Array.isArray(payload?.entries) ? payload.entries : [] }
      } catch {
        /* another key's */
      }
    }
    return { part, key: null, entries: [] }
  })
}

function seal(key, entries) {
  const { nonce, ciphertext } = encryptJson(key, { type: VAULT_FORMAT, entries }, aad())
  return { format: VAULT_FORMAT, version: VAULT_VERSION, alg: VAULT_ALG, nonce, ciphertext }
}

function writeParts(address, [top, ...older]) {
  writeEnvelope(address, older.length > 0 ? { ...top, older } : top)
}

/** Newest first, one per code. */
function mergeEntries(opened) {
  const lists = opened.map((o) => o.entries).filter((list) => list.length > 0)
  if (lists.length < 2) return lists[0] ?? []
  const seen = new Set()
  return lists
    .flat()
    .sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0))
    .filter((e) => !seen.has(String(e.code)) && seen.add(String(e.code)))
}

/** Is anything saved here locked with a key that is not among these? */
export function hasLockedEntries(address, key, others = []) {
  return openParts(address, [key, ...others]).some((o) => !o.key)
}

/**
 * Read and decrypt the saved code entries for a wallet. Returns [] when nothing is stored.
 * Throws a friendly error when envelopes exist but none opens (wrong wallet / corrupt).
 * @param {Uint8Array} key the key in use
 * @param {Uint8Array[]} [others] other keys to try, for reading only
 */
export function readEntries(address, key, others = []) {
  const opened = openParts(address, [key, ...others])
  if (opened.length > 0 && opened.every((o) => !o.key)) {
    throw new Error('Could not unlock your saved codes — this backup may belong to a different wallet.')
  }
  return mergeEntries(opened)
}

/**
 * Add (or refresh) one saved code, locked with `key`. De-duplicates by code so re-saving the same challenge
 * updates in place rather than piling up. Newest first. Returns the updated entry list.
 */
export function addEntry(address, key, entry, others = []) {
  if (!entry?.code) throw new Error('addEntry: a code is required')
  const opened = openParts(address, [key])
  const mine = opened.find((o) => o.key)
  const code = String(entry.code)
  const next = [
    { ...entry, code, savedAt: Date.now() },
    ...(mine?.entries ?? []).filter((e) => String(e.code) !== code),
  ]
  writeParts(address, [seal(key, next), ...opened.filter((o) => o !== mine).map((o) => o.part)])
  return readEntries(address, key, others)
}

/** Remove a saved code by its code string, wherever it is, keeping each part's own key. Returns the updated list. */
export function removeEntry(address, key, code, others = []) {
  readEntries(address, key, others) // refuses when nothing opens
  const isIt = (e) => String(e.code) === String(code)
  const parts = openParts(address, [key, ...others]).map((o) =>
    o.entries.some(isIt) ? seal(o.key, o.entries.filter((e) => !isIt(e))) : o.part
  )
  if (parts.length > 0) writeParts(address, parts)
  return readEntries(address, key, others)
}
