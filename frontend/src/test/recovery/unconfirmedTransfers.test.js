/** What a browser remembers of a recovered account's unfinished transfers (B-118). */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { STORE_KEY, MAX_TRANSFERS, listUnconfirmed, rememberTransfer, forgetTransfers } from '../../lib/recovery/unconfirmedTransfers'

const OWNER = '0x' + 'A1'.repeat(20)
const ACCOUNT = '0x' + 'f'.repeat(40)
const AT = { account: ACCOUNT, chainId: 137 }
const DISK = `fw_user_${OWNER.toLowerCase()}_${STORE_KEY}`
const hash = (n) => `0x${n.toString(16).padStart(64, '0')}`
const USDC = { id: 'usdc', kind: 'erc20', address: '0x' + 'c'.repeat(40), symbol: 'USDC', decimals: 6 }
const fact = (over = {}) => ({ ...AT, txHash: hash(1), nonce: 7, asset: USDC, to: '0x' + 'd'.repeat(40), at: 5, ...over })

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

describe('the store of unfinished transfers', () => {
  it('keeps them per wallet, account and chain, in localStorage', () => {
    rememberTransfer(OWNER, fact())
    expect(listUnconfirmed(OWNER.toLowerCase(), { account: ACCOUNT.toUpperCase().replace('0X', '0x'), chainId: '137' })).toHaveLength(1)
    expect(listUnconfirmed(OWNER, { ...AT, chainId: 1 })).toEqual([])
    expect(listUnconfirmed(OWNER, { ...AT, account: USDC.address })).toEqual([])
    expect(listUnconfirmed(ACCOUNT, AT)).toEqual([])
    expect(Object.keys(localStorage)).toEqual([DISK])
    expect(sessionStorage).toHaveLength(0)
  })

  it('writes public facts only, whatever it is handed', () => {
    rememberTransfer(OWNER, fact({ secret: 'never', amount: 5n, asset: { ...USDC, balance: 5n } }))
    expect(JSON.parse(localStorage.getItem(DISK))).toEqual({
      v: 1,
      transfers: [{ ...AT, txHash: hash(1), nonce: 7, asset: { kind: 'erc20', address: USDC.address, symbol: 'USDC' }, to: fact().to, at: 5 }],
    })
  })

  it('remembers the coin, which has no address', () => {
    rememberTransfer(OWNER, fact({ asset: { kind: 'native', address: null, symbol: 'POL' } }))
    expect(listUnconfirmed(OWNER, AT)[0].asset).toEqual({ kind: 'native', address: null, symbol: 'POL' })
  })

  it('leaves one it knows as it is, and forgets only the one named', () => {
    rememberTransfer(OWNER, fact())
    rememberTransfer(OWNER, fact({ to: USDC.address }))
    rememberTransfer(OWNER, fact({ txHash: hash(2) }))
    expect(listUnconfirmed(OWNER, AT).map((t) => t.to)).toEqual([fact().to, fact().to])
    forgetTransfers(OWNER, [hash(1)])
    expect(listUnconfirmed(OWNER, AT).map((t) => t.txHash)).toEqual([hash(2)])
    forgetTransfers(OWNER, [hash(2)])
    expect(localStorage).toHaveLength(0)
  })

  it.each([
    ['not JSON', 'not json'], ['null', 'null'], ['a list', '[]'], ['no list inside', '{"transfers":{"0":1}}'],
  ])('reads %s as empty', (_what, raw) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    localStorage.setItem(DISK, raw)
    expect(listUnconfirmed(OWNER, AT)).toEqual([])
  })

  it.each([
    ['txHash', '0x12'], ['nonce', -1], ['nonce', '7'], ['nonce', 1.5], ['nonce', null], ['to', 'someone'], ['account', undefined], ['at', 'today'],
    ['asset', { ...USDC, address: 'x' }], ['asset', { ...USDC, symbol: '' }], ['asset', { ...USDC, symbol: 'x'.repeat(41) }], ['asset', { ...USDC, kind: 'nft' }], ['asset', null],
  ])('drops a record whose %s is %o, and keeps the one beside it', (field, value) => {
    localStorage.setItem(DISK, JSON.stringify({ v: 1, transfers: [fact({ [field]: value }), null, fact({ txHash: hash(2) })] }))
    expect(listUnconfirmed(OWNER, AT).map((t) => t.txHash)).toEqual([hash(2)])
  })

  it('is bounded, and the newest stay', () => {
    const many = Array.from({ length: MAX_TRANSFERS + 3 }, (_, i) => fact({ txHash: hash(i + 1) }))
    localStorage.setItem(DISK, JSON.stringify({ v: 1, transfers: many }))
    expect(listUnconfirmed(OWNER, AT)).toHaveLength(MAX_TRANSFERS)
    rememberTransfer(OWNER, fact({ txHash: hash(999) }))
    expect(JSON.parse(localStorage.getItem(DISK)).transfers).toHaveLength(MAX_TRANSFERS)
    expect(listUnconfirmed(OWNER, AT).at(-1).txHash).toBe(hash(999))
  })

  it('still remembers until a reload, and says so, when the browser will not store it', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(Object.getPrototypeOf(localStorage), 'setItem').mockImplementation(() => { throw new Error('full') })
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('full') })
    rememberTransfer(OWNER, fact())
    rememberTransfer(OWNER, fact())
    expect(localStorage.getItem(DISK)).toBeNull()
    expect(listUnconfirmed(OWNER, AT)).toMatchObject([{ txHash: hash(1), unsaved: true }])
    forgetTransfers(OWNER, [hash(1)])
    expect(listUnconfirmed(OWNER, AT)).toEqual([])
  })

  it('is not in the backup: this is one device’s past', () => {
    const registry = readFileSync('src/lib/backup/syncedObjects.js', 'utf8')
    expect(registry).not.toContain(STORE_KEY)
    expect(registry).not.toMatch(/sweep_unconfirmed|unconfirmedTransfers/)
  })
})
