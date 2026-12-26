/**
 * Tells everything holding keys derived from the seed to drop them (B-041, B-042).
 *
 * Bitcoin, backup, saved codes and wager encryption each keep derived keys in memory for the life of
 * the page. When this browser starts using another seed, using what they hold would open the wrong
 * wallet. It is announced where the seed is saved, not by the screen that asked: that screen can be
 * closed.
 *
 * Those that also READ with the other saved keys listen for any change to the saved keys instead: a
 * key restored beside the one in use opens things their old list could not. The Bitcoin wallet uses
 * only the key in use, so that does not close it.
 *
 * Other tabs hold keys too, and hear about it from the browser's `storage` event. A tab the browser
 * had put to sleep can miss that event, so each tab also looks when it is shown again.
 */
import { blobStore, heldSeedStore } from './prfKeys'

const seedListeners = new Set()
const savedListeners = new Set()
let changes = 0
/** The ciphertext last seen in use per `account:credential`. One that vanishes is remembered. */
const seen = new Map()
let seenHeld = null

/** Note what is saved now, and which kind of change that is from what was last seen here. */
function look() {
  const found = { inUse: false, saved: false }
  try {
    for (const [key, ct] of Object.entries(blobStore().fingerprints())) {
      if (seen.has(key) && seen.get(key) !== ct) found.inUse = true
      seen.set(key, ct)
    }
  } catch {
    /* Unreadable says nothing about a switch, and every read of it refuses by itself. */
  }
  try {
    const held = heldSeedStore().fingerprint()
    found.saved = seenHeld !== null && seenHeld !== held
    seenHeld = held
  } catch {
    /* the same */
  }
  return found
}

function tell(listeners) {
  for (const listener of [...listeners]) listener()
}

function listen(listeners, listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The key IN USE changed. @returns {() => void} unsubscribe */
export const onSeedChange = (listener) => listen(seedListeners, listener)

/** Any saved key was added, or the one in use changed. @returns {() => void} unsubscribe */
export const onSavedKeysChange = (listener) => listen(savedListeners, listener)

export function announceSeedChange() {
  look()
  changes += 1
  tell(seedListeners)
  tell(savedListeners)
}

/** A key was saved beside the one in use, which stays in use. */
export function announceSavedKeysChange() {
  look()
  tell(savedListeners)
}

function check() {
  const { inUse, saved } = look()
  if (inUse) announceSeedChange()
  else if (saved) announceSavedKeysChange()
}

/** Goes up when the key in use changes. Work that spans a prompt or a request compares it before and after. */
export const seedChangeCount = () => changes

/**
 * Run `read` and refuse what it returns if the key in use changed meanwhile. Without this a holder
 * would store, after everyone dropped theirs, a key it had asked for before the change.
 */
export async function withSteadySeed(read) {
  const before = changes
  const value = await read()
  // Also notes a key this tab just made, which no storage event reports to the tab that wrote it.
  check()
  if (changes !== before) {
    throw new Error('This browser switched to another encryption key in the meantime, so this was stopped. Try again.')
  }
  return value
}

if (typeof window !== 'undefined') {
  look()
  window.addEventListener('storage', check)
  window.addEventListener('pageshow', check)
  document.addEventListener('visibilitychange', check)
}
