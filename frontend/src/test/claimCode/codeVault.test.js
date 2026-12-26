import { describe, it, expect, beforeEach } from 'vitest'
import {
  deriveVaultKey,
  deriveVaultKeyFromSeed,
  addEntry,
  readEntries,
  removeEntry,
  hasVault,
  hasLockedEntries,
  readVaultEnvelope,
  writeVaultEnvelope,
} from '../../lib/openChallenge/codeVault'

// Device-local, wallet-encrypted backup of open-challenge codes (feature 024 follow-up).
describe('open-challenge code vault', () => {
  const ADDR = '0x1111111111111111111111111111111111111111'
  const key = deriveVaultKey('0xsignature-from-wallet')
  const otherKey = deriveVaultKey('0xa-different-wallet-signature')

  beforeEach(() => {
    localStorage.clear()
  })

  it('starts empty and reports no vault', () => {
    expect(hasVault(ADDR)).toBe(false)
    expect(readEntries(ADDR, key)).toEqual([])
  })

  it('saves a code and reads it back decrypted', () => {
    addEntry(ADDR, key, { code: 'river tiger kite zoo', wagerId: '7', description: 'Will it rain?' })
    expect(hasVault(ADDR)).toBe(true)
    const entries = readEntries(ADDR, key)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ code: 'river tiger kite zoo', wagerId: '7', description: 'Will it rain?' })
    expect(entries[0].savedAt).toEqual(expect.any(Number))
  })

  it('does not store the code in cleartext', () => {
    addEntry(ADDR, key, { code: 'river tiger kite zoo', wagerId: '7' })
    const raw = localStorage.getItem(`fairwins.ocCodeVault.${ADDR.toLowerCase()}`)
    expect(raw).toBeTruthy()
    expect(raw).not.toContain('river tiger kite zoo')
  })

  it('de-duplicates by code (re-saving updates in place, newest first)', () => {
    addEntry(ADDR, key, { code: 'aaa bbb ccc ddd', wagerId: '1' })
    addEntry(ADDR, key, { code: 'eee fff ggg hhh', wagerId: '2' })
    addEntry(ADDR, key, { code: 'aaa bbb ccc ddd', wagerId: '1', description: 'updated' })
    const entries = readEntries(ADDR, key)
    expect(entries.map((e) => e.code)).toEqual(['aaa bbb ccc ddd', 'eee fff ggg hhh'])
    expect(entries[0].description).toBe('updated')
  })

  it('throws a friendly error when unlocked with the wrong wallet key', () => {
    addEntry(ADDR, key, { code: 'aaa bbb ccc ddd', wagerId: '1' })
    expect(() => readEntries(ADDR, otherKey)).toThrow(/different wallet/i)
  })

  it('removes a saved code', () => {
    addEntry(ADDR, key, { code: 'aaa bbb ccc ddd', wagerId: '1' })
    addEntry(ADDR, key, { code: 'eee fff ggg hhh', wagerId: '2' })
    const remaining = removeEntry(ADDR, key, 'aaa bbb ccc ddd')
    expect(remaining.map((e) => e.code)).toEqual(['eee fff ggg hhh'])
  })

  it('scopes the vault per wallet address', () => {
    const ADDR2 = '0x2222222222222222222222222222222222222222'
    addEntry(ADDR, key, { code: 'aaa bbb ccc ddd', wagerId: '1' })
    expect(readEntries(ADDR2, key)).toEqual([])
  })

  it('derives a deterministic key from a passkey master seed (spec 041) that round-trips', () => {
    const seedKey = deriveVaultKeyFromSeed(new Uint8Array(32).fill(5))
    expect(seedKey).toBeInstanceOf(Uint8Array)
    expect(seedKey.length).toBe(32)
    expect(deriveVaultKeyFromSeed(new Uint8Array(32).fill(5))).toEqual(seedKey) // same seed → same key
    expect(deriveVaultKeyFromSeed(new Uint8Array(32).fill(6))).not.toEqual(seedKey)
    // A passkey-derived key encrypts and decrypts its own vault just like the wallet path.
    addEntry(ADDR, seedKey, { code: 'passkey word word word', wagerId: '3' })
    expect(readEntries(ADDR, seedKey)[0]).toMatchObject({ code: 'passkey word word word', wagerId: '3' })
    // ...and the wallet-signature key cannot open the passkey-encrypted vault.
    expect(() => readEntries(ADDR, key)).toThrow(/different wallet/i)
  })

  // B-042: a passkey account can switch encryption keys, so one vault can hold codes locked with two.
  describe('codes locked with more than one key', () => {
    const codes = (...a) => readEntries(ADDR, ...a).map((e) => e.code).sort()
    beforeEach(() => {
      addEntry(ADDR, key, { code: 'old', wagerId: '1' })
      addEntry(ADDR, otherKey, { code: 'new', wagerId: '2' }, [key])
    })

    it('adds with the key in use and leaves the other part as it was', () => {
      expect(codes(otherKey, [key])).toEqual(['new', 'old'])
      expect(codes(otherKey)).toEqual(['new'])
      expect(codes(key)).toEqual(['old'])
      expect(hasLockedEntries(ADDR, otherKey)).toBe(true)
      expect(hasLockedEntries(ADDR, otherKey, [key])).toBe(false)
    })

    it('going back to the first key keeps both parts and never makes a third', () => {
      addEntry(ADDR, key, { code: 'again' }, [otherKey])
      expect(codes(key)).toEqual(['again', 'old'])
      expect(codes(otherKey)).toEqual(['new'])
      expect(JSON.parse(localStorage.getItem(`fairwins.ocCodeVault.${ADDR}`)).older).toHaveLength(1)
    })

    it('the backup carries every part', () => {
      const saved = readVaultEnvelope(ADDR)
      localStorage.clear()
      writeVaultEnvelope(ADDR, saved)
      expect(codes(otherKey, [key])).toEqual(['new', 'old'])
    })

    it('forgets a code wherever it is, and lists one saved twice once', () => {
      addEntry(ADDR, otherKey, { code: 'old', description: 'again' }, [key])
      expect(codes(otherKey, [key])).toEqual(['new', 'old'])
      expect(removeEntry(ADDR, otherKey, 'old', [key]).map((e) => e.code)).toEqual(['new'])
      expect(codes(key)).toEqual([])
    })

    it('forgetting a code keeps the part no key here opens', () => {
      expect(removeEntry(ADDR, otherKey, 'new')).toEqual([]) // `key` is not passed
      expect(codes(key)).toEqual(['old'])
      expect(hasLockedEntries(ADDR, otherKey)).toBe(true)
    })
  })
})
