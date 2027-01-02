import { describe, it, expect } from 'vitest'
import { firstKeyWarning } from '../components/account/firstKeyCopy'

describe('the new-key warning names only what the build offers', () => {
  it('reads as it always has where everything is offered', () => {
    expect(firstKeyWarning({ bitcoin: true, backup: true, wagers: true })).toBe(
      'If you have used Bitcoin, backup or private wagers with this account before, restore your key under Encryption key phrase, or go back to that device or browser. A new key opens a different, empty Bitcoin wallet and cannot read your earlier data.',
    )
  })

  it.each([
    [{ bitcoin: true, backup: true, wagers: false }, 'Bitcoin or backup'],
    [{ bitcoin: true, backup: false, wagers: true }, 'Bitcoin or private wagers'],
    [{ bitcoin: true, backup: false, wagers: false }, 'Bitcoin'],
    [{ bitcoin: false, backup: true, wagers: true }, 'backup or private wagers'],
    [{ bitcoin: false, backup: true, wagers: false }, 'backup'],
    [{ bitcoin: false, backup: false, wagers: true }, 'private wagers'],
    [{ bitcoin: false, backup: false, wagers: false }, 'an encryption key'],
  ])('%o names %s', (offered, uses) => {
    const loss = offered.bitcoin ? 'opens a different, empty Bitcoin wallet and cannot' : 'cannot'
    expect(firstKeyWarning(offered)).toBe(
      `If you have used ${uses} with this account before, restore your key under Encryption key phrase, or go back to that device or browser. A new key ${loss} read your earlier data.`,
    )
  })
})
