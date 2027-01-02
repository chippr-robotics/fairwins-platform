/**
 * What an encryption key opens in THIS build. Backup and wagers come from the check that already decides
 * whether the feature is offered, so no sentence names one nobody can reach. Bitcoin is named wherever
 * the wallet might work (see `bitcoinUse.js`).
 */
import { isNavItemEnabledForTenant } from '../../config/appNav'
import { isBackupAvailable } from '../backup/backupRegistry'
import { opensBitcoin } from './bitcoinUse'

export const offeredKeyUses = () => ({
  bitcoin: opensBitcoin(),
  backup: isBackupAvailable(),
  wagers: isNavItemEnabledForTenant('wagers'),
})

/** `['a', false, 'b', 'c']` with "or" is "a, b or c". Nothing to name is an empty string. */
export function listOf(items, word) {
  const named = items.filter(Boolean)
  return named.length > 1 ? `${named.slice(0, -1).join(', ')} ${word} ${named.at(-1)}` : (named[0] ?? '')
}
