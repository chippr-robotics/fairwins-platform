/** "This tab just created the account" (B-038). Kept apart so the connector stays light. */
const NEW_ACCOUNT_KEY = 'fairwins.passkey.newAccount.v1'

/** After this, the passkey may have synced and been used on another device: ask the member. */
export const NEW_ACCOUNT_TTL_MS = 60 * 60 * 1000

/**
 * Record that THIS TAB just created the account, so its first seed may be made without asking.
 * sessionStorage, short-lived, and cleared once a seed exists or the member signs out: the claim
 * is only as good as how recent it is, and a restored tab brings its sessionStorage back.
 */
export function markNewAccount(account, credentialId, storage = globalThis.sessionStorage) {
  try {
    storage?.setItem(
      NEW_ACCOUNT_KEY,
      JSON.stringify({ account: String(account).toLowerCase(), credentialId, at: Date.now() })
    )
  } catch {
    /* no session storage: the member is asked instead, which is safe */
  }
}

export function clearNewAccount(storage = globalThis.sessionStorage) {
  try {
    storage?.removeItem(NEW_ACCOUNT_KEY)
  } catch {
    /* it expires by itself */
  }
}

export function isNewAccount(account, credentialId, storage = globalThis.sessionStorage) {
  try {
    const mark = JSON.parse(storage?.getItem(NEW_ACCOUNT_KEY) || 'null')
    const age = Date.now() - mark?.at
    return (
      mark?.account === String(account).toLowerCase() &&
      mark.credentialId === credentialId &&
      age >= 0 &&
      age < NEW_ACCOUNT_TTL_MS
    )
  } catch {
    return false
  }
}
