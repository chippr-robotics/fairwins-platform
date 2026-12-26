/** B-042: what is known about a Bitcoin send once the page that made it is gone. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ARRIVAL_GRACE_MS, checkPendingSends, pendingSendStore } from '../pendingSends'

const KEY = 'fairwins.bitcoin.pendingSends.v1'
const ACCOUNT = '0x00000000000000000000000000000000000000AA'
const TXID = 'ab'.repeat(32)
const send = { networkId: 'bitcoin', txid: TXID }
const YEAR = 365 * 24 * 60 * 60_000

let clock
const store = () => pendingSendStore()
const check = (answer) =>
  checkPendingSends({ account: ACCOUNT, now: () => clock, gateway: { getTxStatus: async () => answer() } })

const waiting = () => ({ ok: true, found: true, confirmed: false })
const confirmed = () => ({ ok: true, found: true, confirmed: true })
const unknown = () => ({ ok: true, found: false, confirmed: false })
const failed = () => ({ ok: false, error: 'timeout' })
const throws = () => { throw new Error('down') }

beforeEach(() => {
  localStorage.clear()
  clock = 1_000_000
})
afterEach(() => vi.unstubAllGlobals())

describe('checkPendingSends', () => {
  it.each([
    ['waiting in the network', waiting, 'pending'],
    ['confirmed', confirmed, 'none'],
    ['not known, for the first time we asked', unknown, 'pending'],
    ['no answer', failed, 'unreadable'],
    ['a client that throws', throws, 'unreadable'],
  ])('%s, whatever the clock says', async (_, answer, state) => {
    store().add(ACCOUNT, send)
    clock += YEAR
    const txids = state === 'none' ? [] : [TXID]
    expect(await check(answer)).toEqual({ state, txids })
    expect(store().list(ACCOUNT)).toHaveLength(txids.length)
  })

  it('is no longer waited for once it has been missing for ten minutes, and not before', async () => {
    store().add(ACCOUNT, send)
    await check(unknown)
    clock += ARRIVAL_GRACE_MS - 1
    expect((await check(unknown)).state).toBe('pending')
    clock += 1
    expect((await check(failed)).state).toBe('unreadable') // time alone drops nothing
    expect((await check(unknown)).state).toBe('none')
  })

  it.each([
    ['it was seen again in between', async () => { await check(waiting) }],
    ['the clock was set back', async () => { clock -= YEAR; await check(unknown) }],
  ])('the ten minutes start over when %s', async (_, between) => {
    store().add(ACCOUNT, send)
    await check(unknown)
    await between()
    clock += ARRIVAL_GRACE_MS
    const first = await check(unknown)
    expect(first.state).toBe(_.startsWith('it was') ? 'pending' : 'none')
  })

  it('one that is waiting and one that cannot be checked: both are named, as pending', async () => {
    const other = 'cd'.repeat(32)
    store().add(ACCOUNT, send)
    store().add(ACCOUNT, { networkId: 'bitcoin', txid: other })
    const gateway = { getTxStatus: async (_, txid) => (txid === other ? failed() : waiting()) }
    expect(await checkPendingSends({ account: ACCOUNT, gateway })).toEqual({ state: 'pending', txids: [TXID, other] })
  })

  it('no record asks nobody, and another account’s send is not this one’s', async () => {
    const getTxStatus = vi.fn()
    store().add('0x00000000000000000000000000000000000000bb', send)
    expect((await checkPendingSends({ account: ACCOUNT, gateway: { getTxStatus } })).state).toBe('none')
    expect(getTxStatus).not.toHaveBeenCalled()
  })
})

describe('a damaged record', () => {
  it.each([
    '{broken', 'null', '{}', '7', '[null]',
    JSON.stringify([{ account: ACCOUNT.toLowerCase(), networkId: 'bitcoin', txid: null }]),
    JSON.stringify([{ networkId: 'bitcoin', txid: TXID }]),
  ])('%s: blocks no switch and no send', async (value) => {
    localStorage.setItem(KEY, value)
    expect((await check(failed)).state).toBe('none')
    expect(store().add(ACCOUNT, send)).toBe(true)
    expect(store().list(ACCOUNT)).toEqual([expect.objectContaining(send)])
  })

  it('a good entry beside a bad one still counts', async () => {
    store().add(ACCOUNT, send)
    localStorage.setItem(KEY, JSON.stringify([null, ...JSON.parse(localStorage.getItem(KEY))]))
    expect((await check(waiting)).txids).toEqual([TXID])
  })
})

describe('storage that does not work', () => {
  it('a full store keeps the send for as long as the page lasts', () => {
    const s = pendingSendStore({ getItem: () => null, setItem: () => { throw new Error('QuotaExceededError') } })
    expect(s.add(ACCOUNT, send)).toBe(true)
    expect(s.list(ACCOUNT)).toHaveLength(1)
    expect(s.add(ACCOUNT, send)).toBe(false)
    s.setMissingSince(ACCOUNT, TXID, 5)
    expect(s.list(ACCOUNT)[0].missingSince).toBe(5)
    s.remove(ACCOUNT, TXID)
    expect(s.list(ACCOUNT)).toEqual([])
  })

  it('a browser that refuses storage altogether stops nothing', () => {
    const own = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw new Error('SecurityError') } })
    try {
      expect(store().add(ACCOUNT, send)).toBe(true)
      expect(() => store().remove(ACCOUNT, TXID)).not.toThrow()
      expect(store().list(ACCOUNT)).toEqual([])
    } finally {
      Object.defineProperty(globalThis, 'localStorage', own)
    }
  })
})
