/**
 * The HashPerp market and the live platform-fee quote on the market's chain (spec 124), polled
 * while the tab is visible. `reading` is null until the first answer. A failed refresh replaces
 * the last figures with `unreadable`: old prices are not shown as current ones.
 */
import { useCallback, useState } from 'react'
import { useVisiblePolling } from './useVisiblePolling'
import { useEndpointsRevision } from './useRpcEndpoints'
import { readMarket, readOpenFeeQuote } from '../lib/hashperp/reads'

export function useHashPerpMarket(chainId) {
  const revision = useEndpointsRevision()
  const key = `${chainId}:${revision}`
  const [state, setState] = useState({ key: null, reading: null, feeQuote: null })

  const refresh = useCallback(async () => {
    if (chainId == null) return false
    // An unread rate is `{ failed: true }`, not a zero one: opening is blocked, nothing else is.
    const [reading, feeQuote] = await Promise.all([readMarket(chainId), readOpenFeeQuote(chainId)])
    setState({ key, reading, feeQuote })
    return false
  }, [chainId, key])

  useVisiblePolling(refresh, { enabled: chainId != null, baseMs: 15_000, maxMs: 30_000, resetKey: key })

  const current = state.key === key
  return { reading: current ? state.reading : null, feeQuote: current ? state.feeQuote : null, refresh }
}
