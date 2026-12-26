/**
 * A short public name for a master seed (B-041).
 *
 * An account can end up with two seeds (B-038), and what one seed derived must never be read with
 * the other. This says "same seed or not" without the seed: it is one-way, and 64 bits of a hash
 * of 256 random bits reveal nothing usable. It is written beside held seeds and Bitcoin ledgers in
 * this browser's storage, so the info string is PERMANENT: changing it orphans both.
 */
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'

const SEED_ID_INFO = new TextEncoder().encode('fairwins-seed-id-v1')

/** @param {Uint8Array} seed 32 bytes @returns {string} 16 hex characters */
export function seedId(seed) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error('seedId: a 32-byte seed is required')
  const out = hkdf(sha256, seed, new Uint8Array(32), SEED_ID_INFO, 8)
  return Array.from(out, (b) => b.toString(16).padStart(2, '0')).join('')
}
