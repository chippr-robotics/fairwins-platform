/**
 * The acting member's HashPerp trading account and its positions (spec 124). Keyed on the owner,
 * so switching accounts never shows the previous one's figures.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useVisiblePolling } from './useVisiblePolling'
import { useEndpointsRevision } from './useRpcEndpoints'
import { lookupPosition, readPositions, readTradingAccount } from '../lib/hashperp/reads'
import { isRead } from '../lib/chains/chainReadResult'
import { getGlobalPreference, saveGlobalPreference } from '../utils/userStorage'

/**
 * Trading-account addresses this device has confirmed, by `<chainId>:<owner>`: the factory named
 * the address AND the account named the member as its owner, in the same read. Public addresses
 * only, device-scoped, and not part of the backup. It keeps an account reachable when the factory
 * cannot be read or later answers differently; the account's own `owner()` is checked on every
 * use, and an answer that contradicts a remembered account never replaces it.
 */
export const REMEMBERED_ACCOUNTS_PREF = 'hashperp_accounts'
const NO_IDS = Object.freeze([])
const rememberedKey = (chainId, owner) => `${chainId}:${String(owner).toLowerCase()}`

function recall(chainId, owner) {
  const all = getGlobalPreference(REMEMBERED_ACCOUNTS_PREF, {})
  const address = all && typeof all === 'object' ? all[rememberedKey(chainId, owner)] : null
  return typeof address === 'string' ? address : null
}

function remember(chainId, owner, address) {
  const all = getGlobalPreference(REMEMBERED_ACCOUNTS_PREF, {})
  const map = all && typeof all === 'object' ? all : {}
  if (map[rememberedKey(chainId, owner)] === address) return
  saveGlobalPreference(REMEMBERED_ACCOUNTS_PREF, { ...map, [rememberedKey(chainId, owner)]: address })
}

export function useHashPerpAccount(chainId, owner) {
  const revision = useEndpointsRevision()
  const key = `${chainId}:${owner}:${revision}`
  const [state, setState] = useState({ key: null, account: null, positions: null })
  // Positions the member asked for by number while the list was partial, per owner.
  const [found, setFound] = useState({ key: null, ids: [] })
  const latestKey = useRef(key)
  useEffect(() => {
    latestKey.current = key
  }, [key])
  const enabled = chainId != null && Boolean(owner)
  const foundIds = found.key === key ? found.ids : NO_IDS

  const refresh = useCallback(async () => {
    if (!enabled) return false
    const account = await readTradingAccount(chainId, owner, recall(chainId, owner))
    const address = isRead(account) ? account.value.account : null
    if (address && !account.value.factoryUnread && !account.value.factoryDisagrees) remember(chainId, owner, address)
    let positions = address ? await readPositions(chainId, address) : null
    if (positions && isRead(positions) && positions.value.partial && foundIds.length > 0) {
      const have = new Set(positions.value.rows.map((row) => row.id))
      const extra = []
      for (const id of foundIds) {
        if (have.has(id)) continue
        const looked = await lookupPosition(chainId, address, id)
        if (isRead(looked) && looked.value.row) extra.push(looked.value.row)
      }
      const rows = [...positions.value.rows, ...extra].sort((a, b) => (a.id < b.id ? -1 : 1))
      positions = { ...positions, value: { ...positions.value, rows } }
    }
    if (latestKey.current === key) setState({ key, account, positions })
    return false
  }, [enabled, chainId, owner, key, foundIds])

  useVisiblePolling(refresh, { enabled, baseMs: 15_000, maxMs: 30_000, resetKey: key })

  const current = enabled && state.key === key
  const account = current ? state.account : null
  const tradingAccount = account && isRead(account) ? account.value.account : null

  /**
   * Add one position to a partial list by its number. Resolves `'found'`, `'not-yours'` (no such
   * position, or another account holds it) or `'unreadable'` — never a guess.
   */
  const findPosition = useCallback(
    async (id) => {
      if (!tradingAccount) return 'unreadable'
      const looked = await lookupPosition(chainId, tradingAccount, id)
      if (!isRead(looked)) return 'unreadable'
      if (!looked.value.row) return 'not-yours'
      const { row } = looked.value
      setFound((prev) => {
        const ids = prev.key === key ? prev.ids : NO_IDS
        return ids.includes(id) ? prev : { key, ids: [...ids, id] }
      })
      // Shown now, from the read just made. The poller does not run again because its task
      // changed, so waiting for it would leave a found position off the list until the next tick.
      setState((prev) => {
        if (prev.key !== key || !prev.positions || !isRead(prev.positions)) return prev
        const kept = prev.positions.value.rows.filter((r) => r.id !== id)
        const rows = [...kept, row].sort((a, b) => (a.id < b.id ? -1 : 1))
        return { ...prev, positions: { ...prev.positions, value: { ...prev.positions.value, rows } } }
      })
      return 'found'
    },
    [chainId, tradingAccount, key],
  )

  return { account, positions: current ? state.positions : null, refresh, findPosition }
}
