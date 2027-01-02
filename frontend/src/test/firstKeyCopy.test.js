import { describe, it, expect } from 'vitest'
import { firstKeyWarning, passkeyKeyCopy, unseenUses } from '../components/account/firstKeyCopy'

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

describe('what we cannot see, with one use this build offers as the example', () => {
  it.each([
    [{ bitcoin: true, backup: true, wagers: true }, 'We cannot see every use, such as a Bitcoin wallet you opened on another device.'],
    [{ bitcoin: false, backup: true, wagers: true }, 'We cannot see every use, such as a backup you made on another device.'],
    [{ bitcoin: false, backup: false, wagers: true }, 'We cannot see every use, such as private wagers you opened on another device.'],
    [{ bitcoin: false, backup: false, wagers: false }, 'We cannot see every use on another device.'],
  ])('%o', (offered, sentence) => {
    expect(unseenUses(offered)).toBe(sentence)
  })
})

describe('"Use the key your passkey makes?" names only what the build offers', () => {
  it('reads as it always has where everything is offered', () => {
    expect(passkeyKeyCopy({ bitcoin: true, backup: true })).toEqual({
      unknown: 'We found no registered key and no backup that would show whether you still use that one.',
      otherKey: 'Otherwise this browser opens a different Bitcoin wallet from the one you use.',
      holders: 'Anyone who has this passkey can open your Bitcoin wallet and encrypted data.',
    })
  })

  it.each([[true, false], [false, true], [false, false]])('bitcoin %s, backup %s', (bitcoin, backup) => {
    const said = Object.values(passkeyKeyCopy({ bitcoin, backup })).join(' ')
    expect(/bitcoin/i.test(said)).toBe(bitcoin)
    expect(/backup/i.test(said)).toBe(backup)
    // What having the passkey gives away is said whatever the build offers.
    expect(said).toMatch(/Anyone who has this passkey can open your .*encrypted data\./)
  })
})
