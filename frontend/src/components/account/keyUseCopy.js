/**
 * What the encryption-key screens say a key opens: every sentence on them that depends on what the build
 * offers (B-123). `firstKeyCopy.js` holds the ones of the sheets that ask about a first key.
 *
 * Leaving a use out must not leave out who can read the encrypted data, what a passkey does not bring,
 * or what is lost. Where a sentence said that through a use, the short form says it about the key itself.
 */
import { listOf, offeredKeyUses } from '../../lib/passkey/keyUses'

export function keyUseCopy({ bitcoin, backup, wagers } = offeredKeyUses()) {
  const opens = [bitcoin && 'your Bitcoin wallet', backup && 'your encrypted backup', wagers && 'your private wager terms'].filter(Boolean)
  const things = (word) => {
    const named = listOf([bitcoin && 'Bitcoin wallet', backup && 'backup', wagers && 'private terms'], word)
    return `your ${named || 'encrypted data'}`
  }
  const earlierKey = (verb) => (bitcoin ? `${verb === 'use' ? 'open' : 'opening'} the earlier key and its Bitcoin wallet` : `${verb} the earlier key`)
  const notHeld = `Passkey added. It does not hold your encryption key, so it cannot open ${things('or')}.`

  return {
    opens: `Your encryption key opens ${listOf(opens, 'and') || 'your encrypted data'}.`,
    holders: `Anyone who has the passkey can open ${opens.length > 1 || (wagers && !bitcoin && !backup) ? 'them' : 'it'} too`,
    madeKeyHolders: `Anyone who has the passkey can open ${bitcoin ? 'that key’s Bitcoin wallet and the data locked with it' : 'the data locked with that key'}`,
    inUse: `The one in use locks new things${bitcoin ? ' and opens your Bitcoin wallet' : ''}.`,
    words: bitcoin
      ? 'Anyone with these words can take your Bitcoin and, with a copy of your encrypted data, read it.'
      : 'Anyone with these words and a copy of your encrypted data can read it.',
    bitcoinUnchecked: bitcoin ? 'We cannot check your Bitcoin wallet. Compare its addresses with ones you know.' : null,
    restoreOther: `this browser uses it for ${listOf([bitcoin && 'Bitcoin', backup && 'backup', wagers && 'private terms'], 'and') || 'new data you lock'}`,
    tabs: `FairWins tabs already open in this browser ${bitcoin ? 'close their Bitcoin wallet and ' : ''}ask for your passkey again.`,

    // What the account's other devices do while they do not know about a switch.
    useEarlier: earlierKey('use'),
    usingEarlier: earlierKey('using'),
    useAnother: bitcoin ? 'open another key and its Bitcoin wallet' : 'use another key',
    notShown: `It does not show your ${bitcoin ? 'Bitcoin addresses or your ' : ''}data.`,

    added: { firstPasskey: `${notHeld} Keep your first passkey, which can.`, thisDevice: `${notHeld} Keep the device that can.` },
    onlyCopy:
      `Without it you may lose access to ${things('and')} for good. First sign in with it and write the key down under ` +
      `Encryption key phrase${bitcoin ? ', or move your bitcoin out' : ''}.`,
    removedKeyHolders: bitcoin
      ? 'Anyone who has the passkey can still open that key’s Bitcoin wallet, and any data locked with it that they can get. ' +
        'Unless you switched to another key, that is the wallet you use now. If someone else may have the passkey, move the ' +
        'bitcoin out of that wallet.'
      : 'Anyone who has the passkey can still open any data locked with that key that they can get. Unless you switched to ' +
        'another key, that is the key you use now. If someone else may have the passkey, they may be able to read that data.',
    notBrought: `The new passkey does not bring your encryption key. To open ${things('and')}, restore that key`,
    notRegisteredHere: bitcoin
      ? ', so its Bitcoin wallet may not be the one you use on your other devices.'
      : ', so it may not open what you locked on your other devices.',
  }
}
