/**
 * Is this seed the one the account has used? (B-041)
 *
 * A phrase can be valid, for the right account, and still not be the key behind the member's backup:
 * an account can have had two (B-038). So before a restore is saved, the seed is compared with every
 * public trace a seed leaves, and the member is told what matched, what did not, and what could not
 * be read. A Bitcoin wallet leaves none, so nothing here speaks for it.
 */
import { deriveKeyPairFromSeed } from '../../utils/crypto/envelopeEncryption'
import { getNetwork } from '../../config/networks'
import { fetchByCid } from '../../utils/ipfsService'
import { isBackupAvailable, readPointer } from '../backup/backupRegistry'
import { BACKUP_FORMAT, BACKUP_VERSION, decryptBundle, deriveKeyFromSeed } from '../backup/backupCrypto'
import { keyRegistryChains, readRegisteredKey } from './seedEvidence'

export const CHECK_DEADLINE_MS = 10_000

const toHex = (bytes) => `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`

async function checkRegisteredKey(account, publicKey, { id, address }) {
  const published = (await readRegisteredKey(account, id, address)).toLowerCase()
  if (published === '0x') return 'none'
  if (published.length !== 66) return 'unreadable'
  return published === publicKey ? 'match' : 'differs'
}

async function checkBackup(account, key) {
  const cid = await readPointer(account)
  if (cid === null) return 'unreadable'
  if (!cid) return 'none'
  const envelope = await fetchByCid(cid)
  // Not a backup we can read at all is a failed check, not a different key.
  if (envelope?.format !== BACKUP_FORMAT || envelope.version !== BACKUP_VERSION) return 'unreadable'
  try {
    decryptBundle(key, envelope)
    return 'match'
  } catch {
    return 'differs'
  }
}

/**
 * @returns {Promise<Array<{kind: 'registered-key'|'backup', network?: string,
 *   state: 'match'|'differs'|'none'|'unreadable'}>>} never rejects; a late answer is `unreadable`
 */
export async function checkSeed({ account, seed, deadlineMs = CHECK_DEADLINE_MS }) {
  const publicKey = toHex(deriveKeyPairFromSeed(seed).publicKey)
  const backupKey = deriveKeyFromSeed(seed)
  const checks = keyRegistryChains().map((chain) => ({
    about: { kind: 'registered-key', network: getNetwork(chain.id)?.name ?? `chain ${chain.id}` },
    run: () => checkRegisteredKey(account, publicKey, chain),
  }))
  if (isBackupAvailable()) checks.push({ about: { kind: 'backup' }, run: () => checkBackup(account, backupKey) })

  return Promise.all(
    checks.map(async ({ about, run }) => {
      let timer
      const late = new Promise((resolve) => {
        timer = setTimeout(() => resolve('unreadable'), deadlineMs)
      })
      const state = await Promise.race([Promise.resolve().then(run).catch(() => 'unreadable'), late])
      clearTimeout(timer)
      return { ...about, state }
    })
  )
}
