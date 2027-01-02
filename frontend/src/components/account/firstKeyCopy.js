/**
 * What the sheets that ask about an encryption key say it has been used for.
 *
 * They name only what this build offers, so nobody is told about a wallet, a backup or a wager they
 * cannot reach. With none of them, they speak about the key alone. Each flag comes from the check
 * that already decides whether the feature is offered.
 */
export function firstKeyWarning({ bitcoin, backup, wagers }) {
  const uses = [bitcoin && 'Bitcoin', backup && 'backup', wagers && 'private wagers'].filter(Boolean)
  const list = uses.length > 1 ? `${uses.slice(0, -1).join(', ')} or ${uses.at(-1)}` : (uses[0] ?? 'an encryption key')
  const loss = bitcoin ? 'opens a different, empty Bitcoin wallet and cannot' : 'cannot'
  return `If you have used ${list} with this account before, restore your key under Encryption key phrase, or go back to that device or browser. A new key ${loss} read your earlier data.`
}

/** What we cannot see when we find no sign of an earlier key, with one use as the example. */
export function unseenUses({ bitcoin, backup, wagers }) {
  const example =
    (bitcoin && ', such as a Bitcoin wallet you opened') || (backup && ', such as a backup you made') || (wagers && ', such as private wagers you opened') || ''
  return `We cannot see every use${example} on another device.`
}

/** The three sentences of "Use the key your passkey makes?" that depend on what the build offers. */
export function passkeyKeyCopy({ bitcoin, backup }) {
  return {
    unknown: `We found no registered key${backup ? ' and no backup' : ''} that would show whether you still use that one.`,
    otherKey: bitcoin
      ? 'Otherwise this browser opens a different Bitcoin wallet from the one you use.'
      : 'Otherwise this browser uses a different key from yours and cannot read your earlier data.',
    holders: `Anyone who has this passkey can open your ${bitcoin ? 'Bitcoin wallet and ' : ''}encrypted data.`,
  }
}
