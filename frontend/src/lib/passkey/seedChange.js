/**
 * Tells everything holding keys derived from the seed to drop them (B-041, B-042).
 *
 * Bitcoin, backup, saved codes and wager encryption each keep derived keys in memory for the life of
 * the page. When this browser starts using another seed, using what they hold would open the wrong
 * wallet. It is announced where the seed is saved, not by the screen that asked: that screen can be
 * closed.
 *
 * Other tabs hold keys too, and hear about it from the browser's `storage` event. A tab the browser
 * had put to sleep can miss that event, so each tab also looks when it is shown again.
 */
import { blobStore } from './prfKeys'

const listeners = new Set()
let changes = 0
/** The ciphertext last seen in use per `account:credential`. One that vanishes is remembered. */
const seen = new Map()

/** Note what is in use now. True when a copy already seen here was replaced by a different one. */
function look() {
  let now
  try {
    now = blobStore().fingerprints()
  } catch {
    return false // Unreadable says nothing about a switch, and every read of it refuses by itself.
  }
  let replaced = false
  for (const [key, ct] of Object.entries(now)) {
    if (seen.has(key) && seen.get(key) !== ct) replaced = true
    seen.set(key, ct)
  }
  return replaced
}

/** @returns {() => void} unsubscribe */
export function onSeedChange(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function announceSeedChange() {
  look()
  changes += 1
  for (const listener of [...listeners]) listener()
}

/** Goes up with every change. Work that spans a prompt or a request compares it before and after. */
export const seedChangeCount = () => changes

/**
 * Run `read` and refuse what it returns if the key in use changed meanwhile. Without this a holder
 * would store, after everyone dropped theirs, a key it had asked for before the change.
 */
export async function withSteadySeed(read) {
  const before = changes
  const value = await read()
  if (changes !== before) {
    throw new Error('This browser switched to another encryption key in the meantime, so this was stopped. Try again.')
  }
  return value
}

if (typeof window !== 'undefined') {
  look()
  const check = () => {
    if (look()) announceSeedChange()
  }
  window.addEventListener('storage', check)
  window.addEventListener('pageshow', check)
  document.addEventListener('visibilitychange', check)
}
