import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ACCOUNT, OWNER } from './fixtures'

const prefs = vi.hoisted(() => ({ store: {} }))
const reads = vi.hoisted(() => ({
  readTradingAccount: vi.fn(),
  readPositions: vi.fn(),
  lookupPosition: vi.fn(),
}))

vi.mock('../../lib/hashperp/reads', () => reads)
vi.mock('../../hooks/useRpcEndpoints', () => ({ useEndpointsRevision: () => 0 }))
vi.mock('../../hooks/useVisiblePolling', async () => {
  const { useEffect } = await import('react')
  return {
    // As the real one: it runs on mount and when `resetKey` changes, NOT when the task's identity
    // changes. A mock that reran on a new task hid a found position waiting for the next tick.
    useVisiblePolling: (task, { enabled, resetKey }) => {
      useEffect(() => {
        if (enabled) task()
      }, [enabled, resetKey])
    },
  }
})
vi.mock('../../utils/userStorage', () => ({
  getGlobalPreference: (key, fallback) => (key in prefs.store ? prefs.store[key] : fallback),
  saveGlobalPreference: (key, value) => {
    prefs.store[key] = value
  },
}))

const { useHashPerpAccount, REMEMBERED_ACCOUNTS_PREF } = await import('../../hooks/useHashPerpAccount')

const KEY = `63:${OWNER.toLowerCase()}`
const read = (value) => ({ status: 'read', chainId: 63, value })
const account = (over = {}) => read({ account: ACCOUNT, balance: 1n, walletBalance: 1n, openBlock: null, factoryUnread: false, ...over })
const row = (id) => ({ id })

beforeEach(() => {
  vi.clearAllMocks()
  prefs.store = {}
  reads.readTradingAccount.mockResolvedValue(account())
  reads.readPositions.mockResolvedValue(read({ rows: [], total: 0n, partial: false, searched: 0n }))
  reads.lookupPosition.mockResolvedValue(read({ row: null }))
})

