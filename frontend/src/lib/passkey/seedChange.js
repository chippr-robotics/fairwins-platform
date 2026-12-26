/**
 * Tells everything holding keys derived from the seed to drop them (B-041).
 *
 * Bitcoin, backup, saved codes and wager encryption each keep derived keys in memory for the life of
 * the page. When this browser starts using a seed, anything they hold may come from an earlier one
 * (its copy can be cleared while the page stays open), and using it would open the wrong wallet.
 * It is announced where the seed is saved, not by the screen that asked: that screen can be closed.
 */
const listeners = new Set()

/** @returns {() => void} unsubscribe */
export function onSeedChange(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function announceSeedChange() {
  for (const listener of [...listeners]) listener()
}
