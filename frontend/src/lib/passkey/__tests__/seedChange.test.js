/** B-042: other tabs drop their keys when this browser switches, and only then. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { announceSavedKeysChange, announceSeedChange, onSavedKeysChange, onSeedChange, withSteadySeed } from '../seedChange'

const BLOBS = 'fairwins.passkey.wrappedSeeds.v1'
const put = (map) => localStorage.setItem(BLOBS, JSON.stringify(map))
/** What a tab gets when ANOTHER tab wrote: the new value, and an event. */
const fromOtherTab = (map) => {
  put(map)
  window.dispatchEvent(new StorageEvent('storage', { key: BLOBS }))
}

const HELD = 'fairwins.passkey.heldSeeds.v1'
let changed
let saved
let stop
beforeEach(() => {
  localStorage.clear()
  put({ 'a:1': { ct: 'one' } })
  announceSeedChange() // this tab has seen `one`
  changed = vi.fn()
  saved = vi.fn()
  const stops = [onSeedChange(changed), onSavedKeysChange(saved)]
  stop = () => stops.forEach((s) => s())
})
afterEach(() => stop())

describe('another tab', () => {
  it('replaced the copy in use: told once', () => {
    fromOtherTab({ 'a:1': { ct: 'two' } })
    window.dispatchEvent(new StorageEvent('storage', { key: 'something-else' }))
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('only named the copy, or added a passkey: not told', () => {
    fromOtherTab({ 'a:1': { ct: 'one', seedId: 'x' }, 'a:2': { ct: 'new' } })
    expect(changed).not.toHaveBeenCalled()
  })

  it('cleared it and then stored a different one: told', () => {
    fromOtherTab({})
    expect(changed).not.toHaveBeenCalled()
    fromOtherTab({ 'a:1': { ct: 'two' } })
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['is shown again', () => document.dispatchEvent(new Event('visibilitychange'))],
    ['comes back from the page cache', () => window.dispatchEvent(new Event('pageshow'))],
  ])('did it while this one slept: noticed when it %s', (_, wake) => {
    put({ 'a:1': { ct: 'two' } })
    wake()
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('an unreadable store is not a switch, and does not throw', () => {
    localStorage.setItem(BLOBS, '{broken')
    window.dispatchEvent(new StorageEvent('storage', { key: BLOBS }))
    expect(changed).not.toHaveBeenCalled()
  })
})

describe('a key saved beside the one in use', () => {
  const heldBy = (list) => {
    localStorage.setItem(HELD, JSON.stringify({ 'a:1': list }))
    window.dispatchEvent(new StorageEvent('storage', { key: HELD }))
  }

  it('in another tab: those that read with it are told, the Bitcoin wallet is not', () => {
    heldBy([{ ct: 'h' }])
    expect(saved).toHaveBeenCalledTimes(1)
    heldBy([{ ct: 'h', seedId: 'x', openedAt: 'now' }]) // only named
    expect(saved).toHaveBeenCalledTimes(1)
    expect(changed).not.toHaveBeenCalled()
  })

  it('in this tab, and a change of the key in use tells both', () => {
    announceSavedKeysChange()
    expect([changed.mock.calls.length, saved.mock.calls.length]).toEqual([0, 1])
    announceSeedChange()
    expect([changed.mock.calls.length, saved.mock.calls.length]).toEqual([1, 2])
  })
})

describe('withSteadySeed', () => {
  it('notes a key this tab made itself, so another tab replacing it is noticed', async () => {
    const make = (ct) => put({ 'a:1': { ct: 'one' }, 'a:new': { ct } })
    await withSteadySeed(async () => make('mine'))
    expect(changed).not.toHaveBeenCalled()
    make('theirs')
    window.dispatchEvent(new StorageEvent('storage', { key: BLOBS }))
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('refuses a key that was asked for before the change', async () => {
    expect(await withSteadySeed(async () => 'key')).toBe('key')
    await expect(
      withSteadySeed(async () => {
        announceSeedChange()
        return 'old key'
      })
    ).rejects.toThrow(/switched to another encryption key/i)
  })
})