describe('useHashPerpAccount', () => {
  it('remembers an account the factory named, on this device, by network and owner', async () => {
    const { result } = renderHook(() => useHashPerpAccount(63, OWNER))
    await waitFor(() => expect(result.current.account?.status).toBe('read'))
    expect(reads.readTradingAccount).toHaveBeenCalledWith(63, OWNER, null)
    expect(prefs.store[REMEMBERED_ACCOUNTS_PREF]).toEqual({ [KEY]: ACCOUNT })
  })

  it('hands the remembered address to the read, so an unread factory does not hide the account', async () => {
    prefs.store[REMEMBERED_ACCOUNTS_PREF] = { [KEY]: ACCOUNT, [`61:${OWNER.toLowerCase()}`]: '0xother' }
    reads.readTradingAccount.mockResolvedValue(account({ factoryUnread: true }))
    const { result } = renderHook(() => useHashPerpAccount(63, OWNER))
    await waitFor(() => expect(result.current.account?.value.factoryUnread).toBe(true))
    expect(reads.readTradingAccount).toHaveBeenCalledWith(63, OWNER, ACCOUNT)
    expect(reads.readPositions).toHaveBeenCalledWith(63, ACCOUNT)
  })

  it('never writes down an address the factory did not name', async () => {
    // What the account answered about itself is enough to USE a remembered address, and is not
    // a reason to record one: only the factory's answer is.
    reads.readTradingAccount.mockResolvedValue(account({ factoryUnread: true }))
    const { result } = renderHook(() => useHashPerpAccount(63, OWNER))
    await waitFor(() => expect(result.current.account?.status).toBe('read'))
    expect(prefs.store[REMEMBERED_ACCOUNTS_PREF]).toBeUndefined()
  })

  it('does not let a contradicting factory answer replace the remembered account', async () => {
    prefs.store[REMEMBERED_ACCOUNTS_PREF] = { [KEY]: ACCOUNT }
    reads.readTradingAccount.mockResolvedValue(account({ factoryDisagrees: true }))
    const { result } = renderHook(() => useHashPerpAccount(63, OWNER))
    await waitFor(() => expect(result.current.account?.value.factoryDisagrees).toBe(true))
    expect(prefs.store[REMEMBERED_ACCOUNTS_PREF]).toEqual({ [KEY]: ACCOUNT })
    expect(reads.readPositions).toHaveBeenCalledWith(63, ACCOUNT)
  })

  it('reads no positions for a member with no account', async () => {
    reads.readTradingAccount.mockResolvedValue(account({ account: null }))
    const { result } = renderHook(() => useHashPerpAccount(63, OWNER))
    await waitFor(() => expect(result.current.account?.status).toBe('read'))
    expect(reads.readPositions).not.toHaveBeenCalled()
    expect(result.current.positions).toBeNull()
    expect(prefs.store[REMEMBERED_ACCOUNTS_PREF]).toBeUndefined()
  })

  it('adds a position found by number to a partial list, and says which of three things happened', async () => {
    reads.readPositions.mockResolvedValue(read({ rows: [row(3n)], total: 900n, partial: true, searched: 500n }))
    const { result } = renderHook(() => useHashPerpAccount(63, OWNER))
    await waitFor(() => expect(result.current.positions?.value.rows).toHaveLength(1))

    reads.lookupPosition.mockResolvedValueOnce({ status: 'unreadable', chainId: 63 })
    await act(async () => expect(await result.current.findPosition(812n)).toBe('unreadable'))
    reads.lookupPosition.mockResolvedValueOnce(read({ row: null }))
    await act(async () => expect(await result.current.findPosition(5n)).toBe('not-yours'))
    expect(result.current.positions.value.rows.map((r) => r.id)).toEqual([3n])

    reads.lookupPosition.mockResolvedValue(read({ row: row(812n) }))
    const before = reads.readPositions.mock.calls.length
    await act(async () => expect(await result.current.findPosition(812n)).toBe('found'))
    expect(reads.lookupPosition).toHaveBeenLastCalledWith(63, ACCOUNT, 812n)
    // On the list at once, from the read just made, with no poll in between.
    expect(result.current.positions.value.rows.map((r) => r.id)).toEqual([3n, 812n])
    expect(reads.readPositions.mock.calls.length).toBe(before)
    // And it stays there across the next refresh, which looks it up again.
    await act(async () => {
      await result.current.refresh()
    })
    expect(result.current.positions.value.rows.map((r) => r.id)).toEqual([3n, 812n])
  })

  it('drops a found position once it is no longer the account’s', async () => {
    reads.readPositions.mockResolvedValue(read({ rows: [], total: 900n, partial: true, searched: 500n }))
    reads.lookupPosition.mockResolvedValue(read({ row: row(812n) }))
    const { result } = renderHook(() => useHashPerpAccount(63, OWNER))
    await waitFor(() => expect(result.current.positions?.status).toBe('read'))
    await act(async () => expect(await result.current.findPosition(812n)).toBe('found'))
    expect(result.current.positions.value.rows).toHaveLength(1)
    // Closed and paid out: the market no longer has it, and the list must not keep showing it.
    reads.lookupPosition.mockResolvedValue(read({ row: null }))
    await act(async () => {
      await result.current.refresh()
    })
    expect(result.current.positions.value.rows).toEqual([])
  })

  it('answers unreadable, not "not yours", when there is no account to ask about', async () => {
    reads.readTradingAccount.mockResolvedValue({ status: 'unreadable', chainId: 63 })
    const { result } = renderHook(() => useHashPerpAccount(63, OWNER))
    await waitFor(() => expect(result.current.account?.status).toBe('unreadable'))
    expect(await result.current.findPosition(1n)).toBe('unreadable')
    expect(reads.lookupPosition).not.toHaveBeenCalled()
  })

  it('keeps the remembered addresses out of the backup', () => {
    // Device-scoped like `network_endpoints` and `nav_sections`: a hint about where an account
    // is, re-checked against the account's own owner before use, and rebuilt from the factory
    // on any other device.
    const registry = readFileSync(resolve(process.cwd(), 'src/lib/backup/syncedObjects.js'), 'utf-8')
    expect(registry).not.toContain(REMEMBERED_ACCOUNTS_PREF)
    expect(registry).not.toMatch(/hashperp/i)
  })
})
