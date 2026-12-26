/** B-042: after a key switch, the saved Bitcoin addresses are the other key's until the wallet is opened. */
import { describe, it, expect, beforeEach } from 'vitest'
import { issuedByKeyInUse, keyInUse } from '../issuedAddresses'
import { loadBitcoinHoldings } from '../portfolioSource'
import { ledgerStore } from '../wallet'
import { rememberCredential } from '../../passkey/credentials'
import { blobStore, heldSeedStore } from '../../passkey/prfKeys'

const account = '0x00000000000000000000000000000000000000aa'
const networkId = 'bitcoin'
const at = { account, networkId }
const addresses = (address) => [{ address, type: 'segwit', index: 0 }]
const ledger = (seedId, address) => ({ issued: addresses(address), preferredType: 'segwit', ...(seedId && { seedId }) })
const copy = (seedId) => ({ v: 1, iv: 'x', ct: seedId, seedId })

let store
beforeEach(() => {
  localStorage.clear()
  store = ledgerStore()
  rememberCredential({ credentialId: 'c', address: account, publicKey: { x: '0x1', y: '0x2' }, prfCapable: true })
})
const issued = (key) => issuedByKeyInUse({ store, ...at, key })

describe('issuedByKeyInUse', () => {
  it.each([
    ['its own ledger', ledger('A', 'mine'), { seedId: 'A' }, addresses('mine')],
    ['another key’s ledger', ledger('B', 'theirs'), { seedId: 'A' }, null],
    ['no Bitcoin was ever used', { issued: [], preferredType: 'segwit', seedId: 'B' }, { seedId: 'A' }, []],
    ['an old ledger that names no key, one key here', ledger(null, 'mine'), { seedId: 'A', only: true }, addresses('mine')],
    ['the same, but there are other keys', ledger(null, 'whose?'), { seedId: 'A', only: false }, null],
    ['nothing names the key in use', ledger('B', 'last opened'), null, addresses('last opened')],
  ])('%s', (_, saved, key, expected) => {
    store.set(account, networkId, saved)
    expect(issued(key)).toEqual(expected)
  })

  it('a wallet that was opened before is read from where it was set aside', () => {
    store.set(account, networkId, ledger('A', 'mine'))
    store.forSeed(account, networkId, 'B', () => 'theirs').set(account, networkId, ledger('B', 'theirs'))
    expect(issued({ seedId: 'A' })).toEqual(addresses('mine'))
    expect(issued({ seedId: 'B' })).toEqual(addresses('theirs'))
  })
})

it('back to the first key: its addresses are found, though the other key never had any', () => {
  store.set(account, networkId, ledger('A', 'mine'))
  store.forSeed(account, networkId, 'B', () => 'theirs')
  expect(store.get(account, networkId)).toMatchObject({ seedId: 'B', issued: [] })
  expect(issued({ seedId: 'A' })).toEqual(addresses('mine'))
})

describe('keyInUse', () => {
  it('is what the saved keys say, and null when they do not', () => {
    expect(keyInUse(account)).toBe(null)
    blobStore().set(account, 'c', copy('A'))
    expect(keyInUse(account)).toEqual({ seedId: 'A', only: true })
    heldSeedStore().append(account, 'c', copy('B'))
    expect(keyInUse(account)).toEqual({ seedId: 'A', only: false })
    localStorage.setItem('fairwins.passkey.heldSeeds.v1', '{broken')
    expect(keyInUse(account)).toBe(null)
  })
})

it('the portfolio asks nobody about another key’s addresses, and says it is locked', async () => {
  store.set(account, networkId, ledger('B', 'theirs'))
  const gateway = { lookupAddresses: () => { throw new Error('must not be called') } }
  const out = await loadBitcoinHoldings({ account, networkIds: [networkId], gateway, store, key: { seedId: 'A' } })
  expect(out).toEqual({ holdings: [], failed: [], locked: true })
})
