/** One sweep at a time for one recovered account, across tabs (B-121). */
import { describe, it, expect, vi } from 'vitest'
import { SweepBusy, withSweepLock } from '../../lib/recovery/sweepLock'
import { webLocks } from '../fixtures/webLocks'

const ACCOUNT = '0x' + 'aB'.repeat(20)
const at = (locks, over = {}) => ({ account: ACCOUNT, chainId: 137, locks, ...over })
/** A sweep that goes on until it is told to finish. */
const pending = () => {
  let finish
  const work = vi.fn(() => new Promise((resolve) => { finish = resolve }))
  return { work, finish: (v) => finish(v) }
}

describe('withSweepLock', () => {
  it('lets one tab in, and refuses the second until the first has finished', async () => {
    const locks = webLocks()
    const [first, second] = [pending(), vi.fn(async () => 'second')]
    const one = withSweepLock(at(locks), first.work)
    await expect(withSweepLock(at(locks, { account: ACCOUNT.toLowerCase(), chainId: '137' }), second)).rejects.toBeInstanceOf(SweepBusy)
    expect(second).not.toHaveBeenCalled()
    first.finish('first')
    await expect(one).resolves.toBe('first')
    await expect(withSweepLock(at(locks), second)).resolves.toBe('second')
  })

  it('does not hold up another account or another network', async () => {
    const locks = webLocks()
    const first = pending()
    const one = withSweepLock(at(locks), first.work)
    await expect(withSweepLock(at(locks, { chainId: 1 }), async () => 1)).resolves.toBe(1)
    await expect(withSweepLock(at(locks, { account: '0x' + '1'.repeat(40) }), async () => 2)).resolves.toBe(2)
    first.finish()
    await one
  })

  it('gives the lock back when the sweep throws, and passes the error on', async () => {
    const locks = webLocks()
    await expect(withSweepLock(at(locks), async () => { throw new Error('no fee') })).rejects.toThrow('no fee')
    await expect(withSweepLock(at(locks), async () => 'again')).resolves.toBe('again')
  })

  it('runs without one where the browser has none', async () => {
    await expect(withSweepLock(at(undefined), async () => 'ran')).resolves.toBe('ran')
    const kept = { request: async () => { throw Object.assign(new Error('blocked'), { name: 'SecurityError' }) } }
    await expect(withSweepLock(at(kept), async () => 'ran')).resolves.toBe('ran')
  })

  it('signs nothing when asking for the lock fails in any other way', async () => {
    const work = vi.fn()
    await expect(withSweepLock(at({ request: async () => { throw new Error('broken') } }), work)).rejects.toThrow('broken')
    expect(work).not.toHaveBeenCalled()
  })

  it('never runs a sweep twice, even when the sweep itself fails with a SecurityError', async () => {
    const work = vi.fn(async () => { throw Object.assign(new Error('blocked'), { name: 'SecurityError' }) })
    await expect(withSweepLock(at(webLocks()), work)).rejects.toThrow('blocked')
    expect(work).toHaveBeenCalledTimes(1)
  })
})
