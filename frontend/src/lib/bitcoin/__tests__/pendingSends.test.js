/** B-042: what is known about a Bitcoin send once the page that made it is gone. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ARRIVAL_GRACE_MS, checkPendingSends, FORGET_AFTER_MS, pendingSendStore } from '../pendingSends'

const KEY = 'fairwins.bitcoin.pendingSends.v1'
const ACCOUNT = '0x00000000000000000000000000000000000000AA'
const send = { networkId: 'bitcoin', txid: 'ab'.repeat(32) }
const START = 1_000_000

let clock
const store = () => pendingSendStore(localStorage, () => clock)
const check = (answer) =>
  checkPendingSends({ account: ACCOUNT, store: store(), now: () => clock, gateway: { getTxStatus: async () => answer() } })

const waiting = () => ({ ok: true, found: true, confirmed: false })
const confirmed = () => ({ ok: true, found: true, confirmed: true })
const unknown = () => ({ ok: true, found: false, confirmed: false })
const failed = () => ({ ok: false, error: 'timeout' })
const throws = () => { throw new Error('down') }

beforeEach(() => {
  localStorage.clear()
  clock = START
})

describe('checkPendingSends', () => {
  it.each([
    ['waiting in the network', waiting, 0, 'pending'],
    ['waiting, however long', waiting, FORGET_AFTER_MS * 2, 'pending'],
    ['confirmed', confirmed, 0, 'none'],
    ['not known yet, just sent', unknown, ARRIVAL_GRACE_MS - 1, 'pending'],
    ['not known, long after', unknown, ARRIVAL_GRACE_MS, 'none'],
    ['no answer', failed, FORGET_AFTER_MS - 1, 'unreadable'],
    ['a client that throws', throws, 0, 'unreadable'],
    ['no answer for longer than nodes keep it', failed, FORGET_AFTER_MS, 'none'],
  ])('%s', async (_, answer, age, state) => {
    store().add(ACCOUNT, send)
    clock += age
    expect(await check(answer)).toBe(state)
    expect(store().list(ACCOUNT)).toHaveLength(state === 'none' ? 0 : 1)
  })

  it('no record asks nobody, and another account’s send is not this one’s', async () => {
    const getTxStatus = vi.fn()
    store().add('0x00000000000000000000000000000000000000bb', send)
    expect(await checkPendingSends({ account: ACCOUNT, store: store(), gateway: { getTxStatus } })).toBe('none')
    expect(getTxStatus).not.toHaveBeenCalled()
  })

  it('a damaged record is not "none", and does not block for ever', async () => {
    localStorage.setItem(KEY, '{broken')
    expect(await check(confirmed)).toBe('unreadable')
    clock += FORGET_AFTER_MS
    expect(await check(confirmed)).toBe('none')
    expect(store().list(ACCOUNT)).toEqual([])
  })
})

describe('pendingSendStore', () => {
  it('a full store keeps the send for as long as the page lasts', () => {
    const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError') } }
    const s = pendingSendStore(full)
    expect(s.add(ACCOUNT, send)).toBe(true)
    expect(s.list(ACCOUNT)).toHaveLength(1)
    expect(s.add(ACCOUNT, send)).toBe(false)
    s.remove(ACCOUNT, send.txid)
    expect(s.list(ACCOUNT)).toEqual([])
  })
})
