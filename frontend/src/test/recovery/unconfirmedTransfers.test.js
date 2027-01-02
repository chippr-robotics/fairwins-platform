/** What a browser remembers of a recovered account's unfinished transfers (B-118). */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { STORE_KEY, listUnconfirmed, rememberTransfer, forgetTransfers, setTransferAside } from '../../lib/recovery/unconfirmedTransfers'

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

  // A regular expression reads a list of one address as that address.
  it.each(['account', 'to', 'txHash', 'token address', 'symbol'].flatMap((field) =>
    [['a list', (v) => [v]], ['an object', (v) => ({ toString: () => v })], ['a number', () => 7]].map(([what, of]) => [field, what, of]),
  ))('drops a record whose %s is %s', (field, _what, of) => {
    const good = fact()
    const asset = { ...USDC, ...(field === 'token address' && { address: of(USDC.address) }), ...(field === 'symbol' && { symbol: of('USDC') }) }
    const bad = { ...good, asset, ...(field in good && { [field]: of(good[field]) }) }
    localStorage.setItem(DISK, JSON.stringify({ v: 1, transfers: [bad, fact({ txHash: hash(2) })] }))
    expect(listUnconfirmed(OWNER, AT).map((t) => t.txHash)).toEqual([hash(2)])
    // Handed over directly, where an object still has its own way of becoming text.
    rememberTransfer(OWNER, { ...bad, ...(field !== 'txHash' && { txHash: hash(3) }) })
    expect(JSON.parse(localStorage.getItem(DISK)).transfers.filter((t) => t.txHash === hash(3))).toEqual([])
  })

  it('drops none, however many accounts and networks they are from', () => {
    for (let i = 1; i <= 120; i += 1) rememberTransfer(OWNER, fact({ txHash: hash(i), chainId: i % 2 ? 1 : 137 }))
    expect(listUnconfirmed(OWNER, { ...AT, chainId: 1 })).toHaveLength(60)
    expect(listUnconfirmed(OWNER, AT)).toHaveLength(60)
    expect(listUnconfirmed(OWNER, { ...AT, chainId: 1 })[0].txHash).toBe(hash(1))
  })

  it('keeps one the member stopped waiting for, marked, and the others unmarked', () => {
    rememberTransfer(OWNER, fact({ txHash: hash(501) }))
    rememberTransfer(OWNER, fact({ txHash: hash(502) }))
    setTransferAside(OWNER, hash(501))
    expect(JSON.parse(localStorage.getItem(DISK)).transfers.map((t) => t.setAside)).toEqual([true, undefined])
    expect(listUnconfirmed(OWNER, AT).map((t) => t.setAside)).toEqual([true, undefined])
  })

  it('still knows after a reload that the member stopped waiting', () => {
    localStorage.setItem(DISK, JSON.stringify({ v: 1, transfers: [{ ...fact({ txHash: hash(505) }), setAside: true }] }))
    expect(listUnconfirmed(OWNER, AT)[0].setAside).toBe(true)
  })

  it.each([['"yes"'], ['1']])('takes no mark but true: %s', (mark) => {
    localStorage.setItem(DISK, JSON.stringify({ v: 1, transfers: [{ ...fact({ txHash: hash(503) }), setAside: JSON.parse(mark) }] }))
    expect(listUnconfirmed(OWNER, AT)[0]).not.toHaveProperty('setAside')
  })

  it('still remembers until a reload, and says so, when the browser will not store it', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(Object.getPrototypeOf(localStorage), 'setItem').mockImplementation(() => { throw new Error('full') })
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('full') })
    rememberTransfer(OWNER, fact({ txHash: hash(504) }))
    rememberTransfer(OWNER, fact({ txHash: hash(504) }))
    expect(localStorage.getItem(DISK)).toBeNull()
    expect(listUnconfirmed(OWNER, AT)).toMatchObject([{ txHash: hash(504), unsaved: true }])
    setTransferAside(OWNER, hash(504))
    expect(listUnconfirmed(OWNER, AT)).toMatchObject([{ txHash: hash(504), unsaved: true, setAside: true }])
    forgetTransfers(OWNER, [hash(504)])
    expect(listUnconfirmed(OWNER, AT)).toEqual([])
  })

  it('is not in the backup: this is one device’s past', () => {
    const registry = readFileSync('src/lib/backup/syncedObjects.js', 'utf8')
    expect(registry).not.toContain(STORE_KEY)
    expect(registry).not.toMatch(/sweep_unconfirmed|unconfirmedTransfers/)
  })
})
