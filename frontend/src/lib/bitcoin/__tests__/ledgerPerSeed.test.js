/** B-041: one Bitcoin ledger per seed, and what happens to the ones written before that. */
import { describe, it, expect, beforeEach } from 'vitest'
import { createBitcoinWallet, ledgerStore } from '../wallet'

const ACCOUNT = '0xAbc'
const NET = 'bitcoin'
const deriveWith = (seed) => (type, index) => `${seed}-${type}-${index}`
const entry = (seed, index, type = 'segwit') => ({ address: deriveWith(seed)(type, index), type, index, network: NET })
const legacy = (issued, preferredType = 'segwit') => ledgerStore().set(ACCOUNT, NET, { issued, preferredType })
const open = (seed) =>
  createBitcoinWallet({
    account: ACCOUNT,
    networkId: NET,
    deriveAddress: deriveWith(seed),
    gateway: {},
    store: ledgerStore().forSeed(ACCOUNT, NET, seed, deriveWith(seed)),
  })
const addresses = (wallet) => wallet.issuedAddresses().map((a) => a.address)

beforeEach(() => localStorage.clear())

describe('ledgerStore.forSeed', () => {
  it('carries an existing ledger over: same addresses, same preference, cursor not reset', () => {
    legacy([entry('A', 0), entry('A', 1), entry('A', 0, 'taproot')], 'taproot')
    const wallet = open('A')
    expect(addresses(wallet)).toEqual(['A-segwit-0', 'A-segwit-1', 'A-taproot-0'])
    expect(wallet.preferredType()).toBe('taproot')
    expect(wallet.nextReceiveAddress('segwit').index).toBe(2)
  })

  it('does not mix another seed’s addresses in, and keeps them for the seed that owns them', () => {
    legacy([entry('A', 0), entry('A', 1), entry('B', 2)])
    expect(addresses(open('B'))).toEqual(['B-segwit-2'])
    const a = open('A')
    expect(addresses(a)).toEqual(['A-segwit-0', 'A-segwit-1'])
    expect(a.nextReceiveAddress().address).toBe('A-segwit-2')
  })

  it('switching back and forth never issues an address twice', () => {
    const seen = []
    for (const seed of ['A', 'B', 'A', 'A', 'B']) seen.push(open(seed).nextReceiveAddress().address)
    expect(new Set(seen).size).toBe(seen.length)
    expect(seen.at(-1)).toBe('B-segwit-1')
  })

  it('readers without a key see the wallet opened last', () => {
    open('A').nextReceiveAddress()
    open('B').nextReceiveAddress()
    expect(ledgerStore().get(ACCOUNT, NET).issued.map((a) => a.address)).toEqual(['B-segwit-0'])
  })

  it('a wallet still open on one seed cannot write into the ledger of another', () => {
    const a = open('A')
    const b = open('B')
    a.nextReceiveAddress()
    b.nextReceiveAddress()
    expect(addresses(a)).toEqual(['A-segwit-0'])
    expect(addresses(b)).toEqual(['B-segwit-0'])
  })

  it('keeps an entry it cannot attribute, and still counts it as a trace', () => {
    legacy([{ address: 'odd', type: 'unknown', index: 0 }])
    expect(addresses(open('A'))).toEqual([])
    expect(localStorage.getItem('fairwins.bitcoin.ledger.v1')).toContain('"odd"')
    expect(ledgerStore().hasTrace(ACCOUNT, NET)).toBe(true)
  })

  it.each(['{broken', '[]', 'null'])('an unreadable ledger (%s) is refused everywhere and never overwritten', (raw) => {
    localStorage.setItem('fairwins.bitcoin.ledger.v1', raw)
    expect(() => open('A')).toThrow(/could not be read/)
    expect(() => ledgerStore().get(ACCOUNT, NET)).toThrow(/could not be read/)
    expect(() => legacy([entry('A', 0)])).toThrow(/could not be read/)
    expect(localStorage.getItem('fairwins.bitcoin.ledger.v1')).toBe(raw)
  })

  it('a lone address-type preference is not a trace, and networks do not answer for each other', () => {
    legacy([])
    expect(ledgerStore().hasTrace(ACCOUNT, NET)).toBe(false)
    ledgerStore().set(ACCOUNT, 'bitcoin-testnet', { issued: [entry('A', 0)], preferredType: 'segwit' })
    expect(ledgerStore().hasTrace(ACCOUNT, NET)).toBe(false)
    expect(ledgerStore().hasTrace(ACCOUNT, 'bitcoin-testnet')).toBe(true)
  })
})
