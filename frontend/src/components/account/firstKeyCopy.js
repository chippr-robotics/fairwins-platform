/**
 * What the "create a new encryption key" sheet says a key has been used for.
 *
 * It names only what this build offers, so nobody is told about a wallet, a backup or a wager they
 * cannot reach. With none of them, it speaks about the key alone. Each flag comes from the check
 * that already decides whether the feature is offered.
 */
export function firstKeyWarning({ bitcoin, backup, wagers }) {
  const uses = [bitcoin && 'Bitcoin', backup && 'backup', wagers && 'private wagers'].filter(Boolean)
  const list = uses.length > 1 ? `${uses.slice(0, -1).join(', ')} or ${uses.at(-1)}` : (uses[0] ?? 'an encryption key')
  const loss = bitcoin ? 'opens a different, empty Bitcoin wallet and cannot' : 'cannot'
  return `If you have used ${list} with this account before, restore your key under Encryption key phrase, or go back to that device or browser. A new key ${loss} read your earlier data.`
}
