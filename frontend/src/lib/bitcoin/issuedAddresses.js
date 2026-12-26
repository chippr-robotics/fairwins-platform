/**
 * The Bitcoin addresses of the key IN USE, read without opening it (B-042).
 *
 * Portfolio and Stamps show Bitcoin without a passkey prompt, from the ledger of the wallet last
 * opened here. After an encryption key switch that is the other key's wallet, until the new one is
 * opened. Its balance must not be shown as this one's.
 */
import { listSavedKeys } from '../passkey/prfKeys'
import { sessionCredential } from '../passkey/sessionCredential'

/** What is known about the key in use: `null` when nothing names it, and then nothing can be compared. */
export function keyInUse(account) {
  try {
    const { inUse, saved } = listSavedKeys({ account, credentialId: sessionCredential(account).credentialId })
    return inUse?.seedId ? { seedId: inUse.seedId, only: saved.length === 0 } : null
  } catch {
    return null
  }
}

/**
 * @param {ReturnType<typeof keyInUse>} key
 * @returns {Array|null} the issued addresses, or `null` when those saved here are another key's (or
 *   nobody can tell whose) and the wallet has to be unlocked first
 */
export function issuedByKeyInUse({ store, account, networkId, key }) {
  const ledger = store.get(account, networkId)
  if (!key || ledger.seedId === key.seedId) return ledger.issued
  // Before anything is concluded from the other ledger, an empty one included.
  const own = store.parked(account, networkId, key.seedId)
  if (own?.issued) return own.issued
  if (ledger.issued.length === 0) return []
  // A ledger from before they were per key names none. With one key here it can only be that one's.
  return !ledger.seedId && key.only ? ledger.issued : null
}
